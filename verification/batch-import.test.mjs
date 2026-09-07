import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { LocalStore } from './local-store.mjs';
import { createBatch,getBatch,listBatches,saveCandidates,confirmBatch,removeBatch,setBatchProgress } from '../lib/batch-import.mjs';
import { mapDetectedCandidates } from './segment.mjs';

const candidate=(id,imageId,title='题目')=>({id,title,confidence:'medium',note:'核对边界',parts:[{imageId,x:.1,y:.2,w:.5,h:.4}]});
test('automatic cut mapping supports many questions per photo and one question across photos',()=>{
  const images=[{id:'first'},{id:'second'}],raw={note:'',candidates:[
    {title:'一题',confidence:'high',note:'',parts:[{imageIndex:0,x:0,y:0,w:1,h:.45}]},
    {title:'跨页题',confidence:'low',note:'跨两页',parts:[{imageIndex:0,x:0,y:.5,w:1,h:.5},{imageIndex:1,x:0,y:0,w:1,h:1}]},
  ]};
  const mapped=mapDetectedCandidates(raw,images);assert.equal(mapped.length,2);assert.deepEqual(mapped[1].parts.map(part=>part.imageId),['first','second']);assert.notEqual(mapped[0].id,mapped[1].id);
  assert.throws(()=>mapDetectedCandidates({note:'',candidates:[{...raw.candidates[0],parts:[{imageIndex:0,x:.8,y:0,w:.4,h:1}]}]},images),/范围/);
});
test('batch draft persists edits, rejects stale writes, then creates ordered derived jobs without changing sources',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'batch-import-test-'));let store=new LocalStore(root);
  try{
    const bytes=await sharp({create:{width:300,height:200,channels:3,background:'white'}}).png().toBuffer();
    const first=store.addImage('one.png',bytes),second=store.addImage('two.png',bytes);
    let batch=createBatch(store,{sourceImageIds:[first.id,second.id],provider:'qwen',model:'qwen3.8-flash',effort:'thinking',note:'第二张续页'});
    setBatchProgress(store,batch.id,'failed','改为手动切题');batch=getBatch(store,batch.id);
    const draft=[candidate('11111111-1111-4111-8111-111111111111',first.id,'第一题'),{...candidate('22222222-2222-4222-8222-222222222222',first.id,'跨页第二题'),parts:[{imageId:first.id,x:.55,y:0,w:.45,h:1},{imageId:second.id,x:0,y:0,w:1,h:1}]}];
    batch=saveCandidates(store,batch.id,batch.version,draft);assert.equal(batch.status,'review');assert.equal(batch.candidates.length,2);
    assert.throws(()=>saveCandidates(store,batch.id,batch.version-1,draft),/其他页面/);
    const result=await confirmBatch(store,batch.id,batch.version);assert.equal(result.jobs.length,2);assert.deepEqual(result.jobs.map(job=>job.note.includes('批量导入候选题')), [true,true]);
    assert.equal(result.jobs[0].provider,'qwen');assert.equal(result.jobs[1].imageIds.length,2);assert.equal(getBatch(store,batch.id).status,'confirmed');
    assert.deepEqual(readFileSync(store.imagePath(first.id)),bytes);assert.deepEqual(readFileSync(store.imagePath(second.id)),bytes);
    const derived=store.state.images.filter(image=>image.sourceImageId);assert.equal(derived.length,3);assert.deepEqual(derived.map(image=>image.sourceImageId),[first.id,first.id,second.id]);
    assert.throws(()=>store.deleteImage(first.id),/批量切题/);store.close();store=new LocalStore(root);assert.equal(getBatch(store,batch.id).jobIds.length,2);assert.equal(store.state.images.filter(image=>image.sourceImageId).length,3);
  }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
test('interrupted batches become retryable and removing a draft preserves source copies',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'batch-recovery-test-'));let store=new LocalStore(root);
  try{
    const image=store.addImage('source.jpg',readFileSync('1.jpg'));const batch=createBatch(store,{sourceImageIds:[image.id],provider:'codex',model:'test',effort:'low',note:''});store.close();store=new LocalStore(root);
    assert.equal(listBatches(store)[0].status,'failed');removeBatch(store,batch.id);assert.equal(listBatches(store).length,0);assert.ok(store.getImage(image.id));
  }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
