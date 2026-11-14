import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { imageMime } from './local-store.mjs';
import { validateOutput } from './qwen.mjs';

export const MAGPIE_DEFAULT_BASE_URL = 'http://127.0.0.1:3425/v1';
export const MAGPIE_DEFAULT_API_KEY = 'magpie';
export const MAGPIE_DEFAULT_MODEL = 'minimax-cn/MiniMax-M3.1-Flash';
export const MAGPIE_DEFAULT_EFFORT = 'high';
export const MAGPIE_PROVIDER = 'magpie';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_FINAL_CONTENT_BYTES = 2 * 1024 * 1024;
const MODEL_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]{0,199}$/;
const EFFORT_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;

class MagpieError extends Error {}
const failure = message => new MagpieError(message);
const outputError = message => Object.assign(failure(message), { code: 'MODEL_OUTPUT_DATA' });

function stoppedError() {
  const error = failure('已停止本次请求');
  error.name = 'AbortError';
  return error;
}

function checkStopped(signal) {
  if (signal?.aborted) throw stoppedError();
}

function validateBaseUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) throw failure('Magpie 网关地址无效');
  let url;
  try { url = new URL(value.trim()); } catch { throw failure('Magpie 网关地址无效'); }
  const host = url.hostname.toLowerCase();
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(host)
    || url.username || url.password || url.search || url.hash) {
    throw failure('Magpie 网关仅支持本机 HTTP 地址');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.toString().replace(/\/+$/, '');
}

function validateModel(model) {
  if (typeof model !== 'string' || !MODEL_PATTERN.test(model)) throw failure('请选择有效的 Magpie 模型');
  return model;
}

function validateEffort(effort) {
  if (typeof effort !== 'string' || !EFFORT_PATTERN.test(effort)) throw failure('Magpie 思考等级无效');
  return effort;
}

export function magpieSettings(overrides = {}) {
  const baseUrl = validateBaseUrl(overrides.baseUrl || process.env.MAGPIE_BASE_URL || MAGPIE_DEFAULT_BASE_URL);
  const apiKey = overrides.apiKey ?? process.env.MAGPIE_API_KEY ?? MAGPIE_DEFAULT_API_KEY;
  if (typeof apiKey !== 'string' || !apiKey || apiKey.length > 512 || /\s/.test(apiKey)) throw failure('Magpie 网关密钥格式无效');
  return {
    baseUrl,
    apiKey,
    model: overrides.model || process.env.MAGPIE_MODEL || MAGPIE_DEFAULT_MODEL,
    defaultEffort: overrides.defaultEffort || process.env.MAGPIE_EFFORT || MAGPIE_DEFAULT_EFFORT,
  };
}

export function publicMagpieSettings(overrides = {}) {
  const settings = magpieSettings(overrides);
  return { baseUrl: settings.baseUrl, model: settings.model, defaultEffort: settings.defaultEffort, configured: true };
}

function bounded(signal, timeout, message) {
  checkStopped(signal);
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 1200000) throw failure('Magpie 等待时限无效');
  const controller = new AbortController();
  let timedOut = false;
  let rejectStopped;
  const stopped = new Promise((resolve, reject) => { rejectStopped = reject; });
  stopped.catch(() => {});
  const interrupted = () => rejectStopped(signal?.aborted ? stoppedError() : failure(message));
  const cancel = () => controller.abort(stoppedError());
  controller.signal.addEventListener('abort', interrupted, { once: true });
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(failure(message));
  }, timeout);
  return {
    signal: controller.signal,
    async wait(operation) {
      const result = await Promise.race([operation, stopped]);
      checkStopped(signal);
      if (timedOut) throw failure(message);
      return result;
    },
    fail(error) {
      if (signal?.aborted) return stoppedError();
      if (timedOut || error?.name === 'AbortError' || error?.name === 'TimeoutError') return failure(message);
      if (error instanceof MagpieError) return error;
      let cause = error;
      for (let depth = 0; cause && depth < 4; depth++, cause = cause.cause) {
        if (['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'].includes(cause.code)) {
          return failure('无法连接 Magpie 本地网关，请确认 Magpie 正在运行');
        }
      }
      return failure('无法连接 Magpie 本地网关，请确认 Magpie 正在运行');
    },
    close() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      controller.signal.removeEventListener('abort', interrupted);
    },
  };
}

function responseHelp(status) {
  return {
    400: '请求参数不受支持，请核对模型的图片、JSON 与思考等级',
    401: 'Magpie 网关密钥无效',
    403: 'Magpie 拒绝访问该模型或路由组',
    404: 'Magpie 模型、接口或路由组不存在',
    408: 'Magpie 等待上游响应超时',
    413: '图片或请求数据超过网关限制',
    429: '额度耗尽、请求过于频繁，或路由组内没有可用模型',
    499: '上游模型中断了请求，通常是网络或代理断开，请重试或改用 Codex 通道',
    500: '上游模型处理失败，请重试或改用 Codex 通道',
    502: '上游模型连不上，网关无法连接模型服务，请检查网络或代理后重试，或改用 Codex 通道',
    503: '上游模型暂时不可用，请重试或改用 Codex 通道',
    504: '上游模型响应超时，请重试或改用 Codex 通道',
  }[status] || 'Magpie 或上游服务暂时不可用，请稍后重试';
}

async function requestJson(url, init, request, label, fetchImpl = fetch) {
  let response;
  try {
    response = await request.wait(fetchImpl(url, init));
  } catch (error) {
    throw request.fail(error);
  }
  if (!response.ok) throw failure(`${label}失败（HTTP ${response.status}）：${responseHelp(response.status)}`);
  try {
    return { response, value: await request.wait(response.json()) };
  } catch (error) {
    if (error instanceof MagpieError) throw error;
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || error?.name === 'SyntaxError') {
      throw error?.name === 'SyntaxError' ? failure(`${label}返回的响应 JSON 格式异常，请重试`) : request.fail(error);
    }
    throw request.fail(error);
  }
}

function sanitizeModel(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const id = value.id;
  if (typeof id !== 'string' || !MODEL_PATTERN.test(id)) return null;
  const input = Array.isArray(value.modalities?.input) ? value.modalities.input.filter(item => typeof item === 'string') : [];
  const levels = Array.isArray(value.supported_reasoning_levels)
    ? value.supported_reasoning_levels.map(item => item?.effort).filter(item => typeof item === 'string')
    : Array.isArray(value.reasoning_levels)
      ? value.reasoning_levels.filter(item => typeof item === 'string')
      : [];
  return {
    id,
    displayName: typeof value.display_name === 'string' ? value.display_name.slice(0, 200) : id,
    label: typeof value.magpie_label === 'string' ? value.magpie_label.slice(0, 300) : '',
    provider: typeof value.owned_by === 'string' ? value.owned_by.slice(0, 100) : '',
    input,
    reasoning: value.reasoning === true,
    reasoningLevels: [...new Set(levels)],
    maxOutputTokens: Number.isSafeInteger(value.max_output_tokens) && value.max_output_tokens > 0 ? value.max_output_tokens : undefined,
  };
}

export async function listMagpieModels({ signal, timeout = 10000, fetch: fetchImpl = fetch, ...settings } = {}) {
  const config = magpieSettings(settings);
  const request = bounded(signal, timeout, '读取 Magpie 模型超时，请稍后重试');
  try {
    const { value } = await requestJson(`${config.baseUrl}/models`, {
      method: 'GET',
      redirect: 'error',
      signal: request.signal,
      headers: { Authorization: `Bearer ${config.apiKey}`, Accept: 'application/json' },
    }, request, '读取 Magpie 模型', fetchImpl);
    if (!value || !Array.isArray(value.data)) throw failure('Magpie 模型列表格式异常');
    return value.data.map(sanitizeModel).filter(item => item && item.input.includes('image'));
  } finally {
    request.close();
  }
}

export async function magpieImageContent(file, { signal } = {}) {
  checkStopped(signal);
  let bytes = readFileSync(file);
  let mime = imageMime(bytes);
  const fits = () => Math.ceil(bytes.length / 3) * 4 + `data:${mime};base64,`.length < MAX_IMAGE_BYTES;
  if (!fits() || !['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
    bytes = await sharp(bytes).rotate().flatten({ background: '#fff' }).jpeg({ quality: 90 }).toBuffer();
    mime = 'image/jpeg';
    checkStopped(signal);
    if (!fits()) bytes = await sharp(bytes).resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  }
  checkStopped(signal);
  if (!fits()) throw failure('图片压缩后仍超过 Magpie 单张 10MB 传输限制，请分成多张照片');
  return { type: 'input_image', image_url: `data:${mime};base64,${bytes.toString('base64')}`, detail: 'high' };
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

export function finalMagpieText(response) {
  if (response?.error) throw failure('Magpie 或上游模型返回服务错误，请检查模型与额度状态');
  if (response?.status !== 'completed') {
    throw failure(response?.status === 'incomplete' ? 'Magpie 输出达到限制或未完成，请缩小范围后重试' : 'Magpie 输出未正常完成，请重试');
  }
  if (!Array.isArray(response.output)) throw outputError('Magpie 响应格式异常');
  const messages = response.output.filter(item => item?.type === 'message' && item.role === 'assistant');
  if (messages.some(item => item.status && item.status !== 'completed')) throw failure('Magpie 消息未完成');
  const text = messages
    .flatMap(item => Array.isArray(item.content) ? item.content : [])
    .filter(item => item?.type === 'output_text' && typeof item.text === 'string')
    .map(item => item.text)
    .join('\n');
  if (!text.trim()) throw outputError('Magpie 没有返回分析内容');
  if (Buffer.byteLength(text, 'utf8') > MAX_FINAL_CONTENT_BYTES) throw failure('Magpie 返回答案过长，请拆分材料后重试');
  return text;
}

function safeUsage(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const usage = {};
  for (const name of ['input_tokens', 'output_tokens', 'total_tokens', 'prompt_tokens', 'completion_tokens']) {
    if (Number.isFinite(value[name]) && value[name] >= 0) usage[name] = value[name];
  }
  for (const [name, fields] of [['input_tokens_details', ['cached_tokens', 'cache_write_tokens']], ['output_tokens_details', ['reasoning_tokens']], ['prompt_tokens_details', ['cached_tokens']], ['completion_tokens_details', ['reasoning_tokens']]]) {
    for (const field of fields) {
      const count = value[name]?.[field];
      if (Number.isFinite(count) && count >= 0) usage[name] = { ...(usage[name] || {}), [field]: count };
    }
  }
  return Object.keys(usage).length ? usage : undefined;
}

function magpieProgress(onProgress, signal) {
  const started = Date.now();
  let closed = false;
  let phase = '正在准备图片';
  const emit = () => {
    if (closed || signal.aborted || typeof onProgress !== 'function') return;
    const elapsed = Math.max(0, Math.floor((Date.now() - started) / 1000));
    try { onProgress(`Magpie ${phase} · 已用时 ${elapsed} 秒`); } catch {}
  };
  const timer = setInterval(emit, 4000);
  timer.unref?.();
  emit();
  return {
    phase(value) { phase = value; emit(); },
    close() { closed = true; clearInterval(timer); },
  };
}

export async function magpieJson({
  images = [],
  model,
  effort = MAGPIE_DEFAULT_EFFORT,
  system,
  prompt,
  schema,
  timeout = 1200000,
  maxOutputTokens = 32768,
  signal,
  onProgress,
}, options = {}) {
  checkStopped(signal);
  const settings = options.settings || magpieSettings();
  validateModel(model);
  validateEffort(effort);
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw failure('Magpie 输出格式定义无效');
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens <= 0 || maxOutputTokens > 524288) throw failure('Magpie 输出长度设置无效');
  if (typeof prompt !== 'string' || !prompt.trim()) throw failure('Magpie 请求内容为空');
  const request = bounded(signal, timeout, 'Magpie 请求超时，请稍后重试');
  const progress = magpieProgress(onProgress, request.signal);
  try {
    const content = await request.wait(Promise.all(images.map(file => (options.imageContent || magpieImageContent)(file, { signal: request.signal }))));
    content.push({ type: 'input_text', text: prompt });
    progress.phase('正在连接网关');
    const body = {
      model,
      instructions: `${system || ''}\n仅输出 JSON 对象，不输出 Markdown，不包含思考过程。必须满足以下 JSON Schema：${JSON.stringify(schema)}`,
      input: [{ role: 'user', content }],
      text: { format: { type: 'json_schema', name: 'response', schema } },
      max_output_tokens: maxOutputTokens,
      stream: false,
      store: false,
    };
    if (effort !== 'standard' && effort !== 'auto' && effort !== 'none') body.reasoning = { effort };
    const { response, value: result } = await requestJson(`${settings.baseUrl}/responses`, {
      method: 'POST',
      redirect: 'error',
      signal: request.signal,
      headers: {
        Authorization: `Bearer ${settings.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    }, request, 'Magpie 请求', options.fetch || fetch);
    progress.phase('已连接，正在校验答案');
    let value;
    try {
      value = JSON.parse(finalMagpieText(result).trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch (error) {
      if (error instanceof MagpieError) throw error;
      throw outputError('Magpie 未返回有效 JSON，请重试或改用普通模式');
    }
    const data = validateStrictOutput(value, schema);
    checkStopped(signal);
    return {
      data,
      usage: safeUsage(result.usage),
      provider: response.headers?.get?.('x-magpie-provider') || '',
      model: response.headers?.get?.('x-magpie-model') || result.model || model,
    };
  } catch (error) {
    if (error?.code === 'MODEL_OUTPUT_DATA') throw outputError(error.message);
    throw request.fail(error);
  } finally {
    progress.close();
    request.close();
  }
}
