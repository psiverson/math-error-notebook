import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import sharp from 'sharp';
import path from 'node:path';
import os from 'node:os';
import {getEventListeners} from 'node:events';
import {qwenJson,qwenImageContent,finalQwenText,saveQwenSettings,publicQwenSettings,qwenSettings,QWEN_BASE_URL,QWEN_LEGACY_URL} from './qwen.mjs';
import {LocalStore} from './local-store.mjs';
const schema={type:'object',properties:{answer:{type:'string'}},required:['answer'],additionalProperties:false};
const options={images:['1.jpg'],model:'qwen3.8-flash',effort:'thinking',system:'数学分析',prompt:'提取题干',schema};
const settings={apiKey:'fake-test-secret',baseUrl:QWEN_BASE_URL};
const output=text=>({status:'completed',output:[{type:'reasoning',summary:[{text:'do not save reasoning'}]},{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text}]}],usage:{total_tokens:15}});
test('oversized PNG with jpg name uses a bounded transmission copy and preserves source',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'qwen-image-test-'));
  try {
    const png=await sharp({create:{width:120,height:160,channels:3,background:'white'}}).png().toBuffer();
    const source=Buffer.concat([png,Buffer.alloc(16*1024*1024)]),file=path.join(root,'photo.jpg');writeFileSync(file,source);
    const content=await qwenImageContent(file);assert.match(content.image_url,/^data:image\/jpeg;base64,/);assert.ok(content.image_url.length<20*1024*1024);
    const metadata=await sharp(Buffer.from(content.image_url.split(',')[1],'base64')).metadata();assert.equal(metadata.width,120);assert.equal(metadata.height,160);assert.deepEqual(readFileSync(file),source);
    await assert.rejects(qwenJson(options,{settings,fetch:async()=>Response.json({code:'BadRequest.TooLarge',message:'fake-test-secret'},{status:400})}),e=>e.message.includes('大小限制')&&!e.message.includes('fake-test-secret'));
  }finally{rmSync(root,{recursive:true,force:true});}
});
test('Qwen Responses sends images and thinking directly, returns final JSON only',async()=>{
  let called=0;
  const result=await qwenJson(options,{settings,fetch:async(url,init)=>{
    called++;assert.equal(url,QWEN_BASE_URL+'/responses');assert.equal(init.headers.Authorization,'Bearer fake-test-secret');assert.equal(init.redirect,'error');
    const body=JSON.parse(init.body);assert.equal(body.model,'qwen3.8-flash');assert.equal(body.enable_thinking,true);assert.equal(body.store,false);assert.equal(body.stream,false);assert.equal(body.tools,undefined);
    assert.equal(body.input[0].content[0].type,'input_image');assert.match(body.input[0].content[0].image_url,/^data:image\/jpeg;base64,/);assert.ok(!init.body.includes(settings.apiKey));
    return Response.json(output('{"answer":"题干内容"}'));
  }});
  assert.equal(called,1);assert.deepEqual(result,{data:{answer:'题干内容'},usage:{total_tokens:15}});assert.ok(!JSON.stringify(result).includes('reasoning'));
});
test('Qwen rejects incomplete, invalid structure, upstream secrets and missing credentials',async()=>{
  assert.throws(()=>finalQwenText({...output('{"answer":"x"}'),status:'incomplete'}),/未完成/);
  await assert.rejects(qwenJson(options,{settings,fetch:async()=>Response.json(output('{"wrong":"x"}'))}),/格式/);
  await assert.rejects(qwenJson(options,{settings,fetch:async()=>Response.json(output('not json'))}),/JSON/);
  await assert.rejects(qwenJson(options,{settings,fetch:async()=>new Response('fake-test-secret',{status:401})}),e=>e.message.includes('401')&&!e.message.includes('fake-test-secret'));
  await assert.rejects(qwenJson(options,{settings:{...settings,apiKey:''},fetch:()=>{throw new Error('must not call');}}),/API Key/);
  await assert.rejects(qwenJson(options,{settings:{...settings,baseUrl:'https://example.com'},fetch:()=>{throw new Error('must not call');}}),/地址/);
});
test('Qwen local configuration preserves key without exposing it and supports supplied legacy endpoint',()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'qwen-config-test-'));
  try{
    saveQwenSettings({model:'qwen3.8-flash',apiKey:'fake-test-secret',baseUrl:QWEN_LEGACY_URL},root);
    assert.deepEqual(publicQwenSettings(root),{model:'qwen3.8-flash',baseUrl:QWEN_LEGACY_URL,configured:true});
    saveQwenSettings({model:'qwen3.8-flash',apiKey:''},root);assert.equal(qwenSettings(root).apiKey,'fake-test-secret');
    assert.throws(()=>saveQwenSettings({model:'valid',apiKey:'secret',baseUrl:'https://example.com'},root));
  }finally{rmSync(root,{recursive:true,force:true});}
});
test('existing jobs migrate to Codex, new Qwen channel survives a restart',()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'qwen-store-test-'));let store=new LocalStore(root);
  try{
    const image=store.addImage('1.jpg',readFileSync('1.jpg'));const old=store.addJob({imageIds:[image.id],model:'existing',effort:'high',note:''});
    store.db.exec('ALTER TABLE jobs DROP COLUMN provider');store.db.close();store=new LocalStore(root);
    assert.equal(store.state.jobs.find(j=>j.id===old.id).provider,'codex');
    const job=store.addJob({provider:'qwen',imageIds:[image.id],model:'qwen3.8-flash',effort:'thinking',note:''});
    store.db.close();store=new LocalStore(root);assert.equal(store.state.jobs.find(j=>j.id===job.id).provider,'qwen');
    assert.throws(()=>store.addJob({provider:'invalid',imageIds:[image.id],model:'x',effort:'high',note:''}),/通道/);
  }finally{store.db.close();rmSync(root,{recursive:true,force:true});}
});

const fakeImage=async()=>({type:'input_image',image_url:'data:image/jpeg;base64,AA=='});
const isStopped=error=>error.name==='AbortError'&&error.message==='已停止本次请求'&&!error.cause;
const flush=async()=>{for(let i=0;i<6;i++)await Promise.resolve();};

test('pre-aborted Qwen skips image reads and HTTP without leaking cancellation reasons',async()=>{
  const controller=new AbortController();controller.abort(new Error('private reason'));
  let started=0;
  await assert.rejects(qwenJson({...options,signal:controller.signal},{settings,imageContent:async()=>{started++;},fetch:async()=>{started++;}}),isStopped);
  await assert.rejects(qwenImageContent('must-not-exist.jpg',{signal:controller.signal}),isStopped);
  assert.equal(started,0);assert.equal(getEventListeners(controller.signal,'abort').length,0);
});

test('cancel during image preparation rejects promptly and never sends its late prepared image',async()=>{
  const controller=new AbortController();let finishImage,fetches=0,imageSignal;
  const pending=qwenJson({...options,signal:controller.signal},{settings,imageContent:(file,{signal})=>{imageSignal=signal;return new Promise(resolve=>{finishImage=resolve;});},fetch:async()=>{fetches++;}});
  controller.abort('private reason');await assert.rejects(pending,isStopped);
  assert.equal(imageSignal.aborted,true);assert.equal(fetches,0);assert.equal(getEventListeners(controller.signal,'abort').length,0);
  finishImage(await fakeImage());await flush();assert.equal(fetches,0);
});

test('cancel aborts the actual fetch signal and handles its delayed rejection',async()=>{
  const controller=new AbortController();let fetchSignal,rejectFetch;
  let markStarted;const started=new Promise(resolve=>{markStarted=resolve;});
  const pending=qwenJson({...options,signal:controller.signal},{settings,imageContent:fakeImage,fetch:(url,init)=>{fetchSignal=init.signal;markStarted();return new Promise((resolve,reject)=>{rejectFetch=reject;});}});
  await started;assert.equal(fetchSignal.aborted,false);controller.abort(new Error('secret'));
  await assert.rejects(pending,isStopped);assert.equal(fetchSignal.aborted,true);assert.equal(fetchSignal.reason.message,'已停止本次请求');
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
  rejectFetch(new TypeError('late network failure'));await flush();
});

test('cancel while reading the response body wins over a late successful JSON body',async()=>{
  const controller=new AbortController();let resolveBody,fetchSignal;
  let markStarted;const started=new Promise(resolve=>{markStarted=resolve;});
  const pending=qwenJson({...options,signal:controller.signal},{settings,imageContent:fakeImage,fetch:async(url,init)=>{fetchSignal=init.signal;return {ok:true,json:()=>new Promise(resolve=>{resolveBody=resolve;markStarted();})};}});
  await started;assert.equal(typeof resolveBody,'function');controller.abort();
  await assert.rejects(pending,isStopped);assert.equal(fetchSignal.aborted,true);resolveBody(output('{"answer":"late result"}'));await flush();
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
});

test('timeout keeps its own error category and aborts an unresponsive fetch',async()=>{
  let fetchSignal;
  await assert.rejects(qwenJson({...options,timeout:10},{settings,imageContent:fakeImage,fetch:(url,init)=>{fetchSignal=init.signal;return new Promise(()=>{});}}),error=>error.name!=='AbortError'&&error.message==='千问请求超时，请稍后重试');
  assert.equal(fetchSignal.aborted,true);
});

test('successful Qwen calls clean abort hooks and cancellation timers',async()=>{
  const controller=new AbortController();let fetchSignal;
  const result=await qwenJson({...options,signal:controller.signal,timeout:20},{settings,imageContent:fakeImage,fetch:async(url,init)=>{fetchSignal=init.signal;return Response.json(output('{"answer":"done"}'));}});
  assert.equal(result.data.answer,'done');assert.equal(getEventListeners(controller.signal,'abort').length,0);
  controller.abort();assert.equal(fetchSignal.aborted,false);
  await new Promise(resolve=>setTimeout(resolve,30));assert.equal(fetchSignal.aborted,false);
});
