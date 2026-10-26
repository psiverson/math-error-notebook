import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {LocalStore} from './local-store.mjs';
import {AnswerLibraryStore} from '../lib/answer-library-store.mjs';
import {recoverAnswerDeletions} from '../lib/answer-deletion.mjs';
import {writePackage,unpackPackage} from '../lib/handoff.mjs';

if(process.argv[2]==='crash-delete') {
  const local=new LocalStore(process.argv[3]);
  const answers=new AnswerLibraryStore(local.db,process.argv[3]);
  if(process.argv[5]==='before-commit') {
    const rename=fs.renameSync;fs.renameSync=(...args)=>{rename(...args);process.exit(71);};
  }else fs.unlinkSync=()=>process.exit(72);
  answers.deleteDocument(process.argv[4]);
}else {
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'answer-deletion-recovery-'));
  let local=new LocalStore(root),answers=new AnswerLibraryStore(local.db,root);
  const bytes=Buffer.from('original-pdf'),page=Buffer.from('rendered-page');
  const {document:doc}=answers.addDocument({name:'测试.pdf',originals:[{name:'测试.pdf',mime:'application/pdf',bytes}],pages:[{bytes:page,width:20,height:20,mime:'image/png'}]});
  const files=[answers.pagePath(doc.pages[0].id),answers.originalPath(doc.originals[0].id)];
  t.after(()=>{if(local.db.open)local.close();fs.rmSync(root,{recursive:true,force:true});});
  return {root,doc,files,bytes,page,get local(){return local;},get answers(){return answers;},reopen(){if(local.db.open)local.close();local=new LocalStore(root);answers=new AnswerLibraryStore(local.db,root);}};
}
async function exported(f){
  const file=path.join(f.root,`${randomUUID()}.mathhandoff`);
  const manifest=await writePackage(f.local.db,f.root,file);
  assert.ok(manifest.files.every(file=>!file.path.includes('.delete-')&&!file.path.includes('.trash')));
  await unpackPackage(file,path.join(f.root,`preview-${randomUUID()}`));
  return manifest;
}
for(const phase of ['before-commit','after-commit'])test(`真实子进程在${phase}退出，重启恢复且可交接`,async t=>{
  const f=fixture(t);f.local.close();
  const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'crash-delete',f.root,f.doc.id,phase],{encoding:'utf8'});
  assert.equal(child.status,phase==='before-commit'?71:72,child.stderr);
  f.reopen();
  if(phase==='before-commit'){
    assert.equal(f.answers.getDocument(f.doc.id).pages.length,1);
    assert.deepEqual(fs.readFileSync(f.files[0]),f.page);assert.deepEqual(fs.readFileSync(f.files[1]),f.bytes);
  }else{assert.throws(()=>f.answers.getDocument(f.doc.id),/不存在/);f.files.forEach(file=>assert.equal(fs.existsSync(file),false));}
  await exported(f);
});
test('提交后 EPERM 不误报删除失败，交接成功且下次清理重试',async t=>{
  const f=fixture(t),unlink=fs.unlinkSync;
  t.mock.method(console,'warn',()=>{});
  const mock=t.mock.method(fs,'unlinkSync',file=>{if(String(file).includes('answer-delete-'))throw Object.assign(new Error('locked'),{code:'EPERM'});return unlink(file);});
  assert.deepEqual(f.answers.deleteDocument(f.doc.id),{id:f.doc.id,deleted:true});
  assert.ok(fs.readdirSync(path.join(f.root,'.trash')).length);
  await exported(f);mock.mock.restore();f.reopen();
  assert.deepEqual(fs.readdirSync(path.join(f.root,'.trash')),[]);
});
for(const committed of [false,true])test(`兼容旧版回收目录：事务${committed?'已提交':'未提交'}`,async t=>{
  const f=fixture(t),trash=path.join(f.answers.root,`.delete-${f.doc.id}-${randomUUID()}`);
  fs.mkdirSync(trash);f.files.forEach((file,i)=>fs.renameSync(file,path.join(trash,String(i))));
  if(committed){f.local.db.prepare('DELETE FROM answer_pages WHERE document_id=?').run(f.doc.id);f.local.db.prepare('DELETE FROM answer_originals WHERE document_id=?').run(f.doc.id);f.local.db.prepare('DELETE FROM answer_documents WHERE id=?').run(f.doc.id);}
  f.reopen();assert.equal(fs.existsSync(trash),false);
  if(!committed)assert.deepEqual(fs.readFileSync(f.files[0]),f.page);
  await exported(f);
});
test('旧版已提交的回收文件仍被占用时导出可用，未知文件仍被拒绝',async t=>{
  const f=fixture(t),trash=path.join(f.answers.root,`.delete-${randomUUID()}-${randomUUID()}`);
  fs.mkdirSync(trash);fs.writeFileSync(path.join(trash,'0'),'deleted');
  const unlink=fs.unlinkSync;t.mock.method(console,'warn',()=>{});
  t.mock.method(fs,'unlinkSync',file=>{if(String(file).includes('.delete-'))throw new Error('EPERM');return unlink(file);});
  await exported(f);
  fs.writeFileSync(path.join(f.answers.root,'unknown.txt'),'unknown');
  await assert.rejects(()=>exported(f),/未识别文件/);
});
test('未提交的旧回收目录恢复失败时明确报错，不能静默丢失原图',async t=>{
  const f=fixture(t),trash=path.join(f.answers.root,`.delete-${f.doc.id}-${randomUUID()}`);
  fs.mkdirSync(trash);fs.renameSync(f.files[0],path.join(trash,'0'));
  const rename=fs.renameSync;t.mock.method(fs,'renameSync',(a,b)=>{if(a===path.join(trash,'0'))throw new Error('EPERM');return rename(a,b);});
  assert.throws(()=>recoverAnswerDeletions(f.local.db,f.root,{strict:true}),/原图恢复未完成/);
  assert.ok(fs.existsSync(path.join(trash,'0')));
});
}
