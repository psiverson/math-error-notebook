import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { imageMime } from './local-store.mjs';
import { validateOutput } from './qwen.mjs';
import { resolveGeminiRuntime } from './gemini-runtime.mjs';

export const GEMINI_PROVIDER = 'gemini';
export const GEMINI_DEFAULT_MODEL = 'gemini-4-neon';
export const GEMINI_DEFAULT_EFFORT = 'high';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_FINAL_CONTENT_BYTES = 2 * 1024 * 1024;
const MODEL_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]{0,199}$/;
const EFFORT_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
const EFFORT_SUFFIXES = ['low', 'medium', 'high', 'xhigh', 'max'];

class GeminiError extends Error {}
const failure = message => new GeminiError(message);
const outputError = message => Object.assign(failure(message), { code: 'MODEL_OUTPUT_DATA' });

function stoppedError() {
  const error = failure('已停止本次请求');
  error.name = 'AbortError';
  return error;
}

function checkStopped(signal) {
  if (signal?.aborted) throw stoppedError();
}

function validateModel(model) {
  if (typeof model !== 'string' || !MODEL_PATTERN.test(model)) throw failure('请选择有效的 Gemini 模型');
  return model;
}

function validateEffort(effort) {
  if (typeof effort !== 'string' || !EFFORT_PATTERN.test(effort)) throw failure('Gemini 思考等级无效');
  return effort;
}

export function publicGeminiSettings(overrides = {}) {
  return {
    model: overrides.model || process.env.AGY_MODEL || process.env.GEMINI_MODEL || GEMINI_DEFAULT_MODEL,
    defaultEffort: overrides.defaultEffort || process.env.AGY_EFFORT || process.env.GEMINI_EFFORT || GEMINI_DEFAULT_EFFORT,
  };
}

/** Resolve a UI (baseModel, effort) pair to the exact ACP modelId advertised by `agy acp`. */
export function resolveAgyModelId(model, effort, availableModels = []) {
  const ids = new Set(availableModels.map(item => item?.modelId).filter(Boolean));
  if (effort && effort !== 'standard') {
    const combined = `${model}-${effort}`;
    if (ids.has(combined)) return combined;
    if (!ids.size && !EFFORT_SUFFIXES.some(suffix => model.endsWith(`-${suffix}`))) return combined;
  }
  if (ids.has(model)) return model;
  if (effort && effort !== 'standard' && !EFFORT_SUFFIXES.some(suffix => model.endsWith(`-${suffix}`))) {
    return `${model}-${effort}`;
  }
  return model;
}

function mapGeminiError(error, fallbackMessage = 'Antigravity CLI 请求失败，请检查本机登录状态和网络后重试') {
  if (error?.name === 'AbortError') return stoppedError();
  if (error instanceof GeminiError) return error;
  const raw = String(error?.message || error || '');
  const lower = raw.toLowerCase();
  if (lower.includes('auth') || lower.includes('login') || lower.includes('credential') || lower.includes('unauthenticated') || error?.code === -32000) {
    return failure('请先在终端运行 agy 并使用 Google AI 订阅账号完成登录');
  }
  if (lower.includes('429') || lower.includes('quota') || lower.includes('rate limit') || lower.includes('resource_exhausted') || lower.includes('capacity') || lower.includes('overloaded')) {
    return failure('Google AI 订阅额度已达上限或模型繁忙，请稍后重试或切换其他 Gemini 模型');
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return failure('Gemini 请求超时，请缩小范围或稍后重试');
  }
  if (lower.includes('network') || lower.includes('fetch') || lower.includes('econn') || lower.includes('enotfound') || lower.includes('socket') || lower.includes('proxy')) {
    return failure('无法连接 Google Antigravity 服务，请检查网络或代理设置后重试');
  }
  if (lower.includes('model') && (lower.includes('not found') || lower.includes('unsupported') || lower.includes('permission') || lower.includes('access'))) {
    return failure('当前 Google AI 账号暂不支持所选模型，请刷新连接并切换其他模型');
  }
  return failure(fallbackMessage);
}

export class GeminiAcpClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.serial = 0;
    this.pending = new Map();
    this.failure = null;
    this.closed = false;
    this.runtime = options.runtime || resolveGeminiRuntime();
    this.spawn = options.spawn || spawn;
    this.env = options.env || process.env;
    this.cwd = options.cwd || process.cwd();
    this.exited = null;
    this.startServer();
  }

  startServer() {
    const child = this.spawn(
      /* turbopackIgnore: true */ this.runtime.command,
      [...this.runtime.args, 'acp', '--stdio', '--include-default-customizations=false', '--disable-telemetry'],
      {
        cwd: this.cwd,
        env: this.env,
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    this.child = child;
    this.exited = new Promise(resolve => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      child.once('exit', done);
      child.once('close', done);
      child.once('error', done);
    });
    child.stderr.on('data', () => {}); // Never expose CLI logs or credentials to the UI.
    this.reader = createInterface({ input: child.stdout });
    this.reader.on('line', line => {
      if (child !== this.child) return;
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) return;
      let message;
      try { message = JSON.parse(trimmed); } catch { return; }
      if (message.id !== undefined && this.pending.has(message.id)) {
        const request = this.pending.get(message.id);
        clearTimeout(request.timer);
        this.pending.delete(message.id);
        if (message.error) {
          const err = new Error(message.error.message || 'Antigravity ACP request failed');
          err.code = message.error.code;
          request.reject(err);
        } else {
          request.resolve(message.result);
        }
      } else if (message.id !== undefined && message.method) {
        // Never approve tool execution, shell commands, or filesystem proxy requests.
        this.send({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: 'Interactive tools are disabled in math-error-notebook.' },
        });
      } else if (message.method) {
        this.emit('notification', message);
      }
    });

    const fail = error => {
      if (child !== this.child || this.failure) return;
      this.failure = error;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
      this.pending.clear();
      this.emit('closed', error);
    };
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.on('exit', () => fail(new Error('Antigravity CLI connection closed')));
  }

  send(message) {
    if (this.failure) throw this.failure;
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  notify(method, params = {}) {
    if (this.failure || this.closed) return;
    try { this.send({ jsonrpc: '2.0', method, params }); } catch {}
  }

  request(method, params = {}, timeoutMs = 60000) {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async initialize(timeoutMs = 30000) {
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'math_error_notebook', version: '0.2.0' },
    }, timeoutMs);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if (!this.failure) {
      const error = new Error('Antigravity CLI connection closed');
      this.failure = error;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
      this.pending.clear();
      this.emit('closed', error);
    }
    this.reader?.close();
    try { this.child.stdin.destroy(); } catch {}
    try { this.child.stdout.destroy(); } catch {}
    try { this.child.stderr.destroy(); } catch {}
    try { this.child.kill(); } catch {}
    await Promise.race([this.exited, new Promise(resolve => setTimeout(resolve, 1500))]);
  }
}

async function createTempWorkspace() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'math-agy-'));
  return {
    dir,
    cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 }).catch(() => {}),
  };
}

export async function listGeminiModels({ signal, timeout = 30000, createClient } = {}) {
  checkStopped(signal);
  const workspace = await createTempWorkspace();
  let client;
  const cancel = () => { void client?.close(); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    client = (createClient || (opts => new GeminiAcpClient(opts)))({ cwd: workspace.dir });
    await client.initialize(timeout);
    checkStopped(signal);
    const session = await client.request('session/new', { cwd: workspace.dir, mcpServers: [] }, timeout);
    checkStopped(signal);
    const available = Array.isArray(session?.models?.availableModels) ? session.models.availableModels : [];
    const tierName = typeof session?._meta?.antigravity?.tier?.name === 'string'
      ? session._meta.antigravity.tier.name.slice(0, 100)
      : '';
    const models = available
      .filter(item => item && typeof item.modelId === 'string' && MODEL_PATTERN.test(item.modelId))
      .map(item => ({
        modelId: item.modelId,
        name: typeof item.name === 'string' ? item.name.slice(0, 200) : item.modelId,
        description: typeof item.description === 'string' ? item.description.slice(0, 300) : '',
      }));
    return Object.assign(models, { tierName });
  } catch (error) {
    throw mapGeminiError(error, '无法读取 Antigravity CLI 模型列表，请确认已安装 agy 并登录 Google AI 账号');
  } finally {
    signal?.removeEventListener('abort', cancel);
    await client?.close();
    await workspace.cleanup();
  }
}

export async function geminiImageContent(file, { signal } = {}) {
  checkStopped(signal);
  let bytes = readFileSync(file);
  let mime = imageMime(bytes);
  const fits = () => Math.ceil(bytes.length / 3) * 4 < MAX_IMAGE_BYTES;
  if (!fits() || !['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
    bytes = await sharp(bytes).rotate().flatten({ background: '#fff' }).jpeg({ quality: 90 }).toBuffer();
    mime = 'image/jpeg';
    checkStopped(signal);
    if (!fits()) {
      bytes = await sharp(bytes).resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    }
  }
  checkStopped(signal);
  if (!fits()) throw failure('图片压缩后仍超过 Gemini 单张 10MB 传输限制，请分成多张照片');
  return { type: 'image', mimeType: mime, data: bytes.toString('base64') };
}

function validateStrictOutput(value, schema, location = '结果') {
  const invalid = () => { throw outputError(`模型返回格式不符合要求：${location}，请重试`); };
  validateOutput(value, schema, location);
  if (schema.type === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties || {}, key)) { if (schema.additionalProperties === false) invalid(); }
      else validateStrictOutput(child, schema.properties[key], `${location}.${key}`);
    }
  } else if (schema.type === 'array') {
    if ((schema.minItems !== undefined && value.length < schema.minItems) || (schema.maxItems !== undefined && value.length > schema.maxItems)) invalid();
    value.forEach((item, index) => validateStrictOutput(item, schema.items, `${location}[${index}]`));
  } else if (schema.type === 'string') {
    if ((schema.minLength !== undefined && value.length < schema.minLength) || (schema.maxLength !== undefined && value.length > schema.maxLength)) invalid();
  }
  return value;
}

export function parseGeminiJsonText(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) throw outputError('Gemini 没有返回分析内容');
  if (Buffer.byteLength(rawText, 'utf8') > MAX_FINAL_CONTENT_BYTES) throw failure('Gemini 返回答案过长，请拆分材料后重试');
  const trimmed = rawText.trim();
  const candidates = [trimmed];
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  throw outputError('Gemini 未返回有效 JSON，请重试或切换模型');
}

function safeUsage(result) {
  const u = result?.usage;
  if (!u || typeof u !== 'object') return undefined;
  const usage = {};
  if (Number.isFinite(u.inputTokens) && u.inputTokens >= 0) usage.input_tokens = u.inputTokens;
  if (Number.isFinite(u.outputTokens) && u.outputTokens >= 0) usage.output_tokens = u.outputTokens;
  if (Number.isFinite(u.totalTokens) && u.totalTokens >= 0) usage.total_tokens = u.totalTokens;
  if (Number.isFinite(u.cachedReadTokens) && u.cachedReadTokens >= 0) {
    usage.input_tokens_details = { cached_tokens: u.cachedReadTokens };
  }
  if (Number.isFinite(u.thoughtTokens) && u.thoughtTokens >= 0) {
    usage.output_tokens_details = { reasoning_tokens: u.thoughtTokens };
  }
  return Object.keys(usage).length ? usage : undefined;
}

function geminiProgress(onProgress, signal) {
  const started = Date.now();
  let closed = false;
  let phase = '正在准备图片';
  const emit = () => {
    if (closed || signal?.aborted || typeof onProgress !== 'function') return;
    const elapsed = Math.max(0, Math.floor((Date.now() - started) / 1000));
    try { onProgress(`Gemini ${phase} · 已用时 ${elapsed} 秒`); } catch {}
  };
  const timer = setInterval(emit, 4000);
  timer.unref?.();
  emit();
  return {
    phase(value) { phase = value; emit(); },
    close() { closed = true; clearInterval(timer); },
  };
}

export async function geminiJson({
  images = [],
  model,
  effort = GEMINI_DEFAULT_EFFORT,
  system,
  prompt,
  schema,
  timeout = 1200000,
  maxOutputTokens = 32768,
  signal,
  onProgress,
}, options = {}) {
  checkStopped(signal);
  validateModel(model);
  validateEffort(effort);
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw failure('Gemini 输出格式定义无效');
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens <= 0 || maxOutputTokens > 524288) throw failure('Gemini 输出长度设置无效');
  if (typeof prompt !== 'string' || !prompt.trim()) throw failure('Gemini 请求内容为空');
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 1200000) throw failure('Gemini 等待时限无效');

  const progress = geminiProgress(onProgress, signal);
  const workspace = await createTempWorkspace();

  let client;
  let sessionId = '';
  let rejectCancelled;
  const cancelled = new Promise((resolve, reject) => { rejectCancelled = reject; });
  cancelled.catch(() => {});

  const cancel = () => {
    if (sessionId) client?.notify('session/cancel', { sessionId });
    rejectCancelled(stoppedError());
    void client?.close();
  };
  signal?.addEventListener('abort', cancel, { once: true });

  const wait = async operation => {
    checkStopped(signal);
    const value = await Promise.race([operation, cancelled]);
    checkStopped(signal);
    return value;
  };

  try {
    const imageParts = await wait(Promise.all(images.map(file => (options.imageContent || geminiImageContent)(file, { signal }))));
    progress.phase('正在启动 Antigravity 会话');
    const env = { ...process.env, ...(options.env || {}) };

    client = (options.createClient || (opts => new GeminiAcpClient(opts)))({
      cwd: workspace.dir,
      env,
      runtime: options.runtime,
      spawn: options.spawn,
    });

    await wait(client.initialize(30000));
    const session = await wait(client.request('session/new', { cwd: workspace.dir, mcpServers: [] }, 30000));
    sessionId = session?.sessionId || '';
    if (!sessionId) throw failure('Antigravity CLI 未返回有效会话');

    const availableModels = Array.isArray(session?.models?.availableModels) ? session.models.availableModels : [];
    const targetModelId = resolveAgyModelId(model, effort, availableModels);
    if (session?.models?.currentModelId !== targetModelId) {
      await wait(client.request('session/set_model', { sessionId, modelId: targetModelId }, 15000));
    }

    let finalText = '';
    let receivedChars = 0;
    let thinking = false;
    client.on('notification', message => {
      if (message.method !== 'session/update') return;
      const update = message.params?.update;
      if (!update || (message.params?.sessionId && message.params.sessionId !== sessionId)) return;
      if (update.sessionUpdate === 'agent_thought_chunk') {
        if (!thinking) {
          thinking = true;
          progress.phase('正在深度思考');
        }
      } else if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' && typeof update.content.text === 'string') {
        finalText += update.content.text;
        receivedChars = finalText.length;
        progress.phase(`正在生成 JSON（已接收 ${receivedChars} 字）`);
      }
    });

    const fullPrompt = [
      '【最高优先级系统规则】',
      system || '',
      '重要约束：禁止调用任何工具、命令、文件读写、搜索或子代理；只基于本次附带的图片和文字直接作答。仅输出一个严格符合下方 JSON Schema 的纯 JSON 对象，不要输出 Markdown 代码块，不要输出额外解释或内部思考过程。',
      `JSON Schema：${JSON.stringify(schema)}`,
      '',
      '【本次任务】',
      prompt,
      '',
      '请直接输出符合上述 JSON Schema 的纯 JSON 对象。',
    ].join('\n');

    progress.phase('已提交题目，等待 Gemini 响应');
    const promptResult = await wait(client.request('session/prompt', {
      sessionId,
      prompt: [
        ...imageParts,
        { type: 'text', text: fullPrompt },
      ],
    }, timeout));

    if (promptResult?.stopReason === 'cancelled') throw stoppedError();
    if (promptResult?.stopReason === 'max_tokens') throw failure('Gemini 输出达到长度限制，请缩小范围后重试');

    progress.phase('已接收完成，正在校验答案');
    const parsed = parseGeminiJsonText(finalText);
    const data = validateStrictOutput(parsed, schema);
    checkStopped(signal);

    return {
      data,
      usage: safeUsage(promptResult),
      model: targetModelId,
    };
  } catch (error) {
    if (error?.code === 'MODEL_OUTPUT_DATA') throw outputError(error.message);
    throw mapGeminiError(error);
  } finally {
    signal?.removeEventListener('abort', cancel);
    progress.close();
    await client?.close();
    await workspace.cleanup();
  }
}
