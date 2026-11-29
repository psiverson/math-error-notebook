import { statSync } from 'node:fs';
import path from 'node:path';

function isFile(file) {
  try { return statSync(file).isFile(); } catch { return false; }
}

function fromFile(file, source, nodePath) {
  const binary = path.resolve(file);
  const extension = path.extname(binary).toLowerCase();
  if (extension === '.js' || extension === '.mjs' || extension === '.cjs') {
    return { command: nodePath, args: [binary], binary, source };
  }
  return { command: binary, args: [], binary, source };
}

function onPath(name, env, platform) {
  const directories = (env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const names = platform === 'win32' && !path.extname(name)
    ? [name + '.exe', name + '.cmd', name]
    : [name];
  for (const directory of directories) {
    for (const candidate of names) {
      const file = path.join(directory.replace(/^"|"$/g, ''), candidate);
      if (isFile(file)) return file;
    }
  }
  return undefined;
}

/** Resolve the local Antigravity CLI (`agy`) without invoking a shell or modifying user configuration. */
export function resolveGeminiRuntime({ env = process.env, platform = process.platform, nodePath = process.execPath } = {}) {
  const override = (env.AGY_BINARY || env.GEMINI_BINARY)?.trim().replace(/^"|"$/g, '');
  if (override) {
    const explicit = isFile(override) ? override : !/[\\/]/.test(override) ? onPath(override, env, platform) : undefined;
    if (!explicit) throw new Error('AGY_BINARY / GEMINI_BINARY 指定的 Antigravity CLI 程序不存在，请检查路径');
    return fromFile(explicit, 'configured', nodePath);
  }

  const available = onPath('agy', env, platform);
  if (available) return fromFile(available, 'path', nodePath);

  const candidates = platform === 'win32'
    ? [
        env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'),
        env.USERPROFILE && path.join(env.USERPROFILE, '.local', 'bin', 'agy.exe'),
        env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Antigravity CLI', 'agy.exe'),
      ]
    : [
        env.HOME && path.join(env.HOME, '.local', 'bin', 'agy'),
      ];

  for (const candidate of candidates) {
    if (candidate && isFile(candidate)) return fromFile(candidate, 'default', nodePath);
  }

  throw new Error('未找到 Antigravity CLI (agy)。请安装 Antigravity CLI（irm https://antigravity.google/cli/install.ps1 | iex）并登录 Google AI 账号，或设置 AGY_BINARY');
}
