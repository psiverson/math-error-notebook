import { workbench } from './workbench';
import { AnswerLibraryStore, createAnswerLibraryQueue } from './answer-library-store.mjs';
import { extractTeacherAnswers } from '../verification/answer-library-extraction.mjs';
import { aiScheduler } from './ai-scheduler.mjs';

const shared = globalThis as typeof globalThis & { answerLibraryWorkbench?: { store:AnswerLibraryStore; queue:ReturnType<typeof createAnswerLibraryQueue> } };
function initialize() {
  const store = new AnswerLibraryStore(workbench.store.db, 'data');
  store.recoverInterrupted();
  const extract = (options:any) => aiScheduler.run(() => extractTeacherAnswers({ ...options, existingCategories:workbench.store.categories().map(({name,definition}:{name:string;definition:string})=>({name,definition})) }), {
    signal:options.signal,
    onWaiting:options.onProgress,
    priority:options.executionMode === 'single' ? 1 : 0,
  });
  return { store, queue:createAnswerLibraryQueue(store, extract) };
}
export const answerLibraryWorkbench = shared.answerLibraryWorkbench ??= initialize();
