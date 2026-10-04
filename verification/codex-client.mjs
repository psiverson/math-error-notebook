import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { resolveCodexRuntime } from './codex-runtime.mjs';

export class CodexClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.serial = 0;
    this.pending = new Map();
    this.failure = null;
    const transport = options.transport ?? process.env.MATH_CODEX_TRANSPORT ?? 'http';
    if (!['http', 'auto'].includes(transport)) throw new Error('MATH_CODEX_TRANSPORT 仅支持 http 或 auto');
    this.transport = transport;
    this.runtime = options.runtime || resolveCodexRuntime();
    this.spawn = options.spawn || spawn;
    this.startServer();
  }
  startServer(configArgs = []) {
    if (this.failure) throw this.failure;
    const previousChild = this.child;
    const previousReader = this.reader;
    const runtime = this.runtime;
    const child = this.spawn(/* turbopackIgnore: true */ runtime.command, [...runtime.args, ...configArgs, 'app-server', '--stdio'], {
      windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stderr.on('data', () => {}); // Never expose runtime logs or credentials in the UI.
    this.reader = createInterface({ input: child.stdout });
    this.reader.on('line', line => {
      if (child !== this.child) return;
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id !== undefined && this.pending.has(message.id)) {
        const request = this.pending.get(message.id);
        clearTimeout(request.timer);
        this.pending.delete(message.id);
        message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result);
      } else if (message.id !== undefined && message.method) {
        // This image-analysis client does not execute tools or approve external actions.
        this.send({ id: message.id, error: { code: -32601, message: 'Interactive tools are unavailable in image analysis.' } });
      } else this.emit('notification', message);
    });
    const fail = error => {
      if (child !== this.child || this.failure) return;
      this.failure = error;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }
      this.pending.clear();
      this.emit('closed', error);
    };
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.on('exit', () => fail(new Error('Codex connection closed')));
    // No turn exists yet. Retire only our own initial configuration probe.
    previousReader?.close();
    if (previousChild) this.retireChild(previousChild);
  }
  send(message) {
    if (this.failure) throw this.failure;
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  request(method, params = {}, timeoutMs = 60000) {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  async handshake() {
    const result = await this.request('initialize', {
      clientInfo: { name: 'math_error_notebook', title: '数学错题分析验证', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    this.send({ method: 'initialized', params: {} });
    return result;
  }
  initialize() {
    return this.initializing ??= this.initializeTransport();
  }
  async initializeTransport() {
    const initial = await this.handshake();
    if (this.transport === 'auto') return initial;
    const current = await this.request('config/read', { includeLayers: false });
    if (!current.config || typeof current.config !== 'object') throw new Error('Codex 未返回有效配置，无法核对连接方式');
    // Respect user-configured third-party providers. Never overwrite their routes.
    // config/read leaves this null when the built-in OpenAI default is in use.
    if ((current.config.model_provider ?? 'openai') !== 'openai') return initial;
    const providers = current.config.model_providers ?? {};
    let id = 'math_error_notebook_http', suffix = 1;
    while (Object.hasOwn(providers, id)) id = `math_error_notebook_http_${suffix++}`;
    // Built-in openai cannot be overridden in new CLIs. Use a process-only
    // provider without writing config.toml or changing any existing sessions.
    // The exact name "OpenAI" preserves first-party model/backend routing.
    // Leaving base_url unset keeps Codex's auth-dependent default endpoint;
    // an explicit OpenAI base URL and organization/project headers stay intact.
    const fields = ['name="OpenAI"', 'wire_api="responses"', 'requires_openai_auth=true', 'supports_websockets=false', 'supports_standalone_web_search=true', 'env_http_headers={"OpenAI-Organization"="OPENAI_ORGANIZATION","OpenAI-Project"="OPENAI_PROJECT"}'];
    if (current.config.openai_base_url) fields.push(`base_url=${JSON.stringify(current.config.openai_base_url)}`);
    const version = this.runtime.version ?? initial.userAgent?.match(/^[^/\s]+\/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(?=\s|$)/)?.[1];
    if (version) fields.push(`http_headers={version=${JSON.stringify(version)}}`);
    this.startServer(['-c', `model_provider="${id}"`, '-c', `model_providers.${id}={${fields.join(',')}}`]);
    const ready = await this.handshake();
    const effective = await this.request('config/read', { includeLayers: false });
    if (effective.config?.model_provider !== id || effective.config.model_providers?.[id]?.supports_websockets !== false) {
      throw new Error('Codex HTTP 配置未生效，请刷新连接或设置 MATH_CODEX_TRANSPORT=auto');
    }
    return ready;
  }
  async models() {
    const models = [];
    let cursor;
    do {
      const page = await this.request('model/list', { limit: 100, ...(cursor ? { cursor } : {}) });
      models.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return models.filter(m => !m.hidden && (!m.inputModalities || m.inputModalities.includes('image')));
  }
  retireChild(child) {
    // Close the pipes we own as well as the process. npm wrappers can pass
    // these handles to the native CLI; EOF/broken pipes let it retire too.
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
    child.kill();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    if (!this.failure) {
      const error = new Error('Codex connection closed');
      this.failure = error;
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
      this.pending.clear();
      this.emit('closed', error);
    }
    this.reader.close(); this.retireChild(this.child);
  }
}
