// Human review is deliberately normalized separately from every model response.
// Copy only supported fields so client payloads cannot persist arbitrary objects.
import { inspectQuestionCompleteness } from './question-completeness.mjs';
function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name}格式无效`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new Error(`${name}格式无效`);
  return value;
}

function text(value, name, maximum, { optional = false, nonempty = false } = {}) {
  if (value === undefined && optional) return '';
  if (typeof value !== 'string' || value.length > maximum || (nonempty && !value.trim())) throw new Error(`${name}须为${nonempty ? '非空' : ''}文字，且不得超过 ${maximum} 字`);
  return value;
}

function list(value, name, maximum, normalize, optional = false) {
  if (value === undefined && optional) return [];
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`${name}须为列表，且不得超过 ${maximum} 项`);
  return value.map((entry, index) => normalize(entry, `${name}第 ${index + 1} 项`));
}

export function normalizeReviewAnalysis(value) {
  const input = object(value, '人工校对分析');
  const analysis = {
    title: text(input.title, '标题', 300, { nonempty: true }),
    recognizedQuestion: text(input.recognizedQuestion, '题干', 20000),
    originalWorkSummary: text(input.originalWorkSummary, '原作答', 20000),
    correctionSummary: text(input.correctionSummary, '订正痕迹', 20000),
    approachGuidance: text(input.approachGuidance, '思路点拨', 10000, { optional: true }),
    correctApproach: text(input.correctApproach, '正确解答', 30000),
    knowledgeExtension: text(input.knowledgeExtension, '考点延伸', 10000, { optional: true }),
    commonMistakeWarning: text(input.commonMistakeWarning, '易错警示', 5000, { optional: true }),
    knowledgePoints: list(input.knowledgePoints, '知识点', 30, (entry, name) => text(entry, name, 200), true),
    uncertainReadings: list(input.uncertainReadings, '待核对文字', 50, (entry, name) => text(entry, name, 2000), true),
    errors: list(input.errors, '错因分析', 50, (entry, name) => {
      const error = object(entry, name);
      if (!['observed', 'needs_confirmation'].includes(error.certainty)) throw new Error(`${name}的确定性无效`);
      return {
        label: text(error.label, `${name}标签`, 100, { nonempty: true }),
        location: text(error.location, `${name}位置`, 5000),
        evidence: text(error.evidence, `${name}证据`, 10000),
        explanation: text(error.explanation, `${name}分析`, 10000),
        advice: text(error.advice, `${name}建议`, 10000),
        certainty: error.certainty,
      };
    }),
    newLabelSuggestions: list(input.newLabelSuggestions, '新标签建议', 30, (entry, name) => {
      const suggestion = object(entry, name);
      return {
        name: text(suggestion.name, `${name}名称`, 40, { nonempty: true }),
        definition: text(suggestion.definition, `${name}定义`, 300),
        evidence: text(suggestion.evidence, `${name}证据`, 5000),
      };
    }, true),
  };
  if (input.knowledgeCategory !== undefined) analysis.knowledgeCategory = text(input.knowledgeCategory, '主知识分类', 100);
  if (input.relatedKnowledgeCategories !== undefined) analysis.relatedKnowledgeCategories = [...new Set(list(input.relatedKnowledgeCategories, '关联知识分类', 30, (entry, name) => text(entry, name, 100)))];
  if (input.sourceSubquestionLabels !== undefined) analysis.sourceSubquestionLabels = [...new Set(list(input.sourceSubquestionLabels, '原图小问编号', 30, (entry, name) => text(entry, name, 80, { nonempty: true })))];
  if (input.subquestionReadingUncertain !== undefined) {
    if (typeof input.subquestionReadingUncertain !== 'boolean') throw new Error('小问识别是否存疑须为布尔值');
    analysis.subquestionReadingUncertain = input.subquestionReadingUncertain;
  }
  return analysis;
}

export function normalizeReview(value) {
  const input = object(value, '人工校对');
  if (!Number.isSafeInteger(input.version) || input.version < 0) throw new Error('校对版本号无效');
  if (input.expectedCount !== null && (!Number.isInteger(input.expectedCount) || input.expectedCount < 0 || input.expectedCount > 30)) throw new Error('小问数量须为空或 0–30 的整数');
  if (typeof input.manuallyVerified !== 'boolean') throw new Error('人工核对状态须为布尔值');
  const analysis = normalizeReviewAnalysis(input.analysis);
  if (input.manuallyVerified && !analysis.recognizedQuestion.trim()) throw new Error('题干为空，不能声明已人工核对完整');
  return { analysis, version: input.version, expectedCount: input.expectedCount, manuallyVerified: input.manuallyVerified };
}

export function stableImageGroup(imageIds) {
  return JSON.stringify([...new Set(imageIds)].sort());
}

/**
 * Validate the actual paper wording, including temporary edits that are never saved.
 * @param {import('./types').Job} job
 * @param {unknown} [suppliedText]
 * @returns {string}
 */
export function validatedPaperQuestion(job, suppliedText = null) {
  if (job.status !== 'completed' || !job.result?.analysis) throw new Error('分析结果不存在，无法组卷');
  const text = suppliedText === null ? job.result.analysis.recognizedQuestion : suppliedText;
  if (typeof text !== 'string' || !text.trim() || text.length > 20000) throw new Error('题干不能为空，且不得超过 20000 字');
  // Human verification refers to the saved wording. Changed paper text needs
  // another completeness check against its saved count and source inventory.
  const completeness = inspectQuestionCompleteness({ ...job.result.analysis, recognizedQuestion: text }, {
    ...job.review,
    manuallyVerified: !!job.review?.manuallyVerified && text.trim() === job.result.analysis.recognizedQuestion.trim(),
  });
  if (completeness.blocking) throw new Error(`题干小问尚未核对完整，暂不能组卷：${completeness.issues.join('；')}`);
  return text.trim();
}
