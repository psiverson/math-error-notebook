export const HISTORY_PAGE_SIZE = 12;

/** Keep the visible page valid when the final record on a page is deleted. */
export function historyPageWindow(total, requestedPage) {
  const count = Math.max(0, Math.trunc(total));
  const pageCount = Math.max(1, Math.ceil(count / HISTORY_PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, Math.trunc(requestedPage)));
  const start = (page - 1) * HISTORY_PAGE_SIZE;
  return { page, pageCount, start, end: Math.min(count, start + HISTORY_PAGE_SIZE) };
}
