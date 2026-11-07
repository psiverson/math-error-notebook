import { mkdirSync, writeFileSync, unlinkSync, rmdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { validateAnswerContent, inspectAnswerCompleteness } from './answer-library-content.mjs';
import { lookupFailureResolution } from './homework-answer-match.mjs';
import { validateGradingReferenceResolution } from './homework-grading.mjs';

export const MAX_HOMEWORK_ANSWERS = 5;
export const MAX_HOMEWORK_DIAGRAMS = 10;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const contentKeys = ['title', 'source', 'questionNumber', 'grade', 'commonStem', 'sharedSolution', 'diagramNotes', 'subquestions', 'expectedSubquestionLabels', 'knowledgePoints', 'warnings', 'regions'];
const clone = value => JSON.parse(JSON.stringify(value));

export function validateHomeworkProblemIds(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_HOMEWORK_ANSWERS || ids.some(id => typeof id !== 'string' || !uuidPattern.test(id)) || new Set(ids).size !== ids.length) throw new Error('请选择1至5道不重复的已核对答案；题目过多时请缩小批改范围');
  return ids;
}

function checkedSnapshot(answerStore, problem) {
  if (problem.reviewStatus !== 'verified') throw new Error('只能使用已人工核对的教师答案');
  const pages = answerStore.getDocument(problem.documentId).pages;
  const clean = validateAnswerContent(Object.fromEntries(contentKeys.map(key => [key, problem[key]])), pages);
  const completeness = inspectAnswerCompleteness(clean);
  if (completeness.blocking) throw new Error(`教师答案尚未完整：${completeness.issues.join('；')}`);
  return clone({ ...problem, ...clean, problemId: problem.id });
}

export function selectHomeworkAnswers(answerStore, ids, expectedVersions) {
  try {
  validateHomeworkProblemIds(ids);
  if (!answerStore) throw new Error('教师答案库不可用');
  return ids.map(id => {
    const problem = answerStore.getProblem(id);
    if (expectedVersions && expectedVersions.get(id) !== problem.version) throw new Error('匹配的教师答案已更新，请重新批改');
    return checkedSnapshot(answerStore, problem);
  });
  } catch(error) { error.code = 'HOMEWORK_MATCH_REFERENCE'; throw error; }
}

export function homeworkAnswerCandidates(answerStore) {
  let problems;
  try { problems = answerStore.listProblems(); if(!Array.isArray(problems))throw new Error(); }
  catch { const error=new Error('教师答案库暂时无法检索'); error.code='HOMEWORK_MATCH_LIBRARY'; throw error; }
  const candidates=[];
  for(const problem of problems)try { if(problem?.reviewStatus === 'verified' && !inspectAnswerCompleteness(problem).blocking)candidates.push(checkedSnapshot(answerStore,problem)); }catch { /* Skip unusable records without rewriting stored human corrections. */ }
  return candidates;
}

async function cropDiagram(bytes, region) {
  const metadata = await sharp(bytes, { limitInputPixels: 100_000_000 }).metadata();
  const { width, height } = metadata;
  if (!Number.isInteger(width) || !Number.isInteger(height) || !width || !height) throw new Error('教师答案图形页面无效');
  const left = Math.min(width - 1, Math.floor(region.x * width));
  const top = Math.min(height - 1, Math.floor(region.y * height));
  const right = Math.min(width, Math.max(left + 1, Math.ceil((region.x + region.w) * width)));
  const bottom = Math.min(height, Math.max(top + 1, Math.ceil((region.y + region.h) * height)));
  return sharp(bytes, { limitInputPixels: 100_000_000 }).extract({ left, top, width: right - left, height: bottom - top }).png().toBuffer();
}

/** Read every required source before yielding, then create only validated crops. */
export async function prepareHomeworkReferences({ answerStore, snapshots, jobId, referencesRoot, signal, crop = cropDiagram }) {
  if (!uuidPattern.test(jobId) || !Array.isArray(snapshots) || snapshots.length > MAX_HOMEWORK_ANSWERS) throw new Error('批改答案引用无效');
  signal?.throwIfAborted();
  const directory = path.join(referencesRoot, jobId);
  const plans = snapshots.flatMap(problem => {
    const pages = answerStore.getDocument(problem.documentId).pages;
    const clean = validateAnswerContent(Object.fromEntries(contentKeys.map(key => [key, problem[key]])), pages);
    if (problem.reviewStatus !== 'verified' || inspectAnswerCompleteness(clean).blocking) throw new Error('只能使用完整且已人工核对的教师答案');
    return clean.regions.filter(region => region.kind === 'diagram').map(region => {
      const page = pages.find(page => page.id === region.pageId);
      if (!page || page.documentId !== problem.documentId) throw new Error('教师答案图形引用无效');
      return { problemId: problem.id, pageNumber: page.pageNumber, pageId: page.id, region };
    });
  });
  if (plans.length > MAX_HOMEWORK_DIAGRAMS) throw new Error('参考图形超过10张，请缩小批改范围');
  const pageBytes = new Map();
  for (const plan of plans) if (!pageBytes.has(plan.pageId)) pageBytes.set(plan.pageId, answerStore.pageBytes(plan.pageId));
  const written = [], diagrams = [];
  let createdDirectory = false;
  const cleanup = () => {
    for (const file of written) if (existsSync(file)) unlinkSync(file);
    if (createdDirectory && existsSync(directory)) rmdirSync(directory);
  };
  try {
    if (plans.length) { mkdirSync(referencesRoot, { recursive:true }); mkdirSync(directory); createdDirectory = true; }
    for (const [index, plan] of plans.entries()) {
      signal?.throwIfAborted();
      const bytes = await crop(pageBytes.get(plan.pageId), plan.region);
      signal?.throwIfAborted();
      const fileName = `${index}.png`, file = path.join(directory, fileName);
      written.push(file); writeFileSync(file, bytes, { flag: 'wx' });
      diagrams.push({ id: randomUUID(), jobId, index, name: `教师答案图形 ${index + 1}`, problemId: plan.problemId, pageNumber: plan.pageNumber, fileName, mime: 'image/png' });
    }
    return { snapshots: clone(snapshots), diagrams, cleanup };
  } catch (error) { cleanup(); throw error; }
}

export function validateHomeworkMatchResolution(resolution, candidates) {
  try {
  if (!resolution || !['library', 'model', 'mixed'].includes(resolution.mode) || typeof resolution.message !== 'string' || !Array.isArray(resolution.matches)) throw new Error('教师答案自动匹配结果无效');
  if (resolution.matches.length > MAX_HOMEWORK_ANSWERS) throw new Error('匹配答案超过5道，请缩小批改范围');
  const known = new Map(candidates.map(problem => [problem.id, problem])), ids = new Set();
  for (const match of resolution.matches) {
    if (!match || typeof match.problemId !== 'string' || ids.has(match.problemId) || !known.has(match.problemId) || match.version !== known.get(match.problemId).version || typeof match.evidence !== 'string' || !match.evidence.trim()) throw new Error('匹配的教师答案编号、版本或依据无效');
    ids.add(match.problemId);
  }
  if (resolution.mode === 'model' ? ids.size !== 0 : ids.size === 0) throw new Error('教师答案匹配方式与引用不一致');
  return clone(resolution);
  } catch(error) { error.code = 'HOMEWORK_MATCH_DATA'; throw error; }
}

/** Caller owns the one shared scheduler slot for matching and grading together. */
export function createHomeworkLibraryPipeline({ store, answerStore, match, grade }) {
  return async options => {
    const { signal, onProgress } = options;
    signal?.throwIfAborted();
    let current = store.getJob(options.id);
    if (current.status !== 'running') throw new Error('批改任务已停止');
    if (current.answerSource === 'auto' && !current.referenceResolution) {
      onProgress?.('正在从已核对教师答案库查找对应题目');
      let resolution, snapshots;
      try {
        const candidates = homeworkAnswerCandidates(answerStore);
        resolution = validateHomeworkMatchResolution(await match({ ...options, note: [options.checkin?.source, options.note].filter(Boolean).join('\n'), candidates }), candidates);
        snapshots = resolution.matches.length ? selectHomeworkAnswers(answerStore, resolution.matches.map(match => match.problemId), new Map(resolution.matches.map(match => [match.problemId, match.version]))) : [];
        try { resolution = validateGradingReferenceResolution(resolution, snapshots); }catch(error) { error.code='HOMEWORK_MATCH_DATA'; throw error; }
      } catch(error) {
        resolution = lookupFailureResolution(error,signal);
        if(!resolution)throw error;
        snapshots = [];
      }
      signal?.throwIfAborted();
      if (store.getJob(current.id).status !== 'running') throw new Error('批改任务已停止');
      const prepared = await prepareHomeworkReferences({ answerStore, snapshots, jobId: current.id, referencesRoot: store.referencesRoot, signal, crop: store.cropDiagram });
      try {
        signal?.throwIfAborted();
        if (!store.saveReferences(current.id, prepared, resolution)) throw new Error('批改任务已停止');
      } catch (error) { prepared.cleanup(); throw error; }
      current = store.getJob(current.id);
      onProgress?.(resolution.message);
    }
    signal?.throwIfAborted();
    const result = await grade({ ...options, ...store.executionReferences(current.id) });
    signal?.throwIfAborted();
    return current.referenceResolution ? { ...result, referenceResolution: current.referenceResolution } : result;
  };
}
