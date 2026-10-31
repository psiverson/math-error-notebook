// Search terms can appear in different fields, in any order, or with minor
// punctuation/spacing differences. Number terms remain exact to avoid treating
// question 2 as a match for question 25.
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase()
  .replace(/(\d{4})\s*年/g, '$1').replace(/第?\s*(\d+)\s*题/g, '$1')
  .replace(/(静安|黄浦|徐汇|长宁|普陀|虹口|杨浦|闵行|宝山|嘉定|金山|松江|青浦|奉贤|崇明|浦东新区)区/g, '$1')
  .replace(/[\p{P}\p{Z}\s]+/gu, ' ');

const bigrams = value => {
  const chars = Array.from(value);
  return chars.slice(0, -1).map((char, index) => char + chars[index + 1]);
};

function fuzzyContains(term, text) {
  if (term.length < 4) return false;
  const query = bigrams(term);
  if (!query.length) return false;
  const available = bigrams(text);
  let matched = 0;
  for (const pair of query) {
    const index = available.indexOf(pair);
    if (index >= 0) {
      matched += 1;
      available.splice(index, 1);
    }
  }
  return matched / query.length >= 0.72;
}

export function createKeywordMatcher(query) {
  const terms = normalize(query).match(/[\p{L}]+|\d+(?:\.\d+)?/gu) || [];
  return fields => {
    const normalized = fields.map(normalize);
    const text = normalized.join('\n');
    const compact = text.replace(/\s+/g, '');
    const numbers = new Set(text.match(/\d+(?:\.\d+)?/g) || []);
    return terms.every(term => /^\d/.test(term)
      ? numbers.has(term)
      : normalized.some(field => field.includes(term) || fuzzyContains(term, field.replace(/\s+/g, ''))) || compact.includes(term));
  };
}
