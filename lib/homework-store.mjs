import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { imageMime } from '../verification/local-store.mjs';
import { selectHomeworkAnswers, prepareHomeworkReferences } from './homework-answer-library.mjs';
import { validateCheckin } from './homework-checkin.mjs';
import { reviewHomeworkResult } from './homework-review.mjs';

const jobIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cancelledMessage = '已停止批改，可更换图片后重新批改';
function jobFromRow(row) {
  const exam = row.exam_json ? JSON.parse(row.exam_json) : null;
  const studentImageIds = exam?.studentImageIds ?? (row.student_image_ids ? JSON.parse(row.student_image_ids) : [row.student_image_id]);
  return { id: row.id, studentImageId: row.student_image_id, studentImageIds, teacherImageIds: JSON.parse(row.teacher_image_ids),
    provider: row.provider, model: row.model, effort: row.effort, note: row.note, status: row.status, message: row.message,
    createdAt: row.created_at, checkin: row.checkin_json ? JSON.parse(row.checkin_json) : null, exam,
    result: row.result_json ? JSON.parse(row.result_json) : null };
}

export class HomeworkStore {
  constructor(db, root, { answerStore, cropDiagram } = {}) {
    this.db = db;
    this.root = path.resolve(root, 'homework-images');
    this.referencesRoot = path.resolve(root, 'homework-answer-references');
    this.answerStore = answerStore;
    this.cropDiagram = cropDiagram;
    mkdirSync(this.root, { recursive: true });
    mkdirSync(this.referencesRoot, { recursive: true });
    db.exec(`CREATE TABLE IF NOT EXISTS homework_images (id TEXT PRIMARY KEY, role TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS homework_jobs (id TEXT PRIMARY KEY, student_image_id TEXT NOT NULL REFERENCES homework_images(id), teacher_image_ids TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL, note TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL, result_json TEXT);
      CREATE TABLE IF NOT EXISTS homework_references (job_id TEXT PRIMARY KEY REFERENCES homework_jobs(id) ON DELETE CASCADE, answer_source TEXT NOT NULL CHECK(answer_source IN ('auto','library')), snapshots_json TEXT NOT NULL, diagrams_json TEXT NOT NULL, resolution_json TEXT);`);
    if (!db.prepare('PRAGMA table_info(homework_jobs)').all().some(column => column.name === 'checkin_json')) db.exec('ALTER TABLE homework_jobs ADD COLUMN checkin_json TEXT');
    if (!db.prepare('PRAGMA table_info(homework_jobs)').all().some(column => column.name === 'exam_json')) db.exec('ALTER TABLE homework_jobs ADD COLUMN exam_json TEXT');
    if (!db.prepare('PRAGMA table_info(homework_jobs)').all().some(column => column.name === 'student_image_ids')) db.exec('ALTER TABLE homework_jobs ADD COLUMN student_image_ids TEXT');
    if (!db.prepare('PRAGMA table_info(homework_images)').all().some(column => column.name === 'page_index')) db.exec('ALTER TABLE homework_images ADD COLUMN page_index INTEGER');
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
    if (!['student', 'teacher', 'paper'].includes(role) || !bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('请选择角色正确且不超过20MB的图片');
    const trimmed = String(name ?? '').trim();
    if (!trimmed || trimmed === 'undefined') throw new Error('图片缺少文件名，请重新上传');
    const image = { id: randomUUID(), role, name: trimmed.slice(0, 160), mime: imageMime(bytes) };
    writeFileSync(this.imagePath(image.id), bytes, { flag: 'wx' });
    this.db.prepare('INSERT INTO homework_images (id,role,name,mime,created_at) VALUES(?,?,?,?,?)').run(image.id, image.role, image.name, image.mime, new Date().toISOString());
    return image;
  }
  imageBytes(id) { this.getImage(id); return readFileSync(this.imagePath(id)); }
  listImages() { return this.db.prepare('SELECT id,role,name,mime FROM homework_images ORDER BY created_at DESC').all(); }
  references(id) { return this.db.prepare('SELECT * FROM homework_references WHERE job_id=?').get(id); }
  jobFromRow(row) {
    const job = jobFromRow(row), reference = this.references(job.id);
    if (!reference) return job.teacherImageIds.length ? job : { ...job, answerSource: 'model' };
    return { ...job, answerSource: reference.answer_source, teacherAnswers: JSON.parse(reference.snapshots_json), libraryDiagrams: JSON.parse(reference.diagrams_json).map(({ fileName, mime, ...diagram }) => diagram), ...(reference.resolution_json ? { referenceResolution: JSON.parse(reference.resolution_json) } : {}) };
  }
  listJobs() { return this.db.prepare('SELECT * FROM homework_jobs ORDER BY created_at DESC,rowid DESC').all().map(row => this.jobFromRow(row)); }
  getJob(id) {
    if (typeof id !== 'string' || !jobIdPattern.test(id)) throw new Error('批改编号无效');
    const row = this.db.prepare('SELECT * FROM homework_jobs WHERE id=?').get(id);
    if (!row) throw new Error('批改任务不存在');
    return this.jobFromRow(row);
  }
  nextQueuedJob() {
    const row = this.db.prepare("SELECT * FROM homework_jobs WHERE status='queued' ORDER BY rowid ASC LIMIT 1").get();
    return row ? this.jobFromRow(row) : null;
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
  addJob({ studentImageId, studentImageIds, teacherImageIds = [], teacherProblemIds = undefined, answerSource = teacherImageIds?.length ? 'images' : 'model', provider, model, effort, note = '', checkin, exam }) {
    if (exam && (!exam || typeof exam !== 'object' || Array.isArray(exam))) throw new Error('整卷参数无效');
    if (exam) {
      if (studentImageIds !== undefined) throw new Error('整卷答题卡请放在整卷图片分组中');
      const { studentImageIds: answerCardIds, paperImageIds, choiceMinutes, writtenMinutes, template } = exam;
      if (template !== undefined && !['shanghai_math', 'general'].includes(template)) throw new Error('整卷试卷类型无效');
      if (!Array.isArray(answerCardIds) || !answerCardIds.length || answerCardIds.length > 20) throw new Error('整卷需1至20张答题卡');
      if (!Array.isArray(paperImageIds) || paperImageIds.length > 20) throw new Error('原试卷最多20张');
      if (answerCardIds.some(id => this.getImage(id).role !== 'student') || paperImageIds.some(id => this.getImage(id).role !== 'paper')) throw new Error('整卷图片角色不正确');
      if (!Array.isArray(teacherImageIds) || !teacherImageIds.length || teacherImageIds.length > 20 || teacherImageIds.some(id => this.getImage(id).role !== 'teacher')) throw new Error('整卷需1至20张参考答案');
      if (studentImageId !== answerCardIds[0]) throw new Error('整卷答题卡与首图不一致');
      if (![choiceMinutes, writtenMinutes].every(value => value === null || Number.isInteger(value) && value >= 0 && value <= 1440)) throw new Error('两组答题时长需留空或填写0至1440的整数');
      if ((choiceMinutes || 0) + (writtenMinutes || 0) > 1440) throw new Error('两组答题时长之和不能超过1440分钟');
      if (Object.hasOwn(exam, 'questionMinutes')) throw new Error('逐题用时只能在批改完成后修改');
    } else {
      if (studentImageIds === undefined) studentImageIds = studentImageId === undefined ? [] : [studentImageId];
      if (!Array.isArray(studentImageIds) || !studentImageIds.length || studentImageIds.length > 5 || new Set(studentImageIds).size !== studentImageIds.length) {
        throw new Error('同一道题请选择1至5张不重复的题目与作答图片');
      }
      if (studentImageId !== undefined && studentImageId !== studentImageIds[0]) throw new Error('作业首图与图片分组不一致');
      if (studentImageIds.some(id => this.getImage(id).role !== 'student')) throw new Error('作业和教师答案的角色不正确');
      studentImageId = studentImageIds[0];
    }
    const validatedCheckin = validateCheckin(checkin, { exam: Boolean(exam) });
    if (exam && validatedCheckin?.durationMinutes !== (exam.choiceMinutes || 0) + (exam.writtenMinutes || 0)) throw new Error('整卷答题时长不一致');
    if (!['codex', 'gemini', 'qwen', 'minimax', 'magpie'].includes(provider) || typeof model !== 'string' || !model || model.length > 200 || typeof effort !== 'string' || effort.length > 30 || typeof note !== 'string' || note.length > 3000) throw new Error('批改参数无效');
    if (!['images', 'library', 'auto', 'model'].includes(answerSource) || exam && answerSource !== 'images') throw new Error('批改参考来源无效');
    if (answerSource === 'images') {
      if (teacherProblemIds !== undefined) throw new Error('教师答案图片和答案库题目不能混用');
      if (!Array.isArray(teacherImageIds) || !teacherImageIds.length || teacherImageIds.length > (exam ? 20 : 5) || new Set(teacherImageIds).size !== teacherImageIds.length) throw new Error('请选择不重复的教师答案图片');
      if (teacherImageIds.some(id => this.getImage(id).role !== 'teacher')) throw new Error('作业和教师答案的角色不正确');
    } else {
      if (!Array.isArray(teacherImageIds) || teacherImageIds.length) throw new Error(answerSource === 'model' ? 'AI 独立批改不能同时使用教师答案' : '教师答案图片和答案库题目不能混用');
      if (answerSource === 'auto' && teacherProblemIds !== undefined) throw new Error('自动匹配无需指定教师答案题目');
      if (answerSource === 'model' && teacherProblemIds !== undefined) throw new Error('AI 独立批改不能同时使用教师答案');
    }
    const id = randomUUID();
    const insert = prepared => {
      this.db.transaction(() => {
        this.db.prepare(`INSERT INTO homework_jobs
          (id,student_image_id,teacher_image_ids,provider,model,effort,note,status,message,created_at,checkin_json,exam_json,student_image_ids)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, studentImageId, JSON.stringify(teacherImageIds), provider, model, effort, note, 'queued',
          answerSource === 'auto' ? '等待自动查找教师答案并批改' : '等待批改', new Date().toISOString(),
          validatedCheckin ? JSON.stringify(validatedCheckin) : null, exam ? JSON.stringify(exam) : null,
          !exam && studentImageIds.length > 1 ? JSON.stringify(studentImageIds) : null);
        if (answerSource === 'auto' || answerSource === 'library') this.db.prepare('INSERT INTO homework_references VALUES(?,?,?,?,?)').run(id, answerSource, JSON.stringify(prepared?.snapshots || []), JSON.stringify(prepared?.diagrams || []), prepared?.resolution ? JSON.stringify(prepared.resolution) : null);
      }).immediate();
      return this.getJob(id);
    };
    if (answerSource !== 'library') return insert();
    const snapshots = selectHomeworkAnswers(this.answerStore, teacherProblemIds);
    return prepareHomeworkReferences({ answerStore: this.answerStore, snapshots, jobId: id, referencesRoot: this.referencesRoot, crop: this.cropDiagram }).then(prepared => {
      try {
        return insert({ ...prepared, resolution: { mode: 'library', message: '已使用保存的人工核对教师答案', matches: snapshots.map(problem => ({ problemId: problem.id, version: problem.version, evidence: '指定的已核对教师答案' })), queries: [] } });
      } catch (error) { prepared.cleanup(); throw error; }
    });
  }
  saveReferences(id, prepared, resolution) {
    return this.db.transaction(() => {
      if (this.getJob(id).status !== 'running') return false;
      return this.db.prepare('UPDATE homework_references SET snapshots_json=?,diagrams_json=?,resolution_json=? WHERE job_id=? AND answer_source=\'auto\' AND resolution_json IS NULL').run(JSON.stringify(prepared.snapshots), JSON.stringify(prepared.diagrams), JSON.stringify(resolution), id).changes > 0;
    }).immediate();
  }
  diagramReference(id, index) {
    this.getJob(id);
    if (!Number.isInteger(index) || index < 0 || index >= 10) throw new Error('教师答案图形编号无效');
    const reference = this.references(id);
    const diagram = reference ? JSON.parse(reference.diagrams_json)[index] : null;
    if (!diagram || diagram.index !== index || diagram.jobId !== id || diagram.fileName !== `${index}.png` || !jobIdPattern.test(diagram.id)) throw new Error('教师答案图形不存在');
    return diagram;
  }
  diagramPath(id, index) { this.diagramReference(id, index); return path.join(this.referencesRoot, id, `${index}.png`); }
  diagramBytes(id, index) { return readFileSync(this.diagramPath(id, index)); }
  executionReferences(id) {
    const job = this.getJob(id);
    if (!job.answerSource) return {};
    if (job.answerSource === 'model') return { answerSource: 'model' };
    return { answerSource: job.answerSource, teacherAnswers: job.teacherAnswers, referenceResolution: job.referenceResolution, libraryDiagramImages: job.libraryDiagrams.map(diagram => ({ path: this.diagramPath(id, diagram.index), problemId: diagram.problemId, pageNumber: diagram.pageNumber })) };
  }
  updateJob(id, status, message, result = null) {
    // Progress or results arriving after a stop must never revive the task.
    return this.db.prepare("UPDATE homework_jobs SET status=?,message=?,result_json=? WHERE id=? AND status IN ('queued','running')").run(status, message, result ? JSON.stringify(result) : null, id).changes > 0;
  }
  reviewQuestion(id, changes) {
    return this.db.transaction(() => {
      const job = this.getJob(id);
      if (job.status !== 'completed' || !job.result) throw new Error('只能修改已完成的批改结果');
      const result = reviewHomeworkResult(job.result, changes);
      this.db.prepare("UPDATE homework_jobs SET result_json=? WHERE id=? AND status='completed'").run(JSON.stringify(result), id);
      return this.getJob(id);
    }).immediate();
  }
  updateExamDuration(id, number, minutes) {
    if (!Number.isInteger(number) || number < 1 || number > 25
      || minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) throw new Error('逐题答题时长无效');
    return this.db.transaction(() => {
      const job = this.getJob(id);
      if (job.status !== 'completed' || !job.exam || !job.checkin || !job.result.grading.questions.some(question => question.questionNumber === number)) throw new Error('整卷题目不存在或尚未批改完成');
      const questionMinutes = { ...job.exam.questionMinutes };
      if (minutes === null) delete questionMinutes[number];
      else questionMinutes[number] = minutes;
      const total = Object.keys(questionMinutes).length
        ? Object.values(questionMinutes).reduce((sum, value) => sum + value, 0)
        : (job.exam.choiceMinutes || 0) + (job.exam.writtenMinutes || 0);
      if (total > 1440) throw new Error('答题总时长不能超过1440分钟');
      const exam = { ...job.exam, questionMinutes };
      const checkin = { ...job.checkin, durationMinutes: total };
      this.db.prepare("UPDATE homework_jobs SET exam_json=?,checkin_json=? WHERE id=? AND status='completed'").run(JSON.stringify(exam), JSON.stringify(checkin), id);
      return this.getJob(id);
    }).immediate();
  }
  examImages(id) {
    const job = this.getJob(id);
    if (!job.exam) return {};
    const studentImageIds = job.exam.studentImageIds, paperImageIds = job.exam.paperImageIds;
    return { studentImages: studentImageIds.map(imageId => this.imagePath(imageId)), paperImages: paperImageIds.map(imageId => this.imagePath(imageId)), exam: job.exam };
  }
}

export function createHomeworkQueue(store, grade) {
  let running = null, active = null;
  async function drain() {
    for (;;) {
      const job = store.nextQueuedJob();
      if (!job) break;
      if (!store.updateJob(job.id, 'running', job.answerSource === 'model' ? '正在提交作业，随后由 AI 独立批改' : '正在提交批改资料')) continue;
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
            const { studentImages = job.studentImageIds.map(id => store.imagePath(id)), paperImages = [] } = job.exam ? store.examImages(job.id) : {};
            return grade({ ...job, ...store.executionReferences(job.id), studentImage: studentImages[0], studentImages, paperImages,
              teacherImages: job.teacherImageIds.map(id => store.imagePath(id)), signal, onProgress: message => {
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
