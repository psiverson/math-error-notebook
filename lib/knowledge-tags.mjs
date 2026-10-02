// These names come from the saved category catalog, never arbitrary model prose.
export function knowledgeTags(primary, related = []) {
  const valid = value => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 60 && !/[\p{Cc}\p{Cf}]/u.test(value);
  const tags = [...new Set([primary, ...related].filter(valid).map(value => value.trim()))];
  return tags.slice(0, 3);
}
export function matchesKnowledge(record, selected) {
  const ids = [record.primaryCategory, ...record.relatedCategories];
  return !selected.length || selected.some(id => id === 'triangle-group' ? ids.some(value => ['triangle','isosceles-triangle','right-triangle','congruence','similarity','trigonometry'].includes(value)) : ids.includes(id));
}
