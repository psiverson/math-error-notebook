import { workbench } from './workbench';
import { getBatch, oldestQueuedBatch, setBatchProgress } from './batch-import.mjs';
import { segmentQuestions } from '../verification/segment.mjs';
import { aiScheduler } from './ai-scheduler.mjs';
import { createBatchRunner } from './batch-queue.mjs';
import type { ImportBatch } from './types';
const shared=globalThis as typeof globalThis&{mathBatchRunning?:boolean};
export const runBatchQueue = createBatchRunner({
  state: shared,
  oldest: () => oldestQueuedBatch(workbench.store),
  exists: (id:string) => Boolean(workbench.store.db.prepare('SELECT 1 FROM import_batches WHERE id=?').get(id)),
  progress: (id:string,status:string,message:string,candidates?:unknown[]) => setBatchProgress(workbench.store,id,status,message,candidates),
  segment: (batch:ImportBatch,onProgress:(message:string)=>void) => aiScheduler.run(()=>segmentQuestions({images:batch.sourceImageIds.map((id:string)=>({id,path:workbench.store.imagePath(id)})),provider:batch.provider,model:batch.model,effort:batch.effort,note:batch.note,onProgress} as any),{onWaiting:onProgress}),
});
export function batchStatus(id:string){return getBatch(workbench.store,id);}
