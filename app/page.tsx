'use client';
import { useEffect, useRef, useState } from 'react';
import katex from 'katex';
import FigureEditor from './FigureEditor';
import QwenSettings from './QwenSettings';
import MiniMaxSettings from './MiniMaxSettings';
import BatchImporter from './BatchImporter';
import QueueStatus from './QueueStatus';
import GradingWorkbench from './GradingWorkbench';
import AnswerLibrary from './AnswerLibrary';
import HandoffControls from './HandoffControls';
import KnowledgeCategorySettings, { type CategoryMutation } from './KnowledgeCategorySettings';
import AnalysisEditor, { QuestionCompletenessNotice } from './AnalysisEditor';
import SolutionFigures from './SolutionFigures';
import { inspectQuestionCompleteness } from '../lib/question-completeness.mjs';
import { knowledgeTags, matchesKnowledge } from '../lib/knowledge-tags.mjs';
import { createKeywordMatcher } from '../lib/keyword-search.mjs';
import { difficultyLevels, difficultyName, matchesDifficulty, questionNumberFrom } from '../lib/difficulty.mjs';
import { modelDisplayName, selectModelSettings } from '../lib/model-selection.mjs';
import { providerDisplayName, providerEffortName } from '../lib/provider-display';
import { HISTORY_PAGE_SIZE, historyPageWindow } from '../lib/pagination.mjs';
import type { Upload, Model, Job, Analysis, AnalysisResult, KnowledgeCategory, ErrorLabel, NotebookRecord, Statistics, QueueState, Provider, Difficulty } from '../lib/types';

const endpoint = '/api/workbench';
const imageUrl = (id: string) => `${endpoint}?image=${encodeURIComponent(id)}`;
type Tab = 'analyze' | 'batch' | 'grading' | 'answers' | 'library' | 'stats' | 'labels';
function providerModelChoice(models: Model[], saved: unknown, provider: Provider) {
  const requested = saved && typeof saved === 'object' && 'model' in saved ? saved.model : '';
  if (provider === 'minimax' && !models.some(item => item.model === requested)) {
    const preferred = models.find(item => item.isDefault) || models[0];
    return selectModelSettings(models, preferred ? { model: preferred.model, effort: preferred.defaultReasoningEffort } : null);
  }
  return selectModelSettings(models, saved);
}
async function api(url = endpoint, options?: RequestInit) {
  const response = await fetch(url, { cache: 'no-store', ...options }); const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败'); return data;
}
const send = (body: object) => api(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function MathText({ text = '' }: { text?: string }) {
  const parts = text.split(/(\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g);
  return <div className="math-text">{parts.map((part, i) => {
    if (part.startsWith('\\(') || part.startsWith('\\[') || part.startsWith('$')) { const delimiter = part.startsWith('$') && !part.startsWith('$$') ? 1 : 2; return <span key={i} dangerouslySetInnerHTML={{ __html: katex.renderToString(part.slice(delimiter, -delimiter), { throwOnError: false, trust: false, strict: 'ignore', displayMode: part.startsWith('\\[') || part.startsWith('$$') }) }} />; }
    return <span key={i}>{part}</span>;
  })}</div>;
}
function AnalysisReferences({ result }: { result:AnalysisResult }) {
  if (!result.referenceResolution) return null;
  const answer = result.teacherAnswers?.find(item=>item.id===result.analysis.referenceProblemId);
  return <aside className="notice analysis-reference" aria-label="原始分析参考"><strong>{answer ? '原始分析参考 · 库内已核对答案' : '原始分析参考 · AI独立核验'}</strong><p>{answer ? `${answer.title} · ${answer.source} · 版本 ${answer.version}` : '本次未使用可靠匹配的库内答案，模型依据原题独立核验数学。'}</p>{answer && <details><summary>查看本次保存的教师参考答案</summary>{answer.subquestions.map(part=><div key={part.id}><strong>{part.label || '整题'}</strong><MathText text={part.answer} /><MathText text={part.solution} /></div>)}{answer.sharedSolution && <MathText text={answer.sharedSolution} />}</details>}</aside>;
}
function AnalysisView({ data, tags, jobId, onAdoptLabel }: { data: Analysis; tags: string[]; jobId:string; onAdoptLabel: (name:string, definition:string) => void }) {
  const warning = data.commonMistakeWarning || data.errors.map(error => error.advice).filter(Boolean).join('；') || '先核对题目条件与关键公式，再检查每一步是否覆盖全部情况。';
  return <>
    <h2>{data.title}</h2><div className="tags">{tags.map(k => <span key={k}>{k}</span>)}</div>
    <section className="correction-summary" aria-label="订正速览">
      <div className="summary-row"><strong><span>原题</span></strong><MathText text={data.recognizedQuestion} /></div>
      <div className="summary-row"><strong><span>我的原作答</span></strong><MathText text={data.originalWorkSummary} /></div>
      <div className="summary-row"><strong><span>错因分析</span></strong><div>{data.errors.length ? data.errors.map((error,index) => <div className="summary-error" key={index}><b>{index + 1}. {error.label}{error.certainty === 'needs_confirmation' ? ' · 待确认' : ''}</b><MathText text={error.explanation} /></div>) : <span className="muted">未找到足够证据确认错误，请结合原图核对。</span>}</div></div>
      {!!data.approachGuidance?.trim() && <div className="summary-row"><strong><span>思路点拨</span></strong><MathText text={data.approachGuidance} /></div>}
      <div className="summary-row"><strong><span>满分解答</span></strong><div><MathText text={data.correctApproach} /><SolutionFigures jobId={jobId} /></div></div>
      <div className="summary-row warning-row"><strong><span>易错警示</span></strong><MathText text={warning} /></div>
      {!!data.knowledgeExtension?.trim() && <div className="summary-row"><strong><span>考点延伸</span></strong><MathText text={data.knowledgeExtension} /></div>}
    </section>
    <details className="analysis-details"><summary>查看识别文本、证据与逐项建议</summary>
      <div className="reading-detail"><h4>订正痕迹</h4><MathText text={data.correctionSummary} /></div>
      <div className="section-heading"><h3>逐项错因分析</h3><span>{data.errors.length} 条分析</span></div>
      {data.errors.map((error, index) => <article className="error-card" key={index}>
        <div className="error-title"><span className="number">{String(index + 1).padStart(2,'0')}</span><h4>{error.label}</h4><small className={error.certainty === 'needs_confirmation' ? 'pending' : ''}>{error.certainty === 'needs_confirmation' ? '待确认' : '有作答证据'}</small></div>
        <div className="location"><MathText text={error.location} /></div><div className="evidence"><MathText text={error.evidence} /></div><MathText text={error.explanation} /><div className="advice"><b>下次怎么做</b><MathText text={error.advice} /></div>
      </article>)}
      {!!data.uncertainReadings.length && <div className="uncertainties"><h3>需要对照原图确认</h3>{data.uncertainReadings.map((t,i) => <MathText text={t} key={i} />)}</div>}
      {!!data.newLabelSuggestions.length && <div className="uncertainties"><h3>模型提出的新标签 · 采用后仍需勾选确认</h3>{data.newLabelSuggestions.map((t,i) => <div className="suggestion" key={i}><div><b>{t.name}</b><MathText text={t.definition} /></div><button onClick={() => onAdoptLabel(t.name,t.definition)}>采用标签</button></div>)}</div>}
    </details>
  </>;
}
function Bars({ rows, total }: { rows: { id:string; name:string; count:number }[]; total:number }) {
  const max = Math.max(1, ...rows.map(x => x.count));
  if (!rows.length) return <p className="muted">确认错题后，这里会出现统计。</p>;
  return <div className="bars">{rows.map(row => <div className="bar-row" key={row.id}><span>{row.name}</span><div><i style={{width:`${row.count / max * 100}%`}} /></div><b>{row.count}<small> / {total}</small></b></div>)}</div>;
}

export default function Page() {
  const [tab, setTab] = useState<Tab>('analyze');
  const [models, setModels] = useState<Model[]>([]), [model, setModel] = useState(''), [effort, setEffort] = useState('high');
  const [connection, setConnection] = useState('正在连接 Codex');
  const [provider,setProvider]=useState<Provider>('codex'),[connectionReady,setConnectionReady]=useState(false);
  const providerRef=useRef<Provider>('codex'),connectionRequest=useRef(0);
  const [images, setImages] = useState<Upload[]>([]), [selectedIds, setSelectedIds] = useState<string[]>([]), [jobs, setJobs] = useState<Job[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const refreshRequest = useRef(0), deletingJob = useRef<string | null>(null);
  const [categories, setCategories] = useState<KnowledgeCategory[]>([]), [labels, setLabels] = useState<ErrorLabel[]>([]), [records, setRecords] = useState<NotebookRecord[]>([]);
  const [stats, setStats] = useState<Statistics>({ total:0, knowledge:[], errors:[] });
  const [queue, setQueue] = useState<QueueState>({concurrency:2,running:0,queued:0,completed:0,failed:0});
  const [selectedJob, setSelectedJob] = useState<string | null>(null), [note, setNote] = useState('');
  const [primaryCategory, setPrimaryCategory] = useState(''), [relatedCategories, setRelatedCategories] = useState<string[]>([]), [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [reviewDirty, setReviewDirty] = useState(false);
  const [batchDirty, setBatchDirty] = useState(false);
  const [answerDirty, setAnswerDirty] = useState(false);
  const [zoom, setZoom] = useState<Upload | null>(null), [labelName, setLabelName] = useState(''), [labelDefinition, setLabelDefinition] = useState('');
  const [mergeSource, setMergeSource] = useState(''), [mergeTarget, setMergeTarget] = useState('');
  const [draftReady, setDraftReady] = useState(false);
  const [knowledgeFilters, setKnowledgeFilters] = useState<string[]>([]);
  const [libraryQuery, setLibraryQuery] = useState('');
  const [difficultyFilters, setDifficultyFilters] = useState<Difficulty[]>([]);
  const [errorReasonFilters, setErrorReasonFilters] = useState<string[]>([]);
  const primaryCategoryRef=useRef(primaryCategory), knowledgeFiltersRef=useRef(knowledgeFilters), selectedJobRef=useRef(selectedJob);
  primaryCategoryRef.current=primaryCategory; knowledgeFiltersRef.current=knowledgeFilters; selectedJobRef.current=selectedJob;
  const [paperIds, setPaperIds] = useState<string[]>([]);
  const [paperLayouts, setPaperLayouts] = useState<Record<string,string>>({});
  const [paperTexts, setPaperTexts] = useState<Record<string,string>>({});
  const [paperTextVersions, setPaperTextVersions] = useState<Record<string,number>>({});
  const [figureBusy, setFigureBusy] = useState<Record<string,boolean>>({});
  const [figureBatch, setFigureBatch] = useState<{running:boolean;total:number;done:number;failed:number;current:string;errors:string[];batchMode?:'grouped'|'single';maxBatchQuestions?:number;items:{jobId:string;title:string;status:'queued'|'running'|'completed'|'failed'}[]}|null>(null);
  const [figureProvider, setFigureProvider] = useState<Provider | null>(null);
  const [geminiFigureModels, setGeminiFigureModels] = useState<Model[]>([]);
  const [figureModel, setFigureModel] = useState('');
  const [figureEffort, setFigureEffort] = useState('');
  const [geminiFigureLoading, setGeminiFigureLoading] = useState(false);
  const geminiFigureFetched = useRef(false);
  const activeFigureProvider: Provider = figureProvider ?? provider;
  const activeFigureModel = activeFigureProvider === 'gemini'
    ? (figureModel || (provider === 'gemini' ? model : ''))
    : (activeFigureProvider === provider ? model : '');
  const activeFigureEffort = activeFigureProvider === 'gemini'
    ? (figureEffort || (provider === 'gemini' ? effort : ''))
    : (activeFigureProvider === provider ? effort : '');
  const libraryMatcher = createKeywordMatcher(libraryQuery);
  const filteredRecords = records.filter(r => {
    const found = jobs.find(value => value.id === r.jobId);
    const analysis = found?.result?.analysis;
    const categoryNames = [r.primaryCategory,...r.relatedCategories].map(id => categories.find(category => category.id === id)?.name || id);
    const searchable = [
      analysis?.title,
      analysis?.recognizedQuestion,
      analysis?.questionNumber,
      found?.note,
      difficultyName(r.difficulty),
      ...categoryNames,
      ...r.labels.map(label => label.name),
    ];
    const errorMatch = !errorReasonFilters.length || r.labels.some(label => errorReasonFilters.includes(label.id));
    return matchesKnowledge(r,knowledgeFilters) && matchesDifficulty(r,difficultyFilters) && errorMatch && libraryMatcher(searchable,questionNumberFrom(analysis?.questionNumber,analysis?.title,analysis?.recognizedQuestion));
  });
  const paperRecords = filteredRecords.filter(r => paperIds.includes(r.jobId));
  function paperCheck(item:Job) {
    const analysis = item.result!.analysis;
    const text = paperTexts[item.id] ?? analysis.recognizedQuestion;
    return inspectQuestionCompleteness({...analysis, recognizedQuestion:text}, {...item.review, manuallyVerified:!!item.review?.manuallyVerified && text.trim() === analysis.recognizedQuestion.trim()});
  }
  const incompletePaper = paperRecords.some(item => { const found=jobs.find(value => value.id === item.jobId); return found?.result && paperCheck(found).blocking; });
  function changeKnowledgeFilters(next:string[]) { setKnowledgeFilters(next); setPaperIds([]); }
  function changeLibraryQuery(next:string) { setLibraryQuery(next); setPaperIds([]); }
  function changeDifficultyFilters(next:Difficulty[]) { setDifficultyFilters(next); setPaperIds([]); }
  function changeErrorReasonFilters(next:string[]) { setErrorReasonFilters(next); setPaperIds([]); }
  const initializedReview = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null), uploadMode = useRef<'new'|'append'>('new'), dialogRef = useRef<HTMLDialogElement>(null);
  const job = jobs.find(j => j.id === selectedJob), record = records.find(r => r.jobId === selectedJob), running = !!job && ['queued','running'].includes(job.status);
  const selectedImages = selectedIds.map(id => images.find(i => i.id === id)).filter((i): i is Upload => !!i), selectedModel = models.find(m => m.model === model);
  const categoryName = (id:string) => categories.find(x => x.id === id)?.name || id;
  const incompleteQuestion = !!job?.result && inspectQuestionCompleteness(job.result.analysis, job.review || {}).blocking;
  const historyWindow = historyPageWindow(jobs.length, historyPage);
  const historyJobs = jobs.slice(historyWindow.start, historyWindow.end);
  useEffect(() => { if (historyPage !== historyWindow.page) setHistoryPage(historyWindow.page); }, [historyPage, historyWindow.page]);

  function leaveReview() {
    if (reviewDirty && !window.confirm('有尚未保存的题干或分析校对，继续会放弃这些修改。')) return false;
    setReviewDirty(false); return true;
  }
  function changeTab(value:Tab) {
    if (tab === value) return;
    if (answerDirty && !window.confirm('答案校对尚未保存，或文件仍在上传。离开会放弃尚未保存的修改，确定继续吗？')) return;
    if (batchDirty && !window.confirm('切题草稿尚未保存。离开会放弃这些修改；如需保留，请取消后点击“保存切题草稿”。')) return;
    if (leaveReview()) { setBatchDirty(false); setAnswerDirty(false); setTab(value); }
  }
  useEffect(() => {
    if (!reviewDirty) return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();};
    window.addEventListener('beforeunload',warn); return ()=>window.removeEventListener('beforeunload',warn);
  }, [reviewDirty]);

  function applyOverview(data:any, replacement?:{sourceId:string;targetId:string}) {
    if (data.categories) {
      const next=data.categories as KnowledgeCategory[], valid=new Set(next.map(category=>category.id));
      const remap=(id:string)=>replacement && id===replacement.sourceId ? replacement.targetId : id;
      const savedRecord=(data.records as NotebookRecord[] | undefined)?.find(item=>item.jobId===selectedJobRef.current);
      const mappedPrimary=remap(primaryCategoryRef.current);
      const fallback=savedRecord && valid.has(savedRecord.primaryCategory) ? savedRecord.primaryCategory : '';
      const nextPrimary=valid.has(mappedPrimary) ? mappedPrimary : mappedPrimary ? fallback : '';
      primaryCategoryRef.current=nextPrimary;
      setCategories(next); setPrimaryCategory(current=>valid.has(remap(current)) ? remap(current) : current ? fallback : '');
      setRelatedCategories(current=>{
        const missing=current.some(id=>!valid.has(remap(id)));
        const related=[...new Set([...current.map(remap),...(missing ? savedRecord?.relatedCategories || [] : [])])].filter(id=>valid.has(id) && id!==nextPrimary);
        return related.length===current.length && related.every((id,index)=>id===current[index]) ? current : related;
      });
      const oldFilters=knowledgeFiltersRef.current, nextFilters=[...new Set(oldFilters.map(remap))].filter(id=>id==='triangle-group' || valid.has(id));
      if (nextFilters.length!==oldFilters.length || nextFilters.some((id,index)=>id!==oldFilters[index])) {
        knowledgeFiltersRef.current=nextFilters; setKnowledgeFilters(nextFilters); setPaperIds([]);
      }
    }
    if (data.labels) setLabels(data.labels); if (data.records) setRecords(data.records); if (data.stats) setStats(data.stats); if(data.queue) setQueue(data.queue);
  }
  async function refresh() {
    const request=++refreshRequest.current;
    const data=await api();
    // A response begun before deletion must not restore the removed record.
    if (request===refreshRequest.current && !deletingJob.current) {
      setImages(data.images); setJobs(data.jobs); applyOverview(data);
    }
    return data;
  }
  function rememberChoice(target:Provider, choice:{model:string;effort:string}) {
    try { localStorage.setItem(`math-model-choice-${target}`, JSON.stringify(choice)); } catch {}
  }
  async function connect(target=providerRef.current, force=false) {
    const request=++connectionRequest.current;
    setConnection(target==='codex'?'正在连接 Codex':target==='gemini'?'正在连接 Antigravity CLI':`正在读取${providerDisplayName(target)}配置`);setConnectionReady(false);setModels([]);setModel('');
    setError('');
    try {
      const data = await api(`${endpoint}?connection=1&provider=${target}${force?'&refresh=1':''}`);
      if(request!==connectionRequest.current||target!==providerRef.current)return;
      let saved:unknown;
      try { saved=JSON.parse(localStorage.getItem(`math-model-choice-${target}`)||'null'); } catch {}
      const choice=providerModelChoice(data.models,saved,target);
      setModels(data.models);setModel(choice.model);setEffort(choice.effort);
      if(choice.model)rememberChoice(target,choice);
      setConnectionReady(data.authenticated);setConnection(target==='codex'?(data.authenticated ? 'Codex 已连接' : '请先在本机 Codex 中登录'):target==='gemini'?(data.authenticated ? (data.message || 'Gemini · Antigravity 已连接') : (data.message || '请先在终端运行 agy 登录 Google AI 账号')):(target==='minimax'||target==='magpie')&&!data.authenticated&&data.message?data.message:`${providerDisplayName(target)}${data.authenticated?'已配置':'未配置'}`);
    }
    catch (e) {if(request!==connectionRequest.current||target!==providerRef.current)return; setConnection(target==='codex'?'Codex 连接失败':target==='gemini'?'Antigravity CLI 连接失败':`${providerDisplayName(target)}配置读取失败`); setError(e instanceof Error ? e.message : '连接失败'); }
  }
  function changeProvider(target:Provider){providerRef.current=target;setProvider(target);setFigureProvider(null);setError('');try{localStorage.setItem('math-model-provider',target);}catch{}void connect(target);}
  useEffect(() => { void refresh().then(data => {
    try {
      const saved = JSON.parse(localStorage.getItem('math-error-draft-images') || '[]');
      if (Array.isArray(saved)) setSelectedIds(saved.filter((id:unknown) => typeof id === 'string' && data.images.some((image:Upload) => image.id === id)).slice(0,5));
      setNote(localStorage.getItem('math-error-draft-note') || '');
    } catch {}
    setDraftReady(true);
  }).catch(e => setError(e.message)); let initial:Provider='codex';try{const saved=localStorage.getItem('math-model-provider');if(saved==='gemini'||saved==='qwen'||saved==='minimax'||saved==='magpie')initial=saved;}catch{}providerRef.current=initial;setProvider(initial);void connect(initial); }, []);
  useEffect(() => {
    if (!draftReady || selectedJob !== null) return;
    try {
      localStorage.setItem('math-error-draft-images', JSON.stringify(selectedIds));
      localStorage.setItem('math-error-draft-note', note);
    } catch {}
  }, [selectedIds, selectedJob, note, draftReady]);
  useEffect(() => { const timer = setInterval(() => { if (!deletingJob.current) void refresh().catch(e => setError(e.message)); }, jobs.some(j => ['queued','running'].includes(j.status)) ? 2000 : 5000); return () => clearInterval(timer); }, [jobs.some(j => ['queued','running'].includes(j.status))]);
  useEffect(() => { if (zoom) dialogRef.current?.showModal(); }, [zoom]);
  useEffect(() => {
    if (provider === 'gemini' && models.length) {
      setGeminiFigureModels(models);
      geminiFigureFetched.current = true;
      setFigureModel(current => (current && models.some(item => item.model === current)) ? current : model);
      setFigureEffort(current => current || effort);
    }
  }, [provider, models, model, effort]);
  useEffect(() => {
    if (tab !== 'library' || activeFigureProvider !== 'gemini' || geminiFigureModels.length || geminiFigureFetched.current) return;
    geminiFigureFetched.current = true;
    let alive = true;
    setGeminiFigureLoading(true);
    void api(`${endpoint}?connection=1&provider=gemini`).then(data => {
      if (!alive || !Array.isArray(data.models) || !data.models.length) return;
      setGeminiFigureModels(data.models);
      let saved: unknown;
      try { saved = JSON.parse(localStorage.getItem('math-model-choice-gemini') || 'null'); } catch {}
      const choice = providerModelChoice(data.models, saved, 'gemini');
      setFigureModel(current => (current && data.models.some((item: Model) => item.model === current)) ? current : choice.model);
      setFigureEffort(current => current || choice.effort);
    }).catch(() => { geminiFigureFetched.current = false; }).finally(() => { if (alive) setGeminiFigureLoading(false); });
    return () => { alive = false; };
  }, [tab, activeFigureProvider, geminiFigureModels.length]);
  useEffect(() => {
    if (!figureBatch?.running) return;
    const timer = setTimeout(async () => {
      try { const data = await api('/api/figures?batch=1'); setFigureBatch(data); } catch {}
    }, 3000);
    return () => clearTimeout(timer);
  }, [figureBatch]);
  async function startFigureBatch() {
    const jobIds=paperRecords.map(record=>record.jobId);
    if(!jobIds.length){setError('请先选择要补齐配图的题目');return;}
    setBusy(true); setError('');
    try {
      const data = await api('/api/figures', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'batch',
          provider: activeFigureProvider,
          model: activeFigureModel || undefined,
          effort: activeFigureEffort || undefined,
          jobIds,
        }),
      });
      setFigureBatch(data);
      setMessage(data.total
        ? (data.batchMode === 'grouped'
          ? `已开始补齐所选 ${data.total} 道题的配图（Antigravity CLI 最多每批合并识别 ${data.maxBatchQuestions || 8} 题）。`
          : `已开始补齐所选 ${data.total} 道题的配图。`)
        : '所选题目需要补齐的配图都已就绪。');
    } catch (e) { setError(e instanceof Error ? e.message : '批量配图失败'); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!job?.result) { initializedReview.current = null; return; }
    if (!categories.length || initializedReview.current === job.id) return;
    initializedReview.current = job.id;
    const existing = records.find(r => r.jobId === job.id);
    if (existing) { setPrimaryCategory(existing.primaryCategory); setRelatedCategories(existing.relatedCategories); setSelectedLabels(existing.labels.map(x => x.id)); return; }
    const analysis = job.result.analysis, text = [analysis.knowledgeCategory,...analysis.knowledgePoints].join(' ');
    const suggested = categories.find(c => c.name === analysis.knowledgeCategory) || [...categories].sort((a,b) => b.name.length - a.name.length).find(c => text.includes(c.name));
    setPrimaryCategory(suggested?.id || ''); setRelatedCategories((analysis.relatedKnowledgeCategories || []).map(name => categories.find(c => c.name === name)?.id).filter((x):x is string => !!x && x !== suggested?.id));
    const errorNames = new Set(analysis.errors.filter(x => x.certainty === 'observed').map(x => x.label)); setSelectedLabels(labels.filter(x => x.enabled && errorNames.has(x.name)).map(x => x.id));
  }, [selectedJob, job?.result, categories, labels, records]);

  function changeModel(value:string) {
    if(!models.some(item=>item.model===value))return;
    const choice=selectModelSettings(models,{model:value,effort});
    setModel(choice.model);setEffort(choice.effort);rememberChoice(provider,choice);
  }
  function changeEffort(value:string) {
    if(!selectedModel?.supportedReasoningEfforts.some(item=>item.reasoningEffort===value))return;
    setEffort(value);rememberChoice(provider,{model,effort:value});
  }
  async function add(files:File[], mode:'new'|'append') {
    if (!files.length) return; if ((mode === 'append' ? selectedIds.length : 0) + files.length > 5) { setError('一道大题最多选择5张图片，请先删除不需要的图片'); return; }
    if (!leaveReview()) return;
    setBusy(true); setError(''); setMessage(''); try {
      const form = new FormData(); files.forEach(f => form.append('images',f)); const data = await api(endpoint,{method:'POST',body:form}); const addedIds = data.images.map((i:Upload) => i.id);
      setImages(prev => [...prev,...data.images]); setSelectedIds(prev => mode === 'append' ? [...prev,...addedIds] : addedIds); setSelectedJob(null);
      if (mode === 'new') { setNote(''); setMessage(selectedIds.length ? '已新建一道错题，上一题的图片和分析仍保留在历史记录中。' : '图片已加入这道错题。'); }
      else if (job?.result) setMessage('已复制当前题为新的分析草稿，并追加图片；原分析记录保持不变。');
    } catch(e) { setError(e instanceof Error ? e.message : '上传失败'); } finally { setBusy(false); }
  }
  async function sample(value:string) { if (!leaveReview()) return; setBusy(true); setError(''); try { const data = await send({action:'sample',sample:value}); setImages(prev => [...prev,...data.images]); setSelectedIds([data.images[0].id]); setSelectedJob(null); setNote(value === '1' ? '仅分析上半页第9题三角比计算题，忽略下方第10题。' : '分析这道几何大题的所有小问，以整道题为单位。'); setMessage('已新建一道样例错题。'); } catch(e) { setError(e instanceof Error ? e.message : '载入失败'); } finally { setBusy(false); } }
  async function remove(image:Upload) { if (!leaveReview()) return; setBusy(true); setError(''); try { const used = jobs.some(j => j.imageIds.includes(image.id)); if (!used) { await api(endpoint,{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:image.id})}); setImages(prev => prev.filter(i => i.id !== image.id)); } setSelectedIds(prev => prev.filter(id => id !== image.id)); setSelectedJob(null); setMessage(used ? '已从当前选择中移除。历史分析仍保留这张原图。' : `已删除上传项 ${image.name}，电脑上的源文件未改动。`); } catch(e) { setError(e instanceof Error ? e.message : '删除失败'); } finally { setBusy(false); } }
  async function start() { if (!leaveReview()) return; setBusy(true); setError(''); setMessage(''); try { const data = await send({action:'analyze',provider,imageIds:selectedIds,model,effort,note}); setJobs(prev => [data.job,...prev.filter(item=>item.id!==data.job.id)]); setSelectedJob(data.job.id); setHistoryPage(1); try { localStorage.removeItem('math-error-draft-images'); localStorage.removeItem('math-error-draft-note'); } catch {} } catch(e) { setError(e instanceof Error ? e.message : '分析提交失败'); } finally { setBusy(false); } }
  function openJob(value:Job) { if (value.id !== selectedJob && !leaveReview()) return false; setSelectedJob(value.id); setSelectedIds(value.imageIds); setNote(value.note); setError(''); setMessage(''); return true; }
  function openRecord(value:NotebookRecord) { const found = jobs.find(j => j.id === value.jobId); if (found && openJob(found)) { setTab('analyze'); window.scrollTo({top:100,behavior:'smooth'}); } }
  async function saveAnalysisReview(item:Job, analysis:Analysis, expectedCount:number|null, manuallyVerified:boolean, version=item.review?.version || 0) {
    setBusy(true); setError(''); setMessage('');
    try {
      await send({action:'save-review',jobId:item.id,version,analysis,expectedCount,manuallyVerified});
      const group=JSON.stringify([...new Set(item.imageIds)].sort());
      const sameGroupIds=jobs.filter(value=>JSON.stringify([...new Set(value.imageIds)].sort())===group).map(value=>value.id);
      setPaperTexts(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>!sameGroupIds.includes(id))));
      setPaperTextVersions(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>!sameGroupIds.includes(id))));
      await refresh(); setReviewDirty(false);
      setMessage('题干与分析已永久保存，原图和模型原始结果保留。分类与错因标签可在确认区核对后保存。');
    } catch (caught) { const text=caught instanceof Error ? caught.message : '校对保存失败'; setError(text); throw caught; }
    finally { setBusy(false); }
  }
  async function savePaperQuestion(item:Job) {
    if (!item.result) return;
    const text=paperTexts[item.id] ?? item.result.analysis.recognizedQuestion;
    try { await saveAnalysisReview(item,{...item.result.analysis,recognizedQuestion:text},item.review?.expectedCount ?? null,!!item.review?.manuallyVerified && text.trim()===item.result.analysis.recognizedQuestion.trim(),paperTextVersions[item.id] ?? item.review?.version ?? 0); }
    catch { /* The shared save action shows the error and keeps the draft. */ }
  }
  async function changeCategory(change:CategoryMutation) {
    setBusy(true); setError(''); setMessage('');
    try {
      const data=await send(change);
      applyOverview(data,change.action==='merge-categories' ? {sourceId:change.sourceId,targetId:change.targetId} : undefined);
      setMessage(change.action==='add-category' ? `已添加知识分类“${data.category?.name || change.name}”，可在主分类和关联分类中选择。` : change.action==='update-category' ? '知识分类已更新，分类名称和说明会用于之后的分析。' : change.action==='merge-categories' ? '知识分类已合并，历史错题分类与统计已同步更新。' : '已删除未使用的知识分类。');
    } finally { setBusy(false); }
  }
  async function confirm() { if (!job?.result) return; setBusy(true); setError(''); try { const data = await send({action:'confirm',jobId:job.id,primaryCategory,relatedCategories,labelIds:selectedLabels}); applyOverview(data); setMessage(record ? '已更新这道错题，统计同步完成。' : '已确认并收录到错题库，统计同步完成。'); } catch(e) { setError(e instanceof Error ? e.message : '保存失败'); } finally { setBusy(false); } }
  async function unconfirm() { if (!job) return; setBusy(true); setError(''); try { const data = await send({action:'unconfirm',jobId:job.id}); applyOverview(data); setMessage('已移出错题库，这次分析和原图仍然保留。'); } catch(e) { setError(e instanceof Error ? e.message : '移出失败'); } finally { setBusy(false); } }
  async function changeDifficulty(value:NotebookRecord,difficulty:Difficulty) {
    if (value.difficulty === difficulty) return;
    setBusy(true); setError(''); setMessage('');
    try {
      applyOverview(await send({action:'update-difficulty',jobId:value.jobId,difficulty}));
      setPaperIds([]);
      setMessage(`已将该题设为${difficultyName(difficulty)}。`);
    } catch(caught) {
      setError(caught instanceof Error ? caught.message : '难度修改失败');
    } finally {
      setBusy(false);
    }
  }
  async function deleteRecord(value:NotebookRecord) {
    const title=jobs.find(j => j.id === value.jobId)?.result?.analysis.title || '这道错题';
    if (!window.confirm(`从错题库删除“${title}”？\n删除后不再参与统计。原图和分析记录保留，可在“全部分析记录”中重新确认收录。`)) return;
    setBusy(true); setError(''); setMessage('');
    try { applyOverview(await send({action:'unconfirm',jobId:value.jobId})); setMessage('已从错题库删除，统计已更新。原图和分析记录保留，可重新收录。'); }
    catch(e) { setError(e instanceof Error ? e.message : '删除失败'); } finally { setBusy(false); }
  }
  async function deleteAnalysis(value:Job) {
    if (busy || deletingJob.current || value.status==='running') return;
    const title=value.result?.analysis.title || '题目分析';
    const collected=records.some(item=>item.jobId===value.id);
    const warning=[`删除分析记录“${title}”？`,
      value.status==='queued' ? '这道题尚在等待分析，删除会取消它的排队。' : '这次分析记录将永久删除。',
      collected ? '这道题已收录，将同步从错题库和统计中移除。' : '',
      value.id===selectedJobRef.current && reviewDirty ? '当前题干或分析有未保存修改，删除后这些修改会丢弃。' : '',
      '原始图片保留。此操作无法撤销。'].filter(Boolean).join('\n');
    if (!window.confirm(warning)) return;
    deletingJob.current=value.id; ++refreshRequest.current;
    setBusy(true); setError(''); setMessage('');
    try {
      const data=await send({action:'delete-analysis',jobId:value.id});
      ++refreshRequest.current;
      setJobs(previous=>(data.jobs || previous).filter((item:Job)=>item.id!==value.id));
      setPaperIds(previous=>previous.filter(id=>id!==value.id));
      setPaperLayouts(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>id!==value.id)));
      setPaperTexts(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>id!==value.id)));
      setPaperTextVersions(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>id!==value.id)));
      setFigureBusy(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>id!==value.id)));
      if (selectedJobRef.current===value.id) {
        selectedJobRef.current=null; primaryCategoryRef.current=''; initializedReview.current=null;
        setSelectedJob(null); setSelectedIds([]); setNote(''); setPrimaryCategory('');
        setRelatedCategories([]); setSelectedLabels([]); setReviewDirty(false);
      }
      applyOverview(data);
      setMessage(collected ? '已删除分析记录，并同步移出错题库和统计。原始图片保留。' : value.status==='queued' ? '已取消等待并删除分析记录。原始图片保留。' : '已删除分析记录。原始图片保留。');
    } catch(caught) { setError(caught instanceof Error ? caught.message : '删除分析记录失败'); }
    finally { ++refreshRequest.current; deletingJob.current=null; setBusy(false); }
  }
  async function addCustomLabel(name=labelName, definition=labelDefinition) { setBusy(true); setError(''); try { const data = await send({action:'add-label',name,definition}); applyOverview(data); setSelectedLabels(prev => [...new Set([...prev,data.label.id])]); setLabelName(''); setLabelDefinition(''); setMessage(`已添加标签“${data.label.name}”。`); } catch(e) { setError(e instanceof Error ? e.message : '添加失败'); } finally { setBusy(false); } }
  async function editLabel(label:ErrorLabel) { const name = window.prompt('标签名称',label.name); if (name === null) return; const definition = window.prompt('标签说明',label.definition); if (definition === null) return; setBusy(true); try { const data = await send({action:'update-label',id:label.id,name,definition}); applyOverview(data); } catch(e) { setError(e instanceof Error ? e.message : '修改失败'); } finally { setBusy(false); } }
  async function toggleLabel(label:ErrorLabel) { setBusy(true); try { const data = await send({action:'update-label',id:label.id,enabled:!label.enabled}); applyOverview(data); } catch(e) { setError(e instanceof Error ? e.message : '修改失败'); } finally { setBusy(false); } }
  async function mergeLabels() { if (!mergeSource || !mergeTarget) return; setBusy(true); try { const data = await send({action:'merge-label',sourceId:mergeSource,targetId:mergeTarget}); applyOverview(data); setMergeSource(''); setMergeTarget(''); setMessage('标签已合并，历史错题已自动改用目标标签。'); } catch(e) { setError(e instanceof Error ? e.message : '合并失败'); } finally { setBusy(false); } }

  return <div className="app-shell">
    <a className="skip-link" href="#workspace-content">跳转到工作区</a>
    <header className="topbar"><div className="brand"><span className="brand-icon" aria-hidden="true">∑</span><div><strong>数学错题本</strong><span>初中数学 · 本地工作台</span></div></div><div className="connection"><i className={connectionReady ? 'online' : ''} />{connection}<button className="text-button" disabled={running} onClick={()=>void connect(providerRef.current,true)}>刷新连接</button></div></header>
    <nav className="tabs" aria-label="主要页面">{([['analyze','录入分析'],['batch','批量导入'],['grading','自动改作业'],['answers','老师答案库'],['library','错题库'],['stats','统计'],['labels','分类与标签']] as [Tab,string][]).map(([id,name]) => <button className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} key={id} onClick={() => changeTab(id)}>{name}{id === 'library' && records.length ? <small>{records.length}</small> : null}</button>)}</nav>
    <main id="workspace-content" className="app-content" tabIndex={-1}>
    <HandoffControls blocked={reviewDirty || batchDirty || answerDirty || busy} />
    {tab !== 'grading' && <QueueStatus queue={queue}/>}
    {tab === 'grading' && <GradingWorkbench provider={provider} model={model} effort={effort} models={models} ready={connectionReady} onProvider={changeProvider} onModel={changeModel} onEffort={changeEffort} onConfigure={()=>changeTab('analyze')} />}
    {tab === 'answers' && <AnswerLibrary provider={provider} model={model} effort={effort} ready={connectionReady} onConfigure={()=>changeTab('analyze')} onDirtyChange={setAnswerDirty} />}
    {tab === 'batch'&&<BatchImporter provider={provider} model={model} effort={effort} ready={connectionReady} onDirtyChange={setBatchDirty} onConfigure={()=>{setTab('analyze');window.scrollTo({top:100,behavior:'smooth'});}} onRefresh={refresh}/>}
    {tab === 'analyze' && <>
      <div className="intro"><div><p className="eyebrow">初中数学 / 整道大题</p><h1>录入与分析</h1><p>模型先分析，你核对分类和标签后再收录。</p></div><span className="version">本地错题库</span></div>
      <div className="workspace">
        <section className="panel input-panel" aria-label="题目图片"><div className="panel-heading"><h2>题目图片</h2><span>{selectedImages.length} / 5 张</span></div><p className="muted">同一道大题可添加多张图，保留题干、图形和作答。</p>
          <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" multiple aria-label="选择题目图片" className="file-input" disabled={busy || reviewDirty} onChange={e => { void add(Array.from(e.target.files || []), uploadMode.current); e.target.value=''; }} />
          <button className="upload-zone" disabled={busy || reviewDirty} onClick={() => { uploadMode.current = 'new'; fileInput.current?.click(); }}><span className="upload-plus">＋</span><strong>{busy ? '正在处理…' : selectedImages.length ? '上传新的一道题' : '选择图片上传'}</strong><span>{selectedImages.length ? '选择后会开始新题，不会混入当前题' : 'JPG、PNG、WebP · 每张不超过20MB'}</span></button>
          {!!selectedImages.length && <div className="group-actions"><span>这 {selectedImages.length} 张图属于同一道大题</span><button disabled={busy || running || selectedImages.length >= 5} onClick={() => { uploadMode.current = 'append'; fileInput.current?.click(); }}>＋ 为当前大题追加图片</button></div>}
          <div className="sample-row"><span>用现有资料试一试</span><button disabled={busy || reviewDirty} onClick={() => sample('1')}>计算题样例</button><button disabled={busy || reviewDirty} onClick={() => sample('4')}>几何题样例</button></div>
          <div className="image-list">{selectedImages.map(image => <article className="image-card" key={image.id}><button className="preview" onClick={() => setZoom(image)} aria-label={`放大 ${image.name}`}><img src={imageUrl(image.id)} alt={`题目原图 ${image.name}`} /></button><div className="image-caption"><span title={image.name}>{image.name}{image.sourceImageId?' · 批量切题':''}</span>{image.sourceImageId&&<button className="text-button" onClick={()=>{const source=images.find(item=>item.id===image.sourceImageId);if(source)setZoom(source);}}>查看整页原图</button>}<button className="delete-button" disabled={busy || running} onClick={() => remove(image)}>{jobs.some(j => j.imageIds.includes(image.id)) ? '移出本题' : '删除'}</button></div></article>)}</div>
          <label className="field">补充说明 <span>可选</span><textarea value={note} onChange={e => setNote(e.target.value)} maxLength={4000} disabled={running} placeholder="例如：只分析第9题；红笔是老师订正。" rows={3} /></label>
          <label className="field">分析通道<select value={provider} disabled={running||busy} onChange={e=>changeProvider(e.target.value as Provider)}><option value="codex">Codex · 本机登录</option><option value="gemini">Gemini · Google AI 订阅 (Antigravity)</option><option value="qwen">千问 API · 直连阿里云</option><option value="minimax">MiniMax · 订阅套餐</option><option value="magpie">Magpie · 统一网关</option></select></label>
          {provider==='qwen'&&<QwenSettings onSaved={()=>{if(providerRef.current==='qwen')void connect('qwen');}}/>}
          {provider==='minimax'&&<MiniMaxSettings onSaved={()=>{if(providerRef.current==='minimax')void connect('minimax');}}/>}
          <div className="model-fields"><label className="field">分析模型<select value={model} onChange={e => changeModel(e.target.value)} disabled={!models.length || running}>{!models.length && <option>正在读取模型…</option>}{models.map(m => <option key={m.model} value={m.model}>{modelDisplayName(m)}</option>)}</select></label><label className="field">思考深度<select value={effort} onChange={e => changeEffort(e.target.value)} disabled={!models.length || running}>{selectedModel?.supportedReasoningEfforts.map(e => <option value={e.reasoningEffort} key={e.reasoningEffort}>{providerEffortName(provider,e.reasoningEffort)}</option>)}</select></label></div>
          <button className="primary" onClick={start} disabled={!selectedImages.length || !model || busy || running || !connectionReady || reviewDirty}>{running ? job?.message : job?.result ? '用当前设置重新分析' : '开始分析'}<span>→</span></button><p className="privacy">原图和错题库保存在本机。本次分析发送到{provider==='gemini'?'所选 Gemini (Antigravity) 模型':provider==='magpie'?'所选 Magpie 模型':provider==='minimax'?'MiniMax':provider==='qwen'?'阿里云千问 API':'所选 Codex 模型'}；发送当前图片、说明和启用的错因标签规则。</p>
          {message && <p role="status" className="success">{message}</p>}{error && <p role="alert" className="alert">{error}</p>}
        </section>
        <section className="panel analysis-panel" aria-label="分析结果"><div className="panel-heading"><h2>分析结果</h2><span>与原图对照</span></div>
          {job?.result ? <><div className="result-meta">{providerDisplayName(job.provider)} · {job.result.model} · {providerEffortName(job.provider,job.result.effort)} · {new Date(job.result.analyzedAt).toLocaleString('zh-CN')}</div><AnalysisReferences result={job.result} /><AnalysisView data={job.result.analysis} tags={knowledgeTags(categories.find(c=>c.id===primaryCategory)?.name || job.result.analysis.knowledgeCategory, relatedCategories.map(id=>categories.find(c=>c.id===id)?.name))} jobId={job.id} onAdoptLabel={addCustomLabel} />
            <AnalysisEditor key={job.id} job={job} labels={labels} busy={busy} onDirtyChange={setReviewDirty} onSave={(analysis, count, verified, version) => saveAnalysisReview(job, analysis, count, verified, version)} />
            <section className="confirm-box"><div className="confirm-title"><div><h3>{record ? '已收录，可继续修正' : '人工确认后收录'}</h3><p>这里保存分类与标签；待确认的错因不自动勾选，知识统计只计主分类。</p></div>{record && <span>已确认</span>}</div>
              {reviewDirty && <p className="alert">请先保存或取消上方的题干与分析校对。</p>}
              {incompleteQuestion && <p className="alert">题干存在已知的小问遗漏，请先在上方校对后再收录。</p>}
              <div className="category-selection-heading"><strong>知识分类选择</strong><button className="text-button" disabled={busy} onClick={()=>changeTab('labels')}>管理知识分类 / 自定义分类</button></div>
              <label className="field">主知识分类<select value={primaryCategory} onChange={e => { setPrimaryCategory(e.target.value); setRelatedCategories(prev => prev.filter(x => x !== e.target.value)); }}><option value="">请选择</option>{categories.map(c => <option value={c.id} key={c.id} title={c.definition}>{c.name}</option>)}</select></label>
              <fieldset><legend>关联知识分类 <small>可选，不进入知识统计</small></legend><p className="category-selection-help">{primaryCategory ? `“${categoryName(primaryCategory)}”已选为主分类，关联列表不会重复显示它。` : '关联列表会排除已选主分类，同一分类无需重复勾选。'}</p><div className="check-grid">{categories.filter(c => c.id !== primaryCategory).map(c => <label key={c.id} title={c.definition}><input type="checkbox" checked={relatedCategories.includes(c.id)} onChange={() => setRelatedCategories(prev => prev.includes(c.id) ? prev.filter(x => x !== c.id) : [...prev,c.id])} />{c.name}</label>)}</div></fieldset>
              <fieldset><legend>错因标签 <small>可多选，每项独立统计</small></legend><div className="check-grid">{labels.filter(l => l.enabled).map(l => <label key={l.id}><input type="checkbox" checked={selectedLabels.includes(l.id)} onChange={() => setSelectedLabels(prev => prev.includes(l.id) ? prev.filter(x => x !== l.id) : [...prev,l.id])} />{l.name}</label>)}</div></fieldset>
              <div className="confirm-actions"><button className="primary confirm-button" disabled={!primaryCategory || busy || reviewDirty || incompleteQuestion} onClick={confirm}>{record ? '保存修正' : '确认并收录错题'}</button>{record && <button className="remove-record" disabled={busy} onClick={unconfirm}>移出错题库</button>}</div>
            </section></> : running ? <div className="empty"><div className="spinner" /><h3>{job?.message}</h3><p>正在检查题干、原始作答和订正痕迹。</p></div> : job?.status === 'failed' ? <div className="empty"><h3>这次分析没有完成</h3><p>{job.message}</p><button onClick={start}>重试分析</button></div> : <div className="empty"><div className="empty-symbol">∠</div><h3>从一道真实错题开始</h3><p>分析完成后，核对主分类和错因标签再收录。</p><div className="steps"><span>01 上传原图</span><span>02 模型分析</span><span>03 人工确认</span></div></div>}
        </section>
      </div>
      <section className="history" aria-label="全部分析记录">
        <div className="section-heading"><h2>全部分析记录</h2><span>{jobs.length} 次分析</span></div>
        {!jobs.length ? <p className="muted">完成第一道题的分析后，记录会出现在这里。</p> : <>
          <div className="history-grid">{historyJobs.map(j => {
            const title=j.result?.analysis.title || '题目分析';
            return <article className="history-entry" key={j.id}>
              <button className={selectedJob===j.id ? 'history-item selected' : 'history-item'} disabled={busy} onClick={()=>openJob(j)}>
                <strong>{title}</strong><span>{providerDisplayName(j.provider)} · {j.model} · {providerEffortName(j.provider,j.effort)}</span>
                <small>{new Date(j.createdAt).toLocaleString('zh-CN')} · {records.some(r=>r.jobId===j.id) ? '已收录' : j.status==='completed' ? '待确认' : j.status==='failed' ? '未完成' : j.status==='queued' ? '等待分析' : '分析中'}</small>
              </button>
              <button className="history-delete" type="button" aria-label={`删除分析记录：${title}`} title={j.status==='running' ? '正在分析，完成后可删除' : j.status==='queued' ? '删除分析记录并取消等待' : '删除分析记录'} disabled={busy || j.status==='running'} onClick={()=>void deleteAnalysis(j)}><span aria-hidden="true">×</span></button>
            </article>;
          })}</div>
          <nav className="table-pagination" aria-label="分析记录分页">
            <button disabled={busy || historyWindow.page===1} onClick={()=>setHistoryPage(historyWindow.page-1)}>上一页</button>
            <span aria-live="polite">第 {historyWindow.page} / {historyWindow.pageCount} 页 · 共 {jobs.length} 条记录（每页 {HISTORY_PAGE_SIZE} 条）</span>
            <button disabled={busy || historyWindow.page===historyWindow.pageCount} onClick={()=>setHistoryPage(historyWindow.page+1)}>下一页</button>
          </nav>
        </>}
      </section>
    </>}
    {tab === 'library' && <section className="page-section"><div className="page-title"><div><p className="eyebrow">人工确认的数据</p><h1>错题库</h1><p>每张卡片代表一道完整大题，可返回原图永久校对题干、解答、错因及标签。</p></div><b>{records.length}</b></div>
      {!!records.length && <div className="library-toolbar"><a href="/api/export" target="_blank" rel="noopener noreferrer">导出全部 PDF</a><span>打开排版页后选择“保存为 PDF”</span></div>}
      {!!records.length && <div className="library-search" role="search">
        <label><span>模糊搜索题目</span><input type="search" value={libraryQuery} onChange={event=>changeLibraryQuery(event.target.value)} placeholder="例如：2025虹口 一模25题；小明晚上由A处到B处" /></label>
        {libraryQuery && <button type="button" onClick={()=>changeLibraryQuery('')}>清除搜索</button>}
        <small>标题、题干、地区年份、题号、知识点和错因均可组合搜索。</small>
      </div>}
      {!!records.length && <form id="paper-export" className="paper-toolbar" action="/api/export" method="post" target="_blank" rel="noopener" onSubmit={event=>{if(incompletePaper){event.preventDefault();setError('所选题目有小问遗漏，请先核对题干。');}}}>
        <div><strong>挑选题目 · 组卷或导出解析</strong><p>搜索和筛选可以组合使用。填空题每页 3 题，简答 / 材料题每页 1 题；勾选后可核对、修改本次导出的题干。</p></div>
        <div className="library-filters">
          <details className="filter-panel">
            <summary><strong>按知识分类挑选题目</strong><span>{knowledgeFilters.length ? `已选 ${knowledgeFilters.length} 项` : '未限定知识分类'}</span></summary>
            <p>匹配主分类或关联分类，多选时满足任意一个即可。切换筛选会清空已选题目。</p>
            <div className="check-grid">{[{id:'triangle-group',name:'三角形相关（含全等、相似、勾股、三角比）'},...categories].map(c=><label key={c.id}><input type="checkbox" checked={knowledgeFilters.includes(c.id)} onChange={e=>changeKnowledgeFilters(e.target.checked?[...knowledgeFilters,c.id]:knowledgeFilters.filter(id=>id!==c.id))}/>{c.name}（{records.filter(r=>matchesKnowledge(r,[c.id])).length}）</label>)}</div>
            <button type="button" onClick={()=>changeKnowledgeFilters([])}>显示全部分类</button>
          </details>
          <details className="filter-panel">
            <summary><strong>按难度挑选题目</strong><span>{difficultyFilters.length ? difficultyFilters.map(difficultyName).join('、') : '未限定难度'}</span></summary>
            <p>默认规则：第 1–17 题为基础，第 18、25 题为较高，其余题号为中等；每题也可在卡片上手动修改。</p>
            <div className="difficulty-filter-grid">{difficultyLevels.map(level=><label key={level.id}><input type="checkbox" checked={difficultyFilters.includes(level.id as Difficulty)} onChange={e=>changeDifficultyFilters(e.target.checked?[...difficultyFilters,level.id as Difficulty]:difficultyFilters.filter(id=>id!==level.id))}/>{level.name}（{records.filter(r=>r.difficulty===level.id).length}）</label>)}</div>
            <button type="button" onClick={()=>changeDifficultyFilters([])}>显示全部难度</button>
          </details>
          <details className="filter-panel">
            <summary><strong>按错因挑选题目</strong><span>{errorReasonFilters.length ? `已选 ${errorReasonFilters.length} 项` : '未限定错因'}</span></summary>
            <p>仅列出当前错题库中实际使用的错因，多选时满足任意一个即可。</p>
            <div className="check-grid">{labels.filter(label=>records.some(record=>record.labels.some(item=>item.id===label.id))).map(label=><label key={label.id} title={label.definition}><input type="checkbox" checked={errorReasonFilters.includes(label.id)} onChange={e=>changeErrorReasonFilters(e.target.checked?[...errorReasonFilters,label.id]:errorReasonFilters.filter(id=>id!==label.id))}/>{label.name}（{records.filter(record=>record.labels.some(item=>item.id===label.id)).length}）</label>)}</div>
            <button type="button" onClick={()=>changeErrorReasonFilters([])}>显示全部错因</button>
          </details>
        </div>
        <p className="filter-summary">当前匹配 <strong>{filteredRecords.length}</strong> 题 / 共 {records.length} 题</p>
        <div className="paper-controls"><label><input type="checkbox" checked={filteredRecords.length > 0 && paperRecords.length === filteredRecords.length} disabled={!filteredRecords.length} onChange={e => setPaperIds(e.target.checked ? filteredRecords.map(r => r.jobId) : [])} />全选筛选结果</label><span>已选 {paperRecords.length} 题</span><button className="button-primary" type="submit" disabled={!paperRecords.length || busy || incompletePaper || Object.values(figureBusy).some(Boolean)}>导出所选题干 PDF</button><button className="button-soft" type="submit" formAction="/api/export?mode=analysis" disabled={!paperRecords.length || busy || incompletePaper || Object.values(figureBusy).some(Boolean)}>导出所选题目和解析</button><button className="button-outline" type="button" aria-busy={Boolean(figureBatch?.running)} disabled={!paperRecords.length || busy || figureBatch?.running} onClick={() => void startFigureBatch()}>{figureBatch?.running ? `配图补齐中 ${figureBatch.done}/${figureBatch.total}` : '补齐所选配图'}</button><label className="figure-channel">配图通道<select disabled={busy || figureBatch?.running} value={activeFigureProvider} onChange={e => setFigureProvider(e.target.value as Provider)}><option value="codex">Codex</option><option value="gemini">Gemini · Google AI Pro (Antigravity)</option><option value="qwen">千问</option><option value="minimax">MiniMax</option><option value="magpie">Magpie</option></select></label>{activeFigureProvider === 'gemini' && <label className="figure-channel">Google AI Pro 模型<select disabled={busy || figureBatch?.running || geminiFigureLoading || !geminiFigureModels.length} value={activeFigureModel} onChange={e => { const next = selectModelSettings(geminiFigureModels, { model: e.target.value, effort: activeFigureEffort }); setFigureModel(next.model); setFigureEffort(next.effort); rememberChoice('gemini', next); }}>{!geminiFigureModels.length && <option value="">{geminiFigureLoading ? '正在读取模型…' : '默认 (Gemini 4 Neon)'}</option>}{geminiFigureModels.map(m => <option key={m.model} value={m.model}>{modelDisplayName(m)}</option>)}</select></label>}</div>
        <p>导出题干、已保存配图和作答空白。勾选题目后不会自动调用模型，选好配图通道后点击“补齐所选配图”再开始批量生成。</p>
        {figureBatch && <p className="paper-figure-progress" role="status">{figureBatch.running ? `配图补齐中：完成 ${figureBatch.done}/${figureBatch.total}，失败 ${figureBatch.failed}${figureBatch.current ? `，正在处理：${figureBatch.current}` : ''}。可关闭页面，服务端会继续处理。` : figureBatch.total ? `配图补齐结束：成功 ${figureBatch.done} 题，失败 ${figureBatch.failed} 题。${figureBatch.errors.length ? `失败原因：${figureBatch.errors.join('；')}` : ''}` : '所选题目需要补齐的配图都已就绪。'}</p>}
        {incompletePaper && <p className="alert" role="alert">所选题目存在已知的小问遗漏，请在下方补全题干后导出。</p>}
        {paperRecords.map(r => <input key={r.jobId} type="hidden" name="job" value={r.jobId} />)}
      </form>}
      {message && <p className="success" role="status">{message}</p>}{error && <p className="alert" role="alert">{error}</p>}
      {!records.length ? <div className="panel empty short"><h3>还没有确认的错题</h3><p>在“录入分析”中核对并确认后，题目会出现在这里。</p></div> : <div className="library-grid">{!filteredRecords.length && <p>没有匹配的错题，请调整搜索词或筛选条件。</p>}{filteredRecords.map(r => { const j=jobs.find(x => x.id === r.jobId); const first=j?.imageIds[0]; const chosen=paperIds.includes(r.jobId); return <article className={`library-entry${chosen ? ' paper-selected' : ''}`} key={r.jobId}>
        <div className="paper-choice"><label><input type="checkbox" checked={chosen} aria-label={`选择题干：${j?.result?.analysis.title || '错题'}`} onChange={e => setPaperIds(ids => e.target.checked ? [...ids,r.jobId] : ids.filter(id => id !== r.jobId))} />导出题干</label><label className="difficulty-choice">难度<select aria-label={`修改难度：${j?.result?.analysis.title || '错题'}`} disabled={busy} value={r.difficulty || 'medium'} onChange={e=>void changeDifficulty(r,e.target.value as Difficulty)}>{difficultyLevels.map(level=><option value={level.id} key={level.id}>{level.name}</option>)}</select></label><select aria-label={`题目版式：${j?.result?.analysis.title || '错题'}`} form="paper-export" name={`layout-${r.jobId}`} disabled={!chosen} value={paperLayouts[r.jobId] || 'long'} onChange={e => setPaperLayouts(values => ({...values,[r.jobId]:e.target.value}))}><option value="blank">填空题 · 每页 3 题</option><option value="long">简答 / 材料题 · 每页 1 题</option></select></div>
        <button className="library-card" onClick={() => openRecord(r)}>{first && <img src={imageUrl(first)} alt="错题原图缩略图" />}<div><span className="category-pill">{categoryName(r.primaryCategory)}</span><h2>{j?.result?.analysis.title || '错题'}</h2><p>{r.labels.length ? r.labels.map(x => x.name).join(' · ') : '未标记错因'}</p><small>{new Date(r.updatedAt).toLocaleDateString('zh-CN')} · 查看原图与分析 →</small></div></button>
        {chosen && <div className="paper-review"><label className="paper-editor">核对题干<textarea form="paper-export" name={`question-${r.jobId}`} required maxLength={20000} rows={5} value={paperTexts[r.jobId] ?? j?.result?.analysis.recognizedQuestion ?? ''} onChange={e => {setPaperTexts(values => ({...values,[r.jobId]:e.target.value}));setPaperTextVersions(values=>({...values,[r.jobId]:values[r.jobId] ?? j?.review?.version ?? 0}));}} /><small>保留填空横线及全部小问；未点击保存的修改只用于本次导出。</small></label>{j?.result && <><QuestionCompletenessNotice analysis={{...j.result.analysis,recognizedQuestion:paperTexts[r.jobId] ?? j.result.analysis.recognizedQuestion}} expectedCount={j.review?.expectedCount} manuallyVerified={!!j.review?.manuallyVerified && (paperTexts[r.jobId] ?? j.result.analysis.recognizedQuestion).trim() === j.result.analysis.recognizedQuestion.trim()} /><button disabled={busy || !((paperTexts[r.jobId] ?? j.result.analysis.recognizedQuestion).trim())} onClick={() => savePaperQuestion(j)}>保存题干到题库</button></>}</div>}
        {chosen && j && <FigureEditor job={j} question={paperTexts[j.id] ?? j.result?.analysis.recognizedQuestion ?? ''} provider={activeFigureProvider} model={activeFigureModel || undefined} effort={activeFigureEffort || undefined} batchStatus={figureBatch?.items.find(item=>item.jobId===j.id)?.status} onBusyChange={value=>setFigureBusy(v=>({...v,[j.id]:value}))}/>}
        <div className="library-actions"><a href={`/api/export?job=${encodeURIComponent(r.jobId)}`} target="_blank" rel="noopener noreferrer">导出 PDF</a><button disabled={busy} className="delete-button" onClick={() => deleteRecord(r)}>删除</button></div></article>; })}</div>}
    </section>}
    {tab === 'stats' && <section className="page-section"><div className="page-title"><div><p className="eyebrow">只统计已确认错题</p><h1>错题统计</h1><p>主知识分类每题计一次；多项错因分别计数。</p></div><b>{stats.total}</b></div><div className="stats-grid"><article className="panel stat-card"><div className="panel-heading"><h2>知识分类</h2><span>按主分类</span></div><Bars rows={stats.knowledge} total={stats.total} /></article><article className="panel stat-card"><div className="panel-heading"><h2>错误原因</h2><span>多标签独立计数</span></div><Bars rows={stats.errors} total={stats.total} /></article></div></section>}
    {tab === 'labels' && <section className="page-section"><div className="page-title"><div><p className="eyebrow">按教材维护分类与判断标准</p><h1>分类与标签</h1><p>知识分类说明题目考察什么，错因标签说明为什么做错。</p></div></div>
      {message && <p className="success">{message}</p>}{error && <p className="alert">{error}</p>}
      <KnowledgeCategorySettings categories={categories} records={records} busy={busy} onChange={changeCategory}/>
      <section className="error-label-settings" aria-label="错因标签管理"><div className="settings-heading"><div><h2>错因标签</h2><p>分析使用当前启用标签及判断标准。改名、停用或合并会影响之后的分析；已有统计仍保留。</p></div><span>{labels.filter(x=>x.enabled).length} 个启用标签</span></div>
      <div className="label-layout"><article className="panel"><h2>现有标签</h2><div className="label-list">{labels.map(label => <div className={label.enabled ? 'label-row' : 'label-row disabled'} key={label.id}><div><strong>{label.name}</strong>{label.builtIn && <small>内置</small>}<p>{label.definition || '暂无说明'}</p></div><button onClick={() => editLabel(label)}>编辑</button><button onClick={() => toggleLabel(label)}>{label.enabled ? '停用' : '启用'}</button></div>)}</div></article>
        <aside><article className="panel"><h2>添加自定义标签</h2><label className="field">名称<input value={labelName} maxLength={40} onChange={e => setLabelName(e.target.value)} /></label><label className="field">判断标准<textarea value={labelDefinition} maxLength={300} rows={3} onChange={e => setLabelDefinition(e.target.value)} /></label><button className="primary" disabled={!labelName.trim() || busy} onClick={() => addCustomLabel()}>添加标签</button></article>
          <article className="panel merge-box"><h2>合并重复标签</h2><p className="muted">来源标签会移除，历史错题自动改用目标标签。</p><select value={mergeSource} onChange={e => setMergeSource(e.target.value)}><option value="">来源标签</option>{labels.map(l => <option value={l.id} key={l.id}>{l.name}</option>)}</select><select value={mergeTarget} onChange={e => setMergeTarget(e.target.value)}><option value="">目标标签</option>{labels.filter(l => l.id !== mergeSource).map(l => <option value={l.id} key={l.id}>{l.name}</option>)}</select><button disabled={!mergeSource || !mergeTarget || busy} onClick={mergeLabels}>合并</button></article></aside>
      </div></section></section>}
    <footer>数据保存在本机 SQLite 数据库中；旧验证记录已保留并一次性导入。</footer>
    {zoom && <dialog ref={dialogRef} onClose={() => setZoom(null)} className="image-dialog"><div><strong>{zoom.name} · 原图</strong><button onClick={() => dialogRef.current?.close()} autoFocus>关闭</button></div><img src={imageUrl(zoom.id)} alt={`放大的原图 ${zoom.name}`} /></dialog>}
    </main>
  </div>;
}
