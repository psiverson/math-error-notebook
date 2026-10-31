import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { compactPhoto } from '../lib/photo-storage.mjs';
test('photo storage bounds dimensions, flattens transparency and rejects invalid bytes', async()=>{
 const input=await sharp({create:{width:4000,height:3000,channels:4,background:'#ffffff00'}}).png().toBuffer();
 const result=await compactPhoto(input), meta=await sharp(result).metadata();
 assert.equal(meta.format,'jpeg'); assert.equal(meta.width,2600); assert.equal(meta.height,1950);
 assert.equal(meta.hasAlpha,false);
 await assert.rejects(()=>compactPhoto(Buffer.from('invalid')));
});
