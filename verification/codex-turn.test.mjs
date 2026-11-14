import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import { runCodexTurn } from './codex-turn.mjs';

const threadId = 'our-thread', turnId = 'our-turn';
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

function clock() {
  let time = 0, serial = 0;
  const pending = new Map();
  const timers = {
    now: () => time,
    setTimeout: (callback, delay) => { const id = ++serial; pending.set(id, { at: time + delay, callback }); return id; },
    clearTimeout: id => pending.delete(id),
  };
  return {
    timers, pending,
    advance(milliseconds) {
      const until = time + milliseconds;
      for (;;) {
        const next = [...pending.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        time = next[1].at; pending.delete(next[0]); next[1].callback();
      }
      time = until;
    },
  };
}

function fixture(options = {}, request = () => Promise.resolve({ turn: { id: turnId } })) {
  const client = new EventEmitter(), calls = [], progress = [], fakeClock = clock();
  let closes = 0;
  client.close = () => { closes++; client.emit('closed', new Error('closed by cancel')); };
  client.request = (method, params, timeout) => {
    assert.equal(client.listenerCount('notification'), 1, 'subscribe before the RPC');
    assert.equal(client.listenerCount('closed'), 1);
    calls.push({ method, params, timeout });
    return request(client);
  };
  const promise = runCodexTurn(client, { threadId, model: 'selected-model', effort: 'ultra', ...options.params }, {
    onProgress: message => progress.push(message), timers: fakeClock.timers, ...options,
  });
  const notify = (method, params = {}) => client.emit('notification', { method, params: Object.defineProperties({ threadId, turnId }, Object.getOwnPropertyDescriptors(params)) });
  const final = (text, params = {}) => notify('item/completed', { item: { type: 'agentMessage', phase: 'final_answer', text }, ...params });
  const complete = (status = 'completed', params = {}) => notify('turn/completed', { turn: { id: turnId, status }, ...params });
  const clean = () => { assert.equal(client.listenerCount('notification'), 0); assert.equal(client.listenerCount('closed'), 0); assert.equal(fakeClock.pending.size, 0); };
  return { client, calls, progress, promise, notify, final, complete, clean, closes: () => closes, ...fakeClock };
}

test('subscribes before turn/start and returns the last final answer, usage and exact turn id', async () => {
  const f = fixture({}, client => {
    client.emit('notification', { method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', phase: 'final_answer', text: 'early final' } } });
    return Promise.resolve({ turn: { id: turnId } });
  });
  await flush();
  f.final('last final');
  f.notify('item/completed', { item: { type: 'agentMessage', phase: 'commentary', text: 'not a final' } });
  const usage = { total: { totalTokens: 42 }, last: { outputTokens: 10 } };
  f.notify('thread/tokenUsage/updated', { tokenUsage: usage }); f.complete();
  assert.deepEqual(await f.promise, { text: 'last final', usage, turnId });
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].timeout, 20 * 60_000); f.clean();
});

test('does not miss completion delivered synchronously before the RPC response', async () => {
  const f = fixture({}, client => {
    client.emit('notification', { method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', text: 'legacy final' } } });
    client.emit('notification', { method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
    return Promise.resolve({ turn: { id: turnId } });
  });
  assert.equal((await f.promise).text, 'legacy final'); f.clean();
});

test('ignores foreign threads and turn ids, including events before the start response', async () => {
  const f = fixture({}, client => {
    client.emit('notification', { method: 'error', params: { threadId, turnId: 'older-turn', willRetry: false, error: { message: 'must ignore' } } });
    return Promise.resolve({ turn: { id: turnId } });
  });
  await flush();
  f.notify('error', { threadId: 'foreign-thread', willRetry: false, error: { message: 'foreign' } });
  f.final('foreign answer', { turnId: 'other-turn' });
  f.complete('failed', { turnId: 'other-turn', turn: { id: 'other-turn', status: 'failed' } });
  f.notify('thread/tokenUsage/updated', { threadId: 'foreign-thread', tokenUsage: { secret: 1 } });
  f.final('own answer'); f.complete();
  assert.deepEqual(await f.promise, { text: 'own answer', usage: undefined, turnId }); f.clean();
});

test('retryable errors report the safe retry message and keep waiting without a second call', async () => {
  const f = fixture(); await flush();
  f.notify('error', { willRetry: true, error: { message: 'private transport details' } });
  f.notify('error', { willRetry: true, error: { message: 'second private detail' } });
  assert.equal(f.progress.filter(message => message === '连接中断，正在重试').length, 1);
  assert.ok(f.progress.every(message => !message.includes('private')));
  f.final('after retry'); f.complete(); assert.equal((await f.promise).text, 'after retry');
  assert.equal(f.calls.length, 1); f.clean();
});

test('explicit terminal errors reject immediately and clean everything before completed', async () => {
  const f = fixture(); await flush();
  f.notify('error', { willRetry: false, error: { message: 'usage limit reached' } });
  await assert.rejects(f.promise, /分析失败：usage limit reached/); f.clean();
});

test('errors without willRetry wait for authoritative completion and can recover', async () => {
  const f = fixture(); await flush();
  f.notify('error', { error: { message: 'old-schema error' } });
  let settled = false; f.promise.then(() => { settled = true; }, () => { settled = true; }); await flush();
  assert.equal(settled, false);
  f.final('recovered'); f.complete(); assert.equal((await f.promise).text, 'recovered'); f.clean();
});

test('failed and interrupted completion states reject with clear context', async () => {
  for (const [status, word] of [['failed', '失败'], ['interrupted', '已中断']]) {
    const f = fixture({ label: '切题' }); await flush();
    f.complete(status, { turn: { id: turnId, status, error: { message: 'completion detail' } } });
    await assert.rejects(f.promise, new RegExp(`切题${word}：completion detail`)); f.clean();
  }
});

test('completed without final text fails explicitly instead of returning empty JSON', async () => {
  const f = fixture(); await flush();
  f.notify('item/completed', { item: { type: 'agentMessage', phase: 'commentary', text: 'commentary only' } });
  f.complete(); await assert.rejects(f.promise, /未返回最终文本/); f.clean();
});

test('closed connection, rejected RPC and synchronous RPC exceptions clean listeners and timers', async () => {
  const f = fixture(); await flush(); f.client.emit('closed', new Error('stream closed'));
  await assert.rejects(f.promise, /连接已关闭/); f.clean();
  for (const request of [() => Promise.reject(new Error('RPC failed')), () => { throw new Error('RPC failed'); }]) {
    const g = fixture({}, request); await assert.rejects(g.promise, /RPC failed/); g.clean();
  }
});

test('Ultra stays alive past 10 minutes and idle warnings do not terminate long reasoning', async () => {
  const f = fixture(); await flush();
  let settled = false; f.promise.then(() => { settled = true; }, () => { settled = true; });
  f.notify('item/reasoning/textDelta', { get delta() { throw new Error('must not read reasoning text'); } });
  f.advance(11 * 60_000); await flush();
  assert.equal(settled, false);
  assert.ok(f.progress.some(message => message.includes('仍在等待模型') && message.includes('已收到模型活动')));
  assert.ok(f.progress.some(message => message.includes('11分')));
  f.final('eventual final'); f.complete(); assert.equal((await f.promise).text, 'eventual final'); f.clean();
});

test('the total deadline rejects once even with activity and never automatically resubmits', async () => {
  const f = fixture({ timeoutMs: 100, heartbeatMs: 20, idleWarningMs: 50, progressIntervalMs: 10 }); await flush();
  f.advance(60); f.notify('item/reasoning/summaryTextDelta', { delta: 'do not expose' }); f.advance(40);
  await assert.rejects(f.promise, error => error.code === 'CODEX_TURN_TIMEOUT' && /期间收到过模型活动/.test(error.message) && /未自动重新发起/.test(error.message));
  assert.equal(f.calls.length, 1); f.clean();
});

test('non-Ultra defaults to 10 minutes and reports no observed model activity on timeout', async () => {
  const f = fixture({ params: { effort: 'medium' } }); await flush();
  assert.equal(f.calls[0].timeout, 10 * 60_000);
  f.advance(10 * 60_000); await assert.rejects(f.promise, /未收到模型活动/); f.clean();
});

test('high effort waits twenty minutes so a long paper is not cut off at ten', async () => {
  const f = fixture({ params: { effort: 'high' } }); await flush();
  assert.equal(f.calls[0].timeout, 20 * 60_000);
  let settled = false; f.promise.then(() => { settled = true; }, () => { settled = true; });
  f.notify('item/reasoning/summaryTextDelta', { delta: 'still working' });
  f.advance(11 * 60_000); await flush();
  assert.equal(settled, false);
  f.final('eventual final'); f.complete(); assert.equal((await f.promise).text, 'eventual final'); f.clean();
});

test('a pending start RPC is bounded and its eventual rejection stays handled after timeout', async () => {
  let rejectStart;
  const f = fixture({ timeoutMs: 30 }, () => new Promise((resolve, reject) => { rejectStart = reject; }));
  f.advance(30); await assert.rejects(f.promise, /等待上限/); f.clean();
  rejectStart(new Error('late rejection')); await flush(); assert.equal(f.calls.length, 1);
});

test('activity progress is throttled and never reads reasoning content or delta text', async () => {
  const f = fixture({ progressIntervalMs: 15_000, heartbeatMs: 30_000 }); await flush();
  const reasoning = { type: 'reasoning', get summary() { throw new Error('private summary'); }, get content() { throw new Error('private content'); } };
  for (let i = 0; i < 1000; i++) f.notify('item/completed', { item: reasoning });
  assert.equal(f.progress.length, 1);
  f.advance(15_000); f.notify('item/reasoning/textDelta', { get delta() { throw new Error('private delta'); } });
  assert.equal(f.progress.length, 2); assert.ok(f.progress[1].includes('已收到模型活动'));
  f.final('safe final'); f.complete(); await f.promise; f.clean();
});

test('progress exceptions do not leak listeners or prevent completion', async () => {
  const f = fixture({ onProgress: () => { throw new Error('UI progress failed'); } }); await flush();
  f.final('answer'); f.complete(); assert.equal((await f.promise).text, 'answer'); f.clean();
});

test('pre-aborted turn never starts a request and does not expose the abort reason', async () => {
  const controller = new AbortController(); controller.abort(new Error('private cancellation reason'));
  const f = fixture({ signal: controller.signal, label: '批改' });
  await assert.rejects(f.promise, error => error.name === 'AbortError' && error.message === '已停止批改');
  assert.equal(f.calls.length, 0); assert.equal(f.closes(), 1); f.clean();
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('abort while turn/start is pending closes transport promptly and handles its late failure', async () => {
  let rejectStart;
  const controller = new AbortController();
  const f = fixture({ signal: controller.signal }, () => new Promise((resolve, reject) => { rejectStart = reject; }));
  controller.abort('sensitive reason');
  await assert.rejects(f.promise, error => error.name === 'AbortError' && error.message === '已停止分析');
  assert.equal(f.closes(), 1); f.clean(); assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  rejectStart(new Error('late transport failure')); await flush(); assert.equal(f.calls.length, 1);
});

test('cancellation wins over an already-streamed final message and ignores later completion', async () => {
  const controller = new AbortController(); const f = fixture({ signal: controller.signal }); await flush();
  f.final('late answer'); controller.abort(); f.complete();
  await assert.rejects(f.promise, { name: 'AbortError' }); assert.equal(f.closes(), 1); f.clean();
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('cancel from the initial progress callback does not submit a turn or leak heartbeat timers', async () => {
  const controller = new AbortController();
  const f = fixture({ signal: controller.signal, onProgress: () => controller.abort() });
  await assert.rejects(f.promise, { name: 'AbortError' }); assert.equal(f.calls.length, 0); assert.equal(f.closes(), 1); f.clean();
});

test('finished turns remove the abort hook so a later unrelated abort cannot close the client', async () => {
  const controller = new AbortController(); const f = fixture({ signal: controller.signal }); await flush();
  f.final('finished'); f.complete(); await f.promise;
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  controller.abort(); assert.equal(f.closes(), 0); f.clean();
});
