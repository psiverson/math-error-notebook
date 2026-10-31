import { recoverAnswerDeletions, isCommittedLegacyTrash } from './answer-deletion.mjs';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, lstatSync, readdirSync, statfsSync, copyFileSync, unlinkSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import Database from 'better-sqlite3';

// A bounded, streaming container: magic + uint32 JSON length + manifest + file bytes.
// Images/PDFs are already compressed. No shell commands or archive extraction utilities.
const MAGIC = Buffer.from('MATH-HANDOFF-1\n');
const MAX_HEADER = 8 * 1024 * 1024;
export const MAX_PACKAGE = 8 * 1024 ** 3;
const TOPS = ['images', 'figures', 'answer-library', 'homework-images', 'homework-answer-references', 'analysis-answer-references'];
const STATE = '.handoff-state.json', JOURNAL = '.handoff-transaction.json';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const assetPattern = /^(?:(?:images|homework-images)\/[0-9a-f-]{36}|figures\/[0-9a-f-]{36}\.png|answer-library\/originals\/[0-9a-f-]{36}|answer-library\/pages\/[0-9a-f-]{36}\.png|(?:homework-answer-references|analysis-answer-references)\/[0-9a-f-]{36}\/[0-9]+\.png)$/;
const digest = value => createHash('sha256').update(value).digest('hex');
const quote = name => '"' + name.replaceAll('"', '""') + '"';
function atomicJson(file, value) {
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value), { flag: 'wx' });
  const descriptor=openSync(temp,'r+');try{fsyncSync(descriptor);}finally{closeSync(descriptor);}
  renameSync(temp, file);
}
function safeRemove(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('交接清理路径无效');
  rmSync(target, { recursive: true, force: true });
}
export function readHistory(root) {
  const file = path.join(root, STATE);
  if (!existsSync(file)) return [];
  const state = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(state.history) || state.history.length > 10000 || state.history.some(id => !HASH.test(id))) throw new Error('本机交接记录损坏，请先保留数据并检查备份');
  return state.history;
}
function remember(root, history) { atomicJson(path.join(root, STATE), { history: [...new Set(history)].slice(-10000) }); }
function schema(db) {
  return db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
}
export function schemaId(db) {
  // ALTER TABLE and a fresh CREATE can spell equivalent schemas differently.
  const structure = tables(db).map(table => ({
    table,
    columns:db.prepare(`PRAGMA table_info(${quote(table)})`).all().map(({cid,...column})=>column).sort((a,b)=>a.name.localeCompare(b.name,'en')),
    foreignKeys:db.prepare(`PRAGMA foreign_key_list(${quote(table)})`).all().map(({id,...key})=>key).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b),'en')),
    indexes:db.prepare(`PRAGMA index_list(${quote(table)})`).all().map(index=>({unique:index.unique,partial:index.partial,columns:db.prepare(`PRAGMA index_info(${quote(index.name)})`).all().map(column=>column.name)})).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b),'en')),
  }));
  return digest(JSON.stringify(structure));
}
function tables(db) { return schema(db).filter(item => item.type === 'table').map(item => item.name); }
function logicalId(db) {
  const hash = createHash('sha256');
  for (const table of tables(db)) {
    hash.update(JSON.stringify(table));
    // Explicit rowid order preserves the queues' FIFO tie-breaking across restores.
    const columns=db.prepare(`PRAGMA table_info(${quote(table)})`).all().map(column=>column.name).sort();
    for (const row of db.prepare(`SELECT ${columns.map(quote).join(',')} FROM ${quote(table)} ORDER BY rowid`).iterate()) hash.update(JSON.stringify(row) + '\n');
  }
  return hash.digest('hex');
}
export function assertIdle(db) {
  const known = new Set(tables(db));
  for (const table of ['jobs', 'homework_jobs', 'import_batches', 'answer_documents']) {
    if (known.has(table) && db.prepare(`SELECT 1 FROM ${quote(table)} WHERE status IN ('queued','running') LIMIT 1`).get()) {
      throw new Error('还有排队或正在进行的识别任务。请完成或停止全部任务后再交接。');
    }
  }
}
function summary(db) {
  const known = new Set(tables(db));
  const count = name => known.has(name) ? db.prepare(`SELECT count(*) AS n FROM ${quote(name)}`).get().n : 0;
  return { problems: count('confirmed_problems'), analyses: count('jobs'), teacherAnswers: count('answer_problems'), homework: count('homework_jobs'), images: count('images') + count('homework_images') + count('answer_pages') + count('answer_originals') };
}
function ensureSpace(root, bytes) {
  const stat = statfsSync(root);
  if (stat.bavail * stat.bsize < bytes + 64 * 1024 ** 2) throw new Error('磁盘剩余空间不足，请先释放空间后再交接。');
}
async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function assetFiles(root, db) {
  const found = [];
  function walk(relative) {
    const absolute = path.join(root, relative);
    if (!existsSync(absolute)) return;
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) throw new Error('交接资料目录包含链接，无法安全打包');
    if (stat.isDirectory() && relative.startsWith('answer-library/.delete-') && relative.split('/').length === 2 && isCommittedLegacyTrash(db, path.basename(relative))) return;
    if (stat.isDirectory()) { for (const name of readdirSync(absolute).sort()) walk(`${relative}/${name}`); }
    else if (stat.isFile() && assetPattern.test(relative)) found.push({ path: relative, size: stat.size });
    else throw new Error(`资料目录包含未识别文件，请先检查：${relative}`);
  }
  for (const top of TOPS) walk(top);
  return found.sort((a,b) => a.path.localeCompare(b.path, 'en'));
}
function contentId(database, files) { return digest(JSON.stringify({ database, assets: files.filter(file => file.path !== 'notebook.sqlite').map(({path,size,sha256}) => ({path,size,sha256})) })); }
function requiredAssets(db) {
  const known = new Set(tables(db)), required = [];
  if (known.has('paper_figures')) for (const row of db.prepare('SELECT figures_json FROM paper_figures').all()) {
    for (const figure of JSON.parse(row.figures_json)) if (figure.kind === 'file') {
      if (typeof figure.fileId !== 'string' || !UUID.test(figure.fileId)) throw new Error('上传配图编号无效');
      required.push(`figures/${figure.fileId}.png`);
    }
  }
  for (const [table, prefix] of [['images','images'], ['homework_images','homework-images'], ['answer_originals','answer-library/originals'], ['answer_pages','answer-library/pages']]) {
    if (known.has(table)) for (const { id } of db.prepare(`SELECT id FROM ${quote(table)}`).all()) required.push(`${prefix}/${id}${table==='answer_pages'?'.png':''}`);
  }
  if (known.has('homework_references')) for (const row of db.prepare('SELECT job_id,diagrams_json FROM homework_references').all()) {
    for (const item of JSON.parse(row.diagrams_json)) required.push(`homework-answer-references/${row.job_id}/${item.fileName}`);
  }
  if (known.has('jobs')) for (const row of db.prepare('SELECT id,result_json FROM jobs WHERE result_json IS NOT NULL').all()) {
    const result=JSON.parse(row.result_json);
    for (const diagram of result?.libraryDiagrams || []) required.push(`analysis-answer-references/${row.id}/${diagram.index}.png`);
  }
  return required;
}
function validateDatabase(db, manifest, files) {
  db.pragma('trusted_schema = OFF');
  if (schema(db).some(item => !['table','index'].includes(item.type) || /CREATE\s+VIRTUAL/i.test(item.sql||''))) throw new Error('交接数据库包含不支持的结构');
  if (db.pragma('quick_check', { simple:true }) !== 'ok' || db.pragma('foreign_key_check').length) throw new Error('交接数据库完整性校验失败');
  if (!tables(db).includes('confirmed_problems') || !tables(db).includes('meta')) throw new Error('这不是数学错题数据库');
  if (schemaId(db) !== manifest.schema || logicalId(db) !== manifest.database) throw new Error('交接数据库内容与清单不一致');
  assertIdle(db);
  const names = new Set(files.map(file => file.path));
  if (requiredAssets(db).some(name => !names.has(name))) throw new Error('交接包缺少数据库引用的原图或附件');
}
export async function snapshot(db, root, directory) {
  assertIdle(db);
  recoverAnswerDeletions(db, root, { strict: true });
  mkdirSync(directory, { recursive:true });
  const databasePath = path.join(directory, 'notebook.sqlite');
  await db.backup(databasePath);
  const backup = new Database(databasePath, { readonly:true, fileMustExist:true });
  try {
    const files = [{ path:'notebook.sqlite', size:lstatSync(databasePath).size }, ...assetFiles(root, backup)];
    for (const file of files) file.sha256 = await hashFile(file.path === 'notebook.sqlite' ? databasePath : path.join(root,file.path));
    const database = logicalId(backup);
    const manifest = { format:1, application:'math-error-notebook', createdAt:new Date().toISOString(), id:randomUUID(), schema:schemaId(backup), database, contentId:contentId(database,files), ancestors:readHistory(root), summary:summary(backup), files };
    validateDatabase(backup, manifest, files);
    return { manifest, databasePath };
  } finally { backup.close(); }
}
export async function writePackage(db, root, output, { record = true } = {}) {
  const directory = path.join(root, '.handoff-tmp', randomUUID());
  mkdirSync(directory, { recursive:true });
  try {
    const { manifest, databasePath } = await snapshot(db, root, directory);
    const header = Buffer.from(JSON.stringify(manifest));
    const total = manifest.files.reduce((n,file)=>n+file.size,0) + MAGIC.length + 4 + header.length;
    if (header.length > MAX_HEADER || total > MAX_PACKAGE) throw new Error('交接包超过当前支持的 8 GiB 或文件数量限制');
    ensureSpace(root, total);
    const length = Buffer.alloc(4); length.writeUInt32BE(header.length);
    async function* chunks() {
      yield MAGIC; yield length; yield header;
      for (const file of manifest.files) yield* createReadStream(file.path === 'notebook.sqlite' ? databasePath : path.join(root,file.path));
    }
    mkdirSync(path.dirname(output), { recursive:true });
    await pipeline(Readable.from(chunks()), createWriteStream(output, { flags:'wx' }));
    const descriptor=openSync(output,'r+');try{fsyncSync(descriptor);}finally{closeSync(descriptor);}
    if (record) remember(root, [...manifest.ancestors, manifest.contentId]);
    return manifest;
  } catch (error) { if (existsSync(output)) safeRemove(root, output); throw error; }
  finally { safeRemove(root, directory); }
}
function checkManifest(manifest) {
  if (!manifest || manifest.application !== 'math-error-notebook' || manifest.format !== 1) throw new Error('交接包版本不受支持，请更新两台电脑的软件');
  if (!UUID.test(manifest.id) || !HASH.test(manifest.schema) || !HASH.test(manifest.database) || !HASH.test(manifest.contentId) || !Number.isFinite(Date.parse(manifest.createdAt))) throw new Error('交接包信息无效');
  if (!Array.isArray(manifest.ancestors) || manifest.ancestors.length > 10000 || manifest.ancestors.some(id=>!HASH.test(id))) throw new Error('交接历史无效');
  if (!Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > 100000) throw new Error('交接包文件清单无效');
  const seen = new Set(); let size = 0;
  for (const file of manifest.files) {
    if (!file || typeof file.path !== 'string' || (file.path !== 'notebook.sqlite' && !assetPattern.test(file.path)) || seen.has(file.path.toLowerCase()) || !HASH.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > 2 * 1024 ** 3) throw new Error('交接包包含重复、越界或不支持的文件');
    seen.add(file.path.toLowerCase()); size += file.size;
  }
  if (!seen.has('notebook.sqlite') || size > MAX_PACKAGE) throw new Error('交接包缺少数据库或容量超限');
  return size;
}
export async function unpackPackage(file, directory) {
  const input = await open(file, 'r');
  try {
    const prefix = Buffer.alloc(MAGIC.length + 4);
    if ((await input.read(prefix,0,prefix.length,0)).bytesRead !== prefix.length || !prefix.subarray(0,MAGIC.length).equals(MAGIC)) throw new Error('请选择软件导出的 .mathhandoff 交接包');
    const length = prefix.readUInt32BE(MAGIC.length);
    if (length < 2 || length > MAX_HEADER) throw new Error('交接包头损坏');
    const bytes = Buffer.alloc(length);
    if ((await input.read(bytes,0,length,prefix.length)).bytesRead !== length) throw new Error('交接包不完整');
    const manifest = JSON.parse(bytes.toString('utf8')), size = checkManifest(manifest);
    if ((await input.stat()).size !== prefix.length + length + size) throw new Error('交接包大小不符，文件可能未下载完整');
    mkdirSync(directory, { recursive:true }); ensureSpace(directory, size);
    let offset = prefix.length + length;
    for (const entry of manifest.files) {
      const target = path.join(directory,entry.path); mkdirSync(path.dirname(target), {recursive:true});
      if (!entry.size) writeFileSync(target, Buffer.alloc(0), {flag:'wx'});
      else await pipeline(createReadStream(file, {start:offset,end:offset+entry.size-1}), createWriteStream(target,{flags:'wx'}));
      if (await hashFile(target) !== entry.sha256) throw new Error('交接包校验失败，资料可能损坏');
      offset += entry.size;
    }
    const db = new Database(path.join(directory,'notebook.sqlite'), {readonly:true,fileMustExist:true});
    try { validateDatabase(db,manifest,manifest.files); manifest.summary = summary(db); } finally { db.close(); }
    if (contentId(manifest.database,manifest.files) !== manifest.contentId) throw new Error('交接包内容编号不匹配');
    return manifest;
  } finally { await input.close(); }
}
export async function receivePackage(body, target) {
  let size = 0;
  const limiter = new Transform({ transform(chunk, encoding, callback) { size += chunk.length; callback(size > MAX_PACKAGE ? new Error('交接包不能超过 8 GiB') : null,chunk); } });
  await pipeline(Readable.fromWeb(body), limiter, createWriteStream(target,{flags:'wx'}));
}
export function relationship(current, incoming, history) {
  if (current.contentId === incoming.contentId) return 'identical';
  if (history.includes(incoming.contentId)) return 'older';
  if (incoming.ancestors.includes(current.contentId)) return 'newer';
  const counts = current.summary;
  if (!counts.analyses && !counts.images && !counts.teacherAnswers && !counts.homework && !current.files.some(file=>file.path!=='notebook.sqlite') && !history.length) return 'first';
  return 'diverged';
}
function replaceRows(db, source) {
  db.prepare('ATTACH DATABASE ? AS handoff_incoming').run(source);
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      for (const table of tables(db)) db.exec(`DELETE FROM main.${quote(table)}`);
      for (const table of tables(db)) {
        const columns=db.prepare(`PRAGMA main.table_info(${quote(table)})`).all().map(column=>quote(column.name)).join(',');
        db.exec(`INSERT INTO main.${quote(table)} (rowid,${columns}) SELECT rowid,${columns} FROM handoff_incoming.${quote(table)}`);
      }
      if (db.pragma('foreign_key_check').length) throw new Error('导入后的关联校验失败');
    })();
  } finally { db.pragma('foreign_keys = ON'); db.exec('DETACH DATABASE handoff_incoming'); }
}
function rollbackFiles(root, journal) {
  const rollback = path.join(root,'.handoff-rollback',journal.id);
  for (const top of TOPS) {
    const old = path.join(rollback,top), current = path.join(root,top);
    if (existsSync(old)) { if (existsSync(current)) safeRemove(root,current); renameSync(old,current); }
    else if (!journal.existed.includes(top) && existsSync(current)) safeRemove(root,current);
  }
  if (existsSync(path.join(rollback,STATE))) copyFileSync(path.join(rollback,STATE),path.join(root,STATE));
  else if (existsSync(path.join(root,STATE))) unlinkSync(path.join(root,STATE));
}
// Runs before LocalStore opens SQLite. An interrupted filesystem/database switch rolls back.
export function recoverHandoff(root) {
  const journalPath = path.join(root,JOURNAL);
  if (!existsSync(journalPath)) return;
  const journal = JSON.parse(readFileSync(journalPath,'utf8'));
  if (!UUID.test(journal.id) || !['prepared','committed'].includes(journal.phase) || !Array.isArray(journal.existed) || journal.existed.some(top=>!TOPS.includes(top))) throw new Error('交接恢复记录损坏，请保留 data 目录并检查');
  const rollback = path.join(root,'.handoff-rollback',journal.id);
  if (journal.phase === 'prepared') {
    if (!existsSync(path.join(rollback,'notebook.sqlite'))) throw new Error('交接恢复备份缺失，请保留 data 目录并检查');
    rollbackFiles(root,journal);
    copyFileSync(path.join(rollback,'notebook.sqlite'),path.join(root,'notebook.sqlite'));
    for (const suffix of ['-wal','-shm']) { const file=path.join(root,`notebook.sqlite${suffix}`); if(existsSync(file)) unlinkSync(file); }
  }
  unlinkSync(journalPath); safeRemove(root,rollback);
}
export async function importPackage({db,root,staged,manifest,expected,allowDiverged=false,allowOlder=false,afterImport=()=>{},fault=()=>{}}) {
  assertIdle(db);
  const scratch = path.join(root,'.handoff-tmp',randomUUID());
  let current;
  try { current = (await snapshot(db,root,scratch)).manifest; } finally { safeRemove(root,scratch); }
  if (current.schema !== manifest.schema) throw new Error('两台电脑的数据结构版本不同，请先更新到相同软件版本再交接');
  if (current.contentId !== expected) throw new Error('预览后本机数据发生变化，请重新选择交接包');
  const relation = relationship(current,manifest,readHistory(root));
  if (relation === 'identical') throw new Error('这个交接包与本机内容相同，无需导入');
  if (relation === 'older' && !allowOlder) throw new Error('这是本机已用过的旧交接包，已阻止覆盖较新的数据');
  if (relation === 'diverged' && !allowDiverged) throw new Error('两份资料存在分歧，需先确认替换本机数据');
  // Recheck extracted assets immediately before applying, never trust only a preview token.
  for (const file of manifest.files) if (await hashFile(path.join(staged,file.path)) !== file.sha256) throw new Error('待导入文件已变化，请重新上传');
  const id = randomUUID(), rollback = path.join(root,'.handoff-rollback',id);
  const backup = path.join(root,'handoff-backups',`${new Date().toISOString().replace(/[:.]/g,'-')}-${id}.mathhandoff`);
  await writePackage(db,root,backup,{record:false});
  mkdirSync(rollback,{recursive:true}); await db.backup(path.join(rollback,'notebook.sqlite'));
  if (existsSync(path.join(root,STATE))) copyFileSync(path.join(root,STATE),path.join(rollback,STATE));
  const journal = {id, phase:'prepared', existed:TOPS.filter(top=>existsSync(path.join(root,top)))};
  atomicJson(path.join(root,JOURNAL),journal);
  let replaced = false;
  try {
    for (const top of TOPS) {
      if (existsSync(path.join(root,top))) renameSync(path.join(root,top),path.join(rollback,top));
      if (existsSync(path.join(staged,top))) renameSync(path.join(staged,top),path.join(root,top));
      else mkdirSync(path.join(root,top),{recursive:true});
    }
    fault('after-files');
    replaceRows(db,path.join(staged,'notebook.sqlite')); replaced = true;
    fault('after-database');
    remember(root,[...readHistory(root),current.contentId,...manifest.ancestors,manifest.contentId]);
    afterImport();
    atomicJson(path.join(root,JOURNAL),{...journal,phase:'committed'});
  } catch(error) {
    try {
      if (replaced) replaceRows(db,path.join(rollback,'notebook.sqlite'));
      rollbackFiles(root,journal); afterImport(); unlinkSync(path.join(root,JOURNAL));
    } catch (recovery) { throw new Error(`导入中断，自动恢复未完成，请重启软件恢复：${recovery.message}`,{cause:error}); }
    throw error;
  }
  // Once committed, cleanup failures must not report the import as failed.
  try { unlinkSync(path.join(root,JOURNAL)); safeRemove(root,rollback); } catch {}
  return {backup,summary:manifest.summary};
}

export { safeRemove };
