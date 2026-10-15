import { withDataAccess } from '../../../lib/handoff-guard.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { workbench } from '../../../lib/workbench';
import { checkLocalRequest } from '../../../verification/local-store.mjs';
import { cropBytes, drawingSvg, figureData, figureStore } from '../../../lib/figures.mjs';
import { redrawFigure } from '../../../verification/redraw.mjs';
import { aiScheduler } from '../../../lib/ai-scheduler.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const active = new Set<string>();
async function handleGET(request:Request) {
  try {
    checkLocalRequest(request);
    const jobId=new URL(request.url).searchParams.get('job');
    if(!jobId || !workbench.store.state.jobs.some(j=>j.id===jobId)) throw new Error('题目不存在');
    const figures=figureStore(workbench.store).get(jobId);
    return Response.json({figures,previews:await Promise.all(figures.map((f:Parameters<typeof figureData>[1])=>figureData(workbench.store,f)))},{headers:{'Cache-Control':'no-store'}});
  } catch(e) {return Response.json({error:e instanceof Error?e.message:'读取失败'},{status:400});}
}
async function handlePOST(request:Request) {
  let temp:string|undefined; let activeId:string|undefined;
  try {
    checkLocalRequest(request);
    if(Number(request.headers.get('content-length')||0)>1024*1024)throw new Error('配图数据过大');
    const body=await request.json();
    const job=workbench.store.state.jobs.find(j=>j.id===body.jobId);
    if(!job?.result)throw new Error('题目不存在');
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
