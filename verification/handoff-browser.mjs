// Optional browser integration check. Run against this isolated checkout, never a live data folder.
// Set PLAYWRIGHT_MODULE to an installed playwright entry point if it is not locally installed.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createServer,request as httpRequest} from 'node:http';
import {LocalStore} from './local-store.mjs';
import {AnswerLibraryStore} from '../lib/answer-library-store.mjs';
import {HomeworkStore} from '../lib/homework-store.mjs';
import {unpackPackage,importPackage,snapshot,writePackage} from '../lib/handoff.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const base='http://127.0.0.1:33212', headers={host:'127.0.0.1:3210',origin:'http://127.0.0.1:3210'};
// Fixed local test proxy supplies the application's production Host/Origin without
// occupying the live app's port or relaxing its security check in source code.
const proxy=createServer((request,response)=>{
  const upstream=httpRequest({hostname:'127.0.0.1',port:33211,path:request.url,method:request.method,headers:{...request.headers,host:headers.host,origin:request.headers.origin===base?headers.origin:(request.headers.origin||headers.origin)}},result=>{response.writeHead(result.statusCode,result.headers);result.pipe(response);});
  upstream.on('error',error=>{response.writeHead(502);response.end(error.message);});request.pipe(upstream);
});
const output=path.resolve('tmp/handoff-browser');mkdirSync(output,{recursive:true});
const server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','33211'],{cwd:process.cwd(),windowsHide:true,env:{...process.env,NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
let logs='';server.stdout.on('data',chunk=>{logs+=chunk;});server.stderr.on('data',chunk=>{logs+=chunk;});
let browser,peer;
const api=async(body)=>{const response=await fetch(base+'/api/workbench',{method:body?'POST':'GET',headers:{...headers,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;};
try{
  for(let i=0;i<60&&!logs.includes('Ready in')&&server.exitCode===null;i++)await new Promise(resolve=>setTimeout(resolve,250));
  assert.ok(logs.includes('Ready in')&&server.exitCode===null,'Test server did not start; no data requests were sent.');
  await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(33212,'127.0.0.1',resolve);});
  await api({action:'sample',sample:'1'});const initialCount=(await api()).images.length;
  browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM?{executablePath:process.env.PLAYWRIGHT_CHROMIUM}:{})});
  const page=await browser.newPage({viewport:{width:1440,height:1000},acceptDownloads:true});
  const pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
  await page.route('**/api/**',route=>{
    if(new URL(route.request().url()).searchParams.has('connection'))return route.fulfill({json:{authenticated:false,models:[]}});
    return route.continue();
  });
  await page.goto(base);await page.getByRole('button',{name:'导出交接包',exact:true}).waitFor();
  const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'导出交接包',exact:true}).click();
  const download=await downloadPromise,first=path.join(output,'first.mathhandoff');await download.saveAs(first);
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  const peerRoot=mkdtempSync(path.join(os.tmpdir(),'math-handoff-browser-peer-'));peer=new LocalStore(peerRoot);const answers=new AnswerLibraryStore(peer.db,peerRoot);answers.recoverInterrupted();new HomeworkStore(peer.db,peerRoot,{answerStore:answers});
  const staged=path.join(peerRoot,'.handoff-tmp','incoming'),manifest=await unpackPackage(first,staged),before=(await snapshot(peer.db,peerRoot,path.join(peerRoot,'.handoff-tmp','before'))).manifest;
  await importPackage({db:peer.db,root:peerRoot,staged,manifest,expected:before.contentId,afterImport:()=>{peer.state=peer.readState();}});
  peer.addImage('公司新增题目.jpg',Buffer.from([255,216,255,1,2,3]));const newer=path.join(peerRoot,'.handoff-tmp','newer.mathhandoff');await writePackage(peer.db,peerRoot,newer);
  const choose=async file=>{await page.locator('input[type=file][accept=".mathhandoff"]').setInputFiles(file);};
  await choose(newer);await page.getByText('交接记录确认这份资料接续本机版本。',{exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'preview.png'),fullPage:true});
  await page.getByRole('checkbox',{name:/我确认用交接包替换/}).check();await page.getByRole('button',{name:'备份本机并导入',exact:true}).click();
  await page.getByRole('button',{name:'刷新并开始使用',exact:true}).waitFor();assert.equal((await api()).images.length,initialCount+1);
  await page.getByRole('button',{name:'刷新并开始使用',exact:true}).click();await page.getByRole('button',{name:'导出交接包',exact:true}).waitFor();
  await choose(first);await page.getByText('这是本机已使用过的旧交接包，默认阻止覆盖。',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'备份本机并导入',exact:true}).count(),0);
  await page.getByText('需要从旧备份恢复？',{exact:true}).click();await page.getByRole('textbox',{name:'恢复旧版本确认文字'}).fill('恢复旧版本');await page.getByRole('checkbox',{name:/我确认用交接包替换/}).check();await page.getByRole('button',{name:'备份本机并导入',exact:true}).click();await page.getByRole('button',{name:'刷新并开始使用',exact:true}).waitFor();assert.equal((await api()).images.length,initialCount);
  await page.getByRole('button',{name:'刷新并开始使用',exact:true}).click();await page.getByRole('button',{name:'导出交接包',exact:true}).waitFor();
  await choose(first);await page.getByText('内容与本机相同，无需导入。',{exact:true}).waitFor();await page.getByRole('button',{name:'取消导入',exact:true}).click();await page.locator('dialog.handoff-dialog').waitFor({state:'hidden'});
  const bytes=readFileSync(first);bytes[bytes.length-1]^=1;const broken=path.join(output,'broken.mathhandoff');writeFileSync(broken,bytes);await choose(broken);await page.getByRole('alert').filter({hasText:'校验失败'}).waitFor();assert.equal((await api()).images.length,initialCount);await page.getByRole('button',{name:'关闭',exact:true}).click();
  await page.screenshot({path:path.join(output,'buttons.png'),fullPage:true});
  const forbidden=await fetch(base+'/api/handoff',{method:'POST',headers:{...headers,origin:'https://example.com','Content-Type':'application/json'},body:JSON.stringify({action:'export'})});assert.equal(forbidden.status,400);
  assert.deepEqual(pageErrors,[]);console.log('Browser passed: download, newer import, backup, old-version block, explicit restore, identical package, damaged package, origin check.');
}catch(error){console.error(logs);throw error;}finally{if(peer?.db.open)peer.db.close();await browser?.close();proxy.closeAllConnections();proxy.close();server.kill();}
