'use client';
import { useEffect, useState } from 'react';
import { inspectQuestionCompleteness } from '../lib/question-completeness.mjs';
import type { Analysis, ErrorLabel, Job } from '../lib/types';

export function QuestionCompletenessNotice({ analysis, expectedCount = null, manuallyVerified = false }: {
  analysis: Analysis; expectedCount?: number | null; manuallyVerified?: boolean;
}) {
  const check = inspectQuestionCompleteness(analysis, { expectedCount, manuallyVerified });
  return <div className={`question-check ${check.status}`} role={check.blocking ? 'alert' : 'status'}>
    <strong>{check.status === 'verified' ? '已对照原图核对' : check.status === 'complete' ? '小问编号检查通过' : '题干与小问待核对'}</strong>
    <p>原图 / 人工预期：{check.expectedLabels.join('、') || '未标出编号'}；题干中：{check.detectedLabels.join('、') || '未标出编号'}。</p>
    {check.status !== 'verified' && check.issues.length > 0 && <ul>{check.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
    {check.blocking && <p>校对稿可以先保存；补全后才能收录或导出题干，也可对照原图确认编号识别是否有误。</p>}
  </div>;
}

function editableAnalysis(analysis: Analysis): Analysis {
  return structuredClone({ ...analysis,
    title: analysis.title || '', recognizedQuestion: analysis.recognizedQuestion || '',
    originalWorkSummary: analysis.originalWorkSummary || '', correctionSummary: analysis.correctionSummary || '',
    approachGuidance: analysis.approachGuidance || '', knowledgeExtension: analysis.knowledgeExtension || '',
    correctApproach: analysis.correctApproach || '', commonMistakeWarning: analysis.commonMistakeWarning || '',
    knowledgePoints: analysis.knowledgePoints || [], errors: analysis.errors || [],
    uncertainReadings: analysis.uncertainReadings || [], newLabelSuggestions: analysis.newLabelSuggestions || [],
  });
}

export default function AnalysisEditor({ job, labels, busy, onSave, onDirtyChange }: {
  job: Job; labels: ErrorLabel[]; busy: boolean;
  onSave: (analysis: Analysis, expectedCount: number | null, manuallyVerified: boolean, version: number) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const saved = job.result!.analysis;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => editableAnalysis(saved));
  const [expected, setExpected] = useState(job.review?.expectedCount?.toString() || '');
  const [verified, setVerified] = useState(job.review?.manuallyVerified || false);
  const [editVersion, setEditVersion] = useState(job.review?.version || 0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const expectedCount = expected === '' ? null : Number(expected);
  const countValid = expectedCount === null || (Number.isInteger(expectedCount) && expectedCount >= 0 && expectedCount <= 30);
  useEffect(() => { onDirtyChange(editing && dirty); }, [editing, dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  function change<K extends keyof Analysis>(key: K, value: Analysis[K]) {
    setDraft(previous => ({ ...previous, [key]: value })); setDirty(true); setSaveError('');
    if (key === 'recognizedQuestion') setVerified(false);
  }
  function changeError(index: number, key: keyof Analysis['errors'][number], value: string) {
    setDraft(previous => ({ ...previous, errors: previous.errors.map((error, i) => i === index ? { ...error, [key]: value } : error) }));
    setDirty(true); setSaveError('');
  }
  function begin() {
    setDraft(editableAnalysis(saved)); setExpected(job.review?.expectedCount?.toString() || '');
    setVerified(job.review?.manuallyVerified || false); setEditVersion(job.review?.version || 0); setDirty(false); setSaveError(''); setEditing(true);
  }
  function cancel() {
    if (dirty && !window.confirm('放弃尚未保存的校对？已保存的内容会保留。')) return;
    setDirty(false); setEditing(false); setSaveError('');
  }
  async function save() {
    if (!countValid) { setSaveError('小问数量须为空或 0–30 的整数。'); return; }
    setSaving(true); setSaveError('');
    try { await onSave(draft, expectedCount, verified, editVersion); setDirty(false); setEditing(false); }
    catch (error) { setSaveError(error instanceof Error ? error.message : '保存失败'); }
    finally { setSaving(false); }
  }
  const locked = busy || saving;
  return <section className="analysis-editor" aria-label="永久校对">
    <QuestionCompletenessNotice analysis={editing ? draft : saved} expectedCount={editing ? expectedCount : job.review?.expectedCount} manuallyVerified={editing ? verified : job.review?.manuallyVerified} />
    <div className="review-heading"><div><strong>题干与分析校对</strong><p>{job.review ? `已永久保存 · ${new Date(job.review.updatedAt).toLocaleString('zh-CN')}` : '修正识别文字或分析后可永久保存，原图和模型原始结果保留。'}</p></div>{!editing && <button disabled={busy} onClick={begin}>校对题干与分析</button>}</div>
    {editing && <fieldset className="review-fields" disabled={locked}>
      {(job.review?.version || 0) !== editVersion && <p className="alert" role="alert">这道题的校对已在另一处更新，当前草稿保留。请先复制需保留的修改，取消校对后重新打开最新内容再合并。</p>}
      <label className="field">题目标题<input value={draft.title} maxLength={300} onChange={event => change('title', event.target.value)} /></label>
      <label className="field">完整题干（含全部小问）<textarea rows={8} value={draft.recognizedQuestion} maxLength={20000} onChange={event => change('recognizedQuestion', event.target.value)} /><small>对照左侧原图保留条件、公式及每个小问，不补写看不清的符号。</small></label>
      <div className="review-question-options"><label className="field">原图小问数 <span>可选；不分小问填 0</span><input type="number" min={0} max={30} step={1} value={expected} onChange={event => { setExpected(event.target.value); setVerified(false); setDirty(true); }} /></label>
        <label className="review-verified"><input type="checkbox" checked={verified} disabled={!draft.recognizedQuestion.trim()} onChange={event => { setVerified(event.target.checked); setDirty(true); }} />已对照原图，确认题干及小问完整</label></div>
      <label className="field">原始作答摘要<textarea rows={4} value={draft.originalWorkSummary} maxLength={20000} onChange={event => change('originalWorkSummary', event.target.value)} /></label>
      <label className="field">订正痕迹<textarea rows={3} value={draft.correctionSummary} maxLength={20000} onChange={event => change('correctionSummary', event.target.value)} /></label>
      <div className="section-heading"><h3>逐项错因校对</h3><button disabled={draft.errors.length >= 50} onClick={() => change('errors', [...draft.errors, {label:'',location:'',evidence:'',explanation:'',advice:'',certainty:'needs_confirmation'}])}>添加错因</button></div>
      <datalist id={`review-labels-${job.id}`}>{labels.filter(label => label.enabled).map(label => <option key={label.id} value={label.name} />)}</datalist>
      {draft.errors.map((error, index) => <div className="review-error" key={index}>
        <div className="section-heading"><strong>错因 {index + 1}</strong><button className="delete-button" onClick={() => change('errors', draft.errors.filter((_, i) => i !== index))}>移除此错因</button></div>
        <label className="field">错因标签<input list={`review-labels-${job.id}`} value={error.label} maxLength={100} onChange={event => changeError(index, 'label', event.target.value)} /></label>
        <label className="field">判断状态<select value={error.certainty} onChange={event => changeError(index, 'certainty', event.target.value)}><option value="observed">已有作答证据 / 人工确认属实</option><option value="needs_confirmation">仍待确认</option></select></label>
        <label className="field">小问 / 步骤位置<textarea rows={2} value={error.location} maxLength={5000} onChange={event => changeError(index, 'location', event.target.value)} /></label>
        <label className="field">对应证据<textarea rows={3} value={error.evidence} maxLength={10000} onChange={event => changeError(index, 'evidence', event.target.value)} /></label>
        <label className="field">错因解释<textarea rows={4} value={error.explanation} maxLength={10000} onChange={event => changeError(index, 'explanation', event.target.value)} /></label>
        <label className="field">改正建议<textarea rows={3} value={error.advice} maxLength={10000} onChange={event => changeError(index, 'advice', event.target.value)} /></label>
      </div>)}
      <label className="field">思路点拨<textarea rows={4} value={draft.approachGuidance} maxLength={10000} onChange={event => change('approachGuidance', event.target.value)} /></label>
      <label className="field">满分解答<textarea rows={6} value={draft.correctApproach} maxLength={30000} onChange={event => change('correctApproach', event.target.value)} /></label>
      <label className="field">易错警示<textarea rows={3} value={draft.commonMistakeWarning} maxLength={5000} onChange={event => change('commonMistakeWarning', event.target.value)} /></label>
      <label className="field">考点延伸<textarea rows={4} value={draft.knowledgeExtension} maxLength={10000} onChange={event => change('knowledgeExtension', event.target.value)} /></label>
      <label className="field">需要对照原图确认 <span>每行一项</span><textarea rows={3} value={draft.uncertainReadings.join('\n')} maxLength={50000} onChange={event => change('uncertainReadings', event.target.value.split('\n'))} /></label>
      <p className="muted">校对保存正文；分类与统计标签请在下方确认区核对后保存。</p>
      {saveError && <p className="alert" role="alert">{saveError}</p>}
      <div className="review-actions"><button className="primary" disabled={!draft.title.trim() || !countValid || draft.errors.some(error => !error.label.trim())} onClick={save}>{saving ? '正在保存…' : '保存校对'}</button><button onClick={cancel}>取消校对</button><span>{dirty ? '有未保存的修改' : '尚未修改'}</span></div>
    </fieldset>}
    <details className="original-analysis"><summary>查看模型原始识别</summary><p className="muted">此处是本次模型原始结果；保存校对不会改写它。</p>
      <h4>原始题干</h4><pre>{job.originalAnalysis?.recognizedQuestion ?? saved.recognizedQuestion}</pre>
      <h4>原始分析</h4><pre>{(job.originalAnalysis ?? saved).errors?.map(error => `${error.label}\n位置：${error.location}\n证据：${error.evidence}\n分析：${error.explanation}\n建议：${error.advice}`).join('\n\n') || '没有错因条目。'}</pre>
      {!!(job.originalAnalysis ?? saved).approachGuidance && <><h4>原始思路点拨</h4><pre>{(job.originalAnalysis ?? saved).approachGuidance}</pre></>}
      <h4>原始解答</h4><pre>{job.originalAnalysis?.correctApproach ?? saved.correctApproach}</pre>
      {!!(job.originalAnalysis ?? saved).knowledgeExtension && <><h4>原始考点延伸</h4><pre>{(job.originalAnalysis ?? saved).knowledgeExtension}</pre></>}
    </details>
  </section>;
}
