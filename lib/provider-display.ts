import { effortNames } from './model-selection.mjs';

export function providerDisplayName(provider?: string) {
  return provider === 'magpie' ? 'Magpie · 统一网关' : provider === 'minimax' ? 'MiniMax · 订阅套餐' : provider === 'qwen' ? '千问 API' : 'Codex';
}

export function providerEffortName(provider: string | undefined, effort: string) {
  if (provider === 'minimax') {
    if (effort === 'standard') return '普通 · 快速';
    if (effort === 'thinking') return '开启思考';
  }
  return effortNames[effort] || effort;
}
