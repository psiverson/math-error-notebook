export function createBatchRunner({ state, oldest, progress, exists, segment, report = console.error }) {
  return async function run() {
    if (state.mathBatchRunning) return;
    state.mathBatchRunning = true;
    try {
      for (;;) {
        const batch = oldest();
        if (!batch) break;
        try {
          progress(batch.id, 'running', '正在识别题目边界');
          const onProgress = message => { if (exists(batch.id)) progress(batch.id, 'running', message); };
          const candidates = await segment(batch, onProgress);
          if (exists(batch.id)) progress(batch.id, 'review', `识别到 ${candidates.length} 道候选题，请逐项核对`, candidates);
        } catch (error) {
          // Failure of this write propagates to the outer catch: stop this drain,
          // release the lock and allow a later explicit request to try again.
          if (exists(batch.id)) progress(batch.id, 'failed', error instanceof Error ? error.message : '切题失败，可重新识别或手动建立候选题');
        }
      }
    } catch (error) {
      try { report('批量切题队列暂时停止，请检查存储后重试', error); } catch {}
    } finally { state.mathBatchRunning = false; }
  };
}
