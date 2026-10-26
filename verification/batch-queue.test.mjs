import test from 'node:test';
import assert from 'node:assert/strict';
import {createBatchRunner} from '../lib/batch-queue.mjs';
function fixture(overrides={}){
  const state={},rows=[{id:'1',status:'queued'},{id:'2',status:'queued'}],reports=[];
  const options={state,oldest:()=>rows.find(row=>row.status==='queued'),exists:id=>rows.some(row=>row.id===id),progress:(id,status)=>{rows.find(row=>row.id===id).status=status;},segment:async()=>[],report:(...args)=>reports.push(args),...overrides};
  return {state,rows,reports,options,run:createBatchRunner(options)};
}
test('首次状态写入失败可标为失败并继续下一批',async()=>{
 const f=fixture(),progress=f.options.progress;let failed=false;
 f.options.progress=(id,...args)=>{if(!failed){failed=true;throw new Error('write failed');}progress(id,...args);};
 await createBatchRunner(f.options)();assert.equal(f.state.mathBatchRunning,false);assert.deepEqual(f.rows.map(row=>row.status),['failed','review']);
});
test('持续写库失败释放锁且不产生拒绝或忙循环，恢复后可再运行',async()=>{
 const f=fixture(),progress=f.options.progress;let calls=0;
 f.options.progress=()=>{calls++;throw new Error('disk full');};
 await assert.doesNotReject(createBatchRunner(f.options)());assert.equal(calls,2);assert.equal(f.reports.length,1);assert.equal(f.state.mathBatchRunning,false);
 f.options.progress=progress;await createBatchRunner(f.options)();assert.deepEqual(f.rows.map(row=>row.status),['review','review']);
});
test('读取队列及错误记录本身失败也释放锁',async()=>{
 const f=fixture({oldest:()=>{throw new Error('db broken');},report:()=>{throw new Error('logging broken');}});
 await assert.doesNotReject(f.run());assert.equal(f.state.mathBatchRunning,false);
});
test('并发触发不重复提交，切题失败仍处理下一批',async()=>{
 let release,calls=0;
 const gate=new Promise(resolve=>release=resolve);
 const f=fixture({segment:async()=>{calls++;if(calls===1){await gate;throw new Error('model failed');}return [];}});
 const first=f.run();await f.run();assert.equal(calls,1);release();await first;
 assert.equal(calls,2);assert.deepEqual(f.rows.map(row=>row.status),['failed','review']);assert.equal(f.state.mathBatchRunning,false);
});
