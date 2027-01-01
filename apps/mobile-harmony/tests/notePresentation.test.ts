import { describe, expect, it } from 'vitest';
import {
  countNoteCharacters,
  formatNoteMetaSummary,
  formatNoteTimestamp,
  formatRecordingTimestampRef,
  mergeTagInput,
  normalizeNoteTags,
  parseRecordingTimestampRef,
  shouldShowNoteSearchInHeader,
} from '../entry/src/main/ets/common/notePresentation';
import { markdownSpans } from '../entry/src/main/ets/common/markdown';

describe('note presentation helpers', () => {
  const now = new Date(2026, 4, 15, 14, 30, 45).getTime(); // 2026-05-15 14:30:45 local

  it('formats relative timestamps without seconds in zh and en', () => {
    const today = new Date(2026, 4, 15, 9, 5, 59).getTime();
    const yesterday = new Date(2026, 4, 14, 21, 18, 33).getTime();
    const sameYear = new Date(2026, 1, 3, 8, 7, 12).getTime();
    const olderYear = new Date(2024, 10, 22, 16, 40, 28).getTime();

    expect(formatNoteTimestamp(today, 'zh-CN', now)).toBe('今天 09:05');
    expect(formatNoteTimestamp(today, 'en-US', now)).toBe('Today 09:05');

    expect(formatNoteTimestamp(yesterday, 'zh-CN', now)).toBe('昨天 21:18');
    expect(formatNoteTimestamp(yesterday, 'en-US', now)).toBe('Yesterday 21:18');

    expect(formatNoteTimestamp(sameYear, 'zh-CN', now)).toBe('2月3日 08:07');
    expect(formatNoteTimestamp(sameYear, 'en-US', now)).toBe('Feb 3, 08:07');

    expect(formatNoteTimestamp(olderYear, 'zh-CN', now)).toBe('2024年11月22日 16:40');
    expect(formatNoteTimestamp(olderYear, 'en-US', now)).toBe('Nov 22, 2024 16:40');

    // Never displays seconds (no HH:mm:ss pattern)
    for (const ts of [today, yesterday, sameYear, olderYear]) {
      expect(formatNoteTimestamp(ts, 'zh-CN', now)).not.toMatch(/:\d{2}:\d{2}/);
      expect(formatNoteTimestamp(ts, 'en-US', now)).not.toMatch(/:\d{2}:\d{2}/);
    }
  });

  it('counts readable characters and formats creation metadata summary', () => {
    const md = '# 标题\n\n- [ ] 准备 **发布** [文档](https://example.com)\n![img](xopc-attachment://notes/n1/a1)';
    expect(countNoteCharacters(md)).toBe(8); // 标题准备发布文档
    expect(countNoteCharacters('')).toBe(0);

    const created = new Date(2026, 4, 15, 10, 15, 0).getTime();
    expect(formatNoteMetaSummary(created, md, 'zh-CN', now)).toBe('创建于 今天 10:15 · 8 字');
    expect(formatNoteMetaSummary(created, 'Hello **world**', 'en-US', now)).toBe('Created Today 10:15 · 10 chars');
  });

  it('decides header search button visibility based on headings or length >= 240', () => {
    expect(shouldShowNoteSearchInHeader('')).toBe(false);
    expect(shouldShowNoteSearchInHeader('Short quick capture note.')).toBe(false);
    expect(shouldShowNoteSearchInHeader('## Outline heading\nShort body')).toBe(true);
    expect(shouldShowNoteSearchInHeader('```bash\n# comment inside fence\n```\nShort')).toBe(false);
    expect(shouldShowNoteSearchInHeader('a'.repeat(239))).toBe(false);
    expect(shouldShowNoteSearchInHeader('a'.repeat(240))).toBe(true);
  });

  it('formats and parses voice recording timestamp refs and detects them in markdownSpans', () => {
    const zhRef = formatRecordingTimestampRef(1, 84_000, true);
    const enRef = formatRecordingTimestampRef(2, 3_723_000, false);

    expect(zhRef).toBe('[录音1 · 01:24]');
    expect(enRef).toBe('[Clip 2 · 01:02:03]');

    expect(parseRecordingTimestampRef(zhRef)).toEqual({ clipIndex: 1, seconds: 84 });
    expect(parseRecordingTimestampRef(enRef)).toEqual({ clipIndex: 2, seconds: 3723 });
    expect(parseRecordingTimestampRef('[录音0 · 01:00]')).toBeUndefined();
    expect(parseRecordingTimestampRef('[Clip 1 · 01:65]')).toBeUndefined();
    expect(parseRecordingTimestampRef('plain text')).toBeUndefined();

    const spans = markdownSpans('Key point [录音1 · 01:24] and [Clip 2 · 00:45] plus [Clip 1 · 01:00](https://example.com)');
    const timestampSpans = spans.filter((s) => s.kind === 'recording_timestamp');
    expect(timestampSpans).toEqual([
      expect.objectContaining({ text: '[录音1 · 01:24]', href: 'xopc-recording-ts://1/84' }),
      expect.objectContaining({ text: '[Clip 2 · 00:45]', href: 'xopc-recording-ts://2/45' }),
    ]);
    expect(spans.some((s) => s.kind === 'link' && s.href === 'https://example.com')).toBe(true);

    // Invalid timestamp values stay plain text and never turn into timestamp pills or links
    const invalidSpans = markdownSpans('Check [Clip 1 · 01:65] and [录音0 · 00:10]');
    expect(invalidSpans.every((s) => s.kind === 'text')).toBe(true);
  });

  it('normalizes and merges tag input with #, whitespace, Chinese commas, and case-insensitive dedup', () => {
    expect(normalizeNoteTags(['  #Work ', '###design', 'work', '  ', '###', 'Ideas']))
      .toEqual(['Work', 'design', 'Ideas']);

    expect(mergeTagInput(['Work'], '#ideas， #WORK,  #Project ')).toEqual(['Work', 'ideas', 'Project']);
    expect(mergeTagInput(['Work'], '   ###  , ， ')).toEqual(['Work']);
    expect(mergeTagInput([], '#待办，#周报,待办')).toEqual(['待办', '周报']);
  });
});
