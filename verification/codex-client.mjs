import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';

export class CodexClient extends EventEmitter {
  constructor() {
    super();
    this.serial = 0;
    this.pending = new Map();
    this.child = spawn(/* turbopackIgnore: true */ process.env.CODEX_BINARY || 'codex', ['app-server', '--stdio'], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stderr.on('data', () => {}); // Never expose runtime logs or credentials in the UI.
    createInterface({ input: this.child.stdout }).on('line', line => {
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
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }
      this.pending.clear();
      this.emit('closed', error);
    };
    this.child.on('error', fail);
    this.child.on('exit', () => fail(new Error('Codex connection closed')));
  }
  send(message) { this.child.stdin.write(JSON.stringify(message) + '\n'); }
  request(method, params = {}, timeoutMs = 60000) {
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ id, method, params });
    });
  }
  async initialize() {
    const result = await this.request('initialize', {
      clientInfo: { name: 'math_error_notebook', title: '数学错题分析验证', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    this.send({ method: 'initialized', params: {} });
    return result;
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
  close() { this.child.kill(); }
}
