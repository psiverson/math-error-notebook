import { compactPhoto } from './photo-storage.mjs';
import { randomUUID } from 'node:crypto';
import { writeFileSync, unlinkSync } from 'node:fs';
import { cropBytes, validateCrop } from './figures.mjs';

const recovered=new WeakSet();
export function recoverInterruptedBatches(store) {
  if(recovered.has(store))return;
  store.db.prepare("UPDATE import_batches SET status='failed',message='程序重启使切题中断；原图和已保存草稿仍在，可重新识别。',updated_at=?,version=version+1 WHERE status IN ('queued','running')").run(new Date().toISOString());
  recovered.add(store);
}
function rowBatch(row) {
  return {id:row.id,sourceImageIds:JSON.parse(row.source_image_ids),candidates:JSON.parse(row.candidates_json),provider:row.provider,model:row.model,effort:row.effort,note:row.note,status:row.status,message:row.message,createdAt:row.created_at,updatedAt:row.updated_at,version:row.version,jobIds:JSON.parse(row.job_ids)};
}
export function listBatches(store) {recoverInterruptedBatches(store);return store.db.prepare('SELECT * FROM import_batches ORDER BY created_at DESC').all().map(rowBatch);}
export function oldestQueuedBatch(store) {recoverInterruptedBatches(store);const row=store.db.prepare("SELECT * FROM import_batches WHERE status='queued' ORDER BY rowid ASC LIMIT 1").get();return row?rowBatch(row):null;}
export function getBatch(store,id) {recoverInterruptedBatches(store);const row=store.db.prepare('SELECT * FROM import_batches WHERE id=?').get(id);if(!row)throw new Error('批量导入记录不存在');return rowBatch(row);}
export function createBatch(store,{sourceImageIds,provider,model,effort,note=''}) {
  recoverInterruptedBatches(store);
  if(!Array.isArray(sourceImageIds)||!sourceImageIds.length||sourceImageIds.length>5||new Set(sourceImageIds).size!==sourceImageIds.length)throw new Error('请选择1至5张不同照片');
  sourceImageIds.forEach(id=>store.getImage(id));
  if(!['codex','gemini','qwen','minimax','magpie'].includes(provider)||typeof model!=='string'||!model||model.length>200||typeof effort!=='string'||!effort||effort.length>30||typeof note!=='string'||note.length>2000)throw new Error('批量导入参数无效');
  const id=randomUUID(),now=new Date().toISOString();
  store.db.prepare('INSERT INTO import_batches VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,JSON.stringify(sourceImageIds),'[]',provider,model,effort,note,'queued','等待识别题目边界',now,now,1,'[]');
  return getBatch(store,id);
}
function cleanCandidates(batch,candidates) {
  if(!Array.isArray(candidates)||!candidates.length||candidates.length>100)throw new Error('请保留1至100道候选题');
  const ids=new Set();
  return candidates.map((candidate,index)=>{
    if(!candidate||typeof candidate.id!=='string'||!/^[0-9a-f-]{36}$/i.test(candidate.id)||ids.has(candidate.id))throw new Error(`第 ${index+1} 道候选题编号无效`);ids.add(candidate.id);
    if(typeof candidate.title!=='string'||!candidate.title.trim()||candidate.title.length>160||typeof candidate.note!=='string'||candidate.note.length>1000||!['high','medium','low'].includes(candidate.confidence)||!Array.isArray(candidate.parts)||!candidate.parts.length||candidate.parts.length>5)throw new Error(`第 ${index+1} 道候选题内容无效`);
    return {id:candidate.id,title:candidate.title.trim(),confidence:candidate.confidence,note:candidate.note.trim(),parts:candidate.parts.map(part=>{if(!batch.sourceImageIds.includes(part.imageId))throw new Error(`第 ${index+1} 道候选题引用了其他照片`);return {imageId:part.imageId,...validateCrop(part)};})};
  });
}
export function saveCandidates(store,id,version,candidates) {
  const batch=getBatch(store,id);if(!['review','failed'].includes(batch.status))throw new Error('当前批次不能修改切题结果');if(version!==batch.version)throw new Error('切题草稿已在其他页面更新，请刷新后重试');
  const clean=cleanCandidates(batch,candidates),now=new Date().toISOString();
  const changed=store.db.prepare("UPDATE import_batches SET candidates_json=?,status='review',message='请核对每道题的边界和分组',updated_at=?,version=version+1 WHERE id=? AND version=?").run(JSON.stringify(clean),now,id,version);
  if(changed.changes!==1)throw new Error('切题草稿已在其他页面更新，请刷新后重试');
  return getBatch(store,id);
}
export function setBatchProgress(store,id,status,message,candidates) {
  const now=new Date().toISOString();
  if(candidates){const batch=getBatch(store,id),clean=cleanCandidates(batch,candidates);store.db.prepare('UPDATE import_batches SET candidates_json=?,status=?,message=?,updated_at=?,version=version+1 WHERE id=?').run(JSON.stringify(clean),status,message,now,id);}
  else store.db.prepare('UPDATE import_batches SET status=?,message=?,updated_at=?,version=version+1 WHERE id=?').run(status,message,now,id);
  return getBatch(store,id);
}
export function retryBatch(store,id) {const batch=getBatch(store,id);if(batch.status!=='failed')throw new Error('只有失败的批次可以重新识别');setBatchProgress(store,id,'queued','等待重新识别题目边界');return getBatch(store,id);}
export function removeBatch(store,id) {const batch=getBatch(store,id);if(batch.status==='confirmed')throw new Error('已生成分析任务的批次不能移除');store.db.prepare('DELETE FROM import_batches WHERE id=?').run(id);return {removed:true};}

export async function confirmBatch(store,id,version) {
  const batch=getBatch(store,id);if(batch.status!=='review')throw new Error('请先完成并核对切题结果');if(version!==batch.version)throw new Error('切题草稿已更新，请刷新后再确认');
  const candidates=cleanCandidates(batch,batch.candidates),created=[],jobs=[],now=new Date().toISOString();
  try{
    for(let questionIndex=0;questionIndex<candidates.length;questionIndex++){
      const candidate=candidates[questionIndex],imageIds=[];
      for(let partIndex=0;partIndex<candidate.parts.length;partIndex++){
        const part=candidate.parts[partIndex],source=store.getImage(part.imageId),bytes=await compactPhoto(await cropBytes(store.imagePath(part.imageId),part)),imageId=randomUUID();
        writeFileSync(store.imagePath(imageId),bytes,{flag:'wx'});created.push({id:imageId,name:`批量切题-${questionIndex+1}-${partIndex+1}.jpg`,mime:'image/jpeg',sourceImageId:source.id,crop:{x:part.x,y:part.y,w:part.w,h:part.h}});imageIds.push(imageId);
      }
      jobs.push({id:randomUUID(),provider:batch.provider,imageIds,model:batch.model,effort:batch.effort,note:[`批量导入候选题：${candidate.title}。只分析裁剪图中的这一道完整大题。`,candidate.note,batch.note].filter(Boolean).join('\n'),createdAt:new Date(Date.now()+questionIndex).toISOString(),status:'queued',message:'批量导入后等待分析',result:null});
    }
    store.db.transaction(()=>{
      const insertImage=store.db.prepare('INSERT INTO images VALUES(?,?,?,?)'),insertSource=store.db.prepare('INSERT INTO batch_image_provenance VALUES(?,?,?)'),insertJob=store.db.prepare('INSERT INTO jobs(id,image_ids,model,effort,note,created_at,status,message,result_json,provider) VALUES(?,?,?,?,?,?,?,?,?,?)');
      created.forEach(image=>{insertImage.run(image.id,image.name,image.mime,now);insertSource.run(image.id,image.sourceImageId,JSON.stringify(image.crop));});
      jobs.forEach(job=>insertJob.run(job.id,JSON.stringify(job.imageIds),job.model,job.effort,job.note,job.createdAt,job.status,job.message,null,job.provider));
      const changed=store.db.prepare("UPDATE import_batches SET status='confirmed',message=?,job_ids=?,updated_at=?,version=version+1 WHERE id=? AND version=? AND status='review'").run(`已生成 ${jobs.length} 道分析任务`,JSON.stringify(jobs.map(job=>job.id)),now,id,version);
      if(changed.changes!==1)throw new Error('批次状态已变化，请刷新后重试');
    })();
    // Preserve objects owned by running workers while appending the committed
    // batch. Refreshing the entire state used to detach their pending results.
    store.state.images.push(...created);
    store.state.jobs.unshift(...[...jobs].reverse());
    return {batch:getBatch(store,id),jobs};
  }catch(error){created.forEach(image=>{try{unlinkSync(store.imagePath(image.id));}catch{}});throw error;}
}
