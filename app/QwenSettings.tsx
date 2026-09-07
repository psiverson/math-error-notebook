'use client';
import { useEffect, useState } from 'react';
type Config={baseUrl:string;model:string;configured:boolean};
export default function QwenSettings({onSaved}:{onSaved:()=>void}) {
  const [config,setConfig]=useState<Config|null>(null),[apiKey,setApiKey]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
  useEffect(()=>{fetch('/api/providers',{cache:'no-store'}).then(async r=>{const d=await r.json();if(!r.ok)throw new Error(d.error);setConfig(d);}).catch(e=>setError(e.message));},[]);
  async function perform(action:'save'|'test') {
    setBusy(true);setError('');setMessage('');
    try{
      const response=await fetch('/api/providers',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(action==='save'?{action,...config,apiKey}:{action})});
      const data=await response.json();if(!response.ok)throw new Error(data.error);
      if(action==='save'){setConfig(data);setApiKey('');setMessage('配置已保存到本机。');onSaved();}else setMessage(data.message);
    }catch(e){setError(e instanceof Error?e.message:'配置失败');}finally{setBusy(false);}
  }
  return <details className="qwen-settings"><summary>千问 API 配置</summary>
    {config&&<><p>通过阿里云 Responses API 直连，不经过 Codex。密钥只写入本机服务端配置文件，保存后不回显。</p>
      <label className="field">接口地址<select value={config.baseUrl} disabled={busy} onChange={e=>setConfig({...config,baseUrl:e.target.value})}><option value="https://dashscope.aliyuncs.com/compatible-mode/v1">新版 · /compatible-mode/v1</option><option value="https://dashscope.aliyuncs.com/api/v2/apps/protocols/compatible-mode/v1">示例旧版 · /api/v2/apps/protocols/compatible-mode/v1</option></select></label>
      <label className="field">千问模型 ID<input value={config.model} disabled={busy} maxLength={160} onChange={e=>setConfig({...config,model:e.target.value})}/></label>
      <label className="field">API Key <span>{config.configured?'已配置；留空保持原密钥':'尚未配置'}</span><input type="password" autoComplete="new-password" value={apiKey} disabled={busy} maxLength={512} placeholder={config.configured?'填写新密钥可替换':'填入阿里云百炼 API Key'} onChange={e=>setApiKey(e.target.value)}/></label>
      <div className="figure-buttons"><button type="button" disabled={busy||!config.model} onClick={()=>perform('save')}>保存千问配置</button><button type="button" disabled={busy||!config.configured} onClick={()=>perform('test')}>测试已保存配置</button></div><small>测试会发送一条简短文本并产生少量 API 用量；不会发送题目图片。</small></>}
    {busy&&<p role="status">正在处理…</p>}{message&&<p role="status" className="success">{message}</p>}{error&&<p role="alert" className="alert">{error}</p>}
  </details>;
}
