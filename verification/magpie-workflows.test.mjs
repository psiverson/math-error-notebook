import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { analyze } from './analysis.mjs';
import { segmentQuestions } from './segment.mjs';
import { redrawFigure } from './redraw.mjs';
import { generateSolutionFigures } from './solution-figures.mjs';
import { gradeHomework } from './grading.mjs';
import { extractTeacherAnswers } from './answer-library-extraction.mjs';
import { matchHomeworkAnswers } from './homework-answer-match.mjs';
import { homeworkMatchCandidates } from '../lib/homework-answer-match.mjs';
import { validateOutput } from './qwen.mjs';
import { LocalStore } from './local-store.mjs';
import { HomeworkStore } from '../lib/homework-store.mjs';
import { AnswerLibraryStore } from '../lib/answer-library-store.mjs';
import { createBatch } from '../lib/batch-import.mjs';
import { figureChannelFor } from '../lib/automatic-figures.mjs';

const model = 'minimax-cn/MiniMax-M3.1-Flash';
const effort = 'high';
const settings = { provider: 'magpie', model, effort };
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function fixture(schema) {
  if (schema.type === 'object') return Object.fromEntries(Object.entries(schema.properties).map(([name, child]) => [name, fixture(child)]));
  if (schema.type === 'array') return [];
  if (schema.type === 'boolean') return false;
  if (schema.type === 'number' || schema.type === 'integer') return schema.minimum ?? 0;
  return schema.enum?.[0] || '合成题干';
}

const gradingRaw = () => ({
  title: '几何练习',
  pairMatches: true,
  pairNote: '',
  sourceQuestionLabels: ['(1)'],
  uncertainReadings: [],
  questions: [{
    questionLabel: '(1)',
    questionStem: '求本小问的结果。',
    submissionStatus: 'answered',
    studentAnswer: '1/2',
    teacherAnswer: '0.5',
    studentMethod: '相似三角形',
    teacherMethod: '面积法',
    answerComparison: 'correct',
    methodComparison: 'different',
    methodValidity: 'valid',
    answerReason: '两种写法等价',
    methodReason: '学生方法成立',
    correction: '',
    uncertainReadings: [],
    studentRegions: [{ x: 0.1, y: 0.3, w: 0.4, h: 0.2 }],
  }],
});

const extractionRaw = () => ({
  problems: [{
    title: '跨页相似题',
    source: '老师原稿',
    questionNumber: '23',
    grade: '九年级',
    commonStem: 'DE∥BC，a≤−1。',
    sharedSolution: '',
    diagramNotes: 'A、B、C、D、E',
    subquestions: [
      { label: '(1)', prompt: '求 x。', answer: 'x=−1 或 x=2', solution: '因式分解。' },
      { label: '(2)', prompt: '证明 △ADE∽△ACD。', answer: '△ADE∽△ACD', solution: '公共角相等。' },
    ],
    expectedSubquestionLabels: ['(1)', '(2)'],
    knowledgePoints: ['相似'],
    warnings: [],
    regions: [{ pageIndex: 0, kind: 'stem', subquestionLabel: '', x: 0.1, y: 0.1, w: 0.7, h: 0.2 }],
  }],
  warnings: [],
});

function libraryAnswer(overrides = {}) {
  return {
    id: randomUUID(),
    documentId: randomUUID(),
    version: 2,
    reviewStatus: 'verified',
    createdAt: '2026-10-05T00:00:00.000Z',
    updatedAt: '2026-10-05T00:00:00.000Z',
    duplicateIds: [],
    title: '一模方程题',
    source: '2024上海徐汇一模',
    questionNumber: '24',
    grade: '九年级',
    commonStem: '点A的坐标为(2,-3)，直线经过原点和点A。',
    sharedSolution: '',
    diagramNotes: '',
    subquestions: [{ id: randomUUID(), label: '(1)', prompt: '求直线解析式。', answer: 'y=-3x/2', solution: '代入点A。' }],
    expectedSubquestionLabels: ['(1)'],
    knowledgePoints: ['一次函数'],
    warnings: [],
    regions: [],
    ...overrides,
  };
}

function observation(item) {
  return {
    observedProblemCount: 1,
    countCertain: true,
    uncertainties: [],
    problems: [{
      source: item.source,
      sourceCertain: true,
      questionNumber: item.questionNumber,
      questionNumberCertain: true,
      commonStem: item.commonStem,
      subquestions: item.subquestions.map(({ label, prompt }) => ({ label, prompt })),
      expectedSubquestionLabels: item.expectedSubquestionLabels,
      complete: true,
      uncertainties: [],
    }],
  };
}

test('Magpie routes analysis, five-image segmentation, figure redraw and solution figures through one adapter', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'magpie-route-test-'));
  const image = path.join(root, 'page.png');
  writeFileSync(image, png);
  const calls = [];
  const adapter = async options => {
    calls.push(options);
    let data;
    if (options.schema.properties.candidates) {
      data = {
        candidates: [{
          title: '第23题',
          confidence: 'high',
          note: '',
          parts: Array.from({ length: 5 }, (_, imageIndex) => ({ imageIndex, x: 0.1, y: 0.1, w: 0.8, h: 0.8 })),
        }],
        note: '',
      };
    } else if (options.schema.properties.elements) {
      data = { notes: '原题配图', elements: [] };
    } else {
      data = { ...fixture(options.schema), recognizedQuestion: '23. 如图，求证 DE∥BC。' };
    }
    validateOutput(data, options.schema);
    return { data, usage: { total_tokens: 10 }, model, provider: 'minimax-cn' };
  };
  try {
    const categories = [{ name: '相似', definition: '相似三角形' }];
    const analysis = await analyze({
      images: [image, image], note: '只分析第23题', existingLabels: [], existingCategories: categories,
      model, effort, provider: 'magpie',
    }, { magpie: adapter });
    assert.equal(analysis.provider, 'magpie');
    assert.equal(analysis.requestedModel, model);
    assert.equal(analysis.model, model);
    assert.equal(analysis.analysis.knowledgeCategory, '相似');
    assert.deepEqual(calls[0].images, [image, image]);
    assert.match(calls[0].prompt, /只分析第23题/);
    assert.match(calls[0].system, /只分析原图印刷的第23题/);

    const pages = Array.from({ length: 5 }, (_, index) => ({ id: `page-${index}`, path: image }));
    const segmented = await segmentQuestions({ images: pages, provider: 'magpie', model, effort }, { magpie: adapter });
    assert.equal(segmented.length, 1);
    assert.deepEqual(segmented[0].parts.map(part => part.imageId), pages.map(page => page.id));
    assert.equal(calls[1].images.length, 5);

    const redrawn = await redrawFigure(image, model, effort, 'DE∥BC', 'magpie', false, { magpie: adapter });
    assert.deepEqual(redrawn, { notes: '原题配图', elements: [] });
    assert.equal(calls[2].timeout, 300000);

    const figures = await generateSolutionFigures({
      images: [image], model, effort, provider: 'magpie', question: 'DE∥BC，求相似关系。', solution: '由两角分别相等得相似。',
    }, { remote: async options => {
      assert.equal(options.model, model);
      assert.equal(options.effort, effort);
      assert.equal(options.provider, undefined);
      return { data: { diagrams: [] } };
    } });
    assert.deepEqual(figures, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Magpie routes homework grading and teacher-answer extraction without using Codex or old providers', async () => {
  const progress = [];
  const grading = await gradeHomework({
    ...settings, studentImage: 'student.png', teacherImages: ['teacher.png'], note: '核对已作答小问', onProgress: value => progress.push(value),
  }, {
    magpie: async options => {
      assert.deepEqual(options.images, ['student.png', 'teacher.png']);
      assert.equal(options.model, model);
      assert.equal(options.effort, effort);
      const data = gradingRaw();
      validateOutput(data, options.schema);
      return { data, model };
    },
    qwen: () => assert.fail('unexpected Qwen'),
    minimax: () => assert.fail('unexpected MiniMax'),
    createClient: () => assert.fail('unexpected Codex'),
  });
  assert.equal(grading.provider, 'magpie');
  assert.equal(grading.model, model);
  assert.equal(grading.grading.questions[0].status, 'correct_different');
  assert.ok(progress.some(value => value.includes('Magpie')));

  const pages = [{ id: 'one', path: 'answer-1.png', pageNumber: 1 }, { id: 'two', path: 'answer-2.png', pageNumber: 2 }];
  const extracted = await extractTeacherAnswers({
    ...settings, pages, existingCategories: [{ name: '相似', definition: '相似三角形' }],
  }, {
    magpie: async options => {
      assert.deepEqual(options.images, [path.resolve('answer-1.png'), path.resolve('answer-2.png')]);
      const data = extractionRaw();
      validateOutput(data, options.schema);
      return { data, model };
    },
    qwen: () => assert.fail('unexpected Qwen'),
    minimax: () => assert.fail('unexpected MiniMax'),
    createClient: () => assert.fail('unexpected Codex'),
  });
  assert.equal(extracted[0].subquestions.length, 2);
  assert.equal(extracted[0].regions[0].pageId, 'one');
});

test('Magpie performs teacher-answer lookup from the original photo with the unified adapter', async () => {
  const answer = libraryAnswer();
  let calls = 0;
  const result = await matchHomeworkAnswers({
    studentImage: 'student.png', provider: 'magpie', model, effort, note: '', candidates: [answer],
  }, {
    magpie: async options => {
      calls++;
      assert.deepEqual(options.images, [path.resolve('student.png')]);
      assert.equal(options.model, model);
      assert.equal(options.effort, effort);
      assert.ok(!options.prompt.includes(answer.subquestions[0].solution));
      return { data: observation(answer), model };
    },
    qwen: () => assert.fail('unexpected Qwen'),
    minimax: () => assert.fail('unexpected MiniMax'),
    createClient: () => assert.fail('unexpected Codex'),
  });
  assert.equal(calls, 1);
  assert.equal(result.mode, 'library');
  assert.deepEqual(result.matches.map(item => [item.problemId, item.version]), [[answer.id, 2]]);
  assert.equal(homeworkMatchCandidates([answer]).length, 1);
});

test('Magpie figure batches select the unified default model while following existing jobs keep their channel', () => {
  const codexJob = { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' };
  assert.deepEqual(figureChannelFor(codexJob), { provider: 'codex', model: 'gpt-6.1-sol', effort: 'high' });
  assert.deepEqual(figureChannelFor(codexJob, { provider: 'magpie' }), {
    provider: 'magpie', model: 'minimax-cn/MiniMax-M3.1-Flash', effort: 'high',
  });
  const magpieJob = { provider: 'magpie', model: 'workbuddy-ai/deepseek-v4.1-flash', effort: 'max' };
  assert.deepEqual(figureChannelFor(magpieJob), {
    provider: 'magpie', model: 'workbuddy-ai/deepseek-v4.1-flash', effort: 'max',
  });
});

test('Magpie persists across analysis, batch, homework and answer-library databases and reopens cleanly', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'magpie-workflow-store-'));
  const store = new LocalStore(root);
  t.after(() => {
    rmSync(path.resolve(root), { recursive: true, force: true });
  });
  const image = store.addImage('page.png', png);
  const job = store.addJob({ ...settings, imageIds: [image.id], note: 'Magpie persistence' });
  assert.equal(job.provider, 'magpie');
  assert.equal(store.db.prepare('SELECT provider FROM jobs WHERE id=?').get(job.id).provider, 'magpie');
  assert.throws(() => store.addJob({ ...settings, provider: 'unexpected', imageIds: [image.id], note: '' }), /通道/);

  const batch = createBatch(store, { sourceImageIds: [image.id], ...settings, note: '五页切题验证' });
  assert.equal(batch.provider, 'magpie');

  const homework = new HomeworkStore(store.db, root);
  const student = homework.addImage('student', 'student.png', png);
  const teacher = homework.addImage('teacher', 'teacher.png', png);
  const homeworkJob = homework.addJob({ ...settings, studentImageId: student.id, teacherImageIds: [teacher.id] });
  assert.equal(homeworkJob.provider, 'magpie');

  const answers = new AnswerLibraryStore(store.db, root);
  const document = answers.addDocument({
    name: 'teacher.png',
    originals: [{ name: 'teacher.png', mime: 'image/png', bytes: png }],
    pages: [{ mime: 'image/png', width: 100, height: 200, bytes: png }],
  }).document;
  answers.createRecognition(document.id, settings);
  assert.equal(store.db.prepare('SELECT provider FROM answer_documents WHERE id=?').get(document.id).provider, 'magpie');

  assert.equal(store.db.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(store.db.pragma('foreign_key_check'), []);
  store.close();
  const reopened = new LocalStore(root);
  try {
    assert.equal(reopened.state.jobs.find(item => item.id === job.id).provider, 'magpie');
    assert.equal(reopened.db.prepare('SELECT provider FROM import_batches WHERE id=?').get(batch.id).provider, 'magpie');
    assert.equal(reopened.db.prepare('SELECT provider FROM homework_jobs WHERE id=?').get(homeworkJob.id).provider, 'magpie');
    assert.equal(reopened.db.prepare('SELECT provider FROM answer_documents WHERE id=?').get(document.id).provider, 'magpie');
    assert.equal(reopened.db.pragma('integrity_check', { simple: true }), 'ok');
  } finally {
    reopened.close();
  }
});

test('legacy jobs without a provider column migrate to Codex and can subsequently store Magpie', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'magpie-migration-'));
  const first = new LocalStore(root);
  const image = first.addImage('legacy.png', png);
  const old = first.addJob({ provider: 'qwen', imageIds: [image.id], model: 'qwen3.8-flash', effort: 'thinking', note: 'legacy' });
  first.db.exec('ALTER TABLE jobs DROP COLUMN provider');
  first.close();
  let migrated = new LocalStore(root);
  t.after(() => {
    try { migrated.close(); } catch {}
    rmSync(path.resolve(root), { recursive: true, force: true });
  });
  assert.equal(migrated.state.jobs.find(item => item.id === old.id).provider, 'codex');
  const current = migrated.addJob({ ...settings, imageIds: [image.id], note: 'new provider after migration' });
  assert.equal(current.provider, 'magpie');
  migrated.close();
  migrated = new LocalStore(root);
  assert.equal(migrated.state.jobs.find(item => item.id === current.id).provider, 'magpie');
});
