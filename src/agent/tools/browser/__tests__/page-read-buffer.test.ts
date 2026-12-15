import { describe, expect, it, vi } from 'vitest';

import type { BrowserExtractedText, BrowserObservation } from '@xopcai/browser-control-contract';

import { BATCH_TEXT_LIMIT, PageReadBuffer, splitPageReads } from '../tool/page-read-buffer.js';

const active = {
  sessionId: 's', tabId: 't', revision: 3, url: 'https://example.org/3',
} as BrowserObservation;

function source(id: number, text: string): BrowserExtractedText {
  return {
    sessionId: 's', tabId: 't', revision: id, url: `https://example.org/${id}`, title: `Page ${id}`,
    offset: 0, text, returnedChars: text.length, totalChars: text.length, hasMore: false,
  };
}

describe('browser batch text snapshots', () => {
  it('shares spare space fairly and reconstructs the originals without splitting surrogate pairs', () => {
    const original = [source(1, 'x'.repeat(5149) + '🚴' + 'y'.repeat(4000)), source(2, 'z'.repeat(100)), source(3, 'a'.repeat(8000))];
    const { pages, pending } = splitPageReads(original, BATCH_TEXT_LIMIT);
    expect(pages.map(page => page.returnedChars)).toEqual([5149, 100, 5150]);
    expect(pending.map(page => page.offset)).toEqual([5149, 5150]);
    expect(pages[0]!.text + pending[0]!.text).toBe(original[0]!.text);
    expect(pages[2]!.text + pending[1]!.text).toBe(original[2]!.text);
    expect(pending[0]!.text.startsWith('🚴')).toBe(true);
  });

  it('does not mix tasks, sessions, tabs, revisions or addresses and never replays a consumed range', () => {
    const buffer = new PageReadBuffer();
    const page = source(3, '0123456789'.repeat(120));
    buffer.store('task', page, [page]);
    expect(buffer.resume('other', active, 500)).toBeUndefined();
    for (const changed of [{ tabId: 't2' }, { sessionId: 's2' }, { revision: 4 }, { url: 'https://example.org/4' }]) {
      expect(buffer.resume('task', { ...active, ...changed }, 500)).toBeUndefined();
    }
    for (const offset of [0, 500, 1000]) {
      expect(buffer.resume('task', active, 500)?.pages[0]?.offset).toBe(offset);
    }
    expect(buffer.resume('task', active, 500)).toBeUndefined();
  });

  it('does not extend snapshot lifetime on each read', () => {
    vi.useFakeTimers();
    try {
      const buffer = new PageReadBuffer();
      const page = source(3, 'a'.repeat(2500));
      buffer.store('task', page, [page]);
      vi.advanceTimersByTime(119_000);
      expect(buffer.resume('task', active, 500)).toBeDefined();
      vi.advanceTimersByTime(1000);
      expect(buffer.resume('task', active, 500)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
