import { LocalStore } from '../verification/local-store.mjs';
import { analyze } from '../verification/analysis.mjs';
import type { Model } from './types';
import { createAnalysisQueue } from './analysis-queue.mjs';
import { CodexClient } from '../verification/codex-client.mjs';
import { publicQwenSettings } from '../verification/qwen.mjs';
import { publicMiniMaxSettings, refreshMiniMaxSettings } from '../verification/minimax.mjs';
import { miniMaxModels } from './minimax-models';
import { listMagpieModels, publicMagpieSettings } from '../verification/magpie.mjs';
import { magpieModels } from './magpie-models';
import { listGeminiModels, publicGeminiSettings } from '../verification/gemini.mjs';
import { geminiModels } from './gemini-models';
import { aiScheduler } from './ai-scheduler.mjs';
import path from 'node:path';
import { createLibraryAnalysis } from './analysis-answer-library.mjs';
import { matchHomeworkAnswers } from '../verification/homework-answer-match.mjs';

type Runtime = { store: LocalStore; analysisQueue?: ReturnType<typeof createAnalysisQueue>; models: Model[]; cachedAt: number; authenticated: boolean };
const shared = globalThis as typeof globalThis & { mathWorkbench?: Runtime };
export const workbench: Runtime = shared.mathWorkbench ??= { store: new LocalStore('data'), models: [], cachedAt: 0, authenticated: false };
let magpieCache: { models: Model[]; cachedAt: number } | undefined;
let geminiCache: { models: Model[]; cachedAt: number; tierName?: string } | undefined;
const queue = workbench.analysisQueue ??= createAnalysisQueue({ store: workbench.store, analyze:(options:any)=>aiScheduler.run(async()=>{
  // Initialize lazily to avoid the answer-library/workbench module cycle.
  const { answerLibraryWorkbench } = await import('./answer-library-workbench');
  const process = createLibraryAnalysis({ answerStore:answerLibraryWorkbench.store, match:matchHomeworkAnswers, analyze, referencesRoot:path.resolve('data/analysis-answer-references') });
  return process(options);
}, {onWaiting:options.onProgress}) });

export async function connection(provider='codex', force=false) {
  if(provider==='gemini'){
    if(!force && geminiCache && Date.now()-geminiCache.cachedAt<60000){
      const label = geminiCache.tierName ? `Gemini (${geminiCache.tierName}) 已连接` : 'Gemini · Antigravity 已连接';
      return {authenticated:geminiCache.models.length>0,models:geminiCache.models,message:geminiCache.models.length?label:'Antigravity CLI 未返回可用模型'};
    }
    const items=await listGeminiModels();
    const tierName = (items as { tierName?: string }).tierName || '';
    const models=geminiModels(items,publicGeminiSettings().model);
    geminiCache={models,cachedAt:Date.now(),tierName};
    const label = tierName ? `Gemini (${tierName}) 已连接` : 'Gemini · Antigravity 已连接';
    return {authenticated:models.length>0,models,message:models.length?label:'Antigravity CLI 未返回可用模型，请确认已完成 Google 账号登录'};
  }
  if(provider==='magpie'){
    if(!force && magpieCache && Date.now()-magpieCache.cachedAt<60000)return {authenticated:magpieCache.models.length>0,models:magpieCache.models,message:magpieCache.models.length?'Magpie 已连接':'Magpie 没有可用的视觉模型'};
    const items=await listMagpieModels();
    const models=magpieModels(items,publicMagpieSettings().model);
    magpieCache={models,cachedAt:Date.now()};
    return {authenticated:models.length>0,models,message:models.length?'Magpie 已连接':'Magpie 没有可用的视觉模型，请先在 Magpie 中启用支持图片的模型'};
  }
  if(provider==='minimax'){
    let config=publicMiniMaxSettings();
    if(config.configured && (force || !config.subscriptionVerified || !config.available))config=await refreshMiniMaxSettings();
    return {authenticated:config.configured && config.subscriptionVerified && config.available,models:miniMaxModels(config.models,config.model),message:config.entitlementMessage};
  }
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
