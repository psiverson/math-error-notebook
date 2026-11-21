import * as photoStorage from '../lib/photo-storage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import ts from 'typescript';
import { AnswerLibraryStore } from '../lib/answer-library-store.mjs';
import { HomeworkStore, createHomeworkQueue } from '../lib/homework-store.mjs';
import { createHomeworkLibraryPipeline } from '../lib/homework-answer-library.mjs';
import { createAiScheduler } from '../lib/ai-scheduler.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const keys = ['title', 'source', 'questionNumber', 'grade', 'commonStem', 'sharedSolution', 'diagramNotes', 'subquestions', 'expectedSubquestionLabels', 'knowledgePoints', 'warnings', 'regions'];
const contentOf = problem => Object.fromEntries(keys.map(key => [key, problem[key]]));
const result = { grading: { questions: [], summary: {} } };
const resolved = problem => ({ mode: 'library', message: '题干和来源一致，使用保存答案', matches: [{ problemId: problem.id, version: problem.version, evidence: '题干条件、数值和问题一致' }], queries: ['题干'], unmatched: [] });

async function fixture(t, options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'homework-library-test-'));
  const db = new Database(path.join(root, 'notebook.sqlite'));
  db.pragma('foreign_keys = ON');
  const answerStore = new AnswerLibraryStore(db, root);
  const store = new HomeworkStore(db, root, { answerStore, ...options });
  const bytes = await sharp({ create: { width: 100, height: 80, channels: 3, background: '#cc3344' } }).png().toBuffer();
  const student = store.addImage('student', '学生作业.png', bytes), teacher = store.addImage('teacher', '旧教师图片.png', bytes);
  const settings = { studentImageId: student.id, provider: 'codex', model: 'fixture-model', effort: 'high', note: '' };
  const addProblem = ({ verified = true, diagrams = 1 } = {}) => {
    const document = answerStore.addDocument({ name: '核对答案.png', originals: [{ name: '答案.png', mime: 'image/png', bytes: Buffer.concat([bytes, Buffer.from(randomUUID())]) }], pages: [{ mime: 'image/png', width: 100, height: 80, bytes }] }).document;
    const draft = answerStore.addProblem(document.id, { title: '解方程', source: '试卷甲第3题', questionNumber: '3', grade: '七年级', commonStem: '解方程：x+1=3。', sharedSolution: '', diagramNotes: '', subquestions: [{ id: randomUUID(), label: '(1)', prompt: '求x的值。', answer: 'x=2', solution: '两边减去1。' }], expectedSubquestionLabels: ['(1)'], knowledgePoints: ['方程'], warnings: [], regions: Array.from({ length: diagrams }, () => ({ id: randomUUID(), pageId: document.pages[0].id, kind: 'diagram', subquestionId: '', x: 0.1, y: 0.25, w: 0.5, h: 0.5 })) });
    return verified ? answerStore.saveProblem(draft.id, draft.version, contentOf(draft), 'verified') : draft;
  };
  t.after(() => {
    if (db.open) { assert.equal(db.pragma('integrity_check', { simple: true }), 'ok'); assert.deepEqual(db.pragma('foreign_key_check'), []); db.close(); }
    assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep));
    assert.ok(path.basename(root).startsWith('homework-library-test-'));
    rmSync(root, { recursive: true, force: true });
  });
  return { root, db, store, answerStore, settings, addProblem, student, teacher, bytes };
}

test('库答案版本和实际裁剪随任务冻结；后来编辑、删除来源和重启均保留原答案与图形', async t => {
  const { root, db, store, answerStore, settings, addProblem } = await fixture(t);
  const problem = addProblem();
  const job = await store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: [problem.id] });
  assert.equal(job.teacherAnswers[0].version, 2);
  assert.equal(job.teacherAnswers[0].problemId, problem.id);
  assert.equal(job.libraryDiagrams.length, 1);
  assert.equal(Object.hasOwn(job.libraryDiagrams[0], 'fileName'), false);
  assert.equal(Object.hasOwn(job.libraryDiagrams[0], 'path'), false);
  const savedDiagram = store.diagramBytes(job.id, 0);
  const size = await sharp(savedDiagram).metadata();
  assert.equal(size.width, 50); assert.equal(size.height, 40);
  answerStore.saveProblem(problem.id, problem.version, { ...contentOf(problem), subquestions: problem.subquestions.map(question => ({ ...question, answer: '改成x=99' })) }, 'verified');
  answerStore.deleteDocument(problem.documentId);
  let called = 0;
  const queue = createHomeworkQueue(store, async input => {
    called++;
    assert.equal(input.teacherAnswers[0].subquestions[0].answer, 'x=2');
    assert.equal(input.teacherAnswers[0].version, problem.version);
    assert.deepEqual(input.teacherImages, []);
    assert.deepEqual(readFileSync(input.libraryDiagramImages[0].path), savedDiagram);
    return result;
  });
  await queue.run();
  assert.equal(called, 1);
  const reopened = new HomeworkStore(db, root, { answerStore });
  assert.equal(reopened.getJob(job.id).status, 'completed');
  assert.equal(reopened.getJob(job.id).teacherAnswers[0].subquestions[0].answer, 'x=2');
  assert.deepEqual(reopened.diagramBytes(job.id, 0), savedDiagram);
});

test('草稿、不完整核对答案、无效引用和图片/库混用在创建任务前拒绝', async t => {
  const { store, db, settings, addProblem, teacher, answerStore } = await fixture(t);
  const draft = addProblem({ verified: false }), problem = addProblem();
  assert.throws(() => store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: [draft.id] }), /人工核对/);
  assert.throws(() => store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: [randomUUID()] }), /不存在/);
  assert.throws(() => store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: ['../outside'] }), /1至5/);
  assert.throws(() => store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: [problem.id], teacherImageIds: [teacher.id] }), /混用/);
  assert.throws(() => store.addJob({ ...settings, teacherProblemIds: [problem.id], teacherImageIds: [teacher.id] }), /混用/);
  assert.throws(() => store.addJob({ ...settings, answerSource: 'auto', teacherProblemIds: [] }), /无需指定/);
  db.prepare('UPDATE answer_problems SET content_json=? WHERE id=?').run(JSON.stringify({ ...contentOf(problem), subquestions: problem.subquestions.map(question => ({ ...question, answer: '', solution: '' })) }), problem.id);
  assert.throws(() => store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: [problem.id] }), /尚未完整/);
  assert.equal(answerStore.listProblems().length, 2);
  assert.equal(store.listJobs().length, 0);
});

test('超过5题或10图时明确拒绝，绝不截断引用', async t => {
  const { store, settings, addProblem } = await fixture(t);
  const problem = addProblem({ diagrams: 11 });
  assert.throws(() => store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: Array.from({ length: 6 }, randomUUID) }), /缩小批改范围/);
  await assert.rejects(store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: [problem.id] }), /图形超过10张.*缩小/);
  assert.deepEqual(readdirSync(store.referencesRoot), []);
  assert.equal(store.listJobs().length, 0);
});

test('第二张图形失败时原子清理已写图形，不留下任务或引用记录', async t => {
  let crops = 0;
  const { store, db, settings, addProblem, bytes } = await fixture(t, { cropDiagram: async () => { if (++crops === 2) throw new Error('模拟磁盘图形准备失败'); return bytes; } });
  const problem = addProblem({ diagrams: 2 });
  await assert.rejects(store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: [problem.id] }), /模拟磁盘/);
  assert.equal(crops, 2);
  assert.equal(store.listJobs().length, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM homework_references').get().n, 0);
  assert.deepEqual(readdirSync(store.referencesRoot), []);
});

test('数据库提交失败时回滚新任务并删除已准备图形', async t => {
  const { store, db, settings, addProblem } = await fixture(t);
  const problem = addProblem();
  db.exec("CREATE TRIGGER fail_reference BEFORE INSERT ON homework_references BEGIN SELECT RAISE(ABORT,'fixture reference failure'); END;");
  await assert.rejects(store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: [problem.id] }), /fixture reference failure/);
  assert.equal(store.listJobs().length, 0);
  assert.deepEqual(readdirSync(store.referencesRoot), []);
});

test('自动任务查库后保存匹配依据及冻结版本，同一调度槽内串行批改', async t => {
  const { store, answerStore, settings, addProblem } = await fixture(t);
  const problem = addProblem();
  const job = store.addJob({ ...settings, answerSource: 'auto', teacherImageIds: [] });
  assert.deepEqual(job.teacherAnswers, []); assert.equal(job.referenceResolution, undefined);
  const scheduler = createAiScheduler(2), events = [];
  const process = createHomeworkLibraryPipeline({ store, answerStore, match: async input => {
    events.push('match'); assert.equal(scheduler.status().running, 1);
    assert.equal(input.candidates.length, 1); assert.equal(input.candidates[0].reviewStatus, 'verified');
    return resolved(problem);
  }, grade: async input => {
    events.push('grade'); assert.equal(scheduler.status().running, 1);
    answerStore.deleteDocument(problem.documentId);
    assert.equal(input.teacherAnswers[0].subquestions[0].answer, 'x=2');
    assert.equal(input.referenceResolution.matches[0].version, problem.version);
    assert.equal(input.libraryDiagramImages.length, 1);
    assert.ok(readFileSync(input.libraryDiagramImages[0].path).length);
    return result;
  } });
  await createHomeworkQueue(store, options => scheduler.run(() => process(options), { signal: options.signal })).run();
  assert.deepEqual(events, ['match', 'grade']);
  const saved = store.getJob(job.id);
  assert.equal(saved.status, 'completed'); assert.deepEqual(saved.referenceResolution, resolved(problem));
  assert.deepEqual(saved.result.referenceResolution, resolved(problem));
  assert.equal(saved.teacherAnswers[0].version, problem.version);
  assert.ok(store.diagramBytes(job.id, 0).length);
});

test('空库自动匹配保存model说明并独立批改，纯图片旧任务继续原来的图片输入', async t => {
  const { store, answerStore, settings, teacher } = await fixture(t);
  const auto = store.addJob({ ...settings, answerSource: 'auto' });
  const images = store.addJob({ ...settings, teacherImageIds: [teacher.id] });
  const resolution = { mode: 'model', message: '答案库未找到对应题目，模型独立批改', matches: [], queries: [], unmatched: ['整份作业'] };
  let matches = 0, grades = 0;
  const process = createHomeworkLibraryPipeline({ store, answerStore, match: async input => { matches++; assert.deepEqual(input.candidates, []); return resolution; }, grade: async input => {
    grades++;
    if (input.id === auto.id) { assert.deepEqual(input.teacherAnswers, []); assert.deepEqual(input.teacherImages, []); assert.equal(input.referenceResolution.mode, 'model'); }
    else { assert.equal(input.answerSource, undefined); assert.equal(input.teacherAnswers, undefined); assert.deepEqual(input.teacherImages, [store.imagePath(teacher.id)]); }
    return result;
  } });
  await createHomeworkQueue(store, process).run();
  assert.equal(matches, 1); assert.equal(grades, 2);
  assert.deepEqual(store.getJob(auto.id).referenceResolution, resolution);
  assert.equal(store.getJob(images.id).teacherAnswers, undefined);
});

test('匹配未知ID、错误版本或后来变更版本时丢弃引用，继续独立批改', async t => {
  const { store, answerStore, settings, addProblem } = await fixture(t);
  const problem = addProblem({ diagrams: 0 });
  const cases = [
    () => ({ ...resolved(problem), matches: [{ problemId: randomUUID(), version: 2, evidence: '伪造' }] }),
    () => ({ ...resolved(problem), matches: [{ problemId: problem.id, version: 999, evidence: '错误版本' }] }),
    () => { answerStore.saveProblem(problem.id, problem.version, contentOf(problem), 'verified'); return resolved(problem); },
  ];
  for (const response of cases) {
    const job = store.addJob({ ...settings, answerSource: 'auto' });
    let grades=0;
    const process = createHomeworkLibraryPipeline({ store, answerStore, match: async () => response(), grade: async input => { grades++; assert.deepEqual(input.teacherAnswers,[]); assert.deepEqual(input.libraryDiagramImages,[]); assert.equal(input.referenceResolution.mode,'model'); return result; } });
    await createHomeworkQueue(store, process).run();
    assert.equal(store.getJob(job.id).status, 'completed'); assert.equal(grades,1);
    assert.deepEqual(store.getJob(job.id).teacherAnswers, []);
    assert.equal(store.getJob(job.id).referenceResolution.mode, 'model');
  }
  assert.deepEqual(readdirSync(store.referencesRoot), []);
});

test('自动匹配取消后忽略迟到匹配结果和进度，下一份图片任务正常完成', async t => {
  const { store, answerStore, settings, addProblem, teacher } = await fixture(t);
  const problem = addProblem();
  const cancelled = store.addJob({ ...settings, answerSource: 'auto' });
  const next = store.addJob({ ...settings, teacherImageIds: [teacher.id] });
  let finish, matchInput, grades = 0;
  const process = createHomeworkLibraryPipeline({ store, answerStore, match: input => { matchInput = input; return new Promise(resolve => { finish = resolve; }); }, grade: async () => { grades++; return result; } });
  const queue = createHomeworkQueue(store, process), running = queue.run();
  await tick(); assert.ok(finish);
  queue.cancel(cancelled.id); await running;
  finish(resolved(problem)); matchInput.onProgress('迟到的匹配进度'); await tick();
  assert.equal(grades, 1); assert.equal(store.getJob(next.id).status, 'completed');
  const saved = store.getJob(cancelled.id);
  assert.equal(saved.status, 'cancelled'); assert.equal(saved.result, null);
  assert.deepEqual(saved.teacherAnswers, []); assert.equal(saved.referenceResolution, undefined);
  assert.deepEqual(readdirSync(store.referencesRoot), []);
});

test('图形准备中停止后删除临时裁剪，不落引用且不复活已取消任务', async t => {
  let crops = 0, finish;
  const { store, answerStore, settings, addProblem, bytes } = await fixture(t, { cropDiagram: () => ++crops === 1 ? bytes : new Promise(resolve => { finish = resolve; }) });
  const problem = addProblem({ diagrams: 2 });
  const job = store.addJob({ ...settings, answerSource: 'auto' });
  const process = createHomeworkLibraryPipeline({ store, answerStore, match: async () => resolved(problem), grade: async () => assert.fail('已停止不能开始批改') });
  const queue = createHomeworkQueue(store, process), running = queue.run();
  await tick(); assert.equal(crops, 2); assert.ok(finish);
  queue.cancel(job.id); await running;
  finish(bytes); await tick();
  assert.equal(store.getJob(job.id).status, 'cancelled');
  assert.equal(store.getJob(job.id).referenceResolution, undefined);
  assert.deepEqual(readdirSync(store.referencesRoot), []);
});

test('图形读取只接受当前任务快照索引，无法跨任务读取或注入路径', async t => {
  const { store, settings, addProblem } = await fixture(t);
  const problem = addProblem(), library = await store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: [problem.id] });
  const auto = store.addJob({ ...settings, answerSource: 'auto' });
  for (const index of ['0', '../0', -1, 10, NaN, 0.5]) assert.throws(() => store.diagramBytes(library.id, index), /编号无效/);
  assert.throws(() => store.diagramBytes('../outside', 0), /编号无效/);
  assert.throws(() => store.diagramBytes(randomUUID(), 0), /任务不存在/);
  assert.throws(() => store.diagramBytes(auto.id, 0), /图形不存在/);
  assert.ok(store.diagramBytes(library.id, 0).length);
});

function routeFor(store, queue, connection) {
  const source = readFileSync(fileURLToPath(new URL('../app/api/homework/route.ts', import.meta.url)), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  runInNewContext(code, { exports, require: name => {
    if (name.endsWith('handoff-guard.mjs')) return { withDataAccess };
    if (name.endsWith('homework-workbench')) return { homeworkWorkbench: { store, queue } };
    if (name.endsWith('/workbench')) return { connection };
    if (name.endsWith('local-store.mjs')) return { checkLocalRequest: () => {}, imageMime: () => 'image/png' };
    if (name === '../../../lib/photo-storage.mjs') return photoStorage;
    if (name === '../../../lib/answer-documents.mjs') return { answerFileMime: () => 'image/png', renderPdf: async () => [] };
    throw new Error(`unexpected route dependency: ${name}`);
  }, Response, Request, Uint8Array, URL, Buffer, File });
  return exports;
}

test('新批改按上传答案选择方式，历史批改仍可读取冻结参考图形', async t => {
  const { store, settings, addProblem, teacher, bytes } = await fixture(t);
  const problem = addProblem();
  const historical = await store.addJob({ ...settings, answerSource: 'library', teacherProblemIds: [problem.id] });
  const secondStudentPage = store.addImage('student', '作答.png', bytes);
  const studentImageIds = [settings.studentImageId, secondStudentPage.id];
  let runs = 0, connections = 0;
  const route = routeFor(store, { run: () => { runs++; }, cancel: id => store.cancelJob(id) }, async () => { connections++; return { authenticated: true, models: [{ model: settings.model, supportedReasoningEfforts: [{ reasoningEffort: settings.effort }] }] }; });
  const post = body => route.POST(new Request('http://localhost:3210/api/homework', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'grade', ...settings, ...body }) }));
  const rejected = await post({ answerSource: 'auto', teacherAnswers: [{ commonStem: '伪造参考答案' }] });
  assert.equal(rejected.status, 400); assert.match((await rejected.json()).error, /不接受客户端/); assert.equal(connections, 0);
  const oldLibraryRequest = await post({ answerSource: 'library', teacherProblemIds: [problem.id] });
  assert.equal(oldLibraryRequest.status, 400); assert.equal(connections, 0);
  const independent = await post({ studentImageIds, answerSource: 'auto' });
  assert.equal(independent.status, 200);
  const independentJob = (await independent.json()).job;
  assert.equal(independentJob.answerSource, 'model');
  assert.deepEqual(independentJob.studentImageIds, studentImageIds);
  assert.equal(store.references(independentJob.id), undefined);
  const compared = await post({ studentImageIds, teacherImageIds: [teacher.id] });
  assert.equal(compared.status, 200); assert.equal(runs, 2);
  const comparedJob = (await compared.json()).job;
  assert.deepEqual(comparedJob.teacherImageIds, [teacher.id]);
  assert.deepEqual(comparedJob.studentImageIds, studentImageIds);
  assert.equal(store.references(comparedJob.id), undefined);
  const image = await route.GET(new Request(`http://localhost:3210/api/homework?referenceJob=${historical.id}&diagram=0`));
  assert.equal(image.status, 200); assert.equal(image.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), store.diagramBytes(historical.id, 0));
  for (const query of [`referenceJob=${historical.id}&diagram=../0`, `referenceJob=${historical.id}&diagram=00`, `referenceJob=${historical.id}&diagram=10`, 'referenceJob=../outside&diagram=0', 'diagram=0']) {
    assert.equal((await route.GET(new Request(`http://localhost:3210/api/homework?${query}`))).status, 400);
  }
});
import { withDataAccess } from '../lib/handoff-guard.mjs';
