'use client';
import { useEffect, useRef, useState } from 'react';
import type { Job } from '../lib/types';

export default function FigureEditor({job,question,onBusyChange}:{job:Job;question:string;onBusyChange:(busy:boolean)=>void}) {
  const [previews,setPreviews]=useState<string[]>([]);
  const [busy,setBusy]=useState(true),[error,setError]=useState(''),[notes,setNotes]=useState('');
  const [answerBusy,setAnswerBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const fileInput=useRef<HTMLInputElement>(null);
  const busyCallback=useRef(onBusyChange);
  busyCallback.current=onBusyChange;
  useEffect(()=>{
    let alive=true;
    setBusy(true);setError('');setPreviews([]);setNotes('');busyCallback.current(true);
    const timer=setTimeout(async()=>{
      try {
        const response=await fetch('/api/figures',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jobId:job.id,action:'automatic',question,force:revision>0})});
        const data=await response.json();
        if(!response.ok)throw new Error(data.error || '自动配图失败');
        if(alive){setPreviews(data.previews);setNotes(data.notes);}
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
      setPreviews(data.previews);setNotes(data.notes);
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
      setPreviews(data.previews);setNotes(data.notes);
    }catch(e){setError(e instanceof Error?e.message:'上传配图失败');}
    finally{setAnswerBusy(false);if(fileInput.current)fileInput.current.value='';}
  };
  return <div className="figure-editor">
    <div className="figure-heading"><strong>题目配图 · {busy?'自动还原中':error?'待处理':previews.length?`${previews.length} 张干净配图`:'原题无需配图'}</strong><button type="button" disabled={busy} onClick={()=>setRevision(v=>v+1)}>{error?'重试自动配图':'重新生成配图'}</button><button type="button" disabled={busy||answerBusy} onClick={useAnswerLibrary}>{answerBusy?'取图中…':'改用老师答案库原图'}</button><button type="button" disabled={busy||answerBusy} onClick={()=>fileInput.current?.click()}>上传原题配图</button><input ref={fileInput} type="file" accept="image/*" hidden onChange={event=>{const file=event.target.files?.[0];if(file)void upload(file);}}/></div>
    {busy&&<p role="status">正在从原题照片识别并还原配图，去除手写作答和解题辅助线，可能需要几分钟。</p>}
    {error&&<p className="error-message" role="alert">{error}。导出前需要成功还原配图。</p>}
    {!!previews.length&&<div className="figure-previews">{previews.map((src,i)=><div key={i}><img src={src} alt={`自动还原的原题配图 ${i+1}`}/><span>白底黑线 · 原题图形还原</span></div>)}</div>}
    {notes&&<p>{notes}</p>}
    <small>无需手动框选；配图自动保存并随题干导出。老师答案库里有这道题时，优先直接采用试卷上的印刷原图；请核对点名及原题线条，发现不符可重新生成。原始照片保持不变。</small>
  </div>;
}
