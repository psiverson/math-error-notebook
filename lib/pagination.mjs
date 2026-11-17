export const HISTORY_PAGE_SIZE = 12;
export const CHECKIN_PAGE_SIZE = 10;

/** Keep the visible page valid when the final record on a page is deleted. */
export function pageWindow(total, requestedPage, pageSize) {
  const count = Math.max(0, Math.trunc(total));
  const size = Math.max(1, Math.trunc(pageSize));
  const pageCount = Math.max(1, Math.ceil(count / size));
  const page = Math.min(pageCount, Math.max(1, Math.trunc(requestedPage)));
  const start = (page - 1) * size;
  return { page, pageCount, start, end: Math.min(count, start + size) };
}

export function historyPageWindow(total, requestedPage) {
  return pageWindow(total, requestedPage, HISTORY_PAGE_SIZE);
}

export function checkinPageWindow(total, requestedPage) {
  return pageWindow(total, requestedPage, CHECKIN_PAGE_SIZE);
}
