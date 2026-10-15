import { withDataAccess } from '../../../lib/handoff-guard.mjs';
import { publicMiniMaxSettings, saveMiniMaxSettings, refreshMiniMaxSettings } from '../../../verification/minimax.mjs';
import { miniMaxModels } from '../../../lib/minimax-models';
import { checkLocalRequest } from '../../../verification/local-store.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'no-store'};
function configuration() {
  const config=publicMiniMaxSettings();
  return {...config,models:miniMaxModels(config.models,config.model)};
}
async function handleGET(request:Request) {
  try { checkLocalRequest(request); return Response.json(configuration(),{headers}); }
  catch(error){return Response.json({error:error instanceof Error?error.message:'MiniMax 配置读取失败'},{status:400,headers});}
}
async function handlePOST(request:Request) {
  try {
    checkLocalRequest(request);
    if(Number(request.headers.get('content-length')||0)>4096)throw new Error('配置内容过大');
    const text=await request.text();
    if(Buffer.byteLength(text)>4096)throw new Error('配置内容过大');
    const body=JSON.parse(text);
    if(!body || typeof body!=='object' || Array.isArray(body))throw new Error('配置参数无效');
    if(body.action==='save'){
      await saveMiniMaxSettings(body);
      return Response.json(configuration(),{headers});
    }
    if(body.action==='test'){
      const config=await refreshMiniMaxSettings();
      return Response.json({subscriptionVerified:config.subscriptionVerified && config.available,available:config.available,message:config.entitlementMessage+'；未发送题目或模型推理请求。'}, {headers});
    }
    throw new Error('未知 MiniMax 配置操作');
  }catch(error){return Response.json({error:error instanceof Error?error.message:'MiniMax 配置操作失败'},{status:400,headers});}
}

export const GET = withDataAccess(handleGET);

export const POST = withDataAccess(handlePOST);
