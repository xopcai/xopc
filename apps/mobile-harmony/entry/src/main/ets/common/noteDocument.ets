/** Canonical rich-text block and inline document model backed by standard GFM Markdown. */

export type XopcHighlightTone = 'amber' | 'mint' | 'blue' | 'purple' | 'coral';

export type XopcNoteBlockKind =
  'paragraph' | 'heading' | 'bullet' | 'numbered' | 'todo' | 'quote' | 'callout'
  | 'code' | 'table' | 'divider' | 'image' | 'attachment';

export interface XopcNoteInlineRun {
  text: string;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  href: string;
  highlight: string;
}

export interface XopcNoteDocBlock {
  id: string;
  kind: XopcNoteBlockKind;
  level: number;
  order: number;
  checked: boolean;
  calloutKind: string;
  language: string;
  text: string;
  headers: string[];
  alignments: string[];
  rows: string[][];
  alt: string;
  href: string;
  compactImage: boolean;
}

export const XOPC_HIGHLIGHT_TONES: XopcHighlightTone[] = ['amber', 'mint', 'blue', 'purple', 'coral'];

const ATTACHMENT_URI_PREFIX = 'xopc-attachment://notes/';

let blockIdCounter: number = 0;

export function createNoteBlockId(): string {
  blockIdCounter++;
  return 'nb-' + blockIdCounter.toString();
}

export function createEmptyNoteBlock(kind: XopcNoteBlockKind = 'paragraph', text: string = ''): XopcNoteDocBlock {
  return {
    id: createNoteBlockId(),
    kind,
    level: kind === 'heading' ? 1 : 0,
    order: 1,
    checked: false,
    calloutKind: kind === 'callout' ? 'NOTE' : '',
    language: '',
    text,
    headers: kind === 'table' ? ['列 1', '列 2'] : [],
    alignments: kind === 'table' ? ['left', 'left'] : [],
    rows: kind === 'table' ? [['', ''], ['', '']] : [],
    alt: '',
    href: '',
    compactImage: false,
  };
}

export function cloneNoteBlock(block: XopcNoteDocBlock): XopcNoteDocBlock {
  return {
    id: block.id,
    kind: block.kind,
    level: block.level,
    order: block.order,
    checked: block.checked,
    calloutKind: block.calloutKind,
    language: block.language,
    text: block.text,
    headers: block.headers.slice(),
    alignments: block.alignments.slice(),
    rows: block.rows.map((row: string[]): string[] => row.slice()),
    alt: block.alt,
    href: block.href,
    compactImage: block.compactImage,
  };
}

function splitTableLine(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  let backticks = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (ch === '`') {
      let end = i;
      while (trimmed[end] === '`') end++;
      const count = end - i;
      if (backticks === 0) backticks = count;
      else if (backticks === count) backticks = 0;
      current += trimmed.slice(i, end);
      i = end - 1;
    } else if (ch === '|' && backticks === 0) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isSeparatorLine(cells: string[], expectedCount: number): boolean {
  if (cells.length !== expectedCount || cells.length === 0) return false;
  return cells.every((cell: string): boolean => /^:?-{3,}:?$/.test(cell));
}

function parseAlignments(cells: string[]): string[] {
  return cells.map((cell: string): string => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function escapeTableCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

export function normalizeHighlightTone(raw: string): XopcHighlightTone {
  if (raw === 'mint' || raw === 'blue' || raw === 'purple' || raw === 'coral') return raw;
  return 'amber';
}

/** Parses inline Markdown formatting including bold, italic, strike, code, links and two-tone highlights. */
export function parseNoteInlineRuns(source: string): XopcNoteInlineRun[] {
  if (!source) return [];
  const runs: XopcNoteInlineRun[] = [];
  const pattern = /(`+)[^\n]*?\1(?!`)|==(?:\{(amber|mint|blue|purple|coral)\})?([^\n=]+?)==|\[(?:\\.|[^\]\\])*\]\((?:\\.|[^()\\]|\([^()]*\))*\)|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|_[^_\n]+_/g;
  let cursor = 0;
  let match: RegExpExecArray | null = pattern.exec(source);
  while (match) {
    if (match.index > cursor) {
      runs.push({
        text: source.slice(cursor, match.index),
        bold: false, italic: false, strike: false, code: false, href: '', highlight: '',
      });
    }
    const token = match[0];
    if (token.startsWith('`')) {
      const ticks = token.match(/^`+/)?.[0] ?? '`';
      const inner = token.endsWith(ticks) && token.length > ticks.length * 2
        ? token.slice(ticks.length, -ticks.length) : token;
      runs.push({ text: inner, bold: false, italic: false, strike: false, code: true, href: '', highlight: '' });
    } else if (token.startsWith('==')) {
      const tone = normalizeHighlightTone(match[2] ?? 'amber');
      const inner = match[3] ?? '';
      runs.push({ text: inner, bold: false, italic: false, strike: false, code: false, href: '', highlight: tone });
    } else if (token.startsWith('[')) {
      const split = token.indexOf('](');
      if (split > 0) {
        const label = token.slice(1, split).replace(/\\([\\\[\]])/g, '$1');
        const href = token.slice(split + 2, -1).replace(/\\([()])/g, '$1');
        runs.push({ text: label || href, bold: false, italic: false, strike: false, code: false, href, highlight: '' });
      } else {
        runs.push({ text: token, bold: false, italic: false, strike: false, code: false, href: '', highlight: '' });
      }
    } else if (token.startsWith('**') || token.startsWith('__')) {
      runs.push({ text: token.slice(2, -2), bold: true, italic: false, strike: false, code: false, href: '', highlight: '' });
    } else if (token.startsWith('~~')) {
      runs.push({ text: token.slice(2, -2), bold: false, italic: false, strike: true, code: false, href: '', highlight: '' });
    } else {
      runs.push({ text: token.slice(1, -1), bold: false, italic: true, strike: false, code: false, href: '', highlight: '' });
    }
    cursor = match.index + token.length;
    match = pattern.exec(source);
  }
  if (cursor < source.length) {
    runs.push({
      text: source.slice(cursor),
      bold: false, italic: false, strike: false, code: false, href: '', highlight: '',
    });
  }
  return runs;
}

/** Serializes inline runs back to canonical Markdown. */
export function serializeNoteInlineRuns(runs: XopcNoteInlineRun[]): string {
  let out = '';
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (!run.text) continue;
    let value = run.text;
    if (run.href) {
      const escapedLabel = value.replace(/([\\\[\]])/g, '\\$1');
      value = '[' + escapedLabel + '](' + run.href + ')';
    } else if (run.code) {
      value = '`' + value + '`';
    } else {
      if (run.bold) value = '**' + value + '**';
      if (run.italic) value = '*' + value + '*';
      if (run.strike) value = '~~' + value + '~~';
      if (run.highlight) {
        const tone = normalizeHighlightTone(run.highlight);
        value = tone === 'amber' ? '==' + value + '==' : '=={' + tone + '}' + value + '==';
      }
    }
    out += value;
  }
  return out;
}

/** Strips inline Markdown markers for plain display snippets. */
export function stripInlineMarkdown(source: string): string {
  return parseNoteInlineRuns(source).map((run: XopcNoteInlineRun): string => run.text).join('');
}

/** Parses canonical Markdown into structured visual blocks for the WYSIWYG note editor. */
export function parseNoteDocument(markdown: string): XopcNoteDocBlock[] {
  const normalized = markdown.replace(/\r\n?/g, '\n');
  if (!normalized.length) return [createEmptyNoteBlock('paragraph', '')];
  const lines = normalized.split('\n');
  const blocks: XopcNoteDocBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const language = fenceMatch[2].trim().split(/\s+/)[0] ?? '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const closeMatch = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
        if (closeMatch && closeMatch[1][0] === fence[0] && closeMatch[1].length >= fence.length) {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      const block = createEmptyNoteBlock('code', codeLines.join('\n'));
      block.language = language;
      blocks.push(block);
      continue;
    }

    // Blank line separator between blocks
    if (!line.trim()) {
      i++;
      continue;
    }

    // GFM Pipe Table
    if (line.includes('|') && i + 1 < lines.length) {
      const headers = splitTableLine(line);
      const separatorCells = splitTableLine(lines[i + 1]);
      if (isSeparatorLine(separatorCells, headers.length)) {
        const alignments = parseAlignments(separatorCells);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          const rowCells = splitTableLine(lines[i]);
          const padded: string[] = [];
          for (let col = 0; col < headers.length; col++) {
            padded.push(rowCells[col] ?? '');
          }
          rows.push(padded);
          i++;
        }
        const block = createEmptyNoteBlock('table', '');
        block.headers = headers;
        block.alignments = alignments;
        block.rows = rows.length ? rows : [headers.map((): string => '')];
        blocks.push(block);
        continue;
      }
    }

    // Standalone inline image (supports ![alt|thumb](href))
    const imageMatch = /^!\[((?:\\.|[^\]])*)\]\(([^)\s]+)\)\s*$/.exec(line.trim());
    if (imageMatch) {
      const rawAlt = imageMatch[1].replace(/\\([\\\[\]])/g, '$1');
      const compactImage = rawAlt.endsWith('|thumb');
      const alt = compactImage ? rawAlt.slice(0, -6) : rawAlt;
      const block = createEmptyNoteBlock('image', '');
      block.alt = alt;
      block.href = imageMatch[2];
      block.compactImage = compactImage;
      blocks.push(block);
      i++;
      continue;
    }

    // Standalone note attachment link (audio / file capsule)
    const attachMatch = /^\[((?:\\.|[^\]])*)\]\((xopc-attachment:\/\/notes\/[^)\s]+)\)\s*$/.exec(line.trim());
    if (attachMatch) {
      const label = attachMatch[1].replace(/\\([\\\[\]])/g, '$1');
      const block = createEmptyNoteBlock('attachment', label);
      block.alt = label;
      block.href = attachMatch[2];
      blocks.push(block);
      i++;
      continue;
    }

    // Horizontal divider
    if (/^\s{0,3}(---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push(createEmptyNoteBlock('divider', ''));
      i++;
      continue;
    }

    // Heading H1–H3 (clamp H4–H6 to H3 for note editor)
    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const block = createEmptyNoteBlock('heading', headingMatch[2]);
      block.level = Math.min(3, headingMatch[1].length);
      blocks.push(block);
      i++;
      continue;
    }

    // Checklist item: - [ ] / - [x]
    const todoMatch = /^(\s*)[-+*]\s+\[([ xX])\]\s?(.*)$/.exec(line);
    if (todoMatch) {
      const block = createEmptyNoteBlock('todo', todoMatch[3]);
      block.level = Math.min(3, Math.floor(todoMatch[1].length / 2));
      block.checked = todoMatch[2].toLowerCase() === 'x';
      blocks.push(block);
      i++;
      continue;
    }

    // Bullet item
    const bulletMatch = /^(\s*)[-+*]\s+(.*)$/.exec(line);
    if (bulletMatch) {
      const block = createEmptyNoteBlock('bullet', bulletMatch[2]);
      block.level = Math.min(3, Math.floor(bulletMatch[1].length / 2));
      blocks.push(block);
      i++;
      continue;
    }

    // Numbered list item
    const numberedMatch = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
    if (numberedMatch) {
      const block = createEmptyNoteBlock('numbered', numberedMatch[3]);
      block.level = Math.min(3, Math.floor(numberedMatch[1].length / 2));
      block.order = Math.max(1, Number.parseInt(numberedMatch[2], 10) || 1);
      blocks.push(block);
      i++;
      continue;
    }

    // Callout block: > [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]
    const calloutMatch = /^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(line);
    if (calloutMatch) {
      const kind = calloutMatch[1].toUpperCase();
      const bodyLines: string[] = [];
      if (calloutMatch[2].trim()) bodyLines.push(calloutMatch[2].trim());
      i++;
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        bodyLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      const block = createEmptyNoteBlock('callout', bodyLines.join('\n'));
      block.calloutKind = kind;
      blocks.push(block);
      continue;
    }

    // Blockquote
    const quoteMatch = /^\s*>\s?(.*)$/.exec(line);
    if (quoteMatch) {
      const quoteLines: string[] = [quoteMatch[1]];
      i++;
      while (i < lines.length && /^\s*>\s?/.test(lines[i]) && !/^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push(createEmptyNoteBlock('quote', quoteLines.join('\n')));
      continue;
    }

    // Paragraph (single line per block for crisp mobile editing)
    blocks.push(createEmptyNoteBlock('paragraph', line));
    i++;
  }

  return blocks.length ? blocks : [createEmptyNoteBlock('paragraph', '')];
}

/** Serializes structured visual blocks back into clean canonical GFM Markdown. */
export function serializeNoteDocument(blocks: XopcNoteDocBlock[]): string {
  const parts: string[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const prev = i > 0 ? blocks[i - 1] : undefined;
    const isListLike = block.kind === 'bullet' || block.kind === 'numbered' || block.kind === 'todo';
    const prevListLike = prev !== undefined && (prev.kind === 'bullet' || prev.kind === 'numbered' || prev.kind === 'todo');

    let serialized = '';
    if (block.kind === 'heading') {
      const level = Math.max(1, Math.min(3, block.level || 1));
      serialized = '#'.repeat(level) + ' ' + block.text;
    } else if (block.kind === 'bullet') {
      const indent = '  '.repeat(Math.max(0, Math.min(3, block.level)));
      serialized = indent + '- ' + block.text;
    } else if (block.kind === 'numbered') {
      const indent = '  '.repeat(Math.max(0, Math.min(3, block.level)));
      const num = Math.max(1, block.order || 1);
      serialized = indent + num.toString() + '. ' + block.text;
    } else if (block.kind === 'todo') {
      const indent = '  '.repeat(Math.max(0, Math.min(3, block.level)));
      serialized = indent + (block.checked ? '- [x] ' : '- [ ] ') + block.text;
    } else if (block.kind === 'quote') {
      serialized = block.text.split('\n').map((line: string): string => '> ' + line).join('\n');
    } else if (block.kind === 'callout') {
      const kind = block.calloutKind || 'NOTE';
      const body = block.text.split('\n').map((line: string): string => '> ' + line).join('\n');
      serialized = '> [!' + kind + ']\n' + body;
    } else if (block.kind === 'code') {
      serialized = '```' + (block.language || '') + '\n' + block.text + '\n```';
    } else if (block.kind === 'table') {
      const colCount = Math.max(1, block.headers.length);
      const headers: string[] = [];
      const seps: string[] = [];
      for (let c = 0; c < colCount; c++) {
        headers.push(escapeTableCell(block.headers[c] ?? ''));
        const align = block.alignments[c] ?? 'left';
        seps.push(align === 'center' ? ':---:' : align === 'right' ? '---:' : '---');
      }
      const tableLines: string[] = [
        '| ' + headers.join(' | ') + ' |',
        '| ' + seps.join(' | ') + ' |',
      ];
      for (let r = 0; r < block.rows.length; r++) {
        const row = block.rows[r];
        const cells: string[] = [];
        for (let c = 0; c < colCount; c++) {
          cells.push(escapeTableCell(row[c] ?? ''));
        }
        tableLines.push('| ' + cells.join(' | ') + ' |');
      }
      serialized = tableLines.join('\n');
    } else if (block.kind === 'divider') {
      serialized = '---';
    } else if (block.kind === 'image') {
      const rawAlt = (block.alt || 'image').replace(/([\\\[\]])/g, '\\$1') + (block.compactImage ? '|thumb' : '');
      serialized = '![' + rawAlt + '](' + block.href + ')';
    } else if (block.kind === 'attachment') {
      const rawLabel = (block.alt || block.text || 'file').replace(/([\\\[\]])/g, '\\$1');
      serialized = '[' + rawLabel + '](' + block.href + ')';
    } else {
      serialized = block.text;
    }

    if (i === 0) {
      parts.push(serialized);
    } else if (isListLike && prevListLike) {
      parts.push('\n' + serialized);
    } else if (block.kind === 'paragraph' && prev?.kind === 'paragraph') {
      parts.push('\n' + serialized);
    } else {
      parts.push('\n\n' + serialized);
    }
  }
  return parts.join('');
}

/** Toggles the Nth GFM task list checkbox in Markdown while skipping fenced code blocks. */
export function toggleMarkdownTaskAtIndex(markdown: string, taskIndex: number, checked: boolean): string {
  if (taskIndex < 0) return markdown;
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let fence = '';
  let currentIndex = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = '';
      continue;
    }
    if (fence) continue;
    const match = /^(\s*(?:[-+*]|\d+[.)])\s+\[)([ xX])(\]\s*.*)$/.exec(line);
    if (!match) continue;
    if (currentIndex === taskIndex) {
      lines[i] = match[1] + (checked ? 'x' : ' ') + match[3];
      return lines.join('\n');
    }
    currentIndex++;
  }
  return markdown;
}

/** Inserts Markdown for a newly uploaded attachment after a specific block index (or at end). */
export function insertAttachmentMarkdownAtBlock(markdown: string, attachmentMarkdown: string, afterBlockIndex: number): string {
  if (!markdown.trim()) return attachmentMarkdown;
  const blocks = parseNoteDocument(markdown);
  const insertedBlocks = parseNoteDocument(attachmentMarkdown);
  if (afterBlockIndex < 0 || afterBlockIndex >= blocks.length) {
    return markdown.replace(/\s+$/, '') + '\n\n' + attachmentMarkdown;
  }
  const next = blocks.slice(0, afterBlockIndex + 1).concat(insertedBlocks, blocks.slice(afterBlockIndex + 1));
  return serializeNoteDocument(next);
}

/** Wraps or toggles inline Markdown markers around a text range. */
export function wrapInlineMarkdown(source: string, start: number, end: number, prefix: string, suffix: string, placeholder: string): string {
  const safeStart = Math.max(0, Math.min(start, source.length));
  const safeEnd = Math.max(safeStart, Math.min(end, source.length));
  const selected = source.slice(safeStart, safeEnd);
  if (selected.startsWith(prefix) && selected.endsWith(suffix) && selected.length >= prefix.length + suffix.length) {
    return source.slice(0, safeStart) + selected.slice(prefix.length, selected.length - suffix.length) + source.slice(safeEnd);
  }
  const inner = selected || placeholder;
  return source.slice(0, safeStart) + prefix + inner + suffix + source.slice(safeEnd);
}

/** Applies or clears a two-tone semantic highlight on a selected range or full text. */
export function applyHighlightToText(source: string, start: number, end: number, tone: string): string {
  const safeStart = Math.max(0, Math.min(start, source.length));
  const safeEnd = Math.max(safeStart, Math.min(end, source.length));
  const hasSelection = safeEnd > safeStart;
  const targetStart = hasSelection ? safeStart : 0;
  const targetEnd = hasSelection ? safeEnd : source.length;
  const target = source.slice(targetStart, targetEnd);
  const stripped = target.replace(/==(?:\{(?:amber|mint|blue|purple|coral)\})?([^\n=]+?)==/g, '$1');
  if (!tone) {
    return source.slice(0, targetStart) + stripped + source.slice(targetEnd);
  }
  const normalized = normalizeHighlightTone(tone);
  const content = stripped || '高亮内容';
  const wrapped = normalized === 'amber' ? '==' + content + '==' : '=={' + normalized + '}' + content + '==';
  return source.slice(0, targetStart) + wrapped + source.slice(targetEnd);
}

/** Checks whether a Markdown href points to an internal note attachment. */
export function isNoteAttachmentUri(href: string): boolean {
  return href.startsWith(ATTACHMENT_URI_PREFIX);
}

/** Extracts attachmentId from a canonical xopc-attachment://notes/{noteId}/{attachmentId} URI. */
export function noteAttachmentIdFromUri(href: string): string {
  if (!href.startsWith(ATTACHMENT_URI_PREFIX)) return '';
  const tail = href.slice(ATTACHMENT_URI_PREFIX.length);
  const slash = tail.indexOf('/');
  if (slash < 0) return '';
  return decodeURIComponent(tail.slice(slash + 1));
}

export interface XopcMarkdownLineShortcutResult {
  blocks: XopcNoteDocBlock[];
  focusOffset: number;
}

export interface XopcDemoteOrMergeResult {
  blocks: XopcNoteDocBlock[];
  focusIndex: number;
  caretOffset: number;
  changed: boolean;
}

/**
 * Converts a paragraph block when the user types a Markdown line-start shortcut
 * (`# `, `## `, `### `, `- `, `* `, `1. `, `[] `, `[ ] `, `[x] `, `> `, `---`).
 */
export function applyMarkdownLineShortcut(
  block: XopcNoteDocBlock,
  nextText: string,
): XopcMarkdownLineShortcutResult | undefined {
  if (block.kind !== 'paragraph') return undefined;

  if (/^---\s*$/.test(nextText)) {
    const divider = cloneNoteBlock(block);
    divider.kind = 'divider';
    divider.level = 0;
    divider.order = 1;
    divider.checked = false;
    divider.calloutKind = '';
    divider.text = '';
    return {
      blocks: [divider, createEmptyNoteBlock('paragraph', '')],
      focusOffset: 1,
    };
  }

  const headingMatch = /^(#{1,3})\s(.*)$/.exec(nextText);
  if (headingMatch) {
    const converted = cloneNoteBlock(block);
    converted.kind = 'heading';
    converted.level = headingMatch[1].length;
    converted.text = headingMatch[2];
    return { blocks: [converted], focusOffset: 0 };
  }

  const todoMatch = /^(?:[-+*]\s+)?\[([ xX]?)\]\s(.*)$/.exec(nextText);
  if (todoMatch) {
    const converted = cloneNoteBlock(block);
    converted.kind = 'todo';
    converted.level = 0;
    converted.checked = todoMatch[1].toLowerCase() === 'x';
    converted.text = todoMatch[2];
    return { blocks: [converted], focusOffset: 0 };
  }

  const bulletMatch = /^[-*]\s(.*)$/.exec(nextText);
  if (bulletMatch) {
    const converted = cloneNoteBlock(block);
    converted.kind = 'bullet';
    converted.level = 0;
    converted.text = bulletMatch[1];
    return { blocks: [converted], focusOffset: 0 };
  }

  const numberedMatch = /^(\d+)\.\s(.*)$/.exec(nextText);
  if (numberedMatch) {
    const converted = cloneNoteBlock(block);
    converted.kind = 'numbered';
    converted.level = 0;
    converted.order = Math.max(1, Number.parseInt(numberedMatch[1], 10) || 1);
    converted.text = numberedMatch[2];
    return { blocks: [converted], focusOffset: 0 };
  }

  const quoteMatch = /^>\s(.*)$/.exec(nextText);
  if (quoteMatch) {
    const converted = cloneNoteBlock(block);
    converted.kind = 'quote';
    converted.level = 0;
    converted.text = quoteMatch[1];
    return { blocks: [converted], focusOffset: 0 };
  }

  return undefined;
}

function isTextEditableBlockKind(kind: XopcNoteBlockKind): boolean {
  return kind === 'paragraph' || kind === 'heading' || kind === 'bullet'
    || kind === 'numbered' || kind === 'todo' || kind === 'quote' || kind === 'callout';
}

/**
 * Smart Backspace at block start: demotes styled blocks (`heading`, `bullet`, `numbered`, `todo`, `quote`, `callout`)
 * to a plain `paragraph`; if already a `paragraph` and `index > 0`, removes an empty paragraph or merges text
 * into the previous text block.
 */
export function demoteOrMergeBlock(blocks: XopcNoteDocBlock[], index: number): XopcDemoteOrMergeResult {
  if (index < 0 || index >= blocks.length) {
    return {
      blocks,
      focusIndex: Math.max(0, Math.min(index, Math.max(0, blocks.length - 1))),
      caretOffset: 0,
      changed: false,
    };
  }
  const target = blocks[index];
  if (target.kind === 'heading' || target.kind === 'bullet' || target.kind === 'numbered'
    || target.kind === 'todo' || target.kind === 'quote' || target.kind === 'callout') {
    const next = blocks.map((item: XopcNoteDocBlock, idx: number): XopcNoteDocBlock => {
      if (idx !== index) return item;
      const copy = cloneNoteBlock(item);
      copy.kind = 'paragraph';
      copy.level = 0;
      copy.order = 1;
      copy.checked = false;
      copy.calloutKind = '';
      return copy;
    });
    return { blocks: next, focusIndex: index, caretOffset: 0, changed: true };
  }

  if (target.kind === 'paragraph' && index > 0) {
    const previous = blocks[index - 1];
    if (target.text.length === 0) {
      const next = blocks.filter((_item: XopcNoteDocBlock, idx: number): boolean => idx !== index);
      const caretOffset = isTextEditableBlockKind(previous.kind) || previous.kind === 'code' ? previous.text.length : 0;
      return { blocks: next, focusIndex: index - 1, caretOffset, changed: true };
    }
    if (isTextEditableBlockKind(previous.kind)) {
      const joinOffset = previous.text.length;
      const next: XopcNoteDocBlock[] = [];
      for (let i = 0; i < blocks.length; i++) {
        if (i === index) continue;
        if (i === index - 1) {
          const merged = cloneNoteBlock(blocks[i]);
          merged.text = merged.text + target.text;
          next.push(merged);
        } else {
          next.push(blocks[i]);
        }
      }
      return { blocks: next, focusIndex: index - 1, caretOffset: joinOffset, changed: true };
    }
  }

  return { blocks, focusIndex: index, caretOffset: 0, changed: false };
}
