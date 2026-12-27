import MarkdownIt from 'markdown-it';

import { buildAigcMetadataPayload, serializeAigcEnvelope } from '../compliance/aigc-metadata.js';
import type { ResolvedCompliancePolicy } from '../compliance/profiles.js';
import { sanitizeReportTitle } from './reply-report-title.js';

export interface RenderAssistantReportHtmlInput {
  title: string;
  markdown: string;
  zh: boolean;
  status?: 'succeeded' | 'partial' | 'failed';
  createdAt?: number;
  revision?: number;
  compliancePolicy?: ResolvedCompliancePolicy;
  produceId?: string;
}

export interface RenderedAssistantReportHtml {
  html: string;
  bytes: Buffer;
  readingMinutes: number;
  sectionCount: number;
}

interface TocHeading {
  id: string;
  level: 2 | 3;
  text: string;
}

const ALLOWED_LINK_PROTOCOLS = /^(?:https?:|mailto:|#)/i;
const SUMMARY_LINE_RE = /^(?:\*\*)?(?:结论|核心结论|摘要|要点|Conclusion|Finding|Summary|Executive Summary|TL;DR)\s*[:：]\s*(.+)$/iu;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function estimateReadingMinutes(markdown: string, zh: boolean): { countLabel: string; minutes: number } {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]+`/g, ' ')
    .replace(/[#*_~>\[\]()|`-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const cjkCount = (plain.match(/[\u3400-\u9fff]/gu) ?? []).length;
  const wordCount = (plain.replace(/[\u3400-\u9fff]/gu, ' ').match(/[A-Za-z0-9_'-]+/g) ?? []).length;
  const effectiveChars = cjkCount + wordCount;
  const minutes = Math.max(1, Math.round(cjkCount / 360 + wordCount / 220));

  if (zh) {
    const approx = cjkCount >= 100 ? `${cjkCount} 字` : `${Math.max(1, effectiveChars)} 字`;
    return { countLabel: approx, minutes };
  }
  const approx = wordCount >= 20 ? `${wordCount} words` : `${Math.max(1, effectiveChars)} chars`;
  return { countLabel: approx, minutes };
}

function formatDateLabel(timestamp: number, zh: boolean): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/**
 * Strip a leading Markdown H1 when it duplicates the page header title,
 * and promote a leading Conclusion/Summary paragraph into a callout card.
 */
function splitLeadingSections(markdown: string, displayTitle: string): { summary?: string; body: string } {
  const normalized = markdown.replace(/\r\n/g, '\n').trim();
  const lines = normalized.split('\n');

  let start = 0;
  while (start < lines.length && !lines[start]!.trim()) start += 1;

  // Drop duplicate top H1 when it matches the resolved page title.
  const firstHeading = /^#\s+(.+?)\s*#*$/u.exec(lines[start]?.trim() ?? '');
  if (firstHeading?.[1]) {
    const cleaned = sanitizeReportTitle(firstHeading[1], false);
    if (cleaned && cleaned.toLowerCase() === displayTitle.trim().toLowerCase()) {
      start += 1;
      while (start < lines.length && !lines[start]!.trim()) start += 1;
    }
  }

  // Detect a standalone conclusion/summary paragraph at the top.
  const remainingLines = lines.slice(start);
  let summary: string | undefined;
  let bodyStart = 0;

  if (remainingLines.length > 0 && SUMMARY_LINE_RE.test(remainingLines[0]!.trim())) {
    const para: string[] = [];
    while (bodyStart < remainingLines.length && remainingLines[bodyStart]!.trim()) {
      para.push(remainingLines[bodyStart]!.trim());
      bodyStart += 1;
    }
    if (para.length > 0 && para.join(' ').length <= 420) {
      summary = para.join('\n');
      while (bodyStart < remainingLines.length && !remainingLines[bodyStart]!.trim()) bodyStart += 1;
    } else {
      bodyStart = 0;
    }
  }

  const body = remainingLines.slice(bodyStart).join('\n').trim();
  return { summary, body: body || normalized };
}

function createReportMarkdownRenderer(headings: TocHeading[]): MarkdownIt {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: true,
    breaks: false,
  });

  // Strict link protocol allowlist — block javascript:, data:, file:, media:, etc.
  md.validateLink = (url: string) => {
    const trimmed = url.trim();
    return ALLOWED_LINK_PROTOCOLS.test(trimmed);
  };

  const defaultLinkOpen = md.renderer.rules.link_open
    ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!;
    const href = token.attrGet('href')?.trim() ?? '';
    if (!href.startsWith('#')) {
      token.attrSet('target', '_blank');
      token.attrSet('rel', 'noopener noreferrer');
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };

  const defaultTableOpen = md.renderer.rules.table_open
    ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  const defaultTableClose = md.renderer.rules.table_close
    ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.table_open = (tokens, idx, options, env, self) =>
    `<div class="table-wrap">${defaultTableOpen(tokens, idx, options, env, self)}`;
  md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
    `${defaultTableClose(tokens, idx, options, env, self)}</div>`;

  const defaultHeadingOpen = md.renderer.rules.heading_open
    ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!;
    const level = Number(token.tag.slice(1));
    if (level === 2 || level === 3) {
      const inline = tokens[idx + 1];
      const text = inline?.type === 'inline'
        ? (inline.children ?? []).map((child) => child.content).join('').trim() || inline.content.trim()
        : '';
      if (text) {
        const id = `sec-${headings.length + 1}`;
        token.attrSet('id', id);
        headings.push({ id, level, text });
      }
    }
    return defaultHeadingOpen(tokens, idx, options, env, self);
  };

  return md;
}

function renderTocHtml(headings: readonly TocHeading[], zh: boolean): string {
  if (headings.length < 3) return '';
  const items = headings.map((item) => {
    const cls = item.level === 3 ? ' class="toc-sub"' : '';
    return `<li${cls}><a href="#${escapeHtml(item.id)}">${escapeHtml(item.text)}</a></li>`;
  }).join('');
  const label = zh ? `目录 · ${headings.length} 节` : `Contents · ${headings.length} sections`;
  return `<details class="toc"><summary>${escapeHtml(label)}</summary><ol>${items}</ol></details>`;
}

function renderStatusNotice(status: RenderAssistantReportHtmlInput['status'], zh: boolean): string {
  if (status === 'partial') {
    const text = zh
      ? '说明：本次任务仅完成了部分内容，文中已标明覆盖范围与未核实项。'
      : 'Note: Only part of this request was completed. Scope and open items are noted below.';
    return `<div class="notice notice-warn" role="note">${escapeHtml(text)}</div>`;
  }
  if (status === 'failed') {
    const text = zh
      ? '说明：本次任务未能完全成功，下方保留了已收集的诊断与阶段性结果。'
      : 'Note: This request did not fully succeed. Captured findings and diagnostics are preserved below.';
    return `<div class="notice notice-danger" role="note">${escapeHtml(text)}</div>`;
  }
  return '';
}

const REPORT_STYLES = `
:root {
  color-scheme: light dark;
  --bg: #f8fafc;
  --surface: #ffffff;
  --surface-subtle: #f1f5f9;
  --fg: #0f172a;
  --fg-muted: #475569;
  --fg-subtle: #64748b;
  --edge: #e2e8f0;
  --edge-strong: #cbd5e1;
  --accent: #2563eb;
  --accent-soft: #eff6ff;
  --accent-border: #bfdbfe;
  --warn-bg: #fffbeb;
  --warn-fg: #92400e;
  --warn-border: #fde68a;
  --danger-bg: #fef2f2;
  --danger-fg: #991b1b;
  --danger-border: #fecaca;
  --code-bg: #f1f5f9;
  --radius: 12px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0b1120;
    --surface: #111827;
    --surface-subtle: #1e293b;
    --fg: #f1f5f9;
    --fg-muted: #cbd5e1;
    --fg-subtle: #94a3b8;
    --edge: #1e293b;
    --edge-strong: #334155;
    --accent: #60a5fa;
    --accent-soft: rgba(37, 99, 235, 0.16);
    --accent-border: rgba(96, 165, 250, 0.35);
    --warn-bg: rgba(245, 158, 11, 0.14);
    --warn-fg: #fcd34d;
    --warn-border: rgba(245, 158, 11, 0.32);
    --danger-bg: rgba(239, 68, 68, 0.14);
    --danger-fg: #fca5a5;
    --danger-border: rgba(239, 68, 68, 0.32);
    --code-bg: #0f172a;
  }
}
*, *::before, *::after { box-sizing: border-box; }
html {
  -webkit-text-size-adjust: 100%;
  scroll-behavior: smooth;
}
body {
  margin: 0;
  background: var(--bg);
  color: var(--fg);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 15.5px;
  line-height: 1.75;
  -webkit-font-smoothing: antialiased;
  overflow-wrap: anywhere;
}
.page {
  max-width: 780px;
  margin: 0 auto;
  padding: clamp(16px, 4vw, 40px) clamp(14px, 3.5vw, 28px) clamp(40px, 6vw, 72px);
}
.sheet {
  background: var(--surface);
  border: 1px solid var(--edge);
  border-radius: 16px;
  padding: clamp(22px, 4vw, 44px) clamp(18px, 4vw, 44px);
}
.doc-header {
  padding-bottom: 20px;
  margin-bottom: 24px;
  border-bottom: 1px solid var(--edge);
}
.doc-title {
  margin: 0;
  font-size: clamp(1.35rem, 2.6vw, 1.85rem);
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.015em;
  color: var(--fg);
}
.doc-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  margin-top: 12px;
  font-size: 12.5px;
  color: var(--fg-subtle);
}
.badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  background: var(--surface-subtle);
  color: var(--fg-muted);
  border: 1px solid var(--edge);
}
.badge-rev {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: var(--accent-border);
}
.notice {
  margin: 0 0 20px;
  padding: 12px 16px;
  border-radius: var(--radius);
  font-size: 13.5px;
  line-height: 1.6;
  border: 1px solid var(--edge);
}
.notice-warn { background: var(--warn-bg); color: var(--warn-fg); border-color: var(--warn-border); }
.notice-danger { background: var(--danger-bg); color: var(--danger-fg); border-color: var(--danger-border); }
.notice-aigc { background: var(--surface-subtle); color: var(--fg); border-color: var(--edge); border-left: 3px solid var(--accent); font-size: 13px; }
.summary-card {
  margin: 0 0 24px;
  padding: 14px 18px;
  border-radius: var(--radius);
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
  border-left: 4px solid var(--accent);
  font-size: 14.5px;
  line-height: 1.7;
  color: var(--fg);
}
.summary-card p:first-child { margin-top: 0; }
.summary-card p:last-child { margin-bottom: 0; }
.toc {
  margin: 0 0 26px;
  padding: 12px 16px;
  border-radius: var(--radius);
  background: var(--surface-subtle);
  border: 1px solid var(--edge);
  font-size: 13.5px;
}
.toc summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--fg);
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.toc summary::-webkit-details-marker { display: none; }
.toc summary::after {
  content: "▾";
  font-size: 12px;
  color: var(--fg-subtle);
}
.toc[open] summary::after { content: "▴"; }
.toc ol {
  margin: 10px 0 2px;
  padding: 0 0 0 18px;
  color: var(--fg-muted);
}
.toc li { margin: 5px 0; line-height: 1.5; }
.toc li.toc-sub { margin-left: 14px; font-size: 13px; list-style-type: circle; }
.toc a { color: var(--fg-muted); text-decoration: none; }
.toc a:hover { color: var(--accent); text-decoration: underline; }
.article > :first-child { margin-top: 0; }
.article > :last-child { margin-bottom: 0; }
.article h1, .article h2, .article h3, .article h4 {
  color: var(--fg);
  font-weight: 650;
  line-height: 1.38;
  scroll-margin-top: 20px;
}
.article h1 { font-size: 1.35rem; margin: 28px 0 12px; }
.article h2 {
  font-size: 1.18rem;
  margin: 30px 0 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--edge);
}
.article h3 { font-size: 1.03rem; margin: 22px 0 8px; }
.article h4 { font-size: 0.96rem; margin: 18px 0 6px; color: var(--fg-muted); }
.article p { margin: 0 0 14px; color: var(--fg); }
.article ul, .article ol { margin: 0 0 16px; padding-left: 22px; }
.article li { margin: 6px 0; }
.article li > p { margin: 4px 0; }
.article strong { font-weight: 650; color: var(--fg); }
.article a { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
.article hr { border: 0; border-top: 1px solid var(--edge); margin: 24px 0; }
.article blockquote {
  margin: 16px 0;
  padding: 10px 16px;
  border-left: 3px solid var(--edge-strong);
  background: var(--surface-subtle);
  border-radius: 0 8px 8px 0;
  color: var(--fg-muted);
}
.article blockquote p:last-child { margin-bottom: 0; }
.article code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  font-size: 0.88em;
  background: var(--code-bg);
  border: 1px solid var(--edge);
  border-radius: 5px;
  padding: 1px 5px;
}
.article pre {
  margin: 16px 0;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--code-bg);
  border: 1px solid var(--edge);
  overflow-x: auto;
  line-height: 1.55;
}
.article pre code {
  background: transparent;
  border: 0;
  padding: 0;
  font-size: 13px;
}
.table-wrap {
  width: 100%;
  overflow-x: auto;
  margin: 18px 0;
  border: 1px solid var(--edge);
  border-radius: 10px;
}
.article table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.8px;
  line-height: 1.55;
  text-align: left;
}
.article th, .article td {
  padding: 10px 13px;
  border-bottom: 1px solid var(--edge);
  vertical-align: top;
}
.article th {
  background: var(--surface-subtle);
  font-weight: 600;
  color: var(--fg);
  white-space: nowrap;
}
.article tr:last-child td { border-bottom: 0; }
.article tbody tr:nth-child(even) { background: rgba(148, 163, 184, 0.06); }
.article img { max-width: 100%; height: auto; border-radius: 8px; }
@media (max-width: 640px) {
  body { font-size: 15px; background: var(--surface); }
  .page { padding: 0 0 28px; }
  .sheet { border: 0; border-radius: 0; padding: 16px 14px; }
}
@media print {
  :root { --bg: #ffffff; --surface: #ffffff; --fg: #000000; --fg-muted: #333333; --edge: #dddddd; }
  body { background: #ffffff; color: #000000; font-size: 12pt; }
  .page { max-width: none; padding: 0; }
  .sheet { border: 0; padding: 0; }
  .toc { display: block; }
  h1, h2, h3, h4 { break-after: avoid; }
  pre, blockquote, .table-wrap, .summary-card { break-inside: avoid; }
}
`.trim();

/** Deterministically render sanitized Markdown into a self-contained editorial HTML page. */
export function renderAssistantReportHtml(input: RenderAssistantReportHtmlInput): RenderedAssistantReportHtml {
  const { summary, body } = splitLeadingSections(input.markdown, input.title);
  const headings: TocHeading[] = [];
  const md = createReportMarkdownRenderer(headings);
  const summaryHtml = summary
    ? `<section class="summary-card" aria-label="${input.zh ? '核心结论' : 'Summary'}">${md.render(summary)}</section>`
    : '';
  const bodyHtml = md.render(body);
  const tocHtml = renderTocHtml(headings, input.zh);
  const noticeHtml = renderStatusNotice(input.status, input.zh);
  const aigcBannerHtml = input.compliancePolicy?.share.explicitBanner
    ? `<div class="notice notice-aigc" role="note">${escapeHtml(
        input.zh ? '内容由 AI 生成，请结合实际情况核实。' : 'Generated by AI. Please verify key details.',
      )}</div>`
    : '';
  const aigcMetaTag = input.compliancePolicy?.share.unmodifiedExportImplicitMetadata
    ? `<meta name="AIGC" content="${escapeHtml(
        serializeAigcEnvelope(buildAigcMetadataPayload(input.compliancePolicy, {
          produceId: input.produceId ?? `report:${input.createdAt ?? Date.now()}`,
        })),
      )}">`
    : '';
  const { countLabel, minutes } = estimateReadingMinutes(input.markdown, input.zh);
  const readLabel = input.zh ? `约 ${minutes} 分钟阅读` : `${minutes} min read`;
  const dateLabel = formatDateLabel(input.createdAt ?? Date.now(), input.zh);
  const revBadge = input.revision && input.revision > 1
    ? `<span class="badge badge-rev">v${input.revision}</span>`
    : '';
  const metaParts = [
    revBadge,
    dateLabel ? `<span>${escapeHtml(dateLabel)}</span>` : '',
    `<span>${escapeHtml(countLabel)}</span>`,
    `<span>${escapeHtml(readLabel)}</span>`,
  ].filter(Boolean).join('');

  const lang = input.zh ? 'zh-CN' : 'en';
  const html = [
    '<!doctype html>',
    `<html lang="${lang}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    aigcMetaTag,
    `<title>${escapeHtml(input.title)}</title>`,
    `<style>${REPORT_STYLES}</style>`,
    '</head>',
    '<body>',
    '<main class="page">',
    '<article class="sheet">',
    '<header class="doc-header">',
    `<h1 class="doc-title">${escapeHtml(input.title)}</h1>`,
    `<div class="doc-meta">${metaParts}</div>`,
    '</header>',
    aigcBannerHtml,
    noticeHtml,
    summaryHtml,
    tocHtml,
    `<div class="article">${bodyHtml}</div>`,
    '</article>',
    '</main>',
    '</body>',
    '</html>',
  ].filter(Boolean).join('\n');

  return {
    html,
    bytes: Buffer.from(html, 'utf8'),
    readingMinutes: minutes,
    sectionCount: headings.length,
  };
}
