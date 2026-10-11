import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiScheduler } from '../lib/ai-scheduler.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('default priority shares at most two simultaneous model operations in FIFO order', async () => {
  const scheduler = createAiScheduler(2), gates = Array.from({ length: 5 }, deferred), started = [], messages = [];
  let running = 0, peak = 0;
  const jobs = gates.map((gate, i) => scheduler.run(async () => {
    started.push(i);
    peak = Math.max(peak, ++running);
    try { await gate.promise; return i; }
    finally { running--; }
  }, { onWaiting: msg => messages.push(msg) }));
  await tick();
  assert.deepEqual(started, [0, 1]);
  assert.equal(scheduler.status().waiting, 3);
  assert.equal(messages.length, 3);
  gates[1].resolve(); await tick(); assert.deepEqual(started, [0, 1, 2]);
  gates[0].resolve(); await tick(); assert.deepEqual(started, [0, 1, 2, 3]);
  gates[2].resolve(); await tick(); assert.deepEqual(started, [0, 1, 2, 3, 4]);
  gates[3].resolve(); gates[4].resolve();
  assert.deepEqual(await Promise.all(jobs), [0, 1, 2, 3, 4]);
  await tick();
  assert.equal(peak, 2);
  assert.deepEqual(scheduler.status(), { concurrency: 2, running: 0, waiting: 0 });
});

test('queued single jobs get the next free slots without preemption, preserving FIFO within each priority', async () => {
  const scheduler = createAiScheduler(2), gates = Array.from({ length: 6 }, deferred), started = [];
  const controllers = gates.map(() => new AbortController());
  let running = 0, peak = 0;
  const jobs = gates.map((gate, i) => scheduler.run(async () => {
    started.push(i);
    peak = Math.max(peak, ++running);
    try { await gate.promise; return i; }
    finally { running--; }
  }, { signal: controllers[i].signal, priority: i >= 4 ? 1 : 0 }));
  await tick();
  assert.deepEqual(started, [0, 1]);
  assert.deepEqual(scheduler.status(), { concurrency: 2, running: 2, waiting: 4 });
  assert.ok(controllers.every(controller => !controller.signal.aborted));
  gates[1].resolve(); await tick(); assert.deepEqual(started, [0, 1, 4]);
  gates[0].resolve(); await tick(); assert.deepEqual(started, [0, 1, 4, 5]);
  gates[4].resolve(); await tick(); assert.deepEqual(started, [0, 1, 4, 5, 2]);
  gates[5].resolve(); await tick(); assert.deepEqual(started, [0, 1, 4, 5, 2, 3]);
  gates[2].resolve(); gates[3].resolve();
  assert.deepEqual(await Promise.all(jobs), [0, 1, 2, 3, 4, 5]);
  await tick();
  assert.equal(peak, 2);
  assert.ok(controllers.every(controller => !controller.signal.aborted));
  assert.deepEqual(scheduler.status(), { concurrency: 2, running: 0, waiting: 0 });
});

test('cancelling a waiting single removes only its own ticket and does not abort other jobs', async () => {
  const scheduler = createAiScheduler(2), gates = Array.from({ length: 4 }, deferred), started = [];
  const controllers = gates.map(() => new AbortController()), cancelledController = new AbortController();
  const run = (i, priority = 0) => scheduler.run(async () => {
    started.push(i);
    await gates[i].promise;
    return i;
  }, { signal: controllers[i].signal, priority });
  const jobs = [run(0), run(1), run(2)];
  let invoked = false;
  const cancelled = scheduler.run(() => { invoked = true; }, { signal: cancelledController.signal, priority: 1 });
  jobs.push(run(3, 1));
  await tick();
  cancelledController.abort(new DOMException('cancelled', 'AbortError'));
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(invoked, false);
  assert.deepEqual(started, [0, 1]);
  assert.deepEqual(scheduler.status(), { concurrency: 2, running: 2, waiting: 2 });
  assert.ok(controllers.every(controller => !controller.signal.aborted));
  gates[1].resolve(); await tick(); assert.deepEqual(started, [0, 1, 3]);
  gates[0].resolve(); await tick(); assert.deepEqual(started, [0, 1, 3, 2]);
  gates[2].resolve(); gates[3].resolve();
  assert.deepEqual(await Promise.all(jobs), [0, 1, 2, 3]);
  await tick();
  assert.ok(controllers.every(controller => !controller.signal.aborted));
  assert.deepEqual(scheduler.status(), { concurrency: 2, running: 0, waiting: 0 });
});

test('an already aborted single never invokes its model or consumes a slot', async () => {
  const scheduler = createAiScheduler(2), controller = new AbortController();
  controller.abort(new DOMException('cancelled', 'AbortError'));
  let invoked = false;
  await assert.rejects(scheduler.run(() => { invoked = true; }, { signal: controller.signal, priority: 1 }), { name: 'AbortError' });
  assert.equal(invoked, false);
  assert.deepEqual(scheduler.status(), { concurrency: 2, running: 0, waiting: 0 });
});

test('failure releases the slot for the highest waiting priority, then default work continues', async () => {
  const scheduler = createAiScheduler(1), started = [];
  const first = scheduler.run(() => { started.push('failed'); throw new Error('failed'); });
  const low = scheduler.run(() => { started.push('low'); return 42; });
  const high = scheduler.run(() => { started.push('high'); return 43; }, { priority: 1 });
  await assert.rejects(first, /failed/);
  assert.equal(await high, 43);
  assert.equal(await low, 42);
  await tick();
  assert.deepEqual(started, ['failed', 'high', 'low']);
  assert.deepEqual(scheduler.status(), { concurrency: 1, running: 0, waiting: 0 });
});

test('a running request cancellation releases its slot without aborting other waiting requests', async () => {
  const scheduler = createAiScheduler(1), controller = new AbortController(), otherControllers = [new AbortController(), new AbortController()];
  const highGate = deferred(), started = [];
  const cancelled = scheduler.run(() => {
    started.push('cancelled');
    return new Promise((resolve, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }));
  }, { signal: controller.signal });
  const low = scheduler.run(() => { started.push('low'); return 42; }, { signal: otherControllers[0].signal });
  const high = scheduler.run(async () => { started.push('high'); await highGate.promise; return 43; }, { signal: otherControllers[1].signal, priority: 1 });
  await tick();
  controller.abort(new DOMException('cancelled', 'AbortError'));
  await assert.rejects(cancelled, { name: 'AbortError' });
  await tick();
  assert.deepEqual(started, ['cancelled', 'high']);
  assert.ok(otherControllers.every(other => !other.signal.aborted));
  highGate.resolve();
  assert.equal(await high, 43);
  assert.equal(await low, 42);
  await tick();
  assert.deepEqual(started, ['cancelled', 'high', 'low']);
  assert.ok(otherControllers.every(other => !other.signal.aborted));
  assert.deepEqual(scheduler.status(), { concurrency: 1, running: 0, waiting: 0 });
});

test('priority accepts only integers zero or one, defaults to zero, and a waiting callback failure is harmless', async () => {
  for (const concurrency of [0, -1, 1.5, NaN]) assert.throws(() => createAiScheduler(concurrency));
  const scheduler = createAiScheduler(1);
  let invoked = false;
  for (const priority of [-1, 2, 1.5, NaN, Infinity, '1', true, null]) {
    await assert.rejects(scheduler.run(() => { invoked = true; }, { priority }), { name: 'RangeError' });
    assert.deepEqual(scheduler.status(), { concurrency: 1, running: 0, waiting: 0 });
  }
  assert.equal(invoked, false);
  const gate = deferred(), started = [];
  const first = scheduler.run(() => gate.promise);
  const implicit = scheduler.run(() => { started.push('implicit'); }, { onWaiting: () => { throw new Error('callback failed'); } });
  const explicit = scheduler.run(() => { started.push('explicit'); }, { priority: 0 });
  const undefinedPriority = scheduler.run(() => { started.push('undefined'); }, { priority: undefined });
  const single = scheduler.run(() => { started.push('single'); }, { priority: 1 });
  gate.resolve();
  await Promise.all([first, implicit, explicit, undefinedPriority, single]);
  await tick();
  assert.deepEqual(started, ['single', 'implicit', 'explicit', 'undefined']);
  assert.deepEqual(scheduler.status(), { concurrency: 1, running: 0, waiting: 0 });
});
