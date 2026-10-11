import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { answerFileMime, prepareAnswerDocument } from '../lib/answer-documents.mjs';

// Minimal deterministic PDF fixture; no private source materials or model requests.
export function samplePdf(count = 2) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const kids = Array.from({length:count},(_,i)=>`${4+i*2} 0 R`).join(' ');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${count} >>`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let i=0;i<count;i++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5+i*2} 0 R >>`);
    const content=`BT /F1 20 Tf 30 440 Td (Question ${i+1}: x + 2 = 5) Tj 0 -40 Td (Solution: x = 3) Tj ET\n0 0 1 RG 30 200 200 140 re S\n`;
    objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`);
  }
  let source='%PDF-1.4\n', offsets=[0];
  objects.forEach((item,index)=>{ offsets.push(Buffer.byteLength(source)); source+=`${index+1} 0 obj\n${item}\nendobj\n`; });
  const start=Buffer.byteLength(source);
  source+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n${offsets.slice(1).map(offset=>`${String(offset).padStart(10,'0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(source);
}

test('PDF converts every page locally, preserving dimensions and visual marks',async()=>{
  const input=samplePdf(), messages=[];
  const result=await prepareAnswerDocument([{name:'two-problems.pdf',bytes:input}],{onProgress:msg=>messages.push(msg)});
  assert.equal(result.originals[0].mime,'application/pdf');
  assert.deepEqual(result.originals[0].bytes,input);
  assert.equal(result.pages.length,2); assert.equal(messages.length,2);
  for (const page of result.pages) {
    assert.equal(page.width,1200); assert.equal(page.height,1500);
    const meta=await sharp(page.bytes).metadata(); assert.equal(meta.format,'png');
    const {data}=await sharp(page.bytes).removeAlpha().raw().toBuffer({resolveWithObject:true});
    assert.ok(data.some(value=>value<100),'Printed text and drawing must be present, not an empty page');
  }
});
test('grouped images retain originals and canonical rotation-aware page order',async()=>{
  const first=await sharp({create:{width:30,height:20,channels:3,background:'#e22'}}).withMetadata({orientation:6}).jpeg().toBuffer();
  const second=await sharp({create:{width:10,height:40,channels:3,background:'#2e2'}}).png().toBuffer();
  const result=await prepareAnswerDocument([{name:'a.jpg',bytes:first},{name:'b.png',bytes:second}]);
  assert.equal(result.pages.length,2); assert.deepEqual(result.pages.map(p=>[p.width,p.height]),[[20,30],[10,40]]);
  assert.equal(result.originals.length,2); assert.equal(result.originals[0].mime,'image/jpeg');
});
test('bad and oversized PDFs fail before any library record exists',async()=>{
  await assert.rejects(prepareAnswerDocument([{name:'bad.pdf',bytes:Buffer.from('%PDF-broken')}]),/PDF/);
  await assert.rejects(prepareAnswerDocument([{name:'21pages.pdf',bytes:samplePdf(21)}]),/最多 20 页/);
  await assert.rejects(prepareAnswerDocument([{name:'big.pdf',bytes:Buffer.alloc(51*1024*1024,'%PDF-')}]),/50MB/);
});
test('mixed PDFs cannot accidentally combine; file type is detected by content',async()=>{
  await assert.rejects(prepareAnswerDocument([{name:'a.pdf',bytes:samplePdf()},{name:'b.pdf',bytes:samplePdf()}]),/独立导入/);
  assert.equal(answerFileMime(samplePdf()),'application/pdf');
  assert.throws(()=>answerFileMime(Buffer.from('not an image')),/仅支持/);
  await assert.rejects(prepareAnswerDocument([{name:'broken.png',bytes:Buffer.from([137,80,78,71,13,10,26,10,0,0])}]),/无法解码/);
});
