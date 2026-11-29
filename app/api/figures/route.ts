import { withDataAccess } from '../../../lib/handoff-guard.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { workbench } from '../../../lib/workbench';
import { checkLocalRequest } from '../../../verification/local-store.mjs';
import { cropBytes, drawingSvg, figureData, figureStore } from '../../../lib/figures.mjs';
import { redrawFigure } from '../../../verification/redraw.mjs';
import { aiScheduler } from '../../../lib/ai-scheduler.mjs';
import { applyAnswerFigures, applyUploadedFigure, ensureAutomaticFigures, figureAutomaticStatus, figureBatchStatus, startFigureBatch, stopFigureBatch } from '../../../lib/automatic-figures.mjs';
import { answerLibraryWorkbench } from '../../../lib/answer-library-workbench';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const active = new Set<string>();
const VALID_PROVIDERS = ['codex','gemini','qwen','minimax','magpie'];
function parseOptionalModel(value:unknown) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 200) throw new Error('配图模型参数无效');
  return value;
}
function parseOptionalEffort(value:unknown) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 32) throw new Error('配图思考深度参数无效');
  return value;
}
async function handleGET(request:Request) {
  try {
    checkLocalRequest(request);
    if(new URL(request.url).searchParams.get('batch')==='1') return Response.json(figureBatchStatus(),{headers:{'Cache-Control':'no-store'}});
    const jobId=new URL(request.url).searchParams.get('job');
    const job=jobId ? workbench.store.effectiveJob(jobId) : null;
    if(!jobId || !job) throw new Error('题目不存在');
    const figures=figureStore(workbench.store).get(jobId);
    const question=job.result?.analysis?.recognizedQuestion || '';
    const automatic=figureAutomaticStatus(workbench.store,job,question);
    return Response.json({figures,previews:await Promise.all(figures.map((f:Parameters<typeof figureData>[1])=>figureData(workbench.store,f))),automatic},{headers:{'Cache-Control':'no-store'}});
  } catch(e) {return Response.json({error:e instanceof Error?e.message:'读取失败'},{status:400});}
}
async function handlePOST(request:Request) {
  let temp:string|undefined; let activeId:string|undefined;
  try {
    checkLocalRequest(request);
    if((request.headers.get('content-type')||'').startsWith('multipart/form-data')) {
      if(Number(request.headers.get('content-length')||0)>8*1024*1024)throw new Error('配图文件过大');
      const form=await request.formData();
      const jobId=form.get('job'), file=form.get('figure');
      if(typeof jobId!=='string'||!jobId)throw new Error('请选择题目');
      if(!(file instanceof File)||!file.type.startsWith('image/')||!file.size||file.size>8*1024*1024)throw new Error('请选择 8MB 以内的图片');
      const job=workbench.store.state.jobs.find(j=>j.id===jobId);
      if(!job?.result)throw new Error('题目不存在');
      const question=workbench.store.effectiveJob(job).result!.analysis.recognizedQuestion;
      const data=await applyUploadedFigure(workbench.store,job,question,Buffer.from(await file.arrayBuffer()));
      return Response.json({...data,previews:await Promise.all(data.figures.map((f:Parameters<typeof figureData>[1])=>figureData(workbench.store,f)))});
    }
    if(Number(request.headers.get('content-length')||0)>1024*1024)throw new Error('配图数据过大');
    const body=await request.json();
    if(body.action==='batch') {
      const jobIds=body.jobIds;
      if(!Array.isArray(jobIds)||!jobIds.length||jobIds.length>200||new Set(jobIds).size!==jobIds.length||jobIds.some((id:unknown)=>typeof id!=='string'||!id||id.length>100))throw new Error('请选择 1–200 道不同的题目后再补齐配图');
      const provider=body.provider;
      if(provider && !VALID_PROVIDERS.includes(provider))throw new Error('配图通道无效');
      const model=parseOptionalModel(body.model);
      const effort=parseOptionalEffort(body.effort);
      const placeholders=jobIds.map(()=>'?').join(',');
      const confirmed=new Set<string>();
      for(const row of workbench.store.db.prepare(`SELECT job_id FROM confirmed_problems WHERE job_id IN (${placeholders})`).all(...jobIds) as {job_id:string}[])confirmed.add(row.job_id);
      if(confirmed.size!==jobIds.length)throw new Error('所选题目已不在错题库，请刷新后重新选择');
      return Response.json(startFigureBatch(workbench.store,{provider,model,effort,answerStore:answerLibraryWorkbench.store,jobIds}));
    }
    if(body.action==='stop') return Response.json(stopFigureBatch());
    const job=workbench.store.state.jobs.find(j=>j.id===body.jobId);
    if(!job?.result)throw new Error('题目不存在');
    if(body.action==='automatic') {
      const question=body.question ?? workbench.store.effectiveJob(job).result!.analysis.recognizedQuestion;
      if(typeof question!=='string' || !question.trim() || question.length>20000)throw new Error('题干无效');
      const provider=body.provider;
      if(provider && !VALID_PROVIDERS.includes(provider))throw new Error('配图通道无效');
      const model=parseOptionalModel(body.model);
      const effort=parseOptionalEffort(body.effort);
      const data=await ensureAutomaticFigures(workbench.store,job,question,{force:body.force===true,provider,model,effort,answerStore:answerLibraryWorkbench.store});
      return Response.json({...data,previews:await Promise.all(data.figures.map((f:Parameters<typeof figureData>[1])=>figureData(workbench.store,f)))});
    }
    if(body.action==='answer') {
      const question=body.question ?? workbench.store.effectiveJob(job).result!.analysis.recognizedQuestion;
      if(typeof question!=='string' || !question.trim() || question.length>20000)throw new Error('题干无效');
      const data=await applyAnswerFigures(workbench.store,job,question,answerLibraryWorkbench.store);
      return Response.json({...data,previews:await Promise.all(data.figures.map((f:Parameters<typeof figureData>[1])=>figureData(workbench.store,f)))});
    }
    if(body.action==='save') {
      const figures=figureStore(workbench.store).save(job.id,body.figures);
      return Response.json({figures,previews:await Promise.all(figures.map(f=>figureData(workbench.store,f)))});
    }
    if(body.action!=='redraw' || !job.imageIds.includes(body.imageId))throw new Error('请选择本题原图');
    if(active.has(job.id))throw new Error('本题正在重绘，请等待完成');
    active.add(job.id);activeId=job.id;
    const bytes=await cropBytes(workbench.store.imagePath(body.imageId),body.crop);
    temp=await mkdtemp(path.join(os.tmpdir(),'math-figure-'));
    const file=path.join(temp,'crop.png');await writeFile(file,bytes);
    const draft=await aiScheduler.run(()=>redrawFigure(file,job.model,job.effort,workbench.store.effectiveJob(job).result!.analysis.recognizedQuestion,job.provider||'codex'));
    return Response.json({elements:draft.elements,notes:draft.notes,preview:`data:image/svg+xml;base64,${Buffer.from(drawingSvg(draft.elements)).toString('base64')}`});
  } catch(e) {return Response.json({error:e instanceof Error?e.message:'配图处理失败'},{status:400});}
  finally {if(activeId)active.delete(activeId);if(temp)await rm(temp,{recursive:true,force:true});}
}

export const GET = withDataAccess(handleGET);

export const POST = withDataAccess(handlePOST);
