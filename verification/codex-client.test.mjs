import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import path from 'node:path';
import os from 'node:os';
import { resolveCodexRuntime } from './codex-runtime.mjs';
import { CodexClient } from './codex-client.mjs';

function fixture(run) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'math-codex-runtime-'));
  const file = relative => { const target = path.join(root, relative); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, 'test fixture'); return target; };
  try { return run(root, file); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('explicit Codex executable wins and an invalid override does not silently select another installation', () => fixture((root, file) => {
  const selected = file('custom cli/codex.exe');
  file('OpenAI/Codex/bin/bundled/codex.exe');
  const resolved = resolveCodexRuntime({ env: { CODEX_BINARY: selected, LOCALAPPDATA: root }, platform: 'win32', readVersion: () => { throw new Error('must not probe'); } });
  assert.equal(resolved.command, selected); assert.deepEqual(resolved.args, []); assert.equal(resolved.source, 'configured');
  assert.throws(() => resolveCodexRuntime({ env: { CODEX_BINARY: path.join(root, 'missing.exe'), LOCALAPPDATA: root }, platform: 'win32' }), /CODEX_BINARY/);
}));

test('Windows finds the newest desktop CLI by version, not by the directory timestamp', () => fixture((root, file) => {
  const newer = file('OpenAI/Codex/bin/newer/codex.exe'), older = file('OpenAI/Codex/bin/older/codex.exe');
  utimesSync(newer, new Date(1000), new Date(1000)); utimesSync(older, new Date(5000), new Date(5000));
  const resolved = resolveCodexRuntime({ env: { LOCALAPPDATA: root }, platform: 'win32', readVersion: candidate => candidate === newer ? '0.159.2' : '0.99.0' });
  assert.equal(resolved.command, newer); assert.equal(resolved.version, '0.159.2'); assert.equal(resolved.source, 'desktop');
}));

test('npm Windows shims invoke the package JS with Node and never a shell', () => fixture((root, file) => {
  const shim = file('npm/codex.cmd'), script = file('npm/node_modules/@openai/codex/bin/codex.js');
  const resolved = resolveCodexRuntime({ env: { PATH: path.dirname(shim) }, platform: 'win32', nodePath: 'node-runtime.exe' });
  assert.equal(resolved.command, 'node-runtime.exe'); assert.deepEqual(resolved.args, [script]);
  assert.deepEqual(resolveCodexRuntime({ env: { CODEX_BINARY: shim }, platform: 'win32', nodePath: 'node-runtime.exe' }), { command: 'node-runtime.exe', args: [script], binary: script, source: 'configured' });
}));

test('Linux PATH executable and direct JS override remain supported; unsupported shims fail clearly', () => fixture((root, file) => {
  const binary = file('bin/codex'), script = file('custom/codex.js'), shim = file('unsupported/codex.cmd');
  const resolved = resolveCodexRuntime({ env: { PATH: path.dirname(binary) }, platform: 'linux' });
  assert.equal(resolved.command, binary); assert.deepEqual(resolved.args, []);
  assert.deepEqual(resolveCodexRuntime({ env: { CODEX_BINARY: script }, nodePath: 'node' }).args, [script]);
  assert.throws(() => resolveCodexRuntime({ env: { CODEX_BINARY: shim }, platform: 'win32' }), /不兼容/);
  assert.throws(() => resolveCodexRuntime({ env: {}, platform: 'linux' }), /未找到 Codex/);
}));

function fakeClient(options = {}) {
  const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
  const calls = [];
  const client = new CodexClient({ transport: 'http', ...options, runtime: { command: 'node', args: ['codex.js'] }, spawn: (...args) => { calls.push(args); return child; } });
  return { client, child, calls };
}

test('spawn failure rejects pending and future requests immediately without exposing stderr', async () => {
  const { client, child, calls } = fakeClient();
  assert.deepEqual(calls[0].slice(0, 2), ['node', ['codex.js', 'app-server', '--stdio']]); assert.equal(calls[0][2].shell, false); assert.equal(calls[0][2].windowsHide, true);
  const first = client.request('initialize'), failure = new Error('spawn ENOENT');
  child.stderr.write('fake-credential'); child.emit('error', failure);
  await assert.rejects(first, error => error === failure); await assert.rejects(client.request('model/list'), error => error === failure);
  assert.equal(client.pending.size, 0);
});

test('HTTP is scoped to the OpenAI child process; auto retains the original Codex transport configuration', () => {
  const { client, calls } = fakeClient({ transport: 'auto' });
  assert.equal(client.transport, 'auto');
  assert.deepEqual(calls[0][1], ['codex.js', 'app-server', '--stdio']);
  client.close();
  let spawned = false;
  assert.throws(() => new CodexClient({ transport: 'unsupported', spawn: () => { spawned = true; } }), /http.*auto/);
  assert.equal(spawned, false);
});

test('Codex model list preserves Sol Ultra, supports pagination and filters unavailable/image-incompatible entries', async () => {
  const { client, child } = fakeClient();
  let buffer = '', pages = 0;
  child.stdin.on('data', chunk => {
    buffer += chunk.toString(); let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1);
      assert.equal(message.method, 'model/list'); pages++;
      const result = pages === 1 ? { data: [{ model: 'gpt-6.1-sol', supportedReasoningEfforts: [{ reasoningEffort: 'ultra' }], inputModalities: ['text', 'image'] }], nextCursor: 'more' } : { data: [{ model: 'hidden', hidden: true }, { model: 'text-only', inputModalities: ['text'] }], nextCursor: null };
      if (pages === 2) assert.equal(message.params.cursor, 'more');
      child.stdout.write(JSON.stringify({ id: message.id, result }) + '\n');
    }
  });
  assert.deepEqual(await client.models(), [{ model: 'gpt-6.1-sol', supportedReasoningEfforts: [{ reasoningEffort: 'ultra' }], inputModalities: ['text', 'image'] }]);
  assert.equal(pages, 2); client.close();
});

test('interactive tool requests are rejected and do not execute', async () => {
  const { client, child } = fakeClient();
  const response = new Promise(resolve => child.stdin.once('data', chunk => resolve(JSON.parse(chunk.toString()))));
  child.stdout.write(JSON.stringify({ id: 999, method: 'item/commandExecution/requestApproval', params: { command: 'must not execute' } }) + '\n');
  assert.deepEqual(await response, { id: 999, error: { code: -32601, message: 'Interactive tools are unavailable in image analysis.' } }); client.close();
});

function initializingClient(config, options = {}) {
  const calls = [], children = [];
  let appliedId;
  const client = new CodexClient({ transport: 'http', runtime: { command: 'node', args: ['codex.js'] }, ...options,
    spawn: (command, args, settings) => {
      calls.push({ command, args, settings });
      const match = args.find(arg => arg.startsWith('model_provider='));
      if (match) appliedId = match.split('=')[1].replaceAll('"', '');
      const child = new EventEmitter();
      child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.kill = () => { child.killed = true; child.emit('exit', 0); };
      let buffer = '';
      child.stdin.on('data', chunk => {
        buffer += chunk.toString(); let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const message = JSON.parse(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1);
          if (message.id === undefined) continue;
          assert.ok(['initialize', 'config/read'].includes(message.method));
          let result = { userAgent: 'mock' };
          if (message.method === 'config/read') {
            assert.equal(message.params.includeLayers, false);
            result = { config: appliedId ? { model_provider: appliedId, model_providers: { [appliedId]: { supports_websockets: options.ignoreOverride ? true : false } } } : config };
          }
          child.stdout.write(JSON.stringify({ id: message.id, result }) + '\n');
        }
      });
      children.push(child); return child;
    },
  });
  return { client, calls, children };
}

test('HTTP initialization uses a temporary first-party provider only after checking the effective configuration', async () => {
  const config = { model_provider: 'openai', model_providers: { math_error_notebook_http: { name: 'Existing provider', base_url: 'https://example.invalid' } } };
  const before = structuredClone(config);
  const { client, calls, children } = initializingClient(config);
  await client.initialize(); await client.initialize();
  assert.equal(calls.length, 2);
  assert.equal(children[0].killed, true);
  assert.equal(client.failure, null); // A retired probe's exit must not close the replacement.
  assert.deepEqual(calls[1].args, ['codex.js', '-c', 'model_provider="math_error_notebook_http_1"', '-c', 'model_providers.math_error_notebook_http_1={name="OpenAI",wire_api="responses",requires_openai_auth=true,supports_websockets=false,supports_standalone_web_search=true,env_http_headers={"OpenAI-Organization"="OPENAI_ORGANIZATION","OpenAI-Project"="OPENAI_PROJECT"}}', 'app-server', '--stdio']);
  assert.deepEqual(config, before);
  assert.equal(calls[1].settings.shell, false);
  client.close();
});

test('HTTP preference preserves configured third-party providers and auto skips configuration probing', async () => {
  for (const [config, options] of [[{ model_provider: 'custom', model_providers: { custom: { supports_websockets: true } } }, {}], [{ model_provider: 'openai' }, { transport: 'auto' }]]) {
    const { client, calls } = initializingClient(config, options);
    await client.initialize(); assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, ['codex.js', 'app-server', '--stdio']); client.close();
  }
});

test('a CLI that ignores the temporary HTTP setting fails before starting any model turn', async () => {
  const { client, children } = initializingClient({ model_provider: 'openai' }, { ignoreOverride: true });
  await assert.rejects(client.initialize(), /HTTP 配置未生效/);
  assert.equal(children.length, 2); client.close();
});

test('an implicit OpenAI default is optimized and its explicitly configured URL is retained without a shell', async () => {
  const baseUrl = 'https://example.invalid/backend-api/codex?x=$()';
  const { client, calls } = initializingClient({ model_provider: null, openai_base_url: baseUrl }, { runtime: { command: 'codex.exe', args: [], version: '0.160.0' } });
  await client.initialize(); assert.equal(calls.length, 2);
  const provider = calls[1].args.find(arg => arg.startsWith('model_providers.'));
  assert.ok(provider.includes(`base_url=${JSON.stringify(baseUrl)}`));
  assert.ok(provider.includes('http_headers={version="0.160.0"}'));
  assert.equal(calls[1].settings.shell, false); client.close();
});

test('closing during initialization rejects pending work and prevents a late configuration response from starting another process', async () => {
  const { client, child, calls } = fakeClient();
  let configRequest, resolveRequested;
  const requested = new Promise(resolve => { resolveRequested = resolve; });
  child.stdin.on('data', chunk => {
    const message = JSON.parse(chunk.toString());
    if (message.method === 'initialize') child.stdout.write(JSON.stringify({ id: message.id, result: {} }) + '\n');
    if (message.method === 'config/read') { configRequest = message; resolveRequested(); }
  });
  const initializing = client.initialize();
  await requested;
  // Resolve the RPC but close before its async continuation runs.
  child.stdout.write(JSON.stringify({ id: configRequest.id, result: { config: { model_provider: null } } }) + '\n');
  client.close(); client.close();
  await assert.rejects(initializing, /connection closed/);
  await assert.rejects(client.request('model/list'), /connection closed/);
  assert.equal(client.pending.size, 0);
  assert.equal(calls.length, 1);
});
