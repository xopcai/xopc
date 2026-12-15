import { describe, expect, it } from 'vitest';
import {
  CHAT_TIME_SEPARATOR_GAP_MS,
  chatTimeSeparatorLabel,
  formatChatTimeSeparator,
  parseChatTimestamp,
  shouldShowChatTimeSeparator,
} from '../entry/src/main/ets/common/chatTime.ets';
import { historyRows } from '../entry/src/main/ets/common/chatProtocol.ets';
import { mergeAssistantRows } from '../entry/src/main/ets/common/chatRichContent.ets';
import { chatPresentationRows } from '../entry/src/main/ets/common/chatPresentation.ets';
import { reduceChatStream } from '../entry/src/main/ets/common/chatStream.ets';
import type { XopcChatRow, XopcHistory } from '../entry/src/main/ets/model/chat.ets';

describe('chatTime', () => {
  it('parses millisecond numbers, second numbers, numeric strings, ISO strings, and rejects invalid values', () => {
    expect(parseChatTimestamp(1_784_064_000_000)).toBe(1_784_064_000_000);
    expect(parseChatTimestamp(1_784_064_002)).toBe(1_784_064_002_000);
    expect(parseChatTimestamp('1784064003000')).toBe(1_784_064_003_000);
    expect(parseChatTimestamp('2026-07-14T21:20:01.000Z')).toBe(1_784_064_001_000);
    expect(parseChatTimestamp(0)).toBeUndefined();
    expect(parseChatTimestamp(-100)).toBeUndefined();
    expect(parseChatTimestamp('')).toBeUndefined();
    expect(parseChatTimestamp('not-a-date')).toBeUndefined();
    expect(parseChatTimestamp(undefined)).toBeUndefined();
  });

  it('shows separators on first timestamp, 30-minute gaps, and local day boundaries', () => {
    const morning = new Date(2026, 8, 22, 9, 0, 0).getTime();
    expect(shouldShowChatTimeSeparator(undefined, undefined)).toBe(false);
    expect(shouldShowChatTimeSeparator(0, undefined)).toBe(false);
    expect(shouldShowChatTimeSeparator(morning, undefined)).toBe(true);
    expect(shouldShowChatTimeSeparator(morning + CHAT_TIME_SEPARATOR_GAP_MS - 1_000, morning)).toBe(false);
    expect(shouldShowChatTimeSeparator(morning + CHAT_TIME_SEPARATOR_GAP_MS, morning)).toBe(true);
    expect(shouldShowChatTimeSeparator(morning - 5 * 60_000, morning)).toBe(false);

    const lateNight = new Date(2026, 8, 22, 23, 59, 0).getTime();
    const nextDay = new Date(2026, 8, 23, 0, 1, 0).getTime();
    expect(shouldShowChatTimeSeparator(nextDay, lateNight)).toBe(true);
  });

  it('skips missing timestamps without resetting the previous timestamp anchor', () => {
    const first = new Date(2026, 8, 22, 9, 0, 0).getTime();
    const now = first + 10 * 60_000;
    const rows: XopcChatRow[] = [undefined, first, undefined, first + 10 * 60_000, first + 45 * 60_000]
      .map((timestampMs, index) => ({ id: String(index), role: 'user', text: '', timestampMs }));
    const labels = rows.map((_, index) => chatTimeSeparatorLabel(rows, index, now, 'zh-CN'));
    expect(labels[0]).toBe('');
    expect(labels[1]).toContain('今天');
    expect(labels[2]).toBe('');
    expect(labels[3]).toBe('');
    expect(labels[4]).toContain('今天');
  });

  it('reads only adjacent valid timestamps in a long timeline', () => {
    const visited: number[] = [];
    const rows: XopcChatRow[] = Array.from({ length: 10_000 }, (_, i) => ({
      id: String(i), role: 'user', text: '',
      get timestampMs() { visited.push(i); return 1_700_000_000_000 + i; },
    }));
    expect(chatTimeSeparatorLabel(rows, 9999, 1_700_000_000_000, 'zh')).toBe('');
    expect(visited).toEqual([9999, 9998]);
  });

  it('formats today, yesterday, same-year, and cross-year labels in zh and en', () => {
    const now = new Date(2026, 10, 30, 14, 0, 0).getTime();
    const today = new Date(2026, 10, 30, 9, 5, 0).getTime();
    const yesterday = new Date(2026, 10, 29, 18, 20, 0).getTime();
    const sameYear = new Date(2026, 7, 15, 8, 30, 0).getTime();
    const previousYear = new Date(2025, 10, 28, 18, 20, 0).getTime();

    expect(formatChatTimeSeparator(today, now, 'zh-CN')).toMatch(/^今天 /);
    expect(formatChatTimeSeparator(yesterday, now, 'zh-CN')).toMatch(/^昨天 /);
    expect(formatChatTimeSeparator(sameYear, now, 'zh-CN')).not.toContain('2026');
    expect(formatChatTimeSeparator(previousYear, now, 'zh-CN')).toContain('2025');

    expect(formatChatTimeSeparator(today, now, 'en-US')).toMatch(/^Today /);
    expect(formatChatTimeSeparator(yesterday, now, 'en-US')).toMatch(/^Yesterday /);
    expect(formatChatTimeSeparator(sameYear, now, 'en-US')).not.toContain('2026');
    expect(formatChatTimeSeparator(previousYear, now, 'en-US')).toContain('2025');
  });

  it('preserves timestamps through history parsing, assistant merge, streaming, and presentation', () => {
    const history: XopcHistory = {
      session: {
        key: 'conv-1',
        messages: [
          { id: 'u1', role: 'user', content: 'hi', timestamp: 1_784_064_000_000 },
          { id: 'a1', role: 'assistant', turnId: 't1', content: 'part 1', timestamp: '2026-07-14T21:20:01.000Z' },
          { id: 'a2', role: 'assistant', turnId: 't1', content: 'part 2', timestamp: 1_784_064_009_000 },
        ],
      },
      pagination: { hasMore: false },
    };

    const rows = mergeAssistantRows(historyRows(history));
    expect(rows).toHaveLength(2);
    expect(rows[0].timestampMs).toBe(1_784_064_000_000);
    expect(rows[1].timestampMs).toBe(1_784_064_001_000);

    const live = reduceChatStream(undefined, 'assistant_delta', { delta: 'streaming', messageId: 'm1' }, 't1');
    expect(live.timestampMs).toBeGreaterThan(0);
    const live2 = reduceChatStream(live, 'assistant_delta', { delta: ' more', messageId: 'm1' }, 't1');
    expect(live2.timestampMs).toBe(live.timestampMs);

    const presented: XopcChatRow[] = chatPresentationRows(rows, live2, 't1');
    expect(presented).toHaveLength(2);
    expect(presented[1].timestampMs).toBe(1_784_064_001_000);
  });
});
