import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, statSync, unlinkSync, readdirSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { checkLocalRequest } from '../../../verification/local-store.mjs';
import { workbench } from '../../../lib/workbench';
import { answerLibraryWorkbench } from '../../../lib/answer-library-workbench';
import { homeworkWorkbench } from '../../../lib/homework-workbench';
import { aiScheduler } from '../../../lib/ai-scheduler.mjs';
import { exclusively, requireRecovery } from '../../../lib/handoff-guard.mjs';
import { MAX_PACKAGE, assertIdle, snapshot, writePackage, unpackPackage, receivePackage, relationship, readHistory, importPackage, safeRemove } from '../../../lib/handoff.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const root = path.resolve('data');
const temporary = path.join(root,'.handoff-tmp','sessions');
type Session = { directory:string; expires:number; kind:'export'|'import'; file?:string; manifest?:any; expected?:string; staged?:string; readers?:number };
const shared = globalThis as typeof globalThis & { mathHandoffSessions?:Map<string,Session>; mathHandoffUploading?:boolean };
const sessions = shared.mathHandoffSessions ??= new Map<string,Session>();
const headers = {'Cache-Control':'no-store'};
function failure(error:unknown) { return Response.json({error:error instanceof Error ? error.message : '交接失败，请重试'}, {status:400,headers}); }
function idle() {
  // Initialize all schemas before comparing versions or copying the database.
  void answerLibraryWorkbench; void homeworkWorkbench;
  const active = aiScheduler.status();
  if (active.running || active.waiting) throw new Error('识别任务还未完全结束，请稍后再交接');
  assertIdle(workbench.store.db);
}
function clean() {
  for (const [id,session] of sessions) if (session.expires < Date.now() && !session.readers) { safeRemove(root,session.directory); sessions.delete(id); }
  if(sessions.size>=4)for(const [id,session] of sessions){if(session.kind==='export'&&!session.readers){safeRemove(root,session.directory);sessions.delete(id);}if(sessions.size<4)break;}
  // Also reclaim abandoned sessions after a process restart, without touching backups.
  if(existsSync(temporary))for(const name of readdirSync(temporary)){
    const directory=path.join(temporary,name);
    if(/^[0-9a-f-]{36}$/.test(name)&&!sessions.has(name)&&statSync(directory).mtimeMs<Date.now()-60*60*1000)safeRemove(root,directory);
  }
}
function session(id:unknown,kind:Session['kind']) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('交接编号无效');
  const result=sessions.get(id);
  if (!result || result.kind!==kind || result.expires<Date.now()) throw new Error('交接预览已过期，请重新操作');
  return result;
}
export async function GET(request:Request) {
  try {
    checkLocalRequest(request);
    const item=session(new URL(request.url).searchParams.get('download'),'export');
    item.expires=Date.now()+60*60*1000;
    const stream=createReadStream(item.file!);item.readers=(item.readers||0)+1;stream.once('close',()=>{item.readers!--;});
    return new Response(Readable.toWeb(stream) as ReadableStream, {headers:{...headers,'Content-Type':'application/octet-stream','Content-Length':String(statSync(item.file!).size),'Content-Disposition':`attachment; filename="math-notebook-${item.manifest.createdAt.slice(0,10)}.mathhandoff"`,'X-Content-Type-Options':'nosniff'}});
  } catch(error) { return failure(error); }
}
export async function POST(request:Request) {
  let working:string|undefined;
  try {
    checkLocalRequest(request); clean();
    if (request.headers.get('content-type')?.startsWith('application/octet-stream')) {
      if (!request.body || Number(request.headers.get('content-length')||0)>MAX_PACKAGE) throw new Error('交接包为空或超过 8 GiB');
      if (shared.mathHandoffUploading) throw new Error('正在接收另一份交接包，请稍后再试');
      if (sessions.size>=4) throw new Error('待处理交接包过多，请取消旧的预览或稍后再试');
      shared.mathHandoffUploading=true;
      try {
        const id=randomUUID(); working=path.join(temporary,id); mkdirSync(working,{recursive:true});
        const upload=path.join(working,'upload.mathhandoff'), staged=path.join(working,'incoming');
        await receivePackage(request.body,upload);
        const manifest=await unpackPackage(upload,staged); unlinkSync(upload);
        const preview=await exclusively(async()=>{
          idle();
          const current=(await snapshot(workbench.store.db,root,path.join(working!,'current'))).manifest;
          if(current.schema!==manifest.schema)throw new Error('交接包的数据结构与本机不同，请先把两台电脑更新到相同软件版本');
          return {current,relation:relationship(current,manifest,readHistory(root))};
        });
        sessions.set(id,{kind:'import',directory:working,staged,manifest,expected:preview.current.contentId,expires:Date.now()+60*60*1000});
        working=undefined;
        return Response.json({token:id,createdAt:manifest.createdAt,summary:manifest.summary,currentSummary:preview.current.summary,relation:preview.relation,bytes:manifest.files.reduce((n:number,f:any)=>n+f.size,0)}, {headers});
      } finally { shared.mathHandoffUploading=false; }
    }
    if(Number(request.headers.get('content-length')||0)>4096)throw new Error('交接请求过大');
    const body=await request.json();
    if(body.action==='discard'){
      const item=session(body.token,'import');safeRemove(root,item.directory);sessions.delete(body.token);
      return Response.json({ok:true},{headers});
    }
    if(body.action==='export')return await exclusively(async()=>{
      idle(); if(sessions.size>=4)throw new Error('待下载交接包过多，请稍后再试');
      const id=randomUUID(),directory=path.join(temporary,id),file=path.join(directory,'export.mathhandoff');
      working=directory;mkdirSync(directory,{recursive:true});
      const manifest=await writePackage(workbench.store.db,root,file);
      sessions.set(id,{kind:'export',directory,file,manifest,expires:Date.now()+60*60*1000});working=undefined;
      return Response.json({download:`/api/handoff?download=${id}`,summary:manifest.summary,bytes:statSync(file).size},{headers});
    });
    if(body.action==='import')return await exclusively(async()=>{
      idle(); const item=session(body.token,'import');
      const result=await importPackage({db:workbench.store.db,root,staged:item.staged!,manifest:item.manifest,expected:item.expected!,allowDiverged:body.allowDiverged===true,allowOlder:body.restorePhrase==='恢复旧版本',afterImport:()=>{workbench.store.state=workbench.store.readState();}});
      sessions.delete(body.token);try{safeRemove(root,item.directory);}catch{}
      return Response.json({ok:true,backup:result.backup,summary:result.summary},{headers});
    });
    throw new Error('未知交接操作');
  } catch(error) {
    if(existsSync(path.join(root,'.handoff-transaction.json')))requireRecovery();
    if(working)try{safeRemove(root,working);}catch{}
    return failure(error);
  }
}
