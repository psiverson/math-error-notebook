import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { figureStore, drawingSvg, saveFigureFile } from './figures.mjs';
import { redrawFigure, redrawFiguresBatch } from '../verification/redraw.mjs';
import { aiScheduler } from './ai-scheduler.mjs';
import { qwenSettings } from '../verification/qwen.mjs';
import { publicMiniMaxSettings } from '../verification/minimax.mjs';
import { publicMagpieSettings } from '../verification/magpie.mjs';
import { publicGeminiSettings } from '../verification/gemini.mjs';
import { findAnswerProblem, answerFigures } from './answer-library-figures.mjs';

const pending = new WeakMap();
const normalizeQuestion = text => text.replace(/\r\n?/g, '\n').trim();
export const figureFingerprint = (question, imageIds) => createHash('sha256').update(JSON.stringify([1, normalizeQuestion(question), imageIds])).digest('hex');
export const stemNeedsFigure = question => /如图|图中|图示|下图|右图|左图|见图/.test(question);
const FAILED = '失败：';

export const GEMINI_FIGURE_BATCH_MAX_QUESTIONS = 8;
export const GEMINI_FIGURE_BATCH_MAX_IMAGES = 12;
export const GEMINI_FIGURE_BATCH_MAX_BYTES = 12 * 1024 * 1024;

let batch = null;

/** Figure work can run on a different channel than the original analysis. */
export function figureChannelFor(job, override) {
  const provider = override?.provider || job.provider || 'codex';
  if (provider === 'qwen') return { provider, model: override?.model || qwenSettings().model, effort: override?.effort || 'thinking' };
  if (provider === 'minimax') return { provider, model: override?.model || publicMiniMaxSettings().model, effort: override?.effort || 'thinking' };
  if (provider === 'gemini') {
    const settings=publicGeminiSettings();
    const followJob=job.provider==='gemini' && override?.provider!=='gemini';
    return {
      provider,
      model:override?.model || (followJob?job.model:settings.model),
      effort:override?.effort || (followJob?job.effort:settings.defaultEffort),
    };
  }
  if (provider === 'magpie') {
    const settings=publicMagpieSettings();
    const followJob=job.provider==='magpie' && override?.provider!=='magpie';
    return {
      provider,
      model:override?.model || (followJob?job.model:settings.model),
      effort:override?.effort || (followJob?job.effort:settings.defaultEffort),
    };
  }
  return { provider, model: override?.model || job.model, effort: override?.effort || job.effort };
}

/** Read cached automatic-figure status without invoking any AI model. */
export function figureAutomaticStatus(store, job, question) {
  store.db.exec('CREATE TABLE IF NOT EXISTS automatic_figures (job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL, notes TEXT NOT NULL)');
  const normalized = normalizeQuestion(question || '');
  const fingerprint = figureFingerprint(normalized, job.imageIds);
  const cached = store.db.prepare('SELECT fingerprint,notes FROM automatic_figures WHERE job_id=?').get(job.id);
  const saved = figureStore(store).get(job.id);
  const requiresFigure = stemNeedsFigure(normalized);
  if (cached?.fingerprint === fingerprint) {
    const notes = String(cached.notes || '');
    if (notes.startsWith(FAILED)) return { status: 'failed', notes: notes.slice(FAILED.length), ready: false };
    if (!requiresFigure || saved.length) return { status: 'ready', notes, ready: true };
  }
  if (saved.length) return { status: 'saved', notes: '', ready: true };
  return { status: 'pending', notes: '', ready: false };
}

function estimatedImageBytes(store, imageId) {
  try {
    // prepareImages resizes large photos to <= 2200px JPEG, so cap single-image estimate at 1MB.
    return Math.min(statSync(store.imagePath(imageId)).size, 1024 * 1024);
  } catch {
    return 512 * 1024;
  }
}

/** Group pending problems into multi-question chunks that fit Antigravity CLI / Gemini limits. */
export function packGeminiFigureBatches(entries, store, limits = {}) {
  const maxQuestions = Math.max(1, limits.maxQuestions ?? GEMINI_FIGURE_BATCH_MAX_QUESTIONS);
  const maxImages = Math.max(1, limits.maxImages ?? GEMINI_FIGURE_BATCH_MAX_IMAGES);
  const maxBytes = Math.max(1, limits.maxBytes ?? GEMINI_FIGURE_BATCH_MAX_BYTES);
  const chunks = [];
  let current = [];
  let currentImages = new Set();
  let currentBytes = 0;

  for (const entry of entries) {
    const uniqueForEntry = [...new Set(entry.job.imageIds)];
    const addedImages = uniqueForEntry.filter(id => !currentImages.has(id));
    const addedBytes = addedImages.reduce((sum, id) => sum + estimatedImageBytes(store, id), 0);
    const fits = current.length === 0 || (
      current.length + 1 <= maxQuestions &&
      currentImages.size + addedImages.length <= maxImages &&
      currentBytes + addedBytes <= maxBytes
    );
    if (!fits) {
      chunks.push(current);
      current = [];
      currentImages = new Set();
      currentBytes = 0;
    }
    current.push(entry);
    for (const id of uniqueForEntry) {
      if (!currentImages.has(id)) {
        currentImages.add(id);
        currentBytes += estimatedImageBytes(store, id);
      }
    }
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/** Confirmed problems whose diagram was never generated for the current stem. */
export function pendingFigureJobs(store, jobIds) {
  store.db.exec('CREATE TABLE IF NOT EXISTS automatic_figures (job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL, notes TEXT NOT NULL)');
  const selected = jobIds === undefined ? null : [...new Set(jobIds)];
  if (selected && !selected.length) return [];
  const rows = selected
    ? store.db.prepare(`SELECT job_id FROM confirmed_problems WHERE job_id IN (${selected.map(() => '?').join(',')})`).all(...selected)
    : store.db.prepare('SELECT job_id FROM confirmed_problems').all();
  const out = [];
  for (const { job_id } of rows) {
    const job = store.effectiveJob(job_id);
    const question = job?.result?.analysis?.recognizedQuestion;
    if (!job?.result?.analysis || typeof question !== 'string' || !question.trim()) continue;
    const cached = store.db.prepare('SELECT fingerprint,notes FROM automatic_figures WHERE job_id=?').get(job_id);
    const failed = String(cached?.notes || '').startsWith(FAILED);
    if (cached?.fingerprint === figureFingerprint(question, job.imageIds) && !failed) continue;
    out.push({ job, question });
  }
  return out;
}

export function figureBatchStatus() {
  return batch
    ? { ...batch, items: batch.items.map(item => ({ ...item })), errors: batch.errors.slice(0, 5) }
    : { running: false, total: 0, done: 0, failed: 0, current: '', errors: [], items: [] };
}

/** Stop queued work; jobs already in flight still finish and save. */
export function stopFigureBatch() {
  if (batch?.running) { batch.cancelled = true; batch.running = false; batch.current = ''; }
  return figureBatchStatus();
}

/**
 * The question's own printed drawing, taken from the teacher's paper.
 * It is the original figure, so it carries no handwriting and no helper lines.
 * @param {object} store
 * @param {object} job
 * @param {string} question
 * @param {object} answerStore
 */
export async function answerLibraryFigures(store, job, question, answerStore) {
  if (!answerStore) return null;
  const match = findAnswerProblem(answerStore, job);
  if (!match) return null;
  const blocks = await answerFigures(store.root, match, question);
  if (!blocks.length) return null;
  return {
    match,
    figures: blocks.map(block => ({ kind: 'answer', pageId: block.pageId, crop: { x: block.x, y: block.y, w: block.w, h: block.h } })),
  };
}

/**
 * Replace a problem's figures with the teacher's printed drawing.
 * @param {object} store
 * @param {object} job
 * @param {string} question
 * @param {object} answerStore
 */
export async function applyAnswerFigures(store, job, question, answerStore) {
  question = normalizeQuestion(question);
  const printed = await answerLibraryFigures(store, job, question, answerStore);
  if (!printed) throw new Error('老师答案库里没有找到这道题的原图');
  const figures = figureStore(store);
  const fingerprint = figureFingerprint(question, job.imageIds);
  const notes = `采用教师答案库印刷原图：${printed.match.title || printed.match.source}`;
  store.db.transaction(() => {
    figures.save(job.id, printed.figures);
    store.db.prepare('INSERT INTO automatic_figures VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,notes=excluded.notes').run(job.id, fingerprint, notes);
  })();
  return { figures: printed.figures, notes };
}

/**
 * Use a picture the user picked for this question instead of any generated one.
 * @param {object} store
 * @param {object} job
 * @param {string} question
 * @param {Buffer|Uint8Array} bytes
 */
export async function applyUploadedFigure(store, job, question, bytes) {
  question = normalizeQuestion(question);
  const fileId = await saveFigureFile(store.root, bytes);
  const figures = figureStore(store);
  const fingerprint = figureFingerprint(question, job.imageIds);
  const notes = '采用你上传的原题配图';
  store.db.exec('CREATE TABLE IF NOT EXISTS automatic_figures (job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL, notes TEXT NOT NULL)');
  store.db.transaction(() => {
    figures.save(job.id, [{ kind: 'file', fileId }]);
    store.db.prepare('INSERT INTO automatic_figures VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,notes=excluded.notes').run(job.id, fingerprint, notes);
  })();
  return { figures: figures.get(job.id), notes };
}

function validateAndBuildFigures(job, question, result) {
  const requiresFigure = stemNeedsFigure(question);
  if (!result || !['ready', 'none'].includes(result.status)) {
    throw new Error(`无法可靠还原原题配图：${result?.notes || '原图不清晰，请提供更清晰的原题照片'}`);
  }
  if (requiresFigure && result.status === 'none') {
    throw new Error('题干明确引用配图，但未识别到图形，请重新生成配图或提供清晰原图；不能导出缺图题干');
  }
  if (
    typeof result.notes !== 'string' ||
    !Array.isArray(result.figures) ||
    result.figures.length > 8 ||
    (result.status === 'none' ? result.figures.length !== 0 : !result.figures.length)
  ) {
    throw new Error('自动配图结果不完整，请重试');
  }
  return result.figures.map(figure => {
    if (!Number.isInteger(figure.imageIndex) || figure.imageIndex < 0 || figure.imageIndex >= job.imageIds.length) {
      throw new Error('配图来源无效');
    }
    drawingSvg(figure.elements);
    return { kind: 'redraw', imageId: job.imageIds[figure.imageIndex], crop: { x: 0, y: 0, w: 1, h: 1 }, elements: figure.elements };
  });
}

/**
 * Run every missing diagram on the server so the work survives a closed tab.
 * @param {object} store
 * @param {{generate?: Function, generateBatch?: Function, provider?: 'codex'|'gemini'|'qwen'|'minimax'|'magpie', model?: string, effort?: string, answerStore?: object, jobIds?: string[], batchLimits?: object}} [options]
 */
export function startFigureBatch(store, { generate = redrawFigure, generateBatch, provider, model, effort, answerStore, jobIds, batchLimits } = {}) {
  if (batch?.running && !batch.cancelled) return figureBatchStatus();
  const todo = pendingFigureJobs(store, jobIds);
  const items = todo.map(({ job }) => ({ jobId: job.id, title: job.result.analysis.title || '题目', status: 'queued' }));
  const useMultiQuestionBatch = Boolean(
    todo.length > 1 && (generateBatch || (provider === 'gemini' && generate === redrawFigure)),
  );
  const maxBatchQuestions = Math.max(1, batchLimits?.maxQuestions ?? GEMINI_FIGURE_BATCH_MAX_QUESTIONS);
  batch = {
    running: true,
    cancelled: false,
    total: todo.length,
    done: 0,
    failed: 0,
    current: '',
    errors: [],
    items,
    batchMode: useMultiQuestionBatch ? 'grouped' : 'single',
    maxBatchQuestions: useMultiQuestionBatch ? maxBatchQuestions : 1,
    startedAt: new Date().toISOString(),
  };
  const track = batch;

  const finishItemSingle = async (entry, item) => {
    item.status = 'running';
    track.current = item.title;
    try {
      await ensureAutomaticFigures(store, entry.job, entry.question, { generate, provider, model, effort, answerStore, force: true });
      item.status = 'completed';
      track.done += 1;
    } catch (error) {
      item.status = 'failed';
      track.failed += 1;
      track.errors.push(`${item.title}：${error instanceof Error ? error.message : '失败'}`);
    } finally {
      track.current = '';
    }
  };

  if (useMultiQuestionBatch) {
    const batchRunner = generateBatch || redrawFiguresBatch;
    const runGrouped = async () => {
      const remaining = [];
      for (let index = 0; index < todo.length; index++) {
        if (track.cancelled) return;
        const entry = todo[index];
        const item = track.items[index];
        const normalizedQuestion = normalizeQuestion(entry.question);
        const printed = await answerLibraryFigures(store, entry.job, normalizedQuestion, answerStore);
        if (printed) {
          const figures = figureStore(store);
          const fingerprint = figureFingerprint(normalizedQuestion, entry.job.imageIds);
          const notes = `采用教师答案库印刷原图：${printed.match.title || printed.match.source}`;
          store.db.transaction(() => {
            figures.save(entry.job.id, printed.figures);
            store.db.prepare('INSERT INTO automatic_figures VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,notes=excluded.notes').run(entry.job.id, fingerprint, notes);
          })();
          item.status = 'completed';
          track.done += 1;
        } else {
          remaining.push({ ...entry, question: normalizedQuestion, item });
        }
      }

      const chunks = packGeminiFigureBatches(remaining, store, batchLimits);
      for (const chunk of chunks) {
        if (track.cancelled) return;
        if (chunk.length === 1) {
          await finishItemSingle(chunk[0], chunk[0].item);
          continue;
        }
        chunk.forEach(({ item }) => { item.status = 'running'; });
        const previewTitles = chunk.slice(0, 3).map(({ item }) => item.title).join('、');
        track.current = chunk.length > 3 ? `${previewTitles} 等 ${chunk.length} 题（合并识别）` : `${previewTitles}（合并识别 ${chunk.length} 题）`;
        const channel = figureChannelFor(chunk[0].job, { provider: provider || 'gemini', model, effort });
        try {
          const payload = chunk.map(({ job, question, item }) => ({
            images: job.imageIds.map(id => store.imagePath(id)),
            question,
            title: item.title,
          }));
          const batchResponse = await aiScheduler.run(() => batchRunner(payload, channel.model, channel.effort, channel.provider));
          const resultByIndex = new Map();
          for (const entry of Array.isArray(batchResponse?.results) ? batchResponse.results : []) {
            if (Number.isInteger(entry?.itemIndex) && !resultByIndex.has(entry.itemIndex)) {
              resultByIndex.set(entry.itemIndex, entry);
            }
          }
          const figures = figureStore(store);
          for (let i = 0; i < chunk.length; i++) {
            const { job, question, item } = chunk[i];
            const result = resultByIndex.get(i);
            if (!result) {
              if (track.cancelled) return;
              await finishItemSingle({ job, question }, item);
              continue;
            }
            const fingerprint = figureFingerprint(question, job.imageIds);
            try {
              const next = validateAndBuildFigures(job, question, result);
              store.db.transaction(() => {
                figures.save(job.id, next);
                store.db.prepare('INSERT INTO automatic_figures VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,notes=excluded.notes').run(job.id, fingerprint, result.notes);
              })();
              item.status = 'completed';
              track.done += 1;
            } catch (error) {
              const message = error instanceof Error ? error.message : '自动配图失败';
              store.db.prepare('INSERT INTO automatic_figures VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,notes=excluded.notes').run(job.id, fingerprint, `${FAILED}${message}`);
              item.status = 'failed';
              track.failed += 1;
              track.errors.push(`${item.title}：${message}`);
            }
          }
        } catch {
          // If the grouped call fails (e.g. truncated output or transient error), fall back to single-item calls.
          for (const entry of chunk) {
            if (track.cancelled) return;
            await finishItemSingle(entry, entry.item);
          }
        } finally {
          track.current = '';
        }
      }
    };
    void runGrouped().finally(() => {
      track.running = false;
      track.current = '';
      track.finishedAt = new Date().toISOString();
    });
    return figureBatchStatus();
  }

  let cursor = 0;
  const worker = async () => {
    while (!track.cancelled) {
      const index = cursor++;
      if (index >= todo.length) return;
      await finishItemSingle(todo[index], track.items[index]);
    }
  };
  const workers = Array.from({ length: Math.min(2, todo.length) }, () => worker());
  void Promise.allSettled(workers).then(() => {
    track.running = false;
    track.current = '';
    track.finishedAt = new Date().toISOString();
  });
  return figureBatchStatus();
}

/**
 * @param {object} store
 * @param {object} job
 * @param {string} question
 * @param {{force?: boolean, generate?: Function, provider?: 'codex'|'gemini'|'qwen'|'minimax'|'magpie', model?: string, effort?: string, answerStore?: object}} [options]
 */
export function ensureAutomaticFigures(store, job, question, { force = false, generate = redrawFigure, provider, model, effort, answerStore } = {}) {
  question = normalizeQuestion(question);
  const figures = figureStore(store);
  store.db.exec('CREATE TABLE IF NOT EXISTS automatic_figures (job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL, notes TEXT NOT NULL)');
  const fingerprint = figureFingerprint(question, job.imageIds);
  let jobs = pending.get(store);
  if (!jobs) { jobs = new Map(); pending.set(store, jobs); }
  const running = jobs.get(job.id);
  if (running && !force) return running.promise.then(() => ensureAutomaticFigures(store, job, question, { generate, provider, model, effort, answerStore }));
  const cached = store.db.prepare('SELECT fingerprint,notes FROM automatic_figures WHERE job_id=?').get(job.id);
  const requiresFigure = stemNeedsFigure(question);
  if (!force && cached?.fingerprint === fingerprint) {
    // A recorded refusal falls through, so the teacher's printed figure can still win.
    if (!String(cached.notes || '').startsWith(FAILED)) {
      const saved = figures.get(job.id);
      if (!requiresFigure || saved.length) return Promise.resolve({ figures: saved, notes: cached.notes });
    }
  }
  const entry = { generation: (running?.generation || 0) + 1, promise: null };
  const isCurrent = () => jobs.get(job.id) === entry;
  const superseded = () => {
    const error = new Error('本次配图已被新的重绘任务替代');
    error.code = 'FIGURE_REDRAW_SUPERSEDED';
    return error;
  };
  const promise = (async () => {
    // The teacher's printed figure is the question's own drawing and costs nothing.
    const printed = await answerLibraryFigures(store, job, question, answerStore);
    if (!isCurrent()) throw superseded();
    if (printed) {
      const notes = `采用教师答案库印刷原图：${printed.match.title || printed.match.source}`;
      store.db.transaction(() => {
        figures.save(job.id, printed.figures);
        store.db.prepare('INSERT INTO automatic_figures VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,notes=excluded.notes').run(job.id, fingerprint, notes);
      })();
      return { figures: printed.figures, notes };
    }
    if (!force && cached?.fingerprint === fingerprint) {
      const notes = String(cached.notes || '');
      // The model already refused this photo; say so instead of asking again on every export.
      if (notes.startsWith(FAILED)) throw new Error(notes.slice(FAILED.length));
    }
    const channel = figureChannelFor(job, { provider, model, effort });
    try {
      const result = await aiScheduler.run(() => generate(job.imageIds.map(id => store.imagePath(id)), channel.model, channel.effort, question, channel.provider, true));
      const next = validateAndBuildFigures(job, question, result);
      if (!isCurrent()) throw superseded();
      store.db.transaction(() => {
        figures.save(job.id, next);
        store.db.prepare('INSERT INTO automatic_figures VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,notes=excluded.notes').run(job.id, fingerprint, result.notes);
      })();
      return { figures: next, notes: result.notes };
    } catch (error) {
      // A verified teacher answer already holds the printed figure; use it when the photo cannot give one.
      const fallback = answerStore ? await answerLibraryFigures(store, job, question, answerStore) : null;
      if (!fallback) {
        if (!isCurrent()) throw superseded();
        store.db.prepare('INSERT INTO automatic_figures VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,notes=excluded.notes').run(job.id, fingerprint, `${FAILED}${error instanceof Error ? error.message : '自动配图失败'}`);
        throw error;
      }
      if (!isCurrent()) throw superseded();
      const { figures: next, match } = fallback;
      const notes = `采用教师答案库印刷配图：${match.title || match.source}`;
      store.db.transaction(() => {
        figures.save(job.id, next);
        store.db.prepare('INSERT INTO automatic_figures VALUES(?,?,?) ON CONFLICT(job_id) DO UPDATE SET fingerprint=excluded.fingerprint,notes=excluded.notes').run(job.id, fingerprint, notes);
      })();
      return { figures: next, notes };
    }
  })().finally(() => {
    if (jobs.get(job.id) === entry) jobs.delete(job.id);
  });
  entry.promise = promise;
  jobs.set(job.id, entry);
  return promise;
}
