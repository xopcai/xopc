import { isAbsolute, relative, resolve } from 'node:path';

import type { AgentMessage } from '@earendil-works/pi-agent-core';

import type { ThinkLevel } from '../../agent/transcript/thinking-types.js';
import type { TuiExportFormat, TuiInboundAttachment } from '../tui-backend.js';
import type { TuiOptions } from '../tui-types.js';

export const THINK_LEVEL_CYCLE: readonly ThinkLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'adaptive',
];

export const DOUBLE_ESCAPE_WINDOW_MS = 500;

export function nextThinkLevel(current: string | undefined): ThinkLevel {
  const c = (current ?? 'medium').toLowerCase();
  const idx = THINK_LEVEL_CYCLE.indexOf(c as ThinkLevel);
  const mediumIdx = THINK_LEVEL_CYCLE.indexOf('medium');
  const base = idx >= 0 ? idx : mediumIdx >= 0 ? mediumIdx : 0;
  return THINK_LEVEL_CYCLE[(base + 1) % THINK_LEVEL_CYCLE.length]!;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportExtension(format: TuiExportFormat): string {
  if (format === 'json') return 'json';
  if (format === 'markdown') return 'md';
  return 'html';
}

export function wrapMarkdownExportAsHtml(markdown: string): string {
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    '<title>xopc session export</title>',
    '<style>body{font:14px/1.5 system-ui,sans-serif;margin:32px;max-width:960px}pre{white-space:pre-wrap}</style>',
    '</head>',
    '<body>',
    '<pre>',
    escapeHtml(markdown),
    '</pre>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

export function defaultExportPath(conversationId: string, format: TuiExportFormat): string {
  const safeKey = conversationId.replace(/[^a-z0-9_.-]+/gi, '_').replace(/^_+|_+$/g, '') || 'session';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return resolve(process.cwd(), `xopc-session-${safeKey}-${stamp}.${exportExtension(format)}`);
}

export function userDisplayContentForAttachments(
  text: string,
  attachments: readonly TuiInboundAttachment[] | undefined,
): string | unknown[] {
  if (!attachments?.length) return text;
  const blocks: unknown[] = [];
  if (text.trim()) {
    blocks.push({ type: 'text', text });
  }
  for (const att of attachments) {
    if (att.mimeType?.startsWith('image/') || att.type === 'image' || att.type === 'photo') {
      blocks.push({ type: 'image', name: att.name });
      continue;
    }
    blocks.push({ type: 'file', name: att.name });
  }
  return blocks;
}

export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_/:@%+=,.-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function formatTuiResumeCommand(opts: TuiOptions, conversationId: string): string {
  const parts = ['xopc', 'tui'];
  if (opts.local === true) {
    parts.push('--local');
  }
  if (opts.url) {
    parts.push('--url', shellQuote(opts.url));
  }
  parts.push('--session', shellQuote(conversationId));
  return parts.join(' ');
}

export function isLoopbackGatewayUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

export function resolveStartupWorkingDirectory(opts: TuiOptions, isLocalMode: boolean): string | undefined {
  const explicit = opts.workdir?.trim();
  if (explicit) {
    return resolve(explicit);
  }
  if (opts.useStartupCwd === false || opts.session?.trim()) {
    return undefined;
  }
  const gatewayUrl = opts.url ?? 'http://localhost:3120';
  if (isLocalMode || isLoopbackGatewayUrl(gatewayUrl)) {
    return process.cwd();
  }
  return undefined;
}

export function isPathSameOrInside(parentDir: string, childDir: string): boolean {
  const rel = relative(resolve(parentDir), resolve(childDir));
  return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel));
}

export function assistantMessagePlainText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const rec = block as { type?: unknown; text?: unknown };
      return rec.type === 'text' && typeof rec.text === 'string' ? rec.text : '';
    })
    .join('');
}
