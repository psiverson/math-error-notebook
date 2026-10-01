import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const versionCache = new Map();

function isFile(file) {
  try { return statSync(file).isFile(); } catch { return false; }
}

function nativeVersion(file) {
  const info = statSync(file), key = `${file}:${info.size}:${info.mtimeMs}`;
  if (versionCache.has(key)) return versionCache.get(key);
  const result = spawnSync(file, ['--version'], { encoding: 'utf8', windowsHide: true, shell: false, timeout: 3000 });
  const version = result.status === 0 ? result.stdout?.match(/\b(\d+\.\d+\.\d+(?:-[\w.-]+)?)\b/)?.[1] : undefined;
  versionCache.set(key, version);
  return version;
}

function compareVersions(a, b) {
  const left = a.split('-')[0].split('.').map(Number), right = b.split('-')[0].split('.').map(Number);
  for (let index = 0; index < 3; index++) if (left[index] !== right[index]) return left[index] - right[index];
  // Prefer a stable version over a prerelease of the same version.
  return Number(!a.includes('-')) - Number(!b.includes('-'));
}

function fromFile(file, source, nodePath) {
  const binary = path.resolve(file), extension = path.extname(binary).toLowerCase();
  if (['.cmd', '.bat', '.ps1'].includes(extension)) {
    const script = path.join(path.dirname(binary), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (!isFile(script)) throw new Error('Codex 启动脚本不兼容，请将 CODEX_BINARY 设置为 codex.exe 的完整路径');
    return { command: nodePath, args: [script], binary: script, source };
  }
  if (extension === '.js' || extension === '.mjs') return { command: nodePath, args: [binary], binary, source };
  return { command: binary, args: [], binary, source };
}

function onPath(name, env, platform) {
  const directories = (env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const names = platform === 'win32' && !path.extname(name) ? [name + '.exe', name + '.cmd', name + '.ps1', name] : [name];
  for (const directory of directories) for (const candidate of names) {
    const file = path.join(directory.replace(/^"|"$/g, ''), candidate);
    if (isFile(file)) return file;
  }
}

/** Resolve an executable without invoking a shell or changing the user's Codex configuration. */
export function resolveCodexRuntime({ env = process.env, platform = process.platform, nodePath = process.execPath, readVersion = nativeVersion } = {}) {
  const override = env.CODEX_BINARY?.trim().replace(/^"|"$/g, '');
  if (override) {
    const explicit = isFile(override) ? override : !/[\\/]/.test(override) ? onPath(override, env, platform) : undefined;
    if (!explicit) throw new Error('CODEX_BINARY 指定的 Codex 程序不存在，请检查路径');
    return fromFile(explicit, 'configured', nodePath);
  }

  if (platform === 'win32' && env.LOCALAPPDATA) {
    const directory = path.join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
    if (existsSync(directory)) {
      const candidates = [];
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const file = path.join(directory, entry.name, 'codex.exe');
        if (!isFile(file)) continue;
        const version = readVersion(file);
        if (version) candidates.push({ file, version, modified: statSync(file).mtimeMs });
      }
      candidates.sort((a, b) => compareVersions(b.version, a.version) || b.modified - a.modified);
      if (candidates.length) return { ...fromFile(candidates[0].file, 'desktop', nodePath), version: candidates[0].version };
    }
  }

  const available = onPath('codex', env, platform);
  if (available) return fromFile(available, 'path', nodePath);
  throw new Error('未找到 Codex CLI。请安装 Codex，或将 CODEX_BINARY 设置为 codex.exe 的完整路径');
}
