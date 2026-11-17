'use client';
import { useEffect, useRef, useState } from 'react';
import { BatchJobProgress, type JobSummary, type QueueSnapshot } from './QueueStatus';
import type { BatchCandidate, BatchPart, ImportBatch, Provider } from '../lib/types';
import { providerDisplayName } from '../lib/provider-display';

const endpoint = '/api/batches', imageUrl = (id:string) => `/api/workbench?image=${encodeURIComponent(id)}`;
async function api(options?:RequestInit, url=endpoint) {
  const response = await fetch(url, { cache:'no-store', ...options }), data = await response.json();
  if (!response.ok) throw new Error(data.error || '批量导入失败');
  return data;
}
const confidenceName = { high:'边界较确定', medium:'建议核对', low:'需要重点核对' };

function CropEditor({ part, index, disabled, onChange, onRemove, removable }: {
  part:BatchPart; index:number; disabled:boolean; onChange:(value:BatchPart)=>void; onRemove:()=>void; removable:boolean;
}) {
  const start = useRef<{x:number;y:number}|null>(null);
  const point = (event:React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x:Math.max(0,Math.min(1,(event.clientX-box.left)/box.width)), y:Math.max(0,Math.min(1,(event.clientY-box.top)/box.height)) };
  };
  return <div className="batch-part"><div className={`batch-crop${disabled ? ' disabled' : ''}`} onPointerDown={event => {
    if (disabled) return;
    event.currentTarget.setPointerCapture(event.pointerId); start.current = point(event);
  }} onPointerMove={event => {
    if (disabled || !start.current) return;
    const here = point(event), from = start.current;
    onChange({...part,x:Math.min(from.x,here.x),y:Math.min(from.y,here.y),w:Math.max(.005,Math.abs(from.x-here.x)),h:Math.max(.005,Math.abs(from.y-here.y))});
  }} onPointerUp={() => { start.current=null; }} onPointerCancel={() => { start.current=null; }}>
    <img draggable={false} src={imageUrl(part.imageId)} alt={`候选题照片区域 ${index+1}`}/><div className="batch-crop-box" style={{left:`${part.x*100}%`,top:`${part.y*100}%`,width:`${part.w*100}%`,height:`${part.h*100}%`}}/>
  </div><div className="batch-crop-fields">{(['x','y','w','h'] as const).map((key,i) => <label key={key}>{['左','上','宽','高'][i]}%<input type="number" disabled={disabled} min={key==='w'||key==='h' ? .5 : 0} max={100} step={.1} value={Math.round(part[key]*1000)/10} onChange={event => onChange({...part,[key]:Number(event.target.value)/100})}/></label>)}</div>{removable && <button type="button" disabled={disabled} className="text-button" onClick={onRemove}>移除此照片区域</button>}</div>;
}

export default function BatchImporter({ provider, model, effort, ready, onConfigure, onRefresh, onDirtyChange }: {
  provider:Provider; model:string; effort:string; ready:boolean; onConfigure:()=>void; onRefresh:()=>Promise<unknown>; onDirtyChange?:(dirty:boolean)=>void;
}) {
  const [batches,setBatches] = useState<ImportBatch[]>([]), [selectedId,setSelectedId] = useState('');
  const [draft,setDraft] = useState<BatchCandidate[]>([]), [draftVersion,setDraftVersion] = useState(0), [selectedCandidates,setSelectedCandidates] = useState<string[]>([]);
  const [jobsSummary,setJobsSummary] = useState<JobSummary[]>([]), [queue,setQueue] = useState<QueueSnapshot|null>(null);
  const [dirty,setDirty] = useState(false), [busy,setBusy] = useState(false), [error,setError] = useState(''), [message,setMessage] = useState(''), [note,setNote] = useState('');
  const input = useRef<HTMLInputElement>(null), mounted = useRef(false), requestNumber = useRef(0), drawer = useRef<HTMLDialogElement>(null);
  const dirtyRef = useRef(false), busyRef = useRef(false), draftRef = useRef<BatchCandidate[]>([]), versionRef = useRef(0), draftedId = useRef('');
  const selected = batches.find(batch => batch.id===selectedId) || (selectedId ? undefined : batches[0]);
  const selectedRef = useRef<ImportBatch|undefined>(selected); selectedRef.current = selected;
  const active = batches.some(batch => ['queued','running'].includes(batch.status)) || jobsSummary.some(job => ['queued','running'].includes(job.status)) || !!queue && (queue.running>0 || queue.queued>0);
  const conflict = !!selected && dirty && selected.version!==draftVersion;

  function markDirty(value:boolean) { dirtyRef.current=value; setDirty(value); }
  function loadDraft(batch?:ImportBatch) {
    const next = structuredClone(batch?.candidates || []);
    draftedId.current=batch?.id || ''; draftRef.current=next; versionRef.current=batch?.version || 0;
    setDraft(next); setDraftVersion(versionRef.current); setSelectedCandidates([]); markDirty(false);
  }
  function applyBatch(batch:ImportBatch) {
    setBatches(current => {
      const existing=current.find(item => item.id===batch.id);
      if (existing && existing.version>batch.version) return current;
      return existing ? current.map(item => item.id===batch.id ? batch : item) : [batch,...current];
    });
  }
  async function refresh(preferred?:string) {
    const number=++requestNumber.current, data=await api();
    if (!mounted.current || number!==requestNumber.current) return data.batches as ImportBatch[];
    setBatches(previous => {
      const incoming = data.batches as ImportBatch[], retained = dirtyRef.current ? previous.find(batch => batch.id===draftedId.current) : undefined;
      return retained && !incoming.some(batch => batch.id===retained.id) ? [retained,...incoming] : incoming;
    });
    if (data.jobsSummary) setJobsSummary(data.jobsSummary);
    if (data.queue) setQueue(data.queue);
    setSelectedId(current => preferred || (data.batches.some((batch:ImportBatch) => batch.id===current) || dirtyRef.current ? current : data.batches[0]?.id || ''));
    return data.batches as ImportBatch[];
  }
  useEffect(() => {
    mounted.current=true; void refresh().catch(caught => { if (mounted.current) setError(caught.message); });
    return () => { mounted.current=false; requestNumber.current++; };
  }, []);
  useEffect(() => { if (!dirtyRef.current) loadDraft(selected); }, [selected?.id,selected?.version]);
  useEffect(() => {
    const timer=setInterval(() => { if (!busyRef.current) void refresh().catch(caught => { if (mounted.current) setError(caught.message); }); }, active ? 2000 : 5000);
    return () => clearInterval(timer);
  }, [active]);
  useEffect(() => { onDirtyChange?.(dirty || busy); }, [dirty,busy,onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    const warn=(event:BeforeUnloadEvent) => { if (dirtyRef.current || busyRef.current) { event.preventDefault(); event.returnValue=''; } };
    window.addEventListener('beforeunload',warn); return () => window.removeEventListener('beforeunload',warn);
  }, []);

  function mutate(next:BatchCandidate[]) {
    if (busyRef.current) return;
    draftRef.current=next; setDraft(next); markDirty(true); setMessage('');
  }
  async function runAction(work:()=>Promise<void>) {
    if (busyRef.current) return;
    // An earlier poll must not restore old candidates after this mutation succeeds.
    requestNumber.current++;
    busyRef.current=true; setBusy(true); setError(''); setMessage('');
    try { await work(); }
    catch (caught) { if (mounted.current) setError(caught instanceof Error ? caught.message : '操作失败'); }
    finally { busyRef.current=false; if (mounted.current) setBusy(false); }
  }
  async function action(body:object, batch=selectedRef.current) {
    if (!batch) throw new Error('请选择批次');
    return api({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:batch.id,...body})});
  }
  async function saveDraft() {
    const batch=selectedRef.current;
    if (!batch) throw new Error('请选择批次');
    const data=await action({action:'save',version:versionRef.current,candidates:draftRef.current},batch);
    applyBatch(data.batch); loadDraft(data.batch);
    return data.batch as ImportBatch;
  }
  async function save() { await runAction(async () => { await saveDraft(); setMessage('切题草稿已保存。'); }); }
  async function selectBatch(id:string) {
    if (id===selectedRef.current?.id) return;
    await runAction(async () => { if (dirtyRef.current) await saveDraft(); setSelectedId(id); });
  }
  async function choosePhotos() {
    if (!ready || !model) return;
    await runAction(async () => { if (dirtyRef.current) await saveDraft(); input.current?.click(); });
  }
  async function configure() { await runAction(async () => { if (dirtyRef.current) await saveDraft(); onConfigure(); }); }
  async function upload(files:File[]) {
    if (!files.length) return;
    if (files.length>5) { setError('每批最多上传5张照片'); return; }
    await runAction(async () => {
      if (dirtyRef.current) await saveDraft();
      const form=new FormData(); files.forEach(file => form.append('images',file));
      form.append('provider',provider); form.append('model',model); form.append('effort',effort); form.append('note',note);
      const data=await api({method:'POST',body:form});
      applyBatch(data.batch); setSelectedId(data.batch.id); loadDraft(data.batch); setNote('');
      await onRefresh(); await refresh(data.batch.id);
      setMessage('新批次已上传并进入切题队列；之前的分析继续处理。');
    });
  }
  async function retry() {
    if (dirtyRef.current && !window.confirm('重新识别会替换切题草稿。放弃尚未保存的修改并继续？')) return;
    await runAction(async () => { const data=await action({action:'retry'}); applyBatch(data.batch); loadDraft(data.batch); setMessage('已重新排队识别。'); });
  }
  async function confirm() {
    await runAction(async () => {
      const batch=dirtyRef.current ? await saveDraft() : selectedRef.current;
      if (!batch) throw new Error('请选择批次');
      const data=await action({action:'confirm',version:batch.version},batch);
      applyBatch(data.batch); loadDraft(data.batch); await onRefresh(); await refresh(data.batch.id);
      setMessage(`已生成 ${data.jobs.length} 道分析任务，最多同时分析 2 道；完成后自动处理下一题，可继续导入下一批。`);
    });
  }
  async function remove() {
    if (!selectedRef.current || !window.confirm('移除这次批量导入草稿？上传照片副本仍保留在本机，不会删除原始照片。')) return;
    await runAction(async () => { await action({action:'remove'}); loadDraft(); setSelectedId(''); await refresh(); setMessage('批量导入草稿已移除，照片副本和电脑原图未删除。'); });
  }
  async function reloadDraft() {
    if (dirtyRef.current && !window.confirm('重新载入会放弃当前未保存的切题修改。是否继续？')) return;
    await runAction(async () => {
      const id=selectedRef.current?.id; await refresh();
      const data=id ? await api(undefined,`${endpoint}?id=${encodeURIComponent(id)}`) : null;
      if (data) { applyBatch(data.batch); loadDraft(data.batch); }
      setMessage('已载入最新切题草稿。');
    });
  }
  function updateCandidate(id:string,change:(candidate:BatchCandidate)=>BatchCandidate) { mutate(draftRef.current.map(candidate => candidate.id===id ? change(candidate) : candidate)); }
  function move(index:number,direction:-1|1) {
    const target=index+direction; if (target<0 || target>=draftRef.current.length) return;
    const next=[...draftRef.current]; [next[index],next[target]]=[next[target],next[index]]; mutate(next);
  }
  function merge() {
    const chosen=draftRef.current.filter(candidate => selectedCandidates.includes(candidate.id));
    if (chosen.length<2) { setError('请至少勾选两道候选题再合并'); return; }
    const parts=chosen.flatMap(candidate => candidate.parts); if (parts.length>5) { setError('合并后超过5个照片区域，请先移除不需要的区域'); return; }
    const first=draftRef.current.findIndex(candidate => selectedCandidates.includes(candidate.id));
    const combined:BatchCandidate={id:crypto.randomUUID(),title:chosen.map(candidate => candidate.title).join('＋').slice(0,160),confidence:chosen.some(candidate => candidate.confidence==='low') ? 'low' : 'medium',note:'手动合并跨照片或跨页题，请核对区域顺序。',parts};
    const next=draftRef.current.filter(candidate => !selectedCandidates.includes(candidate.id)); next.splice(first,0,combined); mutate(next); setSelectedCandidates([]);
  }
  function split(index:number,direction:'rows'|'columns') {
    const candidate=draftRef.current[index]; if (candidate.parts.length!==1) { setError('含多个照片区域的候选题请先拆开或移除多余区域，再执行二等分'); return; }
    const part=candidate.parts[0],first={...part},second={...part};
    if (direction==='rows') { first.h=part.h/2; second.y=part.y+part.h/2; second.h=part.h/2; }
    else { first.w=part.w/2; second.x=part.x+part.w/2; second.w=part.w/2; }
    const next=[...draftRef.current]; next.splice(index,1,{...candidate,id:crypto.randomUUID(),title:`${candidate.title}（上/左）`,confidence:'low',note:'手动拆分，请调整边界。',parts:[first]},{...candidate,id:crypto.randomUUID(),title:`${candidate.title}（下/右）`,confidence:'low',note:'手动拆分，请调整边界。',parts:[second]}); mutate(next);
  }
  function addManual(imageId=selected?.sourceImageIds[0]) {
    if (!imageId) return;
    mutate([...draftRef.current,{id:crypto.randomUUID(),title:`手动候选题 ${draftRef.current.length+1}`,confidence:'low',note:'手动新增，请框选完整大题。',parts:[{imageId,x:0,y:0,w:1,h:1}]}]);
  }

  return <section className="page-section batch-page"><div className="page-title"><div><p className="eyebrow">多张错题照片 / 先切题再分析</p><h1>批量错题导入</h1><p>切题按批排队，题目最多 2 道同时分析；上一批处理中也可继续导入和确认下一批。</p></div><button type="button" className="batch-records-toggle" onClick={() => drawer.current?.showModal()} disabled={!batches.length}>导入记录 · {batches.length}</button></div>
    <div className="panel batch-upload"><div><strong>当前分析通道：{providerDisplayName(provider)} · {model || '未就绪'}</strong><p>新批次使用当前设置；已入队的题目继续使用确认时的设置。上传内容默认都是错题，正确题请提前截掉。</p><button type="button" disabled={busy} onClick={() => void configure()}>切换通道或模型</button></div><div><input ref={input} className="file-input" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={event => { const files=Array.from(event.target.files || []); event.target.value=''; void upload(files); }}/><label className="field">批次说明 <span>可选</span><textarea rows={2} maxLength={2000} disabled={busy} value={note} onChange={event => setNote(event.target.value)} placeholder="例如：第2张是第1张最后一题的续页。"/></label><button className="primary" disabled={!ready || !model || busy} onClick={() => void choosePhotos()}>{busy ? '正在处理…' : '选择 1–5 张照片并识别切题'}</button>{!ready && <p className="alert">当前通道尚未连接，请先完成配置。</p>}</div></div>
    {message && <p role="status" className="success">{message}</p>}{error && <p role="alert" className="alert">{error}</p>}
    {!!batches.length && selected && <div className="batch-review"><div className="panel batch-status"><div><strong>{selected.status==='review' ? '请核对切题结果' : selected.status==='confirmed' ? '已生成逐题任务' : selected.status==='failed' ? '切题需要处理' : selected.status==='queued' ? '等待切题' : '正在自动切题'}</strong><p>{selected.message}</p><small className="batch-status-time">批次时间 {new Date(selected.createdAt).toLocaleString('zh-CN')}</small></div><div className="batch-actions">{selected.status==='failed' && <button disabled={busy} onClick={() => void retry()}>重新识别</button>}{['review','failed'].includes(selected.status) && <button disabled={busy} onClick={() => addManual()}>手动新增候选题</button>}{selected.status!=='confirmed' && <button disabled={busy} className="delete-button" onClick={() => void remove()}>移除批次</button>}</div></div>
        <div className="batch-sources">{selected.sourceImageIds.map((id,index) => <figure key={id}><img src={imageUrl(id)} alt={`批次原图 ${index+1}`}/><figcaption>原图 {index+1} · 保持不变</figcaption></figure>)}</div>
        {['queued','running'].includes(selected.status) && <div className="panel empty short"><div className="spinner"/><h3>{selected.status==='queued' ? '这批照片已排队等待切题' : '模型正在识别每道题的边界'}</h3><p>切题逐批进行，完成后先核对预览；可继续上传下一批，已有分析会继续处理。</p></div>}
        {selected.status==='confirmed' && <BatchJobProgress batch={selected} jobs={jobsSummary} disabled={!ready || !model || busy} onContinue={() => void choosePhotos()}/>}
        {conflict && <div className="alert batch-draft-conflict" role="alert"><p>这批切题草稿已在其他页面更新，当前修改保留。请先复制需保留的修改，重新载入最新草稿后再合并。</p><button disabled={busy} onClick={() => void reloadDraft()}>重新载入最新草稿</button></div>}
        {(['review','failed'].includes(selected.status) || dirty) && !!draft.length && <><div className="panel batch-edit-toolbar"><label><input type="checkbox" disabled={busy} checked={selectedCandidates.length===draft.length} onChange={event => setSelectedCandidates(event.target.checked ? draft.map(candidate => candidate.id) : [])}/>全选候选题</label><span>已选 {selectedCandidates.length} 道{dirty ? ' · 有未保存的修改' : ''}</span><button disabled={busy || selectedCandidates.length<2} onClick={merge}>合并已选为一道题</button><button disabled={busy || !dirty} onClick={() => void save()}>保存切题草稿</button><button className="primary" disabled={busy || selected.status==='confirmed'} onClick={() => void confirm()}>确认切分并逐题分析</button></div>
          <fieldset className="batch-candidates batch-candidate-fields" disabled={busy}>{draft.map((candidate,index) => <article className="panel batch-candidate" key={candidate.id}><header><label><input type="checkbox" checked={selectedCandidates.includes(candidate.id)} onChange={event => setSelectedCandidates(ids => event.target.checked ? [...ids,candidate.id] : ids.filter(id => id!==candidate.id))}/><span>候选题 {index+1}</span></label><em className={`confidence ${candidate.confidence}`}>{confidenceName[candidate.confidence]}</em><div><button disabled={index===0} onClick={() => move(index,-1)}>上移</button><button disabled={index===draft.length-1} onClick={() => move(index,1)}>下移</button></div></header>
            <label className="field">题目名称<input maxLength={160} value={candidate.title} onChange={event => updateCandidate(candidate.id,value => ({...value,title:event.target.value}))}/></label><label className="field">核对备注<textarea rows={2} maxLength={1000} value={candidate.note} onChange={event => updateCandidate(candidate.id,value => ({...value,note:event.target.value}))}/></label>
            <div className="candidate-parts">{candidate.parts.map((part,partIndex) => <CropEditor key={`${part.imageId}-${partIndex}`} part={part} index={partIndex} disabled={busy} removable={candidate.parts.length>1} onRemove={() => updateCandidate(candidate.id,value => ({...value,parts:value.parts.filter((_,i) => i!==partIndex)}))} onChange={next => updateCandidate(candidate.id,value => ({...value,parts:value.parts.map((item,i) => i===partIndex ? next : item)}))}/>)}</div>
            <div className="candidate-controls"><span>跨页题添加区域：</span>{selected.sourceImageIds.map((id,sourceIndex) => <button key={id} disabled={candidate.parts.length>=5} onClick={() => updateCandidate(candidate.id,value => ({...value,parts:[...value.parts,{imageId:id,x:0,y:0,w:1,h:1}]}))}>＋原图 {sourceIndex+1}</button>)}<button onClick={() => split(index,'rows')}>上下二等分</button><button onClick={() => split(index,'columns')}>左右二等分</button><button className="delete-button" onClick={() => mutate(draft.filter(item => item.id!==candidate.id))}>删除候选题</button></div>
          </article>)}</fieldset></>}
    </div>}
    {!batches.length && <div className="panel empty short"><h3>还没有批量导入记录</h3><p>上传后先生成可编辑的切题预览；确认前不会开始错因分析。</p></div>}
    <dialog ref={drawer} className="batch-drawer" aria-label="导入记录" onClick={event => { if (event.target === event.currentTarget) drawer.current?.close(); }}>
      <div className="batch-drawer-head"><strong>导入记录</strong><button type="button" aria-label="关闭导入记录" title="关闭" onClick={() => drawer.current?.close()}>×</button></div>
      <div className="batch-list">{batches.map(batch => <button type="button" disabled={busy} className={batch.id===selected?.id ? 'active' : ''} key={batch.id} onClick={() => { void selectBatch(batch.id); drawer.current?.close(); }}><strong>{new Date(batch.createdAt).toLocaleString('zh-CN')}</strong><span>{batch.sourceImageIds.length} 张照片 · {batch.candidates.length} 道候选</span><small>{batch.message}</small></button>)}</div>
    </dialog>
  </section>;
}
