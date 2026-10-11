import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { imageMime } from './local-store.mjs';
export const QWEN_BASE_URL='https://dashscope.aliyuncs.com/compatible-mode/v1';
export const QWEN_LEGACY_URL='https://dashscope.aliyuncs.com/api/v2/apps/protocols/compatible-mode/v1';
export function validateModel(model) {
  if(typeof model!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,159}$/.test(model))throw new Error('请填写有效的千问模型 ID');
  return model;
}
export function qwenSettings(root='data') {
  let saved={};
  try{saved=JSON.parse(readFileSync(path.join(root,'qwen-settings.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw new Error('千问本机配置无法读取，请检查配置文件');}
  const baseUrl=saved.baseUrl||QWEN_BASE_URL;
  if(![QWEN_BASE_URL,QWEN_LEGACY_URL].includes(baseUrl))throw new Error('千问接口地址无效');
  return {baseUrl,model:validateModel(saved.model||process.env.QWEN_MODEL||'qwen3.8-flash'),apiKey:saved.apiKey||process.env.DASHSCOPE_API_KEY||''};
}
export function publicQwenSettings(root='data') {
  const {baseUrl,model,apiKey}=qwenSettings(root);return {baseUrl,model,configured:Boolean(apiKey)};
}
export function saveQwenSettings({model,apiKey,baseUrl=QWEN_BASE_URL},root='data') {
  validateModel(model);
  if(![QWEN_BASE_URL,QWEN_LEGACY_URL].includes(baseUrl))throw new Error('仅支持指定的阿里云接口地址');
  if(typeof apiKey!=='string' || apiKey.length>512 || /\s/.test(apiKey))throw new Error('API Key 格式无效，不应包含空格或换行');
  const previous=qwenSettings(root);
  mkdirSync(root,{recursive:true});
  const file=path.join(root,'qwen-settings.json'),temp=path.join(root,`qwen-settings-${randomUUID()}.tmp`);
  writeFileSync(temp,JSON.stringify({baseUrl,model,apiKey:apiKey||previous.apiKey}),{mode:0o600});renameSync(temp,file);
  return publicQwenSettings(root);
}
export function modelOutputError(message) { return Object.assign(new Error(message),{code:'MODEL_OUTPUT_DATA'}); }
export function validateOutput(value,schema,location='结果') {
  const invalid=()=>{throw modelOutputError(`模型返回格式不符合要求：${location}，请重试`);};
  if(schema.type==='object') {
    if(!value || typeof value!=='object' || Array.isArray(value))invalid();
    if((schema.required||[]).some(k=>!Object.hasOwn(value,k)))invalid();
    for(const [key,item] of Object.entries(value)) {
      if(!schema.properties[key]){if(schema.additionalProperties===false)invalid();continue;}
      validateOutput(item,schema.properties[key],`${location}.${key}`);
    }
  } else if(schema.type==='array') {
    if(!Array.isArray(value) || value.length>1000)invalid();
    value.forEach((v,i)=>validateOutput(v,schema.items,`${location}[${i}]`));
  } else if(schema.type==='string') {if(typeof value!=='string' || value.length>50000)invalid();}
  else if(schema.type==='boolean') {if(typeof value!=='boolean')invalid();}
  else if(schema.type==='number'||schema.type==='integer') {if(typeof value!=='number' || !Number.isFinite(value) || (schema.type==='integer'&&!Number.isInteger(value)) || (schema.minimum!==undefined&&value<schema.minimum) || (schema.maximum!==undefined&&value>schema.maximum))invalid();}
  if(schema.enum && !schema.enum.includes(value))invalid();
  return value;
}
// Only final assistant messages are used. Reasoning items never enter our records.
export function finalQwenText(response) {
  if(response?.status!=='completed')throw new Error(response?.status==='incomplete'?'千问输出达到限制或未完成，请缩小范围后重试':'千问输出未正常完成，请重试');
  if(!Array.isArray(response.output))throw modelOutputError('千问响应格式异常');
  const messages=response.output.filter(item=>item.type==='message' && item.role==='assistant');
  if(messages.some(item=>item.status && item.status!=='completed'))throw new Error('千问消息未完成');
  const content=messages.flatMap(item=>item.content||[]).filter(item=>item.type==='output_text').map(item=>item.text).join('\n');
  if(!content.trim())throw modelOutputError('千问没有返回分析内容');
  return content;
}
function stoppedError() {
  const error=new Error('已停止本次请求');error.name='AbortError';return error;
}
function checkStopped(signal) {
  if(signal?.aborted)throw stoppedError();
}
export async function qwenImageContent(file,{signal}={}) {
  checkStopped(signal);
  let bytes=readFileSync(file),mime=imageMime(bytes);
  const limit=20*1024*1024;
  const fits=()=>Math.ceil(bytes.length/3)*4+`data:${mime};base64,`.length<limit;
  if(!fits()) {
    bytes=await sharp(bytes).flatten({background:'#fff'}).jpeg({quality:90}).toBuffer();mime='image/jpeg';
    checkStopped(signal);
    if(!fits())bytes=await sharp(bytes).resize({width:4096,height:4096,fit:'inside',withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
  }
  checkStopped(signal);
  if(!fits())throw new Error('图片压缩后仍超过千问单张20MB传输限制，请分成多张照片');
  return {type:'input_image',image_url:`data:${mime};base64,${bytes.toString('base64')}`};
}
export async function qwenJson({images=[],model,effort='thinking',system,prompt,schema,timeout=600000,maxOutputTokens=32768,signal=undefined}, options={}) {
  checkStopped(signal);
  const settings=options.settings||qwenSettings();
  if(!settings.apiKey)throw new Error('请先在千问 API 配置中保存 API Key');
  validateModel(model);
  if(!['standard','thinking'].includes(effort))throw new Error('千问仅支持普通或深度思考模式');
  if(![QWEN_BASE_URL,QWEN_LEGACY_URL].includes(settings.baseUrl))throw new Error('千问接口地址无效');
  if(!Number.isFinite(timeout)||timeout<=0)throw new Error('千问等待时限无效');
  const controller=new AbortController();let timedOut=false,rejectStopped;
  const stopped=new Promise((resolve,reject)=>{rejectStopped=reject;});stopped.catch(()=>{});
  const interrupted=()=>rejectStopped(signal?.aborted?stoppedError():new Error('千问请求超时，请稍后重试'));
  const cancel=()=>controller.abort(stoppedError());
  controller.signal.addEventListener('abort',interrupted,{once:true});
  signal?.addEventListener('abort',cancel,{once:true});
  const timer=setTimeout(()=>{timedOut=true;controller.abort(new Error('千问请求超时'));},timeout);
  const wait=async promise=>{const result=await Promise.race([promise,stopped]);checkStopped(signal);if(timedOut)throw new Error('千问请求超时，请稍后重试');return result;};
  let response;
  try{
    checkStopped(signal);
    const content=await wait(Promise.all(images.map(async file=>{checkStopped(controller.signal);const image=await (options.imageContent||qwenImageContent)(file,{signal:controller.signal});checkStopped(controller.signal);return image;})));
    content.push({type:'input_text',text:prompt});
    checkStopped(signal);
    response=await wait((options.fetch||fetch)(`${settings.baseUrl}/responses`,{method:'POST',redirect:'error',signal:controller.signal,headers:{Authorization:`Bearer ${settings.apiKey}`,'Content-Type':'application/json'},body:JSON.stringify({model,instructions:`${system}\n仅输出JSON对象，不输出Markdown。必须满足以下JSON Schema：${JSON.stringify(schema)}`,input:[{role:'user',content}],stream:false,store:false,enable_thinking:effort==='thinking',max_output_tokens:maxOutputTokens})}));
    if(!response.ok){let detail;try{detail=await wait(response.json());}catch{checkStopped(signal);if(timedOut)throw new Error('千问请求超时，请稍后重试');}const help={401:'API Key 无效或地域不匹配',403:'无权访问该模型，请检查开通状态',404:'模型或接口不存在',429:'额度不足或请求过于频繁',400:'请求参数不受支持，请核对模型的图片、JSON和思考模式支持'};const tooLarge=detail?.code==='BadRequest.TooLarge'||detail?.error?.code==='BadRequest.TooLarge';throw new Error(`千问请求失败（HTTP ${response.status}）：${tooLarge?'图片或请求数据超过接口大小限制，请减少照片数量或分开提交':help[response.status]||'服务暂时不可用，请稍后重试'}`);}
    let result;try{result=await wait(response.json());}catch(e){checkStopped(signal);if(timedOut||e.name==='TimeoutError'||e.name==='AbortError')throw e;throw new Error('千问接口返回格式异常');}
    const text=finalQwenText(result),usage=result.usage;
    let value;try{value=JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g,''));}catch{throw modelOutputError('千问未返回有效 JSON，请重试或改用普通模式');}
    const data=validateOutput(value,schema);checkStopped(signal);return {data,usage};
  }catch(e){
    if(signal?.aborted)throw stoppedError();
    if(timedOut||e.name==='TimeoutError'||e.name==='AbortError')throw new Error('千问请求超时，请稍后重试');
    // Never echo upstream bodies, headers, or fetch URLs that could contain credentials.
    if(e instanceof TypeError)throw new Error('无法连接千问接口，请检查本机网络');
    throw e;
  }finally{
    clearTimeout(timer);signal?.removeEventListener('abort',cancel);controller.signal.removeEventListener('abort',interrupted);
  }
}
