import { describe, expect, it } from 'vitest';
import { markdownBlocks } from '../entry/src/main/ets/common/markdown.ets';
import {
  buildMarkdownRenderSegments,
  canExpandSelectionToParagraph,
  computeAnchoredSelectionRange,
  computeProseParagraphRangesFromText,
  enclosingProseRange,
} from '../entry/src/main/ets/common/markdownSelection.ets';

describe('markdown inline selection helpers', () => {
  it('groups consecutive prose blocks into one selectable segment while keeping rich blocks intact', () => {
    const blocks = markdownBlocks([
      '## Summary',
      '',
      'First paragraph with **bold** text.',
      '',
      '- Item one',
      '- Item two',
      '',
      '> Quoted line',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      'Closing paragraph.',
    ].join('\n'));

    const segments = buildMarkdownRenderSegments(blocks, {
      mathAllowed: true,
      interactiveTasks: false,
      collapsibleHeadings: false,
      compactReading: true,
    });

    expect(segments.map((s) => s.kind)).toEqual(['prose', 'block', 'prose']);
    expect(segments[0].blockRanges.length).toBe(5);
    expect(segments[1].block?.kind).toBe('code');
    expect(segments[2].blockRanges.length).toBe(1);
  });

  it('keeps math paragraphs and tables outside prose groups', () => {
    const blocks = markdownBlocks([
      'Intro paragraph.',
      '',
      'Inline math $E = mc^2$ here.',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      'Outro paragraph.',
    ].join('\n'));

    const segments = buildMarkdownRenderSegments(blocks, {
      mathAllowed: true,
      interactiveTasks: false,
      collapsibleHeadings: false,
      compactReading: true,
    });

    expect(segments.map((s) => s.kind)).toEqual(['prose', 'block', 'block', 'prose']);
  });

  it('expands partial word selection to its enclosing paragraph range', () => {
    const doc = 'First paragraph.\nSecond paragraph with target word.\nThird paragraph.';
    const ranges = computeProseParagraphRangesFromText(doc);
    const wordStart = doc.indexOf('target');
    const wordEnd = wordStart + 'target'.length;

    expect(canExpandSelectionToParagraph(ranges, wordStart, wordEnd)).toBe(true);
    const expanded = enclosingProseRange(ranges, wordStart, wordEnd);
    expect(expanded).toBeDefined();
    expect(doc.slice(expanded!.start, expanded!.end)).toBe('Second paragraph with target word.');
    expect(canExpandSelectionToParagraph(ranges, expanded!.start, expanded!.end)).toBe(false);
  });

  it('avoids jumping to paragraph zero on long text without anchor and respects explicit anchor', () => {
    const paragraphs = Array.from({ length: 10 }, (_, idx) =>
      `Paragraph ${idx} has enough characters so the document easily exceeds 160 characters total.`);
    const doc = paragraphs.join('\n');
    const ranges = computeProseParagraphRangesFromText(doc);

    expect(computeAnchoredSelectionRange(doc, ranges, undefined)).toBeUndefined();

    const anchored = computeAnchoredSelectionRange(doc, ranges, 0.72);
    expect(anchored).toBeDefined();
    expect(doc.slice(anchored!.start, anchored!.end)).toContain('Paragraph 7');
  });
});
