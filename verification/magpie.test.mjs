import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  MAGPIE_DEFAULT_BASE_URL,
  finalMagpieText,
  listMagpieModels,
  magpieImageContent,
  magpieJson,
  magpieSettings,
} from './magpie.mjs';

const key = 'magpie-dummy-test-secret';
const model = 'minimax-cn/MiniMax-M3.1-Flash';
const settings = { baseUrl: MAGPIE_DEFAULT_BASE_URL, apiKey: key };
const schema = {
  type: 'object',
  properties: { answer: { type: 'string', minLength: 1 } },
  required: ['answer'],
  additionalProperties: false,
};
const options = {
  images: ['mock.jpg'],
  model,
  effort: 'high',
  system: '数学分析',
  prompt: '提取题干',
  schema,
};
const fakeImage = async () => ({ type: 'input_image', image_url: 'data:image/jpeg;base64,AA==', detail: 'high' });
const injected = (fetch, extra = {}) => ({ settings, imageContent: fakeImage, fetch, ...extra });
const output = (text, status = 'completed') => ({
  object: 'response',
  status,
  model,
  output: [
    { type: 'reasoning', status: 'completed', summary: [{ type: 'summary_text', text: 'private reasoning' }] },
    { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] },
  ],
  usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20, input_tokens_details: { cached_tokens: 3 }, private: key },
});
const response = (text, headers = {}) => Response.json(output(text), {
  headers: { 'X-Magpie-Provider': 'minimax-cn', 'X-Magpie-Model': model, ...headers },
});
const stopped = error => error.name === 'AbortError' && error.message === '已停止本次请求' && !error.cause;
const flush = async () => { for (let index = 0; index < 6; index++) await Promise.resolve(); };

test('Magpie Responses request sends ordered images, signed effort, schema and records the routed model', async () => {
  const result = await magpieJson(options, injected(async (url, init) => {
    assert.equal(url, `${MAGPIE_DEFAULT_BASE_URL}/responses`);
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, `Bearer ${key}`);
    const body = JSON.parse(init.body);
    assert.equal(body.model, model);
    assert.deepEqual(body.reasoning, { effort: 'high' });
    assert.deepEqual(body.text.format, { type: 'json_schema', name: 'response', schema });
    assert.deepEqual(body.input[0].content, [
      await fakeImage(),
      { type: 'input_text', text: options.prompt },
    ]);
    assert.equal(body.stream, false);
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, 32768);
    assert.match(body.instructions, /仅输出 JSON 对象/);
    assert.ok(!init.body.includes(key));
    return response('{"answer":"完整题干"}');
  }));
  assert.deepEqual(result.data, { answer: '完整题干' });
  assert.equal(result.provider, 'minimax-cn');
  assert.equal(result.model, model);
  assert.deepEqual(result.usage, {
    input_tokens: 12,
    output_tokens: 8,
    total_tokens: 20,
    input_tokens_details: { cached_tokens: 3 },
  });
  assert.ok(!JSON.stringify(result).includes('private reasoning'));
  assert.ok(!JSON.stringify(result).includes(key));
});

test('Magpie accepts model default effort and preserves the actual fallback route from response headers', async () => {
  const fallbackModel = 'codex/gpt-6.1-sol';
  const result = await magpieJson({ ...options, effort: 'standard' }, injected(async (url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.reasoning, undefined);
    return response('{"answer":"已切换"}', { 'X-Magpie-Provider': 'codex', 'X-Magpie-Model': fallbackModel });
  }));
  assert.equal(result.provider, 'codex');
  assert.equal(result.model, fallbackModel);
});

test('Magpie rejects incomplete output, missing final content and malformed or schema-invalid JSON', async () => {
  assert.throws(() => finalMagpieText(output('{"answer":"x"}', 'incomplete')), /限制|未完成/);
  assert.throws(() => finalMagpieText({ status: 'completed', output: [{ type: 'reasoning' }] }), /没有返回/);
  for (const text of ['not json', '{"answer":""}', '{"answer":"x","extra":true}']) {
    await assert.rejects(magpieJson(options, injected(async () => response(text))), /JSON|格式/);
  }
});

test('Magpie HTTP, network and timeout failures are actionable and never leak credentials', async () => {
  await assert.rejects(magpieJson(options, injected(async () => new Response(key, { status: 401 }))), error => error.message.includes('401') && !error.message.includes(key));
  await assert.rejects(magpieJson(options, injected(async () => new Response(key, { status: 429 }))), error => error.message.includes('429') && /额度|路由组/.test(error.message) && !error.message.includes(key));
  await assert.rejects(magpieJson(options, injected(async () => new Response(key, { status: 502 }))), error => error.message.includes('502') && /上游模型连不上/.test(error.message) && !error.message.includes(key));
  await assert.rejects(magpieJson(options, injected(async () => new Response(key, { status: 499 }))), error => error.message.includes('499') && /Codex 通道/.test(error.message) && !error.message.includes(key));
  await assert.rejects(magpieJson(options, injected(async () => { throw new TypeError(key); })), error => /Magpie 本地网关/.test(error.message) && !error.message.includes(key));
  let fetchSignal;
  await assert.rejects(magpieJson({ ...options, timeout: 10 }, injected((url, init) => {
    fetchSignal = init.signal;
    return new Promise(() => {});
  })), /请求超时/);
  assert.equal(fetchSignal.aborted, true);
});

test('Magpie cancellation skips setup when pre-aborted and stops an in-flight request without late progress', async () => {
  const preAborted = new AbortController();
  preAborted.abort(new Error(key));
  let calls = 0;
  await assert.rejects(magpieJson({ ...options, signal: preAborted.signal }, injected(() => { calls++; })), stopped);
  assert.equal(calls, 0);

  const controller = new AbortController();
  const progress = [];
  let finish;
  let fetchSignal;
  const pending = magpieJson({ ...options, signal: controller.signal, onProgress: value => progress.push(value) }, injected((url, init) => {
    fetchSignal = init.signal;
    return new Promise(resolve => { finish = resolve; });
  }));
  await flush();
  controller.abort(key);
  await assert.rejects(pending, stopped);
  assert.equal(fetchSignal.aborted, true);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  const count = progress.length;
  finish(response('{"answer":"late"}'));
  await flush();
  assert.equal(progress.length, count);
  assert.ok(progress.every(value => !value.includes(key) && !value.includes('late')));
});

test('Magpie model discovery keeps only safe metadata needed by the model picker', async () => {
  const models = await listMagpieModels({
    fetch: async (url, init) => {
      assert.equal(url, `${MAGPIE_DEFAULT_BASE_URL}/models`);
      assert.equal(init.headers.Authorization, `Bearer ${key}`);
      return Response.json({ data: [{
        id: model,
        display_name: 'MiniMax M3.1',
        magpie_label: 'MiniMax M3.1 · China',
        owned_by: 'minimax-cn',
        modalities: { input: ['text', 'image'], output: ['text'] },
        supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }],
        max_output_tokens: 524288,
        credential: key,
      }, { id: 'text-only', modalities: { input: ['text'] } }, { id: '../bad' }] });
    },
    ...settings,
  });
  assert.equal(models.length, 1);
  assert.equal(models[0].provider, 'minimax-cn');
  assert.deepEqual(models[0].reasoningLevels, ['low', 'high']);
  assert.equal(models[0].credential, undefined);
  assert.ok(!JSON.stringify(models).includes(key));
});

test('Magpie settings reject remote gateways, invalid keys and bad limits before network access', () => {
  assert.throws(() => magpieSettings({ baseUrl: 'https://example.com/v1' }), /本机/);
  assert.throws(() => magpieSettings({ apiKey: 'bad key' }), /密钥/);
  return assert.rejects(magpieJson({ ...options, maxOutputTokens: 0 }, injected(() => { throw new Error('must not call'); })), /输出长度/);
});

test('Magpie image input is compressed to a base64 data URL without modifying the source file', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'magpie-image-test-'));
  try {
    const file = path.join(root, 'geometry.png');
    await sharp({ create: { width: 120, height: 160, channels: 3, background: 'white' } }).png().toFile(file);
    const content = await magpieImageContent(file);
    assert.equal(content.type, 'input_image');
    assert.match(content.image_url, /^data:image\/(?:png|jpeg);base64,/);
    assert.equal(content.detail, 'high');
    const bytes = Buffer.from(content.image_url.split(',')[1], 'base64');
    const metadata = await sharp(bytes).metadata();
    assert.equal(metadata.width, 120);
    assert.equal(metadata.height, 160);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
