import { workbench } from './workbench';
import { HomeworkStore, createHomeworkQueue } from './homework-store.mjs';
import { gradeHomework } from '../verification/grading.mjs';
import { aiScheduler } from './ai-scheduler.mjs';
import { answerLibraryWorkbench } from './answer-library-workbench';
import { createHomeworkLibraryPipeline } from './homework-answer-library.mjs';
import { matchHomeworkAnswers } from '../verification/homework-answer-match.mjs';

const shared = globalThis as typeof globalThis & { homeworkWorkbench?: { store: HomeworkStore; queue: ReturnType<typeof createHomeworkQueue> } };
function initialize() {
  const answerStore = answerLibraryWorkbench.store;
  const store = new HomeworkStore(workbench.store.db, 'data', { answerStore });
  const process = createHomeworkLibraryPipeline({ store, answerStore, match: matchHomeworkAnswers, grade: (options:any)=>gradeHomework({ ...options, ...store.examImages(options.id) }) });
  return { store, queue: createHomeworkQueue(store, (options:any)=>aiScheduler.run(()=>process(options), {signal:options.signal,onWaiting:options.onProgress})) };
}
export const homeworkWorkbench = shared.homeworkWorkbench ??= initialize();
