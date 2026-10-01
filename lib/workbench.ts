import { LocalStore } from '../verification/local-store.mjs';
import { analyze } from '../verification/analysis.mjs';
import type { Model } from './types';
import { createAnalysisQueue } from './analysis-queue.mjs';
import { CodexClient } from '../verification/codex-client.mjs';
import { publicQwenSettings } from '../verification/qwen.mjs';

type Runtime = { store: LocalStore; analysisQueue?: ReturnType<typeof createAnalysisQueue>; models: Model[]; cachedAt: number; authenticated: boolean };
const shared = globalThis as typeof globalThis & { mathWorkbench?: Runtime };
export const workbench: Runtime = shared.mathWorkbench ??= { store: new LocalStore('data'), models: [], cachedAt: 0, authenticated: false };
const queue = workbench.analysisQueue ??= createAnalysisQueue({ store: workbench.store, analyze });

export async function connection(provider='codex', force=false) {
  if(provider==='qwen'){
    const config=publicQwenSettings();
    return {authenticated:config.configured,models:[{model:config.model,displayName:config.model,defaultReasoningEffort:'thinking',supportedReasoningEfforts:[{reasoningEffort:'standard',description:'普通模式'},{reasoningEffort:'thinking',description:'深度思考'}]}]};
  }
  if(provider!=='codex')throw new Error('分析通道无效');
  if (!force && Date.now() - workbench.cachedAt < 60000) return { models: workbench.models, authenticated: workbench.authenticated };
  const client = new CodexClient();
  try {
    await client.initialize();
    const account = await client.request('account/read', { refreshToken: false });
    workbench.models = await client.models();
    workbench.authenticated = Boolean(account.account);
    workbench.cachedAt = Date.now();
    return { models: workbench.models, authenticated: workbench.authenticated };
  } finally { client.close(); }
}

export function runQueue() { queue.run(); }
export function analysisQueueStatus() { return queue.status(); }
