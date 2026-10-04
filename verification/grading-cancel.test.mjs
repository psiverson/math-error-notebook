import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import { gradeHomework } from './grading.mjs';

const options = { studentImage: 'child.jpg', teacherImages: ['teacher.jpg'], provider: 'codex', model: 'fake-model', effort: 'ultra' };
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const stopped = error => error.name === 'AbortError' && error.message === '已停止批改' && !error.cause;
const rawGrading = { title: '作业', sourceQuestionLabels: ['1'], pairMatches: true, pairNote: '', uncertainReadings: [], questions: [{
  questionLabel: '1', submissionStatus: 'answered', studentAnswer: '2', teacherAnswer: '2', studentMethod: '计算', teacherMethod: '计算',
  answerComparison: 'correct', methodComparison: 'same', methodValidity: 'valid', answerReason: '答案一致', methodReason: '方法一致', correction: '', uncertainReadings: [], studentRegions: [],
}] };
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function fakeClient(blockAt) {
  const client = new EventEmitter(), blocked = deferred(), calls = [];
  let closeCount = 0;
  const step = (name, result) => { calls.push(name); return name === blockAt ? blocked.promise : Promise.resolve(result); };
  client.initialize = () => step('initialize', {});
  client.models = () => step('models', [{ model: options.model, supportedReasoningEfforts: [{ reasoningEffort: options.effort }] }]);
  client.request = method => step(method, method === 'thread/start' ? { thread: { id: 'thread' }, model: options.model } : { turn: { id: 'turn' } });
  client.close = () => { closeCount++; client.emit('closed', new Error('private close reason')); };
  return { client, calls, blocked, closes: () => closeCount };
}

test('pre-aborted grading creates no provider request or Codex client', async () => {
  const controller = new AbortController(); controller.abort(new Error('private abort reason'));
  for (const provider of ['codex', 'qwen']) {
    let started = 0;
    await assert.rejects(gradeHomework({ ...options, provider, signal: controller.signal }, {
      createClient: () => { started++; throw new Error('must not allocate'); },
      qwen: () => { started++; throw new Error('must not request'); },
    }), stopped);
    assert.equal(started, 0);
  }
});

test('cancel at each Codex setup stage closes its unique client once and stops later stages', async () => {
  for (const stage of ['initialize', 'models', 'thread/start', 'turn/start']) {
    const f = fakeClient(stage), controller = new AbortController();
    let created = 0;
    const pending = gradeHomework({ ...options, signal: controller.signal }, { createClient: () => { created++; return f.client; } });
    await flush(); assert.equal(f.calls.at(-1), stage);
    controller.abort(new Error('must not expose transport/abort reason'));
    await assert.rejects(pending, stopped);
    assert.equal(created, 1); assert.equal(f.closes(), 1); assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal(f.client.listenerCount('closed'), 0); assert.equal(f.client.listenerCount('notification'), 0);
    const callsBeforeLateResult = [...f.calls];
    f.blocked.resolve(stage === 'models' ? [{ model: options.model, supportedReasoningEfforts: [{ reasoningEffort: options.effort }] }]
      : stage === 'thread/start' ? { thread: { id: 'thread' }, model: options.model } : { turn: { id: 'turn' } });
    await flush(); assert.deepEqual(f.calls, callsBeforeLateResult);
  }
});

test('cancel while turn is running wins over a later valid grading response', async () => {
  const f = fakeClient(), controller = new AbortController();
  const pending = gradeHomework({ ...options, signal: controller.signal }, { createClient: () => f.client });
  await flush(); assert.equal(f.calls.at(-1), 'turn/start');
  controller.abort('private reason');
  f.client.emit('notification', { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: { type: 'agentMessage', phase: 'final_answer', text: '{"title":"late"}' } } });
  f.client.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
  await assert.rejects(pending, stopped); assert.equal(f.closes(), 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0); assert.equal(f.client.listenerCount('notification'), 0);
});

test('synchronous abort caused by closing initialization is normalized to a safe AbortError', async () => {
  const f = fakeClient('initialize'), controller = new AbortController();
  f.client.close = () => { f.blocked.reject(new Error('secret initialization failure')); };
  const pending = gradeHomework({ ...options, signal: controller.signal }, { createClient: () => f.client });
  await flush(); controller.abort(); await assert.rejects(pending, stopped);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('Qwen grading forwards the abort signal and rejects success returned in the same cancellation race', async () => {
  const controller = new AbortController();
  await assert.rejects(gradeHomework({ ...options, provider: 'qwen', effort: 'thinking', signal: controller.signal }, {
    qwen: async params => { assert.equal(params.signal, controller.signal); controller.abort(new Error('private reason')); return { data: {} }; },
  }), stopped);
});

test('provider errors remain errors when no cancellation was requested', async () => {
  const error = new Error('configuration failure');
  await assert.rejects(gradeHomework({ ...options, provider: 'qwen', effort: 'thinking' }, { qwen: async () => { throw error; } }), failure => failure === error);
});

function finishTurn(client) {
  client.emit('notification', { method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: { type: 'agentMessage', phase: 'final_answer', text: JSON.stringify(rawGrading) } } });
  client.emit('notification', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
}

test('cancel immediately after turn completion still prevents returning a stale grading result', async () => {
  const f = fakeClient(), controller = new AbortController();
  const pending = gradeHomework({ ...options, signal: controller.signal }, { createClient: () => f.client });
  await flush(); finishTurn(f.client); controller.abort();
  await assert.rejects(pending, stopped); assert.equal(f.closes(), 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('normal Codex grading keeps its result and closes once while cleaning cancellation listeners', async () => {
  const f = fakeClient(), controller = new AbortController();
  const pending = gradeHomework({ ...options, signal: controller.signal }, { createClient: () => f.client });
  await flush(); finishTurn(f.client);
  const result = await pending; assert.equal(result.grading.questions[0].status, 'correct_same');
  assert.equal(result.grading.summary.correct, 1); assert.equal(f.closes(), 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0); controller.abort(); assert.equal(f.closes(), 1);
});
