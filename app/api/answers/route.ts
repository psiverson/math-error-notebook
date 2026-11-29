import { withDataAccess } from '../../../lib/handoff-guard.mjs';
import { answerLibraryWorkbench } from '../../../lib/answer-library-workbench';
import { connection } from '../../../lib/workbench';
import { checkLocalRequest } from '../../../verification/local-store.mjs';
import { answerFileMime, prepareAnswerDocument, ANSWER_MAX_UPLOAD, ANSWER_MAX_PAGES } from '../../../lib/answer-documents.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const failure = (error:unknown) => Response.json({error:error instanceof Error ? error.message : '答案库操作失败'}, {status:error instanceof Error && 'status' in error && error.status === 409 ? 409 : 400});
function overview() {
  const {store,queue} = answerLibraryWorkbench;
  return {documents:store.listDocuments(), problems:store.listProblems(), queue:queue.status()};
}
async function checkedRecognitionSettings(provider:unknown, model:unknown, effort:unknown) {
  if (typeof provider !== 'string' || !['codex','gemini','qwen','minimax','magpie'].includes(provider) || typeof model !== 'string' || !model.trim() || model.length > 200 || typeof effort !== 'string' || !effort.trim() || effort.length > 30) throw new Error('识别参数无效');
  const config = await connection(provider);
  if (!config.authenticated) throw new Error(provider === 'gemini' ? '请先在终端运行 agy 并登录 Google AI 订阅账号' : provider === 'magpie' ? '请先启动 Magpie 网关并启用视觉模型' : provider === 'minimax' ? '请先配置并验证 MiniMax 订阅 Key' : provider === 'qwen' ? '请先配置千问 API Key' : '请先在本机 Codex 中登录');
  if (!config.models.some(item=>item.model===model && item.supportedReasoningEfforts.some(item=>item.reasoningEffort===effort))) throw new Error('当前模型或思考深度不可用，请在模型设置中重新选择');
  return {provider,model,effort};
}
function checkedExecutionMode(executionMode:unknown = 'batch') {
  if (executionMode !== 'batch' && executionMode !== 'single') throw new Error('识别执行方式无效');
  return executionMode;
}
async function handleGET(request:Request) {
  try {
    checkLocalRequest(request);
    const params = new URL(request.url).searchParams, {store} = answerLibraryWorkbench;
    const pageId = params.get('page'), originalId = params.get('original'), versionId = params.get('versions');
    if (pageId) {
      const page = store.getPage(pageId);
      return new Response(new Uint8Array(store.pageBytes(pageId)), {headers:{'Content-Type':page.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
    }
    if (originalId) {
      const original = store.getOriginal(originalId);
      return new Response(new Uint8Array(store.originalBytes(originalId)), {headers:{'Content-Type':original.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Disposition':`inline; filename*=UTF-8''${encodeURIComponent(original.name)}`}});
    }
    if (versionId) return Response.json({versions:store.getVersions(versionId)}, {headers:{'Cache-Control':'no-store'}});
    return Response.json(overview(), {headers:{'Cache-Control':'no-store'}});
  } catch (error) { return failure(error); }
}
async function handlePOST(request:Request) {
  try {
    checkLocalRequest(request);
    const {store,queue} = answerLibraryWorkbench;
    if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
      if (Number(request.headers.get('content-length') || 0) > ANSWER_MAX_UPLOAD + 1024 * 1024) throw new Error('每次导入总大小不得超过100MB');
      const form = await request.formData(), entries = form.getAll('files');
      if (!entries.length || entries.length > ANSWER_MAX_PAGES || entries.some(file=>!(file instanceof File))) throw new Error(`请选择1至${ANSWER_MAX_PAGES}份答案材料`);
      if (entries.length > 1 && form.get('grouped') !== '1') throw new Error('多份 PDF 或独立图片请分开导入；连续照片请勾选合并');
      let total = 0;
      const files = [];
      for (const entry of entries) {
        const file = entry as File;
        total += file.size;
        if (!file.size || file.size > 50 * 1024 * 1024 || total > ANSWER_MAX_UPLOAD) throw new Error('文件为空或超过上传大小限制');
        const bytes = Buffer.from(await file.arrayBuffer()), mime = answerFileMime(bytes);
        if (mime !== 'application/pdf' && file.size > 20 * 1024 * 1024) throw new Error('每张图片需不超过20MB');
        if (entries.length > 1 && mime === 'application/pdf') throw new Error('每份 PDF 独立导入；只有连续照片可以合并');
        files.push({ name:file.name, mime, bytes });
      }
      const duplicate = store.findDuplicateDocument(files);
      if (duplicate) return Response.json({document:duplicate,duplicate:true});
      const prepared = await prepareAnswerDocument(files);
      return Response.json(store.addDocument(prepared), {status:201});
    }
    const text = await request.text();
    if (Buffer.byteLength(text) > 3 * 1024 * 1024) throw new Error('答案校对内容过大');
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('答案库操作参数无效');
    if (body.action === 'pause') { queue.pause(); return Response.json(overview()); }
    if (body.action === 'resume') { queue.resume(); return Response.json(overview()); }
    if (body.action === 'cancelAll') {
      const stopAll = queue.cancelAll();
      return Response.json({...overview(), stopAll});
    }
    if (body.action === 'changeQueuedModel') {
      const settings = await checkedRecognitionSettings(body.provider, body.model, body.effort);
      const modelChange = store.changeQueuedModel(settings);
      return Response.json({...overview(), modelChange});
    }
    if (typeof body.id !== 'string') throw new Error('答案资料编号无效');
    if (body.action === 'cancel') return Response.json({document:queue.cancel(body.id)});
    if (body.action === 'deleteDocument') { queue.cancel(body.id); return Response.json(store.deleteDocument(body.id)); }
    if (body.action === 'deleteProblem') return Response.json(store.deleteProblem(body.id));
    if (body.action === 'addProblem') {
      const problem = store.addProblem(body.id, body.content);
      return Response.json({problem,document:store.getDocument(body.id)}, {status:201});
    }
    if (body.action === 'saveProblem') return Response.json({problem:store.saveProblem(body.id, body.version, body.content, body.reviewStatus)});
    if (body.action === 'recognize' || body.action === 'reRecognize' || body.action === 'retry') {
      // Local imports, editing and cancellation do not depend on the model login.
      const executionMode = checkedExecutionMode(body.executionMode);
      const saved = body.action === 'retry' ? store.getDocument(body.id) : undefined;
      const provider = saved?.provider || body.provider, model = saved?.model || body.model, effort = saved?.effort || body.effort;
      const options = {...await checkedRecognitionSettings(provider, model, effort),note:body.note || '',executionMode};
      const document = body.action === 'retry' ? store.retryRecognition(body.id, {executionMode}) : body.action === 'reRecognize' ? store.reRecognize(body.id, options) : store.createRecognition(body.id, options);
      void queue.run().catch(()=>{});
      return Response.json({document}, {status:202});
    }
    throw new Error('未知答案库操作');
  } catch (error) { return failure(error); }
}

export const GET = withDataAccess(handleGET);

export const POST = withDataAccess(handlePOST);
