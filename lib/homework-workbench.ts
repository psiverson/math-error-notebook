import { workbench } from './workbench';
import { HomeworkStore, createHomeworkQueue } from './homework-store.mjs';
import { gradeHomework } from '../verification/grading.mjs';
import { aiScheduler } from './ai-scheduler.mjs';

const shared = globalThis as typeof globalThis & { homeworkWorkbench?: { store: HomeworkStore; queue: ReturnType<typeof createHomeworkQueue> } };
function initialize() {
  const store = new HomeworkStore(workbench.store.db, 'data');
  const queue = createHomeworkQueue(store, (options: any) => aiScheduler.run(() => gradeHomework(options), { signal: options.signal, onWaiting: options.onProgress }));
  return { store, queue };
}
export const homeworkWorkbench = shared.homeworkWorkbench ??= initialize();
