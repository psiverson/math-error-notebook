import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import { LocalStore } from './local-store.mjs';
import { figureStore } from '../lib/figures.mjs';
import { createAnalysisQueue } from '../lib/analysis-queue.mjs';
import { createBatch, getBatch, saveCandidates, setBatchProgress, confirmBatch } from '../lib/batch-import.mjs';

const analysis = title => ({ title, recognizedQuestion: '条件。\n(1)求值。\n(2)证明。', knowledgeCategory: '方程', relatedKnowledgeCategories: [], knowledgePoints: ['方程'], originalWorkSummary: '原作答', correctionSummary: '', correctApproach: '原AI解答', commonMistakeWarning: '', errors: [], uncertainReadings: [], newLabelSuggestions: [], sourceSubquestionLabels: ['(1)', '(2)'], subquestionReadingUncertain: false });
const result = title => ({ model: 'fake-model', requestedModel: 'fake-model', effort: 'high', analyzedAt: '2026-10-02T00:00:00.000Z', analysis: analysis(title) });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'analysis-delete-test-')), stores = [];
  const open = () => { const store = new LocalStore(root); stores.push(store); return store; };
  const store = open(), image = store.addImage('fixture.jpg', Buffer.from([255, 216, 255, 0]));
  const job = (title, imageIds = [image.id], status = 'completed') => {
    const record = store.addJob({ imageIds, model: 'fake-model', effort: 'high', note: title });
    record.status = status; record.result = status === 'completed' ? result(title) : null; store.save(); return record;
  };
  t.after(() => {
    for (const item of stores) if (item.db.open) item.close();
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    rmSync(root, { recursive: true, force: true });
  });
  return { root, store, image, open, job };
}

test('删除历史分析级联清理自身收录标签配图统计，保留其他分析与所有原图', t => {
  const { store, image, open, job } = fixture(t);
  const target = job('删除题'), otherImage = store.addImage('other.jpg', Buffer.from([255, 216, 255, 1])), other = job('保留题', [otherImage.id]);
  const label = store.labels()[0];
  store.confirmJob(target.id, 'circle', ['equation'], [label.id]);
  store.confirmJob(other.id, 'ratio', [], [label.id]);
  const figures = figureStore(store);
  figures.save(target.id, [{ kind: 'crop', imageId: image.id, crop: { x: 0, y: 0, w: 1, h: 1 } }]);
  figures.save(other.id, [{ kind: 'crop', imageId: otherImage.id, crop: { x: 0, y: 0, w: 1, h: 1 } }]);
  const raw = JSON.stringify(other.result), otherRecord = store.record(other.id), jobsArray = store.state.jobs;
  const originalBytes = readFileSync(store.imagePath(image.id));
  store.deleteJob(target.id);
  assert.equal(store.state.jobs, jobsArray);
  assert.equal(store.state.jobs.find(item => item.id === other.id), other);
  assert.equal(store.state.jobs.some(item => item.id === target.id), false);
  assert.equal(store.db.prepare('SELECT 1 FROM jobs WHERE id=?').get(target.id), undefined);
  assert.equal(store.record(target.id), null);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM problem_related_categories WHERE job_id=?').get(target.id).n, 0);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM problem_error_labels WHERE job_id=?').get(target.id).n, 0);
  assert.deepEqual(figures.get(target.id), []);
  assert.equal(figures.get(other.id).length, 1);
  assert.deepEqual(store.record(other.id), otherRecord);
  assert.equal(JSON.stringify(other.result), raw);
  assert.equal(store.overview().stats.total, 1);
  assert.deepEqual(store.overview().stats.knowledge.map(item => [item.id, item.count]), [['ratio', 1]]);
  assert.deepEqual(store.overview().stats.errors.map(item => item.count), [1]);
  assert.deepEqual(readFileSync(store.imagePath(image.id)), originalBytes);
  assert.ok(store.getImage(image.id));
  store.save(); store.close(); const restarted = open();
  assert.equal(restarted.state.jobs.some(item => item.id === target.id), false, '后续保存或重启不复活已删分析');
  assert.equal(restarted.overview().stats.total, 1);
  assert.equal(restarted.db.pragma('foreign_key_check').length, 0);
});

test('删除共享校对来源任务保留原来源ID和版本，其他及未来同组分析继续使用人工校对', t => {
  const { store, image, job, open } = fixture(t);
  const source = job('来源AI'), other = job('另一AI');
  store.saveReview(source.id, { analysis: analysis('人工校对'), version: 0, expectedCount: 2, manuallyVerified: true });
  const review = JSON.stringify(store.review(source.id)), raw = JSON.stringify(other.result);
  store.deleteJob(source.id);
  assert.equal(JSON.stringify(store.review(other.id)), review);
  assert.equal(store.effectiveJob(other.id).review.sourceJobId, source.id);
  assert.equal(store.effectiveJob(other.id).result.analysis.title, '人工校对');
  assert.equal(JSON.stringify(other.result), raw);
  assert.equal(store.effectiveJob(other.id).originalAnalysis.title, '另一AI');
  store.deleteJob(other.id);
  assert.ok(existsSync(store.imagePath(image.id)));
  const future = job('新AI');
  assert.equal(store.effectiveJob(future.id).result.analysis.title, '人工校对');
  assert.equal(JSON.stringify(store.review(future.id)), review);
  store.close(); const restarted = open();
  assert.equal(restarted.effectiveJob(future.id).review.sourceJobId, source.id);
  assert.equal(restarted.effectiveJob(future.id).result.analysis.title, '人工校对');
  assert.equal(restarted.db.pragma('foreign_key_check').length, 0);
});

test('旧review来源FK事务迁移保留所有值、额外字段与索引，之后可删除来源', t => {
  const { root, store, job, open } = fixture(t);
  const source = job('旧版来源'), other = job('旧版其他');
  store.saveReview(source.id, { analysis: analysis('已保存人工分析'), version: 0, expectedCount: 2, manuallyVerified: true });
  const before = store.review(source.id); store.close();
  const legacy = new Database(path.join(root, 'notebook.sqlite')); legacy.pragma('foreign_keys=ON');
  legacy.exec(`ALTER TABLE analysis_reviews RENAME TO analysis_reviews_new;
    CREATE TABLE analysis_reviews (image_group TEXT PRIMARY KEY, source_job_id TEXT NOT NULL REFERENCES jobs(id), analysis_json TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>=1), expected_count INTEGER CHECK(expected_count BETWEEN 0 AND 30), manually_verified INTEGER NOT NULL CHECK(manually_verified IN (0,1)), review_note TEXT NOT NULL DEFAULT 'legacy-note');
    INSERT INTO analysis_reviews(image_group,source_job_id,analysis_json,updated_at,version,expected_count,manually_verified) SELECT image_group,source_job_id,analysis_json,updated_at,version,expected_count,manually_verified FROM analysis_reviews_new;
    DROP TABLE analysis_reviews_new;
    CREATE INDEX review_source_index ON analysis_reviews(source_job_id);
    CREATE TRIGGER review_note_guard BEFORE UPDATE OF review_note ON analysis_reviews WHEN NEW.review_note='' BEGIN SELECT RAISE(ABORT,'review note cannot be empty'); END;`);
  assert.equal(legacy.prepare('PRAGMA foreign_key_list(analysis_reviews)').all().length, 1); legacy.close();
  const migrated = open();
  assert.deepEqual(migrated.review(other.id), before);
  assert.equal(migrated.db.prepare('SELECT review_note FROM analysis_reviews').get().review_note, 'legacy-note');
  assert.ok(migrated.db.prepare('PRAGMA index_list(analysis_reviews)').all().some(index => index.name === 'review_source_index'));
  assert.throws(() => migrated.db.prepare("UPDATE analysis_reviews SET review_note='' ").run(), /review note cannot be empty/);
  assert.equal(migrated.db.prepare('PRAGMA foreign_key_list(analysis_reviews)').all().length, 0);
  migrated.deleteJob(source.id);
  assert.deepEqual(migrated.review(other.id), before);
  assert.equal(migrated.db.pragma('foreign_key_check').length, 0);
});

test('删除批次分析更新jobIds版本消息，保留候选源图切图来源与剩余任务对象', async t => {
  const { store } = fixture(t);
  const bytes = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'white' } }).png().toBuffer();
  const source = store.addImage('page.png', bytes);
  let batch = createBatch(store, { sourceImageIds: [source.id], provider: 'qwen', model: 'fake-model', effort: 'high', note: '' });
  setBatchProgress(store, batch.id, 'failed', '手工分题'); batch = getBatch(store, batch.id);
  batch = saveCandidates(store, batch.id, batch.version, [0, 1].map(index => ({ id: `11111111-1111-4111-8111-11111111111${index}`, title: `题${index}`, confidence: 'high', note: '', parts: [{ imageId: source.id, x: 0, y: 0, w: 1, h: 1 }] })));
  const confirmed = await confirmBatch(store, batch.id, batch.version), target = confirmed.jobs[0], other = confirmed.jobs[1];
  const snapshot = getBatch(store, batch.id), images = store.state.images.length, provenance = store.db.prepare('SELECT * FROM batch_image_provenance').all();
  store.deleteJob(target.id);
  const updated = getBatch(store, batch.id);
  assert.deepEqual(updated.jobIds, [other.id]);
  assert.equal(updated.version, snapshot.version + 1);
  assert.match(updated.message, /保留 1 道分析记录/);
  assert.equal(updated.status, 'confirmed');
  assert.deepEqual(updated.sourceImageIds, snapshot.sourceImageIds);
  assert.deepEqual(updated.candidates, snapshot.candidates);
  assert.equal(store.state.jobs.find(item => item.id === other.id), other);
  assert.equal(store.state.images.length, images);
  assert.deepEqual(store.db.prepare('SELECT * FROM batch_image_provenance').all(), provenance);
  for (const id of [...target.imageIds, source.id]) assert.ok(existsSync(store.imagePath(id)));
  store.deleteJob(other.id);
  assert.deepEqual(getBatch(store, batch.id).jobIds, []);
  assert.equal(getBatch(store, batch.id).status, 'confirmed');
});

test('queued删除取消未开始任务，运行中拒绝且其他两题正常完成', async t => {
  const { store, job } = fixture(t);
  const one = job('one', undefined, 'queued'), two = job('two', undefined, 'queued'), pending = job('pending', undefined, 'queued');
  const calls = [], finish = new Map();
  const queue = createAnalysisQueue({ store, analyze: options => { calls.push(options.note); return new Promise(resolve => finish.set(options.note, resolve)); } });
  queue.run();
  assert.throws(() => store.deleteJob(one.id), /正在分析/);
  store.deleteJob(pending.id); queue.run();
  finish.get('one')(result('one')); finish.get('two')(result('two')); await queue.whenIdle(); await tick();
  assert.deepEqual(calls, ['one', 'two']);
  assert.equal(store.state.jobs.some(item => item.id === pending.id), false);
  assert.equal(store.state.jobs.find(item => item.id === one.id).status, 'completed');
  assert.equal(store.state.jobs.find(item => item.id === two.id).status, 'completed');
  assert.deepEqual(queue.status(), { concurrency: 2, running: 0, queued: 0, completed: 2, failed: 0 });
});

test('删除事务失败时批次引用、收录统计和内存对象全部回滚', t => {
  const { store, image, job } = fixture(t);
  const target = job('删除回滚'); store.confirmJob(target.id, 'circle', ['equation'], [store.labels()[0].id]);
  const batch = createBatch(store, { sourceImageIds: [image.id], provider: 'codex', model: 'fake-model', effort: 'high' });
  store.db.prepare("UPDATE import_batches SET status='confirmed',job_ids=? WHERE id=?").run(JSON.stringify([target.id]), batch.id);
  const beforeBatch = getBatch(store, batch.id), beforeRecord = store.record(target.id), array = store.state.jobs;
  store.db.exec("CREATE TEMP TRIGGER reject_job_delete BEFORE DELETE ON jobs BEGIN SELECT RAISE(ABORT,'simulated delete failure'); END");
  assert.throws(() => store.deleteJob(target.id), /simulated delete failure/);
  assert.equal(store.state.jobs, array);
  assert.equal(store.state.jobs.find(item => item.id === target.id), target);
  assert.deepEqual(getBatch(store, batch.id), beforeBatch);
  assert.deepEqual(store.record(target.id), beforeRecord);
  assert.equal(store.overview().stats.total, 1);
  assert.ok(existsSync(store.imagePath(image.id)));
});

test('删除参数校验、不存在及重复删除明确报错，不影响其他记录', t => {
  const { store, job } = fixture(t);
  const target = job('已失败题', undefined, 'failed'), other = job('保留题');
  for (const id of [null, {}, '../data', '']) assert.throws(() => store.deleteJob(id), /编号无效/);
  assert.throws(() => store.deleteJob('11111111-1111-4111-8111-111111111111'), /不存在/);
  store.deleteJob(target.id);
  assert.throws(() => store.deleteJob(target.id), /不存在/);
  assert.equal(store.state.jobs.find(item => item.id === other.id), other);
});
