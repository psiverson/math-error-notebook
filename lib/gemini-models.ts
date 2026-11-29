import type { Model } from './types';

type GeminiAvailableModel = {
  modelId: string;
  name?: string;
  description?: string;
};

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const EFFORT_LABELS: Record<string, string> = {
  low: '低 · 快速',
  medium: '中 · 均衡',
  high: '高 · 深入',
  xhigh: '很高 · 极深入',
  max: '最高',
  standard: '模型默认',
};

const PREFERRED_ORDER = [
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-4-carbon',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.1-pro-preview',
  'gemini-3-pro-preview',
  'gemini-2.5-pro',
];

function splitModelEffort(item: GeminiAvailableModel) {
  const match = item.modelId.match(/^(.*)-(low|medium|high|xhigh|max)$/);
  if (!match) {
    return { baseId: item.modelId, effort: 'standard', baseName: item.name || item.modelId };
  }
  const baseId = match[1];
  const effort = match[2];
  const baseName = (item.name || item.modelId)
    .replace(/\s*\((Low|Medium|High|XHigh|Extra|Max)\)\s*$/i, '')
    .trim() || baseId;
  return { baseId, effort, baseName };
}

export function geminiModels(items: GeminiAvailableModel[], preferred = 'gemini-4-neon'): Model[] {
  const valid = items.filter(item => item && typeof item.modelId === 'string' && !item.modelId.toLowerCase().includes('embedding'));
  const groups = new Map<string, { baseId: string; baseName: string; efforts: Set<string>; order: number }>();

  valid.forEach((item, index) => {
    const { baseId, effort, baseName } = splitModelEffort(item);
    const existing = groups.get(baseId);
    if (existing) {
      existing.efforts.add(effort);
    } else {
      groups.set(baseId, { baseId, baseName, efforts: new Set([effort]), order: index });
    }
  });

  const sorted = [...groups.values()].sort((a, b) => {
    const aGemini = a.baseId.startsWith('gemini-') ? 0 : 1;
    const bGemini = b.baseId.startsWith('gemini-') ? 0 : 1;
    if (aGemini !== bGemini) return aGemini - bGemini;
    return a.order - b.order;
  });

  const pickDefault = () => {
    const explicit = sorted.find(item => item.baseId === preferred);
    if (explicit) return explicit;
    for (const candidate of PREFERRED_ORDER) {
      const found = sorted.find(item => item.baseId === candidate);
      if (found) return found;
    }
    return sorted[0];
  };
  const defaultModel = pickDefault();

  return sorted.map(group => {
    const orderedEfforts = [
      ...EFFORT_ORDER.filter(level => group.efforts.has(level)),
      ...(group.efforts.has('standard') ? ['standard'] : []),
    ];
    const supported = orderedEfforts.map(reasoningEffort => ({
      reasoningEffort,
      description: EFFORT_LABELS[reasoningEffort] || reasoningEffort,
    }));
    const defaultReasoningEffort = group.efforts.has('high')
      ? 'high'
      : group.efforts.has('medium')
        ? 'medium'
        : supported[0]?.reasoningEffort || 'standard';
    return {
      model: group.baseId,
      displayName: group.baseName,
      defaultReasoningEffort,
      supportedReasoningEfforts: supported,
      isDefault: group.baseId === defaultModel?.baseId,
    };
  });
}
