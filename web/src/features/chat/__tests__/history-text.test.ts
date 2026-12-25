import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Message } from '../messages/messages.types';
import { packHistoryText, unpackHistoryText } from '../session/history-text-codec';

describe('history text residency', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each(['\ufeff甲😀乙', '\udc00字\ud800', '\u0000abc\r\n'])('preserves exact UTF-16 code units', value => {
    const text = value.repeat(10000);
    const bytes = packHistoryText(text)!;
    expect(bytes.length).toBeLessThan(text.length);
    expect(unpackHistoryText(bytes, text.length)).toBe(text);
  });

  it.each([true, false])('reads the same frozen part before and after packing with worker available = %s', async available => {
    vi.useFakeTimers();
    const start = vi.fn();
    vi.stubGlobal('Worker', class {
      constructor() { start(); }
      onmessage?: (message: { data: (Uint8Array | null)[] }) => void;
      postMessage(values: string[]) {
        if (!available) throw new Error('Worker blocked');
        expect(values.join('').length).toBeLessThanOrEqual(128 * 1024);
        this.onmessage?.({ data: values.map(packHistoryText) });
      }
      terminate() {}
    });
    const { prepareHistoryText, historyFieldLength } = await import('../session/history-text');
    const text = '原文😀'.repeat(18000);
    const rows = Array.from({ length: 12 }, (_, index): Message => ({
      role: 'assistant', content: [{ type: 'text', text: text + index },
        { type: 'tool_use', name: 'tool', id: String(index), status: 'done', result: text }],
    }));
    // A surrogate pair straddles the first worker transfer, followed by several evictions.
    rows.push({ role: 'assistant', content: [{ type: 'text', text: '甲'.repeat(131071) + '😀' + text.repeat(30) }] });
    const original = JSON.stringify(rows);
    for (const row of rows) {
      prepareHistoryText(row);
      row.content.forEach(Object.freeze);
    }
    expect(JSON.stringify(rows)).toBe(original);
    await Promise.resolve();
    vi.advanceTimersByTime(16);
    expect(start).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(start).toHaveBeenCalledTimes(1);
    expect(historyFieldLength(rows[0].content[1], 'result')).toBe(text.length);
    expect(JSON.stringify(rows)).toBe(original);
    expect(JSON.stringify(structuredClone(rows))).toBe(original);
  });
});
