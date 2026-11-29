'use client';
import { useEffect, useRef, useState } from 'react';
import type { Job, Provider } from '../lib/types';

type BatchFigureStatus = 'queued' | 'running' | 'completed' | 'failed';
type CachedFigureStatus = 'pending' | 'ready' | 'saved' | 'failed';

export default function FigureEditor({
  job,
  question,
  provider,
  model,
  effort,
  batchStatus,
  onBusyChange,
}: {
  job: Job;
  question: string;
  provider?: Provider;
  model?: string;
  effort?: string;
  batchStatus?: BatchFigureStatus;
  onBusyChange: (busy: boolean) => void;
}) {
  const [previews,setPreviews]=useState<string[]>([]);
  const [cachedStatus,setCachedStatus]=useState<CachedFigureStatus>('pending');
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [answerBusy,setAnswerBusy]=useState(false);
  const fileInput=useRef<HTMLInputElement>(null);
  const busyCallback=useRef(onBusyChange);
  busyCallback.current=onBusyChange;

  // Only load already-saved figures when selected; never auto-trigger model generation on check.
  useEffect(()=>{
    let alive=true;
    setLoading(true);
    void (async()=>{
      try {
        const response=await fetch(`/api/figures?job=${encodeURIComponent(job.id)}`,{cache:'no-store'});
        const data=await response.json();
        if(!response.ok)throw new Error(data.error || '读取配图失败');
        if(!alive)return;
        setPreviews(Array.isArray(data.previews) ? data.previews : []);
        const autoStatus = data.automatic?.status as CachedFigureStatus | undefined;
        setCachedStatus(autoStatus || (data.previews?.length ? 'saved' : 'pending'));
        if(autoStatus === 'failed' && data.automatic?.notes) setError(data.automatic.notes);
        else setError('');
      } catch(e) {
        if(alive)setError(e instanceof Error?e.message:'读取配图失败');
      } finally {
        if(alive)setLoading(false);
      }
    })();
    return ()=>{alive=false;};
  },[job.id,batchStatus]);

  useEffect(()=>()=>{busyCallback.current(false);},[]);

  const regenerate=async()=>{
    setBusy(true);setError('');busyCallback.current(true);
    try {
      const response=await fetch('/api/figures',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({jobId:job.id,action:'automatic',question,force:true,provider,model,effort}),
      });
      const data=await response.json();
      if(!response.ok)throw new Error(data.error || '自动配图失败');
      setPreviews(data.previews);
      setCachedStatus('ready');
    } catch(e) {
      setError(e instanceof Error?e.message:'自动配图失败');
      setCachedStatus('failed');
    } finally {
      setBusy(false);busyCallback.current(false);
    }
  };

  const useAnswerLibrary=async()=>{
    setAnswerBusy(true);setError('');
    try{
      const response=await fetch('/api/figures',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jobId:job.id,action:'answer',question})});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error || '老师答案库取图失败');
      setPreviews(data.previews);
      setCachedStatus('ready');
    }catch(e){setError(e instanceof Error?e.message:'老师答案库取图失败');}
    finally{setAnswerBusy(false);}
  };

  const upload=async(file:File)=>{
    setAnswerBusy(true);setError('');
    try{
      const body=new FormData();body.set('job',job.id);body.set('figure',file);
      const response=await fetch('/api/figures',{method:'POST',body});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error || '上传配图失败');
      setPreviews(data.previews);
      setCachedStatus('ready');
    }catch(e){setError(e instanceof Error?e.message:'上传配图失败');}
    finally{setAnswerBusy(false);if(fileInput.current)fileInput.current.value='';}
  };

  const ready = previews.length > 0 || cachedStatus === 'ready';
  const status = batchStatus === 'queued' ? 'queued'
    : batchStatus === 'running' ? 'running'
    : batchStatus === 'completed' ? 'completed'
    : batchStatus === 'failed' ? 'failed'
    : busy ? 'running'
    : error ? 'failed'
    : ready ? 'completed'
    : 'queued';
  const statusText = batchStatus === 'queued' ? '队列中'
    : batchStatus === 'running' || busy ? '处理中'
    : batchStatus === 'completed' ? '完成'
    : batchStatus === 'failed' || error ? '失败'
    : loading ? '加载中'
    : ready ? '已就绪'
    : '待补齐';

  return <div className="figure-editor">
    <div className="figure-heading"><strong className={`figure-status ${status}`} aria-live="polite">配图 {statusText}</strong><button type="button" disabled={busy||batchStatus==='queued'||batchStatus==='running'} onClick={()=>void regenerate()}>{error?'重试自动配图':ready?'重新生成配图':'单独生成配图'}</button><button type="button" disabled={busy||answerBusy||batchStatus==='queued'||batchStatus==='running'} onClick={useAnswerLibrary}>{answerBusy?'取图中…':'改用老师答案库原图'}</button><button type="button" disabled={busy||answerBusy||batchStatus==='queued'||batchStatus==='running'} onClick={()=>fileInput.current?.click()}>上传原题配图</button><input ref={fileInput} type="file" accept="image/*" hidden onChange={event=>{const file=event.target.files?.[0];if(file)void upload(file);}}/></div>
    {error && <p className="alert">{error}</p>}
    {!!previews.length&&<div className="figure-previews">{previews.map((src,i)=><div key={i}><img src={src} alt={`自动还原的原题配图 ${i+1}`}/></div>)}</div>}
  </div>;
}
