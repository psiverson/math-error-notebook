'use client';
import { useEffect, useRef, useState } from 'react';
import katex from 'katex';
import { modelDisplayName } from '../lib/model-selection.mjs';
import { providerDisplayName, providerEffortName } from '../lib/provider-display';
import type { Model, Provider } from '../lib/types';
import type { HomeworkImage, HomeworkJob, GradingQuestion } from '../lib/homework-types';
import './grading.css';
import { checkinSummary, matchesHomework, filterCheckins, questionOutcome, questionExplanation, checkinDateLabel, checkinsCsv, outcomeSymbol, checkinRows, filterCheckinRows, checkinRowsCsv, isExamJob, displayLabel, totalMinutes } from '../lib/homework-checkin.mjs';
import { CHECKIN_PAGE_SIZE, checkinPageWindow } from '../lib/pagination.mjs';

const localDate = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });

const endpoint = '/api/homework';
const SINGLE_FILE_LIMIT = 5;
const EXAM_FILE_LIMIT = 20;
const imageUrl = (id: string) => `${endpoint}?image=${encodeURIComponent(id)}`;
async function request(options?: RequestInit) {
  const response = await fetch(endpoint, { cache: 'no-store', ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '批改请求失败');
  return data;
}
function MathText({ text }: { text: string }) {
  return <div className="math-text">{text.split(/(\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/g).map((part, index) => {
    if (!part.startsWith('\\(') && !part.startsWith('\\[') && !part.startsWith('$')) return <span key={index}>{part}</span>;
    const delimiter = part.startsWith('$') && !part.startsWith('$$') ? 1 : 2;
    return <span key={index} dangerouslySetInnerHTML={{ __html: katex.renderToString(part.slice(delimiter, -delimiter), { throwOnError: false, trust: false, strict: 'ignore', displayMode: part.startsWith('\\[') || part.startsWith('$$') }) }} />;
  })}</div>;
}
const referenceLabel = (question: GradingQuestion) => question.referenceSource === 'model' ? 'AI参考答案' : question.referenceSource === 'library' ? '库内参考答案' : '老师的答案';
function isUnanswered(question: GradingQuestion) { return question.status === 'unanswered' || question.status !== 'not_required' && question.submissionStatus === 'unanswered'; }
function QuestionResult({ question, highlighted, onLocate }: { question: GradingQuestion; highlighted?: boolean; onLocate: () => void }) {
  const cls = (base: string) => `${base}${highlighted ? ' grading-jump-highlight' : ''}`;
  if (question.status === 'not_required') return <article data-question-label={question.questionLabel} className={cls('grading-question not-required')}><header><h3>{question.questionLabel}</h3><span className="grading-status">无需答题</span></header></article>;
  if (isUnanswered(question)) return <article data-question-label={question.questionLabel} className={cls('grading-question unanswered')}>
    <header><h3>{question.questionLabel}</h3><span className="grading-status unanswered">未作答</span></header>
    <p className="muted">未作答，已跳过答案和过程比对。</p>
  </article>;
  return <article data-question-label={question.questionLabel} className={cls(`grading-question ${question.status}`)}>
    <header><h3>{question.questionLabel}</h3><span className={`grading-status ${question.status}`}>{question.statusLabel}</span>{!!question.studentRegions.length && <button onClick={onLocate}>定位作答</button>}</header>
    {question.questionStem && <MathText text={question.questionStem} />}
    <div className="grading-answer-pair"><div><small>孩子的答案</small><MathText text={question.studentAnswer || '未辨认到最终答案'} /></div><div><small>{referenceLabel(question)}</small><MathText text={question.teacherAnswer || '未辨认到最终答案'} /></div></div>
    <div className="grading-evidence"><strong>答案核对</strong><MathText text={question.answerReason} /></div>
    <div className="grading-evidence"><strong>方法核对</strong><MathText text={question.methodReason} /></div>
    {question.processWarning && <p className="alert">{question.answerComparison === 'correct' ? '答案正确，但过程有错误。' : '解题过程存在错误。'}请核对上方方法说明。</p>}
    {question.correction && <div className="grading-correction"><strong>订正建议</strong><MathText text={question.correction} /></div>}
    {!!question.uncertainReadings.length && <div className="grading-uncertain"><strong>需要核对</strong>{question.uncertainReadings.map((text, i) => <MathText key={i} text={text} />)}</div>}
    <details><summary>两种解题方法</summary><div className="grading-answer-pair"><div><small>孩子的方法</small><MathText text={question.studentMethod} /></div><div><small>{question.referenceSource === 'model' ? 'AI参考解法' : question.referenceSource === 'library' ? '库内参考解法' : '老师的方法'}</small><MathText text={question.teacherMethod} /></div></div></details>
  </article>;
}

type Props = { provider: Provider; model: string; effort: string; models: Model[]; ready: boolean;
  onProvider: (value: Provider) => void; onModel: (value: string) => void; onEffort: (value: string) => void; onConfigure: () => void };
export default function GradingWorkbench({ provider, model, effort, models, ready, onProvider, onModel, onEffort, onConfigure }: Props) {
  const [images, setImages] = useState<HomeworkImage[]>([]), [jobs, setJobs] = useState<HomeworkJob[]>([]);
  const [studentIds, setStudentIds] = useState<string[]>([]), [studentPage, setStudentPage] = useState(0);
  const [teacherIds, setTeacherIds] = useState<string[]>([]), [teacherPage, setTeacherPage] = useState(0);
  const [selectedJobId, setSelectedJobId] = useState(''), [note, setNote] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [filter, setFilter] = useState('all');
  const [stopping, setStopping] = useState(false);
  const [checkinDate, setCheckinDate] = useState(localDate), [duration, setDuration] = useState(''), [source, setSource] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [dateFrom, setDateFrom] = useState(''), [dateTo, setDateTo] = useState(''), [outcome, setOutcome] = useState('');
  const [checkinPage, setCheckinPage] = useState(1);
  const [review, setReview] = useState<{ jobId: string; questionLabel: string; outcome: string; reason: string } | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [durationDrafts, setDurationDrafts] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<'homework' | 'exam'>('homework');
  const [examStudentIds, setExamStudentIds] = useState<string[]>([]), [examTeacherIds, setExamTeacherIds] = useState<string[]>([]), [examPaperIds, setExamPaperIds] = useState<string[]>([]);
  const [examTemplate, setExamTemplate] = useState<'shanghai_math' | 'general'>('general');
  const [choiceMinutes, setChoiceMinutes] = useState(''), [writtenMinutes, setWrittenMinutes] = useState('');
  const [showMarks, setShowMarks] = useState(true), [zoom, setZoom] = useState(100), [modalImage, setModalImage] = useState<string | null>(null);
  const [focusedQuestion, setFocusedQuestion] = useState('');
  const [highlightedRowKey, setHighlightedRowKey] = useState(''), [highlightedQuestionLabel, setHighlightedQuestionLabel] = useState('');
  const pendingRowJump = useRef(false);
  const examQuestionListRef = useRef<HTMLDivElement>(null), checkinTableRef = useRef<HTMLTableSectionElement>(null);
  const loaded = useRef(false), selectedRef = useRef(''), inputs = useRef<{ student: HTMLInputElement | null; teacher: HTMLInputElement | null }>({ student: null, teacher: null });
  const studentUploadMode = useRef<'new' | 'append'>('new');
  const examInputs = useRef<{ student: HTMLInputElement | null; teacher: HTMLInputElement | null; paper: HTMLInputElement | null }>({ student: null, teacher: null, paper: null });
  const stoppingRef = useRef(false), submissionRef = useRef(false), refreshVersion = useRef(0);
  const dialog = useRef<HTMLDialogElement>(null), studentViewer = useRef<HTMLDivElement>(null);
  const job = jobs.find(item => item.id === selectedJobId), result = job?.result?.grading;
  const previousReference = job?.answerSource === 'auto' || job?.answerSource === 'library' ? job : undefined;
  const running = Boolean(job && ['queued', 'running'].includes(job.status));
  const locked = busy || running || stopping;
  const selectedModel = models.find(item => item.model === model);
  function openJob(item: HomeworkJob) {
    setCheckinDate(item.checkin?.date || localDate()); setDuration(item.checkin ? String(item.checkin.durationMinutes) : ''); setSource(item.checkin?.source || '');
    setMode(item.exam ? 'exam' : 'homework');
    if (item.exam) {
      setExamStudentIds(item.exam.studentImageIds); setExamTeacherIds(item.teacherImageIds); setExamPaperIds(item.exam.paperImageIds);
      setExamTemplate(item.exam.template === 'shanghai_math' ? 'shanghai_math' : item.exam.template === 'general' ? 'general' : 'shanghai_math');
      setChoiceMinutes(item.exam.choiceMinutes == null ? '' : String(item.exam.choiceMinutes));
      setWrittenMinutes(item.exam.writtenMinutes == null ? '' : String(item.exam.writtenMinutes));
    }
    try { localStorage.removeItem('math-homework-draft'); } catch {}
    setStudentIds(item.exam ? [] : item.studentImageIds ?? [item.studentImageId]);
    setTeacherIds(item.exam ? [] : item.teacherImageIds);
    showStudentPage(0);
    setTeacherPage(0);
    selectedRef.current = item.id; setSelectedJobId(item.id); setNote(item.note); setFilter('all'); setFocusedQuestion('');
  }
  async function refresh() {
    const version = ++refreshVersion.current;
    const data = await request();
    if (version !== refreshVersion.current) return;
    setImages(data.images); setJobs(data.jobs);
    if (!loaded.current) {
      loaded.current = true;
      try {
          const draft = JSON.parse(localStorage.getItem('math-homework-draft') || '{}');
          if (data.jobs.length && !draft.freshInput) { openJob(data.jobs[0]); return; }
          const restoreImages = (ids: unknown[], role: 'student' | 'teacher') =>
            [...new Set(ids.filter((id): id is string => typeof id === 'string' && data.images.some((item: HomeworkImage) => item.id === id && item.role === role)))].slice(0, SINGLE_FILE_LIMIT);
          setStudentIds(restoreImages(Array.isArray(draft.studentIds) ? draft.studentIds : [draft.studentId], 'student'));
          if (draft.answerSource !== 'auto' && Array.isArray(draft.teacherIds)) setTeacherIds(restoreImages(draft.teacherIds, 'teacher'));
          if (typeof draft.note === 'string') setNote(draft.note);
          if (typeof draft.checkinDate === 'string') setCheckinDate(draft.checkinDate);
          if (typeof draft.duration === 'string') setDuration(draft.duration);
          if (typeof draft.source === 'string') setSource(draft.source);
        } catch { if (data.jobs.length) openJob(data.jobs[0]); }
    }
  }
  useEffect(() => { void refresh().catch(e => setError(e.message)); const timer = setInterval(() => void refresh().catch(e => setError(e.message)), 2000); return () => clearInterval(timer); }, []);
  useEffect(() => { if (loaded.current && !selectedJobId) try { localStorage.setItem('math-homework-draft', JSON.stringify({ studentIds, teacherIds, note, checkinDate, duration, source, freshInput:true })); } catch {} }, [studentIds, teacherIds, note, selectedJobId, checkinDate, duration, source]);
  useEffect(() => { if (modalImage) dialog.current?.showModal(); }, [modalImage]);
  function clearResult() { selectedRef.current = ''; setSelectedJobId(''); setFocusedQuestion(''); setFilter('all'); }
  function resetTeacher() {
    if (locked || submissionRef.current) return;
    clearResult(); setTeacherIds([]); setTeacherPage(0); setError('');
  }
  function resetInputs() {
    if (locked || submissionRef.current) return;
    resetTeacher(); setStudentIds([]); showStudentPage(0); setNote(''); setZoom(100); setShowMarks(true);
    setExamStudentIds([]); setExamTeacherIds([]); setExamPaperIds([]); clearResult();
    setCheckinDate(localDate()); setDuration(''); setSource(''); setChoiceMinutes(''); setWrittenMinutes('');
  }
  function chooseStudentPhotos(uploadMode: 'new' | 'append') {
    studentUploadMode.current = uploadMode;
    inputs.current.student?.click();
  }
  function showStudentPage(page: number) {
    setStudentPage(page);
    studentViewer.current?.scrollTo(0, 0);
  }
  function removeStudentPhoto(id: string) {
    if (locked || submissionRef.current) return;
    const remaining = studentIds.filter(photoId => photoId !== id);
    setStudentIds(remaining);
    showStudentPage(Math.max(0, Math.min(studentPage, remaining.length - 1)));
    clearResult();
    setError('');
  }
  async function upload(role: 'student' | 'teacher', files: File[], uploadMode: 'new' | 'append' = 'new') {
    if (locked || submissionRef.current || !files.length) return;
    const append = role === 'student' && uploadMode === 'append';
    if (files.length + (append ? studentIds.length : 0) > SINGLE_FILE_LIMIT) {
      setError(role === 'student' ? '同一道题最多5张图片，请先移出不需要的图片' : '老师答案最多5张图片'); return;
    }
    submissionRef.current = true; setBusy(true); setError('');
    try {
      const form = new FormData(); form.append('role', role); files.forEach(file => form.append('images', file));
      const data = await request({ method: 'POST', body: form });
      ++refreshVersion.current;
      const uploaded: HomeworkImage[] = data.images;
      const ids = uploaded.map(image => image.id);
      setImages(old => [...uploaded, ...old]); clearResult();
      if (role === 'student') {
        if (!append && studentIds.length) {
          setTeacherIds([]); setTeacherPage(0);
          if (selectedJobId) { setSource(''); setDuration(''); setNote(''); }
        }
        setStudentIds(append ? [...studentIds, ...ids] : ids);
        showStudentPage(append ? studentIds.length : 0);
      } else {
        setTeacherIds(ids); setTeacherPage(0);
      }
    } catch (e) { setError(e instanceof Error ? e.message : '图片上传失败'); } finally { submissionRef.current = false; setBusy(false); }
  }
  async function uploadExam(role: 'student' | 'teacher' | 'paper', files: File[]) {
    if (locked || submissionRef.current || !files.length) return;
    if (files.length > 20) { setError('每组最多20个文件'); return; }
    submissionRef.current = true; setBusy(true); setError('');
    try {
      const form = new FormData(); form.append('role', role); files.forEach(file => form.append('images', file));
      const data = await request({ method: 'POST', body: form });
      setImages(old => [...data.images, ...old]); clearResult();
      const ids = data.images.map((image: HomeworkImage) => image.id);
      if (role === 'student') setExamStudentIds(old => [...old, ...ids]);
      else if (role === 'teacher') setExamTeacherIds(old => [...old, ...ids]);
      else setExamPaperIds(old => [...old, ...ids]);
    } catch (e) { setError(e instanceof Error ? e.message : '上传失败'); } finally { submissionRef.current = false; setBusy(false); }
  }
  async function startExam() {
    if (locked || submissionRef.current) return;
    if (!examStudentIds.length) { setError('请上传答题卡'); return; }
    if (!examTeacherIds.length) { setError('请上传参考答案'); return; }
    const choice = choiceMinutes === '' ? null : Number(choiceMinutes), written = writtenMinutes === '' ? null : Number(writtenMinutes);
    if ([choice, written].some(value => value !== null && (!Number.isInteger(value) || value < 0 || value > 1440)) || (choice || 0) + (written || 0) > 1440) { setError('用时请留空或填写0—1440分钟，两组之和不能超过1440分钟'); return; }
    submissionRef.current = true; setBusy(true); setError(''); ++refreshVersion.current;
    try {
      const data = await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        action: 'grade', answerSource: 'images', provider, model, effort, note,
        studentImageId: examStudentIds[0], teacherImageIds: examTeacherIds,
        checkin: { date: checkinDate, durationMinutes: (choice || 0) + (written || 0), source },
        exam: { studentImageIds: examStudentIds, paperImageIds: examPaperIds, choiceMinutes: choice, writtenMinutes: written, template: examTemplate },
      }) });
      ++refreshVersion.current; setJobs(old => [data.job, ...old.filter(item => item.id !== data.job.id)]); openJob(data.job);
    } catch (e) { setError(e instanceof Error ? e.message : '整卷批改提交失败'); } finally { submissionRef.current = false; setBusy(false); }
  }
  function examGroup(title: string, hint: string, role: 'student' | 'teacher' | 'paper', ids: string[]) {
    return <section className="grading-exam-group" aria-label={title}>
      <header><h3>{title}</h3><span className="grading-exam-count" title={`每组最多 ${EXAM_FILE_LIMIT} 个文件`}>{ids.length} / {EXAM_FILE_LIMIT}</span></header>
      <p className="muted">{hint}</p>
      {!!ids.length && <ul className="grading-exam-files">{ids.map((id, index) => {
        const name = images.find(item => item.id === id)?.name || `第${index + 1}份`;
        return <li key={id}><span className="grading-exam-file-name" title={name}>{name}</span><button className="grading-exam-remove" aria-label={`移除 ${name}`} disabled={locked} onClick={() => {
        if (role === 'student') setExamStudentIds(old => old.filter(item => item !== id));
        else if (role === 'teacher') setExamTeacherIds(old => old.filter(item => item !== id));
        else setExamPaperIds(old => old.filter(item => item !== id));
      }}>×</button></li>;
      })}</ul>}
      <button className="grading-exam-add" disabled={locked || ids.length >= EXAM_FILE_LIMIT} onClick={() => examInputs.current[role]?.click()}>＋ 添加{title}</button>
      <input hidden ref={node => { examInputs.current[role] = node; }} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple onChange={event => { void uploadExam(role, Array.from(event.target.files || [])); event.target.value = ''; }} />
    </section>;
  }
  async function start() {
    if (locked || submissionRef.current || !studentIds.length) return;
    submissionRef.current = true; setBusy(true); setError(''); ++refreshVersion.current;
    try {
      const data = await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        action: 'grade', studentImageIds: studentIds, teacherImageIds: teacherIds, provider, model, effort, note,
        checkin: { date: checkinDate, durationMinutes: Number(duration), source },
      }) });
      ++refreshVersion.current; setJobs(old => [data.job, ...old.filter(item=>item.id!==data.job.id)]); openJob(data.job);
    } catch (e) { setError(e instanceof Error ? e.message : '批改提交失败'); } finally { submissionRef.current = false; setBusy(false); }
  }
  async function stop() {
    if (!job || !running || busy || stoppingRef.current) return;
    const jobId = job.id;
    stoppingRef.current = true; setStopping(true); setError('');
    ++refreshVersion.current;
    try {
      const data = await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel', jobId }) });
      // Discard a poll started before cancellation completed. A late result must
      // not replace the authoritative response and lock the image inputs again.
      ++refreshVersion.current;
      setJobs(old => old.map(item => item.id === jobId ? data.job : item));
    } catch (e) { setError(e instanceof Error ? e.message : '停止批改失败，请重试'); }
    finally { stoppingRef.current = false; setStopping(false); }
  }
  function exportReport() {
    if (!job?.result) return;
    const lines = [job.result.grading.title, `模型：${job.result.model}`, `时间：${new Date(job.result.analyzedAt).toLocaleString('zh-CN')}`, ...(job.referenceResolution ? [`批改依据：${job.referenceResolution.message}`, ...(job.teacherAnswers || []).map(answer => `库内答案：${answer.title} · 版本 ${answer.version} · ${answer.source}`)] : []), ...job.result.grading.questions.flatMap(q => isUnanswered(q) ? [`\n${q.questionLabel}：未作答`, '未作答，已跳过答案和过程比对。'] : [`\n${q.questionLabel}：${q.statusLabel}`, `孩子答案：${q.studentAnswer}`, `${referenceLabel(q)}：${q.teacherAnswer}`, `答案核对：${q.answerReason}`, `方法核对：${q.methodReason}`, ...(q.processWarning ? ['过程提醒：解题过程存在错误'] : []), `订正：${q.correction}`, ...q.uncertainReadings.map(text => `待核对：${text}`)]), ...job.result.grading.uncertainReadings.map(text => `全页待核对：${text}`)];
    if (job.checkin) lines.splice(1, 0, `打卡日期：${job.checkin.date}`, `答题时长：${job.checkin.durationMinutes} 分钟`, `题目来源：${job.checkin.source}`);
    const url = URL.createObjectURL(new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = '作业批改结果.txt'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function scrollToStudentRegion(y: number) {
    const viewer = studentViewer.current;
    const height = viewer?.querySelector('img')?.clientHeight;
    if (viewer && height) viewer.scrollTop = Math.max(0, height * y - 60);
  }
  function locate(question: GradingQuestion) {
    const region = question.studentRegions[0];
    if (!region) return;
    const page = region.pageIndex ?? 0;
    if (!studentIds[page]) return;
    setFocusedQuestion(question.questionLabel); setShowMarks(true);
    if (page !== studentPage) showStudentPage(page);
    else scrollToStudentRegion(region.y);
    studentViewer.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  const questions = result?.questions.filter(q => filter === 'all' || filter === 'unanswered' && isUnanswered(q) || !isUnanswered(q) && (filter === 'incorrect' && q.status.startsWith('incorrect_') || filter === 'different' && q.methodComparison === 'different' || filter === 'review' && q.status === 'needs_review')) || [];
  const markers = showMarks ? result?.questions.filter(q => !isUnanswered(q) && (!focusedQuestion || q.questionLabel === focusedQuestion)) || [] : [];
  const activeStudentId = studentIds[studentPage];
  const focusedY = markers.find(question => question.questionLabel === focusedQuestion)?.studentRegions.find(region => (region.pageIndex ?? 0) === studentPage)?.y;
  useEffect(() => {
    if (focusedY !== undefined) scrollToStudentRegion(focusedY);
  }, [activeStudentId, focusedQuestion, focusedY]);
  const weekly = checkinSummary(jobs, localDate());
  const attempts: HomeworkJob[] = filterCheckins(jobs, { search: historySearch, from: dateFrom, to: dateTo, outcome }).filter(item => mode !== 'exam' || isExamJob(item));
  const rows = filterCheckinRows(checkinRows(attempts), { search: historySearch, from: dateFrom, to: dateTo, outcome });
  const questionColumns = Math.max(1, ...rows.map((row: any) => row.cells.length));
  const checkinWindow = checkinPageWindow(rows.length, checkinPage);
  const visibleRows = rows.slice(checkinWindow.start, checkinWindow.end);
  useEffect(() => { if (checkinPage !== checkinWindow.page) setCheckinPage(checkinWindow.page); }, [checkinPage, checkinWindow.page]);
  useEffect(() => {
    if (!pendingRowJump.current || !visibleRows.length) return;
    pendingRowJump.current = false;
    const firstKey = visibleRows[0].key;
    setHighlightedRowKey(firstKey);
    const el = checkinTableRef.current?.querySelector('tr');
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const timer = setTimeout(() => setHighlightedRowKey(current => current === firstKey ? '' : current), 2200);
    return () => clearTimeout(timer);
  }, [outcome, checkinPage, visibleRows]);
  function jumpToCheckinOutcome(targetOutcome: '错误' | '待核对' | '未作答') {
    const matchedCurrent = filterCheckinRows(checkinRows(attempts), { search: historySearch, from: dateFrom, to: dateTo, outcome: targetOutcome });
    if (!matchedCurrent.length) {
      setHistorySearch(''); setDateFrom(''); setDateTo('');
    }
    pendingRowJump.current = true;
    setOutcome(targetOutcome);
    setCheckinPage(1);
    if (outcome === targetOutcome && checkinPage === 1 && visibleRows.length) {
      pendingRowJump.current = false;
      const firstKey = visibleRows[0].key;
      setHighlightedRowKey(firstKey);
      checkinTableRef.current?.querySelector('tr')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => setHighlightedRowKey(current => current === firstKey ? '' : current), 2200);
    }
  }
  function jumpToExamQuestion(target: 'incorrect' | 'review') {
    if (!result) return;
    const first = result.questions.find(q => target === 'incorrect' ? q.status.startsWith('incorrect_') : q.status === 'needs_review');
    if (!first) return;
    setHighlightedQuestionLabel(first.questionLabel);
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(first.questionLabel) : first.questionLabel.replace(/"/g, '\\"');
    const el = examQuestionListRef.current?.querySelector(`article[data-question-label="${escaped}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => setHighlightedQuestionLabel(current => current === first.questionLabel ? '' : current), 2200);
  }
  function exportCheckins() {
    const url = URL.createObjectURL(new Blob([checkinRowsCsv(rows)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = `答题情况统计-${localDate()}.csv`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function saveReview(changes = review) {
    if (!changes || locked || submissionRef.current) return;
    submissionRef.current = true; setBusy(true); setReviewError(''); ++refreshVersion.current;
    try {
      const data = await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'review-question', ...changes }) });
      ++refreshVersion.current; setJobs(previous => previous.map(item => item.id === data.job.id ? data.job : item)); setReview(null);
    } catch (error) { setReviewError(error instanceof Error ? error.message : '修改失败'); }
    finally { submissionRef.current = false; setBusy(false); }
  }
  async function saveExamDuration(row: { key: string; job: HomeworkJob; number: number; duration: number | null }) {
    const text = durationDrafts[row.key];
    if (text === undefined || text === (row.duration == null ? '' : String(row.duration))) return;
    const minutes = text === '' ? null : Number(text);
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) { setReviewError('逐题用时请留空或填写0—1440分钟'); return; }
    if (locked || submissionRef.current) return;
    submissionRef.current = true; setBusy(true); setReviewError(''); ++refreshVersion.current;
    try {
      const data = await request({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'update-exam-duration', jobId: row.job.id, questionNumber: row.number, minutes }) });
      ++refreshVersion.current; setJobs(previous => previous.map(item => item.id === data.job.id ? data.job : item));
      setDurationDrafts(previous => { const next = { ...previous }; delete next[row.key]; return next; });
    } catch (error) { setReviewError(error instanceof Error ? error.message : '用时修改失败'); }
    finally { submissionRef.current = false; setBusy(false); }
  }
  const history = jobs.filter(item => matchesHomework(item, historySearch));
  function imageColumn(role: 'student' | 'teacher') {
    const isStudent = role === 'student';
    const ids = isStudent ? studentIds : teacherIds;
    const page = isStudent ? studentPage : teacherPage;
    const id = ids[page];
    const image = images.find(item => item.id === id);
    const title = isStudent ? '题目与作答' : '老师答案';
    return <section className={`grading-source ${role}`} aria-label={title}>
      <header>
        <h2>{title}</h2>
        <span className="muted">{isStudent ? `${ids.length} / ${SINGLE_FILE_LIMIT} 张`
          : id ? '答案比对' : previousReference?.teacherAnswers?.length ? '历史库内参考' : 'AI 独立批改'}</span>
      </header>
      <input hidden ref={node => { inputs.current[role] = node; }} type="file" accept="image/jpeg,image/png,image/webp" multiple
        aria-label={`选择${title}图片`} onChange={event => {
          void upload(role, Array.from(event.target.files || []), isStudent ? studentUploadMode.current : 'new');
          event.target.value = '';
        }} />
      <button type="button" className="upload-zone grading-upload-zone" disabled={locked}
        onClick={() => isStudent ? chooseStudentPhotos('new') : inputs.current.teacher?.click()}
        onDragOver={event => event.preventDefault()}
        onDrop={event => { event.preventDefault(); void upload(role, Array.from(event.dataTransfer.files)); }}
        onPaste={event => {
          const files = Array.from(event.clipboardData.files);
          if (files.length) { event.preventDefault(); void upload(role, files); }
        }}>
        <span aria-hidden="true">＋</span>
        <strong>{isStudent ? '上传新的一道题' : id ? '更换老师答案' : '上传老师答案（可选）'}</strong>
      </button>
      {id && <>
        <div className="grading-photo-actions">
          {ids.length > 1 && <select aria-label={isStudent ? '作业图片页码' : '教师答案页码'} value={page}
            onChange={event => isStudent ? showStudentPage(Number(event.target.value)) : setTeacherPage(Number(event.target.value))}>
            {ids.map((photoId, index) => <option key={photoId} value={index}>第 {index + 1} 张</option>)}
          </select>}
          <button type="button" onClick={() => setModalImage(id)}>查看原图</button>
          {isStudent ? <>
            <button type="button" disabled={locked || ids.length >= SINGLE_FILE_LIMIT} onClick={() => chooseStudentPhotos('append')}>＋ 为当前题追加图片</button>
            <button type="button" disabled={locked} onClick={() => removeStudentPhoto(id)}>移出本题</button>
          </> : <button type="button" disabled={locked} onClick={resetTeacher}>清空答案</button>}
        </div>
        <div className="grading-image-viewport" ref={isStudent ? studentViewer : undefined} tabIndex={0} aria-label={`${title}预览`}
          onDragOver={event => event.preventDefault()}
          onDrop={event => { event.preventDefault(); void upload(role, Array.from(event.dataTransfer.files), isStudent ? 'append' : 'new'); }}
          onPaste={event => {
            const files = Array.from(event.clipboardData.files);
            if (files.length) { event.preventDefault(); void upload(role, files, isStudent ? 'append' : 'new'); }
          }}>
          <div className="grading-image-sheet" style={{ width: `${zoom}%` }}>
            <img key={id} src={imageUrl(id)} alt={`${title}第${page + 1}张`} onLoad={() => {
              if (isStudent && focusedY !== undefined) scrollToStudentRegion(focusedY);
            }} />
            {isStudent && markers.flatMap(question => question.studentRegions.map((region, index) => (region.pageIndex ?? 0) === page && (
              <div key={`${question.questionLabel}-${index}`} className={`grading-mark ${question.status}`}
                style={{ left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.w * 100}%`, height: `${region.h * 100}%` }}
                title={`${question.questionLabel}：${question.statusLabel}`}><span>{question.questionLabel} · {question.statusLabel}</span></div>
            )))}
          </div>
        </div>
        {image && <p className="grading-source-name" title={image.name}>{image.name}</p>}
      </>}
      {!isStudent && previousReference?.referenceResolution && <details className="grading-past-reference">
        <summary>上次保存的批改依据</summary>
        <div className="grading-reference-content">
          <p className={`grading-reference-summary ${previousReference.referenceResolution.mode}`}>{previousReference.referenceResolution.message}</p>
          {previousReference.referenceResolution.queries?.map((text, index) => <p className="muted" key={`query-${index}`}>{text}</p>)}
          {previousReference.referenceResolution.unmatched?.map((text, index) => <p className="grading-match-evidence" key={`unmatched-${index}`}>{text}</p>)}
          {(previousReference.teacherAnswers || []).map(answer => <article className="grading-library-answer" key={answer.id}>
            <h3>{answer.title}</h3><p className="muted">{answer.source} · 版本 {answer.version}</p>
            <MathText text={answer.commonStem} />
            <details><summary>参考答案与过程</summary>{answer.subquestions.map(subquestion => <div key={subquestion.id}>
              <strong>{subquestion.label || '整题'}</strong><MathText text={subquestion.prompt} />
              <MathText text={subquestion.answer} /><MathText text={subquestion.solution} />
            </div>)}{answer.sharedSolution && <MathText text={answer.sharedSolution} />}</details>
            {previousReference.referenceResolution?.matches.find(match => match.problemId === (answer.problemId || answer.id))?.evidence
              && <p className="grading-match-evidence">匹配依据：{previousReference.referenceResolution.matches.find(match => match.problemId === (answer.problemId || answer.id))?.evidence}</p>}
          </article>)}
          {!!previousReference.libraryDiagrams?.length && <div className="grading-reference-diagrams">{previousReference.libraryDiagrams.map(diagram => (
            <figure key={diagram.id}><img src={`${endpoint}?referenceJob=${encodeURIComponent(previousReference.id)}&diagram=${diagram.index}`} alt={diagram.name} />
              <figcaption>{diagram.name} · 原稿第 {diagram.pageNumber} 页</figcaption></figure>
          ))}</div>}
        </div>
      </details>}
    </section>;
  }
  return <section className="grading-workbench">
    <div className="grading-heading"><h1>{mode === 'exam' ? '整卷批改' : '自动改作业'}</h1><div className="grading-heading-actions">
      <div className="grading-mode-switch" role="group" aria-label="批改模式">
        <button aria-pressed={mode === 'homework'} onClick={() => { setMode('homework'); setCheckinPage(1); clearResult(); }} disabled={locked}>单题批改</button>
        <button aria-pressed={mode === 'exam'} onClick={() => { setMode('exam'); setChoiceMinutes(''); setWrittenMinutes(''); setCheckinPage(1); clearResult(); }} disabled={locked}>整卷批改</button>
      </div>
      <button onClick={resetInputs} disabled={locked} title="清空当前作业、答案图片及补充说明，历史批改保留">重置本次输入</button>
      <button onClick={onConfigure} disabled={locked}>模型设置</button></div></div>
    {mode === 'exam' && <section className="grading-exam">
      <div className="grading-exam-groups">
        {examGroup('答题卡', '孩子的答题卡照片或扫描件，可多页，按页顺序上传。', 'student', examStudentIds)}
        {examGroup('参考答案', '整卷参考答案照片或 PDF，包含选择填空答案与解答过程。', 'teacher', examTeacherIds)}
        {examGroup('原试卷', '试卷 PDF 或照片，提供题干和配图；缺少时解答题易误判。', 'paper', examPaperIds)}
      </div>
      <fieldset className="grading-checkin-inputs" disabled={locked || !loaded.current}><legend>本次整卷</legend>
        <label>试卷类型<select value={examTemplate} onChange={event => { clearResult(); setExamTemplate(event.target.value as 'shanghai_math' | 'general'); }}>
          <option value="general">通用整卷（物理 / 化学 / 数学等 · 自动识别题型）</option>
          <option value="shanghai_math">上海初中数学（25题标准卷）</option>
        </select></label>
        <label>打卡日期<input type="date" value={checkinDate} onChange={event => { clearResult(); setCheckinDate(event.target.value); }} /></label>
        <label>{examTemplate === 'general' ? '基础/客观题用时（分钟）' : '选填用时（1—17题，分钟）'}<input type="number" min="0" max="1440" step="1" value={choiceMinutes} onChange={event => { clearResult(); setChoiceMinutes(event.target.value); }} /></label>
        <label>{examTemplate === 'general' ? '综合/解答题用时（分钟）' : '解答用时（19—24题，分钟）'}<input type="number" min="0" max="1440" step="1" value={writtenMinutes} onChange={event => { clearResult(); setWrittenMinutes(event.target.value); }} /></label>
        <label>题目来源<input maxLength={200} value={source} placeholder={examTemplate === 'general' ? '例如：2026年杨浦区初三物理一模' : '例如：2026年松江区初三数学一模'} onChange={event => { clearResult(); setSource(event.target.value); }} /></label>
      </fieldset>
      <p className="muted">两组用时可留空，批改完成后可在下方逐题填写时间。</p>
      <div className="grading-controls">
        <label>批改通道<select value={provider} disabled={locked} onChange={e => onProvider(e.target.value as Provider)}><option value="codex">Codex · 本机登录</option><option value="gemini">Gemini · Google AI 订阅 (Antigravity)</option><option value="qwen">千问 API</option><option value="minimax">MiniMax · 订阅套餐</option><option value="magpie">Magpie · 统一网关</option></select></label>
        <label>模型<select value={model} disabled={locked || !models.length} onChange={e => onModel(e.target.value)}>{!models.length && <option value="">正在读取模型</option>}{models.map(item => <option key={item.model} value={item.model}>{modelDisplayName(item)}</option>)}</select></label>
        <label>思考深度<select value={effort} disabled={locked || !models.length} onChange={e => onEffort(e.target.value)}>{selectedModel?.supportedReasoningEfforts.map(item => <option key={item.reasoningEffort} value={item.reasoningEffort}>{providerEffortName(provider, item.reasoningEffort)}</option>)}</select></label>
        <div className="grading-actions">
          <button className="primary grading-start" onClick={() => void startExam()} disabled={locked || !ready || !model || !effort || !examStudentIds.length || !examTeacherIds.length}>{busy ? '正在提交' : stopping ? '正在停止' : running ? '正在批改' : job?.result ? '重新批改' : '开始整卷批改'}</button>
          {running && <button className="grading-stop" onClick={() => void stop()} disabled={busy || stopping}>{stopping ? '正在停止…' : '停止批改'}</button>}
        </div>
      </div>
      {error && <p className="alert" role="alert">{error}</p>}
      {job && ['queued', 'running', 'failed', 'cancelled'].includes(job.status) && <p className={job.status === 'failed' ? 'alert' : 'notice'} role="status">{job.message}</p>}
      {result && <section className="grading-results" aria-label="整卷批改结果">
        <header><div><h2>{result.title}</h2><p>{providerDisplayName(job?.result?.provider)} · {job?.result?.model} · {providerEffortName(job?.result?.provider, job?.result?.effort || '')} · {new Date(job?.result?.analyzedAt || '').toLocaleString('zh-CN')}</p></div></header>
        <div className="grading-counts"><div><span>小问</span><strong>{result.summary.total}</strong></div><div className="correct"><span>正确</span><strong>{result.summary.correct}</strong></div><button type="button" className="grading-count-jump incorrect" disabled={!result.summary.incorrect} onClick={() => jumpToExamQuestion('incorrect')} title={result.summary.incorrect ? '点击跳转到第一道错误小问' : undefined}><span>错误</span><strong>{result.summary.incorrect}</strong></button><div className="different"><span>方法不同</span><strong>{result.summary.differentMethod}</strong></div><button type="button" className="grading-count-jump review" disabled={!result.summary.needsReview} onClick={() => jumpToExamQuestion('review')} title={result.summary.needsReview ? '点击跳转到第一道待核对小问' : undefined}><span>待核对</span><strong>{result.summary.needsReview}</strong></button><div className="unanswered"><span>未作答</span><strong>{result.summary.unanswered ?? result.questions.filter(isUnanswered).length}</strong></div></div>
        <div className="grading-question-list" ref={examQuestionListRef}>{result.questions.map(question => <QuestionResult key={question.questionLabel} question={question} highlighted={highlightedQuestionLabel === question.questionLabel} onLocate={() => locate(question)} />)}</div>
      </section>}
    </section>}
    <section className="grading-checkins" aria-label="作业打卡">
      <div className="grading-counts"><div><span>本周打卡</span><strong>{weekly.days} / 3 天</strong></div><div><span>答题用时</span><strong>{weekly.minutes} 分钟</strong></div><div><span>正确小问</span><strong>{weekly.correct}</strong></div><button type="button" className={`grading-count-jump${outcome === '错误' ? ' active' : ''}`} disabled={!weekly.incorrect} onClick={() => jumpToCheckinOutcome('错误')} title={weekly.incorrect ? '点击跳转到第一道错误题目' : undefined}><span>错误小问</span><strong>{weekly.incorrect}</strong></button><button type="button" className={`grading-count-jump${outcome === '待核对' ? ' active' : ''}`} disabled={!weekly.review && !weekly.unanswered} onClick={() => jumpToCheckinOutcome(weekly.review ? '待核对' : '未作答')} title={weekly.review ? '点击跳转到第一道待核对题目' : weekly.unanswered ? '点击跳转到第一道未作答题目' : undefined}><span>待核对 / 未作答</span><strong>{weekly.review} / {weekly.unanswered}</strong></button></div>
      <p className="muted">按周一至周日统计批改完成的打卡；同日多次计一天，同一图片同日重批取最新完成结果。</p>
      <label className="grading-note">搜索记录<input type="search" value={historySearch} onChange={event => { setHistorySearch(event.target.value); setCheckinPage(1); }} placeholder="搜索错因、题干关键词、来源或日期" /></label>
      <div className="grading-table-filters">
        <label>开始日期<input type="date" value={dateFrom} onChange={event => { setDateFrom(event.target.value); setCheckinPage(1); }} /></label>
        <label>结束日期<input type="date" value={dateTo} onChange={event => { setDateTo(event.target.value); setCheckinPage(1); }} /></label>
        <label>答题情况<select aria-label="答题情况" value={outcome} onChange={event => { setOutcome(event.target.value); setCheckinPage(1); }}><option value="">全部</option>{['正确', '错误', '待核对', '未作答', '无需答题'].map(value => <option key={value}>{value}</option>)}</select></label>
        <button onClick={() => { setDateFrom(''); setDateTo(''); setOutcome(''); setHistorySearch(''); setCheckinPage(1); }}>清除筛选</button>
        <button disabled={!attempts.length} onClick={exportCheckins}>导出筛选结果（CSV）</button>
      </div>
      {dateFrom && dateTo && dateFrom > dateTo && <p role="alert" className="alert">开始日期不能晚于结束日期。</p>}
      {reviewError && <p role="alert" className="alert">{reviewError}</p>}
      <div className="grading-table-scroll" role="region" aria-label="答题情况统计" tabIndex={0}>
        <table className="grading-checkin-table">
          <caption>答题情况统计 · {rows.length} 行 · {totalMinutes(rows)} 分钟</caption>
          <thead><tr><th scope="col">打卡日期</th><th scope="col">题号</th><th scope="col">答题时长（分钟）</th><th scope={questionColumns > 1 ? 'colgroup' : 'col'} colSpan={questionColumns}>答题情况</th></tr></thead>
          <tbody ref={checkinTableRef}>{visibleRows.map((row: any) => <tr key={row.key} data-row-key={row.key} className={highlightedRowKey === row.key ? 'grading-jump-highlight' : undefined}>
            <td className="grading-table-date">{checkinDateLabel(row.date)}</td>
            <td><button className="grading-source-link" disabled={locked} onClick={() => openJob(row.job)} title="查看完整批改">{row.title || row.source}</button></td>
            <td className="grading-table-duration">{row.number
              ? <><input type="number" min="0" max="1440" step="1" aria-label={`第${row.number}题答题时长（分钟）`} disabled={locked}
                value={durationDrafts[row.key] ?? (row.duration == null ? '' : String(row.duration))}
                onChange={event => setDurationDrafts(previous => ({ ...previous, [row.key]: event.target.value }))}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void saveExamDuration(row); } }} />
                {durationDrafts[row.key] !== undefined && durationDrafts[row.key] !== (row.duration == null ? '' : String(row.duration))
                  && <button disabled={locked} onClick={() => void saveExamDuration(row)}>保存</button>}</>
              : row.duration ?? ''}</td>
            {Array.from({ length: questionColumns }, (_, index) => {
              const question = row.questions[index];
              if (!question) return <td key={index} />;
              const explanation = questionExplanation(question);
              const editing = review?.jobId === row.job.id && review?.questionLabel === question.questionLabel ? review : null;
              return <td key={index}><strong className={`grading-table-outcome ${question.status}`} aria-label={`${question.questionLabel}${questionOutcome(question)}`}>{row.number ? displayLabel(question.questionLabel) : question.questionLabel}<span aria-hidden="true">{outcomeSymbol(question)}</span></strong>
                <select className="grading-edit-result" disabled={locked} aria-label={`修改 ${row.source} ${question.questionLabel}`} value=""
                  onChange={event => {
                    const selected = event.target.value;
                    setReviewError('');
                    const changes = { jobId: row.job.id, questionLabel: question.questionLabel, outcome: selected, reason: selected === '错误' ? questionExplanation(question) === '原记录未填写具体错因' ? '' : questionExplanation(question) : '' };
                    if (selected === '错误') setReview(changes);
                    else void saveReview(changes);
                  }}>
                  <option value="">修改</option><option value="正确">对</option><option value="错误">错</option><option value="无需答题">无需答题</option>
                </select>
                {explanation && <MathText text={`${questionOutcome(question) === '待核对' ? '待核对原因' : '错因简述'}：${explanation}`} />}
                {editing && <form className="grading-inline-review" onSubmit={event => { event.preventDefault(); void saveReview(editing); }}>
                  <label>具体错因<textarea rows={3} maxLength={3000} required value={editing.reason} onChange={event => setReview({ ...editing, reason: event.target.value })} /></label>
                  <div><button type="submit" disabled={locked}>保存</button><button type="button" onClick={() => setReview(null)}>取消</button></div>
                </form>}
              </td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>
      {!!rows.length && <nav className="table-pagination" aria-label="答题情况统计分页">
        <button disabled={locked || checkinWindow.page === 1} onClick={() => setCheckinPage(checkinWindow.page - 1)}>上一页</button>
        <span aria-live="polite">第 {checkinWindow.page} / {checkinWindow.pageCount} 页 · 共 {rows.length} 行（每页 {CHECKIN_PAGE_SIZE} 行）</span>
        <button disabled={locked || checkinWindow.page === checkinWindow.pageCount} onClick={() => setCheckinPage(checkinWindow.page + 1)}>下一页</button>
      </nav>}
      {!attempts.length && <p className="muted">{historySearch || dateFrom || dateTo || outcome ? '没有匹配的打卡记录。' : '填写日期、用时和来源，批改完成后自动录入。'}</p>}
    </section>
    {mode === 'homework' && <>
    <fieldset className="grading-checkin-inputs" disabled={locked || !loaded.current}><legend>本次作业</legend>
      <label>打卡日期<input type="date" value={checkinDate} onChange={event => { clearResult(); setCheckinDate(event.target.value); }} /></label>
      <label>答题时长（分钟）<input type="number" min="1" max="1440" step="1" value={duration} onChange={event => { clearResult(); setDuration(event.target.value); }} /></label>
      <label>题目来源<input maxLength={200} value={source} placeholder="例如：2025年长宁一模 第25题" onChange={event => { clearResult(); setSource(event.target.value); }} /></label>
    </fieldset>
    <div className="grading-controls">
      <label>批改通道<select value={provider} disabled={locked} onChange={e => onProvider(e.target.value as Provider)}><option value="codex">Codex · 本机登录</option><option value="gemini">Gemini · Google AI 订阅 (Antigravity)</option><option value="qwen">千问 API</option><option value="minimax">MiniMax · 订阅套餐</option><option value="magpie">Magpie · 统一网关</option></select></label>
      <label>模型<select value={model} disabled={locked || !models.length} onChange={e => onModel(e.target.value)}>{!models.length && <option value="">正在读取模型</option>}{models.map(item => <option key={item.model} value={item.model}>{modelDisplayName(item)}</option>)}</select></label>
      <label>思考深度<select value={effort} disabled={locked || !models.length} onChange={e => onEffort(e.target.value)}>{selectedModel?.supportedReasoningEfforts.map(item => <option key={item.reasoningEffort} value={item.reasoningEffort}>{providerEffortName(provider,item.reasoningEffort)}</option>)}</select></label>
      <div className="grading-actions">
        <button className="primary grading-start" onClick={() => void start()} disabled={locked || !ready || !model || !effort || !studentIds.length}>{busy ? '正在提交' : stopping ? '正在停止' : running ? '正在批改' : job?.result ? '重新批改' : '开始批改'}</button>
        {running && <button className="grading-stop" onClick={() => void stop()} disabled={busy || stopping} title="停止当前批改，可更换答案后重新开始">{stopping ? '正在停止…' : '停止批改'}</button>}
      </div>
    </div>
    <div className="grading-view-controls"><label><input type="checkbox" checked={showMarks} onChange={e => { setShowMarks(e.target.checked); setFocusedQuestion(''); }} />作答标注</label><label>缩放<input type="range" min="100" max="250" step="10" value={zoom} onChange={e => setZoom(Number(e.target.value))} /><output>{zoom}%</output></label>{focusedQuestion && <button onClick={() => setFocusedQuestion('')}>全部标注</button>}</div>
    <div className="grading-image-pair">{imageColumn('student')}{imageColumn('teacher')}</div>
    <label className="grading-note">来源或补充说明<textarea rows={2} maxLength={3000} value={note} disabled={locked} onChange={e => { clearResult(); setNote(e.target.value); }} placeholder="例如：2024徐汇一模第24题；只批改已作答部分，划掉的是草稿" /></label>
    {error && <p className="alert" role="alert">{error}</p>}
    {job && ['queued', 'running', 'failed', 'cancelled'].includes(job.status) && <p className={job.status === 'failed' ? 'alert' : 'notice'} role="status">{job.message}</p>}
    {result && <section className="grading-results" aria-label="批改结果">
      <header><div><h2>{result.title}</h2><p>{providerDisplayName(job?.result?.provider)} · {job?.result?.model} · {providerEffortName(job?.result?.provider,job?.result?.effort || '')} · {new Date(job?.result?.analyzedAt || '').toLocaleString('zh-CN')}</p></div><div><button onClick={exportReport}>导出结果</button><button onClick={() => window.print()}>打印结果</button></div></header>
      <div className="grading-counts"><div><span>小问</span><strong>{result.summary.total}</strong></div><div className="correct"><span>正确</span><strong>{result.summary.correct}</strong></div><div className="incorrect"><span>错误</span><strong>{result.summary.incorrect}</strong></div><div className="different"><span>方法不同</span><strong>{result.summary.differentMethod}</strong></div><div className="review"><span>待核对</span><strong>{result.summary.needsReview}</strong></div><div className="unanswered"><span>未作答</span><strong>{result.summary.unanswered ?? result.questions.filter(isUnanswered).length}</strong></div></div>
      {result.questions.some(q => !q.submissionStatus) && <p className="notice">这是旧版批改结果。重新批改后，会跳过未作答的小问。</p>}
      {(!result.pairMatches || result.pairNote) && <p className={result.pairMatches ? 'notice' : 'alert'}>{result.pairNote || (job?.answerSource === 'model' ? '题干或作答图片需要核对' : '作业与老师答案不匹配，请重新选择')}</p>}
      {!!result.uncertainReadings.length && <div className="grading-uncertain">{result.uncertainReadings.map((text, i) => <MathText key={i} text={text} />)}</div>}
      <div className="grading-filters" role="group" aria-label="筛选批改结果">{[['all', '全部'], ['incorrect', '错误'], ['different', '方法不同'], ['review', '待核对'], ['unanswered', '未作答']].map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</div>
      <div className="grading-question-list">{questions.map(question => <QuestionResult key={question.questionLabel} question={question} onLocate={() => locate(question)} />)}{!questions.length && <p className="muted">没有符合筛选条件的小问。</p>}</div>
    </section>}
    </>}
    {!!jobs.length && <details className="grading-history"><summary>批改记录（{history.length}）</summary><div>{history.map(item => <button className={selectedJobId === item.id ? 'selected' : ''} key={item.id} disabled={locked} onClick={() => openJob(item)}><strong>{item.checkin?.source || item.result?.grading.title || '作业批改'}</strong><span>{item.status === 'completed' ? `${item.result?.grading.summary.correct}正确 · ${item.result?.grading.summary.incorrect}错误 · ${item.result?.grading.summary.needsReview}待核对` : item.message}</span><small>{item.checkin ? `${item.checkin.date} · ${item.checkin.durationMinutes} 分钟${isExamJob(item) ? ' · 整卷' : ''}` : new Date(item.createdAt).toLocaleString('zh-CN')}</small></button>)}{!history.length && <p>没有匹配的批改记录。</p>}</div></details>}
    <dialog ref={dialog} className="image-dialog" onClose={() => setModalImage(null)}><div><strong>完整原图</strong><button aria-label="关闭原图" title="关闭" onClick={() => dialog.current?.close()}>×</button></div>{modalImage && <img src={imageUrl(modalImage)} alt="作业或老师答案完整原图" />}</dialog>
  </section>;
}
