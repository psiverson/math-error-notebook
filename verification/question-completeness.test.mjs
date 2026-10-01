import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectQuestionCompleteness } from '../lib/question-completeness.mjs';

const inspected = (recognizedQuestion, sourceSubquestionLabels = ['(1)', '(2)'], subquestionReadingUncertain = false) => ({ recognizedQuestion, sourceSubquestionLabels, subquestionReadingUncertain });

test('all question numbering styles retain each full subquestion, including the same paragraph and wrapped text', () => {
  for (const question of ['如图。（1）求角 A 的大小；（2）证明两边相等。', '已知 x。（1）\n求 x；\n（2）\n计算 y。', '(1) 求 x。 (2) 证明结论。', '①计算 x；②证明结论。', '第1问 求 x。\n第2问 证明结论。', '（一）求 x；（二）证明结论。', '（１）求 x；（２）证明结论。']) {
    const result = inspectQuestionCompleteness(inspected(question));
    assert.equal(result.status, 'complete', question);
    assert.deepEqual(result.detectedLabels, ['(1)', '(2)']);
    assert.equal(result.blocking, false);
  }
});

test('equation numbers, math parentheses and references are not subquestion headings', () => {
  const question = '已知 \\(f(1)=2\\)。\n\\[x+y=3\\] (1)\n(1)式与(2)式相减。\n由 (1) 式得结论。\n根据第1问求出结果。利用 (2) 计算另一项。\n(1)+(2)=3。\n（1）求 \\(x(1)+1\\)；（2）计算 \\(y(2)\\)。';
  const result = inspectQuestionCompleteness(inspected(question));
  assert.deepEqual(result.detectedLabels, ['(1)', '(2)']);
  assert.equal(result.status, 'complete');
  const formulas = inspectQuestionCompleteness(inspected('求 \\(f(1)\\)。\n\\[(1) x=2\\]\n$$ y=3 (2) $$', []));
  assert.deepEqual(formulas.detectedLabels, []);
  assert.equal(formulas.status, 'complete');
});

test('independent source observations find a last subquestion that the recognized question omitted', () => {
  const result = inspectQuestionCompleteness(inspected('（1）求 x；（2）证明结论。', ['（1）', '②', '第3问']));
  assert.deepEqual(result.expectedLabels, ['(1)', '(2)', '(3)']);
  assert.deepEqual(result.missingLabels, ['(3)']);
  assert.equal(result.status, 'needs_review');
  assert.equal(result.blocking, true);
  assert.ok(result.issues.some(issue => issue.includes('缺少小问 (3)')));
});

test('numbering gaps and empty subquestion text produce concrete review notices', () => {
  const gap = inspectQuestionCompleteness(inspected('(1)求 x；(3)证明结论。', ['(1)', '(3)']));
  assert.deepEqual(gap.missingLabels, ['(2)']);
  assert.ok(gap.issues.some(issue => issue.includes('编号有缺口 (2)')));
  assert.equal(gap.blocking, true);
  const empty = inspectQuestionCompleteness(inspected('(1)\n(2)求 y。'));
  assert.ok(empty.issues.some(issue => issue.includes('小问 (1) 只有编号')));
  assert.equal(empty.blocking, true);
});

test('manual expected count adds expected questions and allows a problem without observed subquestions', () => {
  const result = inspectQuestionCompleteness(inspected('(1)求 x。', ['(1)']), { expectedCount: 3 });
  assert.deepEqual(result.expectedLabels, ['(1)', '(2)', '(3)']);
  assert.deepEqual(result.missingLabels, ['(2)', '(3)']);
  assert.ok(result.issues.some(issue => issue.includes('人工设置为 3 个小问，题干识别出 1 个')));
  assert.equal(result.blocking, true);
  const zero = inspectQuestionCompleteness(inspected('计算此式。', []), { expectedCount: 0 });
  assert.equal(zero.status, 'complete');
  assert.deepEqual(zero.expectedLabels, []);
  assert.equal(zero.blocking, false);
  const extra = inspectQuestionCompleteness(inspected('(1)求 x；(2)计算 y；(3)证明。', ['(1)', '(2)', '(3)']), { expectedCount: 2 });
  assert.deepEqual(extra.expectedLabels, ['(1)', '(2)', '(3)']);
  assert.ok(extra.issues.some(issue => issue.includes('超出人工设置范围的小问 (3)')));
  assert.equal(extra.blocking, true);
});

test('lowering manual count cannot hide a known omitted source subquestion', () => {
  const analysis = inspected('(1)求 x；(2)证明结论。', ['(1)', '(2)', '(3)']);
  const reduced = inspectQuestionCompleteness(analysis, { expectedCount: 2, manuallyVerified: false });
  assert.equal(reduced.status, 'needs_review');
  assert.equal(reduced.blocking, true);
  assert.deepEqual(reduced.detectedLabels, ['(1)', '(2)']);
  assert.deepEqual(reduced.expectedLabels, ['(1)', '(2)', '(3)']);
  assert.deepEqual(reduced.missingLabels, ['(3)']);
  assert.ok(reduced.issues.some(issue => issue.includes('缺少小问 (3)')));
  assert.ok(reduced.issues.some(issue => issue.includes('人工设置为 2 个小问，原图观察记录为 3 个')));
  const verified = inspectQuestionCompleteness(analysis, { expectedCount: 2, manuallyVerified: true });
  assert.equal(verified.status, 'verified');
  assert.equal(verified.blocking, false);
  assert.deepEqual(verified.missingLabels, ['(3)']);
});

test('zero manual count cannot hide source questions after their headings are removed', () => {
  const analysis = inspected('已知 x，求其值并证明结论。', ['(1)', '(2)', '(3)']);
  const result = inspectQuestionCompleteness(analysis, { expectedCount: 0 });
  assert.deepEqual(result.detectedLabels, []);
  assert.deepEqual(result.expectedLabels, ['(1)', '(2)', '(3)']);
  assert.deepEqual(result.missingLabels, ['(1)', '(2)', '(3)']);
  assert.equal(result.blocking, true);
  assert.equal(result.status, 'needs_review');
  const legacy = inspectQuestionCompleteness({ recognizedQuestion: analysis.recognizedQuestion }, { expectedCount: 0 });
  assert.equal(legacy.blocking, false, 'legacy results without source evidence remain compatible');
  assert.equal(inspectQuestionCompleteness(analysis, { expectedCount: 0, manuallyVerified: true }).blocking, false);
});

test('observed evidence still blocks omissions when its optional reading flag is absent', () => {
  const result = inspectQuestionCompleteness({ recognizedQuestion: '(1)求 x。', sourceSubquestionLabels: ['(1)', '(2)'] });
  assert.deepEqual(result.missingLabels, ['(2)']);
  assert.equal(result.blocking, true);
});

test('uncertain source readings require review without claiming a proven omission', () => {
  const result = inspectQuestionCompleteness(inspected('(1)求 x；(2)求 y。', ['(1)', '(2)'], true));
  assert.equal(result.status, 'needs_review');
  assert.equal(result.blocking, false);
  assert.deepEqual(result.missingLabels, []);
});

test('old records and minimal historical title fixtures stay usable without reanalysis', () => {
  for (const old of [{ title: '历史题目' }, { recognizedQuestion: '(1)求 x；(3)求 y。' }, null]) {
    const result = inspectQuestionCompleteness(old);
    assert.equal(result.status, 'needs_review');
    assert.equal(result.blocking, false);
    assert.ok(result.issues.some(issue => issue.includes('没有原图小问检查信息')));
  }
  const manuallyCounted = inspectQuestionCompleteness({ title: '历史题目' }, { expectedCount: 2 });
  assert.equal(manuallyCounted.blocking, true);
});

test('manual image comparison overrides parsing warnings and blocking while retaining the evidence', () => {
  const result = inspectQuestionCompleteness(inspected('(1)求 x；(3)求 y。', ['(1)', '(2)', '(3)'], true), { expectedCount: 3, manuallyVerified: true });
  assert.equal(result.status, 'verified');
  assert.equal(result.blocking, false);
  assert.deepEqual(result.missingLabels, ['(2)']);
  assert.ok(result.issues.length);
});

test('new records with an empty full question block, while malformed source markers get a review notice', () => {
  assert.equal(inspectQuestionCompleteness(inspected('', [])).blocking, true);
  const malformed = inspectQuestionCompleteness(inspected('计算。', ['未知小问']));
  assert.equal(malformed.status, 'needs_review');
  assert.ok(malformed.issues.some(issue => issue.includes('无法识别的小问标记')));
  const bound = inspectQuestionCompleteness(inspected('(1)求 x。', ['(1)']), { expectedCount: 30 });
  assert.equal(bound.expectedLabels.length, 30);
  assert.equal(bound.missingLabels.length, 29);
});
