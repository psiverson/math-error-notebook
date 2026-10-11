import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { matchHomeworkAnswers } from './homework-answer-match.mjs';
import {
  homeworkMatchCandidates, retrieveHomeworkCandidates, verifyHomeworkDecisions,
  homeworkCandidateCompatible, normalizeHomeworkText,
} from '../lib/homework-answer-match.mjs';

// The photographed geometry question has two numbered groups, with two targets
// nested in (1). Bank and homework recognition need not choose the same groups.
const stem = '在等腰直角△ABC中，∠C=90°，AC=4，点D为射线CB上一动点（点D不与点B、C重合），以AD为腰且在AD的右侧作等腰直角△ADF，∠ADF=90°，射线AB与射线FD交于点E，连接BF。';
const parent = '如图所示，当点D在线段CB上时，';
const proof = '求证：△ACD∽△ABF。';
const functionTarget = '设CD=x，tan∠BFD=y，求y关于x的函数解析式，并写出x的取值范围。';
const finalTarget = '当AB=2BE时，求CD的长。';
const options = { studentImage: 'student.png', provider: 'minimax', model: 'mock-vision', effort: 'standard', note: '' };

function groupedAnswer(overrides = {}) {
  return {
    id: randomUUID(), documentId: randomUUID(), version: 2, reviewStatus: 'verified',
    title: '2023静安25题', source: '2023年上海静安区初三中考一模', questionNumber: '25',
    commonStem: stem, sharedSolution: '', warnings: [], regions: [],
    expectedSubquestionLabels: ['(1)', '(2)'],
    subquestions: [
      { id: randomUUID(), label: '(1)', prompt: `${parent}\n①${proof}\n②${functionTarget}`, answer: '已核对答案', solution: '已核对证明和函数过程' },
      { id: randomUUID(), label: '(2)', prompt: finalTarget, answer: '已核对长度', solution: '已核对求解过程' },
    ], ...overrides,
  };
}
function queryFrom(answer, overrides = {}) {
  return {
    source: answer.source, sourceCertain: true, questionNumber: answer.questionNumber,
    questionNumberCertain: true, commonStem: answer.commonStem,
    subquestions: answer.subquestions.map(({ label, prompt }) => ({ label, prompt })),
    expectedSubquestionLabels: answer.expectedSubquestionLabels,
    complete: true, uncertainties: [], ...overrides,
  };
}
function flattenedQuery(answer, repeatParent = false) {
  return queryFrom(answer, {
    subquestions: [
      { label: '(1)①', prompt: `${parent}${proof}` },
      { label: '(1)②', prompt: `${repeatParent ? parent : ''}${functionTarget}` },
      { label: '(2)', prompt: finalTarget },
    ], expectedSubquestionLabels: ['(1)①', '(1)②', '(2)'],
  });
}
function observed(query) {
  return { observedProblemCount: 1, countCertain: true, problems: [query], uncertainties: [] };
}
function decisions(candidates, overrides = {}) {
  return {
    recognitionConfirmed: true,
    decisions: candidates.map(candidate => ({
      problemId: candidate.problemId, version: candidate.version, verdict: 'match',
      sourceRelation: 'same', allConditionsMatch: true, allSubquestionsMatch: true,
      photoComplete: true, evidence: '全部数学条件和三个实际求解目标一致，仅小问分组不同。',
      uncertainties: [], ...overrides,
    })),
  };
}

test('同题父小问分组与三个展开小问均能进入文字核实候选', () => {
  const answer = groupedAnswer(), candidates = homeworkMatchCandidates([answer]);
  for (const repeatedContext of [false, true]) {
    const query = flattenedQuery(answer, repeatedContext);
    assert.equal(homeworkCandidateCompatible(query, candidates[0]), true);
    assert.deepEqual(retrieveHomeworkCandidates(query, candidates).candidates.map(item => item.problemId), [answer.id]);
    assert.deepEqual(verifyHomeworkDecisions(decisions(candidates), query, candidates).map(item => item.problemId), [answer.id]);
  }
});

test('相同完整题目从展开答案反向匹配父小问分组，不依赖数组长度和逐索引题问', () => {
  const grouped = groupedAnswer(), flat = flattenedQuery(grouped);
  const answer = groupedAnswer({
    subquestions: flat.subquestions.map(part => ({ ...part, id: randomUUID(), answer: '已核对答案', solution: '' })),
    expectedSubquestionLabels: flat.expectedSubquestionLabels,
  });
  const candidates = homeworkMatchCandidates([answer]), query = queryFrom(grouped);
  assert.deepEqual(retrieveHomeworkCandidates(query, candidates).candidates.map(item => item.problemId), [answer.id]);
  assert.equal(verifyHomeworkDecisions(decisions(candidates), query, candidates).length, 1);
});

test('小问分组不同回原图核实，匹配采用原库题版本且不发送教师答案', async () => {
  const answer = groupedAnswer(), query = flattenedQuery(answer, true); let calls = 0;
  const result = await matchHomeworkAnswers({ ...options, candidates: [answer] }, { minimax: async input => {
    calls++;
    if (calls === 1) {
      assert.deepEqual(input.images, [path.resolve(options.studentImage)]);
      assert.ok(!input.prompt.includes(answer.id));
      return { data: observed(query) };
    }
    assert.equal(calls, 2);
    assert.deepEqual(input.images, [path.resolve(options.studentImage)]);
    assert.ok(input.prompt.includes(answer.id));
    assert.ok(!input.prompt.includes(answer.subquestions[0].solution));
    return { data: {...decisions(homeworkMatchCandidates([answer])),question:query} };
  } });
  assert.equal(calls, 2);
  assert.equal(result.mode, 'library');
  assert.deepEqual(result.matches.map(item => [item.problemId, item.version]), [[answer.id, 2]]);
});

test('三角形、角、相似和角度的纯数学排版等价，保留指数下标及变量大小写', () => {
  assert.equal(normalizeHomeworkText('△ABC，∠C=90°，△ACD∽△ABF。'),
    normalizeHomeworkText('\\(\\triangle ABC, \\angle C=90^{\\circ}, \\triangle ACD\\sim\\triangle ABF\\)。'));
  for (const [left, right] of [['x²', 'x2'], ['a₁', 'a1'], ['x', 'X'], ['∠BFD', '∠BDF'], ['x=-4', 'x=4']]) {
    assert.notEqual(normalizeHomeworkText(left), normalizeHomeworkText(right));
  }
});

test('同小问结构仅LaTeX数学符号排版变化可直接匹配，不调用第二次模型', async () => {
  const answer = groupedAnswer();
  const tex = value => value.replaceAll('△', '\\triangle ').replaceAll('∠', '\\angle ').replaceAll('∽', '\\sim ').replaceAll('90°', '90^{\\circ}');
  const query = queryFrom(answer, {
    commonStem: tex(answer.commonStem),
    subquestions: answer.subquestions.map(({ label, prompt }) => ({ label, prompt: tex(prompt) })),
  });
  let calls = 0;
  const result = await matchHomeworkAnswers({ ...options, candidates: [answer] }, { minimax: async () => {
    assert.equal(++calls, 1);
    return { data: observed(query) };
  } });
  assert.equal(calls, 1);
  assert.equal(result.mode, 'library');
  assert.equal(result.matches[0].problemId, answer.id);
});

test('来源和大题号不确定不阻断完整清晰的数学题面匹配', async () => {
  const answer = groupedAnswer();
  for (const overrides of [
    { source: '2023静安？', sourceCertain: false },
    { questionNumber: '', questionNumberCertain: false },
    { source: '', sourceCertain: false, questionNumber: '', questionNumberCertain: false },
  ]) {
    let calls = 0;
    const result = await matchHomeworkAnswers({ ...options, candidates: [answer] }, { minimax: async () => {
      assert.equal(++calls, 1);
      return { data: observed(queryFrom(answer, overrides)) };
    } });
    assert.equal(result.mode, 'library');
    assert.equal(calls, 1);
  }
});

test('裁切或数学条件仍有疑点时不配库，不把不可靠转录作为已确认题面', async () => {
  const answer = groupedAnswer();
  for (const override of [
    { complete: false, uncertainties: ['照片右边缘裁切，原题条件不完整'] },
    { uncertainties: ['AC的数值可能为4或9，需补拍核对'] },
    { expectedSubquestionLabels: ['(1)', '(2)', '(3)'] },
  ]) {
    let calls = 0;
    const result = await matchHomeworkAnswers({ ...options, candidates: [answer] }, { minimax: async () => {
      calls++;
      return { data: calls===1?observed(queryFrom(answer, override)):{...decisions(homeworkMatchCandidates([answer])),question:queryFrom(answer,override)} };
    } });
    assert.equal(result.mode, 'model');
    assert.deepEqual(result.matches, []);
    assert.equal(calls, 2);
  }
});

test('展开识别遗漏嵌套②不能被假阳性的模型核实结果放行', () => {
  const answer = groupedAnswer(), candidates = homeworkMatchCandidates([answer]);
  const query = flattenedQuery(answer);
  query.subquestions = query.subquestions.filter(part => part.label !== '(1)②');
  query.expectedSubquestionLabels = query.subquestions.map(part => part.label);
  assert.deepEqual(verifyHomeworkDecisions(decisions(candidates), query, candidates), []);
});

test('小问重新分组不抹掉数值、比例和关系符号的明确差异', () => {
  const answer = groupedAnswer(), candidates = homeworkMatchCandidates([answer]);
  for (const [find, replace] of [['AC=4', 'AC=5'], ['90°', '60°'], ['AB=2BE', 'AB=3BE'], ['AB=2BE', 'AB<2BE']]) {
    const query = flattenedQuery(answer);
    query.commonStem = query.commonStem.replace(find, replace);
    query.subquestions = query.subquestions.map(part => ({ ...part, prompt: part.prompt.replace(find, replace) }));
    assert.equal(homeworkCandidateCompatible(query, candidates[0]), false, `${find} → ${replace}`);
    assert.deepEqual(verifyHomeworkDecisions(decisions(candidates), query, candidates), [], `${find} → ${replace}`);
  }
});

test('角的顶点顺序及变量大小写改变不因题干相似或正向核实声明而匹配', () => {
  const answer = groupedAnswer(), candidates = homeworkMatchCandidates([answer]);
  for (const [find, replace] of [['∠BFD', '∠BDF'], ['CD=x', 'CD=X']]) {
    const query = flattenedQuery(answer);
    query.subquestions = query.subquestions.map(part => ({ ...part, prompt: part.prompt.replace(find, replace) }));
    assert.equal(homeworkCandidateCompatible(query, candidates[0]), false, `${find} → ${replace}`);
    assert.deepEqual(verifyHomeworkDecisions(decisions(candidates), query, candidates), [], `${find} → ${replace}`);
  }
});

test('层级差异不降低模型明确否定、疑点和缺小问声明的效力', () => {
  const answer = groupedAnswer(), candidates = homeworkMatchCandidates([answer]), query = flattenedQuery(answer);
  for (const override of [
    { verdict: 'no_match' }, { verdict: 'uncertain' }, { allConditionsMatch: false },
    { allSubquestionsMatch: false }, { photoComplete: false }, { uncertainties: ['小问归属不清楚'] },
  ]) assert.deepEqual(verifyHomeworkDecisions(decisions(candidates, override), query, candidates), []);
});

test('同内容跨来源副本去重且不同数学条件的同题号题目不成为唯一答案', () => {
  const answer = groupedAnswer(), duplicate = groupedAnswer({ source: '不同来源', questionNumber: '19' });
  const different = groupedAnswer({ commonStem: stem.replace('AC=4', 'AC=5') });
  const candidates = homeworkMatchCandidates([answer, duplicate, different]);
  const shortlist = retrieveHomeworkCandidates(flattenedQuery(answer), candidates).candidates;
  assert.equal(shortlist.length, 2);
  const matched = verifyHomeworkDecisions(decisions(shortlist), flattenedQuery(answer), shortlist);
  assert.equal(matched.length, 1);
  assert.ok([answer.id, duplicate.id].includes(matched[0].problemId));
  assert.notEqual(matched[0].problemId, different.id);
});

test('文字排版归一不得将粗体向量当作标量或将复合运算符当作角度', () => {
  assert.notEqual(normalizeHomeworkText('已知向量\\mathbf{v}=2\\mathbf{u}'),
    normalizeHomeworkText('已知向量v=2u'));
  assert.notEqual(normalizeHomeworkText('求函数f\\circ g的表达式'),
    normalizeHomeworkText('求函数f°g的表达式'));
});

test('整体数字集合相同但数值所属条件交换，不接受假阳性的核实结果', () => {
  const answer = groupedAnswer(), candidates = homeworkMatchCandidates([answer]);
  const query = flattenedQuery(answer);
  // Both still contain the exact same values 2, 4, and 90; they belong to
  // different conditions, so an unordered numeric vocabulary is insufficient.
  query.commonStem = query.commonStem.replace('AC=4', 'AC=2');
  query.subquestions = query.subquestions.map(part => ({ ...part, prompt: part.prompt.replace('AB=2BE', 'AB=4BE') }));
  assert.deepEqual(verifyHomeworkDecisions(decisions(candidates), query, candidates), []);
});

test('已出现过的几何字母不能掩盖已知长度条件的对象变化', () => {
  const answer = groupedAnswer(), candidates = homeworkMatchCandidates([answer]);
  const query = flattenedQuery(answer);
  // AD already occurs several times elsewhere, while AC remains in the proof.
  query.commonStem = query.commonStem.replace('AC=4', 'AD=4');
  assert.deepEqual(verifyHomeworkDecisions(decisions(candidates), query, candidates), []);
});

test('公式数字集合相同但指数与系数交换，不能将二次函数和三次函数匹配', () => {
  const answer = groupedAnswer({
    commonStem: '在平面直角坐标系中，已知函数y=x^2+3x+4，点A在此函数图象上，点B在x轴上，连接AB。',
    subquestions: [{ id: randomUUID(), label: '(1)', prompt: '求此函数图象与y轴的交点坐标。', answer: '(0,4)', solution: '令x=0。' }],
    expectedSubquestionLabels: ['(1)'],
  });
  const candidates = homeworkMatchCandidates([answer]), query = queryFrom(answer);
  query.commonStem = query.commonStem.replace('x^2+3x', 'x^3+2x');
  assert.deepEqual(verifyHomeworkDecisions(decisions(candidates), query, candidates), []);
});

test('一对数学定界符跨多个逗号分隔条件，不因分片后残留定界符而漏匹配', async () => {
  const answer = groupedAnswer(), candidates = homeworkMatchCandidates([answer]);
  const query = queryFrom(answer, {
    commonStem: stem.replace('∠C=90°，AC=4', '$\\angle C=90^{\\circ}, AC=4$'),
  });
  assert.equal(normalizeHomeworkText(query.commonStem), normalizeHomeworkText(answer.commonStem));
  assert.equal(homeworkCandidateCompatible(query, candidates[0]), true);
  let calls = 0;
  const result = await matchHomeworkAnswers({ ...options, candidates: [answer] }, { minimax: async () => {
    assert.equal(++calls, 1);
    return { data: observed(query) };
  } });
  assert.equal(result.mode, 'library');
  assert.equal(calls, 1);
});
