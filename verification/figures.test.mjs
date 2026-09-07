import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { LocalStore } from './local-store.mjs';
import { cropBytes, drawingSvg, figureStore } from '../lib/figures.mjs';
test('figure crops persist, preserve original, reject unrelated images and invalid bounds',async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'figure-test-'));let store=new LocalStore(root);
  try{
    const bytes=await sharp({create:{width:200,height:100,channels:3,background:'white'}}).png().toBuffer();
    const image=store.addImage('original.png',bytes),other=store.addImage('other.png',bytes);
    const job=store.addJob({imageIds:[image.id],model:'test',effort:'low',note:''});
    const figure={kind:'crop',imageId:image.id,crop:{x:.25,y:.2,w:.5,h:.5}};
    figureStore(store).save(job.id,[figure]);
    const cropped=await cropBytes(store.imagePath(image.id),figure.crop),meta=await sharp(cropped).metadata();
    assert.equal(meta.width,100);assert.equal(meta.height,50);
    assert.deepEqual(readFileSync(store.imagePath(image.id)),bytes);
    assert.throws(()=>figureStore(store).save(job.id,[{...figure,imageId:other.id}]),/本题/);
    await assert.rejects(cropBytes(store.imagePath(image.id),{x:.9,y:0,w:.5,h:.5}),/范围/);
    store.db.close();store=new LocalStore(root);assert.deepEqual(figureStore(store).get(job.id),[figure]);
    figureStore(store).save(job.id,[]);assert.equal(figureStore(store).get(job.id).length,0);
  }finally{store.db.close();rmSync(root,{recursive:true,force:true});}
});
test('redraw renderer escapes labels and rejects executable SVG input',()=>{
  const label={type:'text',x:20,y:20,x2:0,y2:0,rx:0,ry:0,text:'<script>alert(1)</script>',d:''};
  assert.ok(!drawingSvg([label]).includes('<script>'));
  assert.throws(()=>drawingSvg([{...label,type:'image'}]));
  assert.throws(()=>drawingSvg([{...label,type:'path',d:'M 0 0 <script/>'}]));
});
