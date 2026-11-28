import { z } from 'zod';

import { CapabilityError, defineReadCapability, type CapabilityContext, type CapabilityDispatcher } from '../capabilities/runtime/dispatcher.js';
import type { Config } from '../config/schema.js';
import { canShareConversationHistory, canSearchHistoryEntry } from '../session/history-recall-policy.js';
import { isPersonalConversation } from '../personal-agent/repository.js';
import {
  isRuntimeOnlyTranscriptMessage,
  isTranscriptCompactionEntry,
  isTranscriptCustomMessageEntry,
  type TranscriptStoredRow,
} from '../session/session-context-for-llm.js';
import { buildFts5SearchQuery, escapeSqlLike, sessionHanSearchTerms } from '../storage/sqlite/fts.js';
import { getSessionMetadata } from '../storage/sqlite/session-read-repository.js';
import { listSessionMetadata } from '../storage/sqlite/session-repository.js';
import { loadCompactionSourceSnapshot, loadTranscriptRowsForSession } from '../storage/sqlite/transcript-repository.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';

const MAX_MESSAGE_TEXT_CHARS = 4_000;
const MAX_ENTRY_READ_CHARS = 12_000;
const MAX_SNIPPET_CHARS = 320;

const sessionSummarySchema = z.object({
  conversationId: z.string(),
  name: z.string().optional(),
  agentId: z.string(),
  projectId: z.string().optional(),
  channel: z.string().optional(),
  messageCount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  snippet: z.string().optional(),
});

export const McpSessionListOutput = z.object({
  items: z.array(sessionSummarySchema),
  total: z.number(),
  hasMore: z.boolean(),
});

export const McpSessionSearchOutput = z.object({
  query: z.string(),
  items: z.array(sessionSummarySchema),
});

export const McpSessionReadOutput = z.object({
  conversationId: z.string(),
  name: z.string().optional(),
  agentId: z.string(),
  projectId: z.string().optional(),
  totalMessages: z.number(),
  hasMore: z.boolean(),
  messages: z.array(z.object({
    role: z.enum(['user', 'assistant', 'tool']),
    text: z.string(),
    entryId: z.string().optional(),
    toolName: z.string().optional(),
    timestamp: z.number().optional(),
  })),
  entry: z.object({
    entryId: z.string(),
    role: z.enum(['user', 'assistant', 'tool']),
    text: z.string(),
    totalChars: z.number(),
    textOffset: z.number(),
    nextTextOffset: z.number().nullable(),
    toolName: z.string().optional(),
    timestamp: z.number().optional(),
  }).optional(),
});

export const mcpSessionTools = {
  'xopc.sessions.list': { scope: 'workspace.read' as const, output: McpSessionListOutput },
  'xopc.sessions.search': { scope: 'workspace.read' as const, output: McpSessionSearchOutput },
  'xopc.sessions.read': { scope: 'workspace.read' as const, output: McpSessionReadOutput },
} as const;

function isDirectHandoffAncestor(sourceConversationId: string | undefined, targetConversationId: string): boolean {
  let cursor = sourceConversationId?.trim();
  let hops = 0;
  while (cursor && hops < 5) {
    const meta = getSessionMetadata(cursor);
    if (!meta?.parentConversationId) return false;
    if (meta.parentConversationId === targetConversationId) return true;
    cursor = meta.parentConversationId;
    hops += 1;
  }
  return false;
}

function isSessionSafeForExternalMcp(
  cfg: Config,
  session: NonNullable<ReturnType<typeof getSessionMetadata>>,
  context: CapabilityContext,
): boolean {
  if (context.mcpProjectIds?.length && (!session.projectId || !context.mcpProjectIds.includes(session.projectId))) {
    if (!isDirectHandoffAncestor(context.conversationId, session.key)) return false;
  }
  if (session.hiddenFromSessionList || isPersonalConversation(session.key)) return false;
  if (canShareConversationHistory(cfg, session.key, context.conversationId)) return true;
  return session.sessionType === 'chat' && isDirectHandoffAncestor(context.conversationId, session.key);
}

function extractPlainTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    const rec = part as { type?: unknown; text?: unknown; name?: unknown };
    if (rec.type === 'text' && typeof rec.text === 'string' && rec.text.trim()) {
      parts.push(rec.text.trim());
    } else if (rec.type === 'toolCall' && typeof rec.name === 'string') {
      parts.push(`[tool: ${rec.name}]`);
    }
  }
  return parts.join('\n').trim();
}

function readBestFtsSnippet(conversationId: string, rawQuery: string, sourceConversationId?: string): string | undefined {
  const hanTerms = sessionHanSearchTerms(rawQuery);
  const query = buildFts5SearchQuery(rawQuery);
  const rows = getSqliteDatabase().prepare(`
    SELECT f.entry_id AS entryId, f.content
    FROM transcript_fts f JOIN transcript_entries e ON e.entry_id = f.entry_id
    JOIN sessions s ON s.active_transcript_id = e.transcript_id AND s.conversation_id = f.conversation_id
    WHERE f.conversation_id = ? AND e.role IN ('user','assistant')
      AND COALESCE(json_extract(e.payload_json, '$.metadata.hiddenFromClient'), 0) = 0
      AND (f.entry_id IN (SELECT entry_id FROM transcript_fts WHERE transcript_fts MATCH ? AND conversation_id = ?)
        ${hanTerms.map(() => "OR f.content LIKE ? ESCAPE '\\'").join(' ')})
    ORDER BY e.seq ASC LIMIT 50
  `).all(conversationId, query, conversationId, ...hanTerms.map(term => `%${escapeSqlLike(term)}%`)) as Array<{ entryId: string; content: string }>;
  const row = rows.find(item => canSearchHistoryEntry({ conversationId: sourceConversationId }, conversationId, item.entryId, item.content));
  return row?.content.replace(/\s+/g, ' ').trim().slice(0, MAX_SNIPPET_CHARS) || undefined;
}

function toSummary(
  meta: ReturnType<typeof listSessionMetadata>['items'][number],
  snippet?: string,
) {
  return {
    conversationId: meta.key,
    ...(meta.name?.trim() ? { name: meta.name.trim() } : {}),
    agentId: meta.agentId,
    ...(meta.projectId ? { projectId: meta.projectId } : {}),
    ...(meta.sourceChannel ? { channel: meta.sourceChannel } : {}),
    messageCount: meta.messageCount ?? 0,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    ...(snippet ? { snippet } : {}),
  };
}

function extractReadableRow(
  row: TranscriptStoredRow,
  includeToolCalls: boolean,
): { role: 'user' | 'assistant' | 'tool'; fullText: string; toolName?: string; timestamp?: number } | null {
  if (isTranscriptCompactionEntry(row) || isRuntimeOnlyTranscriptMessage(row)) return null;
  if (isTranscriptCustomMessageEntry(row)) {
    if (row.display === false) return null;
    const fullText = extractPlainTextFromContent(row.content);
    if (!fullText) return null;
    return {
      role: 'user',
      fullText,
      ...(typeof row.timestamp === 'number' ? { timestamp: row.timestamp } : {}),
    };
  }
  const rec = row as {
    role?: unknown;
    content?: unknown;
    toolName?: unknown;
    timestamp?: unknown;
    metadata?: { hiddenFromClient?: boolean };
  };
  if (rec.metadata?.hiddenFromClient === true) return null;
  if (rec.role === 'user' || rec.role === 'assistant') {
    const fullText = extractPlainTextFromContent(rec.content);
    if (!fullText) return null;
    return {
      role: rec.role,
      fullText,
      ...(typeof rec.timestamp === 'number' ? { timestamp: rec.timestamp } : {}),
    };
  }
  if (includeToolCalls && rec.role === 'toolResult') {
    const fullText = extractPlainTextFromContent(rec.content);
    if (!fullText) return null;
    return {
      role: 'tool',
      fullText,
      ...(typeof rec.toolName === 'string' && rec.toolName ? { toolName: rec.toolName } : {}),
      ...(typeof rec.timestamp === 'number' ? { timestamp: rec.timestamp } : {}),
    };
  }
  return null;
}

function visibleTranscriptMessages(
  rows: ReadonlyArray<TranscriptStoredRow>,
  includeToolCalls: boolean,
  maxChars = MAX_MESSAGE_TEXT_CHARS,
): Array<{ role: 'user' | 'assistant' | 'tool'; text: string; toolName?: string; timestamp?: number }> {
  const out: Array<{ role: 'user' | 'assistant' | 'tool'; text: string; toolName?: string; timestamp?: number }> = [];
  for (const row of rows) {
    const extracted = extractReadableRow(row, includeToolCalls);
    if (!extracted) continue;
    out.push({
      role: extracted.role,
      text: extracted.fullText.slice(0, maxChars),
      ...(extracted.toolName ? { toolName: extracted.toolName } : {}),
      ...(extracted.timestamp !== undefined ? { timestamp: extracted.timestamp } : {}),
    });
  }
  return out;
}

export function registerSessionTools(dispatcher: CapabilityDispatcher, getConfig: () => Config): void {
  const policy = {
    majorVersion: 1,
    effect: 'read' as const,
    surfaces: ['mcp'] as const,
    scopes: ['workspace.read'] as const,
  };

  dispatcher.register(defineReadCapability({
    ...policy,
    id: 'xopc.sessions.list',
    description: 'List recent chat sessions in xopc, optionally filtered by projectId or agentId.',
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(200).optional(),
      agentId: z.string().trim().min(1).max(100).optional(),
      channel: z.string().trim().min(1).max(64).optional(),
      limit: z.number().int().min(1).max(50).default(20),
      offset: z.number().int().min(0).max(500).default(0),
    }),
    output: McpSessionListOutput,
    execute({ projectId, agentId, channel, limit, offset }, context) {
      context.assertCurrent?.();
      const cfg = getConfig();
      const items: ReturnType<typeof toSummary>[] = [];
      let total = 0;
      for (let cursor = 0; ; cursor += 100) {
        const page = listSessionMetadata({
          projectId, agentId, channel, excludeArchived: true, sortBy: 'updatedAt', sortOrder: 'desc',
          limit: 100, offset: cursor,
        });
        for (const item of page.items) {
          if (!isSessionSafeForExternalMcp(cfg, item, context)) continue;
          if (total >= offset && items.length < limit) items.push(toSummary(item));
          total++;
        }
        if (!page.hasMore) break;
      }
      return { items, total, hasMore: offset + items.length < total };
    },
  }));

  dispatcher.register(defineReadCapability({
    ...policy,
    id: 'xopc.sessions.search',
    description: 'Full-text search across past xopc chat sessions (titles and transcripts) using SQLite FTS5.',
    input: z.strictObject({
      query: z.string().trim().min(1).max(500),
      projectId: z.string().trim().min(1).max(200).optional(),
      agentId: z.string().trim().min(1).max(100).optional(),
      limit: z.number().int().min(1).max(30).default(10),
    }),
    output: McpSessionSearchOutput,
    execute({ query, projectId, agentId, limit }, context) {
      context.assertCurrent?.();
      const cfg = getConfig();
      const items: ReturnType<typeof toSummary>[] = [];
      for (let cursor = 0; items.length < limit; cursor += 100) {
        const page = listSessionMetadata({
          search: query, projectId, agentId, excludeArchived: true, sortBy: 'updatedAt', sortOrder: 'desc',
          limit: 100, offset: cursor,
        });
        for (const item of page.items) {
          if (!isSessionSafeForExternalMcp(cfg, item, context)) continue;
          const snippet = readBestFtsSnippet(item.key, query, context.conversationId);
          if (snippet || item.name?.toLowerCase().includes(query.toLowerCase())) items.push(toSummary(item, snippet));
          if (items.length === limit) break;
        }
        if (!page.hasMore) break;
      }
      return { query, items };
    },
  }));

  dispatcher.register(defineReadCapability({
    ...policy,
    id: 'xopc.sessions.read',
    description: 'Read visible user and assistant messages from a specific xopc session transcript, or paginate a single entry by entryId.',
    input: z.strictObject({
      conversationId: z.string().trim().min(1).max(200),
      entryId: z.string().trim().min(1).max(200).optional(),
      textOffset: z.number().int().min(0).max(500_000).default(0),
      maxChars: z.number().int().min(200).max(MAX_ENTRY_READ_CHARS).default(MAX_MESSAGE_TEXT_CHARS),
      limit: z.number().int().min(1).max(100).default(40),
      offset: z.number().int().min(0).max(5000).default(0),
      includeToolCalls: z.boolean().default(false),
    }),
    output: McpSessionReadOutput,
    execute({ conversationId, entryId, textOffset, maxChars, limit, offset, includeToolCalls }, context) {
      context.assertCurrent?.();
      const meta = getSessionMetadata(conversationId);
      if (!meta || !isSessionSafeForExternalMcp(getConfig(), meta, context)) {
        throw new CapabilityError('NOT_FOUND', `Session not found: ${conversationId}`);
      }
      if (entryId) {
        const snapshot = loadCompactionSourceSnapshot(conversationId);
        const found = snapshot?.entries.find(item => item.entryId === entryId);
        const extracted = found ? extractReadableRow(found.row, true) : null;
        if (
          !found
          || !extracted
          || !canSearchHistoryEntry({ conversationId: context.conversationId }, conversationId, found.entryId, extracted.fullText)
        ) {
          throw new CapabilityError('NOT_FOUND', `Transcript entry not found: ${entryId}`);
        }
        const sliceText = extracted.fullText.slice(textOffset, textOffset + maxChars);
        const nextOffset = textOffset + sliceText.length < extracted.fullText.length
          ? textOffset + sliceText.length
          : null;
        return {
          conversationId: meta.key,
          ...(meta.name?.trim() ? { name: meta.name.trim() } : {}),
          agentId: meta.agentId,
          ...(meta.projectId ? { projectId: meta.projectId } : {}),
          totalMessages: 1,
          hasMore: nextOffset !== null,
          messages: [{
            role: extracted.role,
            text: sliceText,
            entryId: found.entryId,
            ...(extracted.toolName ? { toolName: extracted.toolName } : {}),
            ...(extracted.timestamp !== undefined ? { timestamp: extracted.timestamp } : {}),
          }],
          entry: {
            entryId: found.entryId,
            role: extracted.role,
            text: sliceText,
            totalChars: extracted.fullText.length,
            textOffset,
            nextTextOffset: nextOffset,
            ...(extracted.toolName ? { toolName: extracted.toolName } : {}),
            ...(extracted.timestamp !== undefined ? { timestamp: extracted.timestamp } : {}),
          },
        };
      }

      const rows = loadTranscriptRowsForSession(conversationId);
      const allMessages = visibleTranscriptMessages(rows, includeToolCalls, maxChars)
        .filter(item => canSearchHistoryEntry({ conversationId: context.conversationId }, conversationId, null, item.text));
      const slice = allMessages.slice(offset, offset + limit);
      return {
        conversationId: meta.key,
        ...(meta.name?.trim() ? { name: meta.name.trim() } : {}),
        agentId: meta.agentId,
        ...(meta.projectId ? { projectId: meta.projectId } : {}),
        totalMessages: allMessages.length,
        hasMore: offset + slice.length < allMessages.length,
        messages: slice,
      };
    },
  }));
}
