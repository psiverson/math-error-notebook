/** @type {Record<string,string>} */
export const effortNames = {
  low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高',
  ultra: 'Ultra · 最深入', none: '关闭思考', minimal: '最少思考',
  standard: '普通模式', thinking: '深度思考',
};

/** @param {{model:string, displayName:string}} model */
export function modelDisplayName(model) {
  return model.model === 'gpt-6.1-sol' ? 'GPT-6.1 Sol' : model.displayName;
}

/**
 * Keep a saved selection only when the current client advertises support for it.
 * @param {import('./types').Model[]} models
 * @param {unknown} saved
 */
export function selectModelSettings(models, saved) {
  const choice = saved && typeof saved === 'object' ? saved : {};
  const requested = 'model' in choice && typeof choice.model === 'string' ? choice.model : '';
  const effort = 'effort' in choice && typeof choice.effort === 'string' ? choice.effort : '';
  const selected = models.find(model => model.model === requested);
  const fallback = models.find(model => model.isDefault) || models[0];
  const model = selected || fallback;
  if (!model) return { model: '', effort: '' };
  const supports = (/** @type {string} */ value) => model.supportedReasoningEfforts.some(item => item.reasoningEffort === value);
  const defaultEffort = supports(model.defaultReasoningEffort) ? model.defaultReasoningEffort : model.supportedReasoningEfforts[0]?.reasoningEffort || '';
  return {
    model: model.model,
    effort: selected ? (supports(effort) ? effort : defaultEffort) : (supports('high') ? 'high' : defaultEffort),
  };
}
