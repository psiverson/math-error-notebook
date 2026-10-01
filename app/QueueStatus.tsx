import { effortNames } from '../lib/model-selection.mjs';
import type { ImportBatch } from '../lib/types';

export type QueueSnapshot = { concurrency:number; running:number; queued:number; completed:number; failed:number };
export type JobSummary = { id:string; status:string; message:string; title:string; model:string; effort:string };
const states = [
  ['running', '处理中'], ['queued', '等待'], ['completed', '已完成'], ['failed', '失败'],
] as const;
const stateName = (status:string) => states.find(([id]) => id === status)?.[1] || '等待同步';

export default function QueueStatus({ queue }: { queue:QueueSnapshot | null }) {
  if (!queue) return <section className="queue-status queue-loading" aria-label="分析队列"><p>正在读取分析队列…</p></section>;
  return <section className="queue-status" aria-label="分析队列">
    <div className="queue-heading"><div><h2>分析队列</h2><p>最多同时分析 {queue.concurrency} 道题，完成后自动补位；等待题目按入队顺序处理。</p></div><span className="queue-capacity">{queue.running} / {queue.concurrency} 正在分析</span></div>
    <dl className="queue-counts">{states.map(([id, name]) => <div key={id}><dt>{name}</dt><dd>{queue[id]}</dd></div>)}</dl>
  </section>;
}

export function BatchJobProgress({ batch, jobs, disabled, onContinue }: { batch:ImportBatch; jobs:JobSummary[]; disabled:boolean; onContinue:()=>void }) {
  const found = new Map(jobs.map(job => [job.id, job]));
  const current = batch.jobIds.map(id => found.get(id));
  return <section className="panel batch-job-progress" aria-label="本批分析进度">
    <div className="queue-heading"><div><h2>本批分析进度</h2><p>{batch.jobIds.length} 道题已进入分析队列，可继续上传、切题和确认下一批。</p></div><button className="primary continue-batch" disabled={disabled} onClick={onContinue}>继续导入下一批</button></div>
    <dl className="queue-counts">{states.map(([id, name]) => <div key={id}><dt>{name}</dt><dd>{current.filter(job => job?.status === id).length}</dd></div>)}</dl>
    <ol className="queue-jobs">{batch.jobIds.map((id, index) => {
      const job = found.get(id), status = job?.status || 'unknown';
      const title = job?.title && job.title !== '题目分析' ? job.title : batch.candidates[index]?.title || `第 ${index + 1} 题`;
      return <li className="queue-job" key={id}>
        <div className="queue-job-heading"><strong>{index + 1}. {title}</strong><span className={`queue-job-status ${status}`}>{stateName(status)}</span></div>
        <p>{job?.message || '正在同步这道题的分析进度。'}</p>
        {job && <small>{job.model} · {effortNames[job.effort] || job.effort}</small>}
      </li>;
    })}</ol>
    <p className="muted">最多同时分析 2 道；可在“录入分析”的全部分析记录中查看结果，核对后再收录到错题库。</p>
  </section>;
}
