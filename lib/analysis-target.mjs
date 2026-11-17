const digits = '零一二三四五六七八九';
const numberToken = '(?:\\d{1,3}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])';
const question = `(?:第\\s*)?(${numberToken})\\s*题`;
const numberedQuestion = new RegExp(question, 'gu');
const numberOnly = new RegExp(`^(?:第\\s*)?(${numberToken})(?:\\s*题)?$`, 'u');
const standalone = new RegExp(`^(?:${question}|题号\\s*:?\\s*(${numberToken}))$`, 'u');
const request = /^(?:(?:请|帮我|麻烦|这次|本次|只|仅|重新|单独)\s*)*(?:分析|识别|核对|讲解|查看|看)\s*/u;
const range = new RegExp(`${numberToken}\\s*(?:题\\s*)?(?:、|[-–—~～至到]|和|及|与)\\s*(?:第\\s*)?${numberToken}\\s*题`, 'u');
const printed = new RegExp(`^\\s*(?:第\\s*(${numberToken})\\s*题|(${numberToken})\\s*(?:\\.(?!\\d)|[、:)]))`, 'u');

export function normalizeQuestionNumber(value) {
  const token = String(value ?? '').normalize('NFKC').trim()
    .match(numberOnly)?.[1]?.replace('两', '二');
  if (!token) return null;
  if (/^\d+$/u.test(token)) return Number(token) || null;
  if (!token.includes('十')) return digits.indexOf(token);
  const [tens, units] = token.split('十');
  return (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
}

export function analysisTargetQuestion(note) {
  if (typeof note !== 'string') return null;
  // Lock an explicit single target without turning casual references to other questions into instructions.
  const targets = new Set();
  for (const clause of note.normalize('NFKC').split(/[,。;!?\r\n]+/u)) {
    const text = clause.trim();
    const single = standalone.exec(text);
    if (single) {
      targets.add(normalizeQuestionNumber(single[1] || single[2]));
      continue;
    }
    if (!request.test(text)) continue;
    const scope = text.replace(request, '').split(/忽略|跳过|不(?:要|用)?分析/u, 1)[0];
    if (range.test(scope)) return null;
    for (const match of scope.matchAll(numberedQuestion)) targets.add(normalizeQuestionNumber(match[1]));
  }
  return targets.size === 1 ? [...targets][0] : null;
}

export function printedQuestionNumber(stem) {
  const match = printed.exec(String(stem ?? '').normalize('NFKC'));
  return match ? normalizeQuestionNumber(match[1] || match[2]) : null;
}
