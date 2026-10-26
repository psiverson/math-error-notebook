import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const legacyPattern = new RegExp(`^\\.delete-(${uuid})-${uuid}$`, 'i');
const trashPattern = new RegExp(`^answer-delete-(${uuid})-${uuid}$`, 'i');
const assetPattern = new RegExp(`^(?:pages/${uuid}\\.png|originals/${uuid})$`, 'i');
function directory(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('答案回收目录不是安全的普通目录');
}
function plainFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('答案回收文件不是普通文件');
}
function documentExists(db, id) { return !!db.prepare('SELECT 1 FROM answer_documents WHERE id=?').get(id); }
function savedFiles(db, id) {
  return [
    ...db.prepare('SELECT id FROM answer_pages WHERE document_id=? ORDER BY page_number').all(id).map(row => `pages/${row.id}.png`),
    ...db.prepare('SELECT id FROM answer_originals WHERE document_id=? ORDER BY position').all(id).map(row => `originals/${row.id}`),
  ];
}
function clean(directoryPath) {
  directory(directoryPath);
  // Leave the manifest until every attachment is removed, so interrupted cleanup resumes.
  for (const name of fs.readdirSync(directoryPath).filter(name => name !== 'manifest.json')) {
    if (!/^\d+$/.test(name)) throw new Error('答案回收目录含未知文件');
    const file = path.join(directoryPath, name); plainFile(file); fs.unlinkSync(file);
  }
  const manifest = path.join(directoryPath, 'manifest.json');
  if (fs.existsSync(manifest)) { plainFile(manifest); fs.unlinkSync(manifest); }
  fs.rmdirSync(directoryPath);
}
function restore(root, trash, files) {
  for (const name of fs.readdirSync(trash).filter(name => name !== 'manifest.json')) {
    if (!/^\d+$/.test(name) || !assetPattern.test(files[Number(name)] || '')) throw new Error('答案回收记录无法对应原图');
    const source = path.join(trash, name), target = path.join(root, files[Number(name)]);
    plainFile(source); directory(path.dirname(target));
    if (fs.existsSync(target)) {
      plainFile(target);
      if (!fs.readFileSync(target).equals(fs.readFileSync(source))) throw new Error('恢复位置已有不同内容，已保留两份文件');
      fs.unlinkSync(source);
    } else fs.renameSync(source, target);
  }
  clean(trash);
}
export function isCommittedLegacyTrash(db, name) {
  const match = legacyPattern.exec(name);
  return !!match && !documentExists(db, match[1]);
}
export function recoverAnswerDeletions(db, dataRoot, { strict = false } = {}) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='answer_documents'").get()) return;
  const library = path.resolve(dataRoot, 'answer-library'), trashRoot = path.resolve(dataRoot, '.trash');
  const locations = [[library, legacyPattern, true], [trashRoot, trashPattern, false]];
  for (const [parent, pattern, legacy] of locations) {
    if (!fs.existsSync(parent)) continue;
    directory(parent);
    for (const name of fs.readdirSync(parent)) {
      const match = pattern.exec(name); if (!match) continue;
      const trash = path.join(parent, name), active = documentExists(db, match[1]);
      try {
        directory(trash);
        if (!active) { clean(trash); continue; }
        let files;
        if (legacy) files = savedFiles(db, match[1]);
        else {
          const manifest = path.join(trash, 'manifest.json');
          if (!fs.existsSync(manifest) && fs.readdirSync(trash).length === 0) { fs.rmdirSync(trash); continue; }
          plainFile(manifest);
          const journal = JSON.parse(fs.readFileSync(manifest, 'utf8'));
          if (journal.id !== match[1] || !Array.isArray(journal.files) || journal.files.some(file => !assetPattern.test(file)) || new Set(journal.files).size !== journal.files.length) throw new Error('答案回收记录无效');
          files = journal.files;
          if (JSON.stringify(files) !== JSON.stringify(savedFiles(db, match[1]))) throw new Error('答案回收记录与现有文档不一致');
        }
        restore(library, trash, files);
      } catch (error) {
        const message = `答案文档 ${match[1]} ${active ? '原图恢复' : '删除后清理'}未完成，已保留回收文件：${error.message}`;
        if (active && strict) throw new Error(message, { cause: error });
        console.warn(message);
      }
    }
  }
}
export function deleteAnswerFiles(db, dataRoot, id, removeRows) {
  const library = path.resolve(dataRoot, 'answer-library'), trashRoot = path.resolve(dataRoot, '.trash');
  fs.mkdirSync(trashRoot, { recursive: true }); directory(trashRoot);
  const trash = path.join(trashRoot, `answer-delete-${id}-${randomUUID()}`), files = savedFiles(db, id);
  fs.mkdirSync(trash);
  const manifest = path.join(trash, 'manifest.json');
  // This complete mapping is durable before the first original file is moved.
  fs.writeFileSync(manifest, JSON.stringify({ id, files }), { flag: 'wx' });
  const fd = fs.openSync(manifest, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    db.transaction(() => {
      for (const [index, relative] of files.entries()) {
        const file = path.join(library, relative);
        directory(path.dirname(file));
        if (fs.existsSync(file)) { plainFile(file); fs.renameSync(file, path.join(trash, String(index))); }
      }
      removeRows();
    }).immediate();
  } catch (error) {
    try { restore(library, trash, files); }
    catch (recoveryError) { console.warn(`删除未提交，原图恢复将在下次启动重试：${recoveryError.message}`); }
    throw error;
  }
  // The database commit determines success; cleanup failure must not report deletion failure.
  try { clean(trash); } catch (error) { console.warn(`答案已删除，回收文件将在下次启动清理：${error.message}`); }
}
