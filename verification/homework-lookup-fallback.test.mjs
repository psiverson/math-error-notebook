import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  normalizeLabel, homeworkMatchCandidates, lookupFailureResolution,
} from '../lib/homework-answer-match.mjs';
import { matchHomeworkAnswers } from './homework-answer-match.mjs';
import { AnswerLibraryStore } from '../lib/answer-library-store.mjs';
import { HomeworkStore, createHomeworkQueue } from '../lib/homework-store.mjs';
import { createHomeworkLibraryPipeline, homeworkAnswerCandidates, selectHomeworkAnswers } from '../lib/homework-answer-library.mjs';
import { createLibraryAnalysis } from '../lib/analysis-answer-library.mjs';

const keys = ['title', 'source', 'questionNumber', 'grade', 'commonStem', 'sharedSolution', 'diagramNotes', 'subquestions', 'expectedSubquestionLabels', 'knowledgePoints', 'warnings', 'regions'];
const contentOf = problem => Object.fromEntries(keys.map(key => [key, problem[key]]));
const matchOptions = { studentImage: 'student.png', provider: 'minimax', model: 'fixture-model', effort: 'standard', note: '' };
const gradingResult = { grading: { questions: [], summary: {} } };
const codedError = code => Object.assign(new Error('fixture failure containing C:/private/not-for-history.txt'), { code });
const resolved = problem => ({ mode: 'library', message: '完整题干已核对', matches: [{ problemId: problem.id, version: problem.version, evidence: '完整题干和小问一致' }], queries: [], unmatched: [] });

function answer(labels = ['(1)']) {
  return {
    id: randomUUID(), documentId: randomUUID(), version: 2, reviewStatus: 'verified',
    createdAt: '2026-10-05T00:00:00.000Z', updatedAt: '2026-10-05T00:00:00.000Z', duplicateIds: [],
    title: '完整方程题', source: '2024上海一模', questionNumber: '25', grade: '九年级',
    commonStem: '已知直线经过坐标原点和点A(2,-3)，求直线与函数之间的关系。', sharedSolution: '', diagramNotes: '',
    subquestions: labels.map(label => ({ id: randomUUID(), label, prompt: `小问${label}：求直线的解析式。`, answer: 'y=-3x/2', solution: '代入点A，求斜率。' })),
    expectedSubquestionLabels: labels, knowledgePoints: ['一次函数'], warnings: [], regions: [],
  };
}

function observation(problem) {
  return {
    observedProblemCount: 1, countCertain: true, uncertainties: [],
    problems: [{ source: '', sourceCertain: false, questionNumber: problem.questionNumber, questionNumberCertain: true,
      commonStem: problem.commonStem, subquestions: problem.subquestions.map(({ label, prompt }) => ({ label, prompt })),
      expectedSubquestionLabels: problem.expectedSubquestionLabels, complete: true, uncertainties: [] }],
  };
}

function assertModelFallback(result) {
  assert.equal(result.mode, 'model');
  assert.deepEqual(result.matches, []);
  assert.match(result.message, /模型独立/);
  assert.ok(!JSON.stringify(result).includes('C:/private'));
}

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'homework-lookup-fallback-test-'));
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  const answerStore = new AnswerLibraryStore(db, root);
  const store = new HomeworkStore(db, root, { answerStore });
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aEO8AAAAASUVORK5CYII=', 'base64');
  const student = store.addImage('student', '学生作业.png', bytes);
  const settings = { studentImageId: student.id, provider: 'minimax', model: 'fixture-model', effort: 'standard', note: '' };
  const addProblem = (labels = ['(1)']) => {
    const document = answerStore.addDocument({ name: '核对答案.png', originals: [{ name: '答案.png', mime: 'image/png', bytes: Buffer.concat([bytes, Buffer.from(randomUUID())]) }], pages: [{ mime: 'image/png', width: 1, height: 1, bytes }] }).document;
    const draft = answerStore.addProblem(document.id, contentOf(answer(labels)));
    return answerStore.saveProblem(draft.id, draft.version, contentOf(draft), 'verified');
  };
  t.after(() => {
    if (db.open) {
      assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
      assert.deepEqual(db.pragma('foreign_key_check'), []);
      db.close();
    }
    const absolute = path.resolve(root);
    assert.ok(absolute.startsWith(path.resolve(tmpdir()) + path.sep));
    assert.ok(path.basename(absolute).startsWith('homework-lookup-fallback-test-'));
    rmSync(absolute, { recursive: true, force: true });
  });
  return { root, db, answerStore, store, settings, addProblem, referencesRoot: path.join(root, 'analysis-references') };
}

test('匹配保留圈号小问层级，括号编号仅统一全角和空格', () => {
  assert.equal(normalizeLabel('（ １ ）'), normalizeLabel('(1)'));
  assert.notEqual(normalizeLabel('①'), normalizeLabel('(1)'));
  assert.notEqual(normalizeLabel('②'), normalizeLabel('(2)'));
  assert.notEqual(normalizeLabel('Ⅰ'), normalizeLabel('I'));
  assert.notEqual(normalizeLabel('₁'), normalizeLabel('1'));
});

test('已核对题目同时含(1)、(2)、①、②时可进入候选并直接匹配', async () => {
  const problem = answer(['(1)', '(2)', '①', '②']);
  assert.equal(homeworkMatchCandidates([problem]).length, 1);
  let calls = 0;
  const result = await matchHomeworkAnswers({ ...matchOptions, candidates: [problem] }, {
    minimax: async () => { calls++; return { data: observation(problem) }; },
  });
  assert.equal(calls, 1);
  assert.equal(result.mode, 'library');
  assert.equal(result.matches[0].problemId, problem.id);
});

test('无关库题资料错误仅跳过该条，不阻止合法题目匹配', async () => {
  const good = answer(), malformed = { ...answer(), source: null };
  assert.deepEqual(homeworkMatchCandidates([malformed, good]).map(item => item.problemId), [good.id]);
  const result = await matchHomeworkAnswers({ ...matchOptions, candidates: [malformed, good] }, {
    minimax: async () => ({ data: observation(good) }),
  });
  assert.equal(result.mode, 'library');
  assert.equal(result.matches[0].problemId, good.id);
  assert.throws(() => homeworkMatchCandidates(null));
});

test('独立库记录内容损坏不遮蔽其他完整核对答案，人工指定损坏题仍拒绝', t => {
  const f = fixture(t), good = f.addProblem(['(1)', '(2)', '①', '②']), bad = f.addProblem();
  f.db.prepare('UPDATE answer_problems SET content_json=? WHERE id=?').run(JSON.stringify({ ...contentOf(bad), commonStem: null }), bad.id);
  assert.deepEqual(homeworkAnswerCandidates(f.answerStore).map(item => item.id), [good.id]);
  assert.throws(() => selectHomeworkAnswers(f.answerStore, [bad.id]), /无效/);
});

test('查库模型转录缺字段、重复标签或题数不一致时独立核对，未使用库参考', async () => {
  const problem = answer();
  for (const invalidate of [
    raw => { delete raw.problems[0].complete; },
    raw => { raw.problems[0].subquestions.push({ ...raw.problems[0].subquestions[0] }); },
    raw => { raw.observedProblemCount = 2; },
  ]) {
    const raw = observation(problem); invalidate(raw);
    const result = await matchHomeworkAnswers({ ...matchOptions, candidates: [problem] }, { minimax: async () => ({ data: raw }) });
    assertModelFallback(result);
  }
});

test('查库文字复核缺少决策或伪造候选编号时退回独立核对', async () => {
  const problem = answer();
  for (const decisions of [[], [{ problemId: randomUUID(), version: 2, verdict: 'match', sourceRelation: 'unknown',
    allConditionsMatch: true, allSubquestionsMatch: true, photoComplete: true, evidence: '伪造', uncertainties: [] }]]) {
    let calls = 0;
    const raw = observation(problem); raw.problems[0].commonStem += '条件如上。';
    const result = await matchHomeworkAnswers({ ...matchOptions, candidates: [problem] }, { minimax: async () => ({ data: ++calls === 1 ? raw : { recognitionConfirmed: true, decisions } }) });
    assert.equal(calls, 2);
    assertModelFallback(result);
  }
});

test('Codex查库最终文本不是JSON时退回独立核对并关闭查库会话', async () => {
  const problem = answer(); let closed = 0;
  const client = { initialize: async () => {}, models: async () => [{ model: 'fixture-model', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }], request: async () => ({ model: 'fixture-model', thread: { id: 'fixture-thread' } }), close: () => { closed++; } };
  const result = await matchHomeworkAnswers({ ...matchOptions, provider: 'codex', effort: 'high', candidates: [problem] }, {
    createClient: () => client, runTurn: async () => ({ text: 'invalid JSON' }),
  });
  assertModelFallback(result);
  assert.equal(closed, 1);
});

test('可选查库失败仅接受明确资料错误，取消优先且认证网络和范围错误保持失败', () => {
  for (const code of ['HOMEWORK_MATCH_DATA', 'HOMEWORK_MATCH_REFERENCE', 'HOMEWORK_MATCH_LIBRARY', 'MODEL_OUTPUT_DATA']) assertModelFallback(lookupFailureResolution(codedError(code)));
  for (const code of ['HOMEWORK_MATCH_SCOPE', 'HOMEWORK_MATCH_MODEL', 'CODEX_TURN_TIMEOUT', 'ECONNRESET']) assert.equal(lookupFailureResolution(codedError(code)), undefined);
  assert.equal(lookupFailureResolution(new Error('API Key 无效')), undefined);
  const controller = new AbortController(); controller.abort();
  assert.throws(() => lookupFailureResolution(codedError('HOMEWORK_MATCH_DATA'), controller.signal), error => error.name === 'AbortError');
});

test('自动批改查库格式失败后保存独立参考并继续AI批改', async t => {
  const f = fixture(t); f.addProblem();
  const job = f.store.addJob({ ...f.settings, answerSource: 'auto' }); let grades = 0;
  const process = createHomeworkLibraryPipeline({ store: f.store, answerStore: f.answerStore, match: async () => { throw codedError('HOMEWORK_MATCH_DATA'); }, grade: async input => {
    grades++;
    assert.deepEqual(input.teacherAnswers, []); assert.deepEqual(input.libraryDiagramImages, []);
    assert.equal(input.answerSource, 'auto'); assertModelFallback(input.referenceResolution);
    return gradingResult;
  } });
  await createHomeworkQueue(f.store, process).run();
  assert.equal(grades, 1);
  const saved = f.store.getJob(job.id);
  assert.equal(saved.status, 'completed'); assertModelFallback(saved.referenceResolution);
  assert.deepEqual(saved.teacherAnswers, []);
});

test('错题查库格式失败后继续独立分析，现有标签分类仍传给模型', async t => {
  const f = fixture(t); f.addProblem(); let analyzed = 0;
  const existingLabels = [{ name: '计算', definition: '按证据' }], existingCategories = [{ name: '函数', definition: '函数题' }];
  const process = createLibraryAnalysis({ answerStore: f.answerStore, referencesRoot: f.referencesRoot, match: async () => { throw codedError('HOMEWORK_MATCH_DATA'); }, analyze: async input => {
    analyzed++;
    assert.deepEqual(input.teacherAnswers, []); assert.deepEqual(input.libraryDiagramImages, []);
    assert.deepEqual(input.existingLabels, existingLabels); assert.deepEqual(input.existingCategories, existingCategories);
    assertModelFallback(input.referenceResolution);
    return { analysis: { errors: [], referenceProblemId: '' }, referenceSource: 'model' };
  } });
  const result = await process({ jobId: randomUUID(), images: ['student.png'], ...matchOptions, existingLabels, existingCategories });
  assert.equal(analyzed, 1); assert.equal(result.referenceSource, 'model');
  assertModelFallback(result.referenceResolution); assert.deepEqual(result.teacherAnswers, []);
});

test('错题照片超过5道大题时，点名题号的补充说明让分析继续', async t => {
  const f = fixture(t); f.addProblem(); let analyzed = 0;
  const process = createLibraryAnalysis({ answerStore: f.answerStore, referencesRoot: f.referencesRoot, match: async input => {
    assert.equal(input.targetQuestion, 8);
    assert.equal(input.note, '只分析第8题');
    throw codedError('HOMEWORK_MATCH_SCOPE');
  }, analyze: async input => {
    analyzed++;
    assert.deepEqual(input.teacherAnswers, []); assert.deepEqual(input.libraryDiagramImages, []);
    assertModelFallback(input.referenceResolution);
    assert.match(input.referenceResolution.message, /超过5道完整大题/);
    assert.ok(!JSON.stringify(input.referenceResolution).includes('C:/private'));
    return { analysis: { errors: [], referenceProblemId: '' }, referenceSource: 'model' };
  } });
  const result = await process({ jobId: randomUUID(), images: ['student.png'], ...matchOptions, note: '只分析第8题' });
  assert.equal(analyzed, 1);
  assertModelFallback(result.referenceResolution); assert.deepEqual(result.teacherAnswers, []);
});

test('错题照片超过5道大题且补充说明未点名题号时，说明写法并保持失败', async t => {
  const f = fixture(t); f.addProblem(); let analyzed = 0;
  const process = createLibraryAnalysis({ answerStore: f.answerStore, referencesRoot: f.referencesRoot, match: async () => { throw codedError('HOMEWORK_MATCH_SCOPE'); }, analyze: async () => { analyzed++; return { analysis: { errors: [] } }; } });
  await assert.rejects(process({ jobId: randomUUID(), images: ['student.png'], ...matchOptions, note: '这是一张卷子' }), error => error.code === 'HOMEWORK_MATCH_SCOPE' && /只分析第8题/.test(error.message) && !error.message.includes('C:/private'));
  assert.equal(analyzed, 0);
});

test('答案库整体读取失败仍可自动批改和分析，未调用查库模型', async t => {
  const f = fixture(t); f.addProblem(); let matches = 0, grades = 0, analyses = 0;
  f.answerStore.listProblems = () => { throw new Error('fixture database read failure'); };
  const match = async () => { matches++; assert.fail('库不可用时无需请求查库模型'); };
  const job = f.store.addJob({ ...f.settings, answerSource: 'auto' });
  const process = createHomeworkLibraryPipeline({ store: f.store, answerStore: f.answerStore, match, grade: async input => { grades++; assertModelFallback(input.referenceResolution); assert.deepEqual(input.teacherAnswers, []); return gradingResult; } });
  await createHomeworkQueue(f.store, process).run();
  const analyze = createLibraryAnalysis({ answerStore: f.answerStore, referencesRoot: f.referencesRoot, match, analyze: async input => { analyses++; assertModelFallback(input.referenceResolution); assert.deepEqual(input.teacherAnswers, []); return { analysis: { errors: [] }, referenceSource: 'model' }; } });
  await analyze({ jobId: randomUUID(), images: ['student.png'], ...matchOptions });
  assert.equal(matches, 0); assert.equal(grades, 1); assert.equal(analyses, 1);
  assert.equal(f.store.getJob(job.id).status, 'completed');
});

test('查库回退后的AI批改失败仍标失败，不生成成功批改记录', async t => {
  const f = fixture(t); f.addProblem();
  const job = f.store.addJob({ ...f.settings, answerSource: 'auto' }); let grades = 0;
  const process = createHomeworkLibraryPipeline({ store: f.store, answerStore: f.answerStore, match: async () => { throw codedError('HOMEWORK_MATCH_DATA'); }, grade: async () => { grades++; throw new Error('fixture AI grading failure'); } });
  await createHomeworkQueue(f.store, process).run();
  const saved = f.store.getJob(job.id);
  assert.equal(grades, 1); assert.equal(saved.status, 'failed'); assert.equal(saved.result, null);
  assert.match(saved.message, /AI grading failure/); assert.deepEqual(saved.teacherAnswers, []);
});

test('查库期间取消后即使收到可回退的格式错误，也不启动AI批改', async t => {
  const f = fixture(t); f.addProblem();
  const job = f.store.addJob({ ...f.settings, answerSource: 'auto' }); let grades = 0, queue;
  const process = createHomeworkLibraryPipeline({ store: f.store, answerStore: f.answerStore, match: async () => { queue.cancel(job.id); throw codedError('HOMEWORK_MATCH_DATA'); }, grade: async () => { grades++; return gradingResult; } });
  queue = createHomeworkQueue(f.store, process);
  await queue.run();
  assert.equal(grades, 0); assert.equal(f.store.getJob(job.id).status, 'cancelled');
  assert.equal(f.store.getJob(job.id).referenceResolution, undefined);
});

test('匹配后库版本变化时自动批改弃用旧参考并独立核对', async t => {
  const f = fixture(t), problem = f.addProblem(); let grades = 0;
  const job = f.store.addJob({ ...f.settings, answerSource: 'auto' });
  const process = createHomeworkLibraryPipeline({ store: f.store, answerStore: f.answerStore, match: async () => {
    f.answerStore.saveProblem(problem.id, problem.version, contentOf(problem), 'verified');
    return resolved(problem);
  }, grade: async input => { grades++; assert.deepEqual(input.teacherAnswers, []); assertModelFallback(input.referenceResolution); return gradingResult; } });
  await createHomeworkQueue(f.store, process).run();
  assert.equal(grades, 1); assert.equal(f.store.getJob(job.id).status, 'completed');
});

test('查库返回未知编号和错误版本时自动批改丢弃全部坏引用再独立核对', async t => {
  const f = fixture(t), problem = f.addProblem(); let grades = 0;
  for (const match of [
    { problemId: randomUUID(), version: problem.version, evidence: '伪造编号' },
    { problemId: problem.id, version: problem.version + 1, evidence: '错误版本' },
  ]) {
    const job = f.store.addJob({ ...f.settings, answerSource: 'auto' });
    const process = createHomeworkLibraryPipeline({ store: f.store, answerStore: f.answerStore,
      match: async () => ({ ...resolved(problem), matches: [match] }),
      grade: async input => { grades++; assert.deepEqual(input.teacherAnswers, []); assert.deepEqual(input.libraryDiagramImages, []); assertModelFallback(input.referenceResolution); return gradingResult; },
    });
    await createHomeworkQueue(f.store, process).run();
    assert.equal(f.store.getJob(job.id).status, 'completed');
    assert.deepEqual(f.store.getJob(job.id).teacherAnswers, []);
  }
  assert.equal(grades, 2);
});

test('Qwen和MiniMax明确的查库JSON格式错误均退回独立核对', async () => {
  const problem = answer();
  for (const provider of ['qwen', 'minimax']) {
    const result = await matchHomeworkAnswers({ ...matchOptions, provider, candidates: [problem] }, {
      [provider]: async () => { throw codedError('MODEL_OUTPUT_DATA'); },
    });
    assertModelFallback(result);
  }
});

test('查库说明为空或检索说明列表格式错误时丢弃说明并独立批改', async t => {
  const f = fixture(t); f.addProblem(); let grades = 0;
  const fallback = { mode: 'model', message: '原题未匹配，模型独立核对', matches: [], queries: [], unmatched: [] };
  for (const resolution of [{ ...fallback, message: '' }, { ...fallback, queries: {} }, { ...fallback, unmatched: [null] }]) {
    const job = f.store.addJob({ ...f.settings, answerSource: 'auto' });
    const process = createHomeworkLibraryPipeline({ store: f.store, answerStore: f.answerStore, match: async () => resolution,
      grade: async input => { grades++; assertModelFallback(input.referenceResolution); assert.deepEqual(input.referenceResolution.queries, []); assert.ok(input.referenceResolution.unmatched.every(item => typeof item === 'string')); return gradingResult; },
    });
    await createHomeworkQueue(f.store, process).run();
    assert.equal(f.store.getJob(job.id).status, 'completed');
  }
  assert.equal(grades, 3);
});

test('认证网络模型不可用和超过题数限制不会由查库回退掩盖', async t => {
  const f = fixture(t); f.addProblem(); let grades = 0;
  for (const failure of [new Error('API Key 无效'), new Error('网络无法连接'), codedError('HOMEWORK_MATCH_MODEL'), codedError('HOMEWORK_MATCH_SCOPE')]) {
    const job = f.store.addJob({ ...f.settings, answerSource: 'auto' });
    const process = createHomeworkLibraryPipeline({ store: f.store, answerStore: f.answerStore, match: async () => { throw failure; }, grade: async () => { grades++; return gradingResult; } });
    await createHomeworkQueue(f.store, process).run();
    assert.equal(f.store.getJob(job.id).status, 'failed');
    assert.equal(f.store.getJob(job.id).referenceResolution, undefined);
  }
  assert.equal(grades, 0);
});
