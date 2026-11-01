import { withDataAccess } from '../../../lib/handoff-guard.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { workbench } from '../../../lib/workbench';
import { knowledgeTags } from '../../../lib/knowledge-tags.mjs';
import { exportHtml } from '../../../lib/export-html';
import { paperHtml, type PaperQuestion } from '../../../lib/paper-html';
import { printFigureData } from '../../../lib/print-figure.mjs';
import { figureData, figureStore } from '../../../lib/figures.mjs';
import { solutionFigurePreview, solutionFigureStore } from '../../../lib/solution-figures.mjs';
import { ensureAutomaticFigures } from '../../../lib/automatic-figures.mjs';
import { answerLibraryWorkbench } from '../../../lib/answer-library-workbench';
import { validatedPaperQuestion } from '../../../lib/analysis-review.mjs';
import { checkLocalRequest } from '../../../verification/local-store.mjs';
import type { Job, NotebookRecord, Upload } from '../../../lib/types';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
function fontCss() {
  return readFileSync(path.join(process.cwd(),'node_modules/katex/dist/katex.min.css'),'utf8').replace(/url\(fonts\/([^)]*)\)/g, (_,file:string) => `url(data:font/${file.endsWith('woff2')?'woff2':'woff'};base64,${readFileSync(path.join(process.cwd(),'node_modules/katex/dist/fonts',file)).toString('base64')})`);
}
async function questionFigures(job:Job,text:string) {
  const clean = await ensureAutomaticFigures(workbench.store,job,text,{answerStore:answerLibraryWorkbench.store});
  return Promise.all(clean.figures.map(async (figure:Parameters<typeof figureData>[1])=>printFigureData(await figureData(workbench.store,figure))));
}
async function savedQuestionFigures(job:Job) {
  const saved = figureStore(workbench.store).get(job.id);
  return Promise.all(saved.map((figure:Parameters<typeof figureData>[1])=>figureData(workbench.store,figure)));
}
function savedSolutionFigures(jobId:string) {
  return solutionFigureStore(workbench.store).get(jobId).map((figure:Parameters<typeof solutionFigurePreview>[0]) => ({
    title:figure.title,
    caption:figure.caption,
    url:solutionFigurePreview(figure),
  }));
}
function originalImageData(id:string) {
  const image = workbench.store.getImage(id) as Upload;
  return {name:image.name,url:`data:${image.mime};base64,${readFileSync(workbench.store.imagePath(id)).toString('base64')}`};
}
async function handlePOST(request:Request) {
  try {
    checkLocalRequest(request);
    const form = await request.formData();
    const ids = form.getAll('job');
    if (!ids.length || ids.length > 200 || new Set(ids).size !== ids.length) throw new Error('请选择 1–200 道不同的错题');
    const records = workbench.store.records() as NotebookRecord[];
    const categories = workbench.store.categories();
    if (new URL(request.url).searchParams.get('mode') === 'analysis') {
      const exportRecords:NotebookRecord[] = [], exportJobs:Job[] = [], figures:Record<string,string[]> = {}, solutionFigures:Record<string,ReturnType<typeof savedSolutionFigures>> = {};
      for (const id of ids) {
        if (typeof id !== 'string') throw new Error('题目编号无效');
        const record = records.find(r => r.jobId === id);
        if (!record) throw new Error('所选题目已不在错题库，请刷新后重新选择');
        const job = workbench.store.effectiveJob(id) as Job;
        const text = validatedPaperQuestion(job, form.get(`question-${id}`));
        figures[id] = await savedQuestionFigures(job);
        solutionFigures[id] = savedSolutionFigures(id);
        exportRecords.push(record);
        exportJobs.push({...job,result:job.result ? {...job.result,analysis:{...job.result.analysis,recognizedQuestion:text}} : job.result});
      }
      const html = exportHtml(exportRecords,exportJobs,categories,originalImageData,fontCss(),false,figures,solutionFigures);
      return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    }
    const questions:PaperQuestion[] = await Promise.all(ids.map(async id => {
      if (typeof id !== 'string' || !records.some(r => r.jobId === id)) throw new Error('所选题目已不在错题库，请刷新后重新选择');
      const job = workbench.store.effectiveJob(id);
      const suppliedText = form.get(`question-${id}`), layout = form.get(`layout-${id}`);
      const text = validatedPaperQuestion(job, suppliedText);
      if (layout !== 'blank' && layout !== 'long') throw new Error('请选择有效的题目版式');
      const figures = await questionFigures(job,text);
      const record = records.find(r=>r.jobId===id)!;
      const name = (id:string)=>categories.find(c=>c.id===id)?.name || '';
      const knowledge = form.get('knowledge')==='1' ? knowledgeTags(name(record.primaryCategory),record.relatedCategories.map(name)) : [];
      return {text,title:job.result?.analysis.title || '来源未注明',layout,figures,knowledge};
    }));
    return new Response(paperHtml(questions,fontCss()),{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  } catch(error) { return new Response(error instanceof Error ? error.message : '组卷失败',{status:400}); }
}
async function handleGET(request:Request) {
  try {
    checkLocalRequest(request);
    const id = new URL(request.url).searchParams.get('job');
    const all = workbench.store.records() as NotebookRecord[];
    const records = id ? all.filter(r => r.jobId === id) : all;
    if (!records.length) throw new Error('没有可导出的已收录错题');
    const jobs = workbench.store.effectiveJobs() as Job[];
    const figures:Record<string,string[]> = {}, solutionFigures:Record<string,ReturnType<typeof savedSolutionFigures>> = {};
    await Promise.all(records.map(async record => {
      const job = jobs.find(item => item.id === record.jobId);
      if (!job?.result) throw new Error('分析结果不存在，无法导出');
      figures[record.jobId] = await savedQuestionFigures(job);
      solutionFigures[record.jobId] = savedSolutionFigures(record.jobId);
    }));
    const html = exportHtml(records,jobs,workbench.store.categories(),originalImageData,fontCss(),new URL(request.url).searchParams.get('knowledge')==='1',figures,solutionFigures);
    return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  } catch(error) { return new Response(error instanceof Error ? error.message : '导出失败',{status:400}); }
}

export const POST = withDataAccess(handlePOST);

export const GET = withDataAccess(handleGET);
