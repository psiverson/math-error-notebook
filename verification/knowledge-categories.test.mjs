import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { LocalStore } from './local-store.mjs';
import { defaultKnowledgeCategories, KNOWLEDGE_CATEGORY_SEED_VERSION } from '../lib/knowledge-categories.mjs';

const originalAnalysis = title => ({ title, recognizedQuestion: '完整条件。\n(1)求值。\n(2)证明。', knowledgeCategory: '方程', relatedKnowledgeCategories: ['圆'], knowledgePoints: ['方程', '圆'], originalWorkSummary: '原作答', correctionSummary: '', correctApproach: '原AI解答', commonMistakeWarning: '', uncertainReadings: [], errors: [], newLabelSuggestions: [], sourceSubquestionLabels: ['(1)', '(2)'], subquestionReadingUncertain: false });

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'knowledge-categories-test-'));
  const stores = [];
  const open = () => { const store = new LocalStore(root); stores.push(store); return store; };
  const store = open();
  const completed = title => {
    const image = store.addImage(`${title}.jpg`, Buffer.from([255, 216, 255, 0]));
    const job = store.addJob({ imageIds: [image.id], model: 'fake-model', effort: 'high', note: '' });
    job.status = 'completed'; job.result = { model: 'fake-model', effort: 'high', analyzedAt: '2026-10-02T00:00:00.000Z', analysis: originalAnalysis(title) }; store.save();
    return job;
  };
  t.after(() => {
    for (const item of stores) if (item.db.open) item.close();
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    rmSync(root, { recursive: true, force: true });
  });
  return { root, store, open, completed };
}

test('新catalog一次迁移补齐缺失分类，旧17ID、收录记录和已有改名定义保留', t => {
  const { root, store, open, completed } = fixture(t);
  const job = completed('旧库题目'); store.confirmJob(job.id, 'circle', ['equation'], []);
  const original = JSON.stringify(job.result), record = store.record(job.id);
  store.close();
  const legacy = new Database(path.join(root, 'notebook.sqlite'));
  legacy.exec("DELETE FROM meta WHERE key LIKE 'knowledge_categor%'; DROP TABLE knowledge_categories; CREATE TABLE knowledge_categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, definition TEXT NOT NULL, built_in INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL, name_key TEXT NOT NULL UNIQUE)");
  legacy.prepare('INSERT INTO knowledge_categories VALUES(?,?,?,?,?,?)').run('circle', '迁移人工改名分类', '已有人工定义', 1, 0, '迁移人工改名分类');
  legacy.close();
  const migrated = open();
  assert.equal(migrated.categories().length, defaultKnowledgeCategories.length);
  const legacyIds = ['rational', 'equation', 'ratio', 'circle', 'solid', 'algebra', 'inequality', 'parallel', 'congruence', 'radical', 'quadratic-equation', 'linear-function', 'inverse-function', 'quadratic-function', 'similarity', 'trigonometry', 'statistics'];
  for (const id of legacyIds) assert.ok(migrated.categories().some(category => category.id === id), `保留 ${id}`);
  assert.equal(migrated.categories().find(category => category.id === 'circle').name, '迁移人工改名分类');
  assert.equal(migrated.categories().find(category => category.id === 'circle').definition, '已有人工定义');
  assert.deepEqual(migrated.record(job.id), record);
  assert.equal(JSON.stringify(migrated.state.jobs.find(item => item.id === job.id).result), original);
  assert.deepEqual(migrated.overview().stats.knowledge.map(category => [category.id, category.name, category.count]), [['circle', '迁移人工改名分类', 1]]);
  assert.equal(migrated.db.pragma('foreign_key_check').length, 0);
});

test('新增分类用稳定UUID，改名定义及动态确认统计重启后保留', t => {
  const { store, open, completed } = fixture(t);
  const category = store.addCategory('  自定义综合问题  ', '综合使用多个数学方法。');
  assert.match(category.id, /^[0-9a-f-]{36}$/); assert.equal(category.builtIn, false);
  assert.equal(category.name, '自定义综合问题');
  const job = completed('新增分类题'); store.confirmJob(job.id, category.id, ['circle', category.id, 'circle'], []);
  assert.deepEqual(store.record(job.id).relatedCategories, ['circle']);
  store.updateCategory(category.id, { name: '综合应用', definition: '按条件选择解题方法。' });
  assert.deepEqual(store.overview().stats.knowledge.map(item => [item.id, item.name, item.count]), [[category.id, '综合应用', 1]]);
  store.close(); const restarted = open();
  assert.deepEqual(restarted.categories().find(item => item.id === category.id), { id: category.id, name: '综合应用', definition: '按条件选择解题方法。', builtIn: false });
  assert.equal(restarted.record(job.id).primaryCategory, category.id);
  assert.equal(restarted.overview().stats.total, 1);
});

test('合并分类同时更新主关联、去重且关联不含主分类，统计标签及原AI人工校对不变', t => {
  const { store, completed } = fixture(t);
  const a = completed('主源关联目标'), b = completed('主目标关联源'), c = completed('另一主关联两者');
  const label = store.labels()[0];
  store.confirmJob(a.id, 'circle', ['equation', 'ratio'], [label.id]);
  store.confirmJob(b.id, 'equation', ['circle'], [label.id]);
  store.confirmJob(c.id, 'ratio', ['circle', 'equation'], []);
  store.saveReview(a.id, { analysis: { ...a.result.analysis, title: '人工标题' }, version: 0, expectedCount: 2, manuallyVerified: true });
  const raw = store.state.jobs.map(job => [job.id, JSON.stringify(job.result)]);
  const review = JSON.stringify(store.review(a.id));
  const labels = store.records().map(record => [record.jobId, record.labels]);
  store.mergeCategory('circle', 'equation');
  assert.equal(store.categories().some(category => category.id === 'circle'), false);
  assert.equal(store.record(a.id).primaryCategory, 'equation');
  assert.deepEqual(store.record(a.id).relatedCategories, ['ratio']);
  assert.equal(store.record(b.id).primaryCategory, 'equation');
  assert.deepEqual(store.record(b.id).relatedCategories, []);
  assert.equal(store.record(c.id).primaryCategory, 'ratio');
  assert.deepEqual(store.record(c.id).relatedCategories, ['equation']);
  assert.equal(store.overview().stats.total, 3);
  assert.deepEqual(store.overview().stats.knowledge.map(item => [item.id, item.count]), [['equation', 2], ['ratio', 1]]);
  assert.deepEqual(store.overview().stats.errors.map(item => item.count), [2]);
  assert.deepEqual(store.state.jobs.map(job => [job.id, JSON.stringify(job.result)]), raw);
  assert.equal(JSON.stringify(store.review(a.id)), review);
  assert.deepEqual(store.records().map(record => [record.jobId, record.labels]), labels);
  assert.throws(() => store.confirmJob(a.id, 'circle', [], []), /主知识分类/);
  assert.equal(store.db.pragma('foreign_key_check').length, 0);
});

test('分类合并多表事务失败全部回滚', t => {
  const { store, completed } = fixture(t);
  const job = completed('合并回滚'); store.confirmJob(job.id, 'circle', ['equation'], []);
  const before = store.record(job.id);
  store.db.exec("CREATE TEMP TRIGGER reject_category_delete BEFORE DELETE ON knowledge_categories WHEN OLD.id='circle' BEGIN SELECT RAISE(ABORT,'simulated merge failure'); END");
  assert.throws(() => store.mergeCategory('circle', 'equation'), /simulated merge failure/);
  assert.deepEqual(store.record(job.id), before);
  assert.ok(store.categories().some(category => category.id === 'circle'));
  assert.equal(store.overview().stats.knowledge[0].id, 'circle');
});

test('已用主分类和关联分类拒绝删除，未用分类可删且最后一个必须保留', t => {
  const { store, completed } = fixture(t);
  const job = completed('删除限制'); store.confirmJob(job.id, 'circle', ['equation'], []);
  assert.throws(() => store.deleteCategory('circle'), /已被错题使用/);
  assert.throws(() => store.deleteCategory('equation'), /已被错题使用/);
  const extra = store.addCategory('未用分类', ''); store.deleteCategory(extra.id);
  assert.equal(store.categories().some(category => category.id === extra.id), false);
  store.unconfirmJob(job.id);
  for (const category of store.categories()) if (category.id !== 'circle') store.deleteCategory(category.id);
  assert.equal(store.categories().length, 1);
  assert.throws(() => store.deleteCategory('circle'), /至少保留一个/);
});

test('校验空值控制字符长度和不区分大小写的重复，失败修改不污染原分类', t => {
  const { store } = fixture(t);
  const first = store.addCategory('Ratio Test', '定义');
  assert.throws(() => store.addCategory('ratio test', ''), /名称已存在/);
  assert.throws(() => store.addCategory('Ｒatio Test', ''), /名称已存在/);
  const unicode = store.addCategory('Ärea', '');
  assert.throws(() => store.addCategory('ärea', ''), /名称已存在/);
  for (const [name, definition] of [['', ''], ['   ', ''], ['x'.repeat(61), ''], ['a\nb', ''], ['a\u0000b', ''], ['a\u202Eb', ''], ['正常分类', 'x'.repeat(2001)], ['正常分类', 'a\u0000b'], [null, ''], ['正常分类', {}]]) assert.throws(() => store.addCategory(name, definition));
  const multiline=store.addCategory('多行说明','第一行\n第二行\t补充');
  assert.equal(multiline.definition,'第一行\n第二行\t补充');
  const other = store.addCategory('另一名称', '原定义');
  assert.throws(() => store.updateCategory(other.id, { name: 'RATIO TEST', definition: '不能写入' }), /名称已存在/);
  assert.equal(store.categories().find(category => category.id === other.id).definition, '原定义');
  assert.throws(() => store.updateCategory(first.id, { name: '正常', definition: null }), /分类定义/);
  assert.throws(() => store.mergeCategory(first.id, first.id), /两个不同分类/);
  assert.throws(() => store.mergeCategory(first.id, 'missing'), /分类不存在/);
  assert.throws(() => store.deleteCategory('missing'), /分类不存在/);
  assert.ok(store.categories().some(category => category.id === unicode.id));
});

test('分类最多200项限制在事务中执行', t => {
  const { store } = fixture(t);
  while (store.categories().length < 200) store.addCategory(`新增-${store.categories().length}`, '');
  assert.equal(store.categories().length, 200);
  assert.throws(() => store.addCategory('超过上限', ''), /最多保留 200/);
  assert.equal(store.categories().length, 200);
});

test('重启和再次种子版本迁移不复活已删或合并builtin，也不覆盖改名', t => {
  const { store, open } = fixture(t);
  store.deleteCategory('rational'); store.mergeCategory('circle', 'equation');
  store.updateCategory('equation', { name: '用户方程名称', definition: '用户保留定义' });
  const before = store.categories();
  // Force the catalog migration entrypoint again, keeping the per-ID markers.
  store.db.prepare('DELETE FROM meta WHERE key=?').run(`knowledge_categories_seeded:${KNOWLEDGE_CATEGORY_SEED_VERSION}`);
  store.seedCategories();
  assert.deepEqual(store.categories(), before);
  assert.ok(store.db.prepare('SELECT 1 FROM meta WHERE key=?').get('knowledge_category_seeded:rational'));
  store.close(); const restarted = open();
  assert.deepEqual(restarted.categories(), before);
  assert.equal(restarted.categories().some(category => category.id === 'rational' || category.id === 'circle'), false);
  assert.equal(restarted.categories().find(category => category.id === 'equation').definition, '用户保留定义');
});
