import katex from 'katex';
import { knowledgeTags } from './knowledge-tags.mjs';
import { inspectQuestionCompleteness } from './question-completeness.mjs';
import type { Job, NotebookRecord, KnowledgeCategory } from './types';

const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]!));
export function math(value: string = '') {
  return value.split(/(\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$)/g).map(part => {
    if (part.startsWith('\\(') || part.startsWith('\\[') || part.startsWith('$$')) return katex.renderToString(part.slice(2,-2), { throwOnError:false, trust:false, strict:'ignore', displayMode:!part.startsWith('\\(') });
    return escape(part);
  }).join('');
}
export type ExportedSolutionFigure = { title:string; caption:string; url:string };
export function exportHtml(records: NotebookRecord[], jobs: Job[], categories: KnowledgeCategory[], imageData: (id:string) => { name:string; url:string }, katexCss:string, includeKnowledge=false, questionFigures:Record<string,string[]> = {}, solutionFigures:Record<string,ExportedSolutionFigure[]> = {}) {
  const name = (id:string) => categories.find(c => c.id === id)?.name || id;
  const section = (title:string, text:string) => text ? `<section><h2>${escape(title)}</h2><div class="prose">${math(text)}</div></section>` : '';
  const body = records.map((record,index) => {
    const job = jobs.find(j => j.id === record.jobId);
    if (!job?.result) throw new Error('分析结果不存在，无法导出');
    const a = job.result.analysis;
    const questionFigureUrls = questionFigures[job.id] || [];
    const solutionDiagrams = solutionFigures[job.id] || [];
    const completeness = inspectQuestionCompleteness(a, job.review || {});
    const solutionSection = a.correctApproach || solutionDiagrams.length
      ? `<section><h2>满分解答</h2>${a.correctApproach ? `<div class="prose">${math(a.correctApproach)}</div>` : ''}${solutionDiagrams.length ? `<div class="solution-figure-grid">${solutionDiagrams.map(figure => `<figure class="solution-figure"><img src="${figure.url}" alt="${escape(figure.title)}"/><figcaption><strong>${escape(figure.title)}</strong>${figure.caption ? `<span>${escape(figure.caption)}</span>` : ''}</figcaption></figure>`).join('')}</div>` : ''}</section>`
      : '';
    return `<article><header><p class="overline">初中数学错题本 · 第 ${index+1} 题 / 共 ${records.length} 题</p><h1>${escape(a.title)}</h1>${includeKnowledge ? `<p>题目关联知识：${escape(knowledgeTags(name(record.primaryCategory),record.relatedCategories.map(name)).join('、'))}</p>` : ''}<p>已确认错因：${escape(record.labels.map(l => l.name).join('、') || '未标记')}</p></header>
      ${section('原题',a.recognizedQuestion)}${questionFigureUrls.length ? `<div class="question-figures">${questionFigureUrls.map((src,figureIndex)=>`<img src="${src}" alt="第 ${index+1} 题配图 ${figureIndex+1}" />`).join('')}</div>` : ''}${completeness.status === 'needs_review' ? `<div class="warning">${section('题干与小问待核对',completeness.issues.join('\n'))}</div>` : ''}${section('我的原作答',a.originalWorkSummary)}${section('订正痕迹',a.correctionSummary)}
      <section><h2>错因分析与改正建议</h2>${a.errors.length ? a.errors.map((e,i) => `<div class="error"><h3>${i+1}. ${escape(e.label)}${e.certainty === 'needs_confirmation' ? '（待确认）' : ''}</h3>${section('位置与证据',e.location+'\n'+e.evidence)}${section('分析',e.explanation)}${section('下次怎么做',e.advice)}</div>`).join('') : '<p>模型未找到足够证据确认错误，请结合原图核对。</p>'}</section>
      ${section('思路点拨',a.approachGuidance || '')}${solutionSection}<div class="warning">${section('易错警示',a.commonMistakeWarning || a.errors.map(e => e.advice).join('\n') || '核对题目条件、公式及全部情况。')}</div>
      ${section('需要对照原图确认',a.uncertainReadings.join('\n'))}
      ${section('考点延伸',a.knowledgeExtension || '')}
      <p class="meta">分析：${escape(job.result.model)} · ${escape(job.result.effort)}　确认日期：${escape(record.updatedAt.slice(0,10))}${job.review ? `　人工校对：${escape(job.review.updatedAt.slice(0,10))}` : ''}</p>
      ${job.imageIds.map((id,i) => { const img=imageData(id); return `<figure class="original-figure"><figcaption>第 ${index+1} 题 · 原图 ${i+1}：${escape(img.name)}</figcaption><img src="${img.url}" alt="题目原图" /></figure>`; }).join('')}
      </article>`;
  }).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>数学错题本-${records.length}题</title><style>${katexCss}
    *{box-sizing:border-box}body{margin:0;background:#eef1ec;color:#26372e;font:14px/1.8 "Microsoft YaHei","Segoe UI",sans-serif}.toolbar{position:sticky;top:0;z-index:2;background:#fff;border-bottom:1px solid #ddd;padding:14px 24px;display:flex;align-items:center;gap:18px}.toolbar button{padding:10px 18px;background:#236449;color:#fff;border:0;border-radius:5px;cursor:pointer}.toolbar button:disabled{opacity:.5}main{max-width:800px;margin:28px auto;background:white;padding:40px}h1{font-size:24px;line-height:1.4}h2{font-size:16px;margin:18px 0 8px;color:#236449}h3{font-size:14px;margin:12px 0 6px}header{border-bottom:2px solid #236449;padding-bottom:14px}.overline,.meta{font-size:11px;color:#647166}.prose{white-space:pre-wrap;overflow-wrap:anywhere}.question-figures{display:flex;flex-wrap:wrap;justify-content:center;gap:16px;margin:18px 0 22px}.question-figures img{display:block;max-width:100%;max-height:110mm;object-fit:contain}.error{padding-left:14px;border-left:2px solid #d7dfd4}.error h2{font-size:12px;color:#6c7068;margin-top:8px}.warning{background:#fff8e9;border:1px solid #eddfb9;padding:0 14px 14px;margin-top:18px}.katex-display{white-space:normal}.katex{font-size:1.05em}.solution-figure-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:14px}.solution-figure{margin:0;padding:10px;border:1px solid #d7dfd4;border-radius:6px;break-inside:avoid}.solution-figure img{display:block;width:100%;height:auto}.solution-figure figcaption{display:grid;gap:3px;margin:8px 0 0;text-align:left;line-height:1.55}.solution-figure figcaption span{font-size:10px;color:#687469}.original-figure{margin:30px 0;text-align:center}figcaption{font-size:12px;color:#687469;margin-bottom:12px}.original-figure img{max-width:100%;max-height:235mm;object-fit:contain}article+article{margin-top:50px}h1,h2,h3,figcaption{break-after:avoid}p{orphans:3;widows:3}
    @page{size:A4;margin:16mm} @media print{body{background:white;color:#111;font-size:11pt}.toolbar{display:none}main{max-width:none;margin:0;padding:0}article+article{break-before:page;margin-top:0}.question-figures{break-inside:avoid}.question-figures img{max-width:178mm;max-height:110mm}.original-figure{break-before:page;break-inside:avoid;margin:0}.original-figure img{max-width:178mm;max-height:235mm}.solution-figure-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.warning{print-color-adjust:exact}a{color:inherit}} @media(max-width:650px){main{padding:20px;margin:12px}.toolbar{flex-wrap:wrap}.solution-figure-grid{grid-template-columns:1fr}}
    </style></head><body><div class="toolbar"><button id="print" disabled>正在准备图片和公式…</button><span>选择“另存为 PDF”；纸张 A4，建议关闭页眉和页脚。</span></div><main>${body}</main><script>
    const button=document.getElementById('print');button.addEventListener('click',()=>window.print());
    window.addEventListener('load',async()=>{await document.fonts.ready;await Promise.all(Array.from(document.images).map(img=>img.decode().catch(()=>{})));button.disabled=false;button.textContent='保存为 PDF / 打印';});
    </script></body></html>`;
}
