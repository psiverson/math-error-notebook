import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { LocalStore } from './local-store.mjs';
import { applyUploadedFigure, ensureAutomaticFigures, figureBatchStatus, pendingFigureJobs, startFigureBatch } from '../lib/automatic-figures.mjs';
import { figureStore, figureData } from '../lib/figures.mjs';

async function fixture(t) {
  const root=mkdtempSync(path.join(os.tmpdir(),'automatic-figures-'));
  const store=new LocalStore(root);
  t.after(()=>{store.db.close();rmSync(root,{recursive:true,force:true});});
  const bytes=await sharp({create:{width:100,height:100,channels:3,background:'white'}}).png().toBuffer();
  const image=store.addImage('original.png',bytes);
  const job=store.addJob({imageIds:[image.id],model:'test',effort:'low',note:''});
  const crop={kind:'crop',imageId:image.id,crop:{x:0,y:0,w:1,h:1}};
  figureStore(store).save(job.id,[crop]);
  return {store,job,image,bytes,crop};
}
const result=()=>({status:'ready',notes:'',figures:[{imageIndex:0,elements:[{type:'line',x:40,y:40,x2:200,y2:200,rx:0,ry:0,text:'',d:''}]}]});

test('automatic figures replace old crops, deduplicate calls, persist, and regenerate for edited stems',async t=>{
  const {store,job,image,bytes}=await fixture(t);
  let calls=0;
  const generate=async(images,model,effort,question,provider,automatic)=>{
    calls++;assert.deepEqual(images,[store.imagePath(image.id)]);assert.equal(automatic,true);return result();
  };
  const [a,b]=await Promise.all([ensureAutomaticFigures(store,job,'题干',{generate}),ensureAutomaticFigures(store,job,'题干',{generate})]);
  assert.equal(calls,1);assert.deepEqual(a,b);assert.equal(a.figures[0].kind,'redraw');
  assert.match(await figureData(store,a.figures[0]),/^data:image\/svg\+xml;base64,/);
  await ensureAutomaticFigures(store,job,'题干',{generate});assert.equal(calls,1);
  await ensureAutomaticFigures(store,job,'  题干\r\n',{generate});assert.equal(calls,1);
  await ensureAutomaticFigures(store,job,'修改后的题干',{generate});assert.equal(calls,2);
  await ensureAutomaticFigures(store,job,'修改后的题干',{generate,force:true});assert.equal(calls,3);
  assert.deepEqual(readFileSync(store.imagePath(image.id)),bytes);
  assert.deepEqual(figureStore(store).get(job.id),a.figures);
});

test('uncertain and invalid results fail without replacing saved figures',async t=>{
  const {store,job,crop}=await fixture(t);
  for(const draft of [{status:'uncertain',notes:'无法分辨辅助线',figures:[]},{status:'ready',notes:'',figures:[]},{...result(),figures:[{...result().figures[0],imageIndex:9}]}]) {
    await assert.rejects(ensureAutomaticFigures(store,job,'题干',{generate:async()=>draft,force:true}));
    assert.deepEqual(figureStore(store).get(job.id),[crop]);
    assert.match(store.db.prepare('SELECT notes FROM automatic_figures WHERE job_id=?').get(job.id)?.notes||'',/^失败：/);
  }
  await ensureAutomaticFigures(store,job,'题干',{generate:async()=>result(),force:true});
  assert.deepEqual(figureStore(store).get(job.id).map(figure=>figure.kind),['redraw']);
});

test('no-diagram result is cached; manual replacement invalidates clean cache',async t=>{
  const {store,job,crop}=await fixture(t);let calls=0;
  const generate=async()=>{calls++;return {status:'none',notes:'纯文字题',figures:[]};};
  assert.deepEqual((await ensureAutomaticFigures(store,job,'计算',{generate})).figures,[]);
  await ensureAutomaticFigures(store,job,'计算',{generate});assert.equal(calls,1);
  figureStore(store).save(job.id,[crop]);
  await ensureAutomaticFigures(store,job,'计算',{generate});assert.equal(calls,2);
  assert.deepEqual(figureStore(store).get(job.id),[]);
});

test('a stem referring to a diagram cannot silently export without it',async t=>{
  const {store,job}=await fixture(t);
  await assert.rejects(ensureAutomaticFigures(store,job,'如图，在三角形ABC中',{generate:async()=>({status:'none',notes:'',figures:[]})}),/不能导出缺图/);
});

test('multipart form line endings reuse the preview rather than calling the model again',async t=>{
  const {store,job}=await fixture(t);let calls=0;
  const generate=async()=>{calls++;return result();};
  await ensureAutomaticFigures(store,job,'如图\n(1)求长度\n(2)证明',{generate});
  await ensureAutomaticFigures(store,job,'如图\r\n(1)求长度\r\n(2)证明',{generate});
  assert.equal(calls,1);
});

test('an uploaded printed figure is persisted as the question figure without calling the model',async t=>{
  const {store,job}=await fixture(t);
  const uploaded=await sharp({create:{width:240,height:160,channels:3,background:'#f7f7f7'}}).jpeg().toBuffer();
  const applied=await applyUploadedFigure(store,job,'如图，求菱形边长',uploaded);
  assert.equal(applied.figures.length,1);
  assert.equal(applied.figures[0].kind,'file');
  assert.equal(applied.notes,'采用你上传的原题配图');
  assert.match(await figureData(store,applied.figures[0]),/^data:image\/png;base64,/);
  assert.deepEqual(figureStore(store).get(job.id),applied.figures);
  assert.equal(store.db.prepare('SELECT notes FROM automatic_figures WHERE job_id=?').get(job.id).notes,'采用你上传的原题配图');
});

test('server batch covers every confirmed problem and skips the ones already done',async t=>{
  const {store,job}=await fixture(t);
  const now=new Date().toISOString();
  const analysis={title:'批量测试题',recognizedQuestion:'如图，求BD的长。',subquestions:[],expectedSubquestionLabels:[],knowledgePoints:[],warnings:[],source:'',grade:'',questionNumber:'',commonStem:'',sharedSolution:'',diagramNotes:''};
  store.db.prepare("UPDATE jobs SET status='completed', result_json=? WHERE id=?").run(JSON.stringify({analysis}),job.id);
  store.state=store.readState();
  store.db.prepare("INSERT INTO confirmed_problems(job_id,primary_category,confirmed_at,updated_at,difficulty) VALUES(?,?,?,?,'medium')").run(job.id,'cat',now,now);
  assert.equal(pendingFigureJobs(store).length,1);
  let calls=0;
  const generate=async()=>{calls++;return result();};
  const started=startFigureBatch(store,{generate});
  assert.equal(started.total,1);assert.equal(started.running,true);
  while(figureBatchStatus().running) await new Promise(resolve=>setTimeout(resolve,10));
  const status=figureBatchStatus();
  assert.equal(status.done,1);assert.equal(status.failed,0);assert.equal(calls,1);
  assert.equal(pendingFigureJobs(store).length,0);
  assert.equal(startFigureBatch(store,{generate}).total,0);
});

test('a photo the model refuses is remembered instead of asked again',async t=>{
  const {store,job}=await fixture(t);
  let calls=0;
  const generate=async()=>{calls++;return {status:'uncertain',notes:'只有手绘草图',figures:[]};};
  await assert.rejects(ensureAutomaticFigures(store,job,'如图，求BD',{generate}),/只有手绘草图/);
  await assert.rejects(ensureAutomaticFigures(store,job,'如图，求BD',{generate}),/只有手绘草图/);
  assert.equal(calls,1);
  await assert.rejects(ensureAutomaticFigures(store,job,'如图，求BD',{generate,force:true}),/只有手绘草图/);
  assert.equal(calls,2);
});
