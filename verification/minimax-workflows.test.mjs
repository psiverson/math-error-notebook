import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gradeHomework } from './grading.mjs';
import { extractTeacherAnswers } from './answer-library-extraction.mjs';
import { gradingSchema } from '../lib/homework-grading.mjs';
import { answerExtractionSchema, inspectAnswerCompleteness } from '../lib/answer-library-content.mjs';
import { validateOutput } from './qwen.mjs';
import { LocalStore } from './local-store.mjs';
import { HomeworkStore } from '../lib/homework-store.mjs';
import { AnswerLibraryStore } from '../lib/answer-library-store.mjs';

// Synthetic paths and answers only: adapters must never touch network, credentials,
// production data or an installed Codex process.
const settings = { provider: 'minimax', model: 'MiniMax-M3', effort: 'thinking' };
const gradingOptions = { ...settings, studentImage: 'student.png', teacherImages: ['teacher-1.png', 'teacher-2.png'], note: '只核对已作答的小问' };
const pages = [
  { id: 'first-page', path: 'teacher-1.png', pageNumber: 1 },
  { id: 'second-page', path: 'teacher-2.png', pageNumber: 2 },
];
const extractionOptions = { ...settings, pages, note: '保持两个小问与跨页过程', existingCategories: [{ name: '相似', definition: '相似三角形' }] };
const question = extra => ({
  questionStem: '求相似三角形的面积比。',
  questionLabel: '(1)', submissionStatus: 'answered', studentAnswer: '1/2', teacherAnswer: '0.5',
  studentMethod: '相似三角形', teacherMethod: '面积法', answerComparison: 'correct', methodComparison: 'different', methodValidity: 'valid',
  answerReason: '两种写法等价', methodReason: '学生方法成立', correction: '', uncertainReadings: [], studentRegions: [{ x: 0.1, y: 0.3, w: 0.4, h: 0.2 }], ...extra,
});
const gradingRaw = () => ({ title: '几何练习', pairMatches: true, pairNote: '', sourceQuestionLabels: ['(1)', '(2)'], uncertainReadings: [], questions: [
  question(), question({ questionLabel: '(2)', submissionStatus: 'unanswered', studentAnswer: '模型误填', teacherAnswer: '不能展示的答案', studentMethod: '模型误填过程', teacherMethod: '不应比较', answerComparison: 'incorrect', methodComparison: 'different', methodValidity: 'invalid', correction: '不应补作答' }),
] });
const extractionRaw = () => ({ problems: [{
  title: '跨页相似题', source: '老师原稿', questionNumber: '23', grade: '九年级', commonStem: 'DE∥BC，a≤−1，保留原图中的全部条件。', sharedSolution: '', diagramNotes: '原图点名 A、B、C、D、E',
  subquestions: [
    { label: '(1)', prompt: '求 x 的所有解。', answer: 'x=−1 或 x=2', solution: '原稿：x²−x−2=0。' },
    { label: '(2)', prompt: '证明 △ADE∽△ACD。', answer: '△ADE∽△ACD', solution: '过程续至第二页，∠A相等。' },
  ], expectedSubquestionLabels: ['(1)', '(2)'], knowledgePoints: ['相似'], warnings: [],
  regions: [
    { pageIndex: 0, kind: 'stem', subquestionLabel: '', x: 0.1, y: 0.1, w: 0.7, h: 0.2 },
    { pageIndex: 0, kind: 'diagram', subquestionLabel: '(2)', x: 0.5, y: 0.4, w: 0.3, h: 0.2 },
    { pageIndex: 1, kind: 'solution', subquestionLabel: '(2)', x: 0.1, y: 0.1, w: 0.8, h: 0.4 },
  ],
}], warnings: [] });
const forbidOtherProviders = () => ({
  qwen: () => assert.fail('MiniMax request was routed to Qwen'),
  createClient: () => assert.fail('MiniMax request started Codex'),
});

test('MiniMax homework grading preserves image roles, blank-skip rules and valid alternative methods', async () => {
  let calls = 0; const progress = [];
  const result = await gradeHomework({ ...gradingOptions, onProgress: value => progress.push(value) }, { ...forbidOtherProviders(), minimax: async options => {
    calls++;
    assert.deepEqual(options.images, ['student.png', 'teacher-1.png', 'teacher-2.png']);
    assert.equal(options.model, settings.model); assert.equal(options.effort, settings.effort);
    assert.equal(options.schema, gradingSchema);
    assert.match(options.prompt, /对 unanswered 立即停止该小问的批改/);
    assert.match(options.prompt, /不读取或整理该小问教师答案/);
    assert.match(options.prompt, /部分步骤/);
    const data = gradingRaw(); validateOutput(data, options.schema); return { data };
  } });
  assert.equal(calls, 1); assert.ok(progress.some(value => value.includes('MiniMax')));
  assert.equal(result.provider, 'minimax'); assert.equal(result.model, settings.model); assert.equal(result.effort, settings.effort);
  assert.deepEqual(result.grading.summary, { total: 2, compared: 1, unanswered: 1, correct: 1, incorrect: 0, differentMethod: 1, needsReview: 0 });
  assert.equal(result.grading.questions[0].status, 'correct_different');
  const blank = result.grading.questions[1]; assert.equal(blank.status, 'unanswered');
  for (const field of ['studentAnswer', 'teacherAnswer', 'studentMethod', 'teacherMethod', 'correction']) assert.equal(blank[field], '');
});

test('MiniMax grading cannot silently accept a missing observed subquestion', async () => {
  const data = gradingRaw(); data.questions.pop();
  await assert.rejects(gradeHomework(gradingOptions, { ...forbidOtherProviders(), minimax: async () => ({ data }) }), /遗漏.*\(2\)/);
});

test('MiniMax answer extraction preserves both subquestions, exact signs and cross-page source regions', async () => {
  let calls = 0; const progress = [];
  const result = await extractTeacherAnswers({ ...extractionOptions, onProgress: value => progress.push(value) }, { ...forbidOtherProviders(), minimax: async options => {
    calls++; assert.deepEqual(options.images, pages.map(page => path.resolve(page.path)));
    assert.equal(options.schema, answerExtractionSchema); assert.equal(options.model, settings.model); assert.equal(options.effort, settings.effort);
    assert.match(options.system, /不自行解题、不补证明/); assert.match(options.system, /不可从已经转录的 subquestions 反推/);
    assert.match(options.prompt, /"pageIndex":1,"pageNumber":2/); assert.match(options.prompt, /"name":"相似"/);
    const data = extractionRaw(); validateOutput(data, options.schema); return { data };
  } });
  assert.equal(calls, 1); assert.ok(progress.some(value => value.includes('MiniMax')));
  assert.equal(result.length, 1); const content = result[0];
  assert.equal(content.commonStem, 'DE∥BC，a≤−1，保留原图中的全部条件。');
  assert.equal(content.subquestions[0].answer, 'x=−1 或 x=2');
  assert.deepEqual(content.expectedSubquestionLabels, ['(1)', '(2)']);
  assert.equal(content.regions[2].pageId, 'second-page');
  assert.equal(content.regions[2].subquestionId, content.subquestions[1].id);
  assert.equal(content.regions[1].kind, 'diagram');
  assert.deepEqual(inspectAnswerCompleteness(content), { blocking: false, issues: [] });
});

test('MiniMax missing small-question extraction remains a draft needing review, without guessing an answer', async () => {
  const data = extractionRaw(); data.problems[0].subquestions.pop(); data.problems[0].regions = [data.problems[0].regions[0]];
  data.problems[0].warnings = ['第二小问答案被裁切']; data.warnings = ['原稿末页模糊'];
  const [content] = await extractTeacherAnswers(extractionOptions, { ...forbidOtherProviders(), minimax: async () => ({ data }) });
  assert.equal(content.subquestions.length, 1); assert.deepEqual(content.expectedSubquestionLabels, ['(1)', '(2)']);
  assert.deepEqual(content.warnings, ['原稿末页模糊', '第二小问答案被裁切']);
  const inspection = inspectAnswerCompleteness(content); assert.equal(inspection.blocking, true);
  assert.ok(inspection.issues.some(issue => issue.includes('(2)')));
});

test('MiniMax extraction rejects malformed schemas and out-of-page regions rather than storing misleading material', async () => {
  for (const alter of [data => { delete data.problems[0].commonStem; }, data => { data.problems[0].regions[0].pageIndex = 2; }, data => { data.problems[0].regions[0].x = 0.9; }]) {
    const data = extractionRaw(); alter(data);
    await assert.rejects(extractTeacherAnswers(extractionOptions, { ...forbidOtherProviders(), minimax: async () => ({ data }) }), /字段|答案内容/);
  }
});

test('MiniMax grading and extraction avoid requests after a pre-existing stop', async () => {
  for (const [operation, options, message] of [[gradeHomework, gradingOptions, '已停止批改'], [extractTeacherAnswers, extractionOptions, '已停止答案提取']]) {
    const controller = new AbortController(); controller.abort(new Error('private upstream detail'));
    let calls = 0;
    await assert.rejects(operation({ ...options, signal: controller.signal }, { ...forbidOtherProviders(), minimax: async () => { calls++; assert.fail('Stopped job reached provider'); } }), error => error.name === 'AbortError' && error.message === message && error.cause === undefined);
    assert.equal(calls, 0);
  }
});

test('MiniMax cancellation forwards AbortSignal and rejects late results even if a provider ignores stop', async () => {
  for (const [operation, options, raw, message] of [[gradeHomework, gradingOptions, gradingRaw, '已停止批改'], [extractTeacherAnswers, extractionOptions, extractionRaw, '已停止答案提取']]) {
    const controller = new AbortController(); let complete;
    const pending = operation({ ...options, signal: controller.signal }, { ...forbidOtherProviders(), minimax: async input => {
      assert.equal(input.signal, controller.signal);
      return new Promise(resolve => { complete = resolve; });
    } });
    controller.abort(new Error('private upstream detail')); complete({ data: raw() });
    await assert.rejects(pending, error => error.name === 'AbortError' && error.message === message && error.cause === undefined);
  }
});

test('MiniMax workflow abort errors are normalized without retaining provider details', async () => {
  for (const [operation, options, message] of [[gradeHomework, gradingOptions, '已停止批改'], [extractTeacherAnswers, extractionOptions, '已停止答案提取']]) {
    const upstream = new Error('private upstream request detail'); upstream.name = 'AbortError'; upstream.cause = 'private nested detail';
    await assert.rejects(operation(options, { ...forbidOtherProviders(), minimax: async () => { throw upstream; } }), error => error.name === 'AbortError' && error.message === message && error.cause === undefined);
  }
});

test('MiniMax is persisted as the selected provider in analysis, grading and teacher-library queues; invalid providers are rejected', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'minimax-workflow-store-'));
  const store = new LocalStore(root); const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  t.after(() => {
    assert.equal(store.db.pragma('integrity_check', { simple: true }), 'ok'); assert.deepEqual(store.db.pragma('foreign_key_check'), []); store.close();
    const resolved = path.resolve(root); assert.ok(resolved.startsWith(path.resolve(tmpdir()) + path.sep)); assert.ok(path.basename(resolved).startsWith('minimax-workflow-store-')); rmSync(resolved, { recursive: true, force: true });
  });
  const image = store.addImage('synthetic.png', bytes);
  const job = store.addJob({ ...settings, imageIds: [image.id], note: 'local synthetic fixture' });
  assert.equal(job.provider, 'minimax'); assert.equal(store.db.prepare('SELECT provider FROM jobs WHERE id=?').get(job.id).provider, 'minimax');
  assert.throws(() => store.addJob({ ...settings, provider: 'unexpected', imageIds: [image.id], note: '' }), /通道/);
  const homework = new HomeworkStore(store.db, root), student = homework.addImage('student', 'student.png', bytes), teacher = homework.addImage('teacher', 'teacher.png', bytes);
  const homeworkOptions = { ...settings, studentImageId: student.id, teacherImageIds: [teacher.id] };
  const grade = homework.addJob(homeworkOptions); assert.equal(homework.getJob(grade.id).provider, 'minimax');
  assert.equal(store.db.prepare('SELECT provider FROM homework_jobs WHERE id=?').get(grade.id).provider, 'minimax');
  assert.throws(() => homework.addJob({ ...homeworkOptions, provider: 'unexpected' }), /批改参数/);
  const answers = new AnswerLibraryStore(store.db, root);
  const document = answers.addDocument({ name: 'teacher.png', originals: [{ name: 'teacher.png', mime: 'image/png', bytes }], pages: [{ mime: 'image/png', width: 100, height: 200, bytes }] }).document;
  assert.throws(() => answers.createRecognition(document.id, { ...settings, provider: 'unexpected' }), /识别参数/);
  const queued = answers.createRecognition(document.id, settings); assert.equal(queued.provider, 'minimax');
  assert.equal(answers.claimNext().provider, 'minimax');
  assert.equal(store.db.prepare('SELECT provider FROM answer_documents WHERE id=?').get(document.id).provider, 'minimax');
});

test('analysis, cutting and figure redraw route MiniMax directly without Codex, Qwen, network or config access', () => {
  const url = name => new URL(`./${name}.mjs`, import.meta.url).href;
  const workspace = mkdtempSync(path.join(tmpdir(), 'minimax-workflow-'));
  const geometry = path.join(workspace, 'geometry.png');
  writeFileSync(geometry, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ));
  const script = `
    import assert from 'node:assert/strict';
    import { mock } from 'node:test';
    globalThis.fetch = () => assert.fail('Unexpected network request');
    const calls = [];
    const fixture = schema => {
      if (schema.type === 'object') return Object.fromEntries(Object.entries(schema.properties).map(([name, child]) => [name, fixture(child)]));
      if (schema.type === 'array') return [];
      if (schema.type === 'boolean') return false;
      if (schema.type === 'number' || schema.type === 'integer') return 0;
      return schema.enum?.[0] || '合成题干';
    };
    mock.module(${JSON.stringify(url('codex-client'))}, { namedExports: { CodexClient: class { constructor() { assert.fail('Unexpected Codex client'); } } } });
    const { validateOutput } = await import(${JSON.stringify(url('qwen'))});
    mock.module(${JSON.stringify(url('qwen'))}, { namedExports: { validateOutput, qwenJson: () => assert.fail('Unexpected Qwen adapter') } });
    mock.module(${JSON.stringify(url('minimax'))}, { namedExports: { minimaxJson: async options => {
      assert.equal(options.model, 'MiniMax-M3'); assert.equal(options.effort, 'thinking'); calls.push(options);
      let data;
      if (options.schema.properties.candidates) data = { candidates: [{ title: '23', confidence: 'high', note: '', parts: [{ imageIndex: 0, x: .1, y: .1, w: .7, h: .8 }, { imageIndex: 1, x: .1, y: .1, w: .7, h: .5 }] }], note: '' };
      else if (options.schema.properties.elements) data = { notes: '模糊图形，保留待核对', elements: [] };
      else data = fixture(options.schema);
      validateOutput(data, options.schema); return { data, usage: { prompt_tokens: 9 } };
    } } });
    const { analyze } = await import(${JSON.stringify(url('analysis'))});
    const categories = [{ name: '自定义相似分类', definition: '保持用户分类' }];
    const result = await analyze({ images: ['one.png', 'two.png'], provider: 'minimax', model: 'MiniMax-M3', effort: 'thinking', existingLabels: [], existingCategories: categories });
    assert.equal(result.provider, 'minimax'); assert.equal(result.analysis.knowledgeCategory, '自定义相似分类'); assert.equal(result.usage.prompt_tokens, 9);
    assert.deepEqual(calls[0].images, ['one.png', 'two.png']); assert.match(calls[0].prompt, /当前没有已启用的已有错因标签/); assert.match(calls[0].system, /不能从识别后的题干反推/);
    const { segmentQuestions } = await import(${JSON.stringify(url('segment'))});
    const cut = await segmentQuestions({ images: [{ id: 'one', path: 'one.png' }, { id: 'two', path: 'two.png' }], provider: 'minimax', model: 'MiniMax-M3', effort: 'thinking' });
    assert.equal(cut.length, 1); assert.deepEqual(cut[0].parts.map(part => part.imageId), ['one', 'two']); assert.deepEqual(calls[1].images, ['one.png', 'two.png']); assert.match(calls[1].prompt, /全部小问属于一个候选题/);
    const { redrawFigure } = await import(${JSON.stringify(url('redraw'))});
    const redrawn = await redrawFigure(${JSON.stringify(geometry)}, 'MiniMax-M3', 'thinking', 'DE∥BC', 'minimax');
    assert.deepEqual(redrawn.elements, []); assert.match(redrawn.notes, /待核对/); assert.equal(calls[2].images.length, 1); assert.match(calls[2].images[0], /\.jpg$/); assert.equal(calls[2].timeout, 300000); assert.match(calls[2].system, /不添加解题辅助线/);
    assert.equal(calls.length, 3);
  `;
  try {
    execFileSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '--eval', script], { cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), timeout: 15000, windowsHide: true, stdio: 'pipe' });
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
