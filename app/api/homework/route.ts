import { homeworkWorkbench } from '../../../lib/homework-workbench';
import { connection } from '../../../lib/workbench';
import { checkLocalRequest, imageMime } from '../../../verification/local-store.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const failure = (error: unknown) => Response.json({ error: error instanceof Error ? error.message : '批改操作失败' }, { status: 400 });
export async function GET(request: Request) {
  try {
    checkLocalRequest(request);
    const imageId = new URL(request.url).searchParams.get('image');
    const { store } = homeworkWorkbench;
    if (imageId) {
      const image = store.getImage(imageId);
      return new Response(new Uint8Array(store.imageBytes(imageId)), { headers: { 'Content-Type': image.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
    return Response.json({ images: store.listImages(), jobs: store.listJobs() });
  } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  try {
    checkLocalRequest(request);
    const { store, queue } = homeworkWorkbench;
    if (request.headers.get('content-type')?.includes('multipart/form-data')) {
      if (Number(request.headers.get('content-length') || 0) > 105 * 1024 * 1024) throw new Error('上传总大小超过限制');
      const form = await request.formData(), role = form.get('role'), files = form.getAll('images');
      if (!['student', 'teacher'].includes(String(role)) || !files.length || files.length > (role === 'student' ? 1 : 5)) throw new Error('作业需一张图片，教师答案需1至5张图片');
      const prepared = [];
      for (const file of files) {
        if (!(file instanceof File) || !file.size || file.size > 20 * 1024 * 1024) throw new Error('每张图片需不超过20MB');
        const bytes = Buffer.from(await file.arrayBuffer()); imageMime(bytes); prepared.push({ file, bytes });
      }
      return Response.json({ images: prepared.map(({ file, bytes }) => store.addImage(String(role), file.name, bytes)) });
    }
    const body = await request.json();
    if (body.action === 'cancel') {
      if (typeof body.jobId !== 'string') throw new Error('批改任务编号无效');
      return Response.json({ job: queue.cancel(body.jobId) });
    }
    if (body.action !== 'grade') throw new Error('未知批改操作');
    const config = await connection(body.provider);
    if (!config.authenticated || !config.models.some(item => item.model === body.model && item.supportedReasoningEfforts.some(e => e.reasoningEffort === body.effort))) throw new Error('请检查模型连接和思考深度');
    const job = store.addJob(body);
    void queue.run();
    return Response.json({ job });
  } catch (error) { return failure(error); }
}
