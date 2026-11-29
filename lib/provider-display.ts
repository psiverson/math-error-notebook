import { effortNames } from './model-selection.mjs';

export function providerDisplayName(provider?: string) {
  return provider === 'gemini'
    ? 'Gemini · Antigravity 订阅'
    : provider === 'magpie'
      ? 'Magpie · 统一网关'
      : provider === 'minimax'
        ? 'MiniMax · 订阅套餐'
        : provider === 'qwen'
          ? '千问 API'
          : 'Codex';
}

export function providerEffortName(provider: string | undefined, effort: string) {
  if (provider === 'minimax') {
    if (effort === 'standard') return '普通 · 快速';
    if (effort === 'thinking') return '开启思考';
  }
  if (provider === 'gemini') {
    if (effort === 'standard') return '模型默认';
    if (effort === 'low') return '低 · 快速';
    if (effort === 'medium') return '中 · 均衡';
    if (effort === 'high') return '高 · 深入';
    if (effort === 'xhigh') return '很高 · 极深入';
  }
  return effortNames[effort] || effort;
}
