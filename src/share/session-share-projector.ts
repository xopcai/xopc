import { createHash } from 'node:crypto';
import {
  parseProductDeliveryEnvelope,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';

import { transcriptRowsToClientHistory } from '../session/client-history.js';
import type { TranscriptSourceEntry } from '../storage/sqlite/index.js';

export interface SessionShareMessage {
  id: string;
  role: 'user' | 'assistant';
  markdown: string;
  createdAt: string;
  attachmentIds: string[];
}

export interface SessionShareToolActivity {
  id: string;
  messageId?: string;
  toolName: string;
  status: 'completed' | 'failed';
  createdAt: string;
}

export interface SessionShareAttachmentCandidate {
  id: string;
  messageId: string;
  fileName: string;
  mimeType: string;
  size: number;
}

export interface SessionShareProjection {
  messages: SessionShareMessage[];
  toolActivities: SessionShareToolActivity[];
  attachmentCandidates: SessionShareAttachmentCandidate[];
  /** Internal lookup used only while copying explicitly selected media. */
  attachmentUris: Map<string, string>;
}

/** Closed public projection. Tool arguments/results and raw media references never leave this boundary. */
export interface SharedUiSurfaceOverlay {
  title?: string;
  status?: 'active' | 'submitted' | 'closed' | 'superseded' | string;
  closeReason?: string | null;
  fallbackMarkdown?: string;
  lastSubmission?: { summaryText?: string } | null;
}

export interface ProjectSessionShareOptions {
  resolveUiSurface?: (surfaceId: string) => SharedUiSurfaceOverlay | null | undefined;
}

export function projectSessionShare(
  entries: TranscriptSourceEntry[],
  options?: ProjectSessionShareOptions,
): SessionShareProjection {
  const history = transcriptRowsToClientHistory(entries.map((entry) => entry.row));
  const messages: SessionShareMessage[] = [];
  const toolActivities: SessionShareToolActivity[] = [];
  const attachmentCandidates: SessionShareAttachmentCandidate[] = [];
  const attachmentUris = new Map<string, string>();

  for (const item of history) {
    const rowNumber = parseRowNumber(item.id);
    const source = rowNumber === null ? undefined : entries[rowNumber - 1];
    const createdAt = new Date(source?.createdAt ?? item.timestamp ?? Date.now()).toISOString();

    if (item.kind === 'bash') {
      if (item.bash?.exitCode === undefined) continue;
      toolActivities.push({
        id: `activity-${toolActivities.length + 1}`,
        toolName: 'shell',
        status: item.bash?.exitCode === 0 ? 'completed' : 'failed',
        createdAt,
      });
      continue;
    }
    if (item.kind !== 'message' || (item.role !== 'user' && item.role !== 'assistant')) continue;

    const messageId = `message-${messages.length + 1}`;
    const messageAttachmentIds: string[] = [];
    for (const media of item.media ?? []) {
      const uri = typeof media.uri === 'string' ? media.uri.trim() : '';
      if (!uri) continue;
      const id = attachmentId(messageId, uri);
      messageAttachmentIds.push(id);
      if (attachmentUris.has(id)) continue;
      attachmentUris.set(id, uri);
      attachmentCandidates.push({
        id,
        messageId,
        fileName: media.name?.trim() || 'attachment',
        mimeType: media.mimeType?.trim() || 'application/octet-stream',
        size: Number.isFinite(media.size) && media.size >= 0 ? media.size : 0,
      });
    }

    const collectedDeliveries = item.role === 'assistant'
      ? collectDeliveriesFromHistoryItem(item.deliveries, item.toolCalls)
      : [];
    const uiFallbacks = formatSharedUiSurfaceFallbacks(collectedDeliveries, options?.resolveUiSurface);
    const combinedMarkdown = uiFallbacks.length > 0
      ? [item.content.trim(), ...uiFallbacks].filter(Boolean).join('\n\n')
      : item.content;
    const hasMessage = Boolean(combinedMarkdown.trim()) || messageAttachmentIds.length > 0;
    if (hasMessage) {
      messages.push({
        id: messageId,
        role: item.role,
        markdown: combinedMarkdown,
        createdAt,
        attachmentIds: messageAttachmentIds,
      });
    }
    if (item.role === 'assistant') {
      for (const tool of item.toolCalls ?? []) {
        if (tool.result === undefined && tool.isError === undefined) continue;
        toolActivities.push({
          id: `activity-${toolActivities.length + 1}`,
          ...(hasMessage ? { messageId } : {}),
          toolName: tool.name.trim().slice(0, 100) || 'tool',
          status: tool.isError ? 'failed' : 'completed',
          createdAt,
        });
      }
    }
  }

  return { messages, toolActivities, attachmentCandidates, attachmentUris };
}

function attachmentId(messageId: string, uri: string): string {
  return `attachment-${createHash('sha256').update(messageId).update('\0').update(uri).digest('hex').slice(0, 24)}`;
}

function collectDeliveriesFromHistoryItem(
  deliveries: readonly ProductDeliveryEnvelope[] | undefined,
  toolCalls: ReadonlyArray<{ details?: unknown }> | undefined,
): ProductDeliveryEnvelope[] {
  const out: ProductDeliveryEnvelope[] = [...(deliveries ?? [])];
  for (const tool of toolCalls ?? []) {
    if (!tool.details || typeof tool.details !== 'object') continue;
    const raw = (tool.details as { delivery?: unknown }).delivery ?? tool.details;
    const parsed = parseProductDeliveryEnvelope(raw);
    if (parsed) out.push(parsed);
  }
  return out;
}

function formatSharedUiSurfaceFallbacks(
  deliveries: readonly ProductDeliveryEnvelope[] | undefined,
  resolveUiSurface?: (surfaceId: string) => SharedUiSurfaceOverlay | null | undefined,
): string[] {
  if (!deliveries || deliveries.length === 0) return [];
  const blocks: string[] = [];
  const seen = new Set<string>();
  for (const delivery of deliveries) {
    const p = delivery.presentation;
    if (!p) continue;
    if (p.kind === 'a2ui_surface') {
      const key = `a2ui:${p.surfaceId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const overlay = resolveUiSurface?.(p.surfaceId);
      const effectiveStatus = overlay?.status ?? p.status;
      const effectiveCloseReason = overlay?.closeReason;
      const statusTag = effectiveStatus === 'submitted'
        ? ' · 已提交'
        : effectiveStatus === 'superseded' || effectiveCloseReason === 'superseded'
          ? ' · 已跳过'
          : effectiveStatus === 'closed'
            ? ' · 已关闭'
            : '';
      const title = (overlay?.title ?? p.title).trim() || '交互卡片';
      const heading = `> **${title}${statusTag}**`;
      const body = (overlay?.fallbackMarkdown ?? p.fallbackMarkdown).trim();
      const receipt = overlay?.lastSubmission?.summaryText?.trim();
      const parts = [heading];
      if (body) parts.push(`>\n${quoteMarkdown(body)}`);
      if (receipt) parts.push(`>\n> 已提交：${receipt}`);
      blocks.push(parts.join('\n'));
    } else if (p.kind === 'mcp_app') {
      const key = `mcp:${p.surfaceId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const overlay = resolveUiSurface?.(p.surfaceId);
      const title = (overlay?.title ?? p.title).trim() || '外部工具视图';
      const heading = `> **${title}**`;
      const body = (overlay?.fallbackMarkdown ?? p.fallbackMarkdown).trim();
      blocks.push(body ? `${heading}\n>\n${quoteMarkdown(body)}` : heading);
    } else if (p.kind === 'inline_preview') {
      const key = `preview:${p.reference.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const title = p.reference.title?.trim() || '交互预览';
      blocks.push(`> **${title}**\n>\n> 此互动预览在只读分享页中以快照摘要展示。`);
    } else if (p.kind === 'inline_app') {
      const key = `app:${p.reference.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const title = p.reference.title?.trim() || '交互微应用';
      blocks.push(`> **${title}**\n>\n> 此交互微应用在只读分享页中以快照摘要展示。`);
    }
  }
  return blocks;
}

function quoteMarkdown(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => (line.trim().length > 0 ? `> ${line}` : '>'))
    .join('\n');
}

function parseRowNumber(id: string | undefined): number | null {
  const match = /^row-(\d+)$/.exec(id ?? '');
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}
