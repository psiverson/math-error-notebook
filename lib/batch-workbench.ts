import { workbench } from './workbench';
import { getBatch, listBatches, setBatchProgress } from './batch-import.mjs';
import { segmentQuestions } from '../verification/segment.mjs';
import type { ImportBatch } from './types';
const shared=globalThis as typeof globalThis&{mathBatchRunning?:boolean};
export async function runBatchQueue() {
  if(shared.mathBatchRunning)return;
  const batch=(listBatches(workbench.store) as ImportBatch[]).find(item=>item.status==='queued');if(!batch)return;
  shared.mathBatchRunning=true;setBatchProgress(workbench.store,batch.id,'running','正在识别题目边界');
  try{
    const exists=()=>Boolean(workbench.store.db.prepare('SELECT 1 FROM import_batches WHERE id=?').get(batch.id));
    const candidates=await segmentQuestions({images:batch.sourceImageIds.map((id:string)=>({id,path:workbench.store.imagePath(id)})),provider:batch.provider,model:batch.model,effort:batch.effort,note:batch.note,onProgress:(message:string)=>{if(exists())setBatchProgress(workbench.store,batch.id,'running',message);}} as any);
    if(exists())setBatchProgress(workbench.store,batch.id,'review',`识别到 ${candidates.length} 道候选题，请逐项核对`,candidates);
  }catch(error){if(workbench.store.db.prepare('SELECT 1 FROM import_batches WHERE id=?').get(batch.id))setBatchProgress(workbench.store,batch.id,'failed',error instanceof Error?error.message:'切题失败，可重新识别或手动建立候选题');}
  finally{shared.mathBatchRunning=false;void runBatchQueue();}
}
export function batchStatus(id:string){return getBatch(workbench.store,id);}
