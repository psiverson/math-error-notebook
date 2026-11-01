import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { runInNewContext } from 'node:vm';
import path from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import ts from 'typescript';
import { AnswerLibraryStore, createAnswerLibraryQueue } from '../lib/answer-library-store.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const clone = value => JSON.parse(JSON.stringify(value));
const settings = { provider: 'codex', model: 'mock-image-model', effort: 'high', note: '保留原稿' };
const batchStatus = (running, queued, paused) => ({ running, queued, paused, batchRunning: running, batchQueued: queued, singleRunning: 0, singleQueued: 0 });
const source = (bytes = 'original', name = 'teacher.png') => ({ name, mime: 'image/png', bytes: Buffer.from(bytes) });
const page = (bytes = 'rendered') => ({ mime: 'image/png', width: 100, height: 200, bytes: Buffer.from(bytes) });

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'answer-library-store-test-'));
  const databasePath = path.join(root, 'notebook.sqlite');
  const db = new Database(databasePath);
  db.pragma('foreign_keys = ON');
  // Existing modules have independent state, including live work.
  db.exec(`CREATE TABLE jobs(id TEXT PRIMARY KEY,status TEXT NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE homework_jobs(id TEXT PRIMARY KEY,status TEXT NOT NULL,result_json TEXT);
    CREATE TABLE questions(id TEXT PRIMARY KEY,content_json TEXT NOT NULL);
    CREATE TABLE knowledge_categories(id TEXT PRIMARY KEY,name TEXT NOT NULL);
    INSERT INTO jobs VALUES('live-analysis','running','{"manual":"retain"}');
    INSERT INTO homework_jobs VALUES('live-homework','queued',NULL),('history-homework','completed','{"correct":true}');
    INSERT INTO questions VALUES('saved-question','{"stem":"a≤−1","edited":true}');
    INSERT INTO knowledge_categories VALUES('similarity','相似');`);
  const legacySnapshot = () => Object.fromEntries(['jobs', 'homework_jobs', 'questions', 'knowledge_categories'].map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
  const previousLegacy = legacySnapshot();
  const store = new AnswerLibraryStore(db, root);
  const add = (label = randomUUID(), options = {}) => store.addDocument({ name: `${label}.png`, originals: [source(label)], pages: [page(label)], ...options }).document;
  const enqueue = (label = randomUUID()) => store.createRecognition(add(label).id, { ...settings, note: label });
  const complete = (document, contents) => {
    store.createRecognition(document.id, settings);
    const running = store.claimNext();
    assert.equal(running.id, document.id);
    assert.equal(store.complete(document.id, running.attempt, contents ?? [content(document.pages)]), true);
    return store.listProblems(document.id);
  };
  t.after(() => {
    if (db.open) {
      assert.deepEqual(legacySnapshot(), previousLegacy, '答案库不得改动批改、错题、分类和既有队列');
      assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
      assert.deepEqual(db.pragma('foreign_key_check'), []);
      db.close();
    }
    const resolved = path.resolve(root), temporary = path.resolve(tmpdir());
    assert.ok(resolved.startsWith(temporary + path.sep));
    assert.ok(path.basename(resolved).startsWith('answer-library-store-test-'));
    rmSync(resolved, { recursive: true, force: true });
  });
  return { root, db, store, add, enqueue, complete, databasePath, legacySnapshot, previousLegacy };
}

function content(pages, overrides = {}) {
  const children = [
    { id: randomUUID(), label: '(1)', prompt: '证明△ADE∽△ACD。', answer: '△ADE∽△ACD', solution: '∠A相等，∠AED=∠ADC。' },
    { id: randomUUID(), label: '(2)', prompt: '证明 CD²/BC²=AE/AC。', answer: 'CD²/BC²=AE/AC', solution: '保留教师所写相似与面积两种方法。' },
  ];
  return {
    title: '相似证明', source: '2024年试卷甲', questionNumber: '23', grade: '九年级',
    commonStem: '如图，D、E分别在AB、AC上，DE∥BC，∠BDC=∠DEC；BC=+2，a≤−1。',
    sharedSolution: '', diagramNotes: '原图结构完整保存', subquestions: children,
    expectedSubquestionLabels: ['(1)', '(2)'], knowledgePoints: ['相似'], warnings: [],
    regions: [
      { id: randomUUID(), pageId: pages[0].id, kind: 'stem', subquestionId: '', x: 0.1, y: 0.1, w: 0.7, h: 0.2 },
      { id: randomUUID(), pageId: pages.at(-1).id, kind: 'solution', subquestionId: children[1].id, x: 0.1, y: 0.4, w: 0.7, h: 0.3 },
    ], ...overrides,
  };
}

function controlledExtractor() {
  const calls = [], pending = [];
  const extract = input => {
    calls.push(input);
    return new Promise((resolve, reject) => pending.push({ input, resolve, reject }));
  };
  return { calls, extract,
    finish: (index, contents = [content(calls[index].pages)]) => pending[index].resolve(contents),
    fail: (index, message = '模型失败') => pending[index].reject(new Error(message)),
  };
}

function answersRoute(store, connection, queueOverrides = {}) {
  // Execute the real route with only its application dependencies replaced.
  // This never loads the live workbench, credentials or model connection.
  const route = readFileSync(new URL('../app/api/answers/route.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(route, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const exports = {};
  const dependencies = {
    '../../../lib/handoff-guard.mjs': { withDataAccess },
    '../../../lib/answer-library-workbench': { answerLibraryWorkbench: { store, queue: { status: () => store.queueStatus(), run: () => assert.fail('Bulk operations must not start or retry work'), ...queueOverrides } } },
    '../../../lib/workbench': { connection },
    '../../../verification/local-store.mjs': { checkLocalRequest: () => {} },
    '../../../lib/answer-documents.mjs': {},
  };
  runInNewContext(outputText, { exports, Error, Buffer, Response, require: specifier => {
    assert.ok(Object.hasOwn(dependencies, specifier), `Unexpected route import: ${specifier}`);
    return dependencies[specifier];
  } });
  return exports;
}
const modelConfig = options => ({ authenticated: true, models: [{ model: options.model, supportedReasoningEfforts: [{ reasoningEffort: options.effort }] }] });
const answerActionRequest = (action, options = {}) => new Request('http://127.0.0.1:3210/api/answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...options }) });
const modelChangeRequest = options => answerActionRequest('changeQueuedModel', options);
const answerSnapshot = db => Object.fromEntries(['answer_documents', 'answer_originals', 'answer_pages', 'answer_problems', 'answer_versions', 'answer_library_meta'].map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));

test('bulk model changes only waiting settings across providers and retains edits, notes, attempts and queue order', t => {
  const { store, db, add, enqueue, complete } = fixture(t);
  const review = add('unchanged-reviewed'); complete(review);
  const rerun = add('waiting-with-manual-answers'), [old] = complete(rerun);
  const edited = store.saveProblem(old.id, 1, { ...store.getVersions(old.id)[0].content, title: '人工校对保留', sharedSolution: '人工补充的第二种解法' }, 'verified');
  const failed = enqueue('unchanged-failed'); const failedAttempt = store.claimNext(); store.failRecognition(failed.id, failedAttempt.attempt, '原失败原因');
  const cancelled = enqueue('unchanged-cancelled'); store.cancelRecognition(cancelled.id);
  const ready = add('unchanged-ready');
  const active = enqueue('unchanged-active'); store.claimNext();
  const codex = enqueue('waiting-codex');
  const qwen = store.createRecognition(add('waiting-qwen').id, { provider: 'qwen', model: 'qwen-before', effort: 'standard', note: '千问来源独立备注' });
  const minimax = store.reRecognize(rerun.id, { provider: 'minimax', model: 'MiniMax-before', effort: 'high', note: '保留重识别备注' });
  const target = { provider: 'qwen', model: 'qwen-after', effort: 'thinking' };
  const matching = store.createRecognition(add('already-selected').id, { ...target, note: '相同设置的原备注' });
  const before = answerSnapshot(db), files = store.listDocuments().map(document => ({ id: document.id, originals: document.originals.map(original => store.originalBytes(original.id)), pages: document.pages.map(page => store.pageBytes(page.id)) }));
  assert.deepEqual(store.changeQueuedModel({ ...target, note: '不能覆盖任一来源备注' }), { updatedCount: 3, queuedCount: 4, runningCount: 1 });
  const after = answerSnapshot(db), changedIds = new Set([codex.id, qwen.id, minimax.id]);
  for (const previous of before.answer_documents) {
    const current = after.answer_documents.find(row => row.id === previous.id);
    if (!changedIds.has(previous.id)) assert.deepEqual(current, previous, `Unchanged document ${previous.name}`);
    else {
      assert.deepEqual(current, { ...previous, provider: target.provider, model: target.model, effort: target.effort, message: current.message, updated_at: current.updated_at });
      assert.match(current.message, /等待.*已更新模型设置/);
      assert.ok(current.updated_at >= previous.updated_at);
      if (previous.recognition_mode === 'append') assert.match(current.message, /人工校对记录将保留/);
    }
  }
  for (const table of Object.keys(before).filter(table => table !== 'answer_documents')) assert.deepEqual(after[table], before[table], table);
  assert.deepEqual(store.getProblem(edited.id), edited);
  assert.deepEqual(store.changeQueuedModel(target), { updatedCount: 0, queuedCount: 4, runningCount: 1 });
  assert.deepEqual(answerSnapshot(db), after, 'Identical settings must preserve messages and timestamps');
  assert.deepEqual(store.listDocuments().map(document => ({ id: document.id, originals: document.originals.map(original => store.originalBytes(original.id)), pages: document.pages.map(page => store.pageBytes(page.id)) })), files);
  const saved = store.saveProblem(edited.id, edited.version, { ...store.getVersions(edited.id)[0].content, title: '等待期间继续校对' }, 'verified');
  assert.equal(saved.version, 3); assert.equal(store.getVersions(saved.id).length, 3);
  for (const document of [review, failed, cancelled, ready, active, matching]) assert.equal(store.getDocument(document.id).provider, before.answer_documents.find(row => row.id === document.id).provider);
});

test('active recognition keeps its original model snapshot and the next task uses changed settings', async t => {
  const { store, enqueue, db } = fixture(t);
  const first = enqueue('active-model-snapshot'), second = enqueue('next-model-snapshot');
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run();
  await tick();
  const runningBefore = db.prepare('SELECT * FROM answer_documents WHERE id=?').get(first.id);
  const target = { provider: 'minimax', model: 'MiniMax-new', effort: 'high' };
  assert.deepEqual(store.changeQueuedModel(target), { updatedCount: 1, queuedCount: 1, runningCount: 1 });
  assert.deepEqual(db.prepare('SELECT * FROM answer_documents WHERE id=?').get(first.id), runningBefore);
  assert.deepEqual({ provider: fake.calls[0].provider, model: fake.calls[0].model, effort: fake.calls[0].effort, note: fake.calls[0].note }, { ...settings, note: 'active-model-snapshot' });
  assert.equal(fake.calls[0].signal.aborted, false);
  fake.finish(0); await tick();
  assert.deepEqual({ provider: fake.calls[1].provider, model: fake.calls[1].model, effort: fake.calls[1].effort, note: fake.calls[1].note }, { ...target, note: 'next-model-snapshot' });
  assert.equal(store.getDocument(second.id).attempt, second.attempt);
  fake.finish(1); await run; await queue.whenIdle();
  assert.equal(store.getDocument(first.id).status, 'review'); assert.equal(store.getDocument(second.id).status, 'review');
  const completed = answerSnapshot(db);
  assert.deepEqual(store.changeQueuedModel(target), { updatedCount: 0, queuedCount: 0, runningCount: 0 });
  assert.deepEqual(answerSnapshot(db), completed);
});

test('paused model switches survive a database reopen and resume in the original order without extra attempts', t => {
  const { store, db, root, databasePath, enqueue, add, complete } = fixture(t);
  const rerun = add('paused-rerun'), [old] = complete(rerun);
  const history = store.getVersions(old.id);
  const first = enqueue('paused-first'), second = store.reRecognize(rerun.id, { ...settings, provider: 'qwen', note: '原重识别备注' });
  store.setPaused(true);
  const orderBefore = db.prepare("SELECT id,queue_order,attempt,note,recognition_mode FROM answer_documents WHERE status='queued' ORDER BY queue_order").all();
  const target = { provider: 'codex', model: 'gpt-new', effort: 'ultra' };
  assert.deepEqual(store.changeQueuedModel(target), { updatedCount: 2, queuedCount: 2, runningCount: 0 });
  assert.equal(store.isPaused(), true); assert.equal(store.claimNext(), null);
  const after = answerSnapshot(db);
  assert.deepEqual(store.changeQueuedModel(target), { updatedCount: 0, queuedCount: 2, runningCount: 0 });
  assert.deepEqual(answerSnapshot(db), after);
  const reopenedDb = new Database(databasePath); reopenedDb.pragma('foreign_keys = ON');
  try {
    const reopened = new AnswerLibraryStore(reopenedDb, root);
    assert.equal(reopened.recoverInterrupted(), 0); assert.equal(reopened.isPaused(), true); assert.equal(reopened.claimNext(), null);
    assert.deepEqual(answerSnapshot(reopenedDb), after);
    assert.deepEqual(reopenedDb.prepare("SELECT id,queue_order,attempt,note,recognition_mode FROM answer_documents WHERE status='queued' ORDER BY queue_order").all(), orderBefore);
    reopened.setPaused(false);
    for (const previous of [first, second]) {
      const next = reopened.claimNext();
      assert.equal(next.id, previous.id); assert.equal(next.attempt, previous.attempt); assert.equal(next.note, previous.note); assert.equal(next.recognitionMode, previous.recognitionMode);
      assert.deepEqual({ provider: next.provider, model: next.model, effort: next.effort }, target);
      assert.equal(reopened.complete(next.id, next.attempt, [content(next.pages)]), true);
    }
    assert.equal(reopened.claimNext(), null); assert.deepEqual(reopened.getVersions(old.id), history);
  } finally { reopenedDb.close(); }
});

test('invalid bulk settings and a database write failure leave the whole queue unchanged', t => {
  const { store, db, enqueue } = fixture(t);
  enqueue('atomic-first'); const second = enqueue('atomic-second');
  const before = answerSnapshot(db), target = { provider: 'qwen', model: 'qwen-after', effort: 'thinking' };
  for (const invalid of [{ ...target, provider: 'unknown' }, { ...target, provider: 1 }, { ...target, model: '' }, { ...target, model: '   ' }, { ...target, model: 1 }, { ...target, model: 'x'.repeat(201) }, { ...target, effort: '' }, { ...target, effort: '   ' }, { ...target, effort: 1 }, { ...target, effort: 'x'.repeat(31) }]) {
    assert.throws(() => store.changeQueuedModel(invalid), /参数无效/);
    assert.deepEqual(answerSnapshot(db), before);
  }
  db.exec(`CREATE TRIGGER reject_bulk_settings BEFORE UPDATE OF model ON answer_documents WHEN NEW.id='${second.id}' BEGIN SELECT RAISE(ABORT,'test-model-rollback'); END;`);
  assert.throws(() => store.changeQueuedModel(target), /test-model-rollback/);
  assert.deepEqual(answerSnapshot(db), before, 'Earlier rows in the same update must also roll back');
  db.exec('DROP TRIGGER reject_bulk_settings');
  assert.deepEqual(store.changeQueuedModel(target), { updatedCount: 2, queuedCount: 2, runningCount: 0 });
});

test('bulk API validates the selected connection and responds without requiring a document ID or replacing notes', async t => {
  const { store, enqueue } = fixture(t);
  const document = enqueue('independent-source-note'); store.setPaused(true);
  const target = { provider: 'qwen', model: 'qwen-selected', effort: 'thinking' }, providers = [];
  const route = answersRoute(store, async provider => { providers.push(provider); return modelConfig(target); });
  const response = await route.POST(modelChangeRequest({ ...target, note: 'ignored-form-note' }));
  assert.equal(response.status, 200); assert.deepEqual(providers, ['qwen']);
  const payload = await response.json();
  assert.deepEqual(payload.modelChange, { updatedCount: 1, queuedCount: 1, runningCount: 0 });
  assert.deepEqual(payload.queue, batchStatus(0, 1, true));
  assert.equal(payload.documents[0].id, document.id); assert.equal(payload.documents[0].note, 'independent-source-note');
  assert.deepEqual({ provider: payload.documents[0].provider, model: payload.documents[0].model, effort: payload.documents[0].effort }, target);
  assert.deepEqual(payload.problems, []);
  const noChange = await route.POST(modelChangeRequest(target));
  assert.deepEqual((await noChange.json()).modelChange, { updatedCount: 0, queuedCount: 1, runningCount: 0 });
});

test('bulk API rejects unauthenticated, unavailable or malformed selections before any queue mutation', async t => {
  const { store, db, enqueue } = fixture(t);
  enqueue('api-invalid-first'); enqueue('api-invalid-second'); store.setPaused(true);
  const before = answerSnapshot(db), target = { provider: 'minimax', model: 'MiniMax-selected', effort: 'high' };
  const invalidConnections = [
    async () => ({ ...modelConfig(target), authenticated: false }),
    async () => modelConfig({ ...target, model: 'other-model' }),
    async () => modelConfig({ ...target, effort: 'other-effort' }),
    async () => { throw new Error('test-connection-unavailable'); },
  ];
  for (const connection of invalidConnections) {
    const response = await answersRoute(store, connection).POST(modelChangeRequest(target));
    assert.equal(response.status, 400); assert.deepEqual(answerSnapshot(db), before);
  }
  let connections = 0;
  const route = answersRoute(store, async () => { connections++; return modelConfig(target); });
  for (const invalid of [{ ...target, provider: undefined }, { ...target, provider: 'unknown' }, { ...target, provider: 1 }, { ...target, model: null }, { ...target, model: '  ' }, { ...target, effort: null }, { ...target, effort: '  ' }]) {
    const response = await route.POST(modelChangeRequest(invalid));
    assert.equal(response.status, 400); assert.match((await response.json()).error, /识别参数无效/); assert.deepEqual(answerSnapshot(db), before);
  }
  assert.equal(connections, 0, 'Invalid types must not trigger connection work');
});

test('a task claimed while bulk API connection validation awaits keeps its original settings', async t => {
  const { store, db, enqueue } = fixture(t);
  const first = enqueue('connection-race-first'), second = enqueue('connection-race-second');
  const target = { provider: 'qwen', model: 'qwen-selected', effort: 'thinking' };
  let resolveConnection, connections = 0;
  const route = answersRoute(store, () => { connections++; return new Promise(resolve => { resolveConnection = resolve; }); });
  const responsePending = route.POST(modelChangeRequest(target)); await tick();
  assert.equal(connections, 1); assert.equal(store.getDocument(second.id).model, settings.model);
  const newlyRunning = store.claimNext(); assert.equal(newlyRunning.id, first.id);
  const activeSnapshot = db.prepare('SELECT * FROM answer_documents WHERE id=?').get(first.id);
  resolveConnection(modelConfig(target));
  const response = await responsePending, payload = await response.json();
  assert.equal(response.status, 200); assert.deepEqual(payload.modelChange, { updatedCount: 1, queuedCount: 1, runningCount: 1 });
  assert.deepEqual(db.prepare('SELECT * FROM answer_documents WHERE id=?').get(first.id), activeSnapshot);
  assert.deepEqual({ provider: store.getDocument(second.id).provider, model: store.getDocument(second.id).model, effort: store.getDocument(second.id).effort }, target);
});

test('stop all cancels waiting and active initial or append work, preserves manual history and aborts only this queue', async t => {
  const { store, db, add, enqueue, complete } = fixture(t);
  const review = add('stop-all-reviewed'); complete(review);
  const activeDocument = add('stop-all-active-append'), [old] = complete(activeDocument);
  store.saveProblem(old.id, 1, { ...store.getVersions(old.id)[0].content, title: '已确认的人工校对答案' }, 'verified');
  const waitingAppend = add('stop-all-waiting-append'); complete(waitingAppend);
  const ready = add('stop-all-ready');
  const failed = enqueue('stop-all-already-failed'), failedAttempt = store.claimNext(); store.failRecognition(failed.id, failedAttempt.attempt, '保留原失败原因');
  const cancelled = enqueue('stop-all-already-cancelled'); store.cancelRecognition(cancelled.id);
  store.reRecognize(activeDocument.id, { ...settings, provider: 'minimax', note: '活跃重识别的独立备注' });
  const waitingInitial = enqueue('stop-all-waiting-initial');
  store.reRecognize(waitingAppend.id, { ...settings, provider: 'qwen', note: '等待重识别的独立备注' });
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run(); await tick();
  const separate = fixture(t), separateDocument = separate.enqueue('separate-module-work');
  const separateFake = controlledExtractor(), separateQueue = createAnswerLibraryQueue(separate.store, separateFake.extract), separateRun = separateQueue.run(); await tick();
  const before = answerSnapshot(db), retainedHistory = store.getVersions(old.id);
  const files = store.listDocuments().map(document => ({ id: document.id, originals: document.originals.map(original => store.originalBytes(original.id)), pages: document.pages.map(page => store.pageBytes(page.id)) }));
  assert.deepEqual(queue.cancelAll(), { cancelledCount: 3, cancelledQueuedCount: 2, cancelledRunningCount: 1 });
  assert.equal(fake.calls[0].signal.aborted, true); assert.equal(separateFake.calls[0].signal.aborted, false);
  assert.equal(separate.store.getDocument(separateDocument.id).status, 'running');
  assert.deepEqual(queue.status(), batchStatus(0, 0, true));
  const after = answerSnapshot(db), cancelledIds = new Set([activeDocument.id, waitingInitial.id, waitingAppend.id]);
  for (const previous of before.answer_documents) {
    const current = after.answer_documents.find(row => row.id === previous.id);
    if (!cancelledIds.has(previous.id)) assert.deepEqual(current, previous);
    else {
      assert.deepEqual(current, { ...previous, status: 'cancelled', message: current.message, updated_at: current.updated_at });
      assert.match(current.message, /已停止.*识别/);
      if (previous.recognition_mode === 'append') assert.match(current.message, /人工校对记录已保留/);
    }
  }
  for (const table of ['answer_originals', 'answer_pages', 'answer_problems', 'answer_versions']) assert.deepEqual(after[table], before[table], table);
  assert.deepEqual(store.listDocuments().map(document => ({ id: document.id, originals: document.originals.map(original => store.originalBytes(original.id)), pages: document.pages.map(page => store.pageBytes(page.id)) })), files);
  await run; await queue.whenIdle();
  fake.calls[0].onProgress('批量停止后的迟到进度'); fake.finish(0); await tick();
  assert.deepEqual(answerSnapshot(db), after); assert.deepEqual(store.getVersions(old.id), retainedHistory);
  const retry = store.retryRecognition(activeDocument.id);
  assert.equal(retry.attempt, before.answer_documents.find(row => row.id === activeDocument.id).attempt + 1);
  assert.equal(store.isPaused(), true); assert.equal(store.claimNext(), null);
  fake.calls[0].onProgress('重试后的旧进度');
  assert.equal(store.complete(activeDocument.id, retry.attempt - 1, [content(activeDocument.pages)]), false);
  queue.resume(); await tick();
  assert.equal(fake.calls.length, 2); assert.equal(fake.calls[1].note, retry.note);
  fake.calls[0].onProgress('新一轮运行时的旧进度');
  assert.equal(store.failRecognition(activeDocument.id, retry.attempt - 1, '旧失败'), false);
  fake.finish(1); await queue.whenIdle();
  assert.deepEqual(store.getVersions(old.id), retainedHistory); assert.equal(store.listProblems(activeDocument.id).length, 2);
  assert.equal(store.getDocument(waitingInitial.id).status, 'cancelled'); assert.equal(store.getDocument(waitingAppend.id).status, 'cancelled');
  for (const document of [review, ready, failed, cancelled]) assert.deepEqual(db.prepare('SELECT * FROM answer_documents WHERE id=?').get(document.id), before.answer_documents.find(row => row.id === document.id));
  separateFake.finish(0); await separateRun;
});

test('stop all handles active initial work and later model results cannot create cancelled answers', async t => {
  const { store, enqueue } = fixture(t);
  const first = enqueue('stop-initial-active'), second = enqueue('stop-initial-waiting');
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run(); await tick();
  assert.deepEqual(queue.cancelAll(), { cancelledCount: 2, cancelledQueuedCount: 1, cancelledRunningCount: 1 });
  await run; await queue.whenIdle();
  fake.calls[0].onProgress('晚到的初次识别进度'); fake.finish(0); await tick();
  assert.equal(store.getDocument(first.id).status, 'cancelled'); assert.equal(store.getDocument(second.id).status, 'cancelled');
  assert.equal(store.listProblems().length, 0); assert.equal(fake.calls.length, 1);
  const retry = store.retryRecognition(first.id);
  queue.resume(); await tick();
  assert.equal(store.complete(first.id, retry.attempt - 1, [content(first.pages)]), false);
  fake.finish(1); await queue.whenIdle();
  assert.equal(store.listProblems(first.id).length, 1); assert.equal(store.getDocument(second.id).status, 'cancelled');
});

test('stop all with no active work is repeatable and its paused state is durable', t => {
  const { store, db, root, add } = fixture(t);
  const ready = add('stop-empty-ready'), fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract);
  assert.deepEqual(queue.cancelAll(), { cancelledCount: 0, cancelledQueuedCount: 0, cancelledRunningCount: 0 });
  assert.deepEqual(queue.status(), batchStatus(0, 0, true));
  assert.deepEqual(store.getDocument(ready.id), ready);
  const after = answerSnapshot(db);
  assert.deepEqual(queue.cancelAll(), { cancelledCount: 0, cancelledQueuedCount: 0, cancelledRunningCount: 0 });
  assert.deepEqual(answerSnapshot(db), after); assert.equal(fake.calls.length, 0);
  const reopened = new AnswerLibraryStore(db, root);
  assert.equal(reopened.isPaused(), true); assert.equal(reopened.claimNext(), null);
});

test('stop-all database errors roll back cancellations and pause without aborting the live request', async t => {
  const { store, db, enqueue } = fixture(t);
  const first = enqueue('stop-atomic-active'), second = enqueue('stop-atomic-waiting');
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run(); await tick();
  const before = answerSnapshot(db);
  db.exec("CREATE TRIGGER reject_stop_pause BEFORE UPDATE ON answer_library_meta WHEN NEW.key='paused' BEGIN SELECT RAISE(ABORT,'test-stop-rollback'); END;");
  assert.throws(() => queue.cancelAll(), /test-stop-rollback/);
  assert.deepEqual(answerSnapshot(db), before); assert.equal(fake.calls[0].signal.aborted, false);
  db.exec('DROP TRIGGER reject_stop_pause');
  fake.finish(0); await tick(); fake.finish(1); await run;
  assert.equal(store.getDocument(first.id).status, 'review'); assert.equal(store.getDocument(second.id).status, 'review');
});

test('stop-all API needs neither a document ID nor a model connection and returns cancellation counts', async t => {
  const { store, enqueue } = fixture(t);
  const first = enqueue('stop-api-active'); enqueue('stop-api-waiting');
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run(); await tick();
  const route = answersRoute(store, () => assert.fail('Stopping work must not read model credentials'), { cancelAll: () => queue.cancelAll() });
  const request = () => new Request('http://127.0.0.1:3210/api/answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancelAll' }) });
  const response = await route.POST(request()), payload = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(payload.stopAll, { cancelledCount: 2, cancelledQueuedCount: 1, cancelledRunningCount: 1 });
  assert.deepEqual(payload.queue, batchStatus(0, 0, true)); assert.ok(payload.documents.every(document => document.status === 'cancelled'));
  await run; await queue.whenIdle(); fake.finish(0); await tick();
  assert.equal(store.listProblems(first.id).length, 0);
  const again = await route.POST(request()); assert.equal(again.status, 200);
  assert.deepEqual((await again.json()).stopAll, { cancelledCount: 0, cancelledQueuedCount: 0, cancelledRunningCount: 0 });
});

test('single re-recognition and following single work run during batch pause with their own saved settings', async t => {
  const { store, db, add, enqueue, complete } = fixture(t);
  const reviewed = add('paused-single-rerun'), [old] = complete(reviewed);
  const saved = store.saveProblem(old.id, 1, { ...store.getVersions(old.id)[0].content, title: '单份重新识别前的校对' }, 'verified'), history = store.getVersions(saved.id);
  const batch = enqueue('paused-batch-waiting'); store.setPaused(true);
  const single = store.reRecognize(reviewed.id, { ...settings, provider: 'minimax', model: 'single-model', note: '本份专用备注', executionMode: 'single' });
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run(); await tick();
  assert.equal(fake.calls.length, 1); assert.equal(fake.calls[0].executionMode, 'single'); assert.equal(fake.calls[0].note, single.note);
  assert.deepEqual(queue.status(), { running: 1, queued: 1, paused: true, batchRunning: 0, batchQueued: 1, singleRunning: 1, singleQueued: 0 });
  const next = store.createRecognition(add('paused-next-single').id, { ...settings, provider: 'qwen', model: 'next-single-model', note: '下一份独立备注', executionMode: 'single' });
  const nextBefore = db.prepare('SELECT * FROM answer_documents WHERE id=?').get(next.id), batchTarget = { provider: 'codex', model: 'new-batch-model', effort: 'ultra' };
  assert.deepEqual(store.changeQueuedModel(batchTarget), { updatedCount: 1, queuedCount: 1, runningCount: 0 });
  assert.deepEqual(db.prepare('SELECT * FROM answer_documents WHERE id=?').get(next.id), nextBefore);
  assert.equal(queue.run(), run); fake.finish(0); await tick();
  assert.equal(fake.calls.length, 2); assert.equal(fake.calls[1].executionMode, 'single'); assert.equal(fake.calls[1].model, next.model); assert.equal(fake.calls[1].note, next.note);
  fake.finish(1); await run; await queue.whenIdle();
  assert.equal(store.getDocument(batch.id).status, 'queued'); assert.equal(store.isPaused(), true);
  assert.deepEqual(store.getVersions(saved.id), history); assert.equal(store.listProblems(reviewed.id).length, 2);
  queue.resume(); await tick();
  assert.equal(fake.calls.length, 3); assert.equal(fake.calls[2].executionMode, 'batch'); assert.equal(fake.calls[2].model, batchTarget.model);
  fake.finish(2); await queue.whenIdle(); assert.equal(store.getDocument(batch.id).status, 'review');
});

test('a new single action starts alongside an active batch and batch pause leaves the single lane draining', async t => {
  const { store, add, enqueue } = fixture(t);
  const firstBatch = enqueue('parallel-first-batch'), nextBatch = enqueue('parallel-next-batch');
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run(); await tick();
  assert.deepEqual(fake.calls.map(call => call.note), ['parallel-first-batch']);
  const firstSingle = store.createRecognition(add('parallel-first-single').id, { ...settings, note: 'parallel-first-single', executionMode: 'single' });
  assert.equal(queue.run(), run); await tick();
  assert.deepEqual(fake.calls.map(call => call.note), ['parallel-first-batch', 'parallel-first-single']);
  assert.equal(fake.calls[0].executionMode, 'batch'); assert.equal(fake.calls[1].executionMode, 'single');
  const nextSingle = store.createRecognition(add('parallel-next-single').id, { ...settings, note: 'parallel-next-single', executionMode: 'single' }); queue.run();
  queue.pause();
  let idle = false; const idlePromise = queue.whenIdle().then(() => { idle = true; });
  fake.finish(0); await tick();
  assert.equal(store.getDocument(nextBatch.id).status, 'queued'); assert.equal(fake.calls[1].signal.aborted, false); assert.equal(idle, false);
  fake.finish(1); await tick();
  assert.equal(fake.calls[2].note, 'parallel-next-single'); assert.equal(store.isPaused(), true); assert.equal(idle, false);
  queue.resume(); await tick();
  assert.equal(fake.calls[3].note, 'parallel-next-batch');
  assert.deepEqual(queue.status(), { running: 2, queued: 0, paused: false, batchRunning: 1, batchQueued: 0, singleRunning: 1, singleQueued: 0 });
  fake.finish(3); await tick(); assert.equal(idle, false);
  fake.finish(2); await run; await idlePromise;
  for (const document of [firstBatch, nextBatch, firstSingle, nextSingle]) assert.equal(store.getDocument(document.id).status, 'review');
  assert.deepEqual(queue.status(), batchStatus(0, 0, false));
});

test('cancelling or deleting a task in one lane preserves the other active request and ignores late results', async t => {
  const { store, add, enqueue } = fixture(t);
  const firstBatch = enqueue('lane-delete-batch'), nextBatch = enqueue('lane-next-batch');
  const firstSingle = store.createRecognition(add('lane-cancel-single').id, { ...settings, note: 'lane-cancel-single', executionMode: 'single' });
  const nextSingle = store.createRecognition(add('lane-next-single').id, { ...settings, note: 'lane-next-single', executionMode: 'single' });
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run(); await tick();
  const batchIndex = fake.calls.findIndex(call => call.executionMode === 'batch'), singleIndex = fake.calls.findIndex(call => call.executionMode === 'single');
  assert.equal(queue.cancel(firstSingle.id).status, 'cancelled');
  assert.equal(fake.calls[singleIndex].signal.aborted, true); assert.equal(fake.calls[batchIndex].signal.aborted, false); await tick();
  const nextSingleIndex = fake.calls.findIndex(call => call.note === 'lane-next-single'); assert.ok(nextSingleIndex >= 0);
  store.deleteDocument(firstBatch.id); await tick();
  assert.equal(fake.calls[batchIndex].signal.aborted, true); assert.equal(fake.calls[nextSingleIndex].signal.aborted, false);
  const nextBatchIndex = fake.calls.findIndex(call => call.note === 'lane-next-batch'); assert.ok(nextBatchIndex >= 0);
  fake.calls[batchIndex].onProgress('已删除批量任务的旧回调'); fake.finish(batchIndex);
  fake.calls[singleIndex].onProgress('已停止单份任务的旧回调'); fake.finish(singleIndex); await tick();
  assert.throws(() => store.getDocument(firstBatch.id), /不存在/); assert.equal(store.listProblems(firstSingle.id).length, 0);
  fake.finish(nextBatchIndex); fake.finish(nextSingleIndex); await run; await queue.whenIdle();
  assert.equal(store.getDocument(nextBatch.id).status, 'review'); assert.equal(store.getDocument(nextSingle.id).status, 'review');
});

test('stop all cancels both lanes and waiting tasks while late callbacks stay fenced after a single retry', async t => {
  const { store, db, add, enqueue, complete } = fixture(t);
  const rerun = add('two-lane-single-rerun'), [old] = complete(rerun), history = store.getVersions(old.id);
  const batch = enqueue('two-lane-active-batch'); enqueue('two-lane-waiting-batch');
  store.reRecognize(rerun.id, { ...settings, note: 'two-lane-active-single', executionMode: 'single' });
  store.createRecognition(add('two-lane-waiting-single').id, { ...settings, executionMode: 'single' });
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run(); await tick();
  assert.equal(fake.calls.length, 2);
  assert.deepEqual(queue.cancelAll(), { cancelledCount: 4, cancelledQueuedCount: 2, cancelledRunningCount: 2 });
  assert.ok(fake.calls.every(call => call.signal.aborted));
  const after = answerSnapshot(db); await run; await queue.whenIdle();
  fake.calls[0].onProgress('批量旧进度'); fake.calls[1].onProgress('单份旧进度'); fake.finish(0); fake.fail(1, '停止后的迟到错误'); await tick();
  assert.deepEqual(answerSnapshot(db), after); assert.deepEqual(store.getVersions(old.id), history);
  const retry = store.retryRecognition(rerun.id);
  assert.equal(retry.executionMode, 'single'); assert.equal(store.isPaused(), true);
  queue.run(); await tick(); assert.equal(fake.calls.length, 3); assert.equal(fake.calls[2].executionMode, 'single');
  assert.equal(store.complete(rerun.id, retry.attempt - 1, [content(rerun.pages)]), false);
  fake.finish(2); await queue.whenIdle();
  assert.equal(store.getDocument(batch.id).status, 'cancelled'); assert.deepEqual(store.getVersions(old.id), history); assert.equal(store.listProblems(rerun.id).length, 2);
});

test('restart retains each lane and queued order without starting work until an explicit action', async t => {
  const { store, db, root, add, enqueue } = fixture(t);
  const activeBatch = enqueue('restart-active-batch'), activeSingle = store.createRecognition(add('restart-active-single').id, { ...settings, executionMode: 'single' });
  assert.equal(store.claimNext('batch').id, activeBatch.id); assert.equal(store.claimNext('single').id, activeSingle.id);
  const waitingBatch = enqueue('restart-waiting-batch'), waitingSingle = store.createRecognition(add('restart-waiting-single').id, { ...settings, note: '重启后独立备注', executionMode: 'single' });
  const queued = db.prepare("SELECT * FROM answer_documents WHERE status='queued' ORDER BY queue_order").all();
  const reopened = new AnswerLibraryStore(db, root); assert.equal(reopened.recoverInterrupted(), 2);
  assert.deepEqual(db.prepare("SELECT * FROM answer_documents WHERE status='queued' ORDER BY queue_order").all(), queued);
  assert.equal(reopened.getDocument(activeBatch.id).status, 'failed'); assert.equal(reopened.getDocument(activeSingle.id).status, 'failed');
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(reopened, fake.extract); await tick();
  assert.equal(fake.calls.length, 0); assert.equal(reopened.isPaused(), true);
  const run = queue.run(); await tick();
  assert.equal(fake.calls.length, 1); assert.equal(fake.calls[0].executionMode, 'single'); assert.equal(fake.calls[0].note, waitingSingle.note);
  fake.finish(0); await run;
  assert.equal(reopened.getDocument(waitingSingle.id).status, 'review'); assert.equal(reopened.getDocument(waitingBatch.id).status, 'queued'); assert.equal(reopened.isPaused(), true);
});

test('legacy execution-mode migration keeps old documents in the batch lane with all data unchanged', t => {
  const { store, db, root, add, enqueue, complete } = fixture(t);
  const reviewed = add('legacy-execution-reviewed'), [old] = complete(reviewed), history = store.getVersions(old.id);
  const waiting = enqueue('legacy-execution-waiting');
  db.exec('DROP INDEX answer_documents_lane_queue'); db.exec('ALTER TABLE answer_documents DROP COLUMN execution_mode');
  const before = db.prepare('SELECT * FROM answer_documents ORDER BY rowid').all();
  const upgraded = new AnswerLibraryStore(db, root);
  assert.deepEqual(db.prepare('SELECT * FROM answer_documents ORDER BY rowid').all(), before.map(row => ({ ...row, execution_mode: 'batch' })));
  assert.equal(upgraded.getDocument(waiting.id).executionMode, 'batch'); assert.deepEqual(upgraded.getVersions(old.id), history);
});

test('API persists explicit single actions, defaults to batch, and retry changes only execution mode', async t => {
  const { store, db, add, enqueue, complete } = fixture(t);
  const rerun = add('api-single-reviewed'); complete(rerun);
  const failed = enqueue('api-single-retry-note'), failedAttempt = store.claimNext(); store.failRecognition(failed.id, failedAttempt.attempt, '可单份重试');
  const ready = add('api-default-batch'), current = { provider: 'qwen', model: 'api-single-model', effort: 'thinking' }, calls = [];
  const route = answersRoute(store, async provider => { calls.push(provider); return provider === settings.provider ? modelConfig(settings) : modelConfig(current); }, { run: () => Promise.resolve() });
  let response = await route.POST(answerActionRequest('recognize', { id: ready.id, ...current, note: '批量默认备注' }));
  assert.equal(response.status, 202); assert.equal((await response.json()).document.executionMode, 'batch');
  response = await route.POST(answerActionRequest('reRecognize', { id: rerun.id, ...current, executionMode: 'single', note: '单份本次备注' }));
  assert.equal(response.status, 202); assert.equal((await response.json()).document.executionMode, 'single');
  const previous = store.getDocument(failed.id);
  response = await route.POST(answerActionRequest('retry', { id: failed.id, executionMode: 'single', provider: 'unknown', model: 'must-not-replace', effort: 'invalid', note: '不能替换重试备注' }));
  assert.equal(response.status, 202); const retried = (await response.json()).document;
  assert.deepEqual({ provider: retried.provider, model: retried.model, effort: retried.effort, note: retried.note }, { provider: previous.provider, model: previous.model, effort: previous.effort, note: previous.note });
  assert.equal(retried.executionMode, 'single'); assert.equal(retried.attempt, previous.attempt + 1);
  assert.deepEqual(calls, ['qwen', 'qwen', 'codex']);
  const before = answerSnapshot(db), callCount = calls.length;
  for (const executionMode of ['invalid', '', null, 1, false]) {
    response = await route.POST(answerActionRequest('reRecognize', { id: rerun.id, ...current, executionMode }));
    assert.equal(response.status, 400); assert.match((await response.json()).error, /执行方式无效/); assert.deepEqual(answerSnapshot(db), before);
  }
  assert.equal(calls.length, callCount);
  for (const executionMode of ['invalid', null, 1]) {
    assert.throws(() => store.createRecognition(add(`invalid-mode-${executionMode}`).id, { ...settings, executionMode }), /参数无效/);
  }
});

test('restart interrupts only running recognition and preserves queued order and settings', t => {
  const { store, db, root, enqueue, add, complete, previousLegacy, legacySnapshot } = fixture(t);
  const running = enqueue('interrupted-running'), queued = enqueue('interrupted-queued');
  assert.equal(store.claimNext().id, running.id);
  const cancelled = enqueue('cancelled'); store.cancelRecognition(cancelled.id);
  const finished = add('finished');
  // Finish an independent document without changing the interrupted work.
  db.prepare("UPDATE answer_documents SET status='review',message='已有人工答案' WHERE id=?").run(finished.id);
  const reopened = new AnswerLibraryStore(db, root);
  assert.equal(reopened.getDocument(running.id).status, 'running', '构造函数不能中断活跃任务');
  assert.equal(reopened.getDocument(queued.id).status, 'queued');
  assert.equal(reopened.recoverInterrupted(), 1);
  assert.equal(reopened.recoverInterrupted(), 0);
  assert.equal(reopened.getDocument(running.id).status, 'failed');
  assert.equal(reopened.getDocument(queued.id).status, 'queued');
  assert.equal(reopened.isPaused(), true);
  assert.deepEqual(reopened.getDocument(queued.id), queued);
  reopened.setPaused(false);
  assert.equal(reopened.claimNext().id, queued.id);
  reopened.setPaused(true);
  assert.equal(reopened.getDocument(cancelled.id).status, 'cancelled');
  assert.equal(reopened.getDocument(finished.id).status, 'review');
  assert.deepEqual(legacySnapshot(), previousLegacy);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'answer_%' ORDER BY name").all().map(row => row.name);
  assert.deepEqual(tables, ['answer_documents', 'answer_library_meta', 'answer_originals', 'answer_pages', 'answer_problems', 'answer_versions']);
});

test('identical original bytes deduplicate after renaming without overwriting originals or edited answers', t => {
  const { store, complete } = fixture(t);
  const first = store.addDocument({ name: 'first.pdf', originals: [{ ...source('pdf-source', 'first.pdf'), mime: 'application/pdf' }], pages: [page('page-one'), page('page-two')] });
  const [problem] = complete(first.document);
  const saved = store.saveProblem(problem.id, problem.version, { ...content(first.document.pages), subquestions: problem.subquestions, regions: problem.regions, title: '人工已改' });
  const duplicate = store.addDocument({ name: 'renamed.pdf', originals: [{ ...source('pdf-source', 'renamed.pdf'), mime: 'application/pdf' }], pages: [page('different-render')] });
  assert.equal(first.duplicate, false); assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.document.id, first.document.id); assert.equal(duplicate.document.pages.length, 2);
  assert.equal(store.findDuplicateDocument([{ ...source('pdf-source', 'third.pdf'), mime: 'application/pdf' }]).id, first.document.id);
  assert.equal(store.findDuplicateDocument([source('different')]), null);
  assert.deepEqual(store.originalBytes(first.document.originals[0].id), Buffer.from('pdf-source'));
  assert.equal(store.getOriginal(first.document.originals[0].id).name, 'first.pdf');
  assert.deepEqual(store.pageBytes(first.document.pages[1].id), Buffer.from('page-two'));
  assert.equal(store.getProblem(saved.id).title, '人工已改'); assert.equal(store.getVersions(saved.id).length, 2);
  assert.equal(store.listDocuments().length, 1);
});

test('multi-photo digest retains boundaries and page order; different sources do not collapse', t => {
  const { store } = fixture(t);
  const documents = [[source('ab'), source('c')], [source('a'), source('bc')], [source('c'), source('ab')]].map((originals, index) => store.addDocument({ name: `batch-${index}`, originals, pages: [page('one'), page('two')] }).document);
  assert.equal(new Set(documents.map(document => document.id)).size, 3);
  assert.equal(new Set(documents.map(document => document.digest)).size, 3);
  assert.deepEqual(documents[0].pages.map(value => value.pageNumber), [1, 2]);
  assert.deepEqual(documents[0].originals.map(value => store.originalBytes(value.id).toString()), ['ab', 'c']);
});

test('concurrent database writers import exact bytes once and leave one consistent file set', async t => {
  const { store, root, databasePath } = fixture(t);
  const moduleUrl = new URL('../lib/answer-library-store.mjs', import.meta.url).href;
  const sqlitePath = createRequire(import.meta.url).resolve('better-sqlite3');
  const workerCode = `const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      const Database = require(workerData.sqlitePath);
      const { AnswerLibraryStore } = await import(workerData.moduleUrl);
      const db = new Database(workerData.databasePath); db.pragma('foreign_keys = ON'); db.pragma('busy_timeout = 5000');
      const store = new AnswerLibraryStore(db, workerData.root);
      parentPort.postMessage({ ready: true });
      parentPort.once('message', () => {
        try { parentPort.postMessage({ result: store.addDocument({ name: workerData.name, originals: [{name: workerData.name, mime:'image/png', bytes:Buffer.from('same-concurrent-source')}], pages:[{mime:'image/png',width:100,height:200,bytes:Buffer.from('same-page')}] }) }); }
        catch(error) { parentPort.postMessage({ error: error.message }); }
        finally { db.close(); parentPort.close(); }
      });
    })().catch(error => { parentPort.postMessage({ error:error.message }); parentPort.close(); });`;
  const workers = [0, 1].map(index => new Worker(workerCode, { eval: true, workerData: { root, databasePath, moduleUrl, sqlitePath, name: `writer-${index}.png` } }));
  t.after(async () => { await Promise.all(workers.map(worker => worker.terminate())); });
  const messages = workers.map(worker => ({ worker, ready: new Promise((resolve, reject) => { worker.once('error', reject); worker.once('message', message => message.ready ? resolve() : reject(new Error(message.error))); }) }));
  await Promise.all(messages.map(value => value.ready));
  const results = workers.map(worker => new Promise((resolve, reject) => { worker.once('error', reject); worker.once('message', message => message.error ? reject(new Error(message.error)) : resolve(message.result)); }));
  workers.forEach(worker => worker.postMessage('import'));
  const imported = await Promise.all(results);
  assert.equal(imported[0].document.id, imported[1].document.id);
  assert.deepEqual(imported.map(value => value.duplicate).sort(), [false, true]);
  assert.equal(store.listDocuments().length, 1);
  assert.equal(readdirSync(store.originalsRoot).length, 1); assert.equal(readdirSync(store.pagesRoot).length, 1);
});

test('failed import rolls back every database row and newly written file', t => {
  const { store, db } = fixture(t);
  db.exec("CREATE TRIGGER fail_answer_page_insert BEFORE INSERT ON answer_pages BEGIN SELECT RAISE(ABORT,'test-page-insert'); END;");
  assert.throws(() => store.addDocument({ name: 'failed.png', originals: [source('failed')], pages: [page()] }), /test-page-insert/);
  assert.equal(store.listDocuments().length, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM answer_originals').get().n, 0);
  assert.deepEqual(readdirSync(store.originalsRoot), []); assert.deepEqual(readdirSync(store.pagesRoot), []);
});

test('manual drafts need no AI, retain initial versions and can append to a reviewed source', t => {
  const { store, add } = fixture(t);
  const document = add('manual');
  const blank = content(document.pages, { title: '', commonStem: '', sharedSolution: '', subquestions: [], expectedSubquestionLabels: [], warnings: [], regions: [{ id: randomUUID(), pageId: document.pages[0].id, kind: 'stem', subquestionId: '', x: 0, y: 0, w: 1, h: 1 }] });
  const first = store.addProblem(document.id, blank);
  assert.equal(first.version, 1); assert.equal(first.reviewStatus, 'draft');
  assert.equal(store.getDocument(document.id).status, 'review'); assert.equal(store.getDocument(document.id).problemCount, 1);
  const revised = content(document.pages);
  const saved = store.saveProblem(first.id, 1, revised, 'verified');
  assert.equal(saved.version, 2); assert.equal(saved.reviewStatus, 'verified');
  assert.deepEqual(store.getVersions(first.id).at(-1).content, blank);
  assert.equal(store.getVersions(first.id).at(-1).reviewStatus, 'draft');
  const second = store.addProblem(document.id, content(document.pages, { title: '第二道手动题' }));
  assert.deepEqual(store.listProblems(document.id).map(problem => problem.id), [first.id, second.id]);
  assert.equal(store.getDocument(document.id).problemCount, 2);
  assert.throws(() => store.createRecognition(document.id, settings), /已有识别或人工校对/);
  assert.equal(store.getDocument(document.id).provider, '');
});

test('manual creation rejects active recognition and cross-document regions atomically', t => {
  const { store, enqueue, add } = fixture(t);
  const active = enqueue('active-manual-block'), other = add('another-source');
  assert.throws(() => store.addProblem(active.id, content(active.pages)), /先停止/);
  store.claimNext(); assert.throws(() => store.addProblem(active.id, content(active.pages)), /先停止/);
  assert.throws(() => store.addProblem(other.id, content(active.pages)), /文档以外/);
  assert.equal(store.listProblems().length, 0);
  store.cancelRecognition(active.id);
  const created = store.addProblem(active.id, content(active.pages));
  assert.equal(created.version, 1); assert.equal(store.getDocument(active.id).status, 'review');
  assert.throws(() => store.retryRecognition(active.id), /失败或停止/);
});

test('version CAS rejects stale saves and keeps complete immutable snapshots and original IDs', t => {
  const { store, add, complete } = fixture(t);
  const document = add('versioned'), [original] = complete(document);
  const draft = clone(original); delete draft.id; delete draft.documentId; delete draft.version; delete draft.reviewStatus; delete draft.createdAt; delete draft.updatedAt; delete draft.duplicateIds;
  draft.title = '人工修改'; draft.subquestions[0].answer = '补充了人工核对的答案';
  const second = store.saveProblem(original.id, 1, draft, 'verified');
  assert.equal(second.version, 2); assert.equal(second.reviewStatus, 'verified');
  assert.deepEqual(second.subquestions.map(value => value.id), original.subquestions.map(value => value.id));
  assert.deepEqual(second.regions.map(value => value.id), original.regions.map(value => value.id));
  assert.throws(() => store.saveProblem(original.id, 1, draft, 'draft'), error => error.code === 'VERSION_CONFLICT' && error.status === 409);
  const versions = store.getVersions(original.id);
  assert.deepEqual(versions.map(value => value.version), [2, 1]); assert.equal(versions[1].content.title, original.title);
  versions[0].content.commonStem = '修改返回对象不能改库'; draft.subquestions[0].answer = '修改调用对象不能改库';
  assert.equal(store.getVersions(original.id)[0].content.commonStem, original.commonStem);
  assert.equal(store.getProblem(original.id).subquestions[0].answer, '补充了人工核对的答案');
  const invalidIds = clone(store.getVersions(original.id)[0].content); invalidIds.subquestions[0].id = randomUUID(); invalidIds.regions = [];
  assert.throws(() => store.saveProblem(original.id, 2, invalidIds), /保留原来的标识/);
  assert.equal(store.getProblem(original.id).version, 2);
});

test('verification blocks known missing subquestions, empty answers and unresolved warnings but draft saves remain possible', t => {
  const { store, add, complete } = fixture(t);
  const document = add('incomplete'), [original] = complete(document);
  const base = store.getVersions(original.id)[0].content;
  for (const mutate of [
    value => { value.subquestions.pop(); value.regions = []; },
    value => { value.subquestions[1].prompt = ''; },
    value => { value.subquestions[1].answer = ''; value.subquestions[1].solution = ''; },
    value => { value.warnings = ['遮挡符号待核对']; },
    value => { value.commonStem = ''; value.subquestions.forEach(question => { question.prompt = ''; }); },
  ]) {
    const next = clone(base); mutate(next);
    assert.throws(() => store.saveProblem(original.id, 1, next, 'verified'), /不能确认/);
    assert.equal(store.getProblem(original.id).version, 1);
  }
  const incomplete = clone(base); incomplete.warnings = ['人工待核对'];
  const draft = store.saveProblem(original.id, 1, incomplete, 'draft'); assert.equal(draft.version, 2); assert.equal(draft.reviewStatus, 'draft');
  const verified = store.saveProblem(original.id, 2, base, 'verified'); assert.equal(verified.version, 3); assert.equal(verified.reviewStatus, 'verified');
});

test('problem grouping retains same exam numbers and mathematical differences; duplicates are advisory only', t => {
  const { store, add, complete } = fixture(t);
  const first = add('source-one'), second = add('source-two'), third = add('source-three'), fourth = add('source-four');
  const [one] = complete(first);
  const [two] = complete(second, [content(second.pages, { source: '另一试卷第23题', commonStem: one.commonStem.replace('BC=+2', 'BC=−2') })]);
  const [three] = complete(third, [content(third.pages, { source: '另一试卷第23题', commonStem: one.commonStem.replace('a≤−1', 'a≥−1') })]);
  const [four] = complete(fourth, [content(fourth.pages, { source: '另一份同题原稿', commonStem: one.commonStem })]);
  assert.equal(store.listProblems().length, 4);
  for (const distinct of [two, three]) { assert.equal(distinct.questionNumber, one.questionNumber); assert.deepEqual(store.getProblem(distinct.id).duplicateIds, []); }
  assert.deepEqual(store.getProblem(one.id).duplicateIds, [four.id]); assert.deepEqual(store.getProblem(four.id).duplicateIds, [one.id]);
  assert.equal(store.getProblem(two.id).commonStem.includes('BC=−2'), true);
});

test('claim is atomic FIFO by enqueue order, persists attempt IDs, and cannot claim paused or already active work', t => {
  const { store, db, add } = fixture(t);
  const secondImported = add('import-two'), firstImported = add('import-one');
  const first = store.createRecognition(firstImported.id, settings), second = store.createRecognition(secondImported.id, settings);
  assert.equal(first.attempt, 1); assert.equal(second.attempt, 1);
  db.prepare('UPDATE answer_documents SET created_at=? WHERE id=?').run('2000-01-01', second.id);
  store.setPaused(true); assert.equal(store.claimNext(), null);
  assert.deepEqual(store.queueStatus(), batchStatus(0, 2, true));
  store.setPaused(false); assert.equal(store.claimNext().id, first.id); assert.equal(store.claimNext().id, second.id); assert.equal(store.claimNext(), null);
  assert.equal(store.getDocument(first.id).attempt, 1); assert.equal(store.getDocument(first.id).status, 'running');
  assert.deepEqual(store.queueStatus(), batchStatus(2, 0, false));
});

test('completion inserts all whole problems transactionally and never overwrites manual records', t => {
  const { store, add, enqueue, db } = fixture(t);
  const queued = enqueue('multiple-parents'), running = store.claimNext();
  const first = content(queued.pages), second = content(queued.pages, { title: '第二个独立整题', questionNumber: '23', commonStem: '不同题，a=5。' });
  assert.equal(store.complete(queued.id, running.attempt, [first, second]), true);
  const parents = store.listProblems(queued.id); assert.equal(parents.length, 2);
  assert.notEqual(parents[0].id, parents[1].id); assert.equal(store.getDocument(queued.id).status, 'review');
  assert.equal(store.complete(queued.id, running.attempt, [content(queued.pages)]), false);
  const manual = add('manual-never-overwrite'); store.addProblem(manual.id, content(manual.pages));
  db.prepare("UPDATE answer_documents SET status='failed' WHERE id=?").run(manual.id);
  assert.throws(() => store.createRecognition(manual.id, settings), /人工校对/);
  assert.throws(() => store.retryRecognition(manual.id), /人工校对/);
});

test('explicit re-recognition queues current settings and appends drafts without changing old rows or manual history', t => {
  const { store, add, complete, db } = fixture(t);
  const document = add('completed-rerun'), [old] = complete(document);
  const manualContent = clone(store.getVersions(old.id)[0].content);
  manualContent.title = '教师已人工确认'; manualContent.subquestions[0].answer = '人工补充答案';
  const verified = store.saveProblem(old.id, old.version, manualContent, 'verified');
  const manual = store.addProblem(document.id, content(document.pages, { commonStem: '人工新增的独立整题', title: '人工整题' }));
  // Historical positions may contain gaps; append after the actual maximum.
  db.prepare('UPDATE answer_problems SET position=9 WHERE id=?').run(manual.id);
  const previousRows = db.prepare('SELECT * FROM answer_problems WHERE document_id=? ORDER BY position').all(document.id);
  const previousVersions = db.prepare('SELECT v.* FROM answer_versions v JOIN answer_problems p ON p.id=v.problem_id WHERE p.document_id=? ORDER BY v.problem_id,v.version').all(document.id);
  const current = { provider: 'minimax', model: 'current-vision-model', effort: 'medium', note: '按当前备注重新核对' };
  assert.throws(() => store.createRecognition(document.id, current), /已有识别或人工校对/);
  const queued = store.reRecognize(document.id, current);
  assert.equal(queued.status, 'queued'); assert.equal(queued.recognitionMode, 'append'); assert.equal(queued.attempt, 2);
  for (const key of ['provider', 'model', 'effort', 'note']) assert.equal(queued[key], current[key]);
  assert.equal(queued.problemCount, 2); assert.match(queued.message, /重新识别.*保留/);
  assert.throws(() => store.reRecognize(document.id, settings), /先停止/);
  assert.equal(store.getDocument(document.id).attempt, queued.attempt);
  const running = store.claimNext(); assert.equal(running.id, document.id); assert.equal(running.model, current.model);
  assert.throws(() => store.reRecognize(document.id, settings), /先停止/);
  assert.equal(store.progress(document.id, running.attempt, '正在读取第1页'), true);
  assert.match(store.getDocument(document.id).message, /重新识别.*保留.*正在读取第1页/);
  assert.equal(store.complete(document.id, 1, [content(document.pages)]), false);
  const extracted = [content(document.pages), content(document.pages, { title: '新的第二整题', commonStem: '模型识别出新的整题' })];
  assert.equal(store.complete(document.id, running.attempt, extracted), true);
  const after = db.prepare('SELECT * FROM answer_problems WHERE document_id=? ORDER BY position').all(document.id);
  assert.deepEqual(after.slice(0, 2), previousRows);
  assert.deepEqual(after.slice(2).map(row => row.position), [10, 11]);
  const previousIds = new Set(previousRows.map(row => row.id));
  for (const row of after.slice(2)) {
    assert.equal(previousIds.has(row.id), false); assert.equal(row.version, 1); assert.equal(row.review_status, 'draft');
    assert.equal(store.getVersions(row.id).length, 1);
  }
  assert.deepEqual(db.prepare('SELECT * FROM answer_versions WHERE problem_id IN (?,?) ORDER BY problem_id,version').all(verified.id, manual.id), previousVersions);
  assert.equal(store.getProblem(verified.id).subquestions[0].answer, '人工补充答案');
  assert.equal(store.getProblem(verified.id).reviewStatus, 'verified');
  assert.equal(store.getDocument(document.id).status, 'review');
  assert.match(store.getDocument(document.id).message, /重新识别完成.*已保留.*新增2道草稿/);
});

test('failed and cancelled append attempts retry with persisted settings while previous answers remain intact', t => {
  const { store, add, complete, db, root } = fixture(t);
  const document = add('retry-rerun'), [old] = complete(document);
  const previous = store.getVersions(old.id);
  const changed = { provider: 'qwen', model: 'new-model', effort: 'high', note: '新设置' };
  store.reRecognize(document.id, changed);
  const failed = store.claimNext(); assert.equal(store.failRecognition(document.id, failed.attempt, '临时网络错误'), true);
  assert.match(store.getDocument(document.id).message, /重新识别失败.*保留.*临时网络错误/);
  const reopened = new AnswerLibraryStore(db, root), retried = reopened.retryRecognition(document.id);
  assert.equal(retried.recognitionMode, 'append'); assert.equal(retried.attempt, failed.attempt + 1);
  for (const key of ['provider', 'model', 'effort', 'note']) assert.equal(retried[key], changed[key]);
  const stopped = reopened.claimNext(); reopened.cancelRecognition(document.id);
  assert.match(reopened.getDocument(document.id).message, /停止重新识别.*已保留/);
  assert.equal(reopened.complete(document.id, stopped.attempt, [content(document.pages)]), false);
  const retryStopped = reopened.retryRecognition(document.id);
  assert.equal(retryStopped.attempt, stopped.attempt + 1);
  const active = reopened.claimNext();
  assert.equal(reopened.complete(document.id, stopped.attempt, [content(document.pages)]), false);
  assert.equal(reopened.complete(document.id, active.attempt, [content(document.pages)]), true);
  assert.equal(reopened.listProblems(document.id).length, 2); assert.deepEqual(reopened.getVersions(old.id), previous);
});

test('explicit re-recognition can rescue legacy failed manual answers while initial retry remains strict', t => {
  const { store, add, db } = fixture(t);
  for (const status of ['failed', 'cancelled']) {
    const document = add(`legacy-${status}`), old = store.addProblem(document.id, content(document.pages));
    db.prepare('UPDATE answer_documents SET status=? WHERE id=?').run(status, document.id);
    assert.equal(store.getDocument(document.id).recognitionMode, 'initial');
    assert.throws(() => store.createRecognition(document.id, settings), /人工校对/);
    assert.throws(() => store.retryRecognition(document.id), /人工校对/);
    const queued = store.reRecognize(document.id, settings); assert.equal(queued.recognitionMode, 'append');
    store.cancelRecognition(document.id);
    assert.equal(store.getProblem(old.id).version, 1); assert.equal(store.getVersions(old.id).length, 1);
  }
  const fresh = add('fresh-rerun-block');
  assert.throws(() => store.reRecognize(fresh.id, settings), /已完成/);
  assert.equal(store.getDocument(fresh.id).attempt, 0);
});

test('failed and cancelled initial attempts without results can requeue with current model settings', t => {
  const { store, add } = fixture(t);
  const current = { provider: 'qwen', model: 'replacement-model', effort: 'medium', note: '切换模型后重新识别' };
  for (const status of ['failed', 'cancelled']) {
    const document = add(`initial-empty-${status}`);
    store.createRecognition(document.id, settings); const initial = store.claimNext();
    if (status === 'failed') store.failRecognition(document.id, initial.attempt, '首轮模型失败');
    else store.cancelRecognition(document.id);
    assert.equal(store.getDocument(document.id).status, status);
    assert.equal(store.getDocument(document.id).problemCount, 0);
    assert.equal(store.getDocument(document.id).recognitionMode, 'initial');
    const rerun = store.reRecognize(document.id, current);
    assert.equal(rerun.status, 'queued'); assert.equal(rerun.recognitionMode, 'append');
    assert.equal(rerun.attempt, initial.attempt + 1);
    for (const key of ['provider', 'model', 'effort', 'note']) assert.equal(rerun[key], current[key]);
    const active = store.claimNext();
    assert.equal(store.complete(document.id, initial.attempt, [content(document.pages)]), false);
    assert.equal(store.complete(document.id, active.attempt, [content(document.pages)]), true);
    assert.equal(store.listProblems(document.id).length, 1);
  }
});

test('reviewed source with all extracted rows deleted can requeue from preserved originals', t => {
  const { store, add, complete, db } = fixture(t);
  const document = add('review-empty-rerun'), [old] = complete(document);
  const originalBytes = store.originalBytes(document.originals[0].id), pageBytes = store.pageBytes(document.pages[0].id);
  store.deleteProblem(old.id);
  assert.equal(store.getDocument(document.id).status, 'review'); assert.equal(store.getDocument(document.id).problemCount, 0);
  assert.throws(() => store.createRecognition(document.id, settings), /已有识别或人工校对/);
  const current = { ...settings, provider: 'minimax', model: 'replacement-model', note: '删除草稿后重识别' };
  const queued = store.reRecognize(document.id, current); assert.equal(queued.recognitionMode, 'append');
  assert.equal(queued.model, current.model); assert.equal(queued.note, current.note);
  const active = store.claimNext(); assert.equal(store.complete(document.id, active.attempt, [content(document.pages)]), true);
  const [fresh] = store.listProblems(document.id); assert.notEqual(fresh.id, old.id);
  assert.equal(fresh.version, 1); assert.equal(fresh.reviewStatus, 'draft');
  assert.equal(db.prepare('SELECT position FROM answer_problems WHERE id=?').get(fresh.id).position, 0);
  assert.deepEqual(store.originalBytes(document.originals[0].id), originalBytes);
  assert.deepEqual(store.pageBytes(document.pages[0].id), pageBytes);
});

test('malformed re-recognition results roll back only the new batch and preserve all prior answers', t => {
  const { store, add, complete, db } = fixture(t);
  const document = add('malformed-rerun'), [old] = complete(document);
  const before = db.prepare('SELECT * FROM answer_problems WHERE document_id=?').all(document.id), history = store.getVersions(old.id);
  store.reRecognize(document.id, settings); const running = store.claimNext();
  const malformed = content(document.pages); malformed.regions[0].pageId = randomUUID();
  assert.throws(() => store.complete(document.id, running.attempt, [content(document.pages), malformed]), /文档以外/);
  assert.deepEqual(db.prepare('SELECT * FROM answer_problems WHERE document_id=?').all(document.id), before);
  assert.deepEqual(store.getVersions(old.id), history); assert.equal(store.getDocument(document.id).status, 'running');
});

test('legacy schema upgrade preserves reviewed answers and initializes strict recognition mode', t => {
  const { store, add, complete, db, root } = fixture(t);
  const document = add('legacy-schema'), [old] = complete(document);
  const history = store.getVersions(old.id);
  db.exec('ALTER TABLE answer_documents DROP COLUMN recognition_mode');
  const upgraded = new AnswerLibraryStore(db, root);
  assert.equal(upgraded.getDocument(document.id).recognitionMode, 'initial');
  assert.deepEqual(upgraded.getVersions(old.id), history);
  assert.throws(() => upgraded.createRecognition(document.id, settings), /人工校对/);
  assert.equal(upgraded.reRecognize(document.id, settings).recognitionMode, 'append');
});

test('restart preserves queued re-recognition and retained answers while interrupted reruns remain retryable', t => {
  const { store, add, complete, db, root } = fixture(t);
  const first = add('restart-active-rerun'), second = add('restart-queued-rerun');
  const [firstProblem] = complete(first), [secondProblem] = complete(second);
  const history = store.getVersions(firstProblem.id);
  store.reRecognize(first.id, settings); const active = store.claimNext();
  const queued = store.reRecognize(second.id, { ...settings, provider: 'minimax', note: '保留排队参数' });
  const order = db.prepare('SELECT queue_order FROM answer_documents WHERE id=?').get(second.id).queue_order;
  const reopened = new AnswerLibraryStore(db, root);
  assert.equal(reopened.recoverInterrupted(), 1); assert.equal(reopened.claimNext(), null);
  assert.deepEqual(reopened.getDocument(second.id), queued);
  assert.equal(db.prepare('SELECT queue_order FROM answer_documents WHERE id=?').get(second.id).queue_order, order);
  assert.equal(reopened.getProblem(secondProblem.id).version, 1);
  assert.match(reopened.getDocument(first.id).message, /重新识别中断.*已保留/);
  assert.equal(reopened.complete(first.id, active.attempt, [content(first.pages)]), false);
  const retry = reopened.retryRecognition(first.id); assert.equal(retry.attempt, active.attempt + 1);
  reopened.setPaused(false); assert.equal(reopened.claimNext().id, second.id);
  const retried = reopened.claimNext(); assert.equal(retried.id, first.id);
  assert.deepEqual(reopened.getVersions(firstProblem.id), history);
});

test('one malformed extracted problem rolls back every parent and version', t => {
  const { store, enqueue } = fixture(t);
  const document = enqueue('transactional-extraction'), running = store.claimNext();
  const malformed = content(document.pages); malformed.regions[0].pageId = randomUUID();
  assert.throws(() => store.complete(document.id, running.attempt, [content(document.pages), malformed]), /文档以外/);
  assert.equal(store.listProblems(document.id).length, 0); assert.equal(store.getDocument(document.id).status, 'running');
  assert.throws(() => store.complete(document.id, running.attempt, []), /未识别出/);
});

test('attempt CAS prevents stale progress, success and errors after cancellation and retry', t => {
  const { store, enqueue } = fixture(t);
  const document = enqueue('attempt-cas'), first = store.claimNext();
  assert.equal(store.progress(document.id, first.attempt, '首轮进度'), true);
  store.cancelRecognition(document.id);
  const retry = store.retryRecognition(document.id); assert.equal(retry.attempt, first.attempt + 1);
  assert.equal(store.progress(document.id, first.attempt, '旧进度'), false);
  assert.equal(store.failRecognition(document.id, first.attempt, '旧失败'), false);
  assert.equal(store.complete(document.id, first.attempt, [content(document.pages)]), false);
  const current = store.claimNext(); assert.equal(current.attempt, retry.attempt);
  assert.equal(store.progress(document.id, current.attempt, '新轮进度'), true);
  assert.equal(store.complete(document.id, first.attempt, [content(document.pages)]), false);
  assert.equal(store.complete(document.id, current.attempt, [content(document.pages)]), true);
  assert.equal(store.failRecognition(document.id, current.attempt, '完成后的失败'), false);
});

test('queue stops only the selected request; ignored abort and late callbacks cannot resurrect a retried attempt', async t => {
  const { store, enqueue } = fixture(t);
  const first = enqueue('old-request'), next = enqueue('next-request');
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract);
  const run = queue.run(); assert.equal(queue.run(), run); assert.equal(createAnswerLibraryQueue(store, () => { throw new Error('must not replace'); }), queue);
  await tick(); assert.equal(fake.calls.length, 1); assert.equal(store.getDocument(first.id).status, 'running');
  queue.cancel(first.id); assert.equal(fake.calls[0].signal.aborted, true);
  const retried = store.retryRecognition(first.id); assert.equal(retried.attempt, 2); queue.run();
  await tick(); assert.deepEqual(fake.calls.map(call => call.note), ['old-request', 'next-request']);
  fake.calls[0].onProgress('过时的首轮进度'); fake.finish(0); await tick();
  assert.equal(store.getDocument(first.id).status, 'queued'); assert.equal(store.getDocument(first.id).message, '等待识别'); assert.equal(store.listProblems(first.id).length, 0);
  fake.finish(1); await tick(); assert.equal(fake.calls.length, 3); assert.equal(store.getDocument(first.id).status, 'running');
  fake.calls[0].onProgress('首轮回调不能影响第三轮'); fake.finish(2); await run; await queue.whenIdle();
  assert.equal(store.getDocument(first.id).status, 'review'); assert.equal(store.getDocument(next.id).status, 'review');
  assert.equal(store.listProblems(first.id).length, 1);
});

test('cancelled re-recognition ignores late model results and callbacks before and after retry', async t => {
  const { store, add, complete, db } = fixture(t);
  const document = add('cancel-late-rerun'), [old] = complete(document);
  const previous = db.prepare('SELECT * FROM answer_problems WHERE id=?').get(old.id), history = store.getVersions(old.id);
  store.reRecognize(document.id, settings);
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), firstRun = queue.run();
  await tick(); const stopped = queue.cancel(document.id);
  assert.equal(stopped.status, 'cancelled'); assert.equal(fake.calls[0].signal.aborted, true);
  await firstRun; await queue.whenIdle();
  fake.calls[0].onProgress('迟到的重新识别进度'); fake.finish(0); await tick();
  assert.deepEqual(store.getDocument(document.id), stopped); assert.equal(store.listProblems(document.id).length, 1);
  const retry = store.retryRecognition(document.id); queue.run(); await tick();
  assert.equal(fake.calls.length, 2); assert.equal(store.getDocument(document.id).attempt, retry.attempt);
  fake.calls[0].onProgress('旧回调不能改当前进度');
  assert.equal(store.complete(document.id, stopped.attempt, [content(document.pages)]), false);
  assert.equal(store.listProblems(document.id).length, 1);
  fake.finish(1); await queue.whenIdle();
  assert.equal(store.listProblems(document.id).length, 2);
  assert.deepEqual(db.prepare('SELECT * FROM answer_problems WHERE id=?').get(old.id), previous);
  assert.deepEqual(store.getVersions(old.id), history);
});

test('cancelling queued work is idempotent, preserves files and leaves active work uninterrupted', async t => {
  const { store, enqueue } = fixture(t);
  const first = enqueue('first'), skipped = enqueue('skip'), last = enqueue('last');
  const originals = skipped.originals.map(original => store.originalBytes(original.id));
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run(); await tick();
  assert.equal(queue.cancel(skipped.id).status, 'cancelled'); assert.deepEqual(queue.cancel(skipped.id), store.getDocument(skipped.id));
  assert.equal(fake.calls[0].signal.aborted, false); fake.finish(0); await tick();
  assert.deepEqual(fake.calls.map(call => call.note), ['first', 'last']); fake.finish(1); await run;
  assert.equal(store.getDocument(first.id).status, 'review'); assert.equal(store.getDocument(last.id).status, 'review');
  assert.equal(store.getDocument(skipped.id).status, 'cancelled'); assert.equal(store.getDocument(skipped.id).problemCount, 0);
  assert.deepEqual(skipped.originals.map(original => store.originalBytes(original.id)), originals);
});

test('pause finishes the active document, remains durable and resume processes appended documents in order', async t => {
  const { store, enqueue, root, db } = fixture(t);
  const first = enqueue('first'), second = enqueue('second');
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), run = queue.run(); await tick();
  assert.deepEqual(queue.pause(), batchStatus(1, 1, true));
  const third = enqueue('third'); queue.run();
  assert.equal(fake.calls[0].signal.aborted, false); fake.finish(0); await run; await queue.whenIdle();
  assert.equal(fake.calls.length, 1); assert.deepEqual(queue.status(), batchStatus(0, 2, true));
  assert.equal(new AnswerLibraryStore(db, root).isPaused(), true, '构造另一个 store 不应改变持久化暂停状态');
  queue.resume(); await tick(); assert.equal(fake.calls[1].note, 'second'); fake.finish(1); await tick(); assert.equal(fake.calls[2].note, 'third');
  fake.finish(2); await queue.whenIdle();
  for (const document of [first, second, third]) assert.equal(store.getDocument(document.id).status, 'review');
  assert.deepEqual(queue.status(), batchStatus(0, 0, false));
});

test('append while running is consumed without duplicate work; provider failure releases the following source', async t => {
  const { store, enqueue } = fixture(t);
  const first = enqueue('failed-first'), fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract);
  const run = queue.run(); await tick(); const second = enqueue('appended-second'); assert.equal(queue.run(), run);
  fake.fail(0, '网络暂不可用'); await tick(); assert.equal(fake.calls[1].note, 'appended-second');
  assert.equal(store.getDocument(first.id).status, 'failed'); assert.equal(store.getDocument(first.id).message, '网络暂不可用');
  fake.finish(1); await run; await queue.whenIdle(); assert.equal(store.getDocument(second.id).status, 'review');
  await queue.run(); assert.equal(fake.calls.length, 2);
});

test('late rejection after abort is handled and deleting a running source never recreates its rows', async t => {
  const { store, enqueue } = fixture(t);
  const first = enqueue('deleted-active'), next = enqueue('retained-next');
  const fake = controlledExtractor(), queue = createAnswerLibraryQueue(store, fake.extract), unhandled = [];
  const listener = error => unhandled.push(error); process.on('unhandledRejection', listener); t.after(() => process.off('unhandledRejection', listener));
  const run = queue.run(); await tick(); store.deleteDocument(first.id); await tick();
  assert.equal(fake.calls[0].signal.aborted, true); assert.equal(fake.calls[1].note, 'retained-next');
  fake.calls[0].onProgress('已删除来源迟到进度'); fake.fail(0, '迟到错误'); fake.finish(1); await run; await tick();
  assert.deepEqual(unhandled, []); assert.throws(() => store.getDocument(first.id), /不存在/);
  assert.equal(store.getDocument(next.id).status, 'review'); assert.equal(store.listProblems().length, 1);
});

test('database claim failure ends each lane once without spinning and releases idle waiters', async () => {
  const claims = []; let statusCalls = 0;
  const fakeStore = { isPaused: () => false, claimNext: mode => { claims.push(mode); throw new Error('database unavailable'); }, queueStatus: () => { statusCalls++; return { queued: 1 }; } };
  const queue = createAnswerLibraryQueue(fakeStore, () => { throw new Error('model must not start'); });
  const running = queue.run(), idle = queue.whenIdle();
  await assert.rejects(running, /database unavailable/); await idle; await tick(); await tick();
  assert.deepEqual(claims, ['batch', 'single']); assert.equal(statusCalls, 0);
});

test('unexpected database status failure while finishing drain also releases idle waiters', async () => {
  let pauseReads = 0;
  const fakeStore = { isPaused: () => { if (++pauseReads > 1) throw new Error('database closed'); return false; }, claimNext: () => null };
  const queue = createAnswerLibraryQueue(fakeStore, () => { throw new Error('model must not start'); });
  const running = queue.run(), idle = queue.whenIdle();
  await assert.rejects(running, /database closed/); await idle;
  assert.equal(pauseReads, 2);
});

test('deleting a problem removes all versions but preserves other parents and source bytes', t => {
  const { store, add, complete } = fixture(t);
  const document = add('delete-parent'), [first, second] = complete(document, [content(document.pages), content(document.pages, { title: '保留的另一整题' })]);
  store.saveProblem(first.id, 1, store.getVersions(first.id)[0].content, 'verified');
  const pageBefore = store.pageBytes(document.pages[0].id), originalBefore = store.originalBytes(document.originals[0].id);
  assert.deepEqual(store.deleteProblem(first.id), { id: first.id, documentId: document.id, deleted: true });
  assert.throws(() => store.getProblem(first.id), /不存在/); assert.equal(store.getDocument(document.id).problemCount, 1);
  assert.equal(store.getProblem(second.id).title, '保留的另一整题');
  assert.deepEqual(store.pageBytes(document.pages[0].id), pageBefore); assert.deepEqual(store.originalBytes(document.originals[0].id), originalBefore);
});

test('delete source removes only its rows and files; database failure restores rows and all moved files', t => {
  const { store, add, complete, db } = fixture(t);
  const target = add('delete-all'), retained = add('retained-document'); const [problem] = complete(target);
  store.saveProblem(problem.id, 1, store.getVersions(problem.id)[0].content, 'verified');
  const targetFiles = [...target.pages.map(value => store.pagePath(value.id)), ...target.originals.map(value => store.originalPath(value.id))];
  const snapshots = targetFiles.map(file => readFileSync(file));
  db.exec("CREATE TRIGGER prevent_answer_document_delete BEFORE DELETE ON answer_documents BEGIN SELECT RAISE(ABORT,'test-delete-rollback'); END;");
  assert.throws(() => store.deleteDocument(target.id), /test-delete-rollback/);
  assert.equal(store.getDocument(target.id).problemCount, 1); assert.equal(store.getVersions(problem.id).length, 2);
  assert.deepEqual(targetFiles.map(file => readFileSync(file)), snapshots); assert.equal(readdirSync(store.root).some(name => name.startsWith('.delete-')), false);
  db.exec('DROP TRIGGER prevent_answer_document_delete');
  assert.deepEqual(store.deleteDocument(target.id), { id: target.id, deleted: true });
  targetFiles.forEach(file => assert.equal(existsSync(file), false));
  assert.throws(() => store.getProblem(problem.id), /不存在/); assert.throws(() => store.getDocument(target.id), /不存在/);
  assert.equal(store.getDocument(retained.id).problemCount, 0); assert.deepEqual(store.originalBytes(retained.originals[0].id), Buffer.from('retained-document'));
  assert.equal(readdirSync(store.root).some(name => name.startsWith('.delete-')), false);
});

test('invalid IDs, upload payloads and recognition options never become paths or alter state', t => {
  const { store, add } = fixture(t);
  const document = add('validation');
  for (const id of ['../outside', null, 'bad-id', 'aaaaaaaa-aaaaaaaaaaaaaaaaaaaaaaaaaaaa']) {
    for (const operation of [() => store.originalPath(id), () => store.pagePath(id), () => store.getDocument(id), () => store.cancelRecognition(id), () => store.addProblem(id, content(document.pages)), () => store.deleteDocument(id)]) assert.throws(operation, /编号无效/);
  }
  assert.throws(() => store.getDocument(randomUUID()), /不存在/);
  for (const options of [{ ...settings, provider: 'unknown' }, { ...settings, model: '' }, { ...settings, note: 1 }, { ...settings, effort: '' }]) {
    assert.throws(() => store.createRecognition(document.id, options), /参数无效/);
    assert.throws(() => store.reRecognize(document.id, options), /参数无效/);
  }
  assert.throws(() => store.retryRecognition(document.id), /失败或停止/);
  assert.throws(() => store.setPaused('true'), /状态无效/);
  assert.throws(() => store.addDocument({ name: 'empty', originals: [], pages: [page()] }), /来源文件/);
  assert.throws(() => store.addDocument({ name: 'bad-page', originals: [source('bad')], pages: [{ ...page(), width: 0 }] }), /页面无效/);
  assert.throws(() => store.addDocument({ name: 'too-many-pages', originals: [source('too-many')], pages: Array.from({ length: 21 }, () => page()) }), /页面无效/);
  assert.throws(() => store.addDocument({ name: 'too-many-sources', originals: Array.from({ length: 21 }, () => source()), pages: [page()] }), /来源文件/);
  assert.equal(store.listDocuments().length, 1); assert.equal(store.getDocument(document.id).status, 'ready');
});

test('invalid editable content, review flags and version numbers cannot create or modify snapshots', t => {
  const { store, add } = fixture(t);
  const document = add('edit-validation');
  const invalid = content(document.pages); invalid.subquestions[0].id = '../invalid';
  assert.throws(() => store.addProblem(document.id, invalid), /编号无效/);
  assert.equal(store.listProblems(document.id).length, 0); assert.equal(store.getDocument(document.id).status, 'ready');
  const first = store.addProblem(document.id, content(document.pages)), draft = store.getVersions(first.id)[0].content;
  for (const version of [0, -1, '1', null, 1.5]) assert.throws(() => store.saveProblem(first.id, version, draft), /版本或校对状态无效/);
  assert.throws(() => store.saveProblem(first.id, 1, draft, 'confirmed'), /版本或校对状态无效/);
  assert.throws(() => store.saveProblem(first.id, 1, invalid), /编号无效/);
  assert.equal(store.getProblem(first.id).version, 1); assert.equal(store.getVersions(first.id).length, 1);
});
import { withDataAccess } from '../lib/handoff-guard.mjs';
