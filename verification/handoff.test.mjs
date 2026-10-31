import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,copyFileSync,renameSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {LocalStore} from './local-store.mjs';
import {AnswerLibraryStore} from '../lib/answer-library-store.mjs';
import {HomeworkStore} from '../lib/homework-store.mjs';
import {snapshot,writePackage,unpackPackage,importPackage,readHistory,relationship,assertIdle,recoverHandoff,receivePackage} from '../lib/handoff.mjs';
import {exclusively,withDataAccess} from '../lib/handoff-guard.mjs';
import {figureStore,figureData,saveFigureFile,figureFilePath} from '../lib/figures.mjs';
import sharp from 'sharp';

const jpeg=Buffer.from([255,216,255,1,2,3]);
test('上传配图随交接恢复，缺失文件阻止生成不完整交接包',async t=>{
  const a=fixture(t),b=fixture(t);
  const figures=figureStore(a.store);figureStore(b.store);
  const image=a.store.addImage('题目.jpg',jpeg);
  const job=a.store.addJob({imageIds:[image.id],model:'test',effort:'high',note:''});
  job.status='completed';a.store.save();
  const png=await sharp({create:{width:20,height:30,channels:3,background:'white'}}).png().toBuffer();
  const fileId=await saveFigureFile(a.root,png);
  figures.save(job.id,[{kind:'file',fileId}]);
  const original=await figureData(a.store,figures.get(job.id)[0]);
  const pkg=await exported(a);
  assert.ok(pkg.manifest.files.some(file=>file.path===`figures/${fileId}.png`));
  await apply(b,await staged(b,pkg));
  assert.equal(await figureData(b.store,figureStore(b.store).get(job.id)[0]),original);
  rmSync(figureFilePath(a.root,fileId));
  await assert.rejects(()=>exported(a),/缺少/);
});
function fixture(t){
  const root=mkdtempSync(path.join(os.tmpdir(),'math-handoff-test-'));
  const store=new LocalStore(root),answers=new AnswerLibraryStore(store.db,root);answers.recoverInterrupted();const homework=new HomeworkStore(store.db,root,{answerStore:answers});
  t.after(()=>{if(store.db.open)store.db.close();rmSync(root,{recursive:true,force:true});});return {root,store,answers,homework};
}
async function current(f){const dir=path.join(f.root,'.handoff-tmp',randomUUID());try{return (await snapshot(f.store.db,f.root,dir)).manifest;}finally{rmSync(dir,{recursive:true,force:true});}}
async function exported(f){const file=path.join(f.root,'.handoff-tmp',`${randomUUID()}.mathhandoff`);const manifest=await writePackage(f.store.db,f.root,file);return {file,manifest};}
async function staged(f,pkg){const dir=path.join(f.root,'.handoff-tmp',randomUUID());const manifest=await unpackPackage(pkg.file,dir);return {staged:dir,manifest};}
async function apply(f,prepared,options={}){return importPackage({db:f.store.db,root:f.root,...prepared,expected:(await current(f)).contentId,afterImport:()=>{f.store.state=f.store.readState();},...options});}

test('两台电脑交接保留附件与本机密钥，后续修改可接续，自动备份能校验还原',async t=>{
  const a=fixture(t),b=fixture(t);const image=a.store.addImage('题目.jpg',jpeg);
  const teacher=a.answers.addDocument({name:'教师PDF',originals:[{name:'教师.pdf',mime:'application/pdf',bytes:Buffer.from('%PDF-test')}],pages:[{mime:'image/png',bytes:jpeg,width:10,height:10}]}).document;
  const homeworkImage=a.homework.addImage('student','作业.jpg',jpeg);
  const referenceId=randomUUID();mkdirSync(path.join(a.root,'analysis-answer-references',referenceId),{recursive:true});writeFileSync(path.join(a.root,'analysis-answer-references',referenceId,'0.png'),jpeg);
  writeFileSync(path.join(a.root,'qwen-settings.json'),'SECRET-SOURCE');writeFileSync(path.join(b.root,'qwen-settings.json'),'SECRET-DESTINATION');
  const first=await exported(a);assert.ok(!readFileSync(first.file).includes(Buffer.from('SECRET-SOURCE')));
  const prepared=await staged(b,first),before=await current(b);
  const result=await apply(b,prepared);assert.ok(existsSync(result.backup));assert.deepEqual(readFileSync(b.store.imagePath(image.id)),jpeg);
  assert.equal(b.store.state.images.length,1);assert.equal(readFileSync(path.join(b.root,'qwen-settings.json'),'utf8'),'SECRET-DESTINATION');
  assert.equal(b.answers.getDocument(teacher.id).pages.length,1);assert.deepEqual(b.homework.imageBytes(homeworkImage.id),jpeg);assert.deepEqual(readFileSync(path.join(b.root,'analysis-answer-references',referenceId,'0.png')),jpeg);
  const backupDir=path.join(b.root,'.handoff-tmp',randomUUID());const backup=await unpackPackage(result.backup,backupDir);assert.equal(backup.contentId,before.contentId);
  assert.equal((await current(b)).contentId,first.manifest.contentId);
  b.store.addImage('新增.jpg',jpeg);const second=await exported(b);
  assert.equal(relationship(await current(a),second.manifest,readHistory(a.root)),'newer');
  await apply(a,await staged(a,second));assert.equal(a.store.state.images.length,2);
  await assert.rejects(()=>apply(a,{...first,staged:path.join(a.root,'unused')}),/旧交接包/);
  await apply(a,await staged(a,first),{allowOlder:true});assert.equal(a.store.state.images.length,1);
});
test('分歧和预览后的修改必须拦截；相同内容不会重复覆盖',async t=>{
  const a=fixture(t),b=fixture(t);a.store.addImage('A.jpg',jpeg);b.store.addImage('B.jpg',jpeg);
  const pkg=await exported(a),incoming=await staged(b,pkg),old=await current(b);
  await assert.rejects(()=>apply(b,incoming),/分歧/);
  b.store.addImage('又修改.jpg',jpeg);
  await assert.rejects(()=>apply(b,incoming,{expected:old.contentId,allowDiverged:true}),/预览后/);
  await apply(b,incoming,{allowDiverged:true});
  await assert.rejects(()=>apply(b,incoming),/相同/);
});
test('内容损坏、截断和路径穿越不会改变原资料',async t=>{
  const a=fixture(t),b=fixture(t);a.store.addImage('A.jpg',jpeg);const pkg=await exported(a),bytes=readFileSync(pkg.file),bad=path.join(b.root,'bad.mathhandoff');
  const damaged=Buffer.from(bytes);damaged[damaged.length-1]^=1;writeFileSync(bad,damaged);
  await assert.rejects(()=>unpackPackage(bad,path.join(b.root,'broken')),/校验/);
  writeFileSync(bad,bytes.subarray(0,bytes.length-1));await assert.rejects(()=>unpackPackage(bad,path.join(b.root,'truncated')),/不完整|大小/);
  const magic=Buffer.from('MATH-HANDOFF-1\n'),length=bytes.readUInt32BE(magic.length),manifest=JSON.parse(bytes.subarray(magic.length+4,magic.length+4+length));
  manifest.files[1].path='../outside';const head=Buffer.from(JSON.stringify(manifest)),size=Buffer.alloc(4);size.writeUInt32BE(head.length);
  writeFileSync(bad,Buffer.concat([magic,size,head,bytes.subarray(magic.length+4+length)]));
  await assert.rejects(()=>unpackPackage(bad,path.join(b.root,'traversal')),/越界/);assert.equal(b.store.state.images.length,0);assert.ok(!existsSync(path.join(b.root,'outside')));
});
for(const point of ['after-files','after-database'])test(`导入在 ${point} 失败时恢复原数据库、附件和交接记录`,async t=>{
  const a=fixture(t),b=fixture(t);a.store.addImage('A.jpg',jpeg);const original=b.store.addImage('B.jpg',jpeg),before=await current(b);
  const pkg=await exported(a),incoming=await staged(b,pkg);
  await assert.rejects(()=>apply(b,incoming,{allowDiverged:true,fault:at=>{if(at===point)throw new Error('模拟磁盘错误');}}),/模拟磁盘/);
  assert.equal((await current(b)).contentId,before.contentId);assert.deepEqual(readFileSync(b.store.imagePath(original.id)),jpeg);assert.ok(!existsSync(path.join(b.root,'.handoff-transaction.json')));
});
test('启动时恢复未完成的目录切换，保留机器设置',async t=>{
  const f=fixture(t),original=f.store.addImage('原题.jpg',jpeg),id=randomUUID(),rollback=path.join(f.root,'.handoff-rollback',id);
  mkdirSync(rollback,{recursive:true});await f.store.db.backup(path.join(rollback,'notebook.sqlite'));
  const existed=['images','answer-library','homework-images','homework-answer-references'];
  writeFileSync(path.join(f.root,'.handoff-transaction.json'),JSON.stringify({id,phase:'prepared',existed}));
  renameSync(path.join(f.root,'images'),path.join(rollback,'images'));mkdirSync(path.join(f.root,'images'));writeFileSync(path.join(f.root,'qwen-settings.json'),'LOCAL');
  f.store.db.close();recoverHandoff(f.root);assert.deepEqual(readFileSync(path.join(f.root,'images',original.id)),jpeg);assert.equal(readFileSync(path.join(f.root,'qwen-settings.json'),'utf8'),'LOCAL');assert.ok(!existsSync(path.join(f.root,'.handoff-transaction.json')));
});
test('后台排队、缺失附件及不同结构的交接被拒绝',async t=>{
  const a=fixture(t),b=fixture(t),image=a.store.addImage('A.jpg',jpeg);
  a.store.addJob({imageIds:[image.id],model:'test',effort:'high',note:''});assert.throws(()=>assertIdle(a.store.db),/排队/);
  a.store.db.prepare("UPDATE jobs SET status='failed'").run();a.store.state=a.store.readState();const pkg=await exported(a),incoming=await staged(b,pkg);
  b.store.db.exec('CREATE TABLE future_schema(value TEXT)');await assert.rejects(()=>apply(b,incoming),/结构版本/);
  rmSync(a.store.imagePath(image.id));await assert.rejects(()=>exported(a),/缺少/);
});
test('流式接收可完整还原交接包，数据请求与维护操作互斥',async t=>{
  const a=fixture(t);a.store.addImage('A.jpg',jpeg);const pkg=await exported(a),bytes=readFileSync(pkg.file),target=path.join(a.root,'received.mathhandoff');
  await receivePackage(new ReadableStream({start(controller){controller.enqueue(bytes.subarray(0,17));controller.enqueue(bytes.subarray(17));controller.close();}}),target);assert.deepEqual(readFileSync(target),bytes);
  let release;const request=withDataAccess(()=>new Promise(resolve=>{release=resolve;}))();
  await assert.rejects(()=>exclusively(async()=>{}),/处理中/);release(Response.json({ok:true}));await request;
  await exclusively(async()=>{assert.equal((await withDataAccess(async()=>Response.json({ok:true}))()).status,503);});
  assert.equal((await withDataAccess(async()=>Response.json({ok:true}))()).status,200);
});
