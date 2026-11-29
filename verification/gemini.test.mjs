import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveGeminiRuntime } from './gemini-runtime.mjs';
import {
  GeminiAcpClient,
  geminiImageContent,
  geminiJson,
  listGeminiModels,
  parseGeminiJsonText,
  resolveAgyModelId,
} from './gemini.mjs';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function createFakeSpawn(handler) {
  return (command, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => {
      if (child.killed) return;
      child.killed = true;
      child.emit('exit', 0);
    };
    let buffer = '';
    child.stdin.on('data', chunk => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const message = JSON.parse(line);
        const reply = payload => child.stdout.write(JSON.stringify(payload) + '\n');
        Promise.resolve(handler(message, reply, { command, args, options, child })).catch(error => {
          if (message.id !== undefined) {
            reply({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: error.message } });
          }
        });
      }
    });
    return child;
  };
}

test('resolveGeminiRuntime locates Windows default agy.exe without shell', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agy-rt-'));
  try {
    const agyBin = path.join(dir, 'agy', 'bin');
    mkdirSync(agyBin, { recursive: true });
    const exe = path.join(agyBin, 'agy.exe');
    writeFileSync(exe, 'MZ');

    const runtime = resolveGeminiRuntime({
      env: { PATH: '', LOCALAPPDATA: dir },
      platform: 'win32',
    });
    assert.equal(runtime.command, exe);
    assert.deepEqual(runtime.args, []);
    assert.equal(runtime.source, 'default');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveAgyModelId maps base model + effort to ACP modelId', () => {
  const available = [
    { modelId: 'gemini-4-neon-high' },
    { modelId: 'gemini-4-neon-xhigh' },
    { modelId: 'gemini-pro-orchestrator-neon' },
  ];
  assert.equal(resolveAgyModelId('gemini-4-neon', 'xhigh', available), 'gemini-4-neon-xhigh');
  assert.equal(resolveAgyModelId('gemini-pro-orchestrator-neon', 'standard', available), 'gemini-pro-orchestrator-neon');
  assert.equal(resolveAgyModelId('gemini-4-neon', 'low', []), 'gemini-4-neon-low');
});

test('parseGeminiJsonText extracts plain, fenced, or wrapped JSON objects', () => {
  assert.deepEqual(parseGeminiJsonText('{"ok":"yes"}'), { ok: 'yes' });
  assert.deepEqual(parseGeminiJsonText('```json\n{"ok":"yes"}\n```'), { ok: 'yes' });
  assert.deepEqual(parseGeminiJsonText('结果如下：\n{"ok":"yes"}\n完成。'), { ok: 'yes' });
  assert.throws(() => parseGeminiJsonText('不是 JSON'), /有效 JSON/);
});

test('listGeminiModels queries agy acp session/new and returns available models and tier', async () => {
  const spawn = createFakeSpawn((message, reply) => {
    if (message.method === 'initialize') {
      reply({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1 } });
    } else if (message.method === 'session/new') {
      reply({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          sessionId: 'sess-1',
          models: {
            currentModelId: 'gemini-4-neon-high',
            availableModels: [
              { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
              { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
              { modelId: 'gemini-3.8-flash-high', name: 'Gemini 3.8 Flash (High)' },
            ],
          },
          _meta: { antigravity: { tier: { name: 'Google AI Pro', id: 'g1-pro-tier' } } },
        },
      });
    }
  });
  const models = await listGeminiModels({
    createClient: opts => new GeminiAcpClient({ ...opts, runtime: { command: 'agy.exe', args: [] }, spawn }),
  });
  assert.equal(models.length, 3);
  assert.equal(models.tierName, 'Google AI Pro');
  assert.equal(models[0].modelId, 'gemini-4-neon-high');
});

test('geminiJson sends inline images, resolves model+effort, refuses tool RPCs, ignores thoughts, and validates JSON', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agy-json-'));
  const img = path.join(dir, 'q.png');
  writeFileSync(img, png);
  const progress = [];
  let sawToolRejection = false;
  let switchedModel = '';
  let sentImageMime = '';
  let spawnArgs = [];

  const spawn = createFakeSpawn((message, reply, ctx) => {
    spawnArgs = ctx.args;
    if (message.id === 999 && message.error) {
      sawToolRejection = message.error.code === -32601;
      return;
    }
    if (message.method === 'initialize') {
      reply({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1 } });
    } else if (message.method === 'session/new') {
      reply({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          sessionId: 'sess-2',
          models: {
            currentModelId: 'gemini-4-neon-high',
            availableModels: [
              { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
              { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
            ],
          },
        },
      });
    } else if (message.method === 'session/set_model') {
      switchedModel = message.params.modelId;
      reply({ jsonrpc: '2.0', id: message.id, result: {} });
    } else if (message.method === 'session/prompt') {
      const imageBlock = message.params.prompt.find(p => p.type === 'image');
      sentImageMime = imageBlock?.mimeType || '';
      reply({ jsonrpc: '2.0', id: 999, method: 'session/request_permission', params: {} });
      reply({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'sess-2', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'secret thought' } } },
      });
      reply({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'sess-2', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"answer":"' } } },
      });
      reply({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 'sess-2', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '42"}' } } },
      });
      reply({
        jsonrpc: '2.0',
        id: message.id,
        result: {
          stopReason: 'end_turn',
          usage: { inputTokens: 120, outputTokens: 20, thoughtTokens: 50, totalTokens: 140 },
        },
      });
    }
  });

  try {
    const res = await geminiJson({
      images: [img],
      model: 'gemini-4-neon',
      effort: 'xhigh',
      system: '你是老师',
      prompt: '请输出 JSON',
      schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false },
      onProgress: msg => progress.push(msg),
    }, {
      runtime: { command: 'agy.exe', args: [] },
      spawn,
    });
    assert.deepEqual(res.data, { answer: '42' });
    assert.equal(res.model, 'gemini-4-neon-xhigh');
    assert.equal(res.usage.input_tokens, 120);
    assert.equal(res.usage.output_tokens_details.reasoning_tokens, 50);
    assert.equal(switchedModel, 'gemini-4-neon-xhigh');
    assert.equal(sentImageMime, 'image/png');
    assert.ok(spawnArgs.includes('acp') && spawnArgs.includes('--stdio'));
    assert.equal(sawToolRejection, true);
    assert.ok(progress.some(p => p.includes('深度思考')));
    assert.ok(!progress.some(p => p.includes('secret thought')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('geminiJson handles AbortSignal by sending session/cancel and throwing AbortError', async () => {
  const controller = new AbortController();
  let sawCancel = false;
  const spawn = createFakeSpawn((message, reply) => {
    if (message.method === 'initialize') {
      reply({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1 } });
    } else if (message.method === 'session/new') {
      reply({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'sess-cancel', models: { currentModelId: 'gemini-4-neon-high', availableModels: [{ modelId: 'gemini-4-neon-high' }] } } });
    } else if (message.method === 'session/prompt') {
      setTimeout(() => controller.abort(), 20);
    } else if (message.method === 'session/cancel') {
      sawCancel = message.params.sessionId === 'sess-cancel';
    }
  });

  await assert.rejects(
    () => geminiJson({
      images: [],
      model: 'gemini-4-neon',
      effort: 'high',
      system: 'sys',
      prompt: 'hello',
      schema: { type: 'object', properties: { ok: { type: 'string' } }, required: ['ok'], additionalProperties: false },
      signal: controller.signal,
    }, { runtime: { command: 'agy.exe', args: [] }, spawn }),
    error => error.name === 'AbortError',
  );
  assert.equal(sawCancel, true);
});

test('geminiImageContent converts image to inline base64 payload', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agy-img-'));
  const file = path.join(dir, 'sample.png');
  writeFileSync(file, png);
  try {
    const content = await geminiImageContent(file);
    assert.equal(content.type, 'image');
    assert.equal(content.mimeType, 'image/png');
    assert.ok(content.data.length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
