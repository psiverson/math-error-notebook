import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { HomeworkStore, createHomeworkQueue } from '../lib/homework-store.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const savedResult = note => ({ grading: { note, questions: [{ status: 'correct' }] } });
const stoppedMessage = '已停止批改，可更换图片后重新批改';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'homework-cancel-test-'));
  const db = new Database(path.join(root, 'notebook.sqlite'));
  const store = new HomeworkStore(db, root);
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const student = store.addImage('student', 'student.png', bytes);
  const teacher = store.addImage('teacher', 'teacher.png', bytes);
  const job = note => store.addJob({ studentImageId: student.id, teacherImageIds: [teacher.id], provider: 'codex', model: 'mock-model', effort: 'high', note });
  t.after(() => {
    if (db.open) db.close();
    assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('homework-cancel-test-'));
    rmSync(root, { recursive: true, force: true });
  });
  return { root, db, store, job, student, teacher, bytes };
}

function controlledGrade() {
  const calls = [], pending = new Map();
  const grade = input => {
    calls.push(input);
    return new Promise((resolve, reject) => pending.set(input.note, { resolve, reject }));
  };
  const finish = note => pending.get(note).resolve(savedResult(note));
  const fail = note => pending.get(note).reject(new Error('迟到的模型失败'));
  return { calls, grade, finish, fail };
}

test('排队任务停止立即持久化，重复停止幂等且不调用模型或删除图片', async t => {
  const { store, db, job, student, teacher, bytes } = fixture(t);
  const first = job('first'), cancelled = job('cancelled'), last = job('last');
  const fake = controlledGrade(), queue = createHomeworkQueue(store, fake.grade);
  const draining = queue.run();
  await tick();
  assert.equal(queue.cancel(cancelled.id).status, 'cancelled');
  assert.equal(db.prepare('SELECT status,message FROM homework_jobs WHERE id=?').get(cancelled.id).message, stoppedMessage);
  assert.deepEqual(queue.cancel(cancelled.id), store.getJob(cancelled.id));
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].note, 'first');
  assert.equal(fake.calls[0].signal.aborted, false, '取消排队任务不应中断其他正在批改的任务');
  fake.finish('first'); await tick();
  assert.deepEqual(fake.calls.map(call => call.note), ['first', 'last']);
  fake.finish('last'); await draining;
  assert.equal(store.getJob(first.id).status, 'completed');
  assert.equal(store.getJob(last.id).status, 'completed');
  assert.equal(store.getJob(cancelled.id).result, null);
  assert.deepEqual(readFileSync(store.imagePath(student.id)), bytes);
  assert.deepEqual(readFileSync(store.imagePath(teacher.id)), bytes);
  assert.equal(store.listImages().length, 2);
});

test('停止运行任务发出abort，忽略signal的模型不阻塞下一份；迟到结果与进度不能覆盖取消', async t => {
  const { store, job } = fixture(t);
  const first = job('first'), second = job('second'), third = job('third');
  const fake = controlledGrade(), queue = createHomeworkQueue(store, fake.grade);
  const draining = queue.run();
  assert.equal(queue.run(), draining);
  await tick();
  assert.equal(store.getJob(first.id).status, 'running');
  fake.calls[0].onProgress('正在比较答案');
  assert.equal(store.getJob(first.id).message, '正在比较答案');
  queue.cancel(first.id);
  assert.equal(fake.calls[0].signal.aborted, true);
  assert.equal(fake.calls[0].signal.reason.name, 'AbortError');
  assert.equal(store.getJob(first.id).message, stoppedMessage);
  queue.cancel(first.id); queue.run();
  await tick();
  assert.deepEqual(fake.calls.map(call => call.note), ['first', 'second']);
  assert.equal(store.getJob(second.id).status, 'running');
  fake.calls[0].onProgress('迟到的旧任务进度'); fake.finish('first');
  await tick();
  assert.equal(store.getJob(first.id).status, 'cancelled');
  assert.equal(store.getJob(first.id).message, stoppedMessage);
  assert.equal(store.getJob(first.id).result, null);
  assert.equal(fake.calls.length, 2);
  fake.finish('second'); await tick();
  assert.deepEqual(fake.calls.map(call => call.note), ['first', 'second', 'third']);
  fake.finish('third'); await draining;
  assert.deepEqual(store.getJob(second.id).result, savedResult('second'));
  assert.deepEqual(store.getJob(third.id).result, savedResult('third'));
  await queue.run();
  assert.equal(fake.calls.length, 3, '重启调度不能重复发送完成或停止的任务');
});

test('取消后迟到失败已被处理，下一任务结果和其他历史记录保持原样', async t => {
  const { store, job } = fixture(t);
  const history = job('history'); store.updateJob(history.id, 'completed', '已有批改', savedResult('history'));
  const original = store.getJob(history.id);
  const cancelled = job('cancelled'), next = job('next');
  const fake = controlledGrade(), queue = createHomeworkQueue(store, fake.grade);
  const unhandled = [], listener = error => unhandled.push(error);
  process.on('unhandledRejection', listener);
  t.after(() => process.off('unhandledRejection', listener));
  const draining = queue.run(); await tick();
  queue.cancel(cancelled.id); await tick();
  fake.fail('cancelled'); fake.calls[0].onProgress('失败后的迟到进度');
  fake.finish('next'); await draining; await tick();
  assert.deepEqual(unhandled, []);
  assert.equal(store.getJob(cancelled.id).status, 'cancelled');
  assert.equal(store.getJob(cancelled.id).message, stoppedMessage);
  assert.deepEqual(store.getJob(next.id).result, savedResult('next'));
  assert.deepEqual(store.getJob(history.id), original);
});

test('完成或失败已保存时停止不抹除结果；无效UUID和不存在任务被拒绝', async t => {
  const { store, job } = fixture(t);
  const completed = job('completed'), failed = job('failed');
  const queue = createHomeworkQueue(store, async input => {
    if (input.note === 'failed') throw new Error('模型返回失败');
    return savedResult(input.note);
  });
  await queue.run();
  const completeBefore = store.getJob(completed.id), failedBefore = store.getJob(failed.id);
  assert.deepEqual(queue.cancel(completed.id), completeBefore);
  assert.deepEqual(queue.cancel(failed.id), failedBefore);
  assert.deepEqual(store.getJob(completed.id).result, savedResult('completed'));
  assert.throws(() => queue.cancel('../job'), /编号无效/);
  assert.throws(() => queue.cancel('aaaaaaaa-aaaaaaaaaaaaaaaaaaaaaaaaaaaa'), /编号无效/);
  assert.throws(() => queue.cancel(null), /编号无效/);
  assert.throws(() => queue.cancel(randomUUID()), /不存在/);
});

test('已返回但尚未保存的模型结果可以停止；持久化的终态不接受旧更新', async t => {
  const { store, job } = fixture(t);
  const target = job('target');
  const fake = controlledGrade(), queue = createHomeworkQueue(store, fake.grade);
  const draining = queue.run(); await tick();
  fake.finish('target'); queue.cancel(target.id);
  await draining;
  assert.equal(store.getJob(target.id).status, 'cancelled');
  for (const status of ['running', 'completed', 'failed']) {
    assert.equal(store.updateJob(target.id, status, '旧回调', savedResult('late')), false);
  }
  assert.equal(store.getJob(target.id).message, stoppedMessage);
  assert.equal(store.getJob(target.id).result, null);
});

test('重启后停止任务不复活，正常历史和图片保留；FIFO按入队顺序且重复run不重复批改', async t => {
  const { store, root, db, job, student, teacher, bytes } = fixture(t);
  const cancelled = job('cancelled'), history = job('history');
  store.cancelJob(cancelled.id);
  store.updateJob(history.id, 'completed', '历史完成', savedResult('history'));
  const reopened = new HomeworkStore(db, root);
  const calls = [];
  const queue = createHomeworkQueue(reopened, async input => { calls.push(input.note); return savedResult(input.note); });
  await queue.run();
  assert.deepEqual(calls, []);
  assert.equal(reopened.getJob(cancelled.id).status, 'cancelled');
  assert.deepEqual(reopened.getJob(history.id).result, savedResult('history'));
  assert.deepEqual(reopened.imageBytes(student.id), bytes);
  assert.deepEqual(reopened.imageBytes(teacher.id), bytes);
  const first = job('first'), second = job('second'), third = job('third');
  db.prepare('UPDATE homework_jobs SET created_at=? WHERE id=?').run('2099-01-01', first.id);
  db.prepare('UPDATE homework_jobs SET created_at=? WHERE id=?').run('2000-01-01', third.id);
  const draining = queue.run();
  assert.equal(queue.run(), draining); assert.equal(queue.run(), draining);
  await draining;
  assert.deepEqual(calls, ['first', 'second', 'third']);
  for (const item of [first, second, third]) assert.equal(reopened.getJob(item.id).status, 'completed');
});
