'use client';
import { useEffect, useRef, useState } from 'react';
import type { Job } from '../lib/types';

type BatchFigureStatus = 'queued' | 'running' | 'completed' | 'failed';

export default function FigureEditor({job,question,batchStatus,onBusyChange}:{job:Job;question:string;batchStatus?:BatchFigureStatus;onBusyChange:(busy:boolean)=>void}) {
  const [previews,setPreviews]=useState<string[]>([]);
  const [busy,setBusy]=useState(true),[error,setError]=useState('');
  const [answerBusy,setAnswerBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const fileInput=useRef<HTMLInputElement>(null);
  const busyCallback=useRef(onBusyChange);
  busyCallback.current=onBusyChange;
  useEffect(()=>{
    let alive=true;
    setBusy(true);setError('');setPreviews([]);busyCallback.current(true);
    const timer=setTimeout(async()=>{
      try {
        const response=await fetch('/api/figures',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jobId:job.id,action:'automatic',question,force:revision>0})});
        const data=await response.json();
        if(!response.ok)throw new Error(data.error || '自动配图失败');
        if(alive)setPreviews(data.previews);
      } catch(e) {if(alive)setError(e instanceof Error?e.message:'自动配图失败');}
      finally {if(alive){setBusy(false);busyCallback.current(false);}}
    },800);
    return ()=>{alive=false;clearTimeout(timer);busyCallback.current(false);};
  },[job.id,question,revision]);
  const useAnswerLibrary=async()=>{
    setAnswerBusy(true);setError('');
    try{
      const response=await fetch('/api/figures',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jobId:job.id,action:'answer',question})});
      const data=await response.json();
      if(!response.ok)throw new Error(data.error || '老师答案库取图失败');
      setPreviews(data.previews);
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
    }catch(e){setError(e instanceof Error?e.message:'上传配图失败');}
    finally{setAnswerBusy(false);if(fileInput.current)fileInput.current.value='';}
  };
  const status = batchStatus === 'queued' ? 'queued'
    : batchStatus === 'running' ? 'running'
    : batchStatus === 'completed' ? 'completed'
    : batchStatus === 'failed' ? 'failed'
    : error ? 'failed'
    : busy ? 'running'
    : 'completed';
  const statusText = {queued:'队列中',running:'处理中',completed:'完成',failed:'失败'}[status];
  return <div className="figure-editor">
    <div className="figure-heading"><strong className={`figure-status ${status}`} aria-live="polite">处理配图 {statusText}</strong><button type="button" disabled={busy||batchStatus==='queued'||batchStatus==='running'} onClick={()=>setRevision(v=>v+1)}>{error?'重试自动配图':'重新生成配图'}</button><button type="button" disabled={busy||answerBusy||batchStatus==='queued'||batchStatus==='running'} onClick={useAnswerLibrary}>{answerBusy?'取图中…':'改用老师答案库原图'}</button><button type="button" disabled={busy||answerBusy||batchStatus==='queued'||batchStatus==='running'} onClick={()=>fileInput.current?.click()}>上传原题配图</button><input ref={fileInput} type="file" accept="image/*" hidden onChange={event=>{const file=event.target.files?.[0];if(file)void upload(file);}}/></div>
    {!!previews.length&&<div className="figure-previews">{previews.map((src,i)=><div key={i}><img src={src} alt={`自动还原的原题配图 ${i+1}`}/></div>)}</div>}
  </div>;
}
