'use client';
import { useEffect, useRef, useState } from 'react';

type Counts = { problems: number; analyses: number; teacherAnswers: number; homework: number; images: number };
type Preview = { token: string; createdAt: string; summary: Counts; currentSummary: Counts; relation: 'first' | 'newer' | 'older' | 'identical' | 'diverged'; bytes: number };
const sizes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
const counts = (value: Counts) => `错题 ${value.problems} 道 · 分析 ${value.analyses} 次 · 教师答案 ${value.teacherAnswers} 道 · 批改 ${value.homework} 次 · 原图与页面 ${value.images} 份`;
async function command(body: object) {
  const response = await fetch('/api/handoff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '交接失败');
  return data;
}

export default function HandoffControls({ blocked }: { blocked: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [done, setDone] = useState(false);
  const [restorePhrase, setRestorePhrase] = useState('');

  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);

  useEffect(() => {
    const reloadOther = (event: StorageEvent) => {
      if (event.key === 'math-handoff-applied') window.location.reload();
    };
    window.addEventListener('storage', reloadOther);
    return () => window.removeEventListener('storage', reloadOther);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  function open() {
    setMessage('');
    setError('');
    setPreview(null);
    setConfirmed(false);
    setDone(false);
    setRestorePhrase('');
    dialog.current?.showModal();
  }

  async function exportData() {
    setMenuOpen(false);
    open();
    setBusy(true);
    setMessage('正在整理数据库和全部附件，请保持页面打开…');
    try {
      const result = await command({ action: 'export' });
      const anchor = document.createElement('a');
      anchor.href = result.download;
      anchor.download = '';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setMessage(`已生成 ${sizes(result.bytes)} 的交接包。请确认下载完成；此后若有新修改，请重新导出。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '导出失败');
    } finally {
      setBusy(false);
    }
  }

  async function choose(file: File) {
    setMenuOpen(false);
    open();
    setBusy(true);
    setMessage('正在接收交接包…');
    try {
      const data = await new Promise<Preview>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/handoff');
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) setMessage(`正在接收交接包：${Math.round((event.loaded / event.total) * 100)}%。`);
        };
        xhr.onload = () => {
          try {
            const value = JSON.parse(xhr.responseText);
            if (xhr.status >= 400) reject(new Error(value.error || '导入检查失败'));
            else resolve(value);
          } catch {
            reject(new Error('服务器未返回有效结果，请重试'));
          }
        };
        xhr.onerror = () => reject(new Error('连接中断，请重新选择交接包'));
        xhr.onabort = () => reject(new Error('上传已取消'));
        xhr.send(file);
      });
      setPreview(data);
      setMessage('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '检查失败');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function apply() {
    if (!preview || !confirmed || blocked) return;
    setBusy(true);
    setError('');
    setMessage('正在自动备份本机资料并导入，请保持页面打开…');
    try {
      const result = await command({ action: 'import', token: preview.token, allowDiverged: preview.relation === 'diverged', restorePhrase });
      try {
        localStorage.setItem('math-handoff-applied', String(Date.now()));
      } catch {}
      setPreview(null);
      setDone(true);
      setMessage(`导入完成，原资料已备份至：${result.backup}。点击“刷新并开始使用”载入。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '导入失败');
      setMessage('');
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    if (busy || done) return;
    if (preview) {
      try {
        await command({ action: 'discard', token: preview.token });
      } catch {}
    }
    setPreview(null);
    dialog.current?.close();
  }

  function reload() {
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('math-error-draft-') || key.startsWith('math-homework-')) localStorage.removeItem(key);
      }
    } catch {}
    window.location.reload();
  }

  return (
    <div className="dropdown-wrap" ref={wrapRef}>
      <button
        type="button"
        className="dropdown-trigger"
        disabled={blocked || busy || done}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        title={blocked ? '请先保存当前修改并完成上传' : '两台电脑资料交接（用前导入，用后导出）'}
        onClick={() => setMenuOpen((prev) => !prev)}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="7 10 12 15 17 10" />
          <line x1="12" y1="15" x2="12" y2="3" />
        </svg>
        <span>资料交接</span>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      <div className={`dropdown-menu${menuOpen ? ' is-open' : ''}`} role="menu">
        <button
          type="button"
          className="dropdown-item"
          role="menuitem"
          disabled={blocked || busy || done}
          onClick={() => void exportData()}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
          <span>导出资料包</span>
        </button>
        <button
          type="button"
          className="dropdown-item"
          role="menuitem"
          disabled={blocked || busy || done}
          onClick={() => {
            setMenuOpen(false);
            input.current?.click();
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          <span>导入资料包</span>
        </button>
      </div>

      <input
        ref={input}
        type="file"
        accept=".mathhandoff"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void choose(file);
        }}
      />

      <dialog
        ref={dialog}
        className="handoff-dialog"
        onCancel={(event) => {
          event.preventDefault();
          void close();
        }}
        aria-labelledby="handoff-title"
      >
        <h2 id="handoff-title">资料交接</h2>
        <p>包含已保存的错题、教师答案、批改记录、原图与 PDF（不含本机模型密钥与登录态）。</p>
        <p className="muted">交接包未加密，请保存在私人网盘或自用 U 盘。</p>
        {message && <p role="status">{message}</p>}
        {error && <p role="alert" className="handoff-error">{error}</p>}
        {preview && (
          <div className="handoff-preview">
            <p><strong>生成时间：</strong>{new Date(preview.createdAt).toLocaleString()} · {sizes(preview.bytes)}</p>
            <p><strong>包内资料：</strong>{counts(preview.summary)}</p>
            <p><strong>本机资料：</strong>{counts(preview.currentSummary)}</p>
            {preview.relation === 'older' && (
              <>
                <p className="handoff-error">这是本机已使用过的旧交接包，默认阻止覆盖。</p>
                <details>
                  <summary>需要从旧备份恢复？</summary>
                  <p>恢复会放弃本机较新的修改。确定回退时输入“恢复旧版本”，操作前仍会备份本机资料。</p>
                  <input aria-label="恢复旧版本确认文字" value={restorePhrase} disabled={busy} onChange={(event) => setRestorePhrase(event.target.value)} />
                </details>
              </>
            )}
            {preview.relation === 'identical' ? (
              <p>内容与本机相同，无需导入。</p>
            ) : (preview.relation !== 'older' || restorePhrase === '恢复旧版本') && (
              <>
                <p>
                  {preview.relation === 'diverged'
                    ? '两份资料可能在不同电脑修改过，导入会整体替换本机资料（不自动合并）。'
                    : preview.relation === 'newer'
                      ? '交接记录确认这份资料接续本机版本。'
                      : '这台电脑尚无交接记录，可以接收资料。'}
                </p>
                <label className="handoff-confirm">
                  <input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />
                  我确认用交接包替换本机已保存资料（导入前自动备份本机版本）。
                </label>
                <button type="button" className="btn-primary" disabled={!confirmed || busy || blocked} onClick={() => void apply()}>
                  备份本机并导入
                </button>
              </>
            )}
          </div>
        )}
        <div className="handoff-footer">
          {done ? (
            <button type="button" className="btn-primary" onClick={reload}>刷新并开始使用</button>
          ) : (
            <button type="button" disabled={busy} onClick={() => void close()}>{preview ? '取消导入' : '关闭'}</button>
          )}
        </div>
      </dialog>
    </div>
  );
}
