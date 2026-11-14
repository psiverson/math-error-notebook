const MINUTE = 60_000;
// A whole paper or a hard geometry question needs more than ten minutes on the
// deep reasoning levels, so the deadline scales with the effort the user picked.
const LONG_TURN_EFFORTS = new Set(['high', 'xhigh', 'ultra']);

export function turnBudgetMs(effort) {
  return LONG_TURN_EFFORTS.has(effort) ? 20 * MINUTE : 10 * MINUTE;
}

function elapsedText(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return seconds < 60 ? `${seconds}秒` : `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
}

function positiveDuration(value, fallback, name) {
  const duration = value ?? fallback;
  if (!Number.isFinite(duration) || duration <= 0) throw new TypeError(`${name} 必须是正数`);
  return duration;
}

function stoppedError(label) {
  const error = new Error(`已停止${label}`);
  error.name = 'AbortError';
  return error;
}

// Keep only final output and event metadata. Reasoning content and deltas are never read.
function summarizeNotification(message, threadId, now) {
  const params = message?.params;
  if (params?.threadId !== threadId || typeof message.method !== 'string') return null;
  const method = message.method;
  const event = { turnId: params.turnId ?? params.turn?.id, at: now, activity: false, kind: 'activity' };
  if (method === 'error') {
    return { ...event, kind: 'error', willRetry: params.willRetry, error: params.willRetry === true ? undefined : params.error?.message };
  }
  if (method === 'turn/completed') {
    return { ...event, kind: 'completed', status: params.turn?.status, error: params.turn?.error?.message };
  }
  if (method === 'thread/tokenUsage/updated') return { ...event, kind: 'usage', usage: params.tokenUsage, activity: true };
  if (method === 'turn/started') return event;
  if (!method.startsWith('item/')) return null;
  event.activity = params.item?.type !== 'userMessage';
  if (method === 'item/completed' && params.item?.type === 'agentMessage') {
    const item = params.item;
    // Older app-server versions omit phase; commentary must never replace the final answer.
    if (item.phase == null || item.phase === 'final_answer') return { ...event, kind: 'final', text: item.text };
  }
  return event;
}

/**
 * Submit exactly one turn and wait for its final answer. The caller owns client.close().
 * Listeners are attached before turn/start, including when events arrive before its response.
 * timers can inject { setTimeout, clearTimeout, now } for deterministic offline tests.
 * @param {import('./codex-client.mjs').CodexClient} client
 * @param {object} params turn/start params, including threadId and effort
 * @param {{label?: string, onProgress?: (message: string) => void, signal?: AbortSignal,
 *   onAbort?: () => void, timeoutMs?: number,
 *   idleWarningMs?: number, progressIntervalMs?: number, heartbeatMs?: number,
 *   timers?: {setTimeout?: typeof setTimeout, clearTimeout?: typeof clearTimeout, now?: () => number}}} options
 * @returns {Promise<{text: string, usage: object|undefined, turnId: string|undefined}>}
 */
export async function runCodexTurn(client, params, options = {}) {
  const { label = '分析', onProgress = () => {}, timers = {}, signal, onAbort: closeOnAbort = () => client.close() } = options;
  if (signal?.aborted) {
    try { closeOnAbort(); } catch {}
    throw stoppedError(label);
  }
  if (typeof params?.threadId !== 'string' || !params.threadId) throw new TypeError('Codex 调用缺少 threadId');
  const timeoutMs = positiveDuration(options.timeoutMs, turnBudgetMs(params.effort), 'timeoutMs');
  const idleWarningMs = positiveDuration(options.idleWarningMs, 5 * MINUTE, 'idleWarningMs');
  const progressIntervalMs = positiveDuration(options.progressIntervalMs, 15_000, 'progressIntervalMs');
  const heartbeatMs = positiveDuration(options.heartbeatMs, 30_000, 'heartbeatMs');
  const schedule = timers.setTimeout ?? setTimeout;
  const unschedule = timers.clearTimeout ?? clearTimeout;
  const now = timers.now ?? Date.now;
  const startedAt = now();

  return new Promise((resolve, reject) => {
    let settled = false, startResponded = false, turnId;
    let finalText = '', usage, lastError, retrying = false, hasActivity = false;
    let lastEventAt = startedAt, lastProgressAt = -Infinity;
    let deadlineTimer, heartbeatTimer;
    // Only meaningful output/status events are buffered. Thousands of early deltas use one entry per turn.
    const earlyEvents = [];
    const earlyActivity = new Map();

    function cleanup() {
      client.off('notification', onNotification);
      client.off('closed', onClosed);
      signal?.removeEventListener('abort', onAbort);
      unschedule(deadlineTimer);
      unschedule(heartbeatTimer);
      earlyEvents.length = 0;
      earlyActivity.clear();
    }
    function finish(error, result) {
      if (settled) return;
      settled = true;
      cleanup();
      error ? reject(error) : resolve(result);
    }
    function report(message, force = false) {
      if (settled || !force && now() - lastProgressAt < progressIntervalMs) return;
      lastProgressAt = now();
      // A UI progress callback must not break the turn or leave listeners behind.
      try { onProgress(message); } catch {}
    }
    function progress() {
      const elapsed = elapsedText(now() - startedAt);
      const activity = hasActivity ? '已收到模型活动' : '尚未收到模型活动';
      if (now() - lastEventAt >= idleWarningMs) {
        return `${label}已等待${elapsed}；${activity}；最近${elapsedText(now() - lastEventAt)}未收到新事件，仍在等待模型`;
      }
      return `${retrying ? '连接中断，正在重试' : `${label}进行中`}；已等待${elapsed}；${activity}`;
    }
    function heartbeat() {
      if (settled) return;
      report(progress());
      if (!settled) heartbeatTimer = schedule(heartbeat, heartbeatMs);
    }
    function processEvent(event) {
      if (settled || turnId && event.turnId && event.turnId !== turnId) return;
      lastEventAt = Math.max(lastEventAt, event.at);
      if (event.activity) { hasActivity = true; retrying = false; }
      if (event.kind === 'usage') usage = event.usage;
      if (event.kind === 'final') finalText = typeof event.text === 'string' ? event.text : '';
      if (event.kind === 'error') {
        if (event.willRetry === true) {
          const firstRetry = !retrying;
          retrying = true;
          report('连接中断，正在重试', firstRetry);
        } else {
          lastError = typeof event.error === 'string' ? event.error : undefined;
          if (event.willRetry === false) finish(new Error(`${label}失败：${lastError || 'Codex 连接失败，服务端已停止重试'}`));
          // Older schemas omit willRetry. The completed status remains authoritative.
        }
        return;
      }
      if (event.kind === 'completed') {
        if (event.status === 'completed') {
          if (!finalText.trim()) finish(new Error(`${label}已结束，但 Codex 未返回最终文本`));
          else finish(null, { text: finalText, usage, turnId: turnId ?? event.turnId });
        } else {
          const status = event.status === 'interrupted' ? '已中断' : '失败';
          finish(new Error(`${label}${status}：${event.error || lastError || 'Codex 未完成本次调用'}`));
        }
        return;
      }
      if (event.activity) report(progress());
    }
    function onNotification(message) {
      if (settled) return;
      const event = summarizeNotification(message, params.threadId, now());
      if (!event) return;
      if (startResponded) processEvent(event);
      else if (event.kind === 'activity') earlyActivity.set(event.turnId, event);
      else earlyEvents.push(event);
    }
    function onClosed(error) {
      if (signal?.aborted) { onAbort(); return; }
      finish(new Error(`${label}连接已关闭，本次调用未完成`, { cause: error }));
    }
    function onAbort() {
      if (settled) return;
      // Remove listeners before closing: close() can synchronously emit a transport error.
      finish(stoppedError(label));
      try { closeOnAbort(); } catch {}
    }

    client.on('notification', onNotification);
    client.on('closed', onClosed);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) { onAbort(); return; }
    deadlineTimer = schedule(() => {
      const error = new Error(`${label}已等待${elapsedText(now() - startedAt)}，达到${elapsedText(timeoutMs)}等待上限；${hasActivity ? '期间收到过模型活动' : '未收到模型活动'}，已停止等待本次调用，未自动重新发起请求`);
      error.code = 'CODEX_TURN_TIMEOUT';
      finish(error);
    }, timeoutMs);
    heartbeatTimer = schedule(heartbeat, heartbeatMs);
    report(progress(), true);
    if (settled) return;
    try {
      // Use the same bounded budget for the RPC so its default does not cut off a slow start.
      Promise.resolve(client.request('turn/start', params, timeoutMs)).then(result => {
        if (settled) return;
        turnId = result?.turn?.id ?? result?.turnId;
        startResponded = true;
        const pending = [...earlyEvents, ...earlyActivity.values()].sort((a, b) => a.at - b.at);
        earlyEvents.length = 0;
        earlyActivity.clear();
        for (const event of pending) processEvent(event);
      }, error => signal?.aborted ? onAbort() : finish(error instanceof Error ? error : new Error(String(error))));
    } catch (error) {
      if (signal?.aborted) onAbort();
      else finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
