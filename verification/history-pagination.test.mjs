import test from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_PAGE_SIZE, historyPageWindow } from '../lib/history-pagination.mjs';

test('history shows at most 12 records per page without skipping the 13th record', () => {
  const records = Array.from({ length: 25 }, (_, index) => `job-${index + 1}`);
  const pages = [1, 2, 3].map(page => {
    const window = historyPageWindow(records.length, page);
    return records.slice(window.start, window.end);
  });
  assert.equal(HISTORY_PAGE_SIZE, 12);
  assert.deepEqual(pages.map(page => page.length), [12, 12, 1]);
  assert.deepEqual(pages.flat(), records);
});

test('deleting the only record on the last page returns to the preceding page', () => {
  for (const [before, page] of [[13, 2], [25, 3]]) {
    assert.equal(historyPageWindow(before, page).page, page);
    const after = historyPageWindow(before - 1, page);
    assert.equal(after.page, page - 1);
    assert.equal(after.pageCount, page - 1);
    assert.equal(after.end - after.start, 12);
  }
  assert.equal(historyPageWindow(23, 2).page, 2);
});

test('empty history and a smaller refreshed list never leave an unreachable page', () => {
  assert.deepEqual(historyPageWindow(0, 3), { page: 1, pageCount: 1, start: 0, end: 0 });
  assert.deepEqual(historyPageWindow(1, 1), { page: 1, pageCount: 1, start: 0, end: 1 });
  assert.deepEqual(historyPageWindow(12, 2), { page: 1, pageCount: 1, start: 0, end: 12 });
  assert.equal(historyPageWindow(37, 2).page, 2);
});
