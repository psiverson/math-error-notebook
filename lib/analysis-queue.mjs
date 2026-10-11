export const ANALYSIS_CONCURRENCY = 2;

/**
 * Each worker owns an ID, never a long-lived reference into store.state.
 * The analyzer is injected so queue behavior can be verified without a model call.
 * @param {{store: import('../verification/local-store.mjs').LocalStore, analyze: (options: {images: string[], existingLabels: {name: string, definition: string}[], existingCategories: {name: string, definition: string}[], provider: string, model: string, effort: string, note: string, onProgress: (message: string) => void}) => Promise<any>}} options
 */
export function createAnalysisQueue({ store, analyze }) {
  const active = new Set(), idleWaiters = new Set();
  let filling = false;
  const current = id => store.state.jobs.find(job => job.id === id);

  function next() {
    if (!store.state.jobs.some(job => job.status === 'queued' && !active.has(job.id))) return;
    // SQLite insertion order is the actual queue order, even if a batch gave
    // its jobs synthetic timestamps or several submissions share a millisecond.
    const rows = store.db.prepare("SELECT id FROM jobs WHERE status='queued' ORDER BY rowid ASC").all();
    return rows.map(row => current(row.id)).find(job => job?.status === 'queued' && !active.has(job.id));
  }

  function signalIdle() {
    if (active.size || store.state.jobs.some(job => job.status === 'queued')) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  }

  function failQueued(error) {
    const detail = error instanceof Error ? error.message : '本地数据库或队列不可用';
    const message = `分析队列无法继续，请检查本地数据库后重新分析：${detail}`;
    for (const job of store.state.jobs) if (job.status === 'queued') {
      job.status = 'failed';
      job.message = message;
    }
    try { store.save(); } catch { /* The database error remains visible in memory. */ }
  }

  async function execute(id) {
    try {
      store.save();
      const job = current(id);
      if (!job) throw new Error('分析任务不存在');
      const result = await analyze({
        jobId: id,
        images: job.imageIds.map(imageId => store.imagePath(imageId)),
        existingLabels: store.labels().filter(label => label.enabled).map(({ name, definition }) => ({ name, definition })),
        existingCategories: store.categories().map(({ name, definition }) => ({ name, definition })),
        provider: job.provider || 'codex', model: job.model, effort: job.effort, note: job.note,
        onProgress(message) {
          const latest = current(id);
          if (!active.has(id) || latest?.status !== 'running') return;
          latest.message = message;
          store.save();
        },
      });
      const latest = current(id);
      if (!latest) throw new Error('分析任务不存在');
      latest.result = result;
      latest.status = 'completed';
      latest.message = '分析完成，结果已保存在本地';
      store.save();
    } catch (error) {
      const latest = current(id);
      if (latest) {
        latest.status = 'failed';
        latest.message = error instanceof Error ? error.message : '分析失败，请重试';
        // A storage failure must also release its worker rather than leave the
        // pool permanently occupied. The failed task is never retried silently.
        try { store.save(); } catch { /* Keep the failure visible in memory. */ }
      }
    } finally {
      active.delete(id);
      // Background refill has no API caller to receive a database exception.
      // End pending tasks explicitly while other active workers finish normally.
      try { run(); } catch (error) { failQueued(error); }
      signalIdle();
    }
  }

  function run() {
    if (filling) return;
    filling = true;
    try {
      while (active.size < ANALYSIS_CONCURRENCY) {
        const job = next();
        if (!job) break;
        // Claim the ID and status before any await or callback can re-enter run.
        active.add(job.id);
        job.status = 'running';
        void execute(job.id);
      }
    } finally {
      filling = false;
      signalIdle();
    }
  }

  function status() {
    const jobs = store.state.jobs;
    return {
      concurrency: ANALYSIS_CONCURRENCY,
      running: jobs.filter(job => job.status === 'running').length,
      queued: jobs.filter(job => job.status === 'queued').length,
      completed: jobs.filter(job => job.status === 'completed').length,
      failed: jobs.filter(job => job.status === 'failed').length,
    };
  }

  function whenIdle() {
    if (!active.size && !store.state.jobs.some(job => job.status === 'queued')) return Promise.resolve();
    return new Promise(resolve => idleWaiters.add(resolve));
  }
  return { run, status, whenIdle };
}
