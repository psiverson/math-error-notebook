// Pure data helpers shared by matching tests and the server. No model or file access.
import { inspectAnswerCompleteness } from './answer-library-content.mjs';

export const MAX_MATCHED_HOMEWORK_PROBLEMS = 5;
export const MAX_HOMEWORK_MATCH_CANDIDATES = 6;
export const MAX_HOMEWORK_MATCH_PAYLOAD = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const string = { type: 'string' };
const strings = { type: 'array', items: string };
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export const homeworkQuestionExtractionSchema = object({
  observedProblemCount: { type: 'integer', minimum: 0, maximum: 1000 },
  countCertain: { type: 'boolean' },
  problems: { type: 'array', items: object({
    source: string, sourceCertain: { type: 'boolean' },
    questionNumber: string, questionNumberCertain: { type: 'boolean' },
    commonStem: string,
    subquestions: { type: 'array', items: object({ label: string, prompt: string }) },
    expectedSubquestionLabels: strings, complete: { type: 'boolean' }, uncertainties: strings,
  }) },
  uncertainties: strings,
});

export const homeworkQuestionVerificationSchema = object({
  recognitionConfirmed: { type: 'boolean' },
  decisions: { type: 'array', items: object({
    problemId: string, version: { type: 'integer', minimum: 1 },
    verdict: { type: 'string', enum: ['match', 'no_match', 'uncertain'] },
    sourceRelation: { type: 'string', enum: ['same', 'unknown', 'conflict'] },
    allConditionsMatch: { type: 'boolean' }, allSubquestionsMatch: { type: 'boolean' },
    photoComplete: { type: 'boolean' }, evidence: string, uncertainties: strings,
  }) },
});

export const homeworkPhotoVerificationSchema = object({
  ...homeworkQuestionVerificationSchema.properties,
  question: homeworkQuestionExtractionSchema.properties.problems.items,
});

function fail(message = '自动查库结果格式无效') { const error = new Error(message); error.code = 'HOMEWORK_MATCH_DATA'; throw error; }
/** Optional lookup data may fail without blocking independent grading. */
export function lookupFailureResolution(error, signal) {
  signal?.throwIfAborted();
  if (error?.name === 'AbortError') throw error;
  if (!['HOMEWORK_MATCH_DATA','HOMEWORK_MATCH_REFERENCE','HOMEWORK_MATCH_LIBRARY','MODEL_OUTPUT_DATA'].includes(error?.code)) return undefined;
  return {mode:'model',message:'自动查库结果未通过校验，改由所选模型独立批改',matches:[],queries:[],unmatched:['查库结果不可靠，未使用库内参考答案']};
}
function exact(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(value, key))) fail();
}
function text(value, maximum = 12_000) {
  if (typeof value !== 'string' || value.length > maximum || value.includes('\0')) fail();
  return value;
}
function list(value, maximum, mapper) {
  if (!Array.isArray(value) || value.length > maximum) fail();
  return value.map(mapper);
}
function boolean(value) { if (typeof value !== 'boolean') fail(); return value; }
function labels(value) {
  const clean = list(value, 100, entry => text(entry, 80));
  if (clean.some(entry => !entry.trim()) || new Set(clean.map(normalizeLabel)).size !== clean.length) fail();
  return clean;
}
export function normalizeLabel(value) { return value.normalize('NFC').replace(/[\uFF01-\uFF5E]/g,character=>String.fromCharCode(character.charCodeAt(0)-0xFEE0)).replace(/\s/g, '').replace(/^\(|\)$/g, ''); }

export function normalizeHomeworkQuestions(raw) {
  exact(raw, Object.keys(homeworkQuestionExtractionSchema.properties));
  if (!Number.isInteger(raw.observedProblemCount) || raw.observedProblemCount < 0 || raw.observedProblemCount > 1000) fail();
  if (raw.observedProblemCount > MAX_MATCHED_HOMEWORK_PROBLEMS || Array.isArray(raw.problems) && raw.problems.length > MAX_MATCHED_HOMEWORK_PROBLEMS) {
    const error = new Error('照片中超过5道完整大题，请缩小批改范围后再提交'); error.code = 'HOMEWORK_MATCH_SCOPE'; throw error;
  }
  const problems = list(raw.problems, MAX_MATCHED_HOMEWORK_PROBLEMS, problem => {
    exact(problem, Object.keys(homeworkQuestionExtractionSchema.properties.problems.items.properties));
    const subquestions = list(problem.subquestions, 100, part => {
      exact(part, ['label', 'prompt']); return { label: text(part.label, 80), prompt: text(part.prompt, 8000) };
    });
    if (new Set(subquestions.map(part => normalizeLabel(part.label))).size !== subquestions.length) fail();
    return {
      source: text(problem.source, 1000), sourceCertain: boolean(problem.sourceCertain),
      questionNumber: text(problem.questionNumber, 80), questionNumberCertain: boolean(problem.questionNumberCertain),
      commonStem: text(problem.commonStem), subquestions,
      expectedSubquestionLabels: labels(problem.expectedSubquestionLabels), complete: boolean(problem.complete),
      uncertainties: list(problem.uncertainties, 50, entry => text(entry, 1000)),
    };
  });
  if (boolean(raw.countCertain) && raw.observedProblemCount !== problems.length) fail();
  if (JSON.stringify(problems).length > MAX_HOMEWORK_MATCH_PAYLOAD) fail('照片原题文字过多，请缩小批改范围');
  return { observedProblemCount: raw.observedProblemCount, countCertain: raw.countCertain, problems, uncertainties: list(raw.uncertainties, 50, entry => text(entry, 1000)) };
}

export function isReliableHomeworkQuestion(problem) {
  // Source and printed numbers only rank candidates; content completeness is independent.
  if (!problem.complete || problem.uncertainties.length || !problem.subquestions.length) return false;
  if (!problem.commonStem.trim() && !problem.subquestions.some(part => part.prompt.trim())) return false;
  const expected = problem.expectedSubquestionLabels.map(normalizeLabel);
  const actual = problem.subquestions.map(part => normalizeLabel(part.label));
  if (!expected.length) return actual.length === 1 && !actual[0];
  return expected.length === actual.length && expected.every((label, index) => label === actual[index])
    && problem.subquestions.every(part => part.prompt.trim());
}

/** Strip answers and solutions before either ranking or serializing model candidates. */
export function homeworkMatchCandidates(candidates) {
  if (!Array.isArray(candidates)) fail('教师答案库候选资料无效');
  const seen = new Set(), result = [];
  for (const problem of candidates) {
    try {
    if (!problem || typeof problem !== 'object') fail('教师答案库候选资料无效');
    if (problem.reviewStatus !== 'verified') continue;
    if (typeof problem.id !== 'string' || !UUID.test(problem.id) || typeof problem.documentId !== 'string' || !UUID.test(problem.documentId)
      || !Number.isInteger(problem.version) || problem.version < 1 || seen.has(problem.id.toLowerCase())) fail('教师答案库候选编号或版本无效');
    if (!Array.isArray(problem.subquestions) || !Array.isArray(problem.expectedSubquestionLabels)
      || !Array.isArray(problem.warnings) || !Array.isArray(problem.regions)) fail('教师答案库候选资料无效');
    if (inspectAnswerCompleteness(problem).blocking) continue;
    const candidate = {
    problemId: problem.id, documentId: problem.documentId, version: problem.version,
    source: text(problem.source, 1000), questionNumber: text(problem.questionNumber, 80),
    commonStem: text(problem.commonStem, 50_000),
    subquestions: list(problem.subquestions, 100, part => ({ label: text(part.label, 80), prompt: text(part.prompt, 30_000) })),
    expectedSubquestionLabels: labels(problem.expectedSubquestionLabels),
    };
    seen.add(problem.id.toLowerCase()); result.push(candidate);
    } catch {
      // One unusable record must not invalidate every other verified answer.
      // Never guess/fix its math or send it as a grading reference.
    }
  }
  return result;
}

// Normalize typography only; never simplify formulas or erase signs/inequalities/case.
function normalizeFractions(value) {
  const group = part => /^(?:[A-Za-z]+|\d+(?:\.\d+)?)$/.test(part.trim()) ? part.trim() : `(${part.trim()})`;
  for (let pass = 0; pass < 16; pass++) {
    const next = value.replace(/\\(?:frac|dfrac|tfrac)\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (_, numerator, denominator) => `${group(numerator)}/${group(denominator)}`);
    if (next === value) break;
    value = next;
  }
  return value;
}
export function normalizeHomeworkText(value) {
  return normalizeFractions(value).normalize('NFC').replace(/[\uFF01-\uFF5E]/g,character=>String.fromCharCode(character.charCodeAt(0)-0xFEE0)).replace(/[−–]/g, '-').replace(/\\(?:left|right)\b/g, '')
    .replace(/\$\$([\s\S]*?)\$\$/g,'$1').replace(/\$([^$\n]+)\$/g,'$1')
    .replace(/\\(?:leq|le)\b/g, '≤').replace(/\\(?:geq|ge)\b/g, '≥').replace(/\\(?:neq|ne)\b/g, '≠')
    .replace(/\\(?:mathrm|mathit|mathsf|text|operatorname)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\(?:triangle|vartriangle)\b/g, '△')
    .replace(/\\angle\b/g, '∠').replace(/\\(?:backsim|sim|thicksim)\b/g, '∼').replace(/[∽～]/g, '∼')
    .replace(/\^\s*(?:\{\s*\\circ\s*\}|\\circ\b|\{\s*°\s*\}|°)/g, '°')
    .replace(/\\(?:tan|sin|cos|cot|log|ln)\b/g, command => command.slice(1))
    .replace(/\\(?:dfrac|tfrac)\b/g, '\\frac')
    .replace(/\\parallel\b/g, '∥').replace(/\\perp\b/g, '⊥').replace(/\\(?:\(|\)|\[|\])/g, '')
    .replace(/\\[,;! ]/g, '').replace(/[\s，,。；;：:、]/g, '');
}
function promptContent(value) {
  // Only remove visible list prefixes, never angle indices/exponents within a formula.
  return value.replace(/(^|\n)\s*[①-⑳](?=\s|[\u3400-\u9fff])\s*/g, '$1');
}
function problemBody(problem) { return `${problem.commonStem}\n${problem.subquestions.map(part => promptContent(part.prompt)).join('\n')}`; }
export function homeworkCandidateIdentity(problem) {
  return JSON.stringify([normalizeHomeworkText(problem.commonStem),problem.subquestions.map(part=>[normalizeLabel(part.label),normalizeHomeworkText(part.prompt)])]);
}
function ngrams(value) {
  const clean = normalizeHomeworkText(value), result = new Set();
  for (let index = 0; index < clean.length - 1; index++) result.add(clean.slice(index, index + 2));
  return result;
}
function similarity(left, right) {
  const a = ngrams(left), b = ngrams(right);
  if (!a.size || !b.size) return normalizeHomeworkText(left) === normalizeHomeworkText(right) ? 1 : 0;
  let overlap = 0; for (const entry of a) if (b.has(entry)) overlap++;
  return Math.min(overlap / a.size, overlap / b.size);
}
const districts = ['黄浦', '徐汇', '长宁', '静安', '普陀', '虹口', '杨浦', '闵行', '宝山', '嘉定', '浦东', '金山', '松江', '青浦', '奉贤', '崇明'];
function sourceIdentity(source) {
  const value = source.normalize('NFKC');
  return [new Set(value.match(/(?:19|20)\d{2}/g) || []), new Set(districts.filter(name => value.includes(name))), new Set(value.match(/一模|二模|三模|中考|高考|期中|期末/g) || [])];
}
export function homeworkSourcesConflict(left, right) {
  if (!left.trim() || !right.trim()) return false;
  const a = sourceIdentity(left), b = sourceIdentity(right);
  return a.some((set, index) => set.size && b[index].size && ![...set].some(entry => b[index].has(entry)));
}
function mathFingerprint(value) {
  const clean = normalizeHomeworkText(value).replace(/[{}]/g, '');
  // Repeating a parent condition in extracted children does not change the question.
  const numbers = [...new Set((clean.match(/[+-]?(?:\d+(?:\.\d+)?|\.\d+)/g) || []).map(number => number.replace(/^\+/, '')))].sort();
  const relations = [...new Set(clean.match(/[=<>≤≥≠∥⊥]/g) || [])].sort();
  return JSON.stringify([numbers, relations]);
}
function mathAnchors(value) {
  const clean = normalizeHomeworkText(value);
  return JSON.stringify([...new Set(clean.match(/[A-Za-z]+|[+\-^∼]/g) || [])].sort());
}
function mathBindings(value) {
  // Keep which value/relation belongs to which variable, not only a bag of numbers.
  // Chinese prose separates formula fragments; identical repeated parent conditions collapse.
  const content = value.replace(/\$\$([\s\S]*?)\$\$/g,'$1').replace(/\$([^$\n]+)\$/g,'$1');
  const fragments = content.split(/[\u3400-\u9fff，,。；;：:\n]/).map(normalizeHomeworkText)
    .filter(fragment => /[=<>≤≥≠∥⊥∼]/.test(fragment));
  return JSON.stringify([...new Set(fragments)].sort());
}
function questionTargets(problem) {
  const clauses = problem.subquestions.flatMap(part => promptContent(part.prompt).split(/[\n，,。；;：:]/)).map(value => value.trim()).filter(Boolean);
  const targets = clauses.filter(value => /求证|证明|求|计算|化简|解方程|解不等式|写出|确定|判断|说明|画出/.test(value));
  return targets.length ? targets : problem.subquestions.map(part => promptContent(part.prompt));
}
function taskKinds(problem) {
  const text = questionTargets(problem).join('\n');
  return JSON.stringify(['求证|证明','取值范围|定义域','解析式|函数表达式|函数关系式','坐标','周长','面积','体积','概率'].filter(pattern=>new RegExp(pattern).test(text)));
}
function targetCoverage(target, body) {
  const a = ngrams(target.replace(/证明/g, '求证')), b = ngrams(body.replace(/证明/g, '求证'));
  if (!a.size) return Number(normalizeHomeworkText(body).includes(normalizeHomeworkText(target)));
  let count = 0; for (const entry of a) if (b.has(entry)) count++;
  return count / a.size;
}
function allTargetsCovered(query, candidate) {
  const queryBody = problemBody(query), candidateBody = problemBody(candidate);
  return taskKinds(query) === taskKinds(candidate)
    && questionTargets(query).every(target => targetCoverage(target, candidateBody) >= 0.8)
    && questionTargets(candidate).every(target => targetCoverage(target, queryBody) >= 0.8);
}
export function homeworkCandidateCompatible(query, candidate) {
  // Exam/source and printed numbers are ranking hints, never content identity gates.
  // Parent/child arrays are an editing choice, not the identity of printed questions.
  // An explicit discrepancy is a rejection, never a high-confidence paraphrase.
  if (normalizeHomeworkText(problemBody(query)) === normalizeHomeworkText(problemBody(candidate))) return true;
  if (mathFingerprint(problemBody(query)) !== mathFingerprint(problemBody(candidate))) return false;
  if (mathAnchors(problemBody(query)) !== mathAnchors(problemBody(candidate))) return false;
  if (mathBindings(problemBody(query)) !== mathBindings(problemBody(candidate))) return false;
  return true;
}

/** Scan the full local library. Only a bounded shortlist of complete stems leaves this process. */
export function retrieveHomeworkCandidates(query, candidates) {
  const ranked = [];
  for (const candidate of candidates) {
    // Retrieval must tolerate OCR errors. Confirmation, below, owns mathematical checks.
    const bodySimilarity = similarity(problemBody(query), problemBody(candidate));
    if (bodySimilarity < 0.45 || normalizeHomeworkText(problemBody(query)).length < 8) continue;
    const left = sourceIdentity(query.source), right = sourceIdentity(candidate.source);
    const sourceScore = left.reduce((score, tokens, index) => score + (tokens.size && right[index].size && [...tokens].some(token=>right[index].has(token)) ? 0.04 : 0), 0);
    const numberScore = query.questionNumber && query.questionNumber === candidate.questionNumber ? 0.02 : 0;
    ranked.push({ candidate, score: bodySimilarity + sourceScore + numberScore });
  }
  ranked.sort((a, b) => b.score - a.score || a.candidate.problemId.localeCompare(b.candidate.problemId));
  // Identical complete content can be reused regardless of source/printed number.
  // Keep the best-ranked verified copy, preserving its own answer version.
  const identities = new Set();
  const distinct = ranked.filter(entry=>{const identity=homeworkCandidateIdentity(entry.candidate);if(identities.has(identity))return false;identities.add(identity);return true;});
  // A bound must not hide equivalent alternatives and turn an ambiguous match into a unique one.
  if (distinct.length > MAX_HOMEWORK_MATCH_CANDIDATES && distinct[MAX_HOMEWORK_MATCH_CANDIDATES].score >= distinct[0].score - 0.08) {
    return { candidates: [], reason: '多个答案库题目过于相近，无法可靠确定来源' };
  }
  const selected = distinct.slice(0, MAX_HOMEWORK_MATCH_CANDIDATES).map(entry => entry.candidate);
  if (selected.some(candidate => JSON.stringify(candidate).length > MAX_HOMEWORK_MATCH_PAYLOAD - JSON.stringify(query).length - 2000)) {
    return { candidates: [], reason: '候选完整题干超出核实范围，交由模型独立批改' };
  }
  return { candidates: selected, reason: selected.length ? '' : '答案库未找到完整题干和数学条件相符的候选题目' };
}

export function verifyHomeworkDecisions(raw, query, candidates) {
  exact(raw, Object.keys(homeworkQuestionVerificationSchema.properties)); boolean(raw.recognitionConfirmed);
  const known = new Map(candidates.map(candidate => [candidate.problemId, candidate])), seen = new Set();
  const decisions = list(raw.decisions, MAX_HOMEWORK_MATCH_CANDIDATES, decision => {
    exact(decision, Object.keys(homeworkQuestionVerificationSchema.properties.decisions.items.properties));
    if (!known.has(decision.problemId) || seen.has(decision.problemId) || decision.version !== known.get(decision.problemId).version) fail();
    seen.add(decision.problemId);
    if (!['match', 'no_match', 'uncertain'].includes(decision.verdict) || !['same', 'unknown', 'conflict'].includes(decision.sourceRelation)) fail();
    for (const key of ['allConditionsMatch', 'allSubquestionsMatch', 'photoComplete']) boolean(decision[key]);
    text(decision.evidence, 2000); list(decision.uncertainties, 50, entry => text(entry, 1000));
    return decision;
  });
  if (seen.size !== known.size) fail();
  if (!raw.recognitionConfirmed) return [];
  return decisions.filter(decision => {
    const candidate = known.get(decision.problemId);
    return decision.verdict === 'match'
      && decision.allConditionsMatch && decision.allSubquestionsMatch && decision.photoComplete
      && decision.evidence.trim() && !decision.uncertainties.length
      && homeworkCandidateCompatible(query, candidate)
      && mathAnchors(problemBody(query)) === mathAnchors(problemBody(candidate))
      && similarity(problemBody(query), problemBody(candidate)) >= 0.8
      && allTargetsCovered(query, candidate);
  }).map(decision => known.get(decision.problemId));
}

export function verifyHomeworkPhotoDecisions(raw, initialQuery, candidates) {
  exact(raw, Object.keys(homeworkPhotoVerificationSchema.properties));
  const question = normalizeHomeworkQuestions({ observedProblemCount:1, countCertain:true, uncertainties:[], problems:[raw.question] }).problems[0];
  // Re-reading must remain associated with the same original problem, not another on the page.
  if (!isReliableHomeworkQuestion(question) || similarity(problemBody(initialQuery), problemBody(question)) < 0.45) return { question, matches:[] };
  const matches = verifyHomeworkDecisions({recognitionConfirmed:raw.recognitionConfirmed, decisions:raw.decisions}, question, candidates);
  return { question, matches };
}

export function homeworkMatchDisplayText(value, maximum = 140) {
  return value.replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\s，；。]+|\/(?:Users|home|tmp|var|mnt)\/[^\s，；。]+/g, '[路径已省略]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, maximum);
}

/** Evidence is built from trusted match checks, not model-generated prose or hidden reasoning. */
export function homeworkMatchEvidence(query, candidate) {
  const source = `按完整题干核实库题（${homeworkMatchDisplayText(candidate.source || '来源未注明', 100)}）；来源与题号仅作为检索线索`;
  const stem = homeworkMatchDisplayText(query.commonStem || query.subquestions[0].prompt, 180);
  const labels = query.subquestions.map(part => part.label || '整题').join('、');
  return `${source}；题干“${stem}${(query.commonStem || query.subquestions[0].prompt).length > 180 ? '…' : ''}”的数学条件及全部小问${homeworkMatchDisplayText(labels, 100)}已逐项核实一致。`;
}
