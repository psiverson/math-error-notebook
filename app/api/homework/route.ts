import { compactPhoto } from '../../../lib/photo-storage.mjs';
import { answerFileMime, renderPdf } from '../../../lib/answer-documents.mjs';
import { withDataAccess } from '../../../lib/handoff-guard.mjs';
import { homeworkWorkbench } from '../../../lib/homework-workbench';
import { connection } from '../../../lib/workbench';
import { checkLocalRequest, imageMime } from '../../../verification/local-store.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const failure = (error: unknown) => Response.json({ error: error instanceof Error ? error.message : '批改操作失败' }, { status: 400 });
async function handleGET(request: Request) {
  try {
    checkLocalRequest(request);
    const imageId = new URL(request.url).searchParams.get('image');
    const { store } = homeworkWorkbench;
    const params = new URL(request.url).searchParams;
    if (params.has('referenceJob') || params.has('diagram')) {
      if (imageId || !params.has('referenceJob') || !params.has('diagram') || !/^(0|[1-9][0-9]*)$/.test(params.get('diagram') || '')) throw new Error('教师答案图形请求无效');
      const jobId = params.get('referenceJob')!, index = Number(params.get('diagram'));
      return new Response(new Uint8Array(store.diagramBytes(jobId, index)), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
    if (imageId) {
      const image = store.getImage(imageId);
      return new Response(new Uint8Array(store.imageBytes(imageId)), { headers: { 'Content-Type': image.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
    return Response.json({ images: store.listImages(), jobs: store.listJobs() });
  } catch (error) { return failure(error); }
}
async function handlePOST(request: Request) {
  try {
    checkLocalRequest(request);
    const { store, queue } = homeworkWorkbench;
    if (request.headers.get('content-type')?.includes('multipart/form-data')) {
      if (Number(request.headers.get('content-length') || 0) > 105 * 1024 * 1024) throw new Error('上传总大小超过限制');
      const form = await request.formData(), role = form.get('role'), files = form.getAll('images');
      const limit = role === 'student' ? 20 : role === 'teacher' ? 20 : role === 'paper' ? 20 : 0;
      if (!['student', 'teacher', 'paper'].includes(String(role)) || !files.length || files.length > limit) throw new Error('图片数量超出限制');
      const prepared = [];
      const roleName = role === 'student' ? '答题卡' : role === 'teacher' ? '参考答案' : '原试卷';
      for (const file of files) {
        if (!(file instanceof File) || !file.size || file.size > 20 * 1024 * 1024) throw new Error('每张图片需不超过20MB');
        const rawName = typeof file.name === 'string' ? file.name.trim() : '';
        const fileName: string = rawName && rawName !== 'undefined' ? rawName : `${roleName}${prepared.length + 1}.jpg`;
        const raw = Buffer.from(await file.arrayBuffer());
        if (answerFileMime(raw) === 'application/pdf') {
          if (raw.length > 50 * 1024 * 1024) throw new Error('每份 PDF 需不超过50MB');
          const pages = await renderPdf(raw);
          pages.forEach((page, index) => prepared.push({ file: { name: `${fileName.replace(/\.pdf$/i, '')} 第${index + 1}页.png` }, bytes: page.bytes }));
          continue;
        }
        const bytes = await compactPhoto(raw); imageMime(bytes); prepared.push({ file: { name: fileName }, bytes });
      }
      return Response.json({ images: prepared.map(({ file, bytes }) => store.addImage(String(role), file.name, bytes)) });
    }
    const body = await request.json();
    if (body.action === 'review-question') {
      return Response.json({ job: store.reviewQuestion(body.jobId, { questionLabel: body.questionLabel, outcome: body.outcome, reason: body.reason }) });
    }
    if (body.action === 'update-exam-duration') {
      return Response.json({ job: store.updateExamDuration(body.jobId, body.questionNumber, body.minutes) });
    }
    if (body.action === 'cancel') {
      if (typeof body.jobId !== 'string') throw new Error('批改任务编号无效');
      return Response.json({ job: queue.cancel(body.jobId) });
    }
    if (body.action !== 'grade') throw new Error('未知批改操作');
    if (body.answerSource === 'library' || ['teacherProblemIds', 'teacherAnswers', 'libraryDiagramImages', 'libraryDiagrams', 'referenceResolution', 'snapshots', 'preparedReferences'].some(key => Object.hasOwn(body, key))) {
      throw new Error('批改仅接受上传的答案图片，不接受客户端提供的库题、答案正文或图形路径');
    }
    const config = await connection(body.provider);
    if (!config.authenticated || !config.models.some(item => item.model === body.model && item.supportedReasoningEfforts.some(e => e.reasoningEffort === body.effort))) throw new Error('请检查模型连接和思考深度');
    const job = await store.addJob({
      studentImageId: body.studentImageId, studentImageIds: body.studentImageIds, teacherImageIds: body.teacherImageIds,
      provider: body.provider, model: body.model, effort: body.effort, note: body.note, checkin: body.checkin, exam: body.exam,
    });
    void queue.run();
    return Response.json({ job });
  } catch (error) { return failure(error); }
}

export const GET = withDataAccess(handleGET);

export const POST = withDataAccess(handlePOST);
