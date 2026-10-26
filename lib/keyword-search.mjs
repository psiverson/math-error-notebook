// Search terms must all occur, but can appear in different fields and any order.
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase()
  .replace(/(\d{4})\s*年/g, '$1').replace(/第?\s*(\d+)\s*题/g, '$1')
  .replace(/(静安|黄浦|徐汇|长宁|普陀|虹口|杨浦|闵行|宝山|嘉定|金山|松江|青浦|奉贤|崇明|浦东新区)区/g, '$1');
export function createKeywordMatcher(query) {
  const terms = normalize(query).match(/[\p{L}]+|\d+(?:\.\d+)?/gu) || [];
  return fields => {
    const text = fields.map(normalize).join('\n');
    const numbers = new Set(text.match(/\d+(?:\.\d+)?/g) || []);
    return terms.every(term => /^\d/.test(term) ? numbers.has(term) : text.includes(term));
  };
}
