import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { LocalStore } from './local-store.mjs';
import { applyUploadedFigure, ensureAutomaticFigures, figureAutomaticStatus, figureBatchStatus, figureChannelFor, packGeminiFigureBatches, pendingFigureJobs, startFigureBatch } from '../lib/automatic-figures.mjs';
import { redrawFiguresBatch } from './redraw.mjs';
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

test('server batch only processes the selected confirmed problems',async t=>{
  const {store,job}=await fixture(t);
  const other=store.addJob({imageIds:job.imageIds,model:'test',effort:'low',note:''});
  const now=new Date().toISOString();
  const resultJson=title=>JSON.stringify({analysis:{title,recognizedQuestion:'如图，求BD的长。'}});
  store.db.prepare("UPDATE jobs SET status='completed',result_json=? WHERE id=?").run(resultJson('已选题目'),job.id);
  store.db.prepare("UPDATE jobs SET status='completed',result_json=? WHERE id=?").run(resultJson('未选题目'),other.id);
  const confirm=store.db.prepare("INSERT INTO confirmed_problems(job_id,primary_category,confirmed_at,updated_at,difficulty) VALUES(?,?,?,?,'medium')");
  confirm.run(job.id,'cat',now,now);confirm.run(other.id,'cat',now,now);
  store.state=store.readState();
  const called=[];
  const started=startFigureBatch(store,{jobIds:[job.id],generate:async(images,model,effort,question)=>{called.push(question);return result();}});
  assert.equal(started.total,1);
  while(figureBatchStatus().running)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(called.length,1);
  assert.equal(figureBatchStatus().done,1);
  assert.deepEqual(pendingFigureJobs(store,[job.id]),[]);
  assert.deepEqual(pendingFigureJobs(store).map(item=>item.job.id),[other.id]);
});

test('server batch ignores a failed cache and uses the newly selected provider',async t=>{
  const {store,job}=await fixture(t);
  const now=new Date().toISOString();
  store.db.prepare("UPDATE jobs SET status='completed',result_json=? WHERE id=?").run(JSON.stringify({analysis:{title:'失败后切换通道',recognizedQuestion:'如图，求BD的长。'}}),job.id);
  store.db.prepare("INSERT INTO confirmed_problems(job_id,primary_category,confirmed_at,updated_at,difficulty) VALUES(?,?,?,?,'medium')").run(job.id,'cat',now,now);
  store.state=store.readState();
  await assert.rejects(ensureAutomaticFigures(store,job,'如图，求BD的长。',{generate:async()=>{throw new Error('旧通道额度不足');}}),/旧通道额度不足/);
  const providers=[];
  const started=startFigureBatch(store,{provider:'minimax',jobIds:[job.id],generate:async(images,model,effort,question,provider)=>{providers.push(provider);return result();}});
  assert.equal(started.total,1);
  while(figureBatchStatus().running)await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(providers,['minimax']);
  assert.equal(figureBatchStatus().done,1);
  assert.equal(figureBatchStatus().failed,0);
  assert.deepEqual(figureBatchStatus().items.map(item=>item.status),['completed']);
  assert.doesNotMatch(store.db.prepare('SELECT notes FROM automatic_figures WHERE job_id=?').get(job.id).notes,/^失败：/);
});

test('server batch exposes queued, running, and completed item states',async t=>{
  const {store,job}=await fixture(t);
  const extra=[store.addJob({imageIds:job.imageIds,model:'test',effort:'low',note:''}),store.addJob({imageIds:job.imageIds,model:'test',effort:'low',note:''})];
  const all=[job,...extra],now=new Date().toISOString();
  const update=store.db.prepare("UPDATE jobs SET status='completed',result_json=? WHERE id=?");
  const confirm=store.db.prepare("INSERT INTO confirmed_problems(job_id,primary_category,confirmed_at,updated_at,difficulty) VALUES(?,?,?,?,'medium')");
  all.forEach((item,index)=>{
    update.run(JSON.stringify({analysis:{title:`状态题${index+1}`,recognizedQuestion:'如图，求BD的长。'}}),item.id);
    confirm.run(item.id,'cat',now,now);
  });
  store.state=store.readState();
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let startedCalls=0,resolveStarted;
  const twoStarted=new Promise(resolve=>{resolveStarted=resolve;});
  startFigureBatch(store,{jobIds:all.map(item=>item.id),generate:async()=>{
    startedCalls+=1;
    if(startedCalls===2)resolveStarted();
    await gate;
    return result();
  }});
  await twoStarted;
  assert.deepEqual(figureBatchStatus().items.map(item=>item.status),['running','running','queued']);
  release();
  while(figureBatchStatus().running)await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(figureBatchStatus().items.map(item=>item.status),['completed','completed','completed']);
});

test('a forced batch supersedes an in-flight old channel without stale overwrite',async t=>{
  const {store,job}=await fixture(t);
  const now=new Date().toISOString();
  const question='如图，求BD的长。';
  store.db.prepare("UPDATE jobs SET status='completed',result_json=? WHERE id=?").run(JSON.stringify({analysis:{title:'并发切换通道',recognizedQuestion:question}}),job.id);
  store.db.prepare("INSERT INTO confirmed_problems(job_id,primary_category,confirmed_at,updated_at,difficulty) VALUES(?,?,?,?,'medium')").run(job.id,'cat',now,now);
  store.state=store.readState();
  let releaseOld;
  let oldStarted;
  const oldGate=new Promise(resolve=>{releaseOld=resolve;});
  const oldReady=new Promise(resolve=>{oldStarted=resolve;});
  const old=ensureAutomaticFigures(store,job,question,{generate:async(images,model,effort,question,provider)=>{
    assert.equal(provider,'codex');
    oldStarted();
    return oldGate.then(()=>({status:'ready',notes:'旧结果',figures:[{imageIndex:0,elements:[{type:'line',x:1,y:1,x2:2,y2:2,rx:0,ry:0,text:'',d:''}]}]}));
  }});
  await oldReady;
  let newProvider;
  startFigureBatch(store,{provider:'minimax',jobIds:[job.id],generate:async(images,model,effort,question,provider)=>{
    newProvider=provider;
    return {status:'ready',notes:'新结果',figures:[{imageIndex:0,elements:[{type:'line',x:10,y:10,x2:20,y2:20,rx:0,ry:0,text:'',d:''}]}]};
  }});
  while(figureBatchStatus().running)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(newProvider,'minimax');
  assert.equal(figureStore(store).get(job.id)[0].elements[0].x,10);
  releaseOld();
  await assert.rejects(old,/新的重绘任务替代/);
  assert.equal(figureStore(store).get(job.id)[0].elements[0].x,10);
  assert.equal(store.db.prepare('SELECT notes FROM automatic_figures WHERE job_id=?').get(job.id).notes,'新结果');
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

test('figureAutomaticStatus reports saved, pending, ready, and failed without calling any model', async t => {
  const { store, job } = await fixture(t);
  assert.equal(figureAutomaticStatus(store, job, '如图，求BD').status, 'saved');
  figureStore(store).save(job.id, []);
  assert.equal(figureAutomaticStatus(store, job, '如图，求BD').status, 'pending');
  await assert.rejects(ensureAutomaticFigures(store, job, '如图，求BD', { generate: async () => ({ status: 'uncertain', notes: '模糊', figures: [] }) }));
  const failed = figureAutomaticStatus(store, job, '如图，求BD');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.ready, false);
  await ensureAutomaticFigures(store, job, '如图，求BD', { generate: async () => result(), force: true });
  const ready = figureAutomaticStatus(store, job, '如图，求BD');
  assert.equal(ready.status, 'ready');
  assert.equal(ready.ready, true);
});

test('figureChannelFor applies explicit Gemini model and effort overrides', () => {
  const channel = figureChannelFor(
    { provider: 'codex', model: 'gpt-5', effort: 'high' },
    { provider: 'gemini', model: 'gemini-3.1-pro-preview', effort: 'medium' },
  );
  assert.deepEqual(channel, { provider: 'gemini', model: 'gemini-3.1-pro-preview', effort: 'medium' });
});

test('packGeminiFigureBatches groups multiple questions up to question and image limits', async t => {
  const { store, image, bytes } = await fixture(t);
  const img2 = store.addImage('two.png', bytes);
  const img3 = store.addImage('three.png', bytes);
  const entries = [
    { job: { id: 'j1', imageIds: [image.id] }, question: '如图1' },
    { job: { id: 'j2', imageIds: [image.id, img2.id] }, question: '如图2' },
    { job: { id: 'j3', imageIds: [img3.id] }, question: '如图3' },
  ];
  // Shared image.id is deduplicated: 3 questions with 3 unique images fit in 1 batch when limit >= 3.
  const oneChunk = packGeminiFigureBatches(entries, store, { maxQuestions: 8, maxImages: 12 });
  assert.equal(oneChunk.length, 1);
  assert.equal(oneChunk[0].length, 3);
  // With maxImages=2, j1+j2 use {image, img2} (2 images), j3 starts a second chunk.
  const twoChunks = packGeminiFigureBatches(entries, store, { maxQuestions: 8, maxImages: 2 });
  assert.equal(twoChunks.length, 2);
  assert.equal(twoChunks[0].length, 2);
  assert.equal(twoChunks[1].length, 1);
});

test('redrawFiguresBatch deduplicates shared photos and remaps global imageIndex to local index', async t => {
  const { store, image, bytes } = await fixture(t);
  const image2 = store.addImage('second.png', bytes);
  let sentImageCount = 0;
  const response = await redrawFiguresBatch(
    [
      { images: [store.imagePath(image.id)], question: '如图1', title: '第1题' },
      { images: [store.imagePath(image.id), store.imagePath(image2.id)], question: '如图2', title: '第2题' },
    ],
    'gemini-4-neon',
    'high',
    'gemini',
    {
      gemini: async opts => {
        sentImageCount = opts.images.length;
        return {
          data: {
            results: [
              { itemIndex: 0, status: 'ready', notes: 'ok1', figures: [{ imageIndex: 0, elements: result().figures[0].elements }] },
              { itemIndex: 1, status: 'ready', notes: 'ok2', figures: [{ imageIndex: 1, elements: result().figures[0].elements }] },
            ],
          },
        };
      },
    },
  );
  assert.equal(sentImageCount, 2);
  assert.equal(response.results.length, 2);
  assert.equal(response.results[0].figures[0].imageIndex, 0);
  assert.equal(response.results[1].figures[0].imageIndex, 1);
});

test('startFigureBatch with gemini groups multiple questions in one call and falls back on batch failure', async t => {
  const { store, job } = await fixture(t);
  const job2 = store.addJob({ imageIds: job.imageIds, model: 'test', effort: 'low', note: '' });
  const job3 = store.addJob({ imageIds: job.imageIds, model: 'test', effort: 'low', note: '' });
  const now = new Date().toISOString();
  const update = store.db.prepare("UPDATE jobs SET status='completed',result_json=? WHERE id=?");
  const confirm = store.db.prepare("INSERT INTO confirmed_problems(job_id,primary_category,confirmed_at,updated_at,difficulty) VALUES(?,?,?,?,'medium')");
  [job, job2, job3].forEach((item, idx) => {
    update.run(JSON.stringify({ analysis: { title: `合并题${idx + 1}`, recognizedQuestion: '如图，求BD的长。' } }), item.id);
    confirm.run(item.id, 'cat', now, now);
  });
  store.state = store.readState();

  const batchCalls = [];
  const started = startFigureBatch(store, {
    provider: 'gemini',
    model: 'gemini-3.1-pro-preview',
    effort: 'medium',
    jobIds: [job.id, job2.id, job3.id],
    generateBatch: async (items, model, effort, provider) => {
      batchCalls.push({ count: items.length, model, effort, provider });
      return {
        results: items.map((_, itemIndex) => ({
          itemIndex,
          status: 'ready',
          notes: `batch-${itemIndex}`,
          figures: [{ imageIndex: 0, elements: result().figures[0].elements }],
        })),
      };
    },
  });
  assert.equal(started.batchMode, 'grouped');
  assert.equal(started.total, 3);
  while (figureBatchStatus().running) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(batchCalls.length, 1);
  assert.deepEqual(batchCalls[0], { count: 3, model: 'gemini-3.1-pro-preview', effort: 'medium', provider: 'gemini' });
  assert.equal(figureBatchStatus().done, 3);
  assert.equal(figureBatchStatus().failed, 0);

  // Now verify fallback when batch call fails on new jobs.
  const job4 = store.addJob({ imageIds: job.imageIds, model: 'test', effort: 'low', note: '' });
  const job5 = store.addJob({ imageIds: job.imageIds, model: 'test', effort: 'low', note: '' });
  [job4, job5].forEach((item, idx) => {
    update.run(JSON.stringify({ analysis: { title: `回退题${idx + 1}`, recognizedQuestion: '如图，求CE的长。' } }), item.id);
    confirm.run(item.id, 'cat', now, now);
  });
  store.state = store.readState();
  let singleCalls = 0;
  startFigureBatch(store, {
    provider: 'gemini',
    model: 'gemini-4-neon',
    effort: 'high',
    jobIds: [job4.id, job5.id],
    generateBatch: async () => { throw new Error('模拟合并调用失败'); },
    generate: async () => { singleCalls += 1; return result(); },
  });
  while (figureBatchStatus().running) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(singleCalls, 2);
  assert.equal(figureBatchStatus().done, 2);
  assert.equal(figureBatchStatus().failed, 0);
});
