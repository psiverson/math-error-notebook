// Use the same broad categories as the confirmation form, including saved user edits.
export function knowledgeTags(primary, related = []) {
  const plain = value => typeof value === 'string' && /^[\u4e00-\u9fff]{1,12}$/.test(value);
  const tags = [...new Set([primary, ...related].filter(plain))];
  return tags.slice(0, 3);
}
export function matchesKnowledge(record, selected) {
  const ids = [record.primaryCategory, ...record.relatedCategories];
  return !selected.length || selected.some(id => id === 'triangle-group' ? ids.some(value => ['congruence','similarity','trigonometry'].includes(value)) : ids.includes(id));
}
