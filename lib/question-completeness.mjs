const circledNumbers = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
const chineseDigits = '零一二三四五六七八九';
const markerPattern = /[（(]\s*([0-9０-９]{1,2}|[一二三四五六七八九十]{1,3})\s*[）)]|[①-⑳]|第\s*([0-9０-９]{1,2}|[一二三四五六七八九十]{1,3})\s*(?:小?问|小题)/gu;
const questionStart = /^(?:求|计算|证明|说明|判断|解|化简|画|作|写|填|选择|回答|探究|比较|若|当|在|设|将|是否|试|请|根据|利用|已知|如|观察|直接|分别|确定|完成|验证)/u;

function numberInLabel(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10));
  const circled = circledNumbers.indexOf(normalized);
  if (normalized.length === 1 && circled >= 0) return circled + 1;
  const token = normalized.match(/^(?:[（(]\s*)?([0-9]{1,2}|[一二三四五六七八九十]{1,3})(?:\s*[）)])?$/u)?.[1]
    || normalized.match(/^第\s*([0-9]{1,2}|[一二三四五六七八九十]{1,3})\s*(?:小?问|小题)$/u)?.[1];
  if (!token) return null;
  let number;
  if (/^\d+$/u.test(token)) number = Number(token);
  else if (token.includes('十')) {
    const [tens, units] = token.split('十');
    number = (tens ? chineseDigits.indexOf(tens) : 1) * 10 + (units ? chineseDigits.indexOf(units) : 0);
  } else number = chineseDigits.indexOf(token);
  return number >= 1 && number <= 30 ? number : null;
}

const asLabel = number => `(${number})`;
const uniqueNumbers = numbers => [...new Set(numbers)].sort((a, b) => a - b);
const through = count => Array.from({ length: count }, (_, index) => index + 1);

// Preserve offsets and line breaks while hiding math, where (1) often labels an equation.
function withoutMath(text) {
  return text.replace(/\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$|(?<!\\)\$[^$\n]*?(?<!\\)\$/gu,
    formula => formula.replace(/[^\r\n]/gu, ' '));
}

function questionMarkers(text) {
  const visible = withoutMath(text), markers = [];
  for (const match of visible.matchAll(markerPattern)) {
    const number = numberInLabel(match[0]);
    if (number === null) continue;
    const index = match.index, end = index + match[0].length;
    const linePrefix = text.slice(text.lastIndexOf('\n', index - 1) + 1, index);
    const atLineStart = !linePrefix.trim();
    const prefix = text.slice(0, index).trimEnd();
    const suffix = visible.slice(end).trimStart();
    // References such as “(1)式” and arithmetic “(1)+(2)” are not question headings.
    if (/^(?:式|号|中|的结论|所得|[+=×÷<>≤≥])/u.test(suffix)) continue;
    if (!atLineStart && /(?:由|根据|利用|代入|结合|见|条件|等式|方程|式|[A-Za-z0-9])$/u.test(prefix)) continue;
    const afterDelimiter = /[：:；;。！？!?]$/u.test(prefix);
    const explicit = match[0].startsWith('第') || circledNumbers.includes(match[0]);
    const followingQuestion = questionStart.test(suffix);
    const afterSpace = index > 0 && /\s/u.test(text[index - 1]);
    if (atLineStart || afterDelimiter || ((explicit || followingQuestion) && (afterSpace || !prefix || followingQuestion))) {
      markers.push({ number, index, end });
    }
  }
  return markers;
}

/**
 * Compare the full recognized question with labels independently observed in its source image.
 * Old results may omit both source fields and even recognizedQuestion; they stay usable.
 * Manual verification records an explicit comparison with the image and overrides parser warnings.
 * @param {{recognizedQuestion?: string, sourceSubquestionLabels?: string[], subquestionReadingUncertain?: boolean} | null | undefined} analysis
 * @param {{expectedCount?: number | null, manuallyVerified?: boolean}} [options]
 * @returns {{status: 'complete' | 'needs_review' | 'verified', detectedLabels: string[], expectedLabels: string[], missingLabels: string[], issues: string[], blocking: boolean}}
 */
export function inspectQuestionCompleteness(analysis, { expectedCount = null, manuallyVerified = false } = {}) {
  const text = typeof analysis?.recognizedQuestion === 'string' ? analysis.recognizedQuestion : '';
  const markers = questionMarkers(text);
  const detected = uniqueNumbers(markers.map(marker => marker.number));
  const hasSourceLabels = Array.isArray(analysis?.sourceSubquestionLabels);
  const hasSourceCheck = hasSourceLabels && typeof analysis?.subquestionReadingUncertain === 'boolean';
  const rawSource = hasSourceLabels ? analysis.sourceSubquestionLabels : [];
  const source = uniqueNumbers(rawSource.map(numberInLabel).filter(number => number !== null));
  const hasExpectedCount = Number.isInteger(expectedCount) && expectedCount >= 0 && expectedCount <= 30;
  const observed = uniqueNumbers([...source, ...detected]);
  const countedExpected = hasExpectedCount ? through(expectedCount)
    : source.length ? through(Math.max(...source))
    : detected.length ? through(Math.max(...detected)) : [];
  // A count is an additional check, not a verified rejection of image evidence.
  // Lowering it must never hide an already observed subquestion or numbering gap.
  const expected = uniqueNumbers([...countedExpected, ...(source.length ? through(Math.max(...source)) : [])]);
  const missing = expected.filter(number => !detected.includes(number));
  const issues = [];
  let blocking = false;

  if (!hasSourceCheck) issues.push('旧分析没有原图小问检查信息，请对照原图核对全部小问。');
  if (!text.trim()) {
    issues.push('完整题干为空，请对照原图补全题干及全部小问。');
    if (hasSourceLabels || hasExpectedCount) blocking = true;
  }
  if (analysis?.subquestionReadingUncertain === true) issues.push('原图小问的数量、编号或题问内容存在辨认不确定，请对照原图核对。');
  if (rawSource.some(label => numberInLabel(label) === null)) issues.push('原图观察记录包含无法识别的小问标记，请人工核对编号。');
  if (missing.length) {
    issues.push(`完整题干缺少小问 ${missing.map(asLabel).join('、')}；请对照原图补全。`);
    if (hasSourceLabels || hasExpectedCount) blocking = true;
  }
  if (hasExpectedCount && detected.length !== expectedCount) {
    issues.push(`人工设置为 ${expectedCount} 个小问，题干识别出 ${detected.length} 个，数量不一致。`);
    blocking = true;
  }
  if (hasExpectedCount && hasSourceLabels && source.length !== expectedCount) {
    issues.push(`人工设置为 ${expectedCount} 个小问，原图观察记录为 ${source.length} 个，请核对数量。`);
  }
  if (hasExpectedCount && observed.some(number => number > expectedCount)) {
    issues.push(`发现超出人工设置范围的小问 ${observed.filter(number => number > expectedCount).map(asLabel).join('、')}，请核对编号。`);
  }
  if (hasSourceCheck && detected.some(number => !source.includes(number))) {
    issues.push(`题干的小问 ${detected.filter(number => !source.includes(number)).map(asLabel).join('、')} 未在原图观察记录中出现，请核对标记。`);
  }
  if (source.length && source.length < Math.max(...source)) {
    const sourceGaps = through(Math.max(...source)).filter(number => !source.includes(number));
    issues.push(`原图观察记录的编号有缺口 ${sourceGaps.map(asLabel).join('、')}，请核对原图是否还有小问。`);
  }
  const empty = uniqueNumbers(markers.filter((marker, index) => {
    const content = text.slice(marker.end, markers[index + 1]?.index ?? text.length);
    return !content.replace(/[\s，,。．.；;：:！？!?、（）()\[\]【】]/gu, '').trim();
  }).map(marker => marker.number));
  if (empty.length) {
    issues.push(`小问 ${empty.map(asLabel).join('、')} 只有编号，题问文本为空，请补全。`);
    if (hasSourceLabels || hasExpectedCount) blocking = true;
  }
  if (markers.length !== detected.length) issues.push('题干中有重复的小问编号，请核对每个小问的起止位置。');

  return {
    status: manuallyVerified ? 'verified' : issues.length ? 'needs_review' : 'complete',
    detectedLabels: detected.map(asLabel), expectedLabels: expected.map(asLabel), missingLabels: missing.map(asLabel),
    issues, blocking: manuallyVerified ? false : blocking,
  };
}
