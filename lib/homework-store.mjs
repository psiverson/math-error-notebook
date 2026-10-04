import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { imageMime } from '../verification/local-store.mjs';

const jobIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cancelledMessage = '已停止批改，可更换图片后重新批改';
const jobFromRow = row => ({ id: row.id, studentImageId: row.student_image_id, teacherImageIds: JSON.parse(row.teacher_image_ids), provider: row.provider, model: row.model, effort: row.effort, note: row.note, status: row.status, message: row.message, createdAt: row.created_at, result: row.result_json ? JSON.parse(row.result_json) : null });

export class HomeworkStore {
  constructor(db, root) {
    this.db = db;
    this.root = path.resolve(root, 'homework-images');
    mkdirSync(this.root, { recursive: true });
    db.exec(`CREATE TABLE IF NOT EXISTS homework_images (id TEXT PRIMARY KEY, role TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS homework_jobs (id TEXT PRIMARY KEY, student_image_id TEXT NOT NULL REFERENCES homework_images(id), teacher_image_ids TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, note TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL, result_json TEXT);`);
    db.prepare("UPDATE homework_jobs SET status='failed', message='程序已重启，本次批改中断，可重新批改' WHERE status IN ('queued','running')").run();
  }
  imagePath(id) {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(id)) throw new Error('图片编号无效');
    return path.join(this.root, id);
  }
  getImage(id) {
    this.imagePath(id);
    const image = this.db.prepare('SELECT * FROM homework_images WHERE id=?').get(id);
    if (!image) throw new Error('批改图片不存在');
    return image;
  }
  addImage(role, name, bytes) {
    if (!['student', 'teacher'].includes(role) || !bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('请选择角色正确且不超过20MB的图片');
    const image = { id: randomUUID(), role, name: String(name).slice(0, 160), mime: imageMime(bytes) };
    writeFileSync(this.imagePath(image.id), bytes, { flag: 'wx' });
    this.db.prepare('INSERT INTO homework_images VALUES(?,?,?,?,?)').run(image.id, image.role, image.name, image.mime, new Date().toISOString());
    return image;
  }
  imageBytes(id) { this.getImage(id); return readFileSync(this.imagePath(id)); }
  listImages() { return this.db.prepare('SELECT id,role,name,mime FROM homework_images ORDER BY created_at DESC').all(); }
  listJobs() { return this.db.prepare('SELECT * FROM homework_jobs ORDER BY created_at DESC,rowid DESC').all().map(jobFromRow); }
  getJob(id) {
    if (typeof id !== 'string' || !jobIdPattern.test(id)) throw new Error('批改编号无效');
    const row = this.db.prepare('SELECT * FROM homework_jobs WHERE id=?').get(id);
    if (!row) throw new Error('批改任务不存在');
    return jobFromRow(row);
  }
  nextQueuedJob() {
    const row = this.db.prepare("SELECT * FROM homework_jobs WHERE status='queued' ORDER BY rowid ASC LIMIT 1").get();
    return row ? jobFromRow(row) : null;
  }
  cancelJob(id) {
    const job = this.getJob(id);
    if (!['queued', 'running', 'cancelled', 'completed', 'failed'].includes(job.status)) throw new Error('批改任务状态无效');
    if (job.status === 'queued' || job.status === 'running') {
      this.db.prepare("UPDATE homework_jobs SET status='cancelled',message=? WHERE id=? AND status IN ('queued','running')").run(cancelledMessage, id);
      return this.getJob(id);
    }
    return job;
  }
  addJob({ studentImageId, teacherImageIds, provider, model, effort, note = '' }) {
    if (!['codex', 'qwen'].includes(provider) || typeof model !== 'string' || !model || model.length > 150 || typeof effort !== 'string' || effort.length > 30 || typeof note !== 'string' || note.length > 3000) throw new Error('批改参数无效');
    if (!Array.isArray(teacherImageIds) || !teacherImageIds.length || teacherImageIds.length > 5 || new Set(teacherImageIds).size !== teacherImageIds.length) throw new Error('请选择1至5张不重复的教师答案');
    if (this.getImage(studentImageId).role !== 'student' || teacherImageIds.some(id => this.getImage(id).role !== 'teacher')) throw new Error('作业和教师答案的角色不正确');
    const id = randomUUID();
    this.db.prepare('INSERT INTO homework_jobs VALUES(?,?,?,?,?,?,?,?,?,?,NULL)').run(id, studentImageId, JSON.stringify(teacherImageIds), provider, model, effort, note, 'queued', '等待批改', new Date().toISOString());
    return this.listJobs().find(job => job.id === id);
  }
  updateJob(id, status, message, result = null) {
    // Progress or results arriving after a stop must never revive the task.
    return this.db.prepare("UPDATE homework_jobs SET status=?,message=?,result_json=? WHERE id=? AND status IN ('queued','running')").run(status, message, result ? JSON.stringify(result) : null, id).changes > 0;
  }
}

export function createHomeworkQueue(store, grade) {
  let running = null, active = null;
  async function drain() {
    for (;;) {
      const job = store.nextQueuedJob();
      if (!job) break;
      if (!store.updateJob(job.id, 'running', '正在提交作业与教师答案')) continue;
      const controller = new AbortController();
      const { signal } = controller;
      active = { id: job.id, controller };
      let onAbort;
      const stopped = new Promise((resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        const result = await Promise.race([
          // Promise.race also handles a late rejection when a provider ignores
          // the signal. Cancellation releases the queue without awaiting it.
          Promise.resolve().then(() => {
            signal.throwIfAborted();
            return grade({ ...job, studentImage: store.imagePath(job.studentImageId), teacherImages: job.teacherImageIds.map(id => store.imagePath(id)), signal, onProgress: message => {
              if (!signal.aborted && active?.id === job.id) store.updateJob(job.id, 'running', message);
            } });
          }),
          stopped,
        ]);
        if (!signal.aborted) store.updateJob(job.id, 'completed', '批改完成', result);
      } catch (error) {
        if (!signal.aborted) store.updateJob(job.id, 'failed', error instanceof Error ? error.message : '批改失败');
      } finally {
        signal.removeEventListener('abort', onAbort);
        if (active?.id === job.id) active = null;
      }
    }
  }
  function run() {
    // Publish the drain promise before invoking any provider callback, so
    // concurrent starts share one serial queue and never send a task twice.
    return running ??= Promise.resolve().then(drain).finally(() => { running = null; });
  }
  function cancel(id) {
    const job = store.cancelJob(id);
    if (job.status === 'cancelled' && active?.id === id) {
      active.controller.abort(new DOMException(cancelledMessage, 'AbortError'));
    }
    return job;
  }
  return { run, cancel };
}
