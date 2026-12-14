import type { Element, ElementContent } from 'hast';

export const COMPACT_TABLE_NUMBER_RE =
  /^[+−-]?(?:\p{Sc}\s?|v)?\p{Nd}+(?:[.,:/\u00a0\u202f-]\p{Nd}+)*(?:\s?(?:[%％‰]|\p{Sc}|ms|s|KB|MB|GB|TB))?$/iu;

export type TableColumnKind = 'compact' | 'identifier' | 'prose' | 'default';

export type TableAnalysis = {
  columnCount: number;
  rowCount: number;
  columnKinds: TableColumnKind[];
  cellKinds: WeakMap<Element, TableColumnKind>;
  stickyFirstColumn: boolean;
};

type ColumnMetrics = {
  headerUnits: number;
  maxLineUnits: number;
  maxTotalUnits: number;
  totalUnits: number;
  nonEmptyCount: number;
  allCompactNumber: boolean;
  codeCellCount: number;
  identifierTokenCount: number;
};

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\uFF00-\uFFEF]/u;
const IDENTIFIER_TOKEN_RE = /[A-Za-z0-9]+(?:[_./:-][A-Za-z0-9]+)+/;
const CODE_BREAK_SPLIT_RE = /([_\-/.:])/;

export function textInHastElement(node: Element): string {
  return node.children
    .map((child: ElementContent) => {
      if (child.type === 'text') return child.value;
      if (child.type === 'element') {
        if (child.tagName === 'br') return '\n';
        return textInHastElement(child);
      }
      return '';
    })
    .join('');
}

function hasInlineCodeElement(node: Element): boolean {
  for (const child of node.children) {
    if (child.type !== 'element') continue;
    if (child.tagName === 'code') return true;
    if (hasInlineCodeElement(child)) return true;
  }
  return false;
}

/** Approximate monospace/latin-equivalent width units (CJK glyphs ~1.8x). */
export function measureDisplayUnits(text: string): number {
  let maxLineUnits = 0;
  let currentUnits = 0;
  for (const char of text) {
    if (char === '\n') {
      if (currentUnits > maxLineUnits) maxLineUnits = currentUnits;
      currentUnits = 0;
      continue;
    }
    currentUnits += CJK_CHAR_RE.test(char) ? 1.8 : 1;
  }
  return Math.max(maxLineUnits, currentUnits);
}

function measureTotalDisplayUnits(text: string): number {
  let units = 0;
  for (const char of text) {
    if (char === '\n') continue;
    units += CJK_CHAR_RE.test(char) ? 1.8 : 1;
  }
  return units;
}

export function isCompactTableNumber(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 16 && COMPACT_TABLE_NUMBER_RE.test(trimmed);
}

function collectRowElements(tableNode: Element): { headRows: Element[]; bodyRows: Element[] } {
  const headRows: Element[] = [];
  const bodyRows: Element[] = [];

  for (const child of tableNode.children) {
    if (child.type !== 'element') continue;
    if (child.tagName === 'thead') {
      for (const row of child.children) {
        if (row.type === 'element' && row.tagName === 'tr') headRows.push(row);
      }
    } else if (child.tagName === 'tbody') {
      for (const row of child.children) {
        if (row.type === 'element' && row.tagName === 'tr') bodyRows.push(row);
      }
    } else if (child.tagName === 'tr') {
      bodyRows.push(child);
    }
  }

  return { headRows, bodyRows };
}

function rowCells(row: Element): Element[] {
  return row.children.filter(
    (child): child is Element =>
      child.type === 'element' && (child.tagName === 'th' || child.tagName === 'td'),
  );
}

function classifyColumn(metrics: ColumnMetrics, colIndex: number, columnCount: number): TableColumnKind {
  const avgUnits = metrics.nonEmptyCount > 0 ? metrics.totalUnits / metrics.nonEmptyCount : 0;

  if (metrics.nonEmptyCount > 0 && metrics.allCompactNumber && metrics.headerUnits <= 16) {
    return 'compact';
  }

  if (metrics.maxTotalUnits <= 12 && metrics.headerUnits <= 14 && avgUnits <= 10) {
    return 'compact';
  }

  const codeRatio = metrics.nonEmptyCount > 0 ? metrics.codeCellCount / metrics.nonEmptyCount : 0;
  const identifierRatio =
    metrics.nonEmptyCount > 0 ? metrics.identifierTokenCount / metrics.nonEmptyCount : 0;

  if (metrics.maxLineUnits > 64 || avgUnits > 72 || (avgUnits > 48 && codeRatio < 0.5 && identifierRatio < 0.5)) {
    return 'prose';
  }

  if (
    codeRatio >= 0.5
    || identifierRatio >= 0.5
    || (colIndex === 0 && columnCount >= 3 && avgUnits >= 10)
  ) {
    return 'identifier';
  }

  return 'default';
}

/**
 * Inspect a HAST `<table>` once to classify each column into a sizing tier
 * and decide whether sticky first-column behavior is appropriate on overflow.
 */
export function analyzeChatTable(tableNode?: Element): TableAnalysis {
  const cellKinds = new WeakMap<Element, TableColumnKind>();
  if (!tableNode) {
    return {
      columnCount: 0,
      rowCount: 0,
      columnKinds: [],
      cellKinds,
      stickyFirstColumn: false,
    };
  }

  const { headRows, bodyRows } = collectRowElements(tableNode);
  const allRows = [...headRows, ...bodyRows];
  let columnCount = 0;

  for (const row of allRows) {
    const count = rowCells(row).length;
    if (count > columnCount) columnCount = count;
  }

  const metrics: ColumnMetrics[] = Array.from({ length: columnCount }, () => ({
    headerUnits: 0,
    maxLineUnits: 0,
    maxTotalUnits: 0,
    totalUnits: 0,
    nonEmptyCount: 0,
    allCompactNumber: true,
    codeCellCount: 0,
    identifierTokenCount: 0,
  }));

  for (const row of headRows) {
    const cells = rowCells(row);
    cells.forEach((cell, index) => {
      const m = metrics[index];
      if (!m) return;
      const units = measureDisplayUnits(textInHastElement(cell).trim());
      if (units > m.headerUnits) m.headerUnits = units;
    });
  }

  for (const row of bodyRows) {
    const cells = rowCells(row);
    cells.forEach((cell, index) => {
      const m = metrics[index];
      if (!m) return;
      const rawText = textInHastElement(cell).trim();
      if (!rawText) return;
      m.nonEmptyCount += 1;
      const totalUnits = measureTotalDisplayUnits(rawText);
      const lineUnits = measureDisplayUnits(rawText);
      if (lineUnits > m.maxLineUnits) m.maxLineUnits = lineUnits;
      if (totalUnits > m.maxTotalUnits) m.maxTotalUnits = totalUnits;
      m.totalUnits += totalUnits;
      if (!isCompactTableNumber(rawText)) m.allCompactNumber = false;
      if (hasInlineCodeElement(cell)) m.codeCellCount += 1;
      if (lineUnits <= 56 && IDENTIFIER_TOKEN_RE.test(rawText)) {
        m.identifierTokenCount += 1;
      }
    });
  }

  const columnKinds = metrics.map((m, index) => classifyColumn(m, index, columnCount));

  for (const row of allRows) {
    const cells = rowCells(row);
    cells.forEach((cell, index) => {
      const kind = columnKinds[index];
      if (kind) cellKinds.set(cell, kind);
    });
  }

  const firstKind = columnKinds[0];
  const stickyFirstColumn = columnCount >= 3 && firstKind !== 'prose';

  return {
    columnCount,
    rowCount: bodyRows.length,
    columnKinds,
    cellKinds,
    stickyFirstColumn,
  };
}

/**
 * Splits long technical identifiers (filenames, service names, paths) inside table `<code>`
 * spans into chunks separated by `'wbr'` markers so wrapping happens at delimiters instead
 * of mid-word, while keeping `textContent` and copy output completely untouched.
 */
export function splitIdentifierWithBreakOpportunities(text: string): Array<string | 'wbr'> {
  if (text.length < 16 || !/[_\-/.:]/.test(text)) return [text];
  const parts = text.split(CODE_BREAK_SPLIT_RE).filter(Boolean);
  if (parts.length <= 1) return [text];

  const output: Array<string | 'wbr'> = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    output.push(part);
    if (CODE_BREAK_SPLIT_RE.test(part) && i < parts.length - 1) {
      output.push('wbr');
    }
  }
  return output;
}

function readDomCellText(cell: HTMLTableCellElement): string {
  const clone = cell.cloneNode(true) as HTMLTableCellElement;
  clone.querySelectorAll('br').forEach((br) => {
    br.replaceWith('\n');
  });
  return (clone.textContent ?? '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && idx < arr.length - 1))
    .join('\n')
    .trim();
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n+/g, '<br>');
}

function markdownAlignmentSeparator(align: string | null): string {
  if (align === 'right') return '---:';
  if (align === 'center') return ':---:';
  if (align === 'left') return ':---';
  return '---';
}

export function serializeTableToMarkdown(table: HTMLTableElement): string {
  const rows = Array.from(table.querySelectorAll('tr'));
  if (rows.length === 0) return '';

  const headerCells = Array.from(rows[0].querySelectorAll<HTMLTableCellElement>(':scope > th, :scope > td'));
  if (headerCells.length === 0) return '';

  const lines: string[] = [];
  lines.push(`| ${headerCells.map((cell) => escapeMarkdownCell(readDomCellText(cell))).join(' | ')} |`);
  lines.push(
    `| ${headerCells
      .map((cell) => markdownAlignmentSeparator(cell.getAttribute('data-markdown-align') ?? cell.getAttribute('align')))
      .join(' | ')} |`,
  );

  for (const row of rows.slice(1)) {
    const cells = Array.from(row.querySelectorAll<HTMLTableCellElement>(':scope > th, :scope > td'));
    if (cells.length === 0) continue;
    lines.push(`| ${cells.map((cell) => escapeMarkdownCell(readDomCellText(cell))).join(' | ')} |`);
  }

  return lines.join('\n');
}

function formatTsvCell(value: string): string {
  const normalized = value.replace(/\t/g, ' ').replace(/\r?\n/g, ' ');
  return /["\t\n]/.test(normalized) ? `"${normalized.replace(/"/g, '""')}"` : normalized;
}

export function serializeTableToTsv(table: HTMLTableElement): string {
  const rows = Array.from(table.querySelectorAll('tr'));
  const lines: string[] = [];
  for (const row of rows) {
    const cells = Array.from(row.querySelectorAll<HTMLTableCellElement>(':scope > th, :scope > td'));
    if (cells.length === 0) continue;
    lines.push(cells.map((cell) => formatTsvCell(readDomCellText(cell))).join('\t'));
  }
  return lines.join('\n');
}
