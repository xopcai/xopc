const LONG_PARAGRAPH_CHARS = 16_384;
const LONG_CODE_FENCE_CHARS = 102_400;
const LONG_LOG_MIN_CHARS = 32_768;
const LONG_LOG_MONOLITH_CHARS = 16_384;
const LONG_LOG_DENSE_MIN_LINES = 250;
const LONG_LOG_MAX_BLANK_LINE_RATIO = 0.05;
const LONG_LOG_MIN_TECH_CHAR_RATIO = 0.03;
const LONG_LOG_HARD_CIRCUIT_CHARS = 131_072;
const LONG_LOG_HARD_MONOLITH_CHARS = 65_536;
const MARKDOWN_LINK_SAMPLE_CHARS = 8_192;
const MARKDOWN_LINK_SAMPLE_RE = /!?\[[^\]\n]{1,120}\]\((?:https?:\/\/|xopc:\/\/|\/|#)/g;

export type LongLiteralResult =
  | { kind: 'paragraph'; text: string }
  | { kind: 'code'; language: string; incomplete: boolean; text: string }
  | { kind: 'log'; text: string; lineCount: number; forced: boolean };

function isTechnicalChar(code: number): boolean {
  // : / \ [ ] { } = | _ . - < >
  return (
    code === 58 || code === 47 || code === 92
    || code === 91 || code === 93 || code === 123 || code === 125
    || code === 61 || code === 124 || code === 95
    || code === 46 || code === 45 || code === 60 || code === 62
  );
}

function isAtxHeadingLine(source: string, start: number, end: number): boolean {
  let i = start;
  let spaces = 0;
  while (i < end && source.charCodeAt(i) === 32 && spaces < 3) { i++; spaces++; }
  let hashes = 0;
  while (i < end && source.charCodeAt(i) === 35 && hashes < 7) { i++; hashes++; }
  if (hashes === 0 || hashes > 6 || i >= end) return false;
  const next = source.charCodeAt(i);
  if (next !== 32 && next !== 9) return false;
  while (i < end && (source.charCodeAt(i) === 32 || source.charCodeAt(i) === 9)) i++;
  return i < end;
}

function isFenceLine(source: string, start: number, end: number): boolean {
  let i = start;
  let spaces = 0;
  while (i < end && source.charCodeAt(i) === 32 && spaces < 3) { i++; spaces++; }
  if (i + 2 >= end) return false;
  const ch = source.charCodeAt(i);
  return (ch === 96 || ch === 126) && source.charCodeAt(i + 1) === ch && source.charCodeAt(i + 2) === ch;
}

function isTableSeparatorLine(source: string, start: number, end: number): boolean {
  if (end - start < 3 || end - start > 512) return false;
  let hasPipe = false;
  let dashRuns = 0;
  let currentDashes = 0;
  for (let i = start; i < end; i++) {
    const ch = source.charCodeAt(i);
    if (ch === 124) { // |
      hasPipe = true;
      if (currentDashes >= 3) dashRuns++;
      currentDashes = 0;
    } else if (ch === 45) { // -
      currentDashes++;
    } else if (ch === 58 || ch === 32 || ch === 9) { // : space tab
      if (currentDashes >= 3) dashRuns++;
      currentDashes = 0;
    } else {
      return false;
    }
  }
  if (currentDashes >= 3) dashRuns++;
  // Require 2+ columns so single ASCII box dividers like `|----------------|` do not masquerade as tables.
  return hasPipe && dashRuns >= 2;
}

function lineContainsPipe(source: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (source.charCodeAt(i) === 124) return true;
  }
  return false;
}

function hasMultipleMarkdownLinks(source: string): boolean {
  const sample = source.length <= MARKDOWN_LINK_SAMPLE_CHARS * 2
    ? source
    : `${source.slice(0, MARKDOWN_LINK_SAMPLE_CHARS)}\n${source.slice(-MARKDOWN_LINK_SAMPLE_CHARS)}`;
  MARKDOWN_LINK_SAMPLE_RE.lastIndex = 0;
  let count = 0;
  while (MARKDOWN_LINK_SAMPLE_RE.exec(sample) !== null) {
    if (++count >= 2) return true;
  }
  return false;
}

function detectLongBareLog(markdown: string): Extract<LongLiteralResult, { kind: 'log' }> | null {
  const length = markdown.length;
  if (length < LONG_LOG_MIN_CHARS) return null;

  let lineCount = 0;
  let blankLineCount = 0;
  let headingCount = 0;
  let hasFence = false;
  let hasTableSep = false;
  let techChars = 0;
  let currentNoBlankChars = 0;
  let maxNoBlankChars = 0;
  let prevLineHasPipe = false;

  let lineStart = 0;
  for (let i = 0; i <= length; i++) {
    const isEnd = i === length;
    const ch = isEnd ? 10 : markdown.charCodeAt(i);
    if (!isEnd && isTechnicalChar(ch)) techChars++;
    if (ch !== 10 && !isEnd) continue;
    // Do not count the empty trailing segment after a final newline as an extra blank line.
    if (isEnd && lineStart === length) break;

    let lineEnd = i;
    if (lineEnd > lineStart && markdown.charCodeAt(lineEnd - 1) === 13) lineEnd--;
    lineCount++;

    let isBlank = true;
    for (let j = lineStart; j < lineEnd; j++) {
      const c = markdown.charCodeAt(j);
      if (c !== 32 && c !== 9 && c !== 13) { isBlank = false; break; }
    }

    if (isBlank) {
      blankLineCount++;
      if (currentNoBlankChars > maxNoBlankChars) maxNoBlankChars = currentNoBlankChars;
      currentNoBlankChars = 0;
      prevLineHasPipe = false;
    } else {
      currentNoBlankChars += (lineEnd - lineStart) + 1;
      if (headingCount < 2 && isAtxHeadingLine(markdown, lineStart, lineEnd)) headingCount++;
      if (!hasFence && isFenceLine(markdown, lineStart, lineEnd)) hasFence = true;
      if (!hasTableSep && prevLineHasPipe && isTableSeparatorLine(markdown, lineStart, lineEnd)) hasTableSep = true;
      prevLineHasPipe = !hasTableSep && lineContainsPipe(markdown, lineStart, lineEnd);
    }
    lineStart = i + 1;
  }
  if (currentNoBlankChars > maxNoBlankChars) maxNoBlankChars = currentNoBlankChars;

  // Hard circuit breaker: monolithic 128KB+ payloads without blank lines block the main thread
  // for hundreds of milliseconds per parse and must bypass full Markdown rendering.
  if (length >= LONG_LOG_HARD_CIRCUIT_CHARS && maxNoBlankChars >= LONG_LOG_HARD_MONOLITH_CHARS) {
    return { kind: 'log', text: markdown, lineCount, forced: true };
  }

  const techRatio = techChars / length;
  const isMonolithicLog = maxNoBlankChars >= LONG_LOG_MONOLITH_CHARS && techRatio >= LONG_LOG_MIN_TECH_CHAR_RATIO;
  const isDenseLineLog = lineCount >= LONG_LOG_DENSE_MIN_LINES && (blankLineCount / lineCount) < LONG_LOG_MAX_BLANK_LINE_RATIO;
  if (!isMonolithicLog && !isDenseLineLog) return null;

  // Protect structured Markdown documents (reports, specs, mixed prose + fences) from downgrade.
  if (headingCount >= 2 || hasFence || hasTableSep || hasMultipleMarkdownLinks(markdown)) return null;

  return { kind: 'log', text: markdown, lineCount, forced: false };
}

/** Bypass the full Markdown pipeline for giant literal prose, giant top-level fences, or bare logs. */
export function longLiteral(markdown: string): LongLiteralResult | null {
  if (markdown.length < LONG_PARAGRAPH_CHARS) return null;
  if (!/[^\p{L}\p{M}\p{N} ，。！？；：、（）「」《》…]/u.test(markdown) && !markdown.startsWith(' ')) {
    return { kind: 'paragraph', text: markdown };
  }
  // Beyond the syntax-highlighting budget, plain top-level fences are literal.
  // Leave indented, nested, embedded and chart/diagram fences to the full parser.
  if (markdown.length >= LONG_CODE_FENCE_CHARS && markdown.startsWith('```') && !markdown.includes('\r')
    && !markdown.includes('\0')) {
    const open = /^```([a-zA-Z0-9_+-]+)\n/.exec(markdown);
    if (open && open[1] !== 'mermaid' && open[1] !== 'chart' && open[1] !== 'math') {
      const start = open[0].length;
      const close = markdown.indexOf('```', start);
      if (close === -1 || (markdown[close - 1] === '\n' && /^```\n?$/.test(markdown.slice(close)))) {
        const end = close === -1 ? markdown.length : close;
        return {
          kind: 'code',
          language: open[1],
          incomplete: close < 0,
          text: markdown.slice(start, end - (end > start && markdown[end - 1] === '\n' ? 1 : 0)),
        };
      }
    }
  }
  return detectLongBareLog(markdown);
}
