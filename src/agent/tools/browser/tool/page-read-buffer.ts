import type { BrowserExtractedText, BrowserObservation } from '@xopcai/browser-control-contract';

export const BATCH_TEXT_LIMIT = 10_400;
const SNAPSHOT_TTL_MS = 120_000;

/** Share unused space from short articles without starving the last pages in a batch. */
export function splitPageReads(source: BrowserExtractedText[], perPage: number) {
  const pages: BrowserExtractedText[] = [];
  const pending: BrowserExtractedText[] = [];
  let remaining = BATCH_TEXT_LIMIT;
  let count = source.length;
  let share = 0;
  for (const size of source.map(page => Math.min(page.text.length, perPage)).sort((a, b) => a - b)) {
    share = Math.min(perPage, Math.floor(remaining / count));
    if (size >= share) break;
    remaining -= size;
    count--;
  }
  for (const page of source) {
    if (page.text.length <= share) {
      pages.push(page);
      continue;
    }
    const end = /[\uD800-\uDBFF]/.test(page.text[share - 1]!) ? share - 1 : share;
    const nextOffset = page.offset + end;
    pages.push({ ...page, text: page.text.slice(0, end), returnedChars: end, hasMore: true, nextOffset });
    pending.push({ ...page, text: page.text.slice(end), offset: nextOffset, returnedChars: page.text.length - end });
  }
  return { pages, pending };
}

/** Only the most recent batch can be resumed. Never persist unread text in a receipt. */
export class PageReadBuffer {
  private batch?: {
    task: string;
    sessionId: string;
    tabId: string;
    revision: number;
    url: string;
    expiresAt: number;
    pending: BrowserExtractedText[];
  };

  clear() { this.batch = undefined; }

  store(task: string, last: BrowserExtractedText, pending: BrowserExtractedText[]) {
    const { sessionId, tabId, revision, url } = last;
    this.batch = pending.length
      ? { task, sessionId, tabId, revision, url, pending, expiresAt: Date.now() + SNAPSHOT_TTL_MS }
      : undefined;
  }

  resume(task: string, active: BrowserObservation, perPage: number) {
    const batch = this.batch;
    if (!batch || batch.task !== task || batch.expiresAt <= Date.now()
      || batch.sessionId !== active.sessionId || batch.tabId !== active.tabId
      || batch.revision !== active.revision || batch.url !== active.url) return;
    const result = splitPageReads(batch.pending, perPage);
    this.batch = result.pending.length ? { ...batch, pending: result.pending } : undefined;
    return result;
  }
}
