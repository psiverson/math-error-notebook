import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { LocalStore } from './local-store.mjs';
import { createAnalysisQueue } from '../lib/analysis-queue.mjs';
import { createBatch, getBatch, saveCandidates, setBatchProgress, confirmBatch } from '../lib/batch-import.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const analysis = title => ({ title, recognizedQuestion: '条件。\n(1)求值。\n(2)证明。', originalWorkSummary: '原作答', correctionSummary: '', correctApproach: '完整解答', commonMistakeWarning: '', knowledgePoints: ['方程'], uncertainReadings: [], errors: [], newLabelSuggestions: [], sourceSubquestionLabels: ['(1)', '(2)'], subquestionReadingUncertain: false });
const result = title => ({ model: 'fake-model', requestedModel: 'fake-model', effort: 'high', analyzedAt: '2026-10-01T00:00:00.000Z', analysis: analysis(title) });

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'analysis-queue-test-'));
  const stores = [];
  const open = () => { const store = new LocalStore(root); stores.push(store); return store; };
  const store = open();
  const image = store.addImage('fixture.jpg', Buffer.from([255, 216, 255, 0]));
  t.after(() => {
    for (const item of stores) if (item.db.open) item.close();
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    rmSync(root, { recursive: true, force: true });
  });
  const job = (note, imageIds = [image.id]) => store.addJob({ imageIds, model: 'fake-model', effort: 'high', note });
  return { store, open, job };
}

function controlledAnalyzer() {
  const calls = [], pending = new Map();
  let active = 0, maximum = 0;
  function analyze(options) {
    calls.push(options);
    active++; maximum = Math.max(maximum, active);
    return new Promise((resolve, reject) => pending.set(options.note, { resolve, reject })).finally(() => { active--; });
  }
  const finish = (note, value = result(note)) => pending.get(note).resolve(value);
  const fail = (note, error = new Error('模拟模型失败')) => pending.get(note).reject(error);
  return { analyze, calls, finish, fail, get maximum() { return maximum; } };
}

test('最多同时两题，第三题等待；乱序完成立即保存且重复启动不重复发送', async t => {
  const { store, job } = fixture(t);
  const one = job('one'), two = job('two'), three = job('three');
  const fake = controlledAnalyzer(), queue = createAnalysisQueue({ store, analyze: fake.analyze });
  queue.run(); queue.run(); queue.run();
  assert.deepEqual(fake.calls.map(call => call.note), ['one', 'two']);
  assert.deepEqual(queue.status(), { concurrency: 2, running: 2, queued: 1, completed: 0, failed: 0 });
  fake.finish('two'); await tick();
  assert.equal(store.state.jobs.find(item => item.id === two.id).result.analysis.title, 'two');
  assert.equal(store.db.prepare('SELECT status FROM jobs WHERE id=?').get(two.id).status, 'completed');
  assert.equal(store.state.jobs.find(item => item.id === one.id).status, 'running');
  assert.equal(store.state.jobs.find(item => item.id === three.id).status, 'running');
  assert.deepEqual(fake.calls.map(call => call.note), ['one', 'two', 'three']);
  queue.run(); fake.finish('three'); fake.finish('one'); await queue.whenIdle();
  assert.equal(fake.maximum, 2);
  for (const item of [one, two, three]) assert.equal(store.state.jobs.find(value => value.id === item.id).result.analysis.title, item.note);
  assert.deepEqual(queue.status(), { concurrency: 2, running: 0, queued: 0, completed: 3, failed: 0 });
});

test('FIFO按实际入队顺序，后加任务即使时间戳较早也不能插队', async t => {
  const { store, job } = fixture(t);
  job('one'); job('two');
  const third = job('third'); third.createdAt = '2099-01-01T00:00:00.000Z'; store.save();
  const fake = controlledAnalyzer(), queue = createAnalysisQueue({ store, analyze: fake.analyze });
  queue.run();
  const fourth = job('fourth'); fourth.createdAt = '2000-01-01T00:00:00.000Z'; store.save();
  queue.run(); fake.finish('one'); await tick();
  assert.deepEqual(fake.calls.map(call => call.note), ['one', 'two', 'third']);
  fake.finish('two'); await tick();
  assert.deepEqual(fake.calls.map(call => call.note), ['one', 'two', 'third', 'fourth']);
  fake.finish('fourth'); fake.finish('third'); await queue.whenIdle();
  assert.equal(fake.maximum, 2);
});

test('一个模型失败释放槽继续余题，失败任务不自动重试', async t => {
  const { store, job } = fixture(t);
  const failed = job('bad'); job('two'); job('three');
  const fake = controlledAnalyzer(), queue = createAnalysisQueue({ store, analyze: fake.analyze });
  queue.run(); fake.fail('bad'); await tick();
  assert.equal(store.state.jobs.find(item => item.id === failed.id).status, 'failed');
  assert.match(store.db.prepare('SELECT message FROM jobs WHERE id=?').get(failed.id).message, /模拟模型失败/);
  assert.deepEqual(fake.calls.map(call => call.note), ['bad', 'two', 'three']);
  fake.finish('three'); fake.finish('two'); await queue.whenIdle(); queue.run();
  assert.equal(fake.calls.filter(call => call.note === 'bad').length, 1);
  assert.deepEqual(queue.status(), { concurrency: 2, running: 0, queued: 0, completed: 2, failed: 1 });
});

test('强行替换state后progress和结果按ID写当前对象，重启保留AI与共享人工校对', async t => {
  const { store, open, job } = fixture(t);
  const original = job('original'); original.status = 'completed'; original.result = result('原AI'); store.save();
  store.saveReview(original.id, { analysis: analysis('人工校对'), version: 0, expectedCount: 2, manuallyVerified: true });
  const beforeReview = JSON.stringify(store.review(original.id));
  const one = job('one'), two = job('two');
  const fake = controlledAnalyzer(), queue = createAnalysisQueue({ store, analyze: fake.analyze });
  queue.run();
  store.state = store.readState();
  assert.notEqual(store.state.jobs.find(item => item.id === one.id), one);
  fake.calls.find(call => call.note === 'one').onProgress('第一题核对中');
  fake.calls.find(call => call.note === 'two').onProgress('第二题核对中');
  assert.equal(store.db.prepare('SELECT message FROM jobs WHERE id=?').get(one.id).message, '第一题核对中');
  assert.equal(store.db.prepare('SELECT message FROM jobs WHERE id=?').get(two.id).message, '第二题核对中');
  fake.finish('two', result('第二题AI')); fake.finish('one', result('第一题AI')); await queue.whenIdle();
  assert.equal(JSON.stringify(store.review(original.id)), beforeReview);
  store.close(); const restarted = open();
  assert.equal(restarted.state.jobs.find(item => item.id === one.id).result.analysis.title, '第一题AI');
  assert.equal(restarted.state.jobs.find(item => item.id === two.id).result.analysis.title, '第二题AI');
  assert.equal(restarted.state.jobs.find(item => item.id === original.id).result.analysis.title, '原AI');
  assert.equal(restarted.effectiveJob(one.id).result.analysis.title, '人工校对');
  assert.equal(restarted.effectiveJob(two.id).originalAnalysis.title, '第二题AI');
  assert.equal(JSON.stringify(restarted.review(original.id)), beforeReview);
});

test('两题运行时连续确认新批次保持旧对象，结果不丢且新批次等待槽位', async t => {
  const { store, job } = fixture(t);
  const one = job('one'), two = job('two');
  const fake = controlledAnalyzer(), queue = createAnalysisQueue({ store, analyze: fake.analyze });
  queue.run();
  const state = store.state, jobs = store.state.jobs;
  const bytes = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'white' } }).png().toBuffer();
  const source = store.addImage('page.png', bytes);
  const confirmed = [];
  for (let index = 0; index < 2; index++) {
    let batch = createBatch(store, { sourceImageIds: [source.id], provider: 'qwen', model: 'fake-model', effort: 'high', note: `batch${index}` });
    setBatchProgress(store, batch.id, 'failed', '手工候选'); batch = getBatch(store, batch.id);
    batch = saveCandidates(store, batch.id, batch.version, [{ id: `11111111-1111-4111-8111-11111111111${index}`, title: `候选${index}`, confidence: 'high', note: '', parts: [{ imageId: source.id, x: 0, y: 0, w: 1, h: 1 }] }]);
    confirmed.push(await confirmBatch(store, batch.id, batch.version)); queue.run();
  }
  assert.equal(store.state, state); assert.equal(store.state.jobs, jobs);
  assert.equal(store.state.jobs.find(item => item.id === one.id), one);
  assert.equal(store.state.jobs.find(item => item.id === two.id), two);
  assert.equal(fake.calls.length, 2);
  assert.equal(queue.status().queued, 2);
  fake.calls[0].onProgress('旧批次继续写进度');
  assert.equal(store.db.prepare('SELECT message FROM jobs WHERE id=?').get(one.id).message, '旧批次继续写进度');
  fake.finish('two'); await tick();
  assert.equal(fake.calls[2].note, confirmed[0].jobs[0].note);
  fake.finish('one'); await tick();
  assert.equal(fake.calls[3].note, confirmed[1].jobs[0].note);
  fake.finish(confirmed[1].jobs[0].note); fake.finish(confirmed[0].jobs[0].note); await queue.whenIdle();
  assert.equal(store.db.prepare('SELECT status FROM jobs WHERE id=?').get(one.id).status, 'completed');
  assert.equal(store.db.prepare('SELECT status FROM jobs WHERE id=?').get(two.id).status, 'completed');
  assert.equal(queue.status().completed, 4);
  assert.equal(fake.maximum, 2);
});

test('数据库关闭后后台补槽失败明确结束余题，释放全部槽与whenIdle且无未处理拒绝', async t => {
  const { store, job } = fixture(t);
  job('one'); job('two'); const pending = job('pending');
  const fake = controlledAnalyzer(), queue = createAnalysisQueue({ store, analyze: fake.analyze });
  const unhandled = [], listener = error => unhandled.push(error);
  process.on('unhandledRejection', listener);
  t.after(() => process.off('unhandledRejection', listener));
  queue.run(); const idle = queue.whenIdle(); store.close();
  fake.finish('one'); await tick();
  assert.equal(store.state.jobs.find(item => item.id === pending.id).status, 'failed');
  assert.match(store.state.jobs.find(item => item.id === pending.id).message, /分析队列无法继续.*本地数据库.*database connection is not open/);
  assert.equal(queue.status().running, 1);
  assert.deepEqual(fake.calls.map(call => call.note), ['one', 'two']);
  fake.finish('two'); await idle; await tick();
  assert.deepEqual(queue.status(), { concurrency: 2, running: 0, queued: 0, completed: 0, failed: 3 });
  assert.deepEqual(unhandled, []);
  assert.doesNotThrow(() => queue.run(), '闲置队列不应查询已经关闭的数据库');
  assert.equal(fake.calls.length, 2, '未发送的余题不能静默重试');
});

test('外部首次调度数据库错误仍向调用方反馈且不发送模型请求', t => {
  const { store, job } = fixture(t);
  job('pending');
  const fake = controlledAnalyzer(), queue = createAnalysisQueue({ store, analyze: fake.analyze });
  store.close();
  assert.throws(() => queue.run(), /database connection is not open/);
  assert.equal(fake.calls.length, 0);
  assert.equal(queue.status().running, 0);
});

test('排队题在实际开始时读取最新自定义分类，不回写正在分析题目的词库', async t => {
  const {store,job}=fixture(t);
  job('one');job('two');job('three');
  const custom=store.addCategory('几何综合（坐标）','最初定义');
  const fake=controlledAnalyzer(),queue=createAnalysisQueue({store,analyze:fake.analyze});
  queue.run();
  assert.ok(fake.calls[0].existingCategories.some(category=>category.name==='几何综合（坐标）'));
  store.updateCategory(custom.id,{name:'坐标综合（辅助线）',definition:'修改后的定义'});
  fake.finish('one');await tick();
  assert.ok(fake.calls[0].existingCategories.some(category=>category.name==='几何综合（坐标）'));
  assert.ok(!fake.calls[2].existingCategories.some(category=>category.name==='几何综合（坐标）'));
  assert.deepEqual(fake.calls[2].existingCategories.find(category=>category.name==='坐标综合（辅助线）'),{name:'坐标综合（辅助线）',definition:'修改后的定义'});
  fake.finish('two');fake.finish('three');await queue.whenIdle();
  assert.equal(fake.maximum,2);
});
