import { workbench } from './workbench';
import { HomeworkStore, createHomeworkQueue } from './homework-store.mjs';
import { gradeHomework } from '../verification/grading.mjs';

const shared = globalThis as typeof globalThis & { homeworkWorkbench?: { store: HomeworkStore; queue: ReturnType<typeof createHomeworkQueue> } };
function initialize() {
  const store = new HomeworkStore(workbench.store.db, 'data');
  return { store, queue: createHomeworkQueue(store, gradeHomework) };
}
export const homeworkWorkbench = shared.homeworkWorkbench ??= initialize();
