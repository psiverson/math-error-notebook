import { compactPhoto } from '../../../lib/photo-storage.mjs';
import { withDataAccess } from '../../../lib/handoff-guard.mjs';
import { readFileSync } from 'node:fs';
import { workbench, connection, runQueue, analysisQueueStatus } from '../../../lib/workbench';
import type { Upload, Job } from '../../../lib/types';
import { checkLocalRequest as checkRequest } from '../../../verification/local-store.mjs';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function failure(error: unknown) { return Response.json({ error: error instanceof Error ? error.message : '操作失败' }, { status: 400 }); }
async function handleGET(request: Request) {
  try {
    checkRequest(request);
    const query = new URL(request.url).searchParams;
    if (query.has('image')) {
      const image = workbench.store.getImage(query.get('image')!) as Upload;
      return new Response(new Uint8Array(readFileSync(workbench.store.imagePath(image.id))), { headers: { 'Content-Type': image.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
    if (query.has('connection')) return Response.json(await connection(query.get('provider')||'codex', query.get('refresh')==='1'));
    return Response.json({ images: workbench.store.state.images, jobs: workbench.store.effectiveJobs(), queue: analysisQueueStatus(), ...workbench.store.overview() });
  } catch (error) { return failure(error); }
}
async function handlePOST(request: Request) {
  try {
    checkRequest(request);
    if (Number(request.headers.get('content-length') || 0) > 105 * 1024 * 1024) throw new Error('上传内容过大');
    if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
      const form = await request.formData();
      const files = form.getAll('images');
      if (!files.length || files.length > 5 || files.some(f => typeof f === 'string' || f.size > 20 * 1024 * 1024)) throw new Error('每次上传1至5张图片，每张小于20MB');
      const added: Upload[] = [];
      try {
        for (const entry of files) {
          const file = entry as File;
          added.push(workbench.store.addImage(file.name, await compactPhoto(Buffer.from(await file.arrayBuffer()))));
        }
      } catch (error) {
        added.forEach(i => workbench.store.deleteImage(i.id));
        throw error;
      }
      return Response.json({ images: added });
    }
    const body = await request.json();
    if (body.action === 'sample') {
      if (!['1','4'].includes(body.sample)) throw new Error('样例不存在');
      return Response.json({ images: [workbench.store.addImage(`${body.sample}.jpg`, readFileSync(`${body.sample}.jpg`))] });
    }
    if (body.action === 'analyze') {
      if (typeof body.model !== 'string' || typeof body.effort !== 'string' || typeof body.note !== 'string' || body.note.length > 4000) throw new Error('分析参数无效');
      const provider=body.provider||'codex';
      const { models, authenticated } = await connection(provider);
      if (!authenticated) throw new Error(provider==='gemini'?'请先在终端运行 agy 并登录 Google AI 订阅账号':provider==='magpie'?'请先启动 Magpie 网关并启用视觉模型':provider==='minimax'?'请先配置并验证 MiniMax 订阅 Key':provider==='qwen'?'请先配置千问 API Key':'请先在本机 Codex 中登录');
      const model = models.find(m => m.model === body.model);
      if (!model?.supportedReasoningEfforts.some(e => e.reasoningEffort === body.effort)) throw new Error('模型与思考深度不匹配');
      if (workbench.store.state.jobs.filter((j: Job) => ['queued','running'].includes(j.status)).length >= 5) throw new Error('已有5个任务等待完成，请稍后提交');
      const job = workbench.store.addJob(body);
      void runQueue();
      return Response.json({ job });
    }
    if (body.action === 'delete-analysis') {
      if (typeof body.jobId !== 'string') throw new Error('分析记录编号无效');
      workbench.store.deleteJob(body.jobId);
      runQueue();
      return Response.json({ deletedJobId: body.jobId, jobs: workbench.store.effectiveJobs(), queue: analysisQueueStatus(), ...workbench.store.overview() });
    }
    if (body.action === 'save-review') {
      if (typeof body.jobId !== 'string') throw new Error('分析记录编号无效');
      const job = workbench.store.saveReview(body.jobId, { analysis: body.analysis, version: body.version, expectedCount: body.expectedCount, manuallyVerified: body.manuallyVerified });
      return Response.json({ job, ...workbench.store.overview() });
    }
    if (body.action === 'confirm') {
      if (typeof body.jobId !== 'string' || typeof body.primaryCategory !== 'string' || !Array.isArray(body.relatedCategories) || !Array.isArray(body.labelIds)) throw new Error('确认参数无效');
      return Response.json({ record: workbench.store.confirmJob(body.jobId, body.primaryCategory, body.relatedCategories, body.labelIds), ...workbench.store.overview() });
    }
    if (body.action === 'unconfirm') {
      if (typeof body.jobId !== 'string') throw new Error('分析记录编号无效');
      workbench.store.unconfirmJob(body.jobId);
      return Response.json(workbench.store.overview());
    }
    if (body.action === 'update-difficulty') {
      if (typeof body.jobId !== 'string' || typeof body.difficulty !== 'string') throw new Error('难度参数无效');
      return Response.json({ record: workbench.store.updateDifficulty(body.jobId, body.difficulty), ...workbench.store.overview() });
    }
    if (body.action === 'add-category') {
      if (typeof body.name !== 'string' || typeof body.definition !== 'string') throw new Error('分类参数无效');
      return Response.json({ category: workbench.store.addCategory(body.name, body.definition), ...workbench.store.overview() });
    }
    if (body.action === 'update-category') {
      if (typeof body.id !== 'string' || typeof body.name !== 'string' || typeof body.definition !== 'string') throw new Error('分类参数无效');
      return Response.json({ category: workbench.store.updateCategory(body.id, { name: body.name, definition: body.definition }), ...workbench.store.overview() });
    }
    if (body.action === 'merge-categories') {
      if (typeof body.sourceId !== 'string' || typeof body.targetId !== 'string') throw new Error('分类编号无效');
      workbench.store.mergeCategory(body.sourceId, body.targetId);
      return Response.json(workbench.store.overview());
    }
    if (body.action === 'delete-category') {
      if (typeof body.id !== 'string') throw new Error('分类编号无效');
      workbench.store.deleteCategory(body.id);
      return Response.json(workbench.store.overview());
    }
    if (body.action === 'add-label') {
      if (typeof body.name !== 'string' || typeof body.definition !== 'string') throw new Error('标签参数无效');
      return Response.json({ label: workbench.store.addLabel(body.name, body.definition), ...workbench.store.overview() });
    }
    if (body.action === 'update-label') {
      if (typeof body.id !== 'string') throw new Error('标签编号无效');
      return Response.json({ label: workbench.store.updateLabel(body.id, { name: body.name, definition: body.definition, enabled: body.enabled }), ...workbench.store.overview() });
    }
    if (body.action === 'merge-label') {
      if (typeof body.sourceId !== 'string' || typeof body.targetId !== 'string') throw new Error('标签编号无效');
      workbench.store.mergeLabel(body.sourceId, body.targetId);
      return Response.json(workbench.store.overview());
    }
    throw new Error('未知操作');
  } catch (error) { return failure(error); }
}
async function handleDELETE(request: Request) {
  try {
    checkRequest(request);
    const { id } = await request.json();
    if (typeof id !== 'string') throw new Error('图片编号无效');
    workbench.store.deleteImage(id);
    return Response.json({ deleted: true });
  } catch (error) { return failure(error); }
}

export const GET = withDataAccess(handleGET);

export const POST = withDataAccess(handlePOST);

export const DELETE = withDataAccess(handleDELETE);
