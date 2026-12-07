'use client';
import { useRef, useState } from 'react';
import type { KnowledgeCategory, NotebookRecord } from '../lib/types';

export type CategoryMutation =
  | { action:'add-category'; name:string; definition:string }
  | { action:'update-category'; id:string; name:string; definition:string }
  | { action:'merge-categories'; sourceId:string; targetId:string }
  | { action:'delete-category'; id:string };

export default function KnowledgeCategorySettings({ categories, records, busy, onChange }: {
  categories:KnowledgeCategory[]; records:NotebookRecord[]; busy:boolean; onChange:(change:CategoryMutation)=>Promise<void>;
}) {
  const [name,setName]=useState(''), [definition,setDefinition]=useState('');
  const [search,setSearch]=useState('');
  const [editingId,setEditingId]=useState(''), [editName,setEditName]=useState(''), [editDefinition,setEditDefinition]=useState('');
  const [sourceId,setSourceId]=useState(''), [targetId,setTargetId]=useState(''), [error,setError]=useState(''), [saving,setSaving]=useState(false);
  const savingRef=useRef(false), locked=busy || saving;
  const query=search.trim().toLocaleLowerCase();
  const visible=categories.filter(category=>!query || `${category.name} ${category.definition || ''}`.toLocaleLowerCase().includes(query));
  const usage=(id:string) => records.filter(record => record.primaryCategory===id || record.relatedCategories.includes(id)).length;
  async function perform(change:CategoryMutation, done:()=>void=()=>{}) {
    if (busy || savingRef.current) return;
    savingRef.current=true; setSaving(true); setError('');
    try { await onChange(change); done(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : '知识分类保存失败'); }
    finally { savingRef.current=false; setSaving(false); }
  }
  function edit(category:KnowledgeCategory) {
    setEditingId(category.id); setEditName(category.name); setEditDefinition(category.definition || ''); setError('');
  }
  function remove(category:KnowledgeCategory) {
    const count=usage(category.id);
    if (count) { setError(`“${category.name}”已用于 ${count} 道已收录错题，请先合并到其他知识分类。`); return; }
    if (!window.confirm(`删除知识分类“${category.name}”？\n该分类目前未用于已收录错题，删除后会从主分类和关联分类选择中移除。`)) return;
    void perform({action:'delete-category',id:category.id},() => { if (editingId===category.id) setEditingId(''); if (sourceId===category.id) setSourceId(''); if (targetId===category.id) setTargetId(''); });
  }
  function merge() {
    const source=categories.find(category => category.id===sourceId), target=categories.find(category => category.id===targetId);
    if (!source || !target || source.id===target.id) return;
    if (!window.confirm(`将知识分类“${source.name}”合并到“${target.name}”？\n历史错题的主分类和关联分类会改用“${target.name}”，“${source.name}”会移除，统计会同步更新。`)) return;
    void perform({action:'merge-categories',sourceId,targetId},() => { setSourceId(''); setTargetId(''); if (editingId===sourceId) setEditingId(''); });
  }
  return <section className="knowledge-category-settings" aria-label="知识分类管理">
    <div className="settings-heading"><div><h2>知识分类</h2><p>按教材补充“平行四边形”等分类。每题只选一个主分类，关联分类可多选；知识统计只计主分类。</p></div><span>{categories.length} 个分类</span></div>
    {categories.some(category => category.name==='相似') && <p className="category-help">已有“相似”分类；若它已选为主分类，关联分类列表会省略它，避免重复。</p>}
    <p className="muted">分类名称和说明会用于之后的题目分析。改名与合并会更新已收录错题的分类和统计；模型原始识别及已保存的分析正文会保留。</p>
    {error && <p className="alert" role="alert">{error}</p>}
    <div className="category-settings-layout"><article className="panel"><h3>现有知识分类</h3>
      <label className="field">查找知识分类<input type="search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="输入名称或知识范围"/></label>
      {query && <p className="muted">找到 {visible.length} 个分类<button type="button" className="text-button" onClick={()=>setSearch('')}>显示全部</button></p>}
      {!categories.length && <p className="muted">还没有知识分类，请先添加一个。</p>}
      <div className="category-list">{visible.map(category => {
        const count=usage(category.id);
        return <article className="category-row" key={category.id}>
          <div className="category-row-heading"><div><strong>{category.name}</strong><small>{category.builtIn ? '内置' : '自定义'}</small><span className="category-usage">{count} 题使用</span></div><div className="category-row-actions"><button disabled={locked} aria-label={`编辑知识分类：${category.name}`} onClick={() => edit(category)}>编辑</button><button className="delete-button" disabled={locked || count>0} title={count ? '已有错题使用，请先合并到其他分类' : '删除未使用的分类'} aria-label={`删除知识分类：${category.name}`} onClick={() => remove(category)}>删除</button></div></div>
          <p className="category-definition">{category.definition || '暂无说明，可补充本分类包含的内容和判断标准。'}</p>
          {count>0 && <p className="category-used-help">已有历史错题使用，需先合并才能删除。</p>}
          {editingId===category.id && <fieldset disabled={locked} className="category-edit-form"><legend>编辑“{category.name}”</legend><label className="field">分类名称<input aria-label={`分类名称：${category.name}`} value={editName} maxLength={60} onChange={event => setEditName(event.target.value)}/></label><label className="field">分类说明<textarea aria-label={`分类说明：${category.name}`} rows={4} value={editDefinition} maxLength={2000} onChange={event => setEditDefinition(event.target.value)}/></label><div className="category-form-actions"><button className="primary" disabled={!editName.trim()} onClick={() => void perform({action:'update-category',id:category.id,name:editName.trim(),definition:editDefinition},() => setEditingId(''))}>保存分类</button><button onClick={() => setEditingId('')}>取消编辑</button></div></fieldset>}
        </article>;
      })}</div>
    </article><aside><article className="panel"><h3>添加自定义分类</h3><fieldset disabled={locked} className="category-create-form"><label className="field">新分类名称<input value={name} maxLength={60} onChange={event => setName(event.target.value)} placeholder="例如：平行四边形"/></label><label className="field">新分类说明 <span>可选，帮助模型区分知识范围</span><textarea rows={4} value={definition} maxLength={2000} onChange={event => setDefinition(event.target.value)} placeholder="例如：平行四边形的性质、判定以及相关证明题。"/></label><button className="primary" disabled={!name.trim()} onClick={() => void perform({action:'add-category',name:name.trim(),definition},() => { setName(''); setDefinition(''); })}>添加知识分类</button></fieldset></article>
      <article className="panel"><h3>合并知识分类</h3><p className="muted">将重复或范围相近的分类合并。来源分类会移除，历史错题会改用目标分类。</p><fieldset disabled={locked} className="category-merge-form"><label className="field">来源知识分类<select value={sourceId} onChange={event => { setSourceId(event.target.value); if (targetId===event.target.value) setTargetId(''); }}><option value="">选择要移除的分类</option>{categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label><label className="field">目标知识分类<select value={targetId} onChange={event => setTargetId(event.target.value)}><option value="">选择保留的分类</option>{categories.filter(category => category.id!==sourceId).map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label><button disabled={!sourceId || !targetId || !categories.some(category => category.id===sourceId) || !categories.some(category => category.id===targetId)} onClick={merge}>合并知识分类</button></fieldset></article>
    </aside></div>
  </section>;
}
