import { withDataAccess } from '../../../lib/handoff-guard.mjs';
import { publicQwenSettings, saveQwenSettings, qwenJson } from '../../../verification/qwen.mjs';
import { checkLocalRequest } from '../../../verification/local-store.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
async function handleGET(request:Request) {
  try{checkLocalRequest(request);return Response.json(publicQwenSettings(),{headers:{'Cache-Control':'no-store'}});}
  catch(e){return Response.json({error:e instanceof Error?e.message:'配置读取失败'},{status:400});}
}
async function handlePOST(request:Request) {
  try{
    checkLocalRequest(request);
    if(Number(request.headers.get('content-length')||0)>4096)throw new Error('配置内容过大');
    const body=await request.json();
    if(body.action==='save')return Response.json(saveQwenSettings(body),{headers:{'Cache-Control':'no-store'}});
    if(body.action==='test'){
      const config=publicQwenSettings();
      await qwenJson({images:[],model:config.model,effort:'standard',system:'仅按要求返回JSON。',prompt:'连接测试，请返回 {"ok":"yes"}。',schema:{type:'object',properties:{ok:{type:'string',enum:['yes']}},required:['ok'],additionalProperties:false},timeout:45000,maxOutputTokens:256});
      return Response.json({message:'千问 Responses 连接测试通过（文本与 JSON）；图片识别效果以实际分析为准。'});
    }
    throw new Error('未知配置操作');
  }catch(e){return Response.json({error:e instanceof Error?e.message:'配置操作失败'},{status:400});}
}

export const GET = withDataAccess(handleGET);

export const POST = withDataAccess(handlePOST);
