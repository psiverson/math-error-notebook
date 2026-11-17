import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECKIN_PAGE_SIZE, HISTORY_PAGE_SIZE, checkinPageWindow, historyPageWindow } from '../lib/pagination.mjs';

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

test('答题情况统计每页最多10行，翻页覆盖全部行且不重复', () => {
  const rows = Array.from({ length: 52 }, (_, index) => `row-${index + 1}`);
  const windows = [1, 2, 3, 4, 5, 6].map(page => checkinPageWindow(rows.length, page));
  assert.equal(CHECKIN_PAGE_SIZE, 10);
  assert.deepEqual(windows.map(window => window.end - window.start), [10, 10, 10, 10, 10, 2]);
  assert.equal(windows[5].pageCount, 6);
  const shown = windows.flatMap(window => rows.slice(window.start, window.end));
  assert.deepEqual(shown, rows);
});

test('答题情况统计在筛选后行数变少时回到可显示的页', () => {
  assert.equal(checkinPageWindow(52, 6).page, 6);
  assert.equal(checkinPageWindow(51, 6).page, 6);
  assert.equal(checkinPageWindow(20, 6).page, 2);
  assert.equal(checkinPageWindow(3, 4).page, 1);
  assert.deepEqual(checkinPageWindow(0, 4), { page: 1, pageCount: 1, start: 0, end: 0 });
  assert.deepEqual(checkinPageWindow(10, 1), { page: 1, pageCount: 1, start: 0, end: 10 });
});
