'use client';
import { createKeywordMatcher } from '../lib/keyword-search.mjs';

import { useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import { inspectAnswerCompleteness, filterAnswerWarnings } from '../lib/answer-library-content.mjs';
import type { AnswerContent, AnswerDocument, AnswerOverview, AnswerPage, AnswerProblem, AnswerRegion, AnswerVersion } from '../lib/answer-library-types';
import type { Provider } from '../lib/types';
import { providerDisplayName, providerEffortName } from '../lib/provider-display';
import './answer-library.css';

type Props = { provider: Provider; model: string; effort: string; ready: boolean; onConfigure: () => void; onDirtyChange?: (dirty: boolean) => void };
type RecognitionSubmission = { documentId: string; attempt: number; previousProblemIds: string[] };
const endpoint = '/api/answers';
const pageUrl = (id: string) => `${endpoint}?page=${encodeURIComponent(id)}`;
const emptyOverview: AnswerOverview = { documents: [], problems: [], queue: { running: 0, queued: 0, paused: false } };
const cardsPerPage = 12;
const statusNames: Record<AnswerDocument['status'], string> = { ready: '待识别', queued: '等待识别', running: '正在识别', review: '识别完成', failed: '识别失败', cancelled: '已停止' };
const regionNames: Record<AnswerRegion['kind'], string> = { stem: '题干', diagram: '图形', solution: '解答' };
const listText = (value: string) => value.split(/[,，\n]/).map(text => text.trim()).filter(Boolean);
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const hasAnswerContent = (item: AnswerContent) => [item.commonStem, item.sharedSolution, item.diagramNotes, ...item.subquestions.flatMap(question => [question.prompt, question.answer, question.solution])].some(text => text.trim());
function sourceRegions(item: AnswerContent, pages: AnswerPage[]) {
  const pageNumbers = new Map(pages.map(page => [page.id, page.pageNumber]));
  return item.regions.filter(region => pageNumbers.has(region.pageId)).sort((a, b) => pageNumbers.get(a.pageId)! - pageNumbers.get(b.pageId)! || a.y - b.y || a.x - b.x);
}
function firstSourceRegion(item: AnswerContent, pages: AnswerPage[]) {
  const regions = sourceRegions(item, pages);
  return regions.find(region => region.kind === 'stem') || regions[0];
}
function documentProblemsInOrder(overview: AnswerOverview, id: string) {
  const pages = overview.documents.find(item => item.id === id)?.pages || [];
  const pageNumbers = new Map(pages.map(page => [page.id, page.pageNumber]));
  const candidates = overview.problems.filter(item => item.documentId === id).map(item => {
    const region = firstSourceRegion(item, pages);
    return { item, page: region ? pageNumbers.get(region.pageId)! : Infinity, top: region?.y ?? Infinity, left: region?.x ?? Infinity };
  });
  return candidates.sort((a, b) => Number(!hasAnswerContent(a.item)) - Number(!hasAnswerContent(b.item)) || a.page - b.page || a.top - b.top || a.left - b.left || a.item.createdAt.localeCompare(b.item.createdAt) || a.item.id.localeCompare(b.item.id)).map(entry => entry.item);
}
function sourcePageSummary(item: AnswerContent, pages: AnswerPage[]) {
  const numbers = [...new Set(sourceRegions(item, pages).map(region => pages.find(page => page.id === region.pageId)!.pageNumber))];
  if (!numbers.length) return '原稿页待关联';
  const continuous = numbers.every((number, index) => !index || number === numbers[index - 1] + 1);
  return numbers.length > 1 && continuous ? `原稿第 ${numbers[0]}—${numbers[numbers.length - 1]} 页` : `原稿第 ${numbers.join('、')} 页`;
}
function contentOf(problem: AnswerProblem): AnswerContent {
  const { title, source, questionNumber, grade, commonStem, sharedSolution, diagramNotes, subquestions, expectedSubquestionLabels, knowledgePoints, warnings, regions } = problem;
  return clone({ title, source, questionNumber, grade, commonStem, sharedSolution, diagramNotes, subquestions, expectedSubquestionLabels, knowledgePoints, warnings: filterAnswerWarnings(warnings), regions });
}
async function request(options?: RequestInit, query = '') {
  const response = await fetch(endpoint + query, { cache: 'no-store', ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '答案库操作失败');
  return data;
}
const post = (body: object) => request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
function MathText({ text }: { text: string }) {
  return <div className="answer-math">{text.split(/(\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g).map((part, index) => {
    const math = part.startsWith('\\(') || part.startsWith('\\[') || part.startsWith('$');
    if (!math) return <span key={index}>{part}</span>;
    const delimiters = part.startsWith('$') && !part.startsWith('$$') ? 1 : 2;
    try {
      return <span key={index} dangerouslySetInnerHTML={{ __html: katex.renderToString(part.slice(delimiters, -delimiters), { throwOnError: false, trust: false, strict: 'ignore', displayMode: part.startsWith('\\[') || part.startsWith('$$') }) }} />;
    } catch { return <span key={index}>{part}</span>; }
  })}</div>;
}
function ContentPreview({ content, pages }: { content: AnswerContent; pages: { id: string; pageNumber: number }[] }) {
  const warnings = filterAnswerWarnings(content.warnings);
  return <div className="answer-preview-content">
    <h3>{content.title || '未命名题目'}</h3>
    <p className="answer-preview-meta">{[content.source, content.questionNumber && `题号 ${content.questionNumber}`, content.grade].filter(Boolean).join(' · ') || '未填写来源和年级'}</p>
    {!!content.knowledgePoints.length && <p className="answer-preview-meta">知识点：{content.knowledgePoints.join('、')}</p>}
    <MathText text={content.commonStem} />
    {content.subquestions.map(subquestion => <section key={subquestion.id}><h4>{subquestion.label || '整题'} <span>题问</span></h4><MathText text={subquestion.prompt} /><h4>参考答案</h4><MathText text={subquestion.answer} /><h4>解答过程</h4><MathText text={subquestion.solution} /></section>)}
    {content.sharedSolution && <section><h4>共用解答过程</h4><MathText text={content.sharedSolution} /></section>}
    {content.diagramNotes && <section><h4>图形说明</h4><MathText text={content.diagramNotes} /></section>}
    {!!warnings.length && <div className="notice"><strong>待核对事项</strong>{warnings.map((text, index) => <p key={index}>{text}</p>)}</div>}
    <details className="answer-preview-structure"><summary>查看小问标记和原稿关联</summary><p>独立观察的小问：{content.expectedSubquestionLabels.join('、') || '未记录'}</p><ul>{content.regions.map((region, index) => <li key={region.id}>区域 {index + 1} · {regionNames[region.kind]} · {content.subquestions.find(item => item.id === region.subquestionId)?.label || '整题 / 共用'} · 第 {pages.find(page => page.id === region.pageId)?.pageNumber || '?'} 页<br />左侧 {Math.round(region.x * 10000) / 100}%、顶部 {Math.round(region.y * 10000) / 100}%、宽度 {Math.round(region.w * 10000) / 100}%、高度 {Math.round(region.h * 10000) / 100}%</li>)}</ul>{!content.regions.length && <p>未记录原稿区域</p>}</details>
  </div>;
}

function AnswerOriginalPage({ page, documentName, zoom, regions, subquestions, focusedRegion, onFocusRegion }: {
  page: AnswerPage; documentName: string; zoom: number; regions: AnswerRegion[];
  subquestions: AnswerContent['subquestions']; focusedRegion: string; onFocusRegion: (id: string) => void;
}) {
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0), activeAttempt = useRef(0);
  const imageUrl = pageUrl(page.id) + (attempt ? `&retry=${attempt}` : '');
  function retryImage() { activeAttempt.current++; setAttempt(activeAttempt.current); setLoadState('loading'); }
  return <>
    {loadState !== 'loaded' && <div className={`answer-image-message ${loadState}`} role="status" aria-live="polite">
      <strong>{loadState === 'failed' ? '原稿图片加载失败' : `正在加载第 ${page.pageNumber} 页原稿…`}</strong>
      {loadState === 'failed' && <><p>答案与校对已保留，可重试加载图片或查看下方原文件。</p><button onClick={retryImage}>重试加载图片</button></>}
    </div>}
    <div className="answer-original-sheet" style={{ width: `${zoom}%`, aspectRatio: `${page.width} / ${page.height}` }}>
      <img key={attempt} src={imageUrl} width={page.width} height={page.height} alt={`${documentName} 第 ${page.pageNumber} 页原稿`}
        style={{ visibility: loadState === 'loaded' ? 'visible' : 'hidden' }}
        onLoad={() => { if (activeAttempt.current === attempt) setLoadState('loaded'); }}
        onError={() => { if (activeAttempt.current === attempt) setLoadState('failed'); }} />
      {loadState === 'loaded' && regions.map(region => <button key={region.id} className={`answer-region-overlay ${region.kind} ${focusedRegion === region.id ? 'focused' : ''}`} style={{ left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.w * 100}%`, height: `${region.h * 100}%` }} onClick={() => onFocusRegion(region.id)} title={`${regionNames[region.kind]}${region.subquestionId ? ` · ${subquestions.find(item => item.id === region.subquestionId)?.label}` : ' · 整题'}`}><span>{regionNames[region.kind]} {subquestions.find(item => item.id === region.subquestionId)?.label || ''}</span></button>)}
    </div>
  </>;
}

export default function AnswerLibrary({ provider, model, effort, ready, onConfigure, onDirtyChange }: Props) {
  const [overview, setOverview] = useState<AnswerOverview>(emptyOverview);
  const [documentId, setDocumentId] = useState(''), [problemId, setProblemId] = useState(''), [pageId, setPageId] = useState('');
  const [draft, setDraft] = useState<AnswerContent | null>(null), [draftVersion, setDraftVersion] = useState(0), [draftStatus, setDraftStatus] = useState<'draft' | 'verified'>('draft');
  const [savePhase, setSavePhase] = useState<'idle' | 'saving' | 'failed'>('idle'), [draftSavedAt, setDraftSavedAt] = useState('');
  const [knowledgeText, setKnowledgeText] = useState(''), [expectedText, setExpectedText] = useState('');
  const [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [uploading, setUploading] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [uploadMessage, setUploadMessage] = useState('');
  const [grouped, setGrouped] = useState(false), [recognitionNote, setRecognitionNote] = useState('');
  const [search, setSearch] = useState(''), [filter, setFilter] = useState('all'), [documentFilter, setDocumentFilter] = useState('all'), [listPage, setListPage] = useState(1);
  const [materialStatus, setMaterialStatus] = useState('all'), [materialListPage, setMaterialListPage] = useState(1), [documentQuestionPage, setDocumentQuestionPage] = useState(1);
  const [showRegions, setShowRegions] = useState(true), [zoom, setZoom] = useState(100), [focusedRegion, setFocusedRegion] = useState('');
  const [versions, setVersions] = useState<AnswerVersion[]>([]), [showVersions, setShowVersions] = useState(false), [viewedVersion, setViewedVersion] = useState<number | null>(null), [versionsBusy, setVersionsBusy] = useState(false);
  const busyRef = useRef(false), dirtyRef = useRef(false), selectedRef = useRef(''), refreshGeneration = useRef(0), historyGeneration = useRef(0), loaded = useRef(false), mounted = useRef(true);
  const uploadingRef = useRef(false);
  const baseline = useRef<AnswerContent | null>(null), inputRef = useRef<HTMLInputElement>(null), viewer = useRef<HTMLDivElement>(null);
  const draftRef = useRef<AnswerContent | null>(null);
  const reviewRef = useRef<HTMLElement>(null);
  const [reviewNavigation, setReviewNavigation] = useState(0);
  const [recognitionSubmission, setRecognitionSubmission] = useState<RecognitionSubmission | null>(null);
  const dirtyCallback = useRef(onDirtyChange);
  dirtyCallback.current = onDirtyChange;
  const document = overview.documents.find(item => item.id === documentId);
  const problem = overview.problems.find(item => item.id === problemId);
  const documentProblems = useMemo(() => documentProblemsInOrder(overview, documentId), [overview.documents, overview.problems, documentId]);
  const documentProblemIndex = documentProblems.findIndex(item => item.id === problemId);
  const documentQuestionPages = Math.max(1, Math.ceil(documentProblems.length / cardsPerPage));
  const currentDocumentQuestionPage = Math.min(documentQuestionPage, documentQuestionPages);
  const visibleDocumentProblems = documentProblems.slice((currentDocumentQuestionPage - 1) * cardsPerPage, currentDocumentQuestionPage * cardsPerPage);
  const currentSubmission = recognitionSubmission?.documentId === documentId && recognitionSubmission.attempt === document?.attempt ? recognitionSubmission : null;
  const recognitionActive = document?.status === 'queued' || document?.status === 'running';
  const newRecognitionProblems = currentSubmission && document?.status === 'review' ? documentProblems.filter(item => !currentSubmission.previousProblemIds.includes(item.id)) : [];
  const sourcePage = document?.pages.find(item => item.id === pageId) || document?.pages[0];
  const completeness = draft ? inspectAnswerCompleteness(draft) : { blocking: false, issues: [] as string[] };
  const invalidRegions = draft?.regions.some(region => ![region.x, region.y, region.w, region.h].every(Number.isFinite) || region.x < 0 || region.y < 0 || region.w <= 0 || region.h <= 0 || region.x + region.w > 1.000001 || region.y + region.h > 1.000001);
  const labels = draft?.subquestions.map(item => item.label) || [];
  const invalidLabels = new Set(labels).size !== labels.length || (draft?.expectedSubquestionLabels.length || 0) !== new Set(draft?.expectedSubquestionLabels || []).size;
  const hasConflict = Boolean(problem && draftVersion && problem.version !== draftVersion);
  const saveState = savePhase !== 'idle' ? savePhase : hasConflict ? 'conflict' : dirty ? 'unsaved' : 'saved';
  const saveText = saveState === 'saving' ? '正在保存…' : saveState === 'failed' ? '保存失败，请重试' : saveState === 'conflict' ? '版本已更新，请重新打开' : saveState === 'unsaved' ? '有未保存修改' : `已保存 · ${draftStatus === 'verified' ? '已核对' : '草稿'}`;
  const savedDate = draftSavedAt && Number.isFinite(Date.parse(draftSavedAt)) ? new Date(draftSavedAt) : null;
  const batchRunning = overview.queue.batchRunning ?? overview.queue.running;
  const batchQueued = overview.queue.batchQueued ?? overview.queue.queued;
  const singleRunning = overview.queue.singleRunning ?? 0;
  const singleQueued = overview.queue.singleQueued ?? 0;
  const documentCounts = useMemo(() => {
    const counts = new Map<string, { questions: number; blank: number }>();
    for (const item of overview.problems) {
      const count = counts.get(item.documentId) || { questions: 0, blank: 0 };
      if (hasAnswerContent(item)) count.questions++; else count.blank++;
      counts.set(item.documentId, count);
    }
    return counts;
  }, [overview.problems]);
  const filteredDocuments = useMemo(() => overview.documents.filter(item => materialStatus === 'all' || (materialStatus === 'processing' ? item.status === 'running' || item.status === 'queued' : item.status === materialStatus)), [overview.documents, materialStatus]);
  const materialPages = Math.max(1, Math.ceil(filteredDocuments.length / cardsPerPage)), currentMaterialPage = Math.min(materialListPage, materialPages);
  const visibleDocuments = filteredDocuments.slice((currentMaterialPage - 1) * cardsPerPage, currentMaterialPage * cardsPerPage);
  useEffect(() => { setMaterialListPage(current => Math.min(current, materialPages)); }, [materialPages]);
  useEffect(() => { setDocumentQuestionPage(Math.floor(Math.max(0, documentProblemIndex) / cardsPerPage) + 1); }, [documentId, problemId, documentProblemIndex]);
  useEffect(() => { setDocumentQuestionPage(current => Math.min(current, documentQuestionPages)); }, [documentQuestionPages]);

  function openReview() { setReviewNavigation(value => value + 1); }
  useEffect(() => {
    if (!reviewNavigation) return;
    const frame = requestAnimationFrame(() => {
      const target = reviewRef.current;
      if (!target) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [reviewNavigation]);

  function markDirty(value: boolean) { dirtyRef.current = value; setDirty(value); dirtyCallback.current?.(value || uploadingRef.current); }
  function loadProblem(item: AnswerProblem) {
    const content = contentOf(item);
    selectedRef.current = item.id; setProblemId(item.id); setDocumentId(item.documentId); draftRef.current = content; setDraft(content); baseline.current = clone(content); setDraftVersion(item.version); setDraftStatus(item.reviewStatus); setKnowledgeText(content.knowledgePoints.join('，')); setExpectedText(content.expectedSubquestionLabels.join('，'));
    setSavePhase('idle'); setDraftSavedAt(item.updatedAt);
    const source = overview.documents.find(entry => entry.id === item.documentId);
    setPageId(firstSourceRegion(content, source?.pages || [])?.pageId || source?.pages[0]?.id || ''); setFocusedRegion(''); markDirty(false);
    historyGeneration.current++; setVersions([]); setShowVersions(false); setViewedVersion(null); setVersionsBusy(false);
  }
  function clearProblem() {
    selectedRef.current = ''; setProblemId(''); draftRef.current = null; setDraft(null); baseline.current = null; setDraftVersion(0); setDraftStatus('draft'); setKnowledgeText(''); setExpectedText(''); markDirty(false);
    setSavePhase('idle'); setDraftSavedAt('');
    historyGeneration.current++; setVersions([]); setShowVersions(false); setViewedVersion(null); setVersionsBusy(false); setFocusedRegion('');
  }
  function guardDiscard() {
    if (!dirtyRef.current) return true;
    if (!window.confirm('当前题目有尚未保存的修改。放弃这些修改并继续吗？')) return false;
    const current = overview.problems.find(item => item.id === selectedRef.current);
    if (current) loadProblem(current);
    else { draftRef.current = baseline.current ? clone(baseline.current) : null; setDraft(draftRef.current); markDirty(false); }
    return true;
  }
  function edit(update: (content: AnswerContent) => AnswerContent) {
    const current = draftRef.current;
    if (!current) return;
    const next = update(current);
    draftRef.current = next;
    setDraft(next);
    setSavePhase('idle');
    markDirty(JSON.stringify(next) !== JSON.stringify(baseline.current));
    setNotice('');
  }
  async function refresh(force = false) {
    if (busyRef.current && !force) return;
    const generation = ++refreshGeneration.current;
    const data: AnswerOverview = await request();
    if (!mounted.current || generation !== refreshGeneration.current) return;
    setOverview(data);
    if (!loaded.current) {
      loaded.current = true;
      const latestProblem = data.problems.find(hasAnswerContent) || data.problems[0];
      const initialProblem = latestProblem && documentProblemsInOrder(data, latestProblem.documentId)[0];
      if (initialProblem) {
        const item = initialProblem, content = contentOf(item);
        selectedRef.current = item.id; setProblemId(item.id); setDocumentId(item.documentId); draftRef.current = content; setDraft(content); baseline.current = clone(content); setDraftVersion(item.version); setDraftStatus(item.reviewStatus); setKnowledgeText(content.knowledgePoints.join('，')); setExpectedText(content.expectedSubquestionLabels.join('，'));
        setDraftSavedAt(item.updatedAt);
        const source = data.documents.find(entry => entry.id === item.documentId);
        setPageId(firstSourceRegion(content, source?.pages || [])?.pageId || source?.pages[0]?.id || '');
      } else if (data.documents[0]) { setDocumentId(data.documents[0].id); setPageId(data.documents[0].pages[0]?.id || ''); }
    }
  }
  useEffect(() => {
    mounted.current = true;
    void refresh().catch(error => { if (mounted.current) setError(error.message); });
    const timer = setInterval(() => void refresh().catch(error => { if (mounted.current) setError(error.message); }), 2500);
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirtyRef.current || uploadingRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    return () => { mounted.current = false; refreshGeneration.current++; historyGeneration.current++; clearInterval(timer); window.removeEventListener('beforeunload', beforeUnload); dirtyCallback.current?.(false); };
  }, []);
  useEffect(() => { if (sourcePage && pageId !== sourcePage.id) setPageId(sourcePage.id); }, [sourcePage?.id, pageId]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!viewer.current) return;
      const region = draftRef.current && firstSourceRegion(draftRef.current, document?.pages || []);
      const sheet = viewer.current.querySelector<HTMLElement>('.answer-original-sheet');
      viewer.current.scrollTop = Math.max(0, (sheet?.clientHeight || 0) * (region?.y || 0) - 35);
    });
    return () => cancelAnimationFrame(frame);
  }, [problemId, documentId]);

  const filtered = useMemo(() => {
    const matches = createKeywordMatcher(search);
    return overview.problems.filter(item => (filter === 'all' || item.reviewStatus === filter) && (documentFilter === 'all' || item.documentId === documentFilter) && matches([item.title, item.commonStem, item.source, item.questionNumber, ...item.knowledgePoints, ...item.subquestions.map(subquestion => subquestion.prompt)]));
  }, [overview.problems, search, filter, documentFilter]);
  const pages = Math.max(1, Math.ceil(filtered.length / cardsPerPage)), currentListPage = Math.min(listPage, pages);
  const visibleProblems = filtered.slice((currentListPage - 1) * cardsPerPage, currentListPage * cardsPerPage);
  useEffect(() => { setListPage(current => Math.min(current, pages)); }, [pages]);
  const readyDocuments = overview.documents.filter(item => item.status === 'ready');
  const selectedVersion = versions.find(item => item.version === viewedVersion);

  async function mutate(action: string, id?: string, extra?: object) {
    if (busyRef.current) return;
    const savingProblem = action === 'saveProblem';
    let saveCommitted = false;
    if (savingProblem) setSavePhase('saving');
    busyRef.current = true; refreshGeneration.current++; setBusy(true); setError(''); setNotice('');
    try {
      const data = await post({ action, ...(id ? { id } : {}), ...extra });
      refreshGeneration.current++;
      if (action === 'reRecognize' && data.document) setRecognitionSubmission({ documentId: data.document.id, attempt: data.document.attempt, previousProblemIds: overview.problems.filter(item => item.documentId === data.document.id).map(item => item.id) });
      if (data.document) setOverview(current => ({ ...current, documents: current.documents.map(item => item.id === data.document.id ? data.document : item) }));
      if (data.documents && data.problems && data.queue) setOverview(data);
      if (data.problem) {
        const item: AnswerProblem = data.problem;
        if (savingProblem) saveCommitted = true;
        setOverview(current => ({ ...current, problems: current.problems.some(entry => entry.id === item.id) ? current.problems.map(entry => entry.id === item.id ? item : entry) : [item, ...current.problems] }));
        if (selectedRef.current === item.id || action === 'addProblem') loadProblem(item);
        if (action === 'addProblem') openReview();
        setNotice(item.reviewStatus === 'verified' ? '已保存并确认，参考答案可重复使用。' : '草稿已保存，未确认的内容仍可继续校对。');
      }
      if (action === 'deleteProblem' && selectedRef.current === id) clearProblem();
      if (action === 'deleteDocument') {
        if (documentId === id) { clearProblem(); setDocumentId(''); setPageId(''); }
        if (documentFilter === id) { setDocumentFilter('all'); setListPage(1); }
      }
      await refresh(true);
      if (action === 'recognize' || action === 'retry' || action === 'reRecognize') {
        const single = data.document?.executionMode === 'single';
        setNotice(`${single ? '已提交单题优先识别，无需启动批量队列。' : '已加入批量识别队列。'}${action === 'reRecognize' ? '采用当前模型，已有题目及人工校对会保留，新结果另存为待核对草稿。' : ''}${overview.queue.paused ? single ? '批量队列保持暂停，单题独立运行；模型请求满额时优先等待空位。' : '队列已暂停，点击“继续识别”后开始。' : ''}`);
      }
      if (action === 'changeQueuedModel' && data.modelChange) {
        const { updatedCount, queuedCount, runningCount } = data.modelChange;
        const target = `${providerDisplayName(provider)} · ${model} · ${providerEffortName(provider, effort)}`;
        setNotice(`${!queuedCount ? '提交时已无批量等待任务，无需切换' : updatedCount ? `已将 ${updatedCount} 份批量等待任务改用 ${target}` : `批量等待任务无需修改，已匹配 ${target}`}。切换时仍有 ${queuedCount} 份批量等待任务${runningCount ? `，${runningCount} 份批量正在识别的任务继续使用原参数` : ''}。单题优先任务保留各自参数，原队列顺序和每份识别说明保留。${data.queue?.paused ? '队列已暂停，点击“继续识别”后开始。' : ''}`);
      }
      if (action === 'cancelAll' && data.stopAll) {
        const { cancelledQueuedCount, cancelledRunningCount } = data.stopAll;
        setNotice(`已停止老师答案库识别：取消 ${cancelledQueuedCount} 份等待任务，中断 ${cancelledRunningCount} 份正在识别的任务。原稿、已完成答案及校对历史保留。批量队列已暂停；可直接重试单题，或重新提交批量任务后点击“继续识别”。`);
      }
    } catch (error) {
      if (savingProblem && !saveCommitted) setSavePhase('failed');
      const message = error instanceof Error ? error.message : '答案库操作失败';
      setError(savingProblem && saveCommitted ? `题目已保存，列表刷新失败：${message}` : message);
    }
    finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  }
  async function upload(files: File[]) {
    if (!files.length || busyRef.current) return;
    if (grouped && files.some(file => /\.pdf$/i.test(file.name) || file.type === 'application/pdf')) { setError('合并连续照片只支持图片。请取消勾选，逐份导入 PDF。'); return; }
    busyRef.current = true; uploadingRef.current = true; dirtyCallback.current?.(true); refreshGeneration.current++; setBusy(true); setUploading(true); setError(''); setNotice('');
    const failures: string[] = []; let imported = 0, duplicate = 0;
    const groups = grouped ? [files] : files.map(file => [file]);
    try {
      for (let index = 0; index < groups.length; index++) {
        const selected = groups[index];
        setUploadMessage(`正在导入 ${index + 1} / ${groups.length}：${selected[0].name}${selected.length > 1 ? ` 等 ${selected.length} 张照片` : ''}`);
        const form = new FormData(); selected.forEach(file => form.append('files', file)); form.append('grouped', grouped ? '1' : '0');
        try {
          const data = await request({ method: 'POST', body: form });
          if (data.duplicate) duplicate++; else imported++;
          const item: AnswerDocument = data.document;
          setOverview(current => ({ ...current, documents: current.documents.some(entry => entry.id === item.id) ? current.documents.map(entry => entry.id === item.id ? item : entry) : [item, ...current.documents] }));
          if (!documentId && !dirtyRef.current) { setDocumentId(item.id); setPageId(item.pages[0]?.id || ''); }
        } catch (error) { failures.push(`${selected[0].name}：${error instanceof Error ? error.message : '导入失败'}`); }
      }
      await refresh(true);
      setNotice(`导入完成：新增 ${imported} 份，已存在 ${duplicate} 份${failures.length ? `，失败 ${failures.length} 份` : ''}。尚未调用 AI，请选择开始识别。`);
      if (failures.length) setError(failures.join('\n'));
    } catch (error) { setError(error instanceof Error ? error.message : '读取答案库失败'); }
    finally { busyRef.current = false; uploadingRef.current = false; if (mounted.current) { dirtyCallback.current?.(dirtyRef.current); setBusy(false); setUploading(false); setUploadMessage(''); } }
  }
  async function recognizeAll() {
    if (busyRef.current || !ready || !model || !readyDocuments.length) return;
    busyRef.current = true; refreshGeneration.current++; setBusy(true); setError(''); setNotice('');
    let submitted = 0; const failures: string[] = [];
    try {
      for (const item of readyDocuments) {
        try { await post({ action: 'recognize', id: item.id, provider, model, effort, note: recognitionNote }); submitted++; }
        catch (error) { failures.push(`${item.name}：${error instanceof Error ? error.message : '提交失败'}`); }
      }
      await refresh(true); setNotice(`已提交 ${submitted} 份答案材料到识别队列。${overview.queue.paused ? '队列已暂停，点击继续识别后开始。' : ''}`);
      if (failures.length) setError(failures.join('\n'));
    } catch (error) { setError(error instanceof Error ? error.message : '读取答案库失败'); }
    finally { busyRef.current = false; setBusy(false); }
  }
  function chooseDocument(id: string) {
    if (busyRef.current) return;
    const item = overview.documents.find(entry => entry.id === id);
    const candidates = documentProblemsInOrder(overview, id);
    const current = candidates.find(entry => entry.id === selectedRef.current);
    const first = current || candidates[0];
    if (first?.id === selectedRef.current || (!first && id === documentId)) { setDocumentQuestionPage(Math.floor(Math.max(0, first ? candidates.indexOf(first) : 0) / cardsPerPage) + 1); openReview(); return; }
    if (!guardDiscard()) return;
    if (first) loadProblem(first);
    else { clearProblem(); setDocumentId(id); setPageId(item?.pages[0]?.id || ''); }
    setError(''); setNotice(''); openReview();
  }
  function chooseProblem(item: AnswerProblem) {
    if (busyRef.current) return;
    if (item.id !== selectedRef.current) {
      if (!guardDiscard()) return;
      loadProblem(item); setError(''); setNotice('');
    }
    const index = documentProblemsInOrder(overview, item.documentId).findIndex(entry => entry.id === item.id);
    setDocumentQuestionPage(Math.floor(Math.max(0, index) / cardsPerPage) + 1);
    openReview();
  }
  function organizeProblem(item: AnswerDocument) {
    if (busyRef.current) return;
    const candidates = documentProblemsInOrder(overview, item.id);
    const current = candidates.find(entry => entry.id === selectedRef.current);
    const existing = current || candidates[0];
    if (existing) chooseProblem(existing); else addProblem(item);
  }
  function stopAllRecognition() {
    if (busyRef.current || !overview.queue.running && !overview.queue.queued) return;
    if (!window.confirm(`停止老师答案库的全部识别？\n当前有 ${overview.queue.queued} 份等待、${overview.queue.running} 份正在识别。\n将取消等待任务并中断正在识别的任务，队列转为暂停。\n原稿、已完成答案及校对记录保留，其他模块继续运行。之后可手动重试。`)) return;
    void mutate('cancelAll');
  }
  function deleteDocument(item: AnswerDocument) {
    if (busyRef.current) return;
    const unsaved = documentId === item.id && dirtyRef.current ? '\n当前题目尚未保存的修改也会丢弃。' : '';
    if (!window.confirm(`删除「${item.name}」？\n将同时删除这份材料的原文件、页面、${item.problemCount} 道答案及校对历史。正在识别的任务会停止。${unsaved}\n此操作无法撤销。`)) return;
    void mutate('deleteDocument', item.id);
  }
  function deleteProblem(item: AnswerProblem) {
    if (busyRef.current) return;
    const unsaved = selectedRef.current === item.id && dirtyRef.current ? '\n这道题尚未保存的修改也会丢弃。' : '';
    if (!window.confirm(`删除「${item.title || '未命名题目'}」及其校对历史？\n原始答案材料会保留。${unsaved}\n此操作无法撤销。`)) return;
    void mutate('deleteProblem', item.id);
  }
  function addProblem(item: AnswerDocument) {
    if (busyRef.current || ['queued', 'running'].includes(item.status) || !guardDiscard()) return;
    const content: AnswerContent = { title: '手动整理题目', source: item.name, questionNumber: '', grade: '', commonStem: '', sharedSolution: '', diagramNotes: '', subquestions: [], expectedSubquestionLabels: [], knowledgePoints: [], warnings: [], regions: item.pages[0] ? [{ id: crypto.randomUUID(), pageId: item.pages[0].id, kind: 'stem', subquestionId: '', x: 0, y: 0, w: 1, h: 1 }] : [] };
    void mutate('addProblem', item.id, { content });
  }
  function addSubquestion() {
    edit(content => {
      let ordinal = 1;
      while (content.subquestions.some(item => item.label === `(${ordinal})`)) ordinal++;
      return { ...content, subquestions: [...content.subquestions, { id: crypto.randomUUID(), label: `(${ordinal})`, prompt: '', answer: '', solution: '' }] };
    });
  }
  async function showHistory() {
    if (!problemId || versionsBusy) return;
    const id = problemId, generation = ++historyGeneration.current;
    setShowVersions(true); setVersionsBusy(true); setError('');
    try {
      const data = await request(undefined, `?versions=${encodeURIComponent(id)}`);
      if (mounted.current && selectedRef.current === id && historyGeneration.current === generation) { setVersions(data.versions); setViewedVersion(data.versions[0]?.version || null); }
    } catch (error) { if (selectedRef.current === id) setError(error instanceof Error ? error.message : '读取历史失败'); }
    finally { if (mounted.current && selectedRef.current === id && historyGeneration.current === generation) setVersionsBusy(false); }
  }
  function locate(region: AnswerRegion) {
    setPageId(region.pageId); setShowRegions(true); setFocusedRegion(region.id);
    requestAnimationFrame(() => { if (viewer.current) { const sheet = viewer.current.querySelector<HTMLElement>('.answer-original-sheet'); viewer.current.scrollTop = Math.max(0, (sheet?.clientHeight || 0) * region.y - 35); } });
  }
  function updateRegion(id: string, update: Partial<AnswerRegion>) { edit(content => ({ ...content, regions: content.regions.map(region => region.id === id ? { ...region, ...update } : region) })); }

  return <section className="answer-library">
    <div className="answer-heading"><div><h1>老师答案库</h1><p className="muted">答案材料一次入库，保留题干、图形与解答；校对后可重复使用。</p></div><button disabled={busy} onClick={() => { if (guardDiscard()) onConfigure(); }}>模型设置</button></div>
    <p className="answer-current-model"><strong>当前选择</strong><span>{providerDisplayName(provider)} · {model || '未就绪'}{effort ? ` · ${providerEffortName(provider,effort)}` : ''}</span><small>用于新提交或重新识别；已排队任务的实际参数见各材料卡片。</small></p>
    <div className="answer-intake" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void upload(Array.from(event.dataTransfer.files)); }}>
      <div><strong>批量导入老师答案</strong><p>PDF 自动转为页面，图片保留原稿。导入和本地校对可在识别过程中继续进行。</p><small>PDF / JPG / PNG / WebP · PDF 每份最多 20 页、50MB · 图片每张最多 20MB</small></div>
      <button className="primary" disabled={busy} onClick={() => inputRef.current?.click()}>{uploading ? '正在导入…' : '选择 PDF / 图片'}</button>
      <input ref={inputRef} hidden type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp" aria-label="导入老师答案文件" onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ''; void upload(files); }} />
      <label className="answer-group-option"><input type="checkbox" checked={grouped} disabled={busy} onChange={event => setGrouped(event.target.checked)} />将连续照片按选择顺序合为一份答案材料<span>每份 PDF 始终独立；来自不同题目的照片请保持未勾选。</span></label>
    </div>
    {uploadMessage && <p className="notice" role="status">{uploadMessage}</p>}
    {error && <p className="alert answer-feedback" role="alert">{error}</p>}
    {notice && <p className="success" role="status">{notice}</p>}
    <div className="answer-queue-bar"><div><strong>{overview.queue.paused ? '批量识别队列已暂停' : '答案识别队列'}</strong><span>批量：识别 {batchRunning} 份 · 等待 {batchQueued} 份　单题优先：识别 {singleRunning} 份 · 等待 {singleQueued} 份　待识别 {readyDocuments.length} 份</span></div><div className="answer-actions"><button disabled={busy} onClick={() => void mutate(overview.queue.paused ? 'resume' : 'pause')}>{overview.queue.paused ? '继续识别' : '暂停队列'}</button><button className="answer-danger" disabled={busy || !overview.queue.running && !overview.queue.queued} onClick={stopAllRecognition}>停止全部识别</button><button disabled={busy || !ready || !model || !effort || !batchQueued} onClick={() => void mutate('changeQueuedModel', undefined, { provider, model, effort })}>将等待任务改用当前模型</button><button className="primary" disabled={busy || !ready || !model || !readyDocuments.length} onClick={() => void recognizeAll()}>识别全部待处理材料</button></div></div>
    <p className="answer-help">单份材料的识别、重试及重新识别走单题优先通道，批量队列暂停时也能运行。批量切换只修改仍在等待的批量任务；暂停让当前批量任务完成。“停止全部识别”取消本答案库两条通道的等待和正在识别任务，保留原稿与校对记录。所有模块最多同时两次模型请求，满额时单题优先等待空位。</p>
    {!ready && <p className="notice">AI 尚未连接。可以先导入或校对答案，识别前请在模型设置中登录或配置通道。</p>}
    <label className="answer-note">识别说明 <span>可选，适用于后续新提交的材料</span><textarea value={recognitionNote} maxLength={3000} rows={2} onChange={event => setRecognitionNote(event.target.value)} placeholder="例如：PDF 内有两道题，请分别保留全部小问与解答。" /></label>
    {!!overview.documents.length && <section className="answer-documents" aria-label="答案材料"><div className="answer-material-heading"><h2>已导入材料 <span>{overview.documents.length} 份{materialStatus !== 'all' ? ` · 筛选 ${filteredDocuments.length} 份` : ''}</span></h2><label>识别状态<select aria-label="筛选材料识别状态" disabled={busy} value={materialStatus} onChange={event => { setMaterialStatus(event.target.value); setMaterialListPage(1); }}><option value="all">全部状态</option><option value="review">识别完成</option><option value="failed">识别失败</option><option value="processing">识别中（含等待）</option><option value="ready">待识别</option><option value="cancelled">已停止</option></select></label></div><div className="answer-document-grid">{visibleDocuments.map(item => <article className={`answer-document ${documentId === item.id ? 'selected' : ''}`} key={item.id}>
      <button className="answer-document-select" disabled={busy} onClick={() => chooseDocument(item.id)}><strong title={item.name}>{item.name}</strong><span>{item.pages.length} 页 · {documentCounts.get(item.id)?.questions || 0} 道题{documentCounts.get(item.id)?.blank ? ` · ${documentCounts.get(item.id)?.blank} 份空白草稿` : ''}</span></button>
      {item.status === 'review' ? <button className={`answer-document-status ${item.status}`} disabled={busy} onClick={() => chooseDocument(item.id)} aria-label={`查看已识别题目 ${item.name}`}>{statusNames[item.status]}</button> : <span className={`answer-document-status ${item.status}`}>{statusNames[item.status]}</span>}
      <div className="answer-document-model" aria-label="任务模型参数">{item.provider && item.model ? <><span>{item.executionMode === 'single' ? '单题优先' : '批量队列'} · {item.status === 'queued' ? '排队参数' : item.status === 'running' ? '本次识别' : item.status === 'cancelled' ? '停止时参数' : '最近一次识别'}</span><strong>{providerDisplayName(item.provider)}</strong><span>{item.model}{item.effort ? ` · ${providerEffortName(item.provider, item.effort)}` : ''}</span></> : <span>{item.status === 'ready' ? '尚未提交识别，将采用上方当前选择。' : '本地手动整理，尚无 AI 识别记录。'}</span>}</div>
      <p>{item.message || (item.status === 'ready' ? '原稿已保存在本机，等待开始识别。' : '')}</p>
      <div className="answer-document-actions">
        {item.status === 'ready' && <button disabled={busy || !ready || !model} onClick={() => void mutate('recognize', item.id, { provider, model, effort, note: recognitionNote, executionMode: 'single' })}>开始识别</button>}
        {item.status === 'review' && <button disabled={busy || !ready || !model} onClick={() => void mutate('reRecognize', item.id, { provider, model, effort, note: recognitionNote, executionMode: 'single' })}>重新识别</button>}
        {['failed', 'cancelled'].includes(item.status) && <><button disabled={busy} onClick={() => void mutate('retry', item.id, { executionMode: 'single' })}>重试识别</button><button disabled={busy || !ready || !model} onClick={() => void mutate('reRecognize', item.id, { provider, model, effort, note: recognitionNote, executionMode: 'single' })}>用当前模型重新识别</button></>}
        {['queued', 'running'].includes(item.status) && <button className="answer-danger" disabled={busy} onClick={() => void mutate('cancel', item.id)}>停止</button>}
        <button disabled={busy || (!item.problemCount && ['queued', 'running'].includes(item.status))} onClick={() => organizeProblem(item)}>手动整理题目</button>
        <button className="answer-danger" disabled={busy} onClick={() => deleteDocument(item)} aria-label={`删除答案材料 ${item.name}`}>删除材料</button>
      </div>
    </article>)}</div>{!filteredDocuments.length && <div className="answer-list-empty">没有符合此识别状态的材料。</div>}{filteredDocuments.length > cardsPerPage && <div className="answer-pagination answer-document-pagination"><button disabled={busy || currentMaterialPage === 1} onClick={() => setMaterialListPage(currentMaterialPage - 1)}>上一页</button><span>第 {currentMaterialPage} / {materialPages} 页 · 每页 {cardsPerPage} 份 · 共 {filteredDocuments.length} 份</span><button disabled={busy || currentMaterialPage === materialPages} onClick={() => setMaterialListPage(currentMaterialPage + 1)}>下一页</button></div>}</section>}
    <section className="answer-problems" aria-label="题目答案列表"><div className="answer-section-heading"><h2>题目答案 <span>{filtered.length} 道</span></h2><span>{overview.problems.filter(item => item.reviewStatus === 'verified').length} 道已核对</span></div>
      <div className="answer-list-controls"><input aria-label="搜索答案题目" placeholder="多个关键词可用空格分隔，如：2023 静安 25" value={search} onChange={event => { if (guardDiscard()) { setSearch(event.target.value); setListPage(1); } }} /><select aria-label="筛选校对状态" value={filter} onChange={event => { if (guardDiscard()) { setFilter(event.target.value); setListPage(1); } }}><option value="all">全部状态</option><option value="draft">待核对</option><option value="verified">已核对</option></select><select aria-label="筛选答案材料" value={documentFilter} onChange={event => { if (guardDiscard()) { setDocumentFilter(event.target.value); setListPage(1); } }}><option value="all">全部材料</option>{overview.documents.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
      <div className="answer-problem-grid">{visibleProblems.map(item => <article className={`answer-problem-card ${problemId === item.id ? 'selected' : ''}`} key={item.id}><button disabled={busy} className="answer-problem-select" onClick={() => chooseProblem(item)}><strong>{item.title || '未命名题目'}</strong><span>{[item.source, item.questionNumber && `第 ${item.questionNumber} 题`].filter(Boolean).join(' · ') || overview.documents.find(document => document.id === item.documentId)?.name}</span><small>{!hasAnswerContent(item) ? '空白草稿' : item.reviewStatus === 'verified' ? '已核对' : '待核对'} · 版本 {item.version} · {item.subquestions.length} 个小问{item.duplicateIds.length ? ' · 可能重复' : ''}</small></button><button className="answer-card-delete" disabled={busy} aria-label={`删除答案题目 ${item.title || '未命名题目'}`} title="删除题目答案" onClick={() => deleteProblem(item)}>×</button></article>)}</div>
      {!filtered.length && <div className="answer-list-empty">{overview.problems.length ? '没有符合筛选条件的题目。' : '导入答案材料并开始识别后，题目会出现在这里。'}</div>}
      {filtered.length > cardsPerPage && <div className="answer-pagination"><button disabled={busy || currentListPage === 1} onClick={() => { if (guardDiscard()) setListPage(currentListPage - 1); }}>上一页</button><span>第 {currentListPage} / {pages} 页 · 每页 {cardsPerPage} 题</span><button disabled={busy || currentListPage === pages} onClick={() => { if (guardDiscard()) setListPage(currentListPage + 1); }}>下一页</button></div>}
    </section>
    {document && <section className="answer-review" aria-label="答案对照校对" ref={reviewRef} tabIndex={-1}>
      <div className="answer-review-navigation"><strong>题目确认与手动整理</strong><div className="answer-actions"><button disabled={busy || ['queued', 'running'].includes(document.status)} onClick={() => addProblem(document)}>新增空白题目</button><button disabled={busy} onClick={() => window.document.querySelector('.answer-documents')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' })}>返回答案材料</button></div></div>
      {!!documentProblems.length && <nav className="answer-document-problems" aria-label="本材料题目">
        <div className="answer-document-problems-heading"><div><strong>本材料题目</strong><span>{documentCounts.get(document.id)?.questions || 0} 道题{documentCounts.get(document.id)?.blank ? ` · ${documentCounts.get(document.id)?.blank} 份空白草稿` : ''}{documentProblemIndex >= 0 ? ` · 当前第 ${documentProblemIndex + 1} / ${documentProblems.length} ${documentCounts.get(document.id)?.blank ? '项' : '题'}` : ''}</span><p>{document.name}</p></div><div className="answer-actions"><button disabled={busy || documentProblemIndex <= 0} onClick={() => chooseProblem(documentProblems[documentProblemIndex - 1])}>上一题</button><button disabled={busy || documentProblemIndex < 0 || documentProblemIndex >= documentProblems.length - 1} onClick={() => chooseProblem(documentProblems[documentProblemIndex + 1])}>下一题</button></div></div>
        <div className="answer-document-question-list">{visibleDocumentProblems.map((item, localIndex) => { const index = (currentDocumentQuestionPage - 1) * cardsPerPage + localIndex; return <button key={item.id} disabled={busy} className={`answer-document-question ${item.id === problemId ? 'selected' : ''}`} aria-pressed={item.id === problemId} aria-label={`查看本材料第 ${index + 1} 题 ${item.title || '未命名题目'}`} onClick={() => chooseProblem(item)}>
          <span className="answer-document-question-number">{hasAnswerContent(item) ? `第 ${index + 1} 题` : '空白草稿'}{newRecognitionProblems.some(problem => problem.id === item.id) ? ' · 本次新结果' : ''}</span><strong>{item.title || '未命名题目'}</strong><span>{[item.source, item.questionNumber && `原卷第 ${item.questionNumber} 题`].filter(Boolean).join(' · ')}</span><small>{sourcePageSummary(item, document.pages)} · {item.reviewStatus === 'verified' ? '已核对' : '待核对'} · 版本 {item.version}</small>
        </button>; })}</div>
        {documentProblems.length > cardsPerPage && <div className="answer-pagination answer-document-question-pagination"><button disabled={busy || currentDocumentQuestionPage === 1} onClick={() => setDocumentQuestionPage(currentDocumentQuestionPage - 1)}>上一页</button><span>第 {currentDocumentQuestionPage} / {documentQuestionPages} 页 · 每页 {cardsPerPage} 题 · 共 {documentProblems.length} 项</span><button disabled={busy || currentDocumentQuestionPage === documentQuestionPages} onClick={() => setDocumentQuestionPage(currentDocumentQuestionPage + 1)}>下一页</button></div>}
      </nav>}
      <div className="answer-review-heading">
        <div><h2>{draft?.title || document.name}</h2><p>{draft ? `版本 ${draftVersion} · ${draftStatus === 'verified' ? '已核对' : '待核对'}${dirty ? ' · 有未保存修改' : ''}` : '原始答案材料'}</p></div>
        <div className="answer-review-controls">
          {draft && <div className={`answer-save-status ${saveState}`} role="status" aria-live="polite" aria-atomic="true"><strong>{saveText}</strong>{saveState === 'saved' && savedDate && <time dateTime={draftSavedAt} title={`最后保存：${savedDate.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`}>{savedDate.toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</time>}</div>}
          <div className="answer-actions">
            <button className="answer-editor-rerun" disabled={busy || !ready || !model || !effort || !['review', 'failed', 'cancelled'].includes(document.status)} onClick={() => void mutate('reRecognize', document.id, { provider, model, effort, note: recognitionNote, executionMode: 'single' })}>用当前模型重新识别</button>
            {draft && <><button disabled={busy || versionsBusy} onClick={() => void showHistory()}>校对历史</button><button disabled={busy} onClick={() => void mutate('saveProblem', problemId, { version: draftVersion, content: draft, reviewStatus: 'draft' })}>保存草稿</button><button className="primary" disabled={busy || completeness.blocking || invalidRegions || invalidLabels || hasConflict} onClick={() => void mutate('saveProblem', problemId, { version: draftVersion, content: draft, reviewStatus: 'verified' })}>保存并确认已核对</button></>}
          </div>
        </div>
      </div>
      <div className="answer-review-recognition" aria-live="polite">
        <p>重新识别使用：{providerDisplayName(provider)} · {model || '尚未选择模型'} · {providerEffortName(provider, effort)}</p>
        <p className="muted">重新读取本材料全部 {document.pages.length} 页，提取其中的全部题目。原有答案和校对历史保留，新结果另存为待核对草稿。</p>
        {recognitionActive && <div className="answer-recognition-feedback"><strong>{document.executionMode === 'single' ? '单题优先' : '批量队列'} · {statusNames[document.status]} · {providerDisplayName(document.provider)} · {document.model} · {providerEffortName(document.provider, document.effort)}</strong><span>{document.message}</span><button className="answer-danger" disabled={busy} onClick={() => void mutate('cancel', document.id)}>停止本次识别</button></div>}
        {currentSubmission && ['failed', 'cancelled'].includes(document.status) && <p className="answer-recognition-failure">{statusNames[document.status]}：{document.message}。原有题目保留，可再次重新识别。</p>}
        {!!newRecognitionProblems.length && <div className="answer-recognition-feedback"><strong>本次重新识别完成 · 新增 {newRecognitionProblems.length} 道待核对草稿</strong><button disabled={busy} onClick={() => chooseProblem(newRecognitionProblems[0])}>查看本次新结果（{newRecognitionProblems.length}道）</button><span>当前编辑保留，打开新结果后请核对并保存确认。</span></div>}
      </div>
      <div className="answer-review-layout"><aside className="answer-original"><header><label>原稿页面<select aria-label="选择答案原稿页" value={sourcePage?.id || ''} onChange={event => { setPageId(event.target.value); setFocusedRegion(''); }}>{document.pages.map(page => <option key={page.id} value={page.id}>第 {page.pageNumber} 页 / {document.pages.length}</option>)}</select></label><div className="answer-view-controls"><label><input type="checkbox" checked={showRegions} onChange={event => setShowRegions(event.target.checked)} />区域标注</label><button aria-label="缩小答案原稿" disabled={zoom <= 100} onClick={() => setZoom(Math.max(100, zoom - 25))}>−</button><span>{zoom}%</span><button aria-label="放大答案原稿" disabled={zoom >= 250} onClick={() => setZoom(Math.min(250, zoom + 25))}>＋</button></div></header>
        <div className="answer-original-viewport" ref={viewer} tabIndex={0}>{sourcePage && <AnswerOriginalPage key={sourcePage.id} page={sourcePage} documentName={document.name} zoom={zoom} regions={showRegions ? draft?.regions.filter(region => region.pageId === sourcePage.id) || [] : []} subquestions={draft?.subquestions || []} focusedRegion={focusedRegion} onFocusRegion={setFocusedRegion} />}</div>
        <div className="answer-original-links">{document.originals.map(original => <a key={original.id} href={`${endpoint}?original=${encodeURIComponent(original.id)}`} target="_blank" rel="noopener noreferrer">查看原文件：{original.name}</a>)}</div><p className="answer-help">原文件始终保留。区域坐标和文字修改仅影响本题结构化答案。</p>
      </aside>
      <div className="answer-editor">{draft ? <>
        {hasConflict && <div className="alert">这道题已有新的已存版本（版本 {problem?.version}）。当前修改仍保留，保存前请查看校对历史。<button disabled={busy} onClick={() => { if (guardDiscard() && problem) loadProblem(problem); }}>重新载入已保存版本</button></div>}
        {!!problem?.duplicateIds.length && <div className="notice">此题与答案库中 {problem.duplicateIds.length} 道题可能重复。请核对原题条件，系统不会自动合并。<div className="answer-duplicate-links">{problem.duplicateIds.map(id => { const item = overview.problems.find(entry => entry.id === id); return item && <button disabled={busy} key={id} onClick={() => chooseProblem(item)}>查看：{item.title || '未命名题目'}</button>; })}</div></div>}
        <fieldset disabled={busy && !uploading} className="answer-editor-fields"><div className="answer-meta-fields"><label className="wide">题目名称<input value={draft.title} maxLength={200} onChange={event => edit(content => ({ ...content, title: event.target.value }))} /></label><label>来源<input value={draft.source} maxLength={1000} onChange={event => edit(content => ({ ...content, source: event.target.value }))} /></label><label>原卷题号<input value={draft.questionNumber} maxLength={80} onChange={event => edit(content => ({ ...content, questionNumber: event.target.value }))} /></label><label>年级<input value={draft.grade} maxLength={80} placeholder="例如：九年级" onChange={event => edit(content => ({ ...content, grade: event.target.value }))} /></label><label>知识点<input value={knowledgeText} onChange={event => { setKnowledgeText(event.target.value); edit(content => ({ ...content, knowledgePoints: listText(event.target.value) })); }} placeholder="多个知识点用逗号分隔" /></label></div>
        <label>共用题干<textarea aria-label="共用题干" value={draft.commonStem} maxLength={50000} rows={5} onChange={event => edit(content => ({ ...content, commonStem: event.target.value }))} /></label>
        <div className="answer-subquestions-heading"><h3>小问与参考解答</h3><button disabled={draft.subquestions.length >= 100} onClick={addSubquestion}>＋ 添加小问</button></div>
        {draft.subquestions.map((subquestion, index) => <section className="answer-subquestion" key={subquestion.id}><header><label>小问标记<input aria-label={`第 ${index + 1} 个小问标记`} value={subquestion.label} maxLength={80} onChange={event => edit(content => ({ ...content, subquestions: content.subquestions.map(item => item.id === subquestion.id ? { ...item, label: event.target.value } : item) }))} /></label><button className="answer-danger" aria-label={`移除小问 ${subquestion.label || index + 1}`} onClick={() => { if (window.confirm('移除此小问？相关原稿区域会保留为整题区域，独立观察的小问标记仍需核对。修改保存前可通过放弃修改恢复。')) edit(content => ({ ...content, subquestions: content.subquestions.filter(item => item.id !== subquestion.id), regions: content.regions.map(region => region.subquestionId === subquestion.id ? { ...region, subquestionId: '' } : region) })); }}>移除小问</button></header>{(['prompt', 'answer', 'solution'] as const).map(key => <label key={key}>{key === 'prompt' ? '题问' : key === 'answer' ? '参考答案' : '解答过程'}<textarea value={subquestion[key]} rows={key === 'solution' ? 4 : 2} maxLength={key === 'prompt' ? 30000 : key === 'answer' ? 20000 : 50000} onChange={event => edit(content => ({ ...content, subquestions: content.subquestions.map(item => item.id === subquestion.id ? { ...item, [key]: event.target.value } : item) }))} /></label>)}</section>)}
        <label>共用解答过程<textarea value={draft.sharedSolution} maxLength={50000} rows={4} onChange={event => edit(content => ({ ...content, sharedSolution: event.target.value }))} /></label><label>图形说明<textarea value={draft.diagramNotes} maxLength={10000} rows={2} onChange={event => edit(content => ({ ...content, diagramNotes: event.target.value }))} /></label><label>原稿中独立观察到的小问标记<input value={expectedText} onChange={event => { setExpectedText(event.target.value); edit(content => ({ ...content, expectedSubquestionLabels: listText(event.target.value) })); }} placeholder="例如：(1)，(2)" /><small>用于检查小问是否遗漏。更改前请对照原稿，不能通过删除标记掩盖遗漏。</small></label>
        <section className="answer-warning-editor"><div className="answer-subquestions-heading"><h3>待核对事项</h3><button disabled={draft.warnings.length >= 200} onClick={() => edit(content => ({ ...content, warnings: [...content.warnings, '请填写需要核对的内容'] }))}>＋ 添加事项</button></div>{draft.warnings.map((warning, index) => <div className="answer-warning-row" key={index}><textarea aria-label={`待核对事项 ${index + 1}`} rows={2} maxLength={2000} value={warning} onChange={event => edit(content => ({ ...content, warnings: content.warnings.map((item, position) => position === index ? event.target.value : item) }))} /><button onClick={() => edit(content => ({ ...content, warnings: content.warnings.filter((_, position) => position !== index) }))}>已核实，移除此项</button></div>)}{!draft.warnings.length && <p className="muted">没有待核对事项。确认前仍请检查公式、图形和每个小问。</p>}</section>
        <details className="answer-region-editor" open={!!focusedRegion}><summary>原稿区域 · {draft.regions.length} 个</summary><p className="answer-help">坐标以页面左上角为起点，单位为百分比。区域保留与原稿的关联，可点击定位。</p><button disabled={!sourcePage || draft.regions.length >= 400} onClick={() => { if (!sourcePage) return; const id = crypto.randomUUID(); edit(content => ({ ...content, regions: [...content.regions, { id, pageId: sourcePage.id, kind: 'stem', subquestionId: '', x: 0.05, y: 0.05, w: 0.9, h: 0.15 }] })); setFocusedRegion(id); }}>＋ 添加当前页区域</button>{draft.regions.map((region, index) => <div key={region.id} className={`answer-region-row ${focusedRegion === region.id ? 'focused' : ''}`}><header><button onClick={() => locate(region)}>定位区域 {index + 1}</button><button className="answer-danger" onClick={() => edit(content => ({ ...content, regions: content.regions.filter(item => item.id !== region.id) }))}>移除区域</button></header><div className="answer-region-options"><label>原稿页<select value={region.pageId} onChange={event => updateRegion(region.id, { pageId: event.target.value })}>{document.pages.map(page => <option key={page.id} value={page.id}>第 {page.pageNumber} 页</option>)}</select></label><label>内容类型<select value={region.kind} onChange={event => updateRegion(region.id, { kind: event.target.value as AnswerRegion['kind'] })}>{Object.entries(regionNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label><label>所属小问<select value={region.subquestionId} onChange={event => updateRegion(region.id, { subquestionId: event.target.value })}><option value="">整题 / 共用</option>{draft.subquestions.map(item => <option key={item.id} value={item.id}>{item.label || '无编号小问'}</option>)}</select></label></div><div className="answer-coordinate-fields">{(['x', 'y', 'w', 'h'] as const).map(key => <label key={key}>{key === 'x' ? '左侧' : key === 'y' ? '顶部' : key === 'w' ? '宽度' : '高度'} %<input aria-label={`区域 ${index + 1} ${key}`} type="number" min={0} max={100} step={0.1} value={Number.isFinite(region[key]) ? Math.round(region[key] * 10000) / 100 : ''} onChange={event => updateRegion(region.id, { [key]: event.target.value === '' ? 0 : Number(event.target.value) / 100 })} /></label>)}</div></div>)}</details>
        </fieldset>
        <div className={`answer-completeness ${completeness.blocking || invalidRegions || invalidLabels ? 'pending' : 'complete'}`} role="status"><strong>{completeness.blocking || invalidRegions || invalidLabels ? '保存草稿后继续核对' : '结构完整，可人工确认'}</strong><ul>{completeness.issues.map((issue: string) => <li key={issue}>{issue}</li>)}{invalidRegions && <li>区域坐标超出页面或宽高为零，请调整后保存。</li>}{invalidLabels && <li>小问标记重复，请对照原稿修改。</li>}</ul><p>自动提取的答案需人工核对。草稿允许保留缺漏，确认已核对需要补齐问题和参考解答。</p></div>
        <details className="answer-preview"><summary>预览公式和参考解答</summary><ContentPreview content={draft} pages={document.pages} /></details>
      </> : <div className="answer-editor-empty"><h3>{document.status === 'ready' ? '开始识别这份答案材料' : ['queued', 'running'].includes(document.status) ? '等待答案识别完成' : '选择题目进行校对'}</h3><p>原稿已保存在本机。识别后，每道题的题干、小问和解答会分别保存。</p></div>}</div></div>
      {showVersions && draft && <section className="answer-version-history" aria-label="答案校对历史"><header><div><h3>校对历史</h3><p>历史版本仅供查看，当前编辑草稿会保留。</p></div><button onClick={() => setShowVersions(false)}>关闭历史</button></header>{versionsBusy ? <p className="muted">正在读取历史…</p> : <><label>选择版本<select value={viewedVersion || ''} onChange={event => setViewedVersion(Number(event.target.value))}>{versions.map(version => <option key={version.version} value={version.version}>版本 {version.version} · {version.reviewStatus === 'verified' ? '已核对' : '草稿'} · {new Date(version.createdAt).toLocaleString('zh-CN')}</option>)}</select></label>{selectedVersion && <ContentPreview content={selectedVersion.content} pages={document.pages} />}</>}</section>}
    </section>}
  </section>;
}
