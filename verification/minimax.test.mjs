import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { getEventListeners } from 'node:events';
import sharp from 'sharp';
import { MINIMAX_BASE_URL, MINIMAX_LEGACY_URL, MINIMAX_SUBSCRIPTION_URL, minimaxJson, minimaxImageContent, finalMiniMaxText, publicMiniMaxSettings, minimaxSettings, saveMiniMaxSettings, refreshMiniMaxSettings, testMiniMaxSubscription, parseMiniMaxSubscription } from './minimax.mjs';

const key = 'sk-cp-dummy-test-secret';
const settings = { apiKey: key, baseUrl: MINIMAX_BASE_URL };
const schema = { type: 'object', properties: { answer: { type: 'string', minLength: 1 } }, required: ['answer'], additionalProperties: false };
const options = { images: ['mock.jpg'], model: 'MiniMax-M3', effort: 'thinking', system: '数学分析', prompt: '提取题干', schema };
const fakeImage = async () => ({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AA==', detail: 'high' } });
const quota = (overrides = {}) => ({ base_resp: { status_code: 0, status_msg: 'success' }, model_remains: [{ model_name: 'general', current_interval_total_count: 0, current_interval_usage_count: 0, current_weekly_total_count: 0, current_weekly_usage_count: 0, current_interval_status: 1, current_weekly_status: 3, current_interval_remaining_percent: 100, current_weekly_remaining_percent: 100, end_time: Date.now() + 3600000, ...overrides }] });
const output = text => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text, reasoning_content: 'private reasoning must not be saved' } }], usage: { total_tokens: 15 } });
const verified = async () => parseMiniMaxSubscription(quota());
const injected = (fetch, extra = {}) => ({ settings, imageContent: fakeImage, verifySubscription: verified, fetch, ...extra });
const stopped = e => e.name === 'AbortError' && e.message === '已停止本次请求' && !e.cause;
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
const encoder = new TextEncoder();
const streamChunk = (delta, finishReason = null) => ({ choices: [{ index: 0, delta, finish_reason: finishReason }] });
const event = (value, newline = '\n') => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}${newline}${newline}`;
function streamResponse(chunks, hooks = {}) {
  let index = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (index < chunks.length) { const chunk = chunks[index++]; controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk); }
      else if (hooks.error) controller.error(hooks.error);
      else controller.close();
    },
    cancel() { hooks.cancelled = (hooks.cancelled || 0) + 1; },
  });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

test('M3 sends native vision and adaptive thinking with final JSON only', async () => {
  const result = await minimaxJson(options, injected(async (url, init) => {
    assert.equal(url, MINIMAX_BASE_URL + '/chat/completions'); assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, `Bearer ${key}`);
    const body = JSON.parse(init.body); assert.equal(body.model, 'MiniMax-M3'); assert.equal(body.stream, true); assert.deepEqual(body.stream_options, { include_usage: true });
    assert.equal(body.reasoning_split, true); assert.deepEqual(body.thinking, { type: 'adaptive' });
    assert.equal(body.reasoning_effort, undefined); assert.equal(body.response_format, undefined); assert.equal(body.tools, undefined);
    assert.deepEqual(body.messages[1].content[0], await fakeImage()); assert.equal(body.messages[1].content[1].text, options.prompt);
    assert.ok(body.messages[0].content.includes('JSON Schema')); assert.ok(!init.body.includes(key));
    return Response.json(output('{"answer":"完整题干"}'));
  }));
  assert.deepEqual(result, { data: { answer: '完整题干' }, usage: { total_tokens: 15 } });
  assert.ok(!JSON.stringify(result).includes('reasoning'));
});
test('M3 standard disables thinking; M3.1 uses genuine effort and adaptive thinking', async () => {
  for (const [model, effort, thinking] of [['MiniMax-M3', 'standard', 'disabled'], ['MiniMax-M3.1-Flash-Preview', 'max', 'adaptive'], ['MiniMax-M3.1-Flash-Preview', 'low', 'adaptive']]) {
    await minimaxJson({ ...options, model, effort }, injected(async (url, init) => {
      const body = JSON.parse(init.body); assert.equal(body.thinking.type, thinking); assert.equal(body.reasoning_effort, model.includes('M3.1') ? effort : undefined);
      return Response.json(output('{"answer":"x"}'));
    }));
  }
  await assert.rejects(minimaxJson({ ...options, model: 'MiniMax-M3.1-Flash-Preview', effort: 'ultra' }, injected(() => { throw new Error(); })), /思考等级/);
  await assert.rejects(minimaxJson({ ...options, model: 'MiniMax-M2.7' }, injected(() => { throw new Error(); })), /图片/);
});
test('status1 normal zero counts with remaining percentage is valid; status3 zero all is absent', () => {
  const active = parseMiniMaxSubscription(quota()); assert.equal(active.subscriptionVerified, true); assert.equal(active.available, true);
  const absent = parseMiniMaxSubscription(quota({ current_interval_status: 3 })); assert.equal(absent.subscriptionVerified, false); assert.equal(absent.available, false);
  const exhausted = parseMiniMaxSubscription(quota({ current_interval_status: 2, current_interval_remaining_percent: 0 })); assert.equal(exhausted.subscriptionVerified, true); assert.equal(exhausted.available, false);
  const expired = parseMiniMaxSubscription(quota({ end_time: Date.now() - 1 })); assert.equal(expired.subscriptionVerified, false);
  assert.throws(() => parseMiniMaxSubscription({ base_resp: { status_code: 1001 }, model_remains: [] }), /订阅查询/);
});
test('subscription query stays read-only official origin and returns only safe entitlement fields', async () => {
  const value = await testMiniMaxSubscription(key, { fetch: async (url, init) => {
    assert.equal(url, MINIMAX_SUBSCRIPTION_URL); assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error'); assert.equal(init.headers.Authorization, `Bearer ${key}`);
    return Response.json({ ...quota(), account: { token: key } });
  } });
  assert.equal(value.available, true); assert.ok(!JSON.stringify(value).includes(key)); assert.equal(value.account, undefined);
});
test('pay-as-you-go sk-api key is refused without paid inference or even quota requests', async () => {
  let calls = 0; const fetch = async () => { calls++; throw new Error('must not call'); };
  await assert.rejects(testMiniMaxSubscription('sk-api-dummy-secret', { fetch }), /订阅 Key/);
  await assert.rejects(minimaxJson(options, injected(fetch, { settings: { ...settings, apiKey: 'sk-api-dummy-secret' } })), /余额付费/);
  assert.equal(calls, 0);
});
test('inactive and exhausted subscriptions cannot send images or create paid inference', async () => {
  for (const override of [{ current_interval_status: 3 }, { current_interval_status: 2, current_interval_remaining_percent: 0 }]) {
    let images = 0, requests = 0;
    await assert.rejects(minimaxJson(options, injected(async () => { requests++; }, { verifySubscription: async () => parseMiniMaxSubscription(quota(override)), imageContent: async () => { images++; } })), /订阅|额度/);
    assert.equal(images, 0); assert.equal(requests, 0);
  }
});
test('authentication, network and schema failures never expose upstream credential content', async () => {
  const bodies = [output('{"answer":""}'), output('{"wrong":"x"}'), output('{"answer":"x","constructor":{}}'), output('{"answer":8}')];
  for (const body of bodies) await assert.rejects(minimaxJson(options, injected(async () => Response.json(body))), /格式/);
  await assert.rejects(minimaxJson(options, injected(async () => Response.json(output('not json')))), /JSON/);
  await assert.rejects(minimaxJson(options, injected(async () => new Response(key, { status: 401 }))), e => e.message.includes('401') && !e.message.includes(key));
  await assert.rejects(minimaxJson(options, injected(async () => { throw new Error(`upstream ${key}`); })), e => e.message.includes('无法连接') && !e.message.includes(key));
  await assert.rejects(minimaxJson(options, injected(async () => { throw new TypeError(key); })), e => !e.message.includes(key));
  await assert.rejects(minimaxJson(options, injected(async () => new Response('broken body'))), /响应 JSON 格式异常/);
  await assert.rejects(minimaxJson(options, injected(async () => { throw new Error('must not call'); }, { settings: { ...settings, baseUrl: 'https://api.minimax.cn/v1@attacker.invalid' } })), /官方/);
});
test('truncated, missing final content and tool calls are rejected; reasoning is not a result', () => {
  const value = output('{"answer":"x"}');
  assert.throws(() => finalMiniMaxText({ ...value, choices: [{ ...value.choices[0], finish_reason: 'length' }] }), /长度限制/);
  assert.throws(() => finalMiniMaxText({ ...value, choices: [{ ...value.choices[0], finish_reason: 'tool_calls' }] }), /未正常完成/);
  assert.throws(() => finalMiniMaxText(output('')), /没有返回/);
  assert.throws(() => finalMiniMaxText({ base_resp: { status_code: 1000, status_msg: key } }), e => !e.message.includes(key));
});
test('local settings remain encrypted, key is preserved on blank save, public view never decrypts', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'minimax-config-test-'));
  try {
    const options = { encrypt: value => { assert.equal(value, key); return 'opaque-encrypted-ciphertext'; }, fetch: async () => Response.json(quota()) };
    await saveMiniMaxSettings({ model: 'MiniMax-M3', apiKey: key, baseUrl: MINIMAX_LEGACY_URL }, root, options);
    const onDisk = readFileSync(path.join(root, 'minimax-settings.json'), 'utf8'); assert.ok(!onDisk.includes(key)); assert.equal(JSON.parse(onDisk).apiKey, undefined);
    const pub = publicMiniMaxSettings(root); assert.equal(pub.configured, true); assert.equal(pub.subscriptionVerified, true); assert.equal(pub.baseUrl, MINIMAX_LEGACY_URL); assert.equal(pub.apiKey, undefined);
    assert.equal(minimaxSettings(root, { decrypt: value => { assert.equal(value, 'opaque-encrypted-ciphertext'); return key; } }).apiKey, key);
    await saveMiniMaxSettings({ model: 'MiniMax-M3.1-Flash-Preview', apiKey: '' }, root, { encrypt: () => { throw new Error('must preserve'); }, decrypt: () => key, fetch: async () => Response.json(quota()) });
    assert.equal(JSON.parse(readFileSync(path.join(root, 'minimax-settings.json'), 'utf8')).apiKeyEncrypted, 'opaque-encrypted-ciphertext');
    assert.equal(publicMiniMaxSettings(root).model, 'MiniMax-M3.1-Flash-Preview');
    await assert.rejects(saveMiniMaxSettings({ model: 'MiniMax-M3', apiKey: 'sk-api-dummy' }, root), /订阅 Key/);
    assert.equal(publicMiniMaxSettings(root).model, 'MiniMax-M3.1-Flash-Preview');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('quota refresh restores a new window and persists exhausted availability without changing encrypted key', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'minimax-refresh-test-'));
  try {
    const fake = { encrypt: () => 'opaque-encrypted-ciphertext', decrypt: () => key, fetch: async () => Response.json(quota()) };
    await saveMiniMaxSettings({ model: 'MiniMax-M3', apiKey: key }, root, fake);
    const target = path.join(root, 'minimax-settings.json'), previous = JSON.parse(readFileSync(target, 'utf8'));
    writeFileSync(target, JSON.stringify({ ...previous, expiresAt: Date.now() - 1 }));
    assert.equal(publicMiniMaxSettings(root).subscriptionVerified, false); assert.equal(publicMiniMaxSettings(root).available, false);
    const refreshed = await refreshMiniMaxSettings(root, fake);
    assert.equal(refreshed.subscriptionVerified, true); assert.equal(refreshed.available, true);
    assert.equal(publicMiniMaxSettings(root).available, true); assert.equal(JSON.parse(readFileSync(target, 'utf8')).apiKeyEncrypted, previous.apiKeyEncrypted);
    const exhausted = await refreshMiniMaxSettings(root, { ...fake, fetch: async () => Response.json(quota({ current_interval_status: 2, current_interval_remaining_percent: 0 })) });
    assert.equal(exhausted.subscriptionVerified, true); assert.equal(exhausted.available, false); assert.match(exhausted.entitlementMessage, /用完/);
    assert.equal(publicMiniMaxSettings(root).available, false);
    await saveMiniMaxSettings({ model: 'MiniMax-M3', apiKey: '' }, root, fake);
    assert.equal(publicMiniMaxSettings(root).available, true); assert.ok(!readFileSync(target, 'utf8').includes(key));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('pending subscription refresh cannot overwrite a newer user model or credential save', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'minimax-refresh-concurrent-test-'));
  try {
    const fake = { encrypt: () => 'opaque-first-key', decrypt: () => key, fetch: async () => Response.json(quota()) };
    await saveMiniMaxSettings({ model: 'MiniMax-M3', apiKey: key }, root, fake);
    let finish, mark; const started = new Promise(resolve => { mark = resolve; });
    const pending = refreshMiniMaxSettings(root, { decrypt: () => key, fetch: () => { mark(); return new Promise(resolve => { finish = resolve; }); } });
    await started;
    await saveMiniMaxSettings({ model: 'MiniMax-M3.1-Flash-Preview', apiKey: 'sk-cp-new-dummy-key' }, root, { encrypt: () => 'opaque-second-key', fetch: async () => Response.json(quota()) });
    const before = readFileSync(path.join(root, 'minimax-settings.json'), 'utf8');
    finish(Response.json(quota({ current_interval_status: 2 })));
    const returned = await pending; assert.equal(returned.model, 'MiniMax-M3.1-Flash-Preview'); assert.equal(returned.available, true);
    assert.equal(readFileSync(path.join(root, 'minimax-settings.json'), 'utf8'), before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('failed key or encryption checks cannot create a plaintext or replace existing settings', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'minimax-failed-config-test-'));
  try {
    await assert.rejects(saveMiniMaxSettings({ model: 'MiniMax-M3', apiKey: key }, root, { encrypt: value => value, fetch: async () => Response.json(quota()) }), /加密失败/);
    assert.equal(existsSync(path.join(root, 'minimax-settings.json')), false);
    await assert.rejects(saveMiniMaxSettings({ model: 'MiniMax-M3', apiKey: key }, root, { encrypt: () => 'opaque', fetch: async () => new Response(key, { status: 401 }) }), e => !e.message.includes(key));
    assert.equal(existsSync(path.join(root, 'minimax-settings.json')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('Windows DPAPI round trip is scoped to current user and never stores plaintext', { skip: process.platform !== 'win32' }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'minimax-dpapi-test-'));
  try {
    await saveMiniMaxSettings({ model: 'MiniMax-M3', apiKey: key }, root, { fetch: async () => Response.json(quota()) });
    assert.equal(minimaxSettings(root).apiKey, key); assert.ok(!readFileSync(path.join(root, 'minimax-settings.json'), 'utf8').includes(key));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('oversized mislabeled photo is compressed without modifying original bytes', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'minimax-image-test-'));
  try {
    const png = await sharp({ create: { width: 120, height: 160, channels: 3, background: 'white' } }).png().toBuffer();
    const source = Buffer.concat([png, Buffer.alloc(9 * 1024 * 1024)]), file = path.join(root, 'photo.jpg'); writeFileSync(file, source);
    const content = await minimaxImageContent(file); assert.match(content.image_url.url, /^data:image\/jpeg;base64,/); assert.ok(content.image_url.url.length < 10 * 1024 * 1024);
    assert.deepEqual(readFileSync(file), source); const metadata = await sharp(Buffer.from(content.image_url.url.split(',')[1], 'base64')).metadata(); assert.equal(metadata.width, 120); assert.equal(metadata.height, 160);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('pre-aborted analysis skips all requests and image reads without leaking stop reasons', async () => {
  const controller = new AbortController(); controller.abort(new Error(key)); let calls = 0;
  await assert.rejects(minimaxJson({ ...options, signal: controller.signal }, injected(() => { calls++; })), stopped);
  await assert.rejects(minimaxImageContent('missing.jpg', { signal: controller.signal }), stopped);
  assert.equal(calls, 0); assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});
test('cancel during subscription or image preparation never starts late inference', async () => {
  for (const phase of ['subscription', 'image']) {
    const controller = new AbortController(); let finish, called = 0, nestedSignal, mark;
    const started = new Promise(resolve => { mark = resolve; });
    const pendingWork = (item, config) => { nestedSignal = config.signal; mark(); return new Promise(resolve => { finish = resolve; }); };
    const pending = minimaxJson({ ...options, signal: controller.signal }, injected(async () => { called++; }, phase === 'subscription' ? { verifySubscription: pendingWork } : { imageContent: pendingWork }));
    await started; controller.abort(key); await assert.rejects(pending, stopped); assert.equal(nestedSignal.aborted, true); assert.equal(called, 0);
    finish(phase === 'subscription' ? await verified() : await fakeImage()); await flush(); assert.equal(called, 0); assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  }
});
test('cancel stops actual fetch signal and ignores a successful late response body', async () => {
  const controller = new AbortController(); let finish, fetchSignal, mark;
  const started = new Promise(resolve => { mark = resolve; });
  const pending = minimaxJson({ ...options, signal: controller.signal }, injected(async (url, init) => {
    fetchSignal = init.signal; return { ok: true, json: () => new Promise(resolve => { finish = resolve; mark(); }) };
  }));
  await started; controller.abort(key); await assert.rejects(pending, stopped); assert.equal(fetchSignal.aborted, true);
  finish(output('{"answer":"late"}')); await flush(); assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});
test('unresponsive fetch has bounded timeout and leaves no cancellation hooks after success', async () => {
  let fetchSignal;
  await assert.rejects(minimaxJson({ ...options, timeout: 10 }, injected((url, init) => { fetchSignal = init.signal; return new Promise(() => {}); })), /请求超时/); assert.equal(fetchSignal.aborted, true);
  const controller = new AbortController();
  await minimaxJson({ ...options, timeout: 20, signal: controller.signal }, injected(async (url, init) => { fetchSignal = init.signal; return Response.json(output('{"answer":"done"}')); }));
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0); controller.abort(); await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(fetchSignal.aborted, false);
});

test('streamed vision answers handle byte-split UTF8, split CRLF, metadata and multiline data without reasoning', async () => {
  const question = '∠BDC = ∠DEC，三角形相似🙂';
  const multiline = JSON.stringify(streamChunk({ role: 'assistant', reasoning_content: key, reasoning_details: [{ text: key }] }), null, 2).split('\n').map(line => `data: ${line}`).join('\r\n') + '\r\n\r\n';
  const payload = ': heartbeat\r\nid: ignored\r\nevent: message\r\nretry: 5000\r\n\r\n' + multiline +
    event(streamChunk({ content: '{"answer":"∠BDC = ' }), '\r\n') + event(streamChunk({ content: '∠DEC，三角形相似🙂"}' }, 'stop'), '\r\n') +
    event({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 12, total_tokens: 21 } }, '\r\n') + event('[DONE]', '\r\n');
  const bytes = encoder.encode(payload), pieces = Array.from(bytes, byte => Uint8Array.of(byte));
  const progress = [];
  const result = await minimaxJson({ ...options, onProgress: value => progress.push(value) }, injected(async () => streamResponse(pieces)));
  assert.deepEqual(result, { data: { answer: question }, usage: { prompt_tokens: 9, completion_tokens: 12, total_tokens: 21 } });
  assert.ok(progress.some(value => value.includes('已连接'))); assert.ok(progress.some(value => value.includes('已接收')));
  assert.ok(progress.every(value => !value.includes(key) && !value.includes(question) && !value.includes('reasoning')));
  assert.ok(!JSON.stringify(result).includes(key));
});
test('stream usage-only final chunk preserves last numeric totals and discards unrecognized fields', async () => {
  const payload = [
    event({ ...streamChunk({ content: '{"answer":"x"}' }), usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }),
    event(streamChunk({}, 'stop')),
    event({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11, credential: key, prompt_tokens_details: { cached_tokens: 3, secret: key }, completion_tokens_details: { reasoning_tokens: 4, private_text: key } } }),
    event('[DONE]'),
  ];
  const result = await minimaxJson(options, injected(async () => streamResponse(payload)));
  assert.deepEqual(result.usage, { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11, prompt_tokens_details: { cached_tokens: 3 }, completion_tokens_details: { reasoning_tokens: 4 } });
  assert.ok(!JSON.stringify(result).includes(key));
});
test('SSE accepts natural EOF only after a complete stop event, and DONE closes an otherwise open reader', async () => {
  const complete = event(streamChunk({ content: '{"answer":"x"}' }, 'stop'));
  assert.deepEqual((await minimaxJson(options, injected(async () => streamResponse([complete])))).data, { answer: 'x' });
  let cancelled = 0, released = 0, reads = 0;
  const body = { getReader: () => ({
    read: async () => { reads++; if (reads === 1) return { done: false, value: encoder.encode(complete + event('[DONE]')) }; return new Promise(() => {}); },
    cancel: () => { cancelled++; return new Promise(() => {}); }, releaseLock: () => { released++; },
  }) };
  assert.deepEqual((await minimaxJson({ ...options, timeout: 100 }, injected(async () => ({ ok: true, headers: new Headers({ 'Content-Type': 'text/event-stream' }), body })))).data, { answer: 'x' });
  assert.equal(reads, 1); assert.equal(cancelled, 1); assert.equal(released, 1);
});
test('valid-looking JSON cannot make missing stop, premature DONE or a cut-off last event succeed', async () => {
  const text = event(streamChunk({ content: '{"answer":"x"}' })), stop = event(streamChunk({}, 'stop'));
  for (const payload of [text, text + event('[DONE]'), text + stop + 'data: {"choices":[],"usage":', text + stop.slice(0, -1)]) {
    await assert.rejects(minimaxJson(options, injected(async () => streamResponse([payload]))), /提前结束|未正常完成/);
  }
});
test('SSE length, tool finish, post-stop output and reasoning-only answers are rejected', async () => {
  for (const [chunks, expected] of [
    [[event(streamChunk({ content: '{"answer":"x"}' }, 'length'))], /长度限制/],
    [[event(streamChunk({ content: '{"answer":"x"}' }, 'tool_calls'))], /未正常完成/],
    [[event(streamChunk({ content: '{"answer":"x"}' }, 'stop')), event(streamChunk({ content: 'extra' }))], /结束后/],
    [[event(streamChunk({ reasoning_content: '{"answer":"private"}' }, 'stop')), event('[DONE]')], /没有返回/],
  ]) await assert.rejects(minimaxJson(options, injected(async () => streamResponse(chunks))), expected);
});
test('malformed stream events, roles, UTF8 and service errors stay sanitized', async () => {
  const payloads = [
    event('{bad json ' + key), event({ choices: 'invalid', credential: key }), event([{ key }]),
    event(streamChunk({ role: 'user', content: key })), event(streamChunk({ content: { credential: key } })),
    event({ base_resp: { status_code: 1001, status_msg: key } }), event({ error: { message: key } }),
    Uint8Array.from([100, 97, 116, 97, 58, 32, 0xff, 10, 10]),
  ];
  for (const payload of payloads) await assert.rejects(minimaxJson(options, injected(async () => streamResponse([payload]))), e => /数据流格式异常|服务错误/.test(e.message) && !e.message.includes(key) && !e.cause);
});
test('finished streamed JSON is schema validated instead of committing a partial or extra-property answer', async () => {
  for (const answer of ['{"answer":9}', '{"answer":"x","extra":"y"}', '{"answer":"x"', '{"answer":""}']) {
    await assert.rejects(minimaxJson(options, injected(async () => streamResponse([event(streamChunk({ content: answer }, 'stop')), event('[DONE]')]))), /格式|JSON/);
  }
});
test('oversized streaming events and accumulated final answers fail instead of truncating', async () => {
  await assert.rejects(minimaxJson(options, injected(async () => streamResponse([event(streamChunk({ content: 'x'.repeat(1024 * 1024 + 1) }))]))), /事件过长/);
  const payload = [event(streamChunk({ content: '{"answer":"' })), ...Array.from({ length: 3 }, () => event(streamChunk({ content: 'x'.repeat(800000) }))), event(streamChunk({ content: '"}' }, 'stop')), event('[DONE]')];
  await assert.rejects(minimaxJson(options, injected(async () => streamResponse(payload))), /答案过长/);
  await assert.rejects(minimaxJson(options, injected(async () => Response.json(output(JSON.stringify({ answer: 'x'.repeat(2 * 1024 * 1024) }))))), /答案过长/);
});
test('known header, body, socket and DNS transport codes distinguish faults without leaking upstream messages', async () => {
  const faults = [['UND_ERR_HEADERS_TIMEOUT', /首次响应超时/], ['UND_ERR_BODY_TIMEOUT', /等待数据超时/], ['UND_ERR_SOCKET', /连接中断/], ['ECONNRESET', /连接中断/], ['ENOTFOUND', /无法解析/]];
  for (const [code, expected] of faults) {
    const failure = new TypeError('upstream ' + key, { cause: Object.assign(new Error(key), { code }) });
    await assert.rejects(minimaxJson(options, injected(async () => { throw failure; })), e => expected.test(e.message) && !e.message.includes(key) && !e.cause);
  }
  const socket = new TypeError(key, { cause: Object.assign(new Error(key), { code: 'UND_ERR_SOCKET' }) });
  await assert.rejects(minimaxJson(options, injected(async () => streamResponse([event(streamChunk({ content: '{"answer":"partial' }))], { error: socket }))), /连接中断/);
  await assert.rejects(minimaxJson(options, injected(async () => { throw Object.assign(new Error(key), { code: '__proto__' }); })), /无法连接/);
});
test('cancel during an unresponsive stream cancels and releases its reader without waiting or later progress', async () => {
  const controller = new AbortController(), progress = []; let finish, fetchSignal, cancelled = 0, released = 0, mark;
  const started = new Promise(resolve => { mark = resolve; });
  const reader = { read: () => { mark(); return new Promise(resolve => { finish = resolve; }); }, cancel: () => { cancelled++; return new Promise(() => {}); }, releaseLock: () => { released++; } };
  const pending = minimaxJson({ ...options, signal: controller.signal, onProgress: value => progress.push(value) }, injected(async (url, init) => {
    fetchSignal = init.signal; return { ok: true, headers: new Headers({ 'Content-Type': 'text/event-stream' }), body: { getReader: () => reader } };
  }));
  await started; controller.abort(key); await assert.rejects(pending, stopped);
  assert.equal(fetchSignal.aborted, true); assert.equal(cancelled, 1); assert.equal(released, 1); assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  const count = progress.length; finish({ done: false, value: encoder.encode(event(streamChunk({ content: '{"answer":"late"}' }, 'stop')) + event('[DONE]')) }); await flush();
  assert.equal(progress.length, count); assert.ok(progress.every(value => !value.includes(key) && !value.includes('late')));
});
test('stream waiting remains bounded when transport ignores AbortSignal and reader cancel never settles', async () => {
  let fetchSignal, cancelled = 0, released = 0, finish;
  const reader = { read: () => new Promise(resolve => { finish = resolve; }), cancel: () => { cancelled++; return new Promise(() => {}); }, releaseLock: () => { released++; } };
  await assert.rejects(minimaxJson({ ...options, timeout: 15 }, injected(async (url, init) => {
    fetchSignal = init.signal; return { ok: true, headers: new Headers({ 'Content-Type': 'text/event-stream' }), body: { getReader: () => reader } };
  })), /请求超时/);
  assert.equal(fetchSignal.aborted, true); assert.equal(cancelled, 1); assert.equal(released, 1);
  finish({ done: true }); await flush();
});
test('four-second progress reports safe elapsed phase and final length, then stops completely', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 100000 });
  let streamController, markFirst; const first = new Promise(resolve => { markFirst = resolve; }), progress = [];
  const body = new ReadableStream({ start(controller) { streamController = controller; } });
  const pending = minimaxJson({ ...options, onProgress: value => { progress.push(value); if (value.includes('已连接')) markFirst(); } }, injected(async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })));
  streamController.enqueue(encoder.encode(event(streamChunk({ role: 'assistant', reasoning_content: key.repeat(100) }))));
  await first;
  const before = progress.length; t.mock.timers.tick(8000); assert.equal(progress.length, before + 2); assert.ok(progress.at(-1).includes('8 秒')); assert.ok(!progress.at(-1).includes('已接收'));
  streamController.enqueue(encoder.encode(event(streamChunk({ content: '{"answer":"final answer must not be displayed"}' }, 'stop')) + event('[DONE]')));
  const result = await pending; assert.equal(result.data.answer, 'final answer must not be displayed');
  const ended = progress.length; t.mock.timers.tick(12000); assert.equal(progress.length, ended);
  assert.ok(progress.every(value => !value.includes(key) && !value.includes(result.data.answer) && !value.includes('reasoning')));
});
test('throwing progress subscribers cannot interrupt a valid streamed result', async () => {
  const result = await minimaxJson({ ...options, onProgress: () => { throw new Error(key); } }, injected(async () => streamResponse([event(streamChunk({ content: '{"answer":"x"}' }, 'stop')), event('[DONE]')])));
  assert.deepEqual(result.data, { answer: 'x' });
});
