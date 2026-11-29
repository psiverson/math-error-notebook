import { recoverHandoff } from '../lib/handoff.mjs';
import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { normalizeReview, normalizeReviewAnalysis, stableImageGroup } from '../lib/analysis-review.mjs';
import { inspectQuestionCompleteness } from '../lib/question-completeness.mjs';
import { defaultKnowledgeCategories, KNOWLEDGE_CATEGORY_SEED_VERSION } from '../lib/knowledge-categories.mjs';
import { inferDifficulty, isDifficulty } from '../lib/difficulty.mjs';

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Keep the old import working for callers that need the default catalog.
// Live confirmation, statistics and exports must use store.categories().
export const knowledgeCategories = defaultKnowledgeCategories;
const maximumCategories = 200;
function categoryText(value, field, maximum, required = false) {
  const checked = typeof value === 'string' ? (required ? value : value.replace(/[\r\n\t]/g, '')) : '';
  if (typeof value !== 'string' || value.length > maximum || /[\p{Cc}\p{Cf}]/u.test(checked) || (required && !value.trim())) throw new Error(`${field}须为${required ? '非空' : ''}文字，最多 ${maximum} 字，且不能包含控制字符`);
  return value.trim();
}
const categoryNameKey = name => name.normalize('NFKC').toLowerCase();
function categoryId(value) { if (typeof value !== 'string' || !value || value.length > 100) throw new Error('分类编号无效'); return value; }
function categoryWriteError(error) { if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') throw new Error('分类名称已存在'); throw error; }
const initialLabels = [
  ['笔误／抄写错误','抄写数字、字母或符号有误。'],['审题遗漏','遗漏题干明确条件或要求。'],
  ['概念理解错误','对概念、定义或性质理解错误。'],['定理使用条件错误','使用定理时条件不成立或方向错误。'],
  ['运算错误','数值计算或代数变形错误。'],['相似或全等对应关系错误','对应顶点、角或边关系不一致。'],
  ['辅助线构造不当','辅助构造违反条件或方向不合适。'],['分类讨论遗漏','遗漏必要的情况或位置。'],
  ['推理依据不足','证明缺少必要依据或逻辑不能推出结论。'],
];

export function checkLocalRequest(request) {
  const host = request.headers.get('host');
  if (!['127.0.0.1:3210', 'localhost:3210'].includes(host)) throw new Error('仅允许本机访问');
  const origin = request.headers.get('origin');
  if (origin && origin !== `http://${host}`) throw new Error('请求来源不匹配');
}
export function imageMime(bytes) {
  if (bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes.length > 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  throw new Error('仅支持有效的 JPG、PNG、WebP 图片');
}

export class LocalStore {
  constructor(root) {
    this.root = path.resolve(root); recoverHandoff(this.root); this.imagesRoot = path.join(this.root, 'images');
    this.indexPath = path.join(this.root, 'verification.json'); this.databasePath = path.join(this.root, 'notebook.sqlite');
    mkdirSync(this.imagesRoot, { recursive: true });
    this.db = new Database(this.databasePath); this.db.pragma('journal_mode = WAL'); this.db.pragma('foreign_keys = ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, image_ids TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL, result_json TEXT);
      CREATE TABLE IF NOT EXISTS analysis_reviews (image_group TEXT PRIMARY KEY, source_job_id TEXT NOT NULL, analysis_json TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>=1), expected_count INTEGER CHECK(expected_count BETWEEN 0 AND 30), manually_verified INTEGER NOT NULL CHECK(manually_verified IN (0,1)));
      CREATE TABLE IF NOT EXISTS error_labels (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, definition TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, built_in INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS knowledge_categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, definition TEXT NOT NULL, built_in INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL, name_key TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS confirmed_problems (job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, primary_category TEXT NOT NULL, confirmed_at TEXT NOT NULL, updated_at TEXT NOT NULL, difficulty TEXT NOT NULL DEFAULT 'medium');
      CREATE TABLE IF NOT EXISTS problem_related_categories (job_id TEXT NOT NULL REFERENCES confirmed_problems(job_id) ON DELETE CASCADE, category_id TEXT NOT NULL, PRIMARY KEY(job_id, category_id));
      CREATE TABLE IF NOT EXISTS problem_error_labels (job_id TEXT NOT NULL REFERENCES confirmed_problems(job_id) ON DELETE CASCADE, label_id TEXT NOT NULL REFERENCES error_labels(id), PRIMARY KEY(job_id, label_id));
      CREATE TABLE IF NOT EXISTS import_batches (id TEXT PRIMARY KEY, source_image_ids TEXT NOT NULL, candidates_json TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, note TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, job_ids TEXT NOT NULL DEFAULT '[]');
      CREATE TABLE IF NOT EXISTS batch_image_provenance (image_id TEXT PRIMARY KEY REFERENCES images(id) ON DELETE CASCADE, source_image_id TEXT NOT NULL REFERENCES images(id), crop_json TEXT NOT NULL);
    `);
    if(!this.db.prepare('PRAGMA table_info(jobs)').all().some(column=>column.name==='provider')) this.db.exec("ALTER TABLE jobs ADD COLUMN provider TEXT NOT NULL DEFAULT 'codex'");
    this.migrateReviewSourceReference();
    this.seedCategories();
    const seed = this.db.prepare('INSERT OR IGNORE INTO error_labels(id,name,definition,enabled,built_in,sort_order) VALUES(?,?,?,?,?,?)');
    if (!this.db.prepare("SELECT 1 FROM meta WHERE key='labels_seeded'").get()) {
      this.db.transaction(() => {
        initialLabels.forEach(([name, definition], i) => seed.run(`built-in-${i + 1}`, name, definition, 1, 1, i));
        this.db.prepare("INSERT INTO meta VALUES('labels_seeded',?)").run(new Date().toISOString());
      })();
    }
    if (!this.db.prepare("SELECT 1 FROM meta WHERE key='legacy_imported'").get()) this.importLegacy();
    this.state = this.readState();
    this.migrateDifficulty();
    for (const job of this.state.jobs) if (['queued','running'].includes(job.status)) { job.status = 'failed'; job.message = '程序已重启，本次分析中断。可重新选择图片并重试。'; }
    this.save();
  }
  importLegacy() {
    const legacy = existsSync(this.indexPath) ? JSON.parse(readFileSync(this.indexPath, 'utf8')) : { images: [], jobs: [] };
    const insertImage = this.db.prepare('INSERT OR IGNORE INTO images VALUES(?,?,?,?)');
    const insertJob = this.db.prepare('INSERT OR IGNORE INTO jobs(id,image_ids,model,effort,note,created_at,status,message,result_json) VALUES(?,?,?,?,?,?,?,?,?)');
    this.db.transaction(() => {
      for (const image of legacy.images || []) insertImage.run(image.id, image.name, image.mime, new Date().toISOString());
      for (const job of legacy.jobs || []) insertJob.run(job.id, JSON.stringify(job.imageIds), job.model, job.effort, job.note, job.createdAt, job.status, job.message, job.result ? JSON.stringify(job.result) : null);
      this.db.prepare("INSERT OR REPLACE INTO meta VALUES('legacy_imported',?)").run(new Date().toISOString());
    })();
  }
  readState() {
    const images = this.db.prepare('SELECT i.id,i.name,i.mime,p.source_image_id,p.crop_json FROM images i LEFT JOIN batch_image_provenance p ON p.image_id=i.id ORDER BY i.created_at').all().map(row=>({id:row.id,name:row.name,mime:row.mime,...(row.source_image_id?{sourceImageId:row.source_image_id,crop:JSON.parse(row.crop_json)}:{})}));
    const jobs = this.db.prepare('SELECT * FROM jobs ORDER BY created_at DESC').all().map(row => ({ id: row.id, provider:row.provider, imageIds: JSON.parse(row.image_ids), model: row.model, effort: row.effort, note: row.note, createdAt: row.created_at, status: row.status, message: row.message, result: row.result_json ? JSON.parse(row.result_json) : null }));
    return { images, jobs };
  }
  save() {
    const imageStatement = this.db.prepare('INSERT INTO images VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,mime=excluded.mime');
    const jobStatement = this.db.prepare('INSERT INTO jobs(id,image_ids,model,effort,note,created_at,status,message,result_json,provider) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET image_ids=excluded.image_ids,model=excluded.model,effort=excluded.effort,note=excluded.note,status=excluded.status,message=excluded.message,result_json=excluded.result_json,provider=excluded.provider');
    this.db.transaction(() => {
      for (const image of this.state.images) imageStatement.run(image.id, image.name, image.mime, new Date().toISOString());
      for (const job of this.state.jobs) jobStatement.run(job.id, JSON.stringify(job.imageIds), job.model, job.effort, job.note, job.createdAt, job.status, job.message, job.result ? JSON.stringify(job.result) : null,job.provider||'codex');
    })();
  }
  imagePath(id) { if (!idPattern.test(id)) throw new Error('图片编号无效'); return path.join(this.imagesRoot, id); }
  addImage(name, bytes) {
    if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('每张图片需小于20MB');
    const record = { id: randomUUID(), name: String(name).slice(0, 160), mime: imageMime(bytes) };
    writeFileSync(this.imagePath(record.id), bytes, { flag: 'wx' }); this.state.images.push(record); this.save(); return record;
  }
  getImage(id) { this.imagePath(id); const image = this.state.images.find(i => i.id === id); if (!image) throw new Error('图片已删除或不存在'); return image; }
  deleteImage(id) {
    this.getImage(id); if (this.state.jobs.some(j => j.imageIds.includes(id)) || this.db.prepare('SELECT 1 FROM batch_image_provenance WHERE source_image_id=?').get(id) || this.db.prepare('SELECT source_image_ids FROM import_batches').all().some(row=>JSON.parse(row.source_image_ids).includes(id))) throw new Error('这张图已用于分析或批量切题，需保留以便对照结果；可从当前选择中移除');
    unlinkSync(this.imagePath(id)); this.db.prepare('DELETE FROM images WHERE id=?').run(id); this.state.images = this.state.images.filter(i => i.id !== id);
  }
  addJob({ imageIds, model, effort, note, provider='codex' }) {
    if(!['codex','gemini','qwen','minimax','magpie'].includes(provider))throw new Error('分析通道无效');
    if (!Array.isArray(imageIds) || !imageIds.length || imageIds.length > 5 || imageIds.some(id => typeof id !== 'string')) throw new Error('请选择1至5张图片');
    imageIds = [...new Set(imageIds)]; imageIds.forEach(id => this.getImage(id));
    const job = { id: randomUUID(), provider, imageIds, model, effort, note, createdAt: new Date().toISOString(), status: 'queued', message: '等待分析', result: null };
    this.state.jobs.unshift(job); this.save(); return job;
  }
  migrateReviewSourceReference() {
    const linked = this.db.prepare('PRAGMA foreign_key_list(analysis_reviews)').all().some(key => key.table === 'jobs' && key.from === 'source_job_id');
    if (!linked) return;
    const original = this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='analysis_reviews'").get().sql;
    const sourceConstraint = /\b(source_job_id\s+TEXT\s+NOT\s+NULL)\s+REFERENCES\s+jobs\s*\(\s*id\s*\)/i;
    if (!sourceConstraint.test(original)) throw new Error('人工校对来源表的迁移格式不支持，原数据库已保留');
    const migrated = original.replace(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"analysis_reviews"|`analysis_reviews`|\[analysis_reviews\]|analysis_reviews)/i, 'CREATE TABLE analysis_reviews_source_history_migration').replace(sourceConstraint, '$1');
    const schemaObjects = this.db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='analysis_reviews' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type").all();
    this.db.transaction(() => {
      // The source ID is historical provenance, not ownership of a shared review.
      // Copy the existing schema and every column, retaining extra fields/indexes.
      this.db.exec(migrated);
      this.db.exec('INSERT INTO analysis_reviews_source_history_migration SELECT * FROM analysis_reviews');
      this.db.exec('DROP TABLE analysis_reviews');
      this.db.exec('ALTER TABLE analysis_reviews_source_history_migration RENAME TO analysis_reviews');
      for (const object of schemaObjects) this.db.exec(object.sql);
    }).immediate();
  }
  migrateDifficulty() {
    const columns = this.db.prepare('PRAGMA table_info(confirmed_problems)').all();
    if (!columns.some(column => column.name === 'difficulty')) this.db.exec("ALTER TABLE confirmed_problems ADD COLUMN difficulty TEXT NOT NULL DEFAULT 'medium'");
    if (this.db.prepare("SELECT 1 FROM meta WHERE key='difficulty_rule_v1'").get()) return;
    const rows = this.db.prepare('SELECT job_id FROM confirmed_problems').all();
    const update = this.db.prepare('UPDATE confirmed_problems SET difficulty=? WHERE job_id=?');
    this.db.transaction(() => {
      for (const { job_id } of rows) {
        const job = this.effectiveJob(job_id);
        const analysis = job.result?.analysis;
        if (!analysis) continue;
        update.run(inferDifficulty(analysis), job_id);
      }
      this.db.prepare("INSERT INTO meta(key,value) VALUES('difficulty_rule_v1',?)").run(new Date().toISOString());
    })();
  }
  deleteJob(jobId) {
    if (typeof jobId !== 'string' || !idPattern.test(jobId)) throw new Error('分析记录编号无效');
    const job = this.state.jobs.find(candidate => candidate.id === jobId);
    if (!job) throw new Error('分析记录不存在');
    if (job.status === 'running') throw new Error('这道题正在分析，请等待完成后再删除');
    this.db.transaction(() => {
      const stored = this.db.prepare('SELECT status FROM jobs WHERE id=?').get(jobId);
      if (!stored) throw new Error('分析记录不存在');
      if (stored.status === 'running') throw new Error('这道题正在分析，请等待完成后再删除');
      const updateBatch = this.db.prepare('UPDATE import_batches SET job_ids=?,message=?,updated_at=?,version=version+1 WHERE id=?');
      const now = new Date().toISOString();
      for (const batch of this.db.prepare('SELECT id,job_ids FROM import_batches').all()) {
        const ids = JSON.parse(batch.job_ids);
        if (!ids.includes(jobId)) continue;
        const remaining = ids.filter(id => id !== jobId);
        updateBatch.run(JSON.stringify(remaining), `保留 ${remaining.length} 道分析记录（已删除历史记录）`, now, batch.id);
      }
      // Cascades remove only this job's confirmation, labels and saved figures.
      // Uploads, crop provenance, other jobs and shared reviews remain intact.
      this.db.prepare('DELETE FROM jobs WHERE id=?').run(jobId);
    }).immediate();
    this.state.jobs.splice(this.state.jobs.findIndex(candidate => candidate.id === jobId), 1);
  }
  seedCategories() {
    const versionKey = `knowledge_categories_seeded:${KNOWLEDGE_CATEGORY_SEED_VERSION}`;
    if (this.db.prepare('SELECT 1 FROM meta WHERE key=?').get(versionKey)) return;
    this.db.transaction(() => {
      const wasSeeded = this.db.prepare('SELECT 1 FROM meta WHERE key=?');
      const remember = this.db.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES(?,?)');
      const insert = this.db.prepare('INSERT OR IGNORE INTO knowledge_categories(id,name,definition,built_in,sort_order,name_key) VALUES(?,?,?,?,?,?)');
      const nextOrder = this.db.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 n FROM knowledge_categories');
      const now = new Date().toISOString();
      for (const category of defaultKnowledgeCategories) {
        // Remember each ID as well as the catalog version: later catalog updates
        // must not resurrect a default that the user deleted or merged away.
        const idKey = `knowledge_category_seeded:${category.id}`;
        if (wasSeeded.get(idKey)) continue;
        const name = categoryText(category.name, '分类名称', 60, true), definition = categoryText(category.definition || '', '分类定义', 2000);
        insert.run(category.id, name, definition, 1, nextOrder.get().n, categoryNameKey(name));
        remember.run(idKey, now);
      }
      remember.run(versionKey, now);
    }).immediate();
  }
  review(jobId) {
    const job = this.state.jobs.find(candidate => candidate.id === jobId);
    if (!job) throw new Error('分析记录不存在');
    const row = this.db.prepare('SELECT * FROM analysis_reviews WHERE image_group=?').get(stableImageGroup(job.imageIds));
    return row ? { analysis: JSON.parse(row.analysis_json), version: row.version, updatedAt: row.updated_at, sourceJobId: row.source_job_id, expectedCount: row.expected_count, manuallyVerified: !!row.manually_verified } : null;
  }
  /** @param {string | {id: string}} jobOrId @returns {import('../lib/types').Job} */
  effectiveJob(jobOrId) {
    const id = typeof jobOrId === 'string' ? jobOrId : jobOrId?.id;
    const raw = this.state.jobs.find(candidate => candidate.id === id);
    if (!raw) throw new Error('分析记录不存在');
    const job = structuredClone(raw);
    if (job.status !== 'completed' || !job.result?.analysis) return job;
    job.originalAnalysis = structuredClone(raw.result.analysis);
    const review = this.review(id);
    if (review) {
      job.result.analysis = review.analysis;
      const { analysis, ...metadata } = review;
      job.review = metadata;
    }
    return job;
  }
  effectiveJobs() { return this.state.jobs.map(job => this.effectiveJob(job)); }
  saveReview(jobId, changes) {
    const job = this.state.jobs.find(candidate => candidate.id === jobId);
    if (!job?.result?.analysis || job.status !== 'completed') throw new Error('只能校对已完成且有结果的分析');
    const review = normalizeReview(changes), imageGroup = stableImageGroup(job.imageIds);
    this.db.transaction(() => {
      const current = this.db.prepare('SELECT version,analysis_json FROM analysis_reviews WHERE image_group=?').get(imageGroup);
      if ((current?.version || 0) !== review.version) throw new Error('校对版本已更新，请刷新后核对最新内容再保存');
      const previous = current ? JSON.parse(current.analysis_json) : job.result.analysis;
      for (const field of ['sourceSubquestionLabels', 'subquestionReadingUncertain']) {
        if (changes.analysis[field] === undefined && previous[field] !== undefined) review.analysis[field] = previous[field];
      }
      review.analysis = normalizeReviewAnalysis(review.analysis);
      this.db.prepare('INSERT INTO analysis_reviews(image_group,source_job_id,analysis_json,updated_at,version,expected_count,manually_verified) VALUES(?,?,?,?,?,?,?) ON CONFLICT(image_group) DO UPDATE SET source_job_id=excluded.source_job_id,analysis_json=excluded.analysis_json,updated_at=excluded.updated_at,version=excluded.version,expected_count=excluded.expected_count,manually_verified=excluded.manually_verified')
        .run(imageGroup, jobId, JSON.stringify(review.analysis), new Date().toISOString(), review.version + 1, review.expectedCount, Number(review.manuallyVerified));
    }).immediate();
    return this.effectiveJob(jobId);
  }
  categories() {
    return this.db.prepare('SELECT id,name,definition,built_in AS builtIn FROM knowledge_categories ORDER BY sort_order,name').all().map(category => ({ ...category, builtIn: !!category.builtIn }));
  }
  addCategory(name, definition = '') {
    name = categoryText(name, '分类名称', 60, true); definition = categoryText(definition, '分类定义', 2000);
    const id = randomUUID();
    try {
      this.db.transaction(() => {
        if (this.db.prepare('SELECT COUNT(*) n FROM knowledge_categories').get().n >= maximumCategories) throw new Error('知识分类最多保留 200 项，请先合并或删除未用分类');
        const order = this.db.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 n FROM knowledge_categories').get().n;
        this.db.prepare('INSERT INTO knowledge_categories(id,name,definition,built_in,sort_order,name_key) VALUES(?,?,?,?,?,?)').run(id, name, definition, 0, order, categoryNameKey(name));
      }).immediate();
    } catch (error) { categoryWriteError(error); }
    return this.categories().find(category => category.id === id);
  }
  updateCategory(id, changes) {
    id = categoryId(id);
    const current = this.db.prepare('SELECT * FROM knowledge_categories WHERE id=?').get(id);
    if (!current) throw new Error('分类不存在');
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('分类参数无效');
    const name = categoryText(changes.name === undefined ? current.name : changes.name, '分类名称', 60, true);
    const definition = categoryText(changes.definition === undefined ? current.definition : changes.definition, '分类定义', 2000);
    try { this.db.prepare('UPDATE knowledge_categories SET name=?,definition=?,name_key=? WHERE id=?').run(name, definition, categoryNameKey(name), id); }
    catch (error) { categoryWriteError(error); }
    return this.categories().find(category => category.id === id);
  }
  mergeCategory(sourceId, targetId) {
    sourceId = categoryId(sourceId); targetId = categoryId(targetId);
    if (sourceId === targetId) throw new Error('请选择两个不同分类');
    this.db.transaction(() => {
      const exists = this.db.prepare('SELECT 1 FROM knowledge_categories WHERE id=?');
      if (!exists.get(sourceId) || !exists.get(targetId)) throw new Error('分类不存在');
      const now = new Date().toISOString();
      this.db.prepare('UPDATE confirmed_problems SET updated_at=? WHERE job_id IN (SELECT job_id FROM problem_related_categories WHERE category_id=?)').run(now, sourceId);
      this.db.prepare('UPDATE confirmed_problems SET primary_category=?,updated_at=? WHERE primary_category=?').run(targetId, now, sourceId);
      this.db.prepare('INSERT OR IGNORE INTO problem_related_categories(job_id,category_id) SELECT r.job_id,? FROM problem_related_categories r JOIN confirmed_problems p ON p.job_id=r.job_id WHERE r.category_id=? AND p.primary_category<>?').run(targetId, sourceId, targetId);
      this.db.prepare('DELETE FROM problem_related_categories WHERE category_id=?').run(sourceId);
      this.db.prepare('DELETE FROM problem_related_categories WHERE category_id=? AND job_id IN (SELECT job_id FROM confirmed_problems WHERE primary_category=?)').run(targetId, targetId);
      this.db.prepare('DELETE FROM knowledge_categories WHERE id=?').run(sourceId);
    }).immediate();
  }
  deleteCategory(id) {
    id = categoryId(id);
    this.db.transaction(() => {
      if (!this.db.prepare('SELECT 1 FROM knowledge_categories WHERE id=?').get(id)) throw new Error('分类不存在');
      const used = this.db.prepare('SELECT 1 FROM confirmed_problems WHERE primary_category=? UNION ALL SELECT 1 FROM problem_related_categories WHERE category_id=? LIMIT 1').get(id, id);
      if (used) throw new Error('该分类已被错题使用，请先合并到其他分类');
      if (this.db.prepare('SELECT COUNT(*) n FROM knowledge_categories').get().n <= 1) throw new Error('至少保留一个知识分类');
      this.db.prepare('DELETE FROM knowledge_categories WHERE id=?').run(id);
    }).immediate();
  }
  labels() { return this.db.prepare('SELECT id,name,definition,enabled,built_in AS builtIn FROM error_labels ORDER BY enabled DESC,sort_order,name').all().map(x => ({ ...x, enabled: !!x.enabled, builtIn: !!x.builtIn })); }
  addLabel(name, definition = '') {
    name = String(name).trim().slice(0, 40); definition = String(definition).trim().slice(0, 300); if (!name) throw new Error('请输入标签名称');
    const order = this.db.prepare('SELECT COALESCE(MAX(sort_order),0)+1 n FROM error_labels').get().n; const id = randomUUID();
    try { this.db.prepare('INSERT INTO error_labels VALUES(?,?,?,?,?,?)').run(id, name, definition, 1, 0, order); } catch { throw new Error('标签名称已存在'); }
    return this.labels().find(label => label.id === id);
  }
  updateLabel(id, changes) {
    const current = this.db.prepare('SELECT * FROM error_labels WHERE id=?').get(id); if (!current) throw new Error('标签不存在');
    const name = String(changes.name ?? current.name).trim().slice(0, 40), definition = String(changes.definition ?? current.definition).trim().slice(0, 300);
    const enabled = changes.enabled === undefined ? current.enabled : Number(Boolean(changes.enabled)); if (!name) throw new Error('标签名称不能为空');
    try { this.db.prepare('UPDATE error_labels SET name=?,definition=?,enabled=? WHERE id=?').run(name, definition, enabled, id); } catch { throw new Error('标签名称已存在'); }
    return this.labels().find(label => label.id === id);
  }
  mergeLabel(sourceId, targetId) {
    if (sourceId === targetId) throw new Error('请选择两个不同标签');
    if (!this.db.prepare('SELECT 1 FROM error_labels WHERE id=?').get(sourceId) || !this.db.prepare('SELECT 1 FROM error_labels WHERE id=?').get(targetId)) throw new Error('标签不存在');
    this.db.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO problem_error_labels(job_id,label_id) SELECT job_id,? FROM problem_error_labels WHERE label_id=?').run(targetId, sourceId);
      this.db.prepare('DELETE FROM problem_error_labels WHERE label_id=?').run(sourceId); this.db.prepare('DELETE FROM error_labels WHERE id=?').run(sourceId);
    })();
  }
  confirmJob(jobId, primaryCategory, relatedCategories, labelIds) {
    const raw = this.state.jobs.find(j => j.id === jobId); if (!raw?.result || raw.status !== 'completed') throw new Error('只能确认已完成的分析');
    const job = this.effectiveJob(raw), completeness = inspectQuestionCompleteness(job.result.analysis, job.review || {});
    if (job.review && !job.result.analysis.recognizedQuestion?.trim()) throw new Error('人工校对题干为空，暂不能收录');
    if (completeness.blocking) throw new Error(`题干小问尚未核对完整，暂不能收录：${completeness.issues.join('；')}`);
    const categoryIds = new Set(this.categories().map(x => x.id)); if (!categoryIds.has(primaryCategory)) throw new Error('请选择主知识分类');
    relatedCategories = [...new Set(relatedCategories || [])].filter(id => id !== primaryCategory); if (relatedCategories.some(id => !categoryIds.has(id))) throw new Error('关联知识分类无效');
    labelIds = [...new Set(labelIds || [])]; const validLabels = new Set(this.labels().map(x => x.id)); if (labelIds.some(id => !validLabels.has(id))) throw new Error('错因标签无效');
    const difficulty = inferDifficulty(job.result.analysis);
    const now = new Date().toISOString();
    this.db.transaction(() => {
      // Image order does not create a new problem. Keep every analysis, but only
      // the most recently confirmed version of this exact image group is counted.
      const imageGroup = stableImageGroup(job.imageIds);
      const previous = this.db.prepare('SELECT j.id,j.image_ids FROM confirmed_problems p JOIN jobs j ON j.id=p.job_id WHERE j.id<>?').all(jobId);
      const removeConfirmation = this.db.prepare('DELETE FROM confirmed_problems WHERE job_id=?');
      for (const candidate of previous) {
        if (stableImageGroup(JSON.parse(candidate.image_ids)) === imageGroup) removeConfirmation.run(candidate.id);
      }
      this.db.prepare('INSERT INTO confirmed_problems(job_id,primary_category,confirmed_at,updated_at,difficulty) VALUES(?,?,?,?,?) ON CONFLICT(job_id) DO UPDATE SET primary_category=excluded.primary_category,updated_at=excluded.updated_at').run(jobId, primaryCategory, now, now, difficulty);
      this.db.prepare('DELETE FROM problem_related_categories WHERE job_id=?').run(jobId); this.db.prepare('DELETE FROM problem_error_labels WHERE job_id=?').run(jobId);
      const related = this.db.prepare('INSERT INTO problem_related_categories VALUES(?,?)'), error = this.db.prepare('INSERT INTO problem_error_labels VALUES(?,?)');
      relatedCategories.forEach(id => related.run(jobId, id)); labelIds.forEach(id => error.run(jobId, id));
    })(); return this.record(jobId);
  }
  unconfirmJob(jobId) {
    if (!this.state.jobs.some(job => job.id === jobId)) throw new Error('分析记录不存在');
    this.db.prepare('DELETE FROM confirmed_problems WHERE job_id=?').run(jobId);
  }
  updateDifficulty(jobId, difficulty) {
    if (typeof jobId !== 'string' || !this.db.prepare('SELECT 1 FROM confirmed_problems WHERE job_id=?').get(jobId)) throw new Error('错题不存在');
    if (!isDifficulty(difficulty)) throw new Error('难度选项无效');
    this.db.prepare('UPDATE confirmed_problems SET difficulty=?,updated_at=? WHERE job_id=?').run(difficulty, new Date().toISOString(), jobId);
    return this.record(jobId);
  }
  record(jobId) { return this.records().find(x => x.jobId === jobId) || null; }
  records() {
    const related = this.db.prepare('SELECT category_id FROM problem_related_categories WHERE job_id=? ORDER BY category_id');
    const labels = this.db.prepare('SELECT l.id,l.name FROM problem_error_labels p JOIN error_labels l ON l.id=p.label_id WHERE p.job_id=? ORDER BY l.sort_order,l.name');
    return this.db.prepare('SELECT job_id,primary_category,confirmed_at,updated_at,difficulty FROM confirmed_problems ORDER BY confirmed_at DESC').all().map(row => ({ jobId: row.job_id, primaryCategory: row.primary_category, relatedCategories: related.all(row.job_id).map(x => x.category_id), labels: labels.all(row.job_id), difficulty: row.difficulty, confirmedAt: row.confirmed_at, updatedAt: row.updated_at }));
  }
  overview() {
    const categories = this.categories(), records = this.records(), categoryCounts = new Map(categories.map(x => [x.id, 0])), errorCounts = new Map();
    records.forEach(x => { categoryCounts.set(x.primaryCategory, (categoryCounts.get(x.primaryCategory) || 0) + 1); x.labels.forEach(label => errorCounts.set(label.id, (errorCounts.get(label.id) || 0) + 1)); });
    return { categories, labels: this.labels(), records, stats: { total: records.length,
      knowledge: categories.map(x => ({ id: x.id, name: x.name, count: categoryCounts.get(x.id) || 0 })).filter(x => x.count).sort((a,b) => b.count - a.count),
      errors: this.labels().map(x => ({ id: x.id, name: x.name, count: errorCounts.get(x.id) || 0 })).filter(x => x.count).sort((a,b) => b.count - a.count),
    }};
  }
  close() { this.db.close(); }
}
