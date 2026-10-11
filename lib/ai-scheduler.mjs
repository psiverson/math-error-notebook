/** One model budget; queued single jobs take the next free slot, with FIFO within each priority. */
export function createAiScheduler(concurrency = 2) {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('模型并发数无效');
  let active = 0;
  const pending = [];
  function drain() {
    while (active < concurrency && pending.length) {
      const item = pending.shift();
      item.signal?.removeEventListener('abort', item.abort);
      if (item.signal?.aborted) { item.reject(item.signal.reason || new DOMException('已停止请求', 'AbortError')); continue; }
      active++;
      Promise.resolve().then(() => {
        item.signal?.throwIfAborted();
        return item.task();
      }).then(item.resolve, item.reject).finally(() => { active--; drain(); });
    }
  }
  function run(task, { signal, onWaiting, priority = 0 } = {}) {
    if (!Number.isInteger(priority) || (priority !== 0 && priority !== 1)) return Promise.reject(new RangeError('模型任务优先级无效：仅支持 0 或 1'));
    if (signal?.aborted) return Promise.reject(signal.reason || new DOMException('已停止请求', 'AbortError'));
    return new Promise((resolve, reject) => {
      const item = { task, signal, priority, resolve, reject, abort: undefined };
      item.abort = () => {
        const index = pending.indexOf(item);
        if (index >= 0) { pending.splice(index, 1); reject(signal.reason || new DOMException('已停止请求', 'AbortError')); }
      };
      signal?.addEventListener('abort', item.abort, { once: true });
      const nextLowerPriority = pending.findIndex(waiting => waiting.priority < priority);
      if (nextLowerPriority < 0) pending.push(item);
      else pending.splice(nextLowerPriority, 0, item);
      if (active >= concurrency) { try { onWaiting?.('正在等待其他分析完成，随后自动开始'); } catch {} }
      drain();
    });
  }
  return { run, status: () => ({ concurrency, running: active, waiting: pending.length }) };
}
const shared = globalThis;
export const aiScheduler = shared.mathSharedAiScheduler ??= createAiScheduler(2);
