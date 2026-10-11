import { readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { imageMime } from './local-store.mjs';
import { validateOutput } from './qwen.mjs';

export const MINIMAX_BASE_URL = 'https://api.minimax.cn/v1';
export const MINIMAX_LEGACY_URL = 'https://api.minimaxi.com/v1';
export const MINIMAX_MODELS = ['MiniMax-M3', 'MiniMax-M3.1-Flash-Preview'];
export const MINIMAX_SUBSCRIPTION_URL = 'https://www.minimax.cn/v1/token_plan/remains';
const allowedUrls = new Set([MINIMAX_BASE_URL, MINIMAX_LEGACY_URL]);
const subscriptionCache = new Map();
class MiniMaxError extends Error {}
const error = message => new MiniMaxError(message);
const outputError = message => Object.assign(error(message),{code:'MODEL_OUTPUT_DATA'});

function validateModel(model) {
  if (!MINIMAX_MODELS.includes(model)) throw error('请选择已验证支持图片的 MiniMax 模型');
  return model;
}
function validateKey(apiKey) {
  if (typeof apiKey !== 'string' || apiKey.length > 512 || /\s/.test(apiKey)) throw error('API Key 格式无效，不应包含空格或换行');
}
function requireSubscriptionKey(apiKey) {
  if (!apiKey.startsWith('sk-cp')) throw error('当前密钥不是 MiniMax 订阅 Key；请在 M Plan 页面复制 sk-cp 开头的订阅密钥，本软件不会改用余额付费接口');
}
function validateUrl(baseUrl) {
  if (!allowedUrls.has(baseUrl)) throw error('仅支持指定的 MiniMax 官方国内接口地址');
}
function stoppedError() {
  const value = error('已停止本次请求'); value.name = 'AbortError'; return value;
}
function checkStopped(signal) { if (signal?.aborted) throw stoppedError(); }

// Only fixed PowerShell code is placed in process arguments. The credential travels
// through the child's stdin and is never written to a plaintext file.
function dpapi(operation, value) {
  if (process.platform !== 'win32') throw error('MiniMax 密钥目前使用 Windows 用户加密，请在 Windows 软件中配置');
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $request=[Console]::In.ReadToEnd() | ConvertFrom-Json; $entropy=[Text.Encoding]::UTF8.GetBytes('math-error-notebook:minimax:v1'); if ($request.operation -eq 'protect') { $bytes=[Text.Encoding]::UTF8.GetBytes($request.value); $result=[Security.Cryptography.ProtectedData]::Protect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($result)); } elseif ($request.operation -eq 'unprotect') { $bytes=[Convert]::FromBase64String($request.value); $result=[Security.Cryptography.ProtectedData]::Unprotect($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Text.Encoding]::UTF8.GetString($result)); } else { exit 2; }`;
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    input: JSON.stringify({ operation, value }), encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0 || !result.stdout.trim()) throw error(operation === 'protect' ? 'MiniMax 密钥本机加密失败，配置未保存' : 'MiniMax 密钥无法解密，请使用原 Windows 用户或重新填写密钥');
  return result.stdout.trim();
}
function readSaved(root) {
  try {
    const saved = JSON.parse(readFileSync(path.join(root, 'minimax-settings.json'), 'utf8'));
    if (!saved || saved.version !== 1 || saved.encryption !== 'dpapi-current-user' || typeof saved.apiKeyEncrypted !== 'string') throw new Error();
    validateUrl(saved.baseUrl); validateModel(saved.model); return saved;
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw error('MiniMax 本机配置无法读取，请重新配置');
  }
}
function publicSaved(saved) {
  const fresh = Boolean(saved.subscriptionVerified && (!saved.expiresAt || saved.expiresAt > Date.now()));
  return {
    baseUrl: saved.baseUrl || MINIMAX_BASE_URL, model: saved.model || 'MiniMax-M3',
    configured: Boolean(saved.apiKeyEncrypted), subscriptionVerified: fresh,
    available: Boolean(fresh && saved.available),
    models: [...MINIMAX_MODELS],
    entitlementMessage: saved.apiKeyEncrypted ? (fresh ? (saved.entitlementMessage || '订阅额度已验证') : '密钥已保存，但尚未确认可用订阅额度，请检查套餐状态') : '请先配置 MiniMax 订阅密钥',
  };
}
export function publicMiniMaxSettings(root = 'data') { return publicSaved(readSaved(root)); }
export function minimaxSettings(root = 'data', options = {}) {
  const saved = readSaved(root);
  return { ...publicSaved(saved), apiKey: saved.apiKeyEncrypted ? (options.decrypt || (value => dpapi('unprotect', value)))(saved.apiKeyEncrypted) : '' };
}

function milliseconds(value) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value < 100000000000 ? value * 1000 : value;
}
export function parseMiniMaxSubscription(response, now = Date.now()) {
  if (response?.base_resp?.status_code !== 0 || !Array.isArray(response.model_remains)) throw error('MiniMax 订阅查询未成功，请检查密钥和套餐状态');
  const row = response.model_remains.find(item => item?.model_name === 'general');
  const intervalTotal = Number(row?.current_interval_total_count || 0), intervalUsed = Number(row?.current_interval_usage_count || 0);
  const weeklyTotal = Number(row?.current_weekly_total_count || 0), weeklyUsed = Number(row?.current_weekly_usage_count || 0);
  const expiresAt = milliseconds(row?.end_time);
  const unexpired = !expiresAt || expiresAt > now;
  const intervalStatus = row?.current_interval_status, weeklyStatus = row?.current_weekly_status;
  // Official status enum: 1 normal, 2 exhausted, 3 unlimited. Zero counts
  // can be normal/unlimited; the wholly-unlimited zero row denotes no service.
  const notIncluded = intervalStatus === 3 && weeklyStatus === 3 && intervalTotal === 0 && weeklyTotal === 0;
  const subscriptionVerified = Boolean(row && [1,2,3].includes(intervalStatus) && [1,2,3].includes(weeklyStatus) && !notIncluded && unexpired);
  const remaining = (status, total, used, percent) => status === 3 || (status === 1 && (total > 0 ? used < total : Number(percent) > 0));
  const available = Boolean(subscriptionVerified && remaining(intervalStatus, intervalTotal, intervalUsed, row.current_interval_remaining_percent) && remaining(weeklyStatus, weeklyTotal, weeklyUsed, row.current_weekly_remaining_percent));
  return {
    authenticated: true, subscriptionVerified, available, models: [...MINIMAX_MODELS], checkedAt: now, expiresAt,
    entitlementMessage: !subscriptionVerified ? '检测到密钥有效，但未确认可用订阅额度，请检查套餐是否已开通或到期' : available ? '订阅额度已验证，可以使用 MiniMax 图片模型' : '已确认订阅套餐，但当前额度已用完，请等待额度恢复',
  };
}

function bounded(signal, timeout, message) {
  checkStopped(signal);
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 1200000) throw error('MiniMax 等待时限无效');
  const controller = new AbortController(); let timedOut = false, rejectStopped;
  const stopped = new Promise((resolve, reject) => { rejectStopped = reject; }); stopped.catch(() => {});
  const interrupted = () => rejectStopped(signal?.aborted ? stoppedError() : error(message));
  const cancel = () => controller.abort(stoppedError());
  controller.signal.addEventListener('abort', interrupted, { once: true }); signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(error(message)); }, timeout);
  return {
    signal: controller.signal,
    async wait(promise) { const result = await Promise.race([promise, stopped]); checkStopped(signal); if (timedOut) throw error(message); return result; },
    fail(e) {
      if (signal?.aborted) return stoppedError();
      if (timedOut || e?.name === 'AbortError' || e?.name === 'TimeoutError') return error(message);
      if (e instanceof MiniMaxError) return e;
      // Inspect only a known transport code; upstream messages, URLs and causes
      // can contain credentials and must never reach task history or the UI.
      let cause = e;
      for (let depth = 0; cause && depth < 4; depth++, cause = cause.cause) {
        const messages = {
          UND_ERR_HEADERS_TIMEOUT: 'MiniMax 等待首次响应超时，请稍后重试',
          UND_ERR_BODY_TIMEOUT: 'MiniMax 响应中断：等待数据超时，请重试',
          UND_ERR_SOCKET: 'MiniMax 数据连接中断，请检查网络后重试',
          ECONNRESET: 'MiniMax 数据连接中断，请检查网络后重试',
          ENOTFOUND: '无法解析 MiniMax 接口地址，请检查网络后重试',
        };
        const help = Object.hasOwn(messages, cause.code) ? messages[cause.code] : undefined;
        if (help) return error(help);
      }
      return error('无法连接 MiniMax 接口或返回内容异常，请检查网络后重试');
    },
    close() { clearTimeout(timer); signal?.removeEventListener('abort', cancel); controller.signal.removeEventListener('abort', interrupted); },
  };
}
function cacheId(apiKey) { return createHash('sha256').update(apiKey).digest('hex'); }
export async function testMiniMaxSubscription(apiKey, options = {}) {
  validateKey(apiKey); if (!apiKey) throw error('请先保存 MiniMax API Key'); requireSubscriptionKey(apiKey); checkStopped(options.signal);
  const now = Date.now(), id = cacheId(apiKey), cached = subscriptionCache.get(id);
  if (options.cached && cached && now - cached.checkedAt < 60000 && (!cached.expiresAt || cached.expiresAt > now)) return { ...cached, models: [...cached.models] };
  const request = bounded(options.signal, options.timeout || 15000, 'MiniMax 订阅查询超时，请稍后重试');
  try {
    const response = await request.wait((options.fetch || fetch)(MINIMAX_SUBSCRIPTION_URL, {
      method: 'GET', redirect: 'error', signal: request.signal, headers: { Authorization: `Bearer ${apiKey}` },
    }));
    if (!response.ok) throw error(`MiniMax 订阅查询失败（HTTP ${response.status}）：${[401,403].includes(response.status) ? '密钥无效或无权访问订阅信息' : '服务暂时不可用，请稍后重试'}`);
    const result = parseMiniMaxSubscription(await request.wait(response.json()));
    // Fake transports never populate the real request cache.
    if (!options.fetch) { if (subscriptionCache.size > 32) subscriptionCache.clear(); subscriptionCache.set(id, result); }
    return result;
  } catch (e) { throw request.fail(e); } finally { request.close(); }
}
export async function saveMiniMaxSettings({ model, apiKey, baseUrl = MINIMAX_BASE_URL }, root = 'data', options = {}) {
  validateModel(model); validateKey(apiKey); validateUrl(baseUrl);
  const previous = readSaved(root);
  if (!apiKey && !previous.apiKeyEncrypted) throw error('首次配置需要填写 MiniMax API Key');
  if (apiKey) requireSubscriptionKey(apiKey);
  const checkedKey = apiKey || (options.decrypt || (value => dpapi('unprotect', value)))(previous.apiKeyEncrypted);
  const subscription = await testMiniMaxSubscription(checkedKey, options);
  checkStopped(options.signal);
  if (!apiKey) {
    const current = readSaved(root);
    if (current.apiKeyEncrypted !== previous.apiKeyEncrypted || current.model !== previous.model || current.baseUrl !== previous.baseUrl) throw error('MiniMax 配置已被其他操作更新，请重新保存');
  }
  const encrypted = apiKey ? (options.encrypt || (value => dpapi('protect', value)))(apiKey) : previous.apiKeyEncrypted;
  if (typeof encrypted !== 'string' || !encrypted || encrypted === apiKey) throw error('MiniMax 密钥本机加密失败，配置未保存');
  const saved = { version: 1, encryption: 'dpapi-current-user', apiKeyEncrypted: encrypted, baseUrl, model, subscriptionVerified: subscription.subscriptionVerified, available: subscription.available, checkedAt: subscription.checkedAt, expiresAt: subscription.expiresAt, entitlementMessage: subscription.entitlementMessage };
  writeSaved(saved, root);
  return publicSaved(saved);
}
function writeSaved(saved, root) {
  mkdirSync(root, { recursive: true });
  const target = path.join(root, 'minimax-settings.json'), temp = path.join(root, `minimax-settings-${randomUUID()}.tmp`);
  try { writeFileSync(temp, JSON.stringify(saved), { mode: 0o600 }); renameSync(temp, target); }
  catch { try { unlinkSync(temp); } catch {} throw error('MiniMax 本机配置保存失败'); }
}
// end_time is the current quota window boundary, not subscription expiry.
// Rechecking updates its metadata so a reset window can become available again.
export async function refreshMiniMaxSettings(root = 'data', options = {}) {
  const previous = readSaved(root);
  if (!previous.apiKeyEncrypted) throw error('请先保存 MiniMax 订阅 API Key');
  const apiKey = (options.decrypt || (value => dpapi('unprotect', value)))(previous.apiKeyEncrypted);
  const subscription = await testMiniMaxSubscription(apiKey, options);
  checkStopped(options.signal);
  const current = readSaved(root);
  // A settings save that completed while the network request was pending wins.
  if (current.apiKeyEncrypted !== previous.apiKeyEncrypted || current.baseUrl !== previous.baseUrl || current.model !== previous.model || Number(current.checkedAt || 0) > subscription.checkedAt) return publicSaved(current);
  const refreshed = {
    ...current, subscriptionVerified: subscription.subscriptionVerified, available: subscription.available,
    checkedAt: subscription.checkedAt, expiresAt: subscription.expiresAt, entitlementMessage: subscription.entitlementMessage,
  };
  writeSaved(refreshed, root);
  return publicSaved(refreshed);
}

export function finalMiniMaxText(response) {
  if (response?.base_resp && response.base_resp.status_code !== 0) throw error('MiniMax 返回服务错误，请检查模型与套餐状态');
  const choice = response?.choices?.[0];
  if (!choice || choice.message?.role !== 'assistant') throw outputError('MiniMax 响应格式异常');
  if (choice.finish_reason === 'length') throw error('MiniMax 输出达到长度限制，请缩小范围后重试');
  if (choice.finish_reason !== 'stop') throw error('MiniMax 输出未正常完成，请重试');
  const content = choice.message.content;
  if (typeof content !== 'string' || !content.trim()) throw outputError('MiniMax 没有返回分析内容');
  // reasoning_content is deliberately never read or persisted.
  return content;
}
export async function minimaxImageContent(file, { signal } = {}) {
  checkStopped(signal); let bytes = readFileSync(file), mime = imageMime(bytes);
  const limit = 10 * 1024 * 1024;
  const fits = () => Math.ceil(bytes.length / 3) * 4 + `data:${mime};base64,`.length < limit;
  if (!fits() || !['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
    bytes = await sharp(bytes).rotate().flatten({ background: '#fff' }).jpeg({ quality: 90 }).toBuffer(); mime = 'image/jpeg'; checkStopped(signal);
    if (!fits()) bytes = await sharp(bytes).resize({ width: 4096, height: 4096, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  }
  checkStopped(signal); if (!fits()) throw error('图片压缩后仍超过 MiniMax 单张 10MB 传输限制，请分成多张照片');
  return { type: 'image_url', image_url: { url: `data:${mime};base64,${bytes.toString('base64')}`, detail: 'high' } };
}
function validateStrictOutput(value, schema, location = '结果') {
  const invalid = () => { throw outputError(`模型返回格式不符合要求：${location}，请重试`); };
  validateOutput(value, schema, location);
  if (schema.type === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties || {}, key)) { if (schema.additionalProperties === false) invalid(); }
      else validateStrictOutput(item, schema.properties[key], `${location}.${key}`);
    }
  } else if (schema.type === 'array') {
    if ((schema.minItems !== undefined && value.length < schema.minItems) || (schema.maxItems !== undefined && value.length > schema.maxItems)) invalid();
    value.forEach((item, index) => validateStrictOutput(item, schema.items, `${location}[${index}]`));
  } else if (schema.type === 'string') {
    if ((schema.minLength !== undefined && value.length < schema.minLength) || (schema.maxLength !== undefined && value.length > schema.maxLength)) invalid();
  }
  return value;
}

const MAX_STREAM_EVENT_CHARS = 1024 * 1024;
const MAX_FINAL_CONTENT_BYTES = 2 * 1024 * 1024;

function miniMaxProgress(onProgress, signal) {
  const started = Date.now(); let closed = false, phase = '正在校验订阅并准备图片', characters = 0;
  const emit = () => {
    if (closed || signal.aborted || typeof onProgress !== 'function') return;
    const elapsed = Math.max(0, Math.floor((Date.now() - started) / 1000));
    // Only phase, elapsed time and final-answer length are displayed. Neither
    // reasoning text nor any part of the answer is a progress message.
    try { onProgress(`MiniMax ${phase} · 已用时 ${elapsed} 秒${characters ? ` · 已接收 ${characters} 字符` : ''}`); } catch {}
  };
  const timer = setInterval(emit, 4000); timer.unref?.(); emit();
  return {
    phase(value) { phase = value; },
    firstEvent() { phase = '已连接，正在处理图片和整理答案'; emit(); },
    content(count, first) { characters = count; phase = '正在接收并校验答案'; if (first) emit(); },
    close() { closed = true; clearInterval(timer); },
  };
}

function safeStreamUsage(value, previous) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return previous;
  const usage = { ...(previous || {}) };
  for (const name of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
    if (Number.isFinite(value[name]) && value[name] >= 0) usage[name] = value[name];
  }
  for (const [name, fields] of [['prompt_tokens_details', ['cached_tokens']], ['completion_tokens_details', ['reasoning_tokens']]]) {
    for (const field of fields) {
      const count = value[name]?.[field];
      if (Number.isFinite(count) && count >= 0) usage[name] = { ...(usage[name] || {}), [field]: count };
    }
  }
  return Object.keys(usage).length ? usage : previous;
}

async function readMiniMaxStream(response, request, progress) {
  if (!response.body?.getReader) throw error('MiniMax 返回的数据流格式异常，请重试');
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '', skipLF = false, dataLines = [], eventCharacters = 0;
  let receivedEvent = false, finished = false, done = false, usage, contentBytes = 0, contentCharacters = 0;
  const content = [];
  const invalid = () => { throw error('MiniMax 返回的数据流格式异常，请重试'); };
  const dispatch = () => {
    if (!dataLines.length) return;
    const payload = dataLines.join('\n'); dataLines = []; eventCharacters = 0;
    if (!payload.trim()) return;
    if (payload.trim() === '[DONE]') {
      if (!finished) throw error('MiniMax 输出未正常完成，请重试');
      done = true; return;
    }
    let chunk; try { chunk = JSON.parse(payload); } catch { invalid(); }
    if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) invalid();
    if (chunk.error || (chunk.base_resp && chunk.base_resp.status_code !== 0)) throw error('MiniMax 返回服务错误，请检查模型与套餐状态');
    if (!receivedEvent) { receivedEvent = true; progress.firstEvent(); }
    usage = safeStreamUsage(chunk.usage, usage);
    if (!Array.isArray(chunk.choices)) invalid();
    for (const choice of chunk.choices) {
      if (!choice || typeof choice !== 'object') invalid();
      if (choice.index !== undefined && choice.index !== 0) continue;
      const delta = choice.delta;
      if (!delta || typeof delta !== 'object' || Array.isArray(delta)) invalid();
      if (delta.role !== undefined && delta.role !== 'assistant') invalid();
      // Intentionally never inspect reasoning_content or reasoning_details.
      if (delta.content !== undefined && delta.content !== null) {
        if (typeof delta.content !== 'string') invalid();
        if (delta.content) {
          if (finished) throw error('MiniMax 输出结束后仍返回答案内容，请重试');
          contentBytes += Buffer.byteLength(delta.content, 'utf8');
          if (contentBytes > MAX_FINAL_CONTENT_BYTES) throw error('MiniMax 返回答案过长，请拆分材料后重试');
          const first = contentCharacters === 0; contentCharacters += delta.content.length;
          content.push(delta.content); progress.content(contentCharacters, first);
        }
      }
      if (choice.finish_reason === 'length') throw error('MiniMax 输出达到长度限制，请缩小范围后重试');
      if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
        if (choice.finish_reason !== 'stop') throw error('MiniMax 输出未正常完成，请重试');
        finished = true;
      }
    }
  };
  const line = value => {
    if (!value) { dispatch(); return; }
    if (value.startsWith(':')) return;
    const colon = value.indexOf(':'), field = colon < 0 ? value : value.slice(0, colon);
    if (field !== 'data') return;
    let data = colon < 0 ? '' : value.slice(colon + 1); if (data.startsWith(' ')) data = data.slice(1);
    eventCharacters += data.length + 1;
    if (eventCharacters > MAX_STREAM_EVENT_CHARS) throw error('MiniMax 数据流事件过长，请拆分材料后重试');
    dataLines.push(data);
  };
  const decode = (bytes, final = false) => {
    let text; try { text = decoder.decode(bytes, { stream: !final }); } catch { invalid(); }
    if (skipLF && text.length) { if (text[0] === '\n') text = text.slice(1); skipLF = false; }
    pending += text;
    let begin = 0;
    for (let index = 0; index < pending.length; index++) {
      const char = pending[index];
      if (char !== '\r' && char !== '\n') continue;
      line(pending.slice(begin, index));
      if (done) { pending = ''; return; }
      if (char === '\r') {
        if (pending[index + 1] === '\n') index++;
        else if (index === pending.length - 1) skipLF = true;
      }
      begin = index + 1;
    }
    pending = pending.slice(begin);
    if (pending.length > MAX_STREAM_EVENT_CHARS) throw error('MiniMax 数据流事件过长，请拆分材料后重试');
  };
  try {
    while (!done) {
      const next = await request.wait(reader.read());
      if (next.done) {
        decode(undefined, true);
        // EOF is allowed after an explicit stop event. An incomplete last SSE
        // frame, including a partial usage frame, is never silently committed.
        if (pending.length || dataLines.length || !finished) throw error('MiniMax 数据流提前结束，答案未完整接收，请重试');
        break;
      }
      decode(next.value);
    }
    return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: content.join('') } }], usage };
  } finally {
    // Some injected or broken transports ignore AbortSignal and never settle
    // cancel(); never await them. Releasing the lock also rejects a pending read.
    try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
    try { reader.releaseLock(); } catch {}
  }
}

export async function minimaxJson({ images = [], model, effort = 'thinking', system, prompt, schema, timeout = 600000, maxOutputTokens = 32768, signal, onProgress }, options = {}) {
  checkStopped(signal);
  const settings = options.settings || minimaxSettings();
  if (!settings.apiKey) throw error('请先在 MiniMax 配置中保存 API Key');
  validateModel(model); validateUrl(settings.baseUrl); validateKey(settings.apiKey); requireSubscriptionKey(settings.apiKey);
  const flash = model === 'MiniMax-M3.1-Flash-Preview';
  if (!(flash ? ['low', 'medium', 'high', 'xhigh', 'max'] : ['standard', 'thinking']).includes(effort)) throw error(flash ? 'MiniMax-M3.1 仅支持 low、medium、high、xhigh、max 思考等级' : 'MiniMax-M3 仅支持普通或自动深度思考模式');
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens <= 0 || maxOutputTokens > 65536) throw error('MiniMax 输出长度设置无效');
  const request = bounded(signal, timeout, 'MiniMax 请求超时，请稍后重试');
  const progress = miniMaxProgress(onProgress, request.signal);
  try {
    const subscription = await request.wait((options.verifySubscription || testMiniMaxSubscription)(settings.apiKey, { fetch: options.fetch, signal: request.signal, cached: true }));
    if (!subscription.subscriptionVerified || !subscription.available) throw error(subscription.entitlementMessage || '尚未确认可用 MiniMax 订阅额度，请先检查套餐状态');
    const content = await request.wait(Promise.all(images.map(file => (options.imageContent || minimaxImageContent)(file, { signal: request.signal }))));
    content.push({ type: 'text', text: prompt });
    progress.phase('正在连接并等待服务响应');
    const response = await request.wait((options.fetch || fetch)(`${settings.baseUrl}/chat/completions`, {
      method: 'POST', redirect: 'error', signal: request.signal,
      headers: { Authorization: `Bearer ${settings.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [
        { role: 'system', content: `${system}\n仅输出 JSON 对象，不输出 Markdown，不包含思考过程。必须满足以下 JSON Schema：${JSON.stringify(schema)}` },
        { role: 'user', content },
      ], stream: true, stream_options: { include_usage: true }, reasoning_split: true, thinking: { type: flash || effort === 'thinking' ? 'adaptive' : 'disabled' }, ...(flash ? { reasoning_effort: effort } : {}), max_tokens: maxOutputTokens }),
    }));
    if (!response.ok) {
      const help = { 400: '请求参数不受支持，请核对模型的图片和思考模式支持', 401: 'API Key 无效', 403: '无权访问该模型，请检查套餐开通状态', 404: '模型或接口不存在', 429: '额度不足或请求过于频繁' };
      throw error(`MiniMax 请求失败（HTTP ${response.status}）：${help[response.status] || '服务暂时不可用，请稍后重试'}`);
    }
    progress.phase('已连接，正在等待答案数据');
    const eventStream = response.headers?.get?.('content-type')?.toLowerCase().startsWith('text/event-stream');
    let result;
    if (eventStream) result = await readMiniMaxStream(response, request, progress);
    else {
      // A few compatible endpoints return a single JSON response despite
      // stream:true. Its final stop and schema are checked just as strictly.
      try { result = await request.wait(response.json()); }
      catch (e) { if (e instanceof SyntaxError) throw error('MiniMax 返回的响应 JSON 格式异常，请重试'); throw e; }
    }
    let value;
    try {
      const text = finalMiniMaxText(result);
      if (Buffer.byteLength(text, 'utf8') > MAX_FINAL_CONTENT_BYTES) throw error('MiniMax 返回答案过长，请拆分材料后重试');
      value = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
    }
    catch (e) { if (e instanceof MiniMaxError) throw e; throw outputError('MiniMax 未返回有效 JSON，请重试或改用普通模式'); }
    const data = validateStrictOutput(value, schema); checkStopped(signal);
    return { data, usage: result.usage };
  } catch (e) {
    if (e?.code === 'MODEL_OUTPUT_DATA') throw outputError(e.message);
    throw request.fail(e);
  } finally { progress.close(); request.close(); }
}
