'use client';
import { useEffect, useRef, useState } from 'react';
import type { Job } from '../lib/types';
import { providerDisplayName } from '../lib/provider-display';
type Crop={x:number;y:number;w:number;h:number};
type Figure={kind:'crop'|'redraw';imageId:string;crop:Crop;elements?:unknown[]};
type Draft={elements:unknown[];notes:string;preview:string;imageId:string;crop:Crop};
const initial:Crop={x:0.1,y:0.1,w:0.8,h:0.8};
async function api(jobId:string,body?:object) {
  const response=await fetch(`/api/figures?job=${encodeURIComponent(jobId)}`,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jobId,...body})}:{cache:'no-store'});
  const data=await response.json();if(!response.ok)throw new Error(data.error);return data;
}
export default function FigureEditor({job,onBusyChange}:{job:Job;onBusyChange:(busy:boolean)=>void}) {
  const [figures,setFigures]=useState<Figure[]>([]),[previews,setPreviews]=useState<string[]>([]);
  const [opened,setOpened]=useState(false),[imageId,setImageId]=useState(job.imageIds[0]),[crop,setCrop]=useState<Crop>(initial);
  const [busy,setBusy]=useState(false),[ready,setReady]=useState(false),[error,setError]=useState(''),[draft,setDraft]=useState<Draft|null>(null);
  const start=useRef<{x:number;y:number}|null>(null);
  useEffect(()=>{let alive=true;api(job.id).then(d=>{if(alive){setFigures(d.figures);setPreviews(d.previews);setReady(true);}}).catch(e=>{if(alive)setError(e.message);});return()=>{alive=false;};},[job.id]);
  async function save(next:Figure[]) {
    setBusy(true);onBusyChange(true);setError('');
    try {const data=await api(job.id,{action:'save',figures:next});setFigures(data.figures);setPreviews(data.previews);setDraft(null);}catch(e){setError(e instanceof Error?e.message:'保存失败');}
    finally{setBusy(false);onBusyChange(false);}
  }
  async function redraw() {
    setBusy(true);onBusyChange(true);setError('');setDraft(null);
    try{const data=await api(job.id,{action:'redraw',imageId,crop});setDraft({...data,imageId,crop:{...crop}});}catch(e){setError(e instanceof Error?e.message:'重绘失败');}
    finally{setBusy(false);onBusyChange(false);}
  }
  function adoptDraft() {
    if(!draft)return;
    const replacement:Figure={kind:'redraw',imageId:draft.imageId,crop:draft.crop,elements:draft.elements};
    const existing=figures.findIndex(f=>f.imageId===draft.imageId && JSON.stringify(f.crop)===JSON.stringify(draft.crop));
    void save(existing < 0 ? [...figures,replacement] : figures.map((f,i)=>i===existing?replacement:f));
  }
  function point(e:React.PointerEvent<HTMLDivElement>){const r=e.currentTarget.getBoundingClientRect();return{x:Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))};}
  return <div className="figure-editor">
    <div className="figure-heading"><strong>题目配图 · 已保存 {figures.length} 张</strong><button type="button" disabled={!ready||busy} onClick={()=>setOpened(v=>!v)}>{opened?'收起选图':'从原图裁取配图'}</button></div>
    {error&&<p className="error-message" role="alert">{error}</p>}
    {!!figures.length&&<div className="figure-previews">{figures.map((f,i)=><div key={i}><img src={previews[i]} alt={`已保存配图 ${i+1}`} /><span>{f.kind==='crop'?'原图裁剪':'已确认重绘'}</span><button type="button" disabled={busy} onClick={()=>save(figures.filter((_,n)=>n!==i))}>移除配图 {i+1}</button></div>)}</div>}
    {opened&&<>
      <p>在原图上拖动框选图形，保留点名、尺寸和原题给定线条。裁剪会保留选区内全部笔迹；若手写辅助线与原图重叠，可尝试重绘。</p>
      <p>重绘沿用本题分析通道：{providerDisplayName(job.provider)} · {job.model}。</p>
      <label>选择原图<select disabled={busy} value={imageId} onChange={e=>{setImageId(e.target.value);setCrop(initial);setDraft(null);}}>{job.imageIds.map((id,i)=><option key={id} value={id}>原图 {i+1}</option>)}</select></label>
      <div className="crop-surface" onPointerDown={e=>{if(busy)return;e.currentTarget.setPointerCapture(e.pointerId);start.current=point(e);}} onPointerMove={e=>{if(!start.current||busy)return;const p=point(e),s=start.current;setCrop({x:Math.min(s.x,p.x),y:Math.min(s.y,p.y),w:Math.max(.005,Math.abs(s.x-p.x)),h:Math.max(.005,Math.abs(s.y-p.y))});}} onPointerUp={()=>{start.current=null;}} onPointerCancel={()=>{start.current=null;}}>
        <img draggable={false} src={`/api/workbench?image=${imageId}`} alt="框选配图的原始照片"/><div className="crop-box" style={{left:`${crop.x*100}%`,top:`${crop.y*100}%`,width:`${crop.w*100}%`,height:`${crop.h*100}%`}}/>
      </div>
      <div className="crop-fields">{(['x','y','w','h'] as const).map((k,i)=><label key={k}>{['左侧 %','顶部 %','宽度 %','高度 %'][i]}<input type="number" min={k==='w'||k==='h'?0.5:0} max={100} step={0.1} disabled={busy} value={Math.round(crop[k]*1000)/10} onChange={e=>setCrop({...crop,[k]:Number(e.target.value)/100})}/></label>)}</div>
      <div className="figure-buttons"><button type="button" disabled={busy||figures.length>=8} onClick={()=>save([...figures,{kind:'crop',imageId,crop}])}>保存原图选区</button><button type="button" disabled={busy||figures.length>=8} onClick={redraw}>选区不清晰？尝试重绘</button></div>
      {busy&&<p role="status">正在处理配图，请稍候；重绘可能需要几分钟。</p>}
      {draft&&<div className="redraw-draft"><strong>重绘预览 · 尚未采用</strong><p>请与上方原图核对点名、线条及已知条件。采用后替换同一选区的配图；原始照片不变。</p><img src={draft.preview} alt="待核对的重绘配图"/>{draft.notes&&<p>{draft.notes}</p>}<button type="button" disabled={busy} onClick={adoptDraft}>核对无误，采用重绘图</button><button type="button" disabled={busy} onClick={()=>setDraft(null)}>放弃重绘</button></div>}
    </>}
    <small>保存后随本题题干一同导出，可重复组卷使用；原始照片保持不变。</small>
  </div>;
}
