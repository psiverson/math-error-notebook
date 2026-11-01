import { withDataAccess } from '../../../lib/handoff-guard.mjs';
import { workbench } from '../../../lib/workbench';
import { checkLocalRequest } from '../../../verification/local-store.mjs';
import { aiScheduler } from '../../../lib/ai-scheduler.mjs';
import { generateSolutionFigures } from '../../../verification/solution-figures.mjs';
import { solutionFigurePreview, solutionFigureStore } from '../../../lib/solution-figures.mjs';
import type { SolutionFigure } from '../../../lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const active = new Set<string>();

function responsePayload(figures:SolutionFigure[]) {
  return { figures, previews:figures.map(solutionFigurePreview) };
}

async function handleGET(request:Request) {
  try {
    checkLocalRequest(request);
    const jobId = new URL(request.url).searchParams.get('job');
    if (!jobId || !workbench.store.state.jobs.some(job => job.id === jobId)) throw new Error('题目不存在');
    return Response.json(responsePayload(solutionFigureStore(workbench.store).get(jobId)), {
      headers:{ 'Cache-Control':'no-store' },
    });
  } catch (error) {
    return Response.json({ error:error instanceof Error ? error.message : '读取过程图失败' }, { status:400 });
  }
}

async function handlePOST(request:Request) {
  let activeId:string | undefined;
  try {
    checkLocalRequest(request);
    if (Number(request.headers.get('content-length') || 0) > 1024 * 1024) throw new Error('过程图数据过大');
    const body = await request.json();
    const job = workbench.store.state.jobs.find(item => item.id === body.jobId);
    if (!job?.result) throw new Error('题目不存在或尚未完成分析');
    const figures = solutionFigureStore(workbench.store);
    if (body.action === 'save') return Response.json(responsePayload(figures.save(job.id, body.figures)));
    if (body.action !== 'generate') throw new Error('过程图操作无效');
    if (active.has(job.id)) throw new Error('本题正在生成过程图，请等待完成');
    active.add(job.id);
    activeId = job.id;
    const analysis = workbench.store.effectiveJob(job.id).result!.analysis;
    const generated = await aiScheduler.run(() => generateSolutionFigures({
      images:job.imageIds.map((imageId:string) => workbench.store.imagePath(imageId)),
      model:job.model,
      effort:job.effort,
      question:analysis.recognizedQuestion,
      solution:analysis.correctApproach,
      provider:job.provider || 'codex',
    }));
    return Response.json(responsePayload(generated));
  } catch (error) {
    return Response.json({ error:error instanceof Error ? error.message : '生成过程图失败' }, { status:400 });
  } finally {
    if (activeId) active.delete(activeId);
  }
}

export const GET = withDataAccess(handleGET);
export const POST = withDataAccess(handlePOST);
