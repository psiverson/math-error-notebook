import type { Model } from './types';

type MagpieModel = {
  id: string;
  displayName?: string;
  label?: string;
  provider?: string;
  input?: string[];
  reasoning?: boolean;
  reasoningLevels?: string[];
  maxOutputTokens?: number;
};

const effortDescriptions: Record<string, string> = {
  none: '关闭思考',
  minimal: '最少思考',
  low: '快速',
  medium: '均衡',
  high: '深入',
  xhigh: '很高',
  max: '最高',
  ultra: '最深入',
  standard: '模型默认',
};

export function magpieModels(items: MagpieModel[], preferred = 'minimax-cn/MiniMax-M3.1-Flash'): Model[] {
  const vision = items.filter(item => item && typeof item.id === 'string' && Array.isArray(item.input) && item.input.includes('image'));
  const defaultModel = vision.find(item => item.id === preferred) || vision[0];
  return vision.map(item => {
    const levels = [...new Set((item.reasoningLevels || []).filter(level => typeof level === 'string' && effortDescriptions[level]))];
    const supported = levels.length
      ? levels.map(reasoningEffort => ({ reasoningEffort, description: effortDescriptions[reasoningEffort] }))
      : [{ reasoningEffort: 'standard', description: effortDescriptions.standard }];
    const supportedValues = new Set(supported.map(level => level.reasoningEffort));
    const defaultReasoningEffort = supportedValues.has('high') ? 'high' : supported[0].reasoningEffort;
    return {
      model: item.id,
      displayName: item.label || item.displayName || item.id,
      defaultReasoningEffort,
      supportedReasoningEfforts: supported,
      isDefault: item.id === defaultModel?.id,
    };
  });
}
