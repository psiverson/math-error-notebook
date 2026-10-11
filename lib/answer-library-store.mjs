import { mkdirSync, writeFileSync, readFileSync, renameSync, unlinkSync, rmdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { validateAnswerContent, inspectAnswerCompleteness } from './answer-library-content.mjs';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const queues = new WeakMap();
const cancelledMessage = '已停止识别，可重新识别';
const now = () => new Date().toISOString();

function validId(id) {
  if (typeof id !== 'string' || !uuidPattern.test(id)) throw new Error('答案库编号无效');
  return id;
}
function originalInputs(originals) {
  if (!Array.isArray(originals) || !originals.length || originals.length > 20) throw new Error('请选择1至20份来源文件');
  return originals.map(original => {
    if (!original || typeof original.name !== 'string' || !original.name.trim() || original.name.length > 500 || !['application/pdf', 'image/png', 'image/jpeg', 'image/webp'].includes(original.mime) || !(original.bytes instanceof Uint8Array) || !original.bytes.length) throw new Error('来源文件无效');
    return { name: original.name, mime: original.mime, bytes: Buffer.from(original.bytes) };
  });
}
function originalDigest(originals) {
  const hash = createHash('sha256');
  // Length prefixes preserve boundaries: ["ab", "c"] differs from ["a", "bc"].
  for (const original of originals) {
    const size = Buffer.alloc(8);
    size.writeBigUInt64BE(BigInt(original.bytes.length));
    hash.update(size).update(original.bytes);
  }
  return hash.digest('hex');
}
const normalizedText = text => text.normalize('NFC').replace(/\s+/gu, ' ').trim();
function contentSignature(content) {
  if (!content.commonStem.trim() || !content.subquestions.length || content.subquestions.some(question => !question.prompt.trim())) return '';
  // Preserve digits, operators, punctuation, and subquestion order. This only
  // flags possible duplicates; it never merges or removes a parent problem.
  return createHash('sha256').update(JSON.stringify([normalizedText(content.commonStem), content.subquestions.map(question => normalizedText(question.prompt))])).digest('hex');
}
function versionConflict() {
  const error = new Error('答案版本已更新，请刷新后再保存');
  error.code = 'VERSION_CONFLICT';
  error.status = 409;
  return error;
}
function recognitionSettings({ provider, model, effort, note = '', executionMode = 'batch' }) {
  if (!['codex', 'qwen', 'minimax'].includes(provider) || typeof model !== 'string' || !model.trim() || model.length > 150 || typeof effort !== 'string' || !effort.trim() || effort.length > 30 || typeof note !== 'string' || note.length > 3000 || !['batch', 'single'].includes(executionMode)) throw new Error('识别参数无效');
  return { provider, model, effort, note, executionMode };
}
function enqueueRecognition(store, id, { provider, model, effort, note, executionMode }, recognitionMode) {
  const sequence = Number(store.db.prepare("SELECT value FROM answer_library_meta WHERE key='queue_sequence'").get().value) + 1;
  store.db.prepare("UPDATE answer_library_meta SET value=? WHERE key='queue_sequence'").run(String(sequence));
  const message = recognitionMode === 'append' ? '等待重新识别，已有答案与人工校对记录将保留' : '等待识别';
  store.db.prepare("UPDATE answer_documents SET status='queued',message=?,provider=?,model=?,effort=?,note=?,recognition_mode=?,execution_mode=?,attempt=attempt+1,queue_order=?,updated_at=? WHERE id=?").run(message, provider, model, effort, note, recognitionMode, executionMode, sequence, now(), id);
  return store.getDocument(id);
}

export class AnswerLibraryStore {
  constructor(db, root) {
    this.db = db;
    this.root = path.resolve(root, 'answer-library');
    this.originalsRoot = path.join(this.root, 'originals');
    this.pagesRoot = path.join(this.root, 'pages');
    mkdirSync(this.originalsRoot, { recursive: true });
    mkdirSync(this.pagesRoot, { recursive: true });
    this.recovered = false;
    db.exec(`CREATE TABLE IF NOT EXISTS answer_documents (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, digest TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ready','queued','running','review','failed','cancelled')),
      message TEXT NOT NULL, provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
      effort TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', attempt INTEGER NOT NULL DEFAULT 0,
      queue_order INTEGER, recognition_mode TEXT NOT NULL DEFAULT 'initial' CHECK(recognition_mode IN ('initial','append')),
      execution_mode TEXT NOT NULL DEFAULT 'batch' CHECK(execution_mode IN ('batch','single'))
    );
    CREATE TABLE IF NOT EXISTS answer_originals (
      id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES answer_documents(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
      UNIQUE(document_id,position)
    );
    CREATE TABLE IF NOT EXISTS answer_pages (
      id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES answer_documents(id) ON DELETE CASCADE,
      page_number INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, mime TEXT NOT NULL,
      UNIQUE(document_id,page_number)
    );
    CREATE TABLE IF NOT EXISTS answer_problems (
      id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES answer_documents(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, version INTEGER NOT NULL, review_status TEXT NOT NULL CHECK(review_status IN ('draft','verified')),
      content_json TEXT NOT NULL, content_signature TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS answer_versions (
      problem_id TEXT NOT NULL REFERENCES answer_problems(id) ON DELETE CASCADE,
      version INTEGER NOT NULL, review_status TEXT NOT NULL CHECK(review_status IN ('draft','verified')),
      content_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(problem_id,version)
    );
    CREATE TABLE IF NOT EXISTS answer_library_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
    INSERT OR IGNORE INTO answer_library_meta(key,value) VALUES('paused','false'),('queue_sequence','0');
    CREATE INDEX IF NOT EXISTS answer_problems_document ON answer_problems(document_id,position);
    CREATE INDEX IF NOT EXISTS answer_problems_signature ON answer_problems(content_signature);
    CREATE INDEX IF NOT EXISTS answer_documents_queue ON answer_documents(status,queue_order);`);
    // Older documents retain strict initial recognition until an intentional rerun.
    if (!db.prepare('PRAGMA table_info(answer_documents)').all().some(column => column.name === 'recognition_mode')) {
      db.exec("ALTER TABLE answer_documents ADD COLUMN recognition_mode TEXT NOT NULL DEFAULT 'initial' CHECK(recognition_mode IN ('initial','append'))");
    }
    if (!db.prepare('PRAGMA table_info(answer_documents)').all().some(column => column.name === 'execution_mode')) {
      db.exec("ALTER TABLE answer_documents ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'batch' CHECK(execution_mode IN ('batch','single'))");
    }
    db.exec('CREATE INDEX IF NOT EXISTS answer_documents_lane_queue ON answer_documents(execution_mode,status,queue_order)');
  }
  recoverInterrupted() {
    if (this.recovered) return 0;
    const changed = this.db.prepare("UPDATE answer_documents SET status='failed',message=CASE WHEN recognition_mode='append' THEN '程序已重启，重新识别中断，已有答案与人工校对记录已保留，可重新识别' ELSE '程序已重启，识别中断，可重新识别' END,updated_at=? WHERE status='running'").run(now()).changes;
    // Waiting materials have not called the model. Preserve their original
    // order/settings and resume only when the user continues the queue.
    if (changed || this.queueStatus().queued) this.setPaused(true);
    this.recovered = true;
    return changed;
  }
  originalPath(id) { return path.join(this.originalsRoot, validId(id)); }
  pagePath(id) { return path.join(this.pagesRoot, `${validId(id)}.png`); }
  getOriginal(id) {
    const row = this.db.prepare('SELECT id,name,mime FROM answer_originals WHERE id=?').get(validId(id));
    if (!row) throw new Error('答案来源文件不存在');
    return row;
  }
  originalBytes(id) { this.getOriginal(id); return readFileSync(this.originalPath(id)); }
  getPage(id) {
    const row = this.db.prepare('SELECT id,document_id AS documentId,page_number AS pageNumber,width,height,mime FROM answer_pages WHERE id=?').get(validId(id));
    if (!row) throw new Error('答案来源页面不存在');
    return row;
  }
  pageBytes(id) { this.getPage(id); return readFileSync(this.pagePath(id)); }
  documentFromRow(row) {
    return { id: row.id, name: row.name, digest: row.digest, createdAt: row.created_at, updatedAt: row.updated_at, status: row.status, message: row.message, provider: row.provider, model: row.model, effort: row.effort, note: row.note, attempt: row.attempt, recognitionMode: row.recognition_mode, executionMode: row.execution_mode,
      pages: this.db.prepare('SELECT id,document_id AS documentId,page_number AS pageNumber,width,height,mime FROM answer_pages WHERE document_id=? ORDER BY page_number').all(row.id),
      originals: this.db.prepare('SELECT id,name,mime FROM answer_originals WHERE document_id=? ORDER BY position').all(row.id),
      problemCount: this.db.prepare('SELECT COUNT(*) AS count FROM answer_problems WHERE document_id=?').get(row.id).count };
  }
  listDocuments() { return this.db.prepare('SELECT * FROM answer_documents ORDER BY rowid DESC').all().map(row => this.documentFromRow(row)); }
  getDocument(id) {
    const row = this.db.prepare('SELECT * FROM answer_documents WHERE id=?').get(validId(id));
    if (!row) throw new Error('答案来源不存在');
    return this.documentFromRow(row);
  }
  findDuplicateDocument(originals) {
    const row = this.db.prepare('SELECT * FROM answer_documents WHERE digest=?').get(originalDigest(originalInputs(originals)));
    return row ? this.documentFromRow(row) : null;
  }
  addDocument({ name, originals, pages }) {
    if (typeof name !== 'string' || !name.trim() || name.length > 500) throw new Error('答案来源名称无效');
    const sources = originalInputs(originals), digest = originalDigest(sources);
    if (!Array.isArray(pages) || !pages.length || pages.length > 20 || pages.some(page => !page || page.mime !== 'image/png' || !(page.bytes instanceof Uint8Array) || !page.bytes.length || !Number.isInteger(page.width) || !Number.isInteger(page.height) || page.width < 1 || page.height < 1)) throw new Error('答案来源页面无效');
    const written = [];
    try {
      return this.db.transaction(() => {
        const existing = this.db.prepare('SELECT * FROM answer_documents WHERE digest=?').get(digest);
        if (existing) return { document: this.documentFromRow(existing), duplicate: true };
        const id = randomUUID(), createdAt = now();
        this.db.prepare("INSERT INTO answer_documents(id,name,digest,created_at,updated_at,status,message) VALUES(?,?,?,?,?,'ready','已导入，等待识别')").run(id, name, digest, createdAt, createdAt);
        sources.forEach((source, position) => {
          const sourceId = randomUUID(), file = this.originalPath(sourceId);
          writeFileSync(file, source.bytes, { flag: 'wx' }); written.push(file);
          this.db.prepare('INSERT INTO answer_originals VALUES(?,?,?,?,?)').run(sourceId, id, position, source.name, source.mime);
        });
        pages.forEach((page, index) => {
          const pageId = randomUUID(), file = this.pagePath(pageId);
          writeFileSync(file, page.bytes, { flag: 'wx' }); written.push(file);
          this.db.prepare('INSERT INTO answer_pages VALUES(?,?,?,?,?,?)').run(pageId, id, index + 1, page.width, page.height, page.mime);
        });
        return { document: this.getDocument(id), duplicate: false };
      }).immediate();
    } catch (error) {
      for (const file of written) if (existsSync(file)) unlinkSync(file);
      throw error;
    }
  }
  problemFromRow(row) {
    const duplicateIds = row.content_signature ? this.db.prepare('SELECT id FROM answer_problems WHERE content_signature=? AND id<>? ORDER BY rowid').all(row.content_signature, row.id).map(problem => problem.id) : [];
    return { ...JSON.parse(row.content_json), id: row.id, documentId: row.document_id, version: row.version, reviewStatus: row.review_status, createdAt: row.created_at, updatedAt: row.updated_at, duplicateIds };
  }
  listProblems(documentId) {
    const rows = documentId === undefined ? this.db.prepare('SELECT * FROM answer_problems ORDER BY rowid DESC').all() : this.db.prepare('SELECT * FROM answer_problems WHERE document_id=? ORDER BY position').all(validId(documentId));
    return rows.map(row => this.problemFromRow(row));
  }
  getProblem(id) {
    const row = this.db.prepare('SELECT * FROM answer_problems WHERE id=?').get(validId(id));
    if (!row) throw new Error('答案题目不存在');
    return this.problemFromRow(row);
  }
  getVersions(id) {
    this.getProblem(id);
    return this.db.prepare('SELECT * FROM answer_versions WHERE problem_id=? ORDER BY version DESC').all(id).map(row => ({ problemId: row.problem_id, version: row.version, reviewStatus: row.review_status, content: JSON.parse(row.content_json), createdAt: row.created_at }));
  }
  addProblem(documentId, content) {
    validId(documentId);
    return this.db.transaction(() => {
      const document = this.getDocument(documentId);
      if (['queued', 'running'].includes(document.status)) throw new Error('请先停止来源识别，再手动添加答案题目');
      const clean = validateAnswerContent(content, document.pages);
      const id = randomUUID(), createdAt = now(), serialized = JSON.stringify(clean);
      const position = this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS position FROM answer_problems WHERE document_id=?').get(documentId).position;
      this.db.prepare("INSERT INTO answer_problems VALUES(?,?,?,1,'draft',?,?,?,?)").run(id, documentId, position, serialized, contentSignature(clean), createdAt, createdAt);
      this.db.prepare("INSERT INTO answer_versions VALUES(?,1,'draft',?,?)").run(id, serialized, createdAt);
      this.db.prepare("UPDATE answer_documents SET status='review',message='已添加答案题目，请人工校对',updated_at=? WHERE id=?").run(createdAt, documentId);
      return this.getProblem(id);
    }).immediate();
  }
  createRecognition(id, options) {
    validId(id);
    const settings = recognitionSettings(options);
    return this.db.transaction(() => {
      const document = this.getDocument(id);
      if (!['ready', 'failed', 'cancelled'].includes(document.status) || document.problemCount) throw new Error('此来源已有识别或人工校对数据，不能重复识别');
      return enqueueRecognition(this, id, settings, 'initial');
    }).immediate();
  }
  reRecognize(id, options) {
    validId(id);
    const settings = recognitionSettings(options);
    return this.db.transaction(() => {
      const document = this.getDocument(id);
      if (['queued', 'running'].includes(document.status)) throw new Error('此来源正在等待或进行识别，请先停止识别');
      if (!['review', 'failed', 'cancelled'].includes(document.status)) throw new Error('只有已完成、失败或停止的答案资料可以重新识别');
      return enqueueRecognition(this, id, settings, 'append');
    }).immediate();
  }
  retryRecognition(id, { executionMode } = {}) {
    const document = this.getDocument(id);
    if (!['failed', 'cancelled'].includes(document.status)) throw new Error('只有失败或停止的识别可以重试');
    const settings = { ...document, executionMode: executionMode === undefined ? document.executionMode : executionMode };
    if (document.recognitionMode === 'append') return this.reRecognize(id, settings);
    if (document.problemCount) throw new Error('此来源已有识别或人工校对数据，不能重复识别');
    return this.createRecognition(id, settings);
  }
  changeQueuedModel({ provider, model, effort }) {
    // Notes belong to each source. Updating the queue must retain them along
    // with its attempt, position and any existing answers or manual edits.
    const settings = recognitionSettings({ provider, model, effort });
    return this.db.transaction(() => {
      // The status filter is checked at write time, after connection validation
      // in the API, so work already claimed by the queue keeps its snapshot.
      const updatedCount = this.db.prepare("UPDATE answer_documents SET provider=?,model=?,effort=?,message=CASE WHEN recognition_mode='append' THEN '等待重新识别，已更新模型设置，已有答案与人工校对记录将保留' ELSE '等待识别，已更新模型设置' END,updated_at=? WHERE status='queued' AND execution_mode='batch' AND (provider<>? OR model<>? OR effort<>?)").run(settings.provider, settings.model, settings.effort, now(), settings.provider, settings.model, settings.effort).changes;
      const { batchQueued, batchRunning } = this.queueStatus();
      return { updatedCount, queuedCount: batchQueued, runningCount: batchRunning };
    }).immediate();
  }
  claimNext(executionMode = 'batch') {
    if (!['batch', 'single'].includes(executionMode)) throw new Error('识别执行方式无效');
    return this.db.transaction(() => {
      if (executionMode === 'batch' && this.isPaused()) return null;
      const row = this.db.prepare("SELECT * FROM answer_documents WHERE status='queued' AND execution_mode=? ORDER BY queue_order,rowid LIMIT 1").get(executionMode);
      if (!row) return null;
      const changed = this.db.prepare("UPDATE answer_documents SET status='running',message=CASE WHEN recognition_mode='append' THEN '正在重新识别，已有答案与人工校对记录已保留' ELSE '正在读取答案来源' END,updated_at=? WHERE id=? AND status='queued' AND attempt=? AND execution_mode=?").run(now(), row.id, row.attempt, executionMode).changes;
      return changed ? this.getDocument(row.id) : null;
    }).immediate();
  }
  progress(id, attempt, message) {
    validId(id);
    if (typeof message !== 'string') throw new Error('识别进度无效');
    return this.db.prepare("UPDATE answer_documents SET message=CASE WHEN recognition_mode='append' THEN '重新识别中（已有答案已保留）：' || ? ELSE ? END,updated_at=? WHERE id=? AND attempt=? AND status='running'").run(message.slice(0, 2000), message.slice(0, 2000), now(), id, attempt).changes > 0;
  }
  failRecognition(id, attempt, message) {
    const reason = String(message).slice(0, 2000);
    return this.db.prepare("UPDATE answer_documents SET status='failed',message=CASE WHEN recognition_mode='append' THEN '重新识别失败（已有答案已保留）：' || ? ELSE ? END,updated_at=? WHERE id=? AND attempt=? AND status='running'").run(reason, reason, now(), validId(id), attempt).changes > 0;
  }
  complete(id, attempt, contents) {
    validId(id);
    return this.db.transaction(() => {
      const row = this.db.prepare("SELECT * FROM answer_documents WHERE id=? AND attempt=? AND status='running'").get(id, attempt);
      if (!row) return false;
      const document = this.documentFromRow(row);
      if (document.problemCount && document.recognitionMode !== 'append') throw new Error('此来源已有题目，不能覆盖人工校对数据');
      if (!Array.isArray(contents) || !contents.length) throw new Error('未识别出可校对的答案题目');
      const clean = contents.map(content => validateAnswerContent(content, document.pages));
      const createdAt = now();
      const startPosition = this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS position FROM answer_problems WHERE document_id=?').get(id).position;
      for (const [position, content] of clean.entries()) {
        const problemId = randomUUID(), serialized = JSON.stringify(content);
        this.db.prepare("INSERT INTO answer_problems VALUES(?,?,?,1,'draft',?,?,?,?)").run(problemId, id, startPosition + position, serialized, contentSignature(content), createdAt, createdAt);
        this.db.prepare("INSERT INTO answer_versions VALUES(?,1,'draft',?,?)").run(problemId, serialized, createdAt);
      }
      const message = document.recognitionMode === 'append' ? `重新识别完成，已有答案与人工校对记录已保留，新增${clean.length}道草稿，请人工校对` : '识别完成，请人工校对';
      this.db.prepare("UPDATE answer_documents SET status='review',message=?,updated_at=? WHERE id=? AND attempt=? AND status='running'").run(message, createdAt, id, attempt);
      return true;
    }).immediate();
  }
  cancelRecognition(id) {
    this.getDocument(id);
    this.db.prepare("UPDATE answer_documents SET status='cancelled',message=CASE WHEN recognition_mode='append' THEN '已停止重新识别，已有答案与人工校对记录已保留，可重新识别' ELSE ? END,updated_at=? WHERE id=? AND status IN ('queued','running')").run(cancelledMessage, now(), id);
    return this.getDocument(id);
  }
  cancelAllRecognitions() {
    return this.db.transaction(() => {
      const { queued, running } = this.queueStatus();
      const cancelledCount = this.db.prepare("UPDATE answer_documents SET status='cancelled',message=CASE WHEN recognition_mode='append' THEN '已停止重新识别，已有答案与人工校对记录已保留，可重新识别' ELSE ? END,updated_at=? WHERE status IN ('queued','running')").run(cancelledMessage, now()).changes;
      this.setPaused(true);
      return { cancelledCount, cancelledQueuedCount: queued, cancelledRunningCount: running };
    }).immediate();
  }
  saveProblem(id, version, content, reviewStatus = 'draft') {
    validId(id);
    if (!Number.isInteger(version) || version < 1 || !['draft', 'verified'].includes(reviewStatus)) throw new Error('答案版本或校对状态无效');
    return this.db.transaction(() => {
      const previous = this.getProblem(id);
      if (previous.version !== version) throw versionConflict();
      const document = this.getDocument(previous.documentId);
      const clean = validateAnswerContent(content, document.pages);
      const previousIds = new Set(previous.subquestions.map(question => question.id));
      for (const question of clean.subquestions) {
        if (!previousIds.has(question.id) && previous.subquestions.some(old => old.label === question.label)) throw new Error('保留的小问必须保留原来的标识');
      }
      if (reviewStatus === 'verified') {
        const completeness = inspectAnswerCompleteness(clean);
        if (completeness.blocking) throw new Error(`答案尚未完整，不能确认：${completeness.issues.join('；')}`);
      }
      const createdAt = now(), serialized = JSON.stringify(clean);
      const changed = this.db.prepare('UPDATE answer_problems SET version=version+1,review_status=?,content_json=?,content_signature=?,updated_at=? WHERE id=? AND version=?').run(reviewStatus, serialized, contentSignature(clean), createdAt, id, version).changes;
      if (!changed) throw versionConflict();
      this.db.prepare('INSERT INTO answer_versions VALUES(?,?,?,?,?)').run(id, version + 1, reviewStatus, serialized, createdAt);
      this.db.prepare('UPDATE answer_documents SET updated_at=? WHERE id=?').run(createdAt, previous.documentId);
      return this.getProblem(id);
    }).immediate();
  }
  deleteProblem(id) {
    return this.db.transaction(() => {
      const problem = this.getProblem(id);
      this.db.prepare('DELETE FROM answer_versions WHERE problem_id=?').run(id);
      this.db.prepare('DELETE FROM answer_problems WHERE id=?').run(id);
      this.db.prepare('UPDATE answer_documents SET updated_at=? WHERE id=?').run(now(), problem.documentId);
      return { id, documentId: problem.documentId, deleted: true };
    }).immediate();
  }
  deleteDocument(id) {
    const document = this.getDocument(id);
    // Let the owning queue release an active request before deleting its rows.
    const queue = queues.get(this);
    if (queue) queue.cancel(id); else this.cancelRecognition(id);
    const trash = path.join(this.root, `.delete-${id}-${randomUUID()}`), moved = [];
    const files = [...document.pages.map(page => this.pagePath(page.id)), ...document.originals.map(original => this.originalPath(original.id))];
    mkdirSync(trash);
    try {
      this.db.transaction(() => {
        for (const [index, file] of files.entries()) {
          if (!existsSync(file)) continue;
          const target = path.join(trash, String(index));
          renameSync(file, target); moved.push({ file, target });
        }
        this.db.prepare('DELETE FROM answer_versions WHERE problem_id IN (SELECT id FROM answer_problems WHERE document_id=?)').run(id);
        for (const table of ['answer_problems', 'answer_pages', 'answer_originals']) this.db.prepare(`DELETE FROM ${table} WHERE document_id=?`).run(id);
        this.db.prepare('DELETE FROM answer_documents WHERE id=?').run(id);
      }).immediate();
    } catch (error) {
      for (const { file, target } of moved.reverse()) if (existsSync(target)) renameSync(target, file);
      rmdirSync(trash);
      throw error;
    }
    for (const { target } of moved) unlinkSync(target);
    rmdirSync(trash);
    return { id, deleted: true };
  }
  isPaused() { return this.db.prepare("SELECT value FROM answer_library_meta WHERE key='paused'").get().value === 'true'; }
  setPaused(paused) {
    if (typeof paused !== 'boolean') throw new Error('队列暂停状态无效');
    this.db.prepare("UPDATE answer_library_meta SET value=? WHERE key='paused'").run(String(paused));
  }
  queueStatus() {
    const counts = this.db.prepare("SELECT SUM(status='running' AND execution_mode='batch') AS batchRunning,SUM(status='queued' AND execution_mode='batch') AS batchQueued,SUM(status='running' AND execution_mode='single') AS singleRunning,SUM(status='queued' AND execution_mode='single') AS singleQueued FROM answer_documents").get();
    const batchRunning = counts.batchRunning ?? 0, batchQueued = counts.batchQueued ?? 0, singleRunning = counts.singleRunning ?? 0, singleQueued = counts.singleQueued ?? 0;
    return { running: batchRunning + singleRunning, queued: batchQueued + singleQueued, paused: this.isPaused(), batchRunning, batchQueued, singleRunning, singleQueued };
  }
}

export function createAnswerLibraryQueue(store, extract) {
  if (queues.has(store)) return queues.get(store);
  const lanes = { batch: { running: null, active: null }, single: { running: null, active: null } };
  let running = null;
  const idleWaiters = [];
  async function drain(executionMode) {
    const lane = lanes[executionMode];
    for (;;) {
      if (executionMode === 'batch' && store.isPaused()) break;
      const document = store.claimNext(executionMode);
      if (!document) break;
      const controller = new AbortController(), { signal } = controller;
      lane.active = { id: document.id, attempt: document.attempt, controller };
      let onAbort;
      const stopped = new Promise((resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        const contents = await Promise.race([
          Promise.resolve().then(() => {
            signal.throwIfAborted();
            return extract({ pages: document.pages.map(page => ({ id: page.id, path: store.pagePath(page.id), pageNumber: page.pageNumber })), provider: document.provider, model: document.model, effort: document.effort, note: document.note, executionMode: document.executionMode, signal,
              onProgress: message => { if (!signal.aborted) store.progress(document.id, document.attempt, message); } });
          }),
          stopped,
        ]);
        if (!signal.aborted) store.complete(document.id, document.attempt, contents);
      } catch (error) {
        if (!signal.aborted) store.failRecognition(document.id, document.attempt, error instanceof Error ? error.message : '答案识别失败');
      } finally {
        signal.removeEventListener('abort', onAbort);
        if (lane.active?.id === document.id && lane.active.attempt === document.attempt) lane.active = null;
      }
    }
  }
  function startLane(executionMode, cycle) {
    const lane = lanes[executionMode];
    if (lane.running) return;
    let drained = false;
    lane.running = Promise.resolve().then(() => drain(executionMode)).then(() => { drained = true; }, error => { cycle.error ??= error; }).then(() => {
      lane.running = null;
      // Check only this lane for new work. Database errors end the lane once,
      // while the other lane continues and idle waiters wait for both.
      let restart = false;
      try {
        if (drained && (executionMode === 'single' || !store.isPaused())) {
          const status = store.queueStatus();
          restart = Boolean(executionMode === 'single' ? status.singleQueued : status.batchQueued);
        }
      } catch (error) {
        cycle.error ??= error;
      }
      if (restart) startLane(executionMode, cycle);
      if (!lanes.batch.running && !lanes.single.running) {
        if (running === cycle) running = null;
        for (const resolve of idleWaiters.splice(0)) resolve();
        if (cycle.error) cycle.reject(cycle.error); else cycle.resolve();
      }
    });
  }
  function run() {
    if (!running) {
      let resolve, reject;
      const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
      running = { promise, resolve, reject, error: null };
      // Background API and resume callers may intentionally ignore the result.
      promise.catch(() => {});
    }
    const cycle = running;
    startLane('batch', cycle);
    startLane('single', cycle);
    return cycle.promise;
  }
  function cancel(id) {
    const document = store.cancelRecognition(id);
    for (const lane of Object.values(lanes)) {
      const { active } = lane;
      if (document.status === 'cancelled' && active?.id === id && active.attempt === document.attempt) active.controller.abort(new DOMException(cancelledMessage, 'AbortError'));
    }
    return document;
  }
  function cancelAll() {
    // Commit cancellation before aborting so a database failure leaves the
    // active request untouched. Only this queue's matching attempt is aborted.
    const result = store.cancelAllRecognitions();
    for (const lane of Object.values(lanes)) {
      const { active } = lane;
      if (active && !active.controller.signal.aborted) {
        const document = store.getDocument(active.id);
        if (document.status === 'cancelled' && document.attempt === active.attempt) active.controller.abort(new DOMException(cancelledMessage, 'AbortError'));
      }
    }
    return result;
  }
  function pause() { store.setPaused(true); return store.queueStatus(); }
  function resume() { store.setPaused(false); run().catch(() => {}); return store.queueStatus(); }
  function whenIdle() { return running ? new Promise(resolve => idleWaiters.push(resolve)) : Promise.resolve(); }
  const queue = { run, cancel, cancelAll, pause, resume, status: () => store.queueStatus(), whenIdle };
  queues.set(store, queue);
  return queue;
}
