'use client';

import { useEffect, useState } from 'react';
import type { SolutionFigure } from '../lib/types';

type FigurePayload = { figures:SolutionFigure[]; previews:string[] };

async function solutionApi(jobId:string, body?:object):Promise<FigurePayload> {
  const response = await fetch(`/api/solution-figures?job=${encodeURIComponent(jobId)}`, body
    ? { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ jobId, ...body }) }
    : { cache:'no-store' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '过程图操作失败');
  return data;
}

export default function SolutionFigures({ jobId }:{ jobId:string }) {
  const [figures, setFigures] = useState<SolutionFigure[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [draft, setDraft] = useState<FigurePayload | null>(null);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let alive = true;
    setFigures([]); setPreviews([]); setDraft(null); setOpened(false);
    setError(''); setMessage('');
    solutionApi(jobId).then(data => {
      if (!alive) return;
      setFigures(data.figures);
      setPreviews(data.previews);
    }).catch(caught => {
      if (alive) setError(caught instanceof Error ? caught.message : '读取过程图失败');
    });
    return () => { alive = false; };
  }, [jobId]);

  async function generate() {
    setBusy(true); setError(''); setMessage(''); setDraft(null);
    try {
      const data = await solutionApi(jobId, { action:'generate' });
      setDraft(data);
      setMessage(data.figures.length ? '过程图已生成，请逐张核对文字、对应关系与分类。' : '这道题的已保存解答不需要额外过程图。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '生成过程图失败');
    } finally {
      setBusy(false);
    }
  }

  async function save(next:SolutionFigure[]) {
    setBusy(true); setError(''); setMessage('');
    try {
      const data = await solutionApi(jobId, { action:'save', figures:next });
      setFigures(data.figures); setPreviews(data.previews); setDraft(null);
      setMessage(data.figures.length ? '过程图已加入满分解答。' : '已移除满分解答中的过程图。');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '保存过程图失败');
    } finally {
      setBusy(false);
    }
  }

  function editDraft(index:number, key:'title'|'caption', value:string) {
    setDraft(previous => previous ? {
      ...previous,
      figures:previous.figures.map((figure, i) => i === index ? { ...figure, [key]:value } : figure),
    } : previous);
  }

  return <div className="solution-figures">
    {!!figures.length && <div className="solution-figure-saved">
      <div className="solution-figure-heading"><strong>解答过程图</strong><button type="button" disabled={busy} onClick={() => setOpened(value => !value)}>{opened ? '收起' : '管理过程图'}</button></div>
      <div className="solution-figure-grid">{figures.map((figure, index) => <figure key={figure.id}>
        <img src={previews[index]} alt={figure.title}/>
        <figcaption><strong>{figure.title}</strong>{figure.caption && <span>{figure.caption}</span>}</figcaption>
        {opened && <button type="button" disabled={busy} onClick={() => save(figures.filter((_, i) => i !== index))}>移除此图</button>}
      </figure>)}</div>
    </div>}
    {!figures.length && !opened && <button type="button" className="solution-figure-trigger" disabled={busy} onClick={() => setOpened(true)}>＋ 满分解答过程图</button>}
    {opened && <div className="solution-figure-editor">
      <p>按已保存的满分解答提取分类、函数区间或关键几何关系；多解情况分图呈现，采用前请逐张核对。</p>
      <div className="solution-figure-actions"><button type="button" className="primary" disabled={busy} onClick={generate}>{busy ? '正在生成…' : figures.length || draft?.figures.length ? '重新生成过程图' : '生成过程图'}</button>{figures.length > 0 && !draft && <button type="button" disabled={busy} onClick={() => save([])}>移除全部过程图</button>}</div>
      {draft && !!draft.figures.length && <div className="solution-figure-draft">
        <div className="solution-figure-grid">{draft.figures.map((figure, index) => <figure key={figure.id}>
          <img src={draft.previews[index]} alt={figure.title || `过程图 ${index + 1}`}/>
          <label>图题<input value={figure.title} maxLength={80} onChange={event => editDraft(index, 'title', event.target.value)}/></label>
          <label>说明<textarea rows={2} value={figure.caption} maxLength={400} onChange={event => editDraft(index, 'caption', event.target.value)}/></label>
        </figure>)}</div>
        <div className="solution-figure-actions"><button type="button" className="primary" disabled={busy || draft.figures.some(figure => !figure.title.trim())} onClick={() => save(draft.figures)}>核对无误，采用这组图</button><button type="button" disabled={busy} onClick={() => setDraft(null)}>放弃预览</button></div>
      </div>}
    </div>}
    {error && <p className="alert" role="alert">{error}</p>}
    {message && <p className="success" role="status">{message}</p>}
  </div>;
}
