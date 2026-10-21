import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalStore } from './local-store.mjs';
import { normalizeReview, normalizeReviewAnalysis, validatedPaperQuestion } from '../lib/analysis-review.mjs';

const original = (changes = {}) => ({
  title: '模型原始标题', recognizedQuestion: '已知条件。\n(1)求值。\n(2)证明。',
  knowledgeCategory: '方程', relatedKnowledgeCategories: ['圆'], knowledgePoints: ['方程', '圆'],
  originalWorkSummary: '学生的原始作答', correctionSummary: '红笔订正', correctApproach: '正确解答',
  commonMistakeWarning: '核对全部条件', uncertainReadings: [],
  errors: [{ label: '运算错误', location: '(1)', evidence: '计算步骤', explanation: '加法有误', advice: '重新核对', certainty: 'observed' }],
  newLabelSuggestions: [], sourceSubquestionLabels: ['(1)', '(2)'], subquestionReadingUncertain: false,
  ...changes,
});
const review = (analysis, version = 0, expectedCount = null, manuallyVerified = false) => ({ analysis, version, expectedCount, manuallyVerified });

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'math-review-test-'));
  const stores = [];
  const open = () => { const store = new LocalStore(root); stores.push(store); return store; };
  const store = open();
  const images = [store.addImage('a.jpg', Buffer.from([255, 216, 255, 0])), store.addImage('b.jpg', Buffer.from([255, 216, 255, 0]))];
  const completed = (analysis = original(), imageIds = images.map(image => image.id), owner = store) => {
    const job = owner.addJob({ imageIds, model: 'fixture-model', effort: 'high', note: '' });
    job.status = 'completed';
    job.result = { model: 'fixture-model', requestedModel: 'fixture-model', effort: 'high', analyzedAt: '2026-09-07T00:00:00.000Z', usage: { total: 123 }, analysis };
    owner.save();
    return job;
  };
  t.after(() => {
    for (const item of stores) if (item.db.open) item.close();
    for (const file of readdirSync(store.imagesRoot)) unlinkSync(path.join(store.imagesRoot, file));
    rmdirSync(store.imagesRoot);
    for (const file of readdirSync(root)) unlinkSync(path.join(root, file));
    rmdirSync(root);
  });
  return { store, open, images, completed };
}

test('完整人工校对独立存SQLite，重启仍生效，原AI结果及用量逐字保留', t => {
  const { store, open, completed } = fixture(t);
  const job = completed(), raw = JSON.stringify(job.result);
  const analysis = original({ title: '人工标题', recognizedQuestion: '校对后的条件。\n(1)求值。\n(2)证明。', correctApproach: '人工逐步重算的完整解答', approachGuidance: '先用相似转移等腰条件，再按三种等边讨论。', knowledgeExtension: '指定某边为腰时，仅保留该边参与的两种等边关系。' });
  const effective = store.saveReview(job.id, review(analysis, 0, 2, true));
  assert.equal(effective.review.version, 1);
  assert.equal(effective.review.sourceJobId, job.id);
  assert.equal(effective.review.expectedCount, 2);
  assert.equal(effective.review.manuallyVerified, true);
  assert.match(effective.review.updatedAt, /^\d{4}-/);
  assert.equal(effective.result.analysis.correctApproach, analysis.correctApproach);
  assert.deepEqual(effective.originalAnalysis, job.result.analysis);
  assert.equal(JSON.stringify(job.result), raw);
  assert.equal(store.db.prepare('SELECT result_json FROM jobs WHERE id=?').get(job.id).result_json, raw);
  effective.result.analysis.title = '修改返回值不能污染存储';
  effective.originalAnalysis.title = '修改原始副本也不能污染';
  assert.equal(store.effectiveJob(job.id).result.analysis.title, '人工标题');
  assert.equal(JSON.stringify(job.result), raw);
  store.close();
  const restarted = open();
  assert.equal(restarted.effectiveJob(job.id).result.analysis.title, '人工标题');
  assert.equal(restarted.review(job.id).version, 1);
  assert.equal(restarted.effectiveJob(job.id).result.analysis.approachGuidance, analysis.approachGuidance);
  assert.equal(restarted.effectiveJob(job.id).result.analysis.knowledgeExtension, analysis.knowledgeExtension);
  assert.equal(JSON.stringify(restarted.state.jobs.find(item => item.id === job.id).result), raw);
  assert.equal(restarted.db.pragma('foreign_key_check').length, 0);
});

test('同组UUID图片反序及重复重新分析沿用校对，其他组不共享', t => {
  const { store, images, completed } = fixture(t);
  const first = completed();
  store.saveReview(first.id, review(original({ title: '已永久校对' })));
  const second = completed(original({ title: '第二次AI结果' }), [images[1].id, images[0].id, images[1].id]);
  const different = completed(original({ title: '另一组' }), [images[0].id]);
  assert.equal(store.effectiveJob(second).result.analysis.title, '已永久校对');
  assert.equal(store.effectiveJob(second).originalAnalysis.title, '第二次AI结果');
  assert.equal(store.effectiveJob(second).review.sourceJobId, first.id);
  assert.equal(second.result.analysis.title, '第二次AI结果');
  assert.equal(store.review(different.id), null);
  assert.equal(store.effectiveJobs().find(item => item.id === different.id).result.analysis.title, '另一组');
  store.saveReview(second.id, review(original({ title: '新一轮校对' }), 1));
  assert.equal(store.effectiveJob(first.id).result.analysis.title, '新一轮校对');
  assert.equal(store.review(first.id).sourceJobId, second.id);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM analysis_reviews').get().n, 1);
});

test('两个窗口保存同组校对使用共享版本冲突保护，拒绝陈旧与无效版本', t => {
  const { store, open, completed } = fixture(t);
  const job = completed(), other = open();
  assert.equal(other.review(job.id), null);
  store.saveReview(job.id, review(original({ title: '窗口一' })));
  assert.throws(() => other.saveReview(job.id, review(original({ title: '窗口二陈旧改文' }))), /版本已更新/);
  assert.equal(other.review(job.id).analysis.title, '窗口一');
  const updated = other.saveReview(job.id, review(original({ title: '窗口二已刷新' }), 1));
  assert.equal(updated.review.version, 2);
  assert.equal(store.review(job.id).analysis.title, '窗口二已刷新');
  assert.throws(() => store.saveReview(job.id, review(original(), -1)), /版本号/);
  assert.throws(() => store.saveReview(job.id, review(original(), 1.5)), /版本号/);
});

test('保存校对不自动收录，也不改变已有记录类别和错因标签', t => {
  const { store, completed } = fixture(t);
  const job = completed();
  store.saveReview(job.id, review(original({ title: '尚未收录' })));
  assert.equal(store.record(job.id), null);
  const label = store.labels().find(item => item.name === '运算错误');
  store.confirmJob(job.id, 'equation', ['circle'], [label.id]);
  const record = store.record(job.id);
  store.saveReview(job.id, review(original({ title: '修改后仍须独立保存标签', errors: [] }), 1));
  assert.deepEqual(store.record(job.id), record);
});

test('明确漏问阻止收录，依据永久校对而非原AI检查，人工核对可解除', t => {
  const { store, completed } = fixture(t);
  const incomplete = original({ recognizedQuestion: '条件。\n(1)求值。\n(3)证明。', sourceSubquestionLabels: ['(1)', '(2)', '(3)'] });
  const job = completed(incomplete);
  assert.throws(() => store.confirmJob(job.id, 'equation', [], []), /小问尚未核对完整/);
  store.saveReview(job.id, review(original({ recognizedQuestion: '条件。\n(1)求值。\n(2)求面积。\n(3)证明。', sourceSubquestionLabels: ['(1)', '(2)', '(3)'] }), 0, 3));
  assert.doesNotThrow(() => store.confirmJob(job.id, 'equation', [], []));
  store.unconfirmJob(job.id);
  store.saveReview(job.id, review(incomplete, 1, 3));
  assert.throws(() => store.confirmJob(job.id, 'equation', [], []), /小问尚未核对完整/);
  store.saveReview(job.id, review(incomplete, 2, 3, true));
  assert.doesNotThrow(() => store.confirmJob(job.id, 'equation', [], []));
  const effective = store.effectiveJob(job.id);
  assert.throws(() => validatedPaperQuestion(effective, '(1)只留第一问。'), /小问尚未核对完整/, '组卷临时改文不能沿用其他题干的人工核对');
});

test('旧fixture没有小问元数据继续可收录，并兼容旧可选分析字段', t => {
  const { store, completed } = fixture(t);
  const legacyJob = completed({ title: '历史最小结果' });
  assert.doesNotThrow(() => store.confirmJob(legacyJob.id, 'circle', [], []));
  const legacy = original();
  delete legacy.sourceSubquestionLabels;
  delete legacy.subquestionReadingUncertain;
  delete legacy.commonMistakeWarning;
  delete legacy.knowledgeCategory;
  delete legacy.relatedKnowledgeCategories;
  delete legacy.newLabelSuggestions;
  const job = completed(legacy);
  const effective = store.saveReview(job.id, review(legacy));
  assert.equal(effective.result.analysis.commonMistakeWarning, '');
  assert.deepEqual(effective.result.analysis.newLabelSuggestions, []);
  assert.equal(effective.result.analysis.sourceSubquestionLabels, undefined);
});

test('严格校验类型、数组和字数，剔除所有额外键，不写入失败校对', t => {
  const { store, completed } = fixture(t);
  const job = completed();
  for (const analysis of [
    original({ title: '' }), original({ recognizedQuestion: 17 }), original({ recognizedQuestion: 'x'.repeat(20001) }),
    original({ errors: '非法列表' }), original({ errors: Array(51).fill(original().errors[0]) }),
    original({ errors: [{ ...original().errors[0], certainty: 'certain' }] }),
    original({ errors: [{ ...original().errors[0], explanation: {} }] }),
    original({ uncertainReadings: ['正常', {}] }), original({ sourceSubquestionLabels: Array(31).fill('(1)') }),
    original({ subquestionReadingUncertain: 'false' }), original({ newLabelSuggestions: [null] }),
  ]) assert.throws(() => store.saveReview(job.id, review(analysis)));
  for (const expectedCount of [-1, 31, 1.5, '2', undefined]) assert.throws(() => normalizeReview({ ...review(original()), expectedCount }), /数量/);
  assert.throws(() => normalizeReview({ ...review(original()), manuallyVerified: 'false' }), /布尔值/);
  assert.throws(() => normalizeReviewAnalysis([]), /格式/);
  assert.throws(() => normalizeReviewAnalysis(null), /格式/);
  assert.equal(store.review(job.id), null);
  const payload = JSON.parse(JSON.stringify(original()));
  payload.dangerous = { nested: 'ignored' };
  payload.errors[0].extra = 'ignored';
  payload.newLabelSuggestions = [{ name: '新错因', definition: '定义', evidence: '证据', extra: 'ignored' }];
  Object.defineProperty(payload, '__proto__', { value: { polluted: true }, enumerable: true });
  const result = store.saveReview(job.id, review(payload)).result.analysis;
  assert.equal(Object.hasOwn(result, 'dangerous'), false);
  assert.equal(Object.hasOwn(result, '__proto__'), false);
  assert.equal(Object.hasOwn(result.errors[0], 'extra'), false);
  assert.equal(Object.hasOwn(result.newLabelSuggestions[0], 'extra'), false);
  assert.equal({}.polluted, undefined);
});

test('未完成、无结果和不存在的任务不能保存校对', t => {
  const { store, images } = fixture(t);
  const pending = store.addJob({ imageIds: [images[0].id], model: 'fixture-model', effort: 'high', note: '' });
  assert.throws(() => store.saveReview(pending.id, review(original())), /只能校对/);
  pending.status = 'completed'; store.save();
  assert.throws(() => store.saveReview(pending.id, review(original())), /只能校对/);
  assert.throws(() => store.saveReview('does-not-exist', review(original())), /只能校对/);
});

test('空题干可保存草稿但不能人工声明完整或收录', t => {
  const { store, completed } = fixture(t);
  const job = completed();
  assert.throws(() => store.saveReview(job.id, review(original({ recognizedQuestion: '   ' }), 0, null, true)), /题干为空/);
  assert.equal(store.review(job.id), null);
  const draft = store.saveReview(job.id, review(original({ recognizedQuestion: '' })));
  assert.equal(draft.result.analysis.recognizedQuestion, '');
  assert.throws(() => store.confirmJob(job.id, 'equation', [], []), /题干为空/);
});

test('旧版校对请求缺省新元数据时保留原图小问依据', t => {
  const { store, completed } = fixture(t);
  const job = completed(original({ sourceSubquestionLabels: ['(1)', '(2)', '(3)'] }));
  const oldPayload = original({ recognizedQuestion: '(1)仅第一问。' });
  delete oldPayload.sourceSubquestionLabels;
  delete oldPayload.subquestionReadingUncertain;
  const saved = store.saveReview(job.id, review(oldPayload));
  assert.deepEqual(saved.result.analysis.sourceSubquestionLabels, ['(1)', '(2)', '(3)']);
  assert.equal(saved.result.analysis.subquestionReadingUncertain, false);
  assert.throws(() => store.confirmJob(job.id, 'equation', [], []), /小问尚未核对完整/);
});

test('组卷缺省题干使用永久校对，合法临时改文不入库，空文本和临时删问拒绝', t => {
  const { store, completed } = fixture(t);
  const job = completed();
  const saved = store.saveReview(job.id, review(original({ recognizedQuestion: '永久条件。\n(1)求值。\n(2)证明。' }), 0, 2, true));
  const before = JSON.stringify(store.review(job.id));
  assert.equal(validatedPaperQuestion(saved), saved.result.analysis.recognizedQuestion);
  assert.equal(validatedPaperQuestion(saved, null), saved.result.analysis.recognizedQuestion);
  const transient = '临时条件改字。\n(1)求值。\n(2)证明。';
  assert.equal(validatedPaperQuestion(saved, transient), transient);
  assert.throws(() => validatedPaperQuestion(saved, '(1)求值。'), /暂不能组卷/);
  assert.throws(() => validatedPaperQuestion(saved, ''), /题干不能为空/);
  assert.throws(() => validatedPaperQuestion(saved, { malicious: true }), /题干不能为空/);
  assert.throws(() => validatedPaperQuestion(saved, 'x'.repeat(20001)), /20000/);
  assert.equal(JSON.stringify(store.review(job.id)), before);
  assert.equal(job.result.analysis.recognizedQuestion, original().recognizedQuestion);
});
