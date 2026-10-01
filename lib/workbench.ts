import { LocalStore } from '../verification/local-store.mjs';
import { analyze } from '../verification/analysis.mjs';
import type { Job, Model } from './types';
import { CodexClient } from '../verification/codex-client.mjs';
import { publicQwenSettings } from '../verification/qwen.mjs';

type Runtime = { store: LocalStore; running: boolean; models: Model[]; cachedAt: number; authenticated: boolean };
const shared = globalThis as typeof globalThis & { mathWorkbench?: Runtime };
export const workbench = shared.mathWorkbench ??= { store: new LocalStore('data'), running: false, models: [], cachedAt: 0, authenticated: false };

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

export async function runQueue() {
  if (workbench.running) return;
  const job = workbench.store.state.jobs.find((j: Job) => j.status === 'queued') as Job | undefined;
  if (!job) return;
  workbench.running = true;
  job.status = 'running';
  workbench.store.save();
  try {
    job.result = await analyze({
      images: job.imageIds.map(id => workbench.store.imagePath(id)),
      existingLabels: workbench.store.labels().filter(label => label.enabled).map(({ name, definition }) => ({ name, definition })),
      provider:job.provider||'codex',model: job.model, effort: job.effort, note: job.note,
      onProgress: (message: string) => { job.message = message; workbench.store.save(); },
    });
    job.status = 'completed'; job.message = '分析完成，结果已保存在本地';
  } catch (error) {
    job.status = 'failed'; job.message = error instanceof Error ? error.message : '分析失败，请重试';
  } finally {
    workbench.running = false;
    workbench.store.save();
    void runQueue();
  }
}
