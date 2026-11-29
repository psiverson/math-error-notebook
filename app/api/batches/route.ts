import { compactPhoto } from '../../../lib/photo-storage.mjs';
import { withDataAccess } from '../../../lib/handoff-guard.mjs';
import { workbench, connection, runQueue, analysisQueueStatus } from '../../../lib/workbench';
import { runBatchQueue } from '../../../lib/batch-workbench';
import { createBatch, listBatches, getBatch, saveCandidates, retryBatch, removeBatch, confirmBatch } from '../../../lib/batch-import.mjs';
import { checkLocalRequest } from '../../../verification/local-store.mjs';
import type { Upload } from '../../../lib/types';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const failure=(error:unknown)=>Response.json({error:error instanceof Error?error.message:'批量导入失败'},{status:400});
function progressSnapshot() {
  return { queue: analysisQueueStatus(), jobsSummary: workbench.store.effectiveJobs().map(job => ({ id: job.id, status: job.status, message: job.message, title: job.result?.analysis.title || '题目分析', model: job.model, effort: job.effort })) };
}
async function handleGET(request:Request) {
  try{checkLocalRequest(request);const id=new URL(request.url).searchParams.get('id');return Response.json({...(id?{batch:getBatch(workbench.store,id)}:{batches:listBatches(workbench.store)}),...progressSnapshot()},{headers:{'Cache-Control':'no-store'}});}
  catch(error){return failure(error);}
}
async function handlePOST(request:Request) {
  try{
    checkLocalRequest(request);
    if(Number(request.headers.get('content-length')||0)>105*1024*1024)throw new Error('批量上传总内容过大');
    if(request.headers.get('content-type')?.startsWith('multipart/form-data')){
      const form=await request.formData(),files=form.getAll('images'),provider=form.get('provider'),model=form.get('model'),effort=form.get('effort'),note=form.get('note');
      if(!files.length||files.length>5||files.some(file=>typeof file==='string'||file.size>20*1024*1024))throw new Error('每批上传1至5张图片，每张小于20MB');
      if(typeof provider!=='string'||typeof model!=='string'||typeof effort!=='string'||typeof note!=='string')throw new Error('批量导入参数无效');
      const available=await connection(provider);if(!available.authenticated)throw new Error(provider==='gemini'?'请先在终端运行 agy 并登录 Google AI 订阅账号':provider==='magpie'?'请先启动 Magpie 网关并启用视觉模型':provider==='minimax'?'请先配置并验证 MiniMax 订阅 Key':provider==='qwen'?'请先配置千问 API Key':'请先在本机 Codex 中登录');
      const selected=available.models.find(item=>item.model===model);if(!selected?.supportedReasoningEfforts.some(item=>item.reasoningEffort===effort))throw new Error('当前模型与思考深度不可用');
      const added:Upload[]=[];
      try{
        for(const entry of files){const file=entry as File;added.push(workbench.store.addImage(file.name,await compactPhoto(Buffer.from(await file.arrayBuffer()))));}
        const batch=createBatch(workbench.store,{sourceImageIds:added.map(image=>image.id),provider,model,effort,note});void runBatchQueue().catch((error:unknown)=>console.error('批量切题调度失败',error));return Response.json({batch},{status:202});
      }catch(error){for(const image of added){try{workbench.store.deleteImage(image.id);}catch{}}throw error;}
    }
    if(Number(request.headers.get('content-length')||0)>1024*1024)throw new Error('切题草稿过大');
    const body=await request.json();if(typeof body.id!=='string')throw new Error('批次编号无效');
    if(body.action==='save')return Response.json({batch:saveCandidates(workbench.store,body.id,body.version,body.candidates)});
    if(body.action==='retry'){const batch=retryBatch(workbench.store,body.id);void runBatchQueue().catch((error:unknown)=>console.error('批量切题调度失败',error));return Response.json({batch},{status:202});}
    if(body.action==='remove')return Response.json(removeBatch(workbench.store,body.id));
    if(body.action==='confirm'){const result=await confirmBatch(workbench.store,body.id,body.version);void runQueue();return Response.json(result);}
    throw new Error('未知批量导入操作');
  }catch(error){return failure(error);}
}

export const GET = withDataAccess(handleGET);

export const POST = withDataAccess(handlePOST);
