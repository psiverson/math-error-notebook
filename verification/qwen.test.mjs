import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import sharp from 'sharp';
import path from 'node:path';
import os from 'node:os';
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
