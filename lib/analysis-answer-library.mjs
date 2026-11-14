import path from 'node:path';
import { homeworkAnswerCandidates, selectHomeworkAnswers, prepareHomeworkReferences, validateHomeworkMatchResolution } from './homework-answer-library.mjs';
import { validateGradingReferenceResolution } from './homework-grading.mjs';
import { lookupFailureResolution } from './homework-answer-match.mjs';

// The analysis stage can scope itself to one 大题 from the note, so a photo
// holding more questions than the library lookup allows is not fatal here.
const TARGET_QUESTION_PATTERN = /第\s*[\d０-９一二三四五六七八九十百零]+\s*题/;

export function scopesToSingleQuestion(note) {
  return typeof note === 'string' && TARGET_QUESTION_PATTERN.test(note);
}

function scopeFallback() {
  return {
    mode: 'model',
    message: '照片中超过5道完整大题，已跳过教师答案库自动匹配，按补充说明由所选模型独立分析',
    matches: [],
    queries: [],
    unmatched: ['照片中超过5道完整大题，未使用库内参考答案'],
  };
}

/** One scheduler slot covers lookup and analysis; saved references never replace human edits. */
export function createLibraryAnalysis({ answerStore, match, analyze, referencesRoot, crop = undefined }) {
  return async options => {
    const { signal, onProgress = () => {} } = options;
    signal?.throwIfAborted();
    onProgress('正在优先查找已核对的老师答案，随后分析原始作答');
    let checked, snapshots;
    try {
    const candidates = homeworkAnswerCandidates(answerStore);
    const resolution = validateHomeworkMatchResolution(await match({ studentImages: options.images, candidates, provider: options.provider, model: options.model, effort: options.effort, note: options.note, signal, onProgress }), candidates);
    signal?.throwIfAborted();
    snapshots = resolution.matches.length ? selectHomeworkAnswers(answerStore, resolution.matches.map(entry => entry.problemId), new Map(resolution.matches.map(entry => [entry.problemId, entry.version]))) : [];
    try { checked = validateGradingReferenceResolution(resolution, snapshots); }catch(error) { error.code='HOMEWORK_MATCH_DATA'; throw error; }
    }catch(error) {
      checked = lookupFailureResolution(error,signal);
      if(!checked && error?.code === 'HOMEWORK_MATCH_SCOPE') {
        // The note already names the target, so the analysis can continue on its own.
        if(scopesToSingleQuestion(options.note)) checked = scopeFallback();
        else {
          const scope = new Error('照片中超过5道完整大题，请在补充说明中指定只分析哪一道（如“只分析第8题”）');
          scope.code = 'HOMEWORK_MATCH_SCOPE';
          throw scope;
        }
      }
      if(!checked)throw error;
      snapshots = [];
    }
    const prepared = await prepareHomeworkReferences({ answerStore, snapshots, jobId: options.jobId, referencesRoot, signal, crop });
    try {
      signal?.throwIfAborted();
      onProgress(checked.message.replaceAll('批改', '分析核对'));
      const result = await analyze({ ...options, teacherAnswers: prepared.snapshots, referenceResolution: checked, libraryDiagramImages: prepared.diagrams.map(diagram => ({ path: path.join(referencesRoot, options.jobId, diagram.fileName), problemId: diagram.problemId, pageNumber: diagram.pageNumber })) });
      signal?.throwIfAborted();
      return { ...result, referenceResolution: checked, teacherAnswers: prepared.snapshots };
    } catch (error) { prepared.cleanup(); throw error; }
  };
}
