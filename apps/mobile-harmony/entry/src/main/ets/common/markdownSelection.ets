import { markdownSpans, XopcMarkdownBlock, XopcMarkdownSpan } from './markdown';
import { markdownBlockGap } from './markdownLayout';
import { mayContainMath } from './mathMarkdown';

export interface XopcProseSpan {
  id: string;
  text: string;
  kind: string;
  href: string;
  highlightTone: string;
  headingLevel: number;
  muted: boolean;
}

export interface XopcProseRange {
  start: number;
  end: number;
}

export interface XopcMarkdownRenderSegment {
  id: string;
  kind: 'prose' | 'block';
  spans: XopcProseSpan[];
  blockRanges: XopcProseRange[];
  block?: XopcMarkdownBlock;
  blockIndex: number;
  gap: number;
}

export interface XopcMarkdownSegmentOptions {
  mathAllowed: boolean;
  interactiveTasks: boolean;
  collapsibleHeadings: boolean;
  compactReading: boolean;
}

function isTaskListBlock(block: XopcMarkdownBlock): boolean {
  return block.kind === 'list' && (block.text.startsWith('☐ ') || block.text.startsWith('☑ '));
}

export function isInlineProseEligibleBlock(
  block: XopcMarkdownBlock,
  options: XopcMarkdownSegmentOptions,
): boolean {
  if (block.kind === 'paragraph') {
    return !options.mathAllowed || !mayContainMath(block.text);
  }
  if (block.kind === 'heading') {
    return !options.collapsibleHeadings && (!options.mathAllowed || !mayContainMath(block.text));
  }
  if (block.kind === 'list') {
    if (options.interactiveTasks && isTaskListBlock(block)) return false;
    return !options.mathAllowed || !mayContainMath(block.text);
  }
  if (block.kind === 'quote') {
    return !options.mathAllowed || !mayContainMath(block.text);
  }
  return false;
}

function appendBlockSpans(
  block: XopcMarkdownBlock,
  blockIndex: number,
  spans: XopcProseSpan[],
): number {
  const indent = block.kind === 'list' && block.level > 0
    ? '  '.repeat(Math.min(block.level, 4))
    : '';
  const prefix = block.kind === 'quote' ? '▎ ' : indent;
  let appendedLength = 0;

  if (prefix.length > 0) {
    spans.push({
      id: blockIndex.toString() + '-prefix',
      text: prefix,
      kind: 'text',
      href: '',
      highlightTone: '',
      headingLevel: 0,
      muted: true,
    });
    appendedLength += prefix.length;
  }

  const parsed: XopcMarkdownSpan[] = markdownSpans(block.text);
  const headingLevel = block.kind === 'heading' ? block.level : 0;
  const muted = block.kind === 'quote';
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item.text) continue;
    spans.push({
      id: blockIndex.toString() + '-' + item.id + '-' + i.toString(),
      text: item.text,
      kind: item.kind,
      href: item.href || '',
      highlightTone: item.highlightTone || '',
      headingLevel,
      muted,
    });
    appendedLength += item.text.length;
  }
  return appendedLength;
}

export function buildMarkdownRenderSegments(
  blocks: XopcMarkdownBlock[],
  options: XopcMarkdownSegmentOptions,
): XopcMarkdownRenderSegment[] {
  const segments: XopcMarkdownRenderSegment[] = [];
  let proseSpans: XopcProseSpan[] = [];
  let proseRanges: XopcProseRange[] = [];
  let proseStartIndex = -1;
  let proseId = '';
  let proseGap = 0;
  let cursor = 0;

  const flushProse = (): void => {
    if (proseSpans.length === 0) return;
    segments.push({
      id: 'prose-' + proseId,
      kind: 'prose',
      spans: proseSpans,
      blockRanges: proseRanges,
      blockIndex: proseStartIndex,
      gap: proseGap,
    });
    proseSpans = [];
    proseRanges = [];
    proseStartIndex = -1;
    proseId = '';
    proseGap = 0;
    cursor = 0;
  };

  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    const gap = options.compactReading
      ? markdownBlockGap(block, index > 0 ? blocks[index - 1] : undefined)
      : (index > 0 ? 12 : 0);
    if (isInlineProseEligibleBlock(block, options)) {
      if (proseSpans.length === 0) {
        proseStartIndex = index;
        proseId = block.id;
        proseGap = gap;
      } else {
        const previous = blocks[index - 1];
        const compactListPair = block.kind === 'list' && previous && previous.kind === 'list';
        const compactQuotePair = block.kind === 'quote' && previous && previous.kind === 'quote';
        const separator = (compactListPair || compactQuotePair) ? '\n' : '\n\n';
        proseSpans.push({
          id: index.toString() + '-sep',
          text: separator,
          kind: 'text',
          href: '',
          highlightTone: '',
          headingLevel: 0,
          muted: false,
        });
        cursor += separator.length;
      }
      const start = cursor;
      const len = appendBlockSpans(block, index, proseSpans);
      cursor += len;
      if (len > 0) {
        proseRanges.push({ start, end: cursor });
      }
    } else {
      flushProse();
      segments.push({
        id: 'block-' + block.id,
        kind: 'block',
        spans: [],
        blockRanges: [],
        block,
        blockIndex: index,
        gap,
      });
    }
  }
  flushProse();
  return segments;
}

export function enclosingProseRange(
  ranges: XopcProseRange[],
  start: number,
  end: number,
): XopcProseRange | undefined {
  if (ranges.length === 0 || end <= start) return undefined;
  let unionStart = Number.MAX_SAFE_INTEGER;
  let unionEnd = -1;
  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i];
    if (start < range.end && end > range.start) {
      if (range.start < unionStart) unionStart = range.start;
      if (range.end > unionEnd) unionEnd = range.end;
    }
  }
  if (unionEnd <= unionStart) return undefined;
  return { start: unionStart, end: unionEnd };
}

export function canExpandSelectionToParagraph(
  ranges: XopcProseRange[],
  start: number,
  end: number,
): boolean {
  const expanded = enclosingProseRange(ranges, start, end);
  if (!expanded) return false;
  return expanded.start < start || expanded.end > end;
}

export function computeProseParagraphRangesFromText(doc: string): XopcProseRange[] {
  const ranges: XopcProseRange[] = [];
  const total = doc.length;
  let index = 0;
  while (index < total) {
    while (index < total && doc[index] === '\n') index++;
    if (index >= total) break;
    const start = index;
    const nextBreak = doc.indexOf('\n', start);
    const end = nextBreak >= 0 ? nextBreak : total;
    if (end > start) {
      ranges.push({ start, end });
    }
    index = nextBreak >= 0 ? nextBreak + 1 : total;
  }
  return ranges;
}

export function computeAnchoredSelectionRange(
  doc: string,
  ranges: XopcProseRange[],
  anchorFraction?: number,
): XopcProseRange | undefined {
  const total = doc.length;
  if (total <= 0) return undefined;
  if (total <= 160) return { start: 0, end: total };
  if (anchorFraction === undefined || !Number.isFinite(anchorFraction)) {
    return undefined;
  }
  if (ranges.length === 0) return { start: 0, end: total };
  const clamped = Math.max(0, Math.min(1, anchorFraction));
  const targetIndex = Math.min(ranges.length - 1, Math.max(0, Math.floor(clamped * ranges.length)));
  return ranges[targetIndex];
}
