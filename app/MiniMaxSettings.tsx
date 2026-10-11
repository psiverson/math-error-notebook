'use client';
import { useEffect, useRef, useState } from 'react';
import type { Model } from '../lib/types';

type Config = { baseUrl: string; model: string; configured: boolean; models: Model[]; subscriptionVerified?: boolean; entitlementMessage?: string };
const endpoint = '/api/minimax';

export default function MiniMaxSettings({ onSaved }: { onSaved: () => void }) {
  const [config, setConfig] = useState<Config | null>(null);
  const [apiKey, setApiKey] = useState(''), [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(''), [error, setError] = useState('');
  const [verified, setVerified] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    fetch(endpoint, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '读取 MiniMax 配置失败');
      if (mounted.current) setConfig(data);
    }).catch(error => { if (mounted.current && !controller.signal.aborted) setError(error.message); });
    return () => { mounted.current = false; controller.abort(); };
  }, []);

  async function perform(action: 'save' | 'test') {
    if (!config || busy) return;
    setBusy(true); setError(''); setMessage(''); setVerified(false);
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'save'
          ? { action, baseUrl: config.baseUrl, model: config.model, apiKey }
          : { action }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'MiniMax 配置失败');
      if (!mounted.current) return;
      if (action === 'save') {
        setConfig(data); setApiKey(''); setVerified(data.subscriptionVerified === true);
        setMessage(data.subscriptionVerified === true ? 'MiniMax 配置已保存，订阅已验证。' : data.entitlementMessage || '密钥已加密保存，请检查已保存订阅。'); onSaved();
      } else {
        setConfig(current => current ? { ...current, ...(Array.isArray(data.models) ? { models: data.models } : {}), subscriptionVerified: data.subscriptionVerified === true, entitlementMessage: data.entitlementMessage || data.message } : current);
        setVerified(data.subscriptionVerified === true);
        setMessage(data.entitlementMessage || data.message || '暂未确认订阅权限，请核对套餐密钥。');
        onSaved();
      }
    } catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : 'MiniMax 配置失败'); }
    finally { if (mounted.current) setBusy(false); }
  }

  return <details className="qwen-settings" open={!config?.subscriptionVerified}>
    <summary>MiniMax 订阅套餐配置</summary>
    {config && <>
      <p>密钥在本机加密保存，仅当前 Windows 用户可使用，保存后不回显。新任务使用当前配置。</p>
      <p>订阅模式使用套餐详情中的 <b>sk-cp</b> 密钥。普通 API 密钥不能直接确认套餐权限，请从 MiniMax 套餐详情复制订阅密钥。</p>
      {config.configured && !config.subscriptionVerified && <p role="status" className="alert">{config.entitlementMessage || '已保存密钥，尚未验证订阅权限。若保存的是 sk-api 密钥，请替换成套餐详情中的 sk-cp 密钥。'}</p>}
      <label className="field">接口地址<select value={config.baseUrl} disabled={busy} onChange={event => setConfig({ ...config, baseUrl: event.target.value })}>
        <option value="https://api.minimax.cn/v1">MiniMax 国内接口</option>
        <option value="https://api.minimaxi.com/v1">MiniMax 国内旧接口</option>
      </select></label>
      <label className="field">默认订阅模型<select value={config.model} disabled={busy || !config.models?.length} onChange={event => setConfig({ ...config, model: event.target.value })}>
        {!config.models?.length && <option value={config.model || ''}>暂无可用的图片模型</option>}
        {config.models?.map(item => <option key={item.model} value={item.model}>{item.displayName}</option>)}
      </select></label>
      <label className="field">订阅 API Key <span>{config.configured ? '已配置；留空保持原密钥' : '尚未配置'}</span>
        <input type="password" autoComplete="new-password" maxLength={512} value={apiKey} disabled={busy} placeholder={config.configured ? '填入 sk-cp 订阅密钥可替换' : '填入套餐详情中的 sk-cp 密钥'} onChange={event => setApiKey(event.target.value)} />
      </label>
      <div className="figure-buttons">
        <button type="button" disabled={busy || !config.model || !config.models?.length || !config.configured && !apiKey.trim()} onClick={() => void perform('save')}>保存 MiniMax 配置</button>
        <button type="button" disabled={busy || !config.configured} onClick={() => void perform('test')}>检查已保存订阅</button>
      </div>
      <small>分析和批改可在模型菜单中另选模型，已保存的选择保留。检查只查询订阅状态，不发题目图片。开始识别或批改后，相关材料将发送到 MiniMax。</small>
    </>}
    {!config && !error && <p role="status">正在读取本机配置…</p>}
    {busy && <p role="status">正在处理…</p>}
    {message && <p role="status" className={verified ? 'success' : 'notice'}>{message}</p>}
    {error && <p role="alert" className="alert">{error}</p>}
  </details>;
}
