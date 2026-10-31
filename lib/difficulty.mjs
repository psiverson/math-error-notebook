export const difficultyLevels = [
  { id: 'basic', name: '基础难度' },
  { id: 'medium', name: '中等难度' },
  { id: 'advanced', name: '较高难度' },
];

const difficultyIds = new Set(difficultyLevels.map(level => level.id));

export function isDifficulty(value) {
  return typeof value === 'string' && difficultyIds.has(value);
}

export function difficultyName(value) {
  return difficultyLevels.find(level => level.id === value)?.name || '中等难度';
}

export function questionNumberFrom(...values) {
  for (const value of values) {
    const text = String(value ?? '').normalize('NFKC');
    const leading = text.match(/^\s*(\d{1,2})\s*[.．、](?!\d)/u);
    if (leading) return Number(leading[1]);
    const explicit = text.match(/第\s*(\d{1,2})\s*题|题号\s*[:：]?\s*(\d{1,2})(?!\d)/u);
    if (explicit) return Number(explicit[1] || explicit[2]);
    const exam = text.match(/(?:一模|二模|中考|练习卷?|试卷)[^\d]{0,8}(\d{1,2})\s*题/u);
    if (exam) return Number(exam[1]);
    const standalone = text.match(/(?:^|[\s：:（(])(\d{1,2})\s*题(?:[\s）)]|$)/u);
    if (standalone) return Number(standalone[1]);
    if (/^\s*\d{1,2}\s*$/u.test(text)) return Number(text);
  }
  return null;
}

export function difficultyForQuestionNumber(questionNumber) {
  if (Number.isInteger(questionNumber) && questionNumber >= 1 && questionNumber <= 17) return 'basic';
  if (questionNumber === 18 || questionNumber === 25) return 'advanced';
  return 'medium';
}

export function inferDifficulty({ questionNumber, title, recognizedQuestion } = {}) {
  return difficultyForQuestionNumber(questionNumberFrom(questionNumber, title, recognizedQuestion));
}

export function matchesDifficulty(record, selected) {
  return !selected?.length || selected.includes(record?.difficulty || 'medium');
}
