import { mathDisplayBlock } from './mathMarkdown';
import { internalMessageLink } from './messageLink';
import { parseRecordingTimestampRef } from './notePresentation';

export interface XopcMarkdownCell { id: string; text: string; align: string; }
export interface XopcMarkdownTableRow { id: string; cells: XopcMarkdownCell[]; header: boolean; }
export interface XopcMarkdownBlock { id: string; kind: string; text: string; level: number; language?: string; closed?: boolean; rows?: XopcMarkdownTableRow[]; tableVersion?: number; href?: string; calloutKind?: string; }
export interface XopcMarkdownSpan { id: string; kind: string; text: string; href?: string; start?: number; end?: number; highlightTone?: string; }

export function markdownLink(target: string): string {
  // Links leave the app only after a tap. Never forward Gateway credentials or accept executable schemes.
  if (!/^https?:\/\/[^\s/\\?#]+(?:[/?#][^\s\\]*)?$/i.test(target) || /[\u0000-\u0020\u007f]/.test(target)) return '';
  const authority = target.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
  return authority.includes('@') ? '' : target;
}

function tableCells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  const cells: string[] = []; let cell = ''; let codeFence = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && text[i + 1] === '|') { cell += '|'; i++; }
    else if (text[i] === '`') {
      let end = i; while (text[end] === '`') end++;
      const count = end - i;
      if (!codeFence) codeFence = count; else if (codeFence === count) codeFence = 0;
      cell += text.slice(i, end); i = end - 1;
    } else if (text[i] === '|' && !codeFence) { cells.push(cell.trim()); cell = ''; }
    else cell += text[i];
  }
  cells.push(cell.trim()); return cells;
}

function isStreamingEmptyTableRowStub(line: string, cells: string[], isLastLine: boolean): boolean {
  if (!isLastLine) return false;
  if (cells.some((cell: string): boolean => cell.length > 0)) return false;
  // A trailing bare opening pipe (`|` or `|   `) while streaming has no second delimiter yet.
  const trimmed = line.trim();
  let pipes = 0;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') { i++; continue; }
    if (trimmed[i] === '|') pipes++;
  }
  return pipes < 2;
}

export function markdownBlocks(source: string): XopcMarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: XopcMarkdownBlock[] = [];
  let paragraph: string[] = []; let code: string[] = []; let fence = ''; let language = ''; let mathRaw = '';
  const push = (kind: string, text: string, level: number = 0): XopcMarkdownBlock => {
    const block: XopcMarkdownBlock = { id: blocks.length.toString(), kind, text, level }; blocks.push(block); return block;
  };
  const flush = (): void => { if (paragraph.length) { push('paragraph', paragraph.join('\n')); paragraph = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]; const marker = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (language === 'math') mathRaw += '\n' + line;
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        const block = push(language === 'math' ? 'math' : 'code', language === 'math' ? mathRaw : code.join('\n'));
        block.language = language; block.closed = true; code = []; fence = ''; mathRaw = '';
      } else code.push(line);
      continue;
    }
    const math = mathDisplayBlock(lines, i);
    if (math) { flush(); push('math', math.text); i = math.end; continue; }
    if (marker) { flush(); fence = marker[1]; language = marker[2].trim().split(/\s/)[0]; mathRaw = language === 'math' ? line : ''; continue; }
    if (!line.trim()) { flush(); continue; }
    const maybeTable = line.includes('|');
    const separators: string[] = maybeTable ? tableCells(lines[i + 1] ?? '') : [];
    const headers: string[] = maybeTable ? tableCells(line) : [];
    if (maybeTable && separators.length === headers.length && separators.every((cell: string): boolean => /^:?-{3,}:?$/.test(cell))) {
      flush(); const block = push('table', ''); const rows: XopcMarkdownTableRow[] = [];
      const addRow = (cells: string[], header: boolean): void => {
        const rowId = rows.length.toString();
        rows.push({ id: rowId, header, cells: headers.map((_head: string, column: number): XopcMarkdownCell => ({
          id: rowId + ':' + column, text: cells[column] ?? '',
          align: separators[column].endsWith(':') ? (separators[column].startsWith(':') ? 'center' : 'right') : 'left'
        })) });
      };
      addRow(headers, true); i++;
      while (i + 1 < lines.length && lines[i + 1].trim() && lines[i + 1].includes('|')) {
        i++;
        const cells = tableCells(lines[i]);
        if (isStreamingEmptyTableRowStub(lines[i], cells, i === lines.length - 1)) continue;
        addRow(cells, false);
      }
      block.rows = rows; continue;
    }
    const pictures: XopcMarkdownSpan[] = line.includes('![')
      ? markdownSpans(line).filter((span: XopcMarkdownSpan): boolean => span.kind === 'image') : [];
    if (pictures.length) {
      flush(); let cursor = 0;
      for (const picture of pictures) {
        const before = line.slice(cursor, picture.start).trim(); if (before) push('paragraph', before);
        push('image', picture.text).href = picture.href; cursor = picture.end || 0;
      }
      const after = line.slice(cursor).trim(); if (after) push('paragraph', after);
      continue;
    }
    const attachMatch = /^\[((?:\\.|[^\]])*)\]\((xopc-attachment:\/\/notes\/[^)\s]+)\)\s*$/.exec(line.trim());
    if (attachMatch) {
      flush();
      const label = attachMatch[1].replace(/\\([\\\[\]])/g, '$1');
      push('attachment', label).href = attachMatch[2];
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (heading) { flush(); push('heading', heading[2], heading[1].length); continue; }
    if (/^\s{0,3}(---+|\*\*\*+|___+)\s*$/.test(line)) { flush(); push('rule', ''); continue; }
    const bullet = line.match(/^(\s*)[-+*]\s+(.+)$/);
    if (bullet) {
      flush(); const task = bullet[2].match(/^\[([ xX])\]\s+(.*)$/);
      push('list', task ? (task[1] === ' ' ? '☐ ' : '☑ ') + task[2] : '• ' + bullet[2], Math.floor(bullet[1].length / 2)); continue;
    }
    const numbered = line.match(/^(\s*)(\d+)[.)]\s+(.+)$/);
    if (numbered) { flush(); push('list', numbered[2] + '. ' + numbered[3], Math.floor(numbered[1].length / 2)); continue; }
    const callout = line.match(/^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
    if (callout) {
      flush();
      const bodyLines: string[] = [];
      if (callout[2].trim()) bodyLines.push(callout[2].trim());
      while (i + 1 < lines.length && /^\s*>\s?/.test(lines[i + 1])) {
        i++;
        bodyLines.push(lines[i].replace(/^\s*>\s?/, ''));
      }
      const block = push('callout', bodyLines.join('\n'));
      block.calloutKind = callout[1].toUpperCase();
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) { flush(); push('quote', quote[1]); continue; }
    paragraph.push(line);
  }
  flush(); if (fence) push(language === 'math' ? 'math' : 'code', language === 'math' ? mathRaw : code.join('\n')).language = language;
  return blocks;
}

export function markdownSpans(source: string): XopcMarkdownSpan[] {
  const result: XopcMarkdownSpan[] = [];
  const pattern = /(`+)[^\n]*?\1(?!`)|==(?:\{(amber|mint|blue|purple|coral)\})?([^\n=]+?)==|\[(?:录音\s*\d+|Clip\s+\d+)\s*[·•・]\s*(?:\d+:)?\d{1,2}:\d{2}\](?!\()|(?:!|(\*\*|__))?\[(?:\\.|[^\]\\])*\]\((?:\\.|[^()\\]|\([^()]*\))*\)\4|<https?:\/\/[^\s<>]+>|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|\\[\\`*{}_\[\]()#+\-.!|>~]/gi;
  let cursor = 0; let match = pattern.exec(source);
  const push = (kind: string, text: string, href: string = '', highlightTone: string = ''): void => {
    const span: XopcMarkdownSpan = { id: result.length.toString(), kind, text, href };
    if (highlightTone) span.highlightTone = highlightTone;
    result.push(span);
  };
  while (match) {
    if (match.index > cursor) push('text', source.slice(cursor, match.index));
    const strongMarker = match[4];
    const token = strongMarker ? match[0].slice(strongMarker.length, -strongMarker.length) : match[0];
    if (token.startsWith('\\')) push('text', token.slice(1));
    else if (token.startsWith('==')) {
      const tone = match[2] || 'amber';
      push('highlight', match[3] || '', '', tone);
    } else if (token.startsWith('`')) {
      const ticks = token.match(/^`+/)?.[0] ?? '`';
      if (token.endsWith(ticks) && token.length > ticks.length * 2) push('code', token.slice(ticks.length, -ticks.length));
      else push('text', token);
    } else if (token.startsWith('[') && !token.includes('](')) {
      const ref = parseRecordingTimestampRef(token);
      if (ref) {
        push('recording_timestamp', token, 'xopc-recording-ts://' + ref.clipIndex.toString() + '/' + ref.seconds.toString());
      } else {
        push('text', token);
      }
    } else if (token.startsWith('[') || token.startsWith('![') || token.startsWith('<')) {
      const split = token.indexOf('](');
      const rawTarget = (token.startsWith('<') ? token.slice(1, -1) : token.slice(split + 2, -1).replace(/\\([()])/g, '$1')).replace(/\s+"[^"]*"$/, '').trim();
      const target = !token.startsWith('<') && rawTarget.startsWith('<') && rawTarget.endsWith('>') ? rawTarget.slice(1, -1).trim() : rawTarget;
      const href = markdownLink(target) || (internalMessageLink(target) ? target : '');
      const label = token.startsWith('<') ? target : token.slice(token.startsWith('!') ? 2 : 1, split);
      if (token.startsWith('![') && ((href && (target.startsWith('https://') || !!internalMessageLink(target)?.path)) || /^(media:\/\/|xopc-file:|xopc-attachment:\/\/notes\/|data:image\/)/.test(target))) {
        result.push({ id: result.length.toString(), kind: 'image', text: label, href: target, start: match.index, end: match.index + token.length });
      } else if (href) push(strongMarker ? 'bold' : 'link', label || href, href);
      else push(strongMarker ? 'bold' : 'text', token);
    } else if (token.startsWith('~~')) push('strike', token.slice(2, -2));
    else if (token.startsWith('**') || token.startsWith('__')) push('bold', token.slice(2, -2));
    else push('italic', token.slice(1, -1));
    cursor = match.index + match[0].length; match = pattern.exec(source);
  }
  if (cursor < source.length) push('text', source.slice(cursor));
  return result;
}
