// Shared with the browser's completeness preview; keep this module browser-safe.
const randomUUID = () => globalThis.crypto.randomUUID();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const limits = { title: 200, source: 1000, questionNumber: 80, grade: 80, commonStem: 50_000, sharedSolution: 50_000, diagramNotes: 10_000 };
const contentKeys = [...Object.keys(limits), 'subquestions', 'expectedSubquestionLabels', 'knowledgePoints', 'warnings', 'regions'];
const string = { type: 'string' };
const strings = { type: 'array', items: string };
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const coordinate = { type: 'number', minimum: 0, maximum: 1 };

export const answerExtractionSchema = object({
  problems: { type: 'array', items: object({
    title: string, source: string, questionNumber: string, grade: string,
    commonStem: string, sharedSolution: string, diagramNotes: string,
    subquestions: { type: 'array', items: object({ label: string, prompt: string, answer: string, solution: string }) },
    expectedSubquestionLabels: strings, knowledgePoints: strings, warnings: strings,
    regions: { type: 'array', items: object({
      pageIndex: { type: 'integer', minimum: 0, maximum: 19 },
      kind: { type: 'string', enum: ['stem', 'diagram', 'solution'] },
      subquestionLabel: string, x: coordinate, y: coordinate, w: coordinate, h: coordinate,
    }) },
  }) },
  warnings: strings,
});

function fail(location, message = '格式无效') { throw new Error(`答案内容${message}：${location}`); }
function exactObject(value, keys, location) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(location);
  const own = Object.keys(value);
  if (own.some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(value, key))) fail(location, '字段不完整或包含未知字段');
}
function text(value, maximum, location, nonempty = false) {
  if (typeof value !== 'string' || value.length > maximum || value.includes('\0') || nonempty && !value.trim()) fail(location, '文字无效或过长');
  return value;
}
function array(value, maximum, location) {
  if (!Array.isArray(value) || value.length > maximum) fail(location, '列表无效或过长');
  return value;
}
function textList(value, maximumCount, maximumLength, location, unique = false) {
  const result = array(value, maximumCount, location).map((entry, index) => text(entry, maximumLength, `${location}[${index}]`, true));
  if (unique && new Set(result).size !== result.length) fail(location, '包含重复标记');
  return result;
}

/**
 * Ignore only harmless template notices; keep uncertainty about mathematical content.
 * @param {string[]} warnings
 * @returns {string[]}
 */
export function filterAnswerWarnings(warnings) {
  return warnings.filter(warning => {
    if (typeof warning !== 'string') return true;
    const value = warning.normalize('NFKC');
    if (!/乐读|让我快乐读书|页眉|页脚|水印|品牌|口号|标语|模板头|机构标识|logo|版权|广告|页码/iu.test(value)) return true;
    // A template may obstruct real content. Never discard such a warning, or a
    // mixed notice that also reports a missing/uncertain answer or source link.
    if (/遮挡|盖住|覆盖|截断|缺失|遗漏|漏题|漏问|漏字|模糊|无法|不能|不清|难以|辨认|辨识|不确定|不完整|核对|核实|裁切|裁剪|缺页|缺答案|缺图|矛盾|归属|关联不明|还是|歧义|存疑|疑似|未能/iu.test(value)) return true;
    // Inspect the original text, including quoted parts: a warning may quote a
    // formula that was omitted alongside a harmless header notice.
    if (/[=<>≤≥≠±∠△√∥]|\\(?:frac|sqrt|angle|triangle|begin|[()[\]])|(?<![A-Za-z])[A-Z]{1,3}(?![A-Za-z])/u.test(value)) return true;
    const body = value
      .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|'[^'\n]*'|‘[^’]*’/gu, '')
      .replace(/(?:与|不属于|不涉及)(?:本)?(?:题目|题干|答案|解答)(?:内容)?(?:无关)?|非题目内容|不影响(?:题干|题目|答案|解答|阅读|识别)/gu, '');
    if (/题干|题问|小问|答案|解答|公式|式子|符号|条件|图形|证明|计算|数值|正负|指数|上下标|字母|点名|单位|分母|分数|结论|步骤|来源|题号/gu.test(body)) return true;
    const ignored = /忽略|略去|未转录|不转录|未提取|不提取|未录入|不录入|未收录|不收录|无意义|非题目|无关/gu.test(value);
    return !ignored;
  });
}
function uuid(value, location, used) {
  if (typeof value !== 'string' || !UUID.test(value) || used.has(value.toLowerCase())) fail(location, '编号无效或重复');
  used.add(value.toLowerCase());
  return value;
}
function suppliedPages(pages) {
  const list = array(pages, 20, '原稿页');
  if (!list.length) fail('原稿页', '缺少');
  const ids = new Set(), documents = new Set();
  for (const page of list) {
    if (!page || typeof page !== 'object') fail('原稿页');
    const id = text(page.id, 100, '原稿页编号', true);
    if (ids.has(id)) fail('原稿页编号', '重复');
    ids.add(id);
    if (page.documentId !== undefined) documents.add(text(page.documentId, 100, '原稿文档编号', true));
  }
  if (documents.size > 1) fail('原稿页', '不能跨文档引用');
  return ids;
}
function geometry(region, location) {
  for (const key of ['x', 'y', 'w', 'h']) {
    if (typeof region[key] !== 'number' || !Number.isFinite(region[key]) || region[key] < 0 || region[key] > 1) fail(`${location}.${key}`, '区域坐标无效');
  }
  if (region.w <= 0 || region.h <= 0 || region.x + region.w > 1.000001 || region.y + region.h > 1.000001) fail(location, '区域超出原稿页');
  return { x: region.x, y: region.y, w: region.w, h: region.h };
}

/** Validate an editable draft without generating new IDs or changing source text. */
export function validateAnswerContent(content, pages) {
  const pageIds = suppliedPages(pages);
  exactObject(content, contentKeys, '题目');
  const result = Object.fromEntries(Object.entries(limits).map(([key, limit]) => [key, text(content[key], limit, key)]));
  const usedIds = new Set(), labels = new Set();
  result.subquestions = array(content.subquestions, 100, '小问').map((subquestion, index) => {
    const location = `小问[${index}]`;
    exactObject(subquestion, ['id', 'label', 'prompt', 'answer', 'solution'], location);
    const label = text(subquestion.label, 80, `${location}.label`);
    if (labels.has(label)) fail(location, '小问标记重复');
    labels.add(label);
    return {
      id: uuid(subquestion.id, `${location}.id`, usedIds), label,
      prompt: text(subquestion.prompt, 30_000, `${location}.prompt`),
      answer: text(subquestion.answer, 20_000, `${location}.answer`),
      solution: text(subquestion.solution, 50_000, `${location}.solution`),
    };
  });
  result.expectedSubquestionLabels = textList(content.expectedSubquestionLabels, 100, 80, '独立观察的小问标记', true);
  result.knowledgePoints = textList(content.knowledgePoints, 30, 80, '知识点');
  result.warnings = filterAnswerWarnings(textList(content.warnings, 200, 2000, '待核对事项'));
  const subquestionIds = new Set(result.subquestions.map(subquestion => subquestion.id));
  result.regions = array(content.regions, 400, '原稿区域').map((region, index) => {
    const location = `原稿区域[${index}]`;
    exactObject(region, ['id', 'pageId', 'kind', 'subquestionId', 'x', 'y', 'w', 'h'], location);
    const id = uuid(region.id, `${location}.id`, usedIds);
    const pageId = text(region.pageId, 100, `${location}.pageId`, true);
    if (!pageIds.has(pageId)) fail(location, '引用了当前文档以外的原稿页');
    if (!['stem', 'diagram', 'solution'].includes(region.kind)) fail(`${location}.kind`);
    const subquestionId = text(region.subquestionId, 100, `${location}.subquestionId`);
    if (subquestionId && !subquestionIds.has(subquestionId)) fail(location, '引用了不存在的小问');
    return { id, pageId, kind: region.kind, subquestionId, ...geometry(region, location) };
  });
  if (JSON.stringify(result).length > 1_000_000) fail('题目', '总文字过长');
  return result;
}

/** Incomplete drafts stay editable; only human confirmation should use this check. */
export function inspectAnswerCompleteness(content) {
  const issues = [];
  const hasText = value => typeof value === 'string' && Boolean(value.trim());
  const subquestions = Array.isArray(content?.subquestions) ? content.subquestions : [];
  if (!hasText(content?.title)) issues.push('题目名称为空，请填写便于检索的名称');
  if (!hasText(content?.commonStem) && !subquestions.some(subquestion => hasText(subquestion?.prompt))) issues.push('题干为空，请补充完整题干或小问题问');
  if (!hasText(content?.sharedSolution) && !subquestions.some(subquestion => hasText(subquestion?.answer) || hasText(subquestion?.solution))) issues.push('参考答案和解答过程均为空');
  const labels = new Set(subquestions.map(subquestion => subquestion?.label));
  for (const label of content?.expectedSubquestionLabels || []) {
    if (!labels.has(label)) issues.push(`缺少独立观察到的小问 ${label}`);
  }
  for (const subquestion of subquestions) {
    if (hasText(subquestion.label)) {
      if (!hasText(subquestion.prompt)) issues.push(`小问 ${subquestion.label} 的题问为空`);
      if (!hasText(subquestion.answer) && !hasText(subquestion.solution)) issues.push(`小问 ${subquestion.label} 的参考答案和解答过程均为空`);
    } else if (!hasText(subquestion.answer) && !hasText(subquestion.solution) && !hasText(content?.sharedSolution)) {
      issues.push('无编号题目的参考答案和解答过程均为空');
    }
  }
  if (Array.isArray(content?.warnings) && filterAnswerWarnings(content.warnings).length) issues.push('仍有待核对事项，请逐项核实并处理后再确认');
  return { blocking: issues.length > 0, issues };
}

/** Map AI page indices and exact labels into durable local IDs, preserving content warnings. */
export function normalizeAnswerExtraction(raw, pages) {
  suppliedPages(pages);
  exactObject(raw, ['problems', 'warnings'], '提取结果');
  const globalWarnings = textList(raw.warnings, 100, 2000, '文档待核对事项');
  const problems = array(raw.problems, 100, '提取题目');
  if (!problems.length) throw new Error('未识别到题目，请调整原稿或手动整理');
  return problems.map((problem, index) => {
    exactObject(problem, contentKeys, `提取题目[${index}]`);
    const labelIds = new Map();
    const subquestions = array(problem.subquestions, 100, '提取小问').map((subquestion, subIndex) => {
      exactObject(subquestion, ['label', 'prompt', 'answer', 'solution'], `提取小问[${subIndex}]`);
      const label = text(subquestion.label, 80, '小问标记');
      if (labelIds.has(label)) fail('小问标记', '重复');
      const id = randomUUID(); labelIds.set(label, id);
      return { id, label, prompt: subquestion.prompt, answer: subquestion.answer, solution: subquestion.solution };
    });
    const regions = array(problem.regions, 400, '提取区域').map((region, regionIndex) => {
      const location = `提取区域[${regionIndex}]`;
      exactObject(region, ['pageIndex', 'kind', 'subquestionLabel', 'x', 'y', 'w', 'h'], location);
      if (!Number.isInteger(region.pageIndex) || region.pageIndex < 0 || !pages[region.pageIndex]) fail(location, '原稿页索引无效');
      const label = text(region.subquestionLabel, 80, `${location}.subquestionLabel`);
      if (label && !labelIds.has(label)) fail(location, '小问标记无法与原稿精确对应');
      return { id: randomUUID(), pageId: pages[region.pageIndex].id, kind: region.kind, subquestionId: label ? labelIds.get(label) : '', ...geometry(region, location) };
    });
    const warnings = [...globalWarnings, ...textList(problem.warnings, 100, 2000, '题目待核对事项')];
    return validateAnswerContent({ ...problem, subquestions, regions, warnings }, pages);
  });
}
