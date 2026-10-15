import { existsSync } from 'node:fs';
import path from 'node:path';

const key = Symbol.for('math-notebook.handoff-gate');
const gate = globalThis[key] ??= { busy: false, active: 0, failed: false };
export function withDataAccess(handler) {
  return async function (...args) {
    if (gate.busy || gate.failed || existsSync(path.resolve('data/.handoff-transaction.json'))) {
      return Response.json({ error: gate.failed ? '交接恢复未完成，请重启软件后重试。' : '正在交接数据，请稍后重试。' }, { status: 503, headers: { 'Retry-After': '3' } });
    }
    gate.active++;
    try { return await handler(...args); } finally { gate.active--; }
  };
}
export async function exclusively(task) {
  if (gate.busy || gate.failed || gate.active) throw new Error('有操作正在处理中，请稍后再交接；识别任务需先完成或停止。');
  gate.busy = true;
  try { return await task(); } finally { gate.busy = false; }
}
export function requireRecovery() { gate.failed = true; }
