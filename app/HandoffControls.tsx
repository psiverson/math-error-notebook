'use client';
import { useEffect, useRef, useState } from 'react';

type Counts={problems:number;analyses:number;teacherAnswers:number;homework:number;images:number};
type Preview={token:string;createdAt:string;summary:Counts;currentSummary:Counts;relation:'first'|'newer'|'older'|'identical'|'diverged';bytes:number};
const sizes=(bytes:number)=>`${(bytes/1024/1024).toFixed(1)} MiB`;
const counts=(value:Counts)=>`错题 ${value.problems} 道 · 分析 ${value.analyses} 次 · 教师答案 ${value.teacherAnswers} 道 · 批改 ${value.homework} 次 · 原图与页面 ${value.images} 份`;
async function command(body:object){const response=await fetch('/api/handoff',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw new Error(data.error||'交接失败');return data;}

export default function HandoffControls({blocked}:{blocked:boolean}){
  const input=useRef<HTMLInputElement>(null),dialog=useRef<HTMLDialogElement>(null);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[preview,setPreview]=useState<Preview|null>(null),[confirmed,setConfirmed]=useState(false),[done,setDone]=useState(false);
  const [restorePhrase,setRestorePhrase]=useState('');
  useEffect(()=>{if(!busy)return;const warn=(event:BeforeUnloadEvent)=>event.preventDefault();window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[busy]);
  useEffect(()=>{const reloadOther=(event:StorageEvent)=>{if(event.key==='math-handoff-applied')window.location.reload();};window.addEventListener('storage',reloadOther);return()=>window.removeEventListener('storage',reloadOther);},[]);
  function open(){setMessage('');setError('');setPreview(null);setConfirmed(false);setDone(false);setRestorePhrase('');dialog.current?.showModal();}
  async function exportData(){
    open();setBusy(true);setMessage('正在整理数据库和全部附件，资料较多时需要一些时间。请保持页面打开。');
    try{const result=await command({action:'export'});const anchor=document.createElement('a');anchor.href=result.download;anchor.download='';document.body.appendChild(anchor);anchor.click();anchor.remove();setMessage(`已生成 ${sizes(result.bytes)} 的交接包。请确认浏览器下载完成，再上传至私人网盘或复制到 U 盘。此后若继续修改资料，需要重新导出。`);}catch(e){setError(e instanceof Error?e.message:'导出失败');}finally{setBusy(false);}
  }
  async function choose(file:File){
    open();setBusy(true);setMessage('正在接收交接包…');
    try{
      const data=await new Promise<Preview>((resolve,reject)=>{const xhr=new XMLHttpRequest();xhr.open('POST','/api/handoff');xhr.setRequestHeader('Content-Type','application/octet-stream');xhr.upload.onprogress=event=>{if(event.lengthComputable)setMessage(`正在接收交接包：${Math.round(event.loaded/event.total*100)}%。接收后将校验全部资料…`);};xhr.onload=()=>{try{const value=JSON.parse(xhr.responseText);if(xhr.status>=400)reject(new Error(value.error||'导入检查失败'));else resolve(value);}catch{reject(new Error('服务器未返回有效结果，请重试'));}};xhr.onerror=()=>reject(new Error('连接中断，请重新选择交接包'));xhr.onabort=()=>reject(new Error('上传已取消'));xhr.send(file);});
      setPreview(data);setMessage('');
    }catch(e){setError(e instanceof Error?e.message:'检查失败');}finally{setBusy(false);if(input.current)input.current.value='';}
  }
  async function apply(){
    if(!preview||!confirmed||blocked)return;setBusy(true);setError('');setMessage('正在自动备份本机资料并导入，请保持页面打开。');
    try{const result=await command({action:'import',token:preview.token,allowDiverged:preview.relation==='diverged',restorePhrase});try{localStorage.setItem('math-handoff-applied',String(Date.now()));}catch{}setPreview(null);setDone(true);setMessage(`导入完成。本机原有资料已备份到：${result.backup}。点击“刷新并开始使用”载入交接后的资料。`);}catch(e){setError(e instanceof Error?e.message:'导入失败');setMessage('');}finally{setBusy(false);}
  }
  async function close(){if(busy||done)return;if(preview)try{await command({action:'discard',token:preview.token});}catch{}setPreview(null);dialog.current?.close();}
  function reload(){try{for(const key of Object.keys(localStorage))if(key.startsWith('math-error-draft-')||key.startsWith('math-homework-'))localStorage.removeItem(key);}catch{}window.location.reload();}
  return <section className="handoff-toolbar" aria-label="两台电脑资料交接">
    <div><strong>资料交接</strong><small>{blocked?'请先保存当前修改并完成上传':'用前导入，用后导出；同一时间只在一台电脑修改。'}</small></div>
    <div className="handoff-actions"><button disabled={blocked||busy||done} onClick={()=>void exportData()}>导出交接包</button><button disabled={blocked||busy||done} onClick={()=>input.current?.click()}>导入交接包</button></div>
    <input ref={input} type="file" accept=".mathhandoff" hidden onChange={event=>{const file=event.target.files?.[0];if(file)void choose(file);}} />
    <dialog ref={dialog} className="handoff-dialog" onCancel={event=>{event.preventDefault();void close();}} aria-labelledby="handoff-title">
      <h2 id="handoff-title">资料交接</h2><p>交接包包含已保存的错题、教师答案、批改记录、原图和 PDF。模型密钥、登录和电脑设置保留在各自电脑上。</p>
      <p className="muted">交接包未加密，请保存在私人网盘或自用 U 盘；网页中尚未保存的修改不会包含在内。</p>
      {message&&<p role="status">{message}</p>}{error&&<p role="alert" className="handoff-error">{error}</p>}
      {preview&&<div className="handoff-preview"><p><strong>交接包生成于：</strong>{new Date(preview.createdAt).toLocaleString()} · {sizes(preview.bytes)}</p><p><strong>包内资料：</strong>{counts(preview.summary)}</p><p><strong>本机资料：</strong>{counts(preview.currentSummary)}</p>
        {preview.relation==='older'&&<><p className="handoff-error">这是本机已使用过的旧交接包，默认阻止覆盖。</p><details><summary>需要从旧备份恢复？</summary><p>恢复会放弃本机较新的修改。只有确定需要回退时，才输入“恢复旧版本”。操作前仍会备份本机资料。</p><input aria-label="恢复旧版本确认文字" value={restorePhrase} disabled={busy} onChange={event=>setRestorePhrase(event.target.value)} /></details></>}
        {preview.relation==='identical'?<p>内容与本机相同，无需导入。</p>:(preview.relation!=='older'||restorePhrase==='恢复旧版本')&&<>
          <p>{preview.relation==='diverged'?'两份资料没有可确认的前后关系，可能两台电脑都修改过。导入会用包内资料整体替换本机资料，不会自动合并。请先确认这正是你要保留的版本。':preview.relation==='newer'?'交接记录确认这份资料接续本机版本。':'这台电脑尚无交接记录，可以接收资料。'}</p>
          <label className="handoff-confirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event=>setConfirmed(event.target.checked)} />我确认用交接包替换本机已保存资料；导入前会自动备份本机版本。</label><button disabled={!confirmed||busy||blocked} onClick={()=>void apply()}>备份本机并导入</button>
        </>}
      </div>}
      <div className="handoff-footer">{done?<button onClick={reload}>刷新并开始使用</button>:<button disabled={busy} onClick={()=>void close()}>{preview?'取消导入':'关闭'}</button>}</div>
    </dialog>
  </section>;
}
