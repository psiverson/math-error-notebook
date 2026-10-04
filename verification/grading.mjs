import path from 'node:path';
import { CodexClient } from './codex-client.mjs';
import { runCodexTurn } from './codex-turn.mjs';
import { qwenJson } from './qwen.mjs';
import { gradingSchema, gradingSystem, gradingPrompt, normalizeGrading } from '../lib/homework-grading.mjs';

function stoppedError() {
  const error = new Error('已停止批改');
  error.name = 'AbortError';
  return error;
}

export async function gradeHomework({ studentImage, teacherImages, provider, model, effort, note = '', onProgress = () => {}, signal = undefined }, adapters = {}) {
  const checkStopped = () => { if (signal?.aborted) throw stoppedError(); };
  checkStopped();
  if (!studentImage || !Array.isArray(teacherImages) || !teacherImages.length || teacherImages.length > 5) throw new Error('请添加一张作业和1至5张教师答案');
  const images = [studentImage, ...teacherImages];
  const prompt = gradingPrompt(note);
  if (provider === 'qwen') {
    try {
      onProgress('千问正在核对手写作业与教师答案');
      checkStopped();
      const result = await (adapters.qwen || qwenJson)({ images, model, effort, system: gradingSystem, prompt, schema: gradingSchema, signal });
      checkStopped();
      const grading = normalizeGrading(result.data);
      checkStopped();
      return { provider, model, effort, analyzedAt: new Date().toISOString(), grading };
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw stoppedError();
      throw error;
    }
  }
  if (provider !== 'codex') throw new Error('批改通道无效');
  const client = (adapters.createClient || (() => new CodexClient()))();
  let closed = false, rejectCancelled;
  const closeClient = () => {
    if (closed) return;
    closed = true;
    try { client.close(); } catch {}
  };
  const cancelled = new Promise((resolve, reject) => { rejectCancelled = reject; });
  cancelled.catch(() => {});
  const cancel = () => { rejectCancelled(stoppedError()); closeClient(); };
  signal?.addEventListener('abort', cancel, { once: true });
  const wait = async operation => {
    checkStopped();
    const result = await Promise.race([operation(), cancelled]);
    checkStopped();
    return result;
  };
  try {
    if (signal?.aborted) cancel();
    await wait(() => client.initialize());
    const selected = (await wait(() => client.models())).find(item => item.model === model);
    if (!selected?.supportedReasoningEfforts.some(item => item.reasoningEffort === effort)) throw new Error('当前模型或思考深度不可用，请重新选择');
    const started = await wait(() => client.request('thread/start', {
      model, cwd: path.resolve('verification'), ephemeral: true,
      approvalPolicy: 'never', sandbox: 'read-only', environments: [],
      baseInstructions: gradingSystem, developerInstructions: '按用户批改规则逐小问核对，不猜测模糊手写。',
      config: { web_search: 'disabled' },
    }));
    const threadId = started.thread.id;
    const result = await wait(() => runCodexTurn(client, { threadId, model, effort, outputSchema: gradingSchema,
      input: [{ type: 'text', text: prompt }, ...images.map(file => ({ type: 'localImage', path: path.resolve(file), detail: 'original' }))],
    }, { label: '批改', onProgress, signal, onAbort: closeClient }));
    const grading = normalizeGrading(JSON.parse(result.text));
    checkStopped();
    return { provider, model: started.model, effort, analyzedAt: new Date().toISOString(), grading };
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw stoppedError();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    closeClient();
  }
}
