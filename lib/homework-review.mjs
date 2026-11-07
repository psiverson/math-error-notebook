import { summarizeGradingQuestions } from './homework-grading.mjs';

export function reviewHomeworkResult(result, { questionLabel, outcome, reason }) {
  if (typeof questionLabel !== 'string' || !['正确', '错误', '待核对', '未作答'].includes(outcome)
    || typeof reason !== 'string' || reason.length > 3000) throw new Error('小问修正参数无效');
  if (['错误', '待核对'].includes(outcome) && !reason.trim()) throw new Error('请填写具体错因或待核对原因');
  if (!result?.grading?.questions.some(question => question.questionLabel === questionLabel)) throw new Error('批改小问不存在');
  const updated = structuredClone(result);
  updated.originalGrading ??= structuredClone(result.grading);
  const question = updated.grading.questions.find(item => item.questionLabel === questionLabel);
  const unanswered = outcome === '未作答';
  const uncertain = outcome === '待核对';
  const different = question.methodComparison === 'different';
  question.status = unanswered ? 'unanswered' : uncertain ? 'needs_review' : `${outcome === '正确' ? 'correct' : 'incorrect'}_${different ? 'different' : 'same'}`;
  question.statusLabel = outcome;
  question.submissionStatus = unanswered ? 'unanswered' : uncertain ? 'uncertain' : 'answered';
  question.answerComparison = unanswered ? 'not_compared' : uncertain ? 'uncertain' : outcome === '正确' ? 'correct' : 'incorrect';
  question.methodComparison = unanswered ? 'not_compared' : uncertain ? 'uncertain' : different ? 'different' : 'same';
  question.methodValidity = unanswered ? 'not_compared' : uncertain || outcome === '错误' ? 'uncertain' : 'valid';
  question.answerReason = unanswered ? '' : reason.trim() || '人工核对正确';
  question.methodReason = '';
  question.correction = '';
  question.processWarning = false;
  question.uncertainReadings = uncertain ? [reason.trim()] : [];
  question.reviewedAt = new Date().toISOString();
  updated.grading.summary = summarizeGradingQuestions(updated.grading.questions);
  updated.reviews = [...(updated.reviews || []), { questionLabel, outcome, reason: reason.trim(), reviewedAt: question.reviewedAt }];
  return updated;
}
