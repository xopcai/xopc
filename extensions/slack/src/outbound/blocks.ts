import type { Block, KnownBlock } from '@slack/types';

import { escapeSlackMrkdwn, truncateSlackText } from './format.js';

export interface SlackChartSeries {
  name: string;
  values: number[];
}

export interface SlackChartSpec {
  chartType: 'line' | 'bar' | 'area' | 'pie';
  title: string;
  categories?: string[];
  series?: SlackChartSeries[];
  segments?: Array<{ label: string; value: number }>;
  xLabel?: string;
  yLabel?: string;
}

export interface SlackTableSpec {
  caption?: string;
  headers: string[];
  rows: Array<Array<string | number | boolean | null | undefined>>;
  rowHeaderColumnIndex?: number;
}

const MAX_CHARTS_PER_MESSAGE = 2;
const MAX_TABLE_COLUMNS = 20;
const MAX_TABLE_ROWS = 100;
const MAX_TABLE_TOTAL_CHARS = 10_000;

/**
 * Render a portable chart specification to Slack's native `data_visualization` Block Kit block
 * plus an accessible plain-text fallback representation.
 */
export function buildSlackChartBlock(spec: SlackChartSpec): {
  block: Record<string, unknown> | null;
  fallbackText: string;
  reason?: string;
} {
  const title = spec.title.trim();
  if (!title || title.length > 50) {
    return {
      block: null,
      fallbackText: formatChartFallbackText(spec),
      reason: 'Chart title must be 1-50 characters',
    };
  }
  if (spec.xLabel && spec.xLabel.length > 50) {
    return { block: null, fallbackText: formatChartFallbackText(spec), reason: 'xLabel exceeds 50 chars' };
  }
  if (spec.yLabel && spec.yLabel.length > 50) {
    return { block: null, fallbackText: formatChartFallbackText(spec), reason: 'yLabel exceeds 50 chars' };
  }

  if (spec.chartType === 'pie') {
    const segments = spec.segments ?? [];
    if (segments.length < 1 || segments.length > 12) {
      return { block: null, fallbackText: formatChartFallbackText(spec), reason: 'Pie chart requires 1-12 segments' };
    }
    for (const seg of segments) {
      if (!seg.label.trim() || seg.label.length > 20 || !Number.isFinite(seg.value) || seg.value <= 0) {
        return { block: null, fallbackText: formatChartFallbackText(spec), reason: 'Invalid pie segment' };
      }
    }
    return {
      block: {
        type: 'data_visualization',
        chart_type: 'pie',
        title,
        data: segments.map((s) => ({ label: s.label.trim(), value: s.value })),
      },
      fallbackText: formatChartFallbackText(spec),
    };
  }

  const categories = spec.categories ?? [];
  const series = spec.series ?? [];
  if (categories.length < 1 || categories.length > 20 || series.length < 1 || series.length > 12) {
    return {
      block: null,
      fallbackText: formatChartFallbackText(spec),
      reason: 'Chart requires 1-20 categories and 1-12 series',
    };
  }
  if (categories.some((c) => !c.trim() || c.length > 20)) {
    return { block: null, fallbackText: formatChartFallbackText(spec), reason: 'Category label invalid or > 20 chars' };
  }
  const names = new Set<string>();
  for (const s of series) {
    if (!s.name.trim() || s.name.length > 20 || names.has(s.name)) {
      return { block: null, fallbackText: formatChartFallbackText(spec), reason: 'Series name duplicate or invalid' };
    }
    names.add(s.name);
    if (s.values.length !== categories.length || s.values.some((v) => !Number.isFinite(v))) {
      return { block: null, fallbackText: formatChartFallbackText(spec), reason: 'Series values mismatch categories' };
    }
  }

  return {
    block: {
      type: 'data_visualization',
      chart_type: spec.chartType,
      title,
      ...(spec.xLabel ? { x_label: spec.xLabel } : {}),
      ...(spec.yLabel ? { y_label: spec.yLabel } : {}),
      categories,
      series: series.map((s) => ({ name: s.name.trim(), values: s.values })),
    },
    fallbackText: formatChartFallbackText(spec),
  };
}

export function formatChartFallbackText(spec: SlackChartSpec): string {
  const lines = [`Chart: ${spec.title} (${spec.chartType})`];
  if (spec.chartType === 'pie' && spec.segments?.length) {
    for (const s of spec.segments) {
      lines.push(`- ${s.label}: ${s.value}`);
    }
    return lines.join('\n');
  }
  if (spec.categories?.length && spec.series?.length) {
    for (const s of spec.series) {
      const pairs = spec.categories.map((cat, idx) => `${cat}=${s.values[idx]}`).join(', ');
      lines.push(`- ${s.name}: ${pairs}`);
    }
  }
  return lines.join('\n');
}

/**
 * Render a portable table specification to Slack's native `data_table` Block Kit block
 * (`raw_text` for strings, `raw_number` for finite numbers) plus literal fallback text.
 */
export function buildSlackTableBlock(spec: SlackTableSpec): {
  block: Record<string, unknown> | null;
  fallbackText: string;
  reason?: string;
} {
  const fallbackText = formatTableFallbackText(spec);
  const colCount = spec.headers.length;
  if (colCount < 1 || colCount > MAX_TABLE_COLUMNS) {
    return { block: null, fallbackText, reason: `Table must have 1-${MAX_TABLE_COLUMNS} columns` };
  }
  if (spec.rows.length < 1 || spec.rows.length > MAX_TABLE_ROWS) {
    return { block: null, fallbackText, reason: `Table must have 1-${MAX_TABLE_ROWS} rows` };
  }

  let totalChars = 0;
  const headerCells = spec.headers.map((h) => {
    const text = String(h ?? '');
    totalChars += text.length;
    return { type: 'raw_text', text };
  });

  const dataRows: Array<Array<Record<string, unknown>>> = [];
  for (const row of spec.rows) {
    if (row.length !== colCount) {
      return { block: null, fallbackText, reason: 'Inconsistent column count across table rows' };
    }
    const cells = row.map((cell) => {
      if (typeof cell === 'number' && Number.isFinite(cell)) {
        totalChars += String(cell).length;
        return { type: 'raw_number', value: cell };
      }
      const text = cell === null || cell === undefined ? '' : String(cell);
      totalChars += text.length;
      return { type: 'raw_text', text };
    });
    dataRows.push(cells);
  }

  if (totalChars > MAX_TABLE_TOTAL_CHARS) {
    return { block: null, fallbackText, reason: `Table exceeds ${MAX_TABLE_TOTAL_CHARS} aggregate characters` };
  }

  return {
    block: {
      type: 'data_table',
      ...(spec.caption ? { caption: spec.caption } : {}),
      ...(typeof spec.rowHeaderColumnIndex === 'number'
        ? { row_header_column_index: spec.rowHeaderColumnIndex }
        : {}),
      rows: [headerCells, ...dataRows],
    },
    fallbackText,
  };
}

export function formatTableFallbackText(spec: SlackTableSpec): string {
  const lines: string[] = [];
  if (spec.caption) lines.push(spec.caption);
  lines.push(spec.headers.join(' | '));
  lines.push(spec.headers.map(() => '---').join(' | '));
  for (const row of spec.rows) {
    lines.push(row.map((c) => (c === null || c === undefined ? '' : String(c))).join(' | '));
  }
  return lines.join('\n');
}

export interface SlackBlockBatch {
  text: string;
  blocks?: Array<Block | KnownBlock | Record<string, unknown>>;
  hasNativeDataBlocks: boolean;
  fallbackText: string;
}

/**
 * Compile optional authored text, charts, tables, and raw blocks into one or more
 * Slack message batches honoring Slack's 2-chart-per-message subtype limit.
 */
export function compileSlackRichBatches(params: {
  text?: string;
  charts?: SlackChartSpec[];
  tables?: SlackTableSpec[];
  rawBlocks?: Array<Block | KnownBlock | Record<string, unknown>>;
}): SlackBlockBatch[] {
  const batches: SlackBlockBatch[] = [];
  const baseBlocks: Array<Record<string, unknown>> = [];
  const fallbackParts: string[] = [];

  if (params.text?.trim()) {
    fallbackParts.push(params.text.trim());
    if (params.charts?.length || params.tables?.length) {
      baseBlocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: truncateSlackText(params.text.trim(), 3000) },
      });
    }
  }

  const nativeCharts: Array<{ block: Record<string, unknown>; fallback: string }> = [];
  for (const chart of params.charts ?? []) {
    const built = buildSlackChartBlock(chart);
    fallbackParts.push(built.fallbackText);
    if (built.block) {
      nativeCharts.push({ block: built.block, fallback: built.fallbackText });
    } else {
      baseBlocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: `\`\`\`\n${escapeSlackMrkdwn(built.fallbackText)}\n\`\`\`` },
      });
    }
  }

  for (const table of params.tables ?? []) {
    const built = buildSlackTableBlock(table);
    fallbackParts.push(built.fallbackText);
    if (built.block) {
      baseBlocks.push(built.block);
    } else {
      baseBlocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: `\`\`\`\n${escapeSlackMrkdwn(built.fallbackText)}\n\`\`\`` },
      });
    }
  }

  if (params.rawBlocks?.length) {
    baseBlocks.push(...(params.rawBlocks as Array<Record<string, unknown>>));
  }

  // First message takes baseBlocks + up to 2 charts
  const firstCharts = nativeCharts.slice(0, MAX_CHARTS_PER_MESSAGE);
  const overflowCharts = nativeCharts.slice(MAX_CHARTS_PER_MESSAGE);
  const firstBlocks = [...baseBlocks, ...firstCharts.map((c) => c.block)];
  const combinedFallback = fallbackParts.join('\n\n').trim() || 'Message';

  batches.push({
    text: combinedFallback,
    ...(firstBlocks.length > 0 ? { blocks: firstBlocks } : {}),
    hasNativeDataBlocks: firstBlocks.some(
      (b) => b.type === 'data_visualization' || b.type === 'data_table',
    ),
    fallbackText: combinedFallback,
  });

  for (let i = 0; i < overflowCharts.length; i += MAX_CHARTS_PER_MESSAGE) {
    const group = overflowCharts.slice(i, i + MAX_CHARTS_PER_MESSAGE);
    const fb = group.map((c) => c.fallback).join('\n\n');
    batches.push({
      text: fb,
      blocks: group.map((c) => c.block),
      hasNativeDataBlocks: true,
      fallbackText: fb,
    });
  }

  return batches;
}

export function stripNativeDataBlocks(
  blocks: Array<Block | KnownBlock | Record<string, unknown>> | undefined,
): Array<Block | KnownBlock | Record<string, unknown>> {
  if (!blocks) return [];
  return blocks.filter((b) => {
    const type = (b as Record<string, unknown>).type;
    return type !== 'data_visualization' && type !== 'data_table';
  });
}

export function isSlackInvalidBlocksError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('invalid_blocks');
}

/**
 * Convert xopc generic 2D button rows (`OutboundMessage.buttons`) into Slack Block Kit `actions` blocks.
 */
export function buildSlackButtonBlocks(
  buttons: Array<Array<{ text: string; callback_data: string }>>,
): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  for (let r = 0; r < buttons.length; r += 1) {
    const row = buttons[r]!;
    if (row.length === 0) continue;
    blocks.push({
      type: 'actions',
      block_id: `xopc_btn_row_${r}`,
      elements: row.slice(0, 25).map((btn, c) => ({
        type: 'button',
        action_id: `xopc_cb:${r}:${c}:${btn.callback_data.slice(0, 120)}`,
        text: { type: 'plain_text', text: truncateSlackText(btn.text, 75), emoji: true },
        value: btn.callback_data,
      })),
    });
  }
  return blocks;
}
