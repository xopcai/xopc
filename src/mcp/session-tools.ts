import { z } from 'zod';

import { AgentIdSchema } from '../agent-config/schema.js';
import { assistantAgentId, DEFAULT_PERSONAL_OWNER_ID, isAssistantConversation } from '../assistant/repository.js';
import {
  CapabilityError,
  defineAtomicCapability,
  defineExternalCapability,
  defineReadCapability,
  type CapabilityContext,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';
import type { Config } from '../config/schema.js';
import { resolveProjectAgentId } from '../projects/project-agent.js';
import type { ProjectService } from '../projects/project-service.js';
import { agentExists, getDefaultAgentId } from '../routing/resolve-route.js';
import {
  canSearchHistoryEntry,
  canShareConversationHistory,
  filterShareableConversationHistory,
  hasNarrowSessionText,
} from '../session/history-recall-policy.js';
import { readSessionSearchSnippetsBatch } from '../session/search-snippet.js';
import {
  isRuntimeOnlyTranscriptMessage,
  isTranscriptCompactionEntry,
  isTranscriptCustomMessageEntry,
  type TranscriptStoredRow,
} from '../session/session-context-for-llm.js';
import { normalizeWorkingDirectoryInput } from '../session/session-workspace.js';
import { SessionStatus } from '../session/types.js';
import { updateSessionConfig } from '../storage/sqlite/config-repository.js';
import { createConversation } from '../storage/sqlite/conversation-repository.js';
import { getSessionMetadata } from '../storage/sqlite/session-read-repository.js';
import {
  deleteSessionRecord,
  listSessionMetadata,
  patchSessionMetadata,
} from '../storage/sqlite/session-repository.js';
import { loadCompactionSourceSnapshot, loadTranscriptRowsForSession } from '../storage/sqlite/transcript-repository.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('Mcp:SessionTools');
const SLOW_SESSION_QUERY_WARN_MS = 500;
const MAX_MESSAGE_TEXT_CHARS = 4_000;
const MAX_ENTRY_READ_CHARS = 12_000;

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
    truncated: z.boolean().optional(),
    totalChars: z.number().optional(),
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

export const McpSessionCreateOutput = z.object({
  ok: z.literal(true),
  session: sessionSummarySchema.extend({
    transcriptId: z.string().optional(),
    workingDirectory: z.string().optional(),
  }),
});

export const McpSessionUpdateOutput = z.object({
  ok: z.literal(true),
  session: sessionSummarySchema.extend({
    status: z.enum(['active', 'idle', 'archived', 'pinned']),
    tags: z.array(z.string()),
  }),
});

export const McpSessionDeleteOutput = z.object({
  ok: z.literal(true),
  deleted: z.boolean(),
  conversationId: z.string(),
});

export interface McpSessionToolsDeps {
  getConfig: () => Config;
  getProjects?: () => ProjectService | undefined;
  deleteSession?: (conversationId: string) => Promise<{ deleted: boolean }>;
  onSessionChanged?: (conversationId: string, action: 'created' | 'updated' | 'deleted') => void;
}

export const mcpSessionTools = {
  'xopc.sessions.list': { scope: 'workspace.read' as const, output: McpSessionListOutput },
  'xopc.sessions.search': { scope: 'workspace.read' as const, output: McpSessionSearchOutput },
  'xopc.sessions.read': { scope: 'workspace.read' as const, output: McpSessionReadOutput },
  'xopc.sessions.create': {
    scope: 'sessions.write' as const,
    output: McpSessionCreateOutput,
    description: 'Create a new xopc chat session (optionally bound to an agentId, projectId, name, tags, or workingDirectory).',
  },
  'xopc.sessions.update': {
    scope: 'sessions.write' as const,
    output: McpSessionUpdateOutput,
    description: 'Rename a chat session or update its tags, pinned state, or archived state.',
  },
  'xopc.sessions.delete': {
    scope: 'sessions.write' as const,
    output: McpSessionDeleteOutput,
    description: 'Delete a chat session by conversationId (Personal AI sessions cannot be deleted).',
  },
} as const;

function resolveDirectHandoffAncestors(sourceConversationId: string | undefined): Set<string> {
  const ancestors = new Set<string>();
  let cursor = sourceConversationId?.trim();
  let hops = 0;
  while (cursor && hops < 5) {
    const meta = getSessionMetadata(cursor);
    if (!meta?.parentConversationId) break;
    ancestors.add(meta.parentConversationId);
    cursor = meta.parentConversationId;
    hops += 1;
  }
  return ancestors;
}

function isDirectHandoffAncestor(sourceConversationId: string | undefined, targetConversationId: string): boolean {
  return resolveDirectHandoffAncestors(sourceConversationId).has(targetConversationId);
}

function isAssistantSessionMetadata(session: NonNullable<ReturnType<typeof getSessionMetadata>>): boolean {
  const assistantFlag = session.customData?.assistant;
  if (assistantFlag !== true && assistantFlag !== 1) return false;
  const rawOwnerId = session.customData?.ownerId;
  const ownerId = typeof rawOwnerId === 'string' && rawOwnerId.trim()
    ? rawOwnerId.trim()
    : DEFAULT_PERSONAL_OWNER_ID;
  return session.agentId === assistantAgentId(ownerId);
}

function isSessionSafeForExternalMcp(
  cfg: Config,
  session: NonNullable<ReturnType<typeof getSessionMetadata>>,
  context: CapabilityContext,
): boolean {
  if (context.mcpProjectIds?.length && (!session.projectId || !context.mcpProjectIds.includes(session.projectId))) {
    if (!isDirectHandoffAncestor(context.conversationId, session.key)) return false;
  }
  if (session.hiddenFromSessionList || isAssistantConversation(session.key)) return false;
  if (canShareConversationHistory(cfg, session.key, context.conversationId)) return true;
  return session.sessionType === 'chat' && isDirectHandoffAncestor(context.conversationId, session.key);
}

type SessionMetadataItem = ReturnType<typeof listSessionMetadata>['items'][number];

function filterSessionsSafeForExternalMcpBatch(
  cfg: Config,
  sessions: readonly SessionMetadataItem[],
  context: CapabilityContext,
  handoffAncestors: ReadonlySet<string>,
): { visible: SessionMetadataItem[]; shareableIds: Set<string> } {
  if (sessions.length === 0) return { visible: [], shareableIds: new Set() };
  const mcpProjectSet = context.mcpProjectIds?.length ? new Set(context.mcpProjectIds) : null;
  const prefiltered: Array<{ session: SessionMetadataItem; isChatHandoffAncestor: boolean }> = [];
  const needsShareCheck: string[] = [];

  for (const session of sessions) {
    const isAncestor = handoffAncestors.has(session.key);
    if (mcpProjectSet && (!session.projectId || !mcpProjectSet.has(session.projectId))) {
      if (!isAncestor) continue;
    }
    if (session.hiddenFromSessionList || isAssistantSessionMetadata(session)) continue;
    const isChatHandoffAncestor = session.sessionType === 'chat' && isAncestor;
    prefiltered.push({ session, isChatHandoffAncestor });
    if (!isChatHandoffAncestor) {
      needsShareCheck.push(session.key);
    }
  }

  const shareableIds = filterShareableConversationHistory(cfg, needsShareCheck, context.conversationId);
  const visible: SessionMetadataItem[] = [];
  for (const { session, isChatHandoffAncestor } of prefiltered) {
    if (isChatHandoffAncestor || shareableIds.has(session.key)) {
      visible.push(session);
    }
  }
  return { visible, shareableIds };
}

async function yieldToEventLoop(context: CapabilityContext): Promise<void> {
  await new Promise<void>(resolve => setImmediate(resolve));
  context.assertCurrent?.();
  if (context.signal?.aborted) {
    throw new CapabilityError('CANCELLED', 'Capability call cancelled');
  }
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
  rows: ReadonlyArray<{ entryId?: string; row: TranscriptStoredRow }>,
  includeToolCalls: boolean,
  maxChars = MAX_MESSAGE_TEXT_CHARS,
  predicate?: (entryId: string | null, fullText: string) => boolean,
): Array<{
  role: 'user' | 'assistant' | 'tool';
  text: string;
  entryId?: string;
  truncated?: boolean;
  totalChars?: number;
  toolName?: string;
  timestamp?: number;
}> {
  const out: Array<{
    role: 'user' | 'assistant' | 'tool';
    text: string;
    entryId?: string;
    truncated?: boolean;
    totalChars?: number;
    toolName?: string;
    timestamp?: number;
  }> = [];
  for (const item of rows) {
    const extracted = extractReadableRow(item.row, includeToolCalls);
    if (!extracted) continue;
    // Evaluate history recall policy on fullText BEFORE slicing so markers past maxChars cannot bypass filtering.
    if (predicate && !predicate(item.entryId ?? null, extracted.fullText)) continue;
    const isTruncated = extracted.fullText.length > maxChars;
    out.push({
      role: extracted.role,
      text: isTruncated ? extracted.fullText.slice(0, maxChars) : extracted.fullText,
      ...(item.entryId ? { entryId: item.entryId } : {}),
      ...(isTruncated ? { truncated: true, totalChars: extracted.fullText.length } : {}),
      ...(extracted.toolName ? { toolName: extracted.toolName } : {}),
      ...(extracted.timestamp !== undefined ? { timestamp: extracted.timestamp } : {}),
    });
  }
  return out;
}

export function registerSessionTools(
  dispatcher: CapabilityDispatcher,
  depsOrGetConfig: McpSessionToolsDeps | (() => Config),
): void {
  const deps: McpSessionToolsDeps = typeof depsOrGetConfig === 'function'
    ? { getConfig: depsOrGetConfig }
    : depsOrGetConfig;
  const { getConfig } = deps;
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
    async execute({ projectId, agentId, channel, limit, offset }, context) {
      const startedAt = performance.now();
      context.assertCurrent?.();
      if (context.signal?.aborted) throw new CapabilityError('CANCELLED', 'Capability call cancelled');
      const cfg = getConfig();
      const handoffAncestors = resolveDirectHandoffAncestors(context.conversationId);
      const items: ReturnType<typeof toSummary>[] = [];
      let total = 0;
      let pages = 0;
      let candidates = 0;
      let filterMs = 0;
      let yields = 0;
      for (let cursor = 0; ; cursor += 100) {
        if (cursor > 0) {
          yields += 1;
          await yieldToEventLoop(context);
        }
        pages += 1;
        const page = listSessionMetadata({
          projectId, agentId, channel, excludeArchived: true, sortBy: 'updatedAt', sortOrder: 'desc',
          limit: 100, offset: cursor, skipTotal: true,
        });
        candidates += page.items.length;
        const filterStart = performance.now();
        const { visible } = filterSessionsSafeForExternalMcpBatch(cfg, page.items, context, handoffAncestors);
        filterMs += performance.now() - filterStart;
        for (const item of visible) {
          if (total >= offset && items.length < limit) items.push(toSummary(item));
          total++;
        }
        if (!page.hasMore) break;
      }
      const durationMs = Math.round(performance.now() - startedAt);
      const metrics = {
        capabilityId: 'xopc.sessions.list',
        pages,
        candidates,
        visible: total,
        returned: items.length,
        filterMs: Math.round(filterMs),
        yields,
        durationMs,
      };
      if (durationMs >= SLOW_SESSION_QUERY_WARN_MS) {
        log.warn(metrics, `Slow MCP session list completed in ${durationMs}ms`);
      } else {
        log.debug(metrics, 'MCP session list completed');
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
    async execute({ query, projectId, agentId, limit }, context) {
      const startedAt = performance.now();
      context.assertCurrent?.();
      if (context.signal?.aborted) throw new CapabilityError('CANCELLED', 'Capability call cancelled');
      const cfg = getConfig();
      const handoffAncestors = resolveDirectHandoffAncestors(context.conversationId);
      const normalizedQueryLower = query.toLowerCase();
      const items: ReturnType<typeof toSummary>[] = [];
      let pages = 0;
      let candidates = 0;
      let visibleCount = 0;
      let filterMs = 0;
      let snippetMs = 0;
      let yields = 0;
      for (let cursor = 0; items.length < limit; cursor += 100) {
        if (cursor > 0) {
          yields += 1;
          await yieldToEventLoop(context);
        }
        pages += 1;
        const page = listSessionMetadata({
          search: query, projectId, agentId, excludeArchived: true, sortBy: 'updatedAt', sortOrder: 'desc',
          limit: 100, offset: cursor, skipTotal: true,
        });
        candidates += page.items.length;
        const filterStart = performance.now();
        const { visible, shareableIds } = filterSessionsSafeForExternalMcpBatch(cfg, page.items, context, handoffAncestors);
        filterMs += performance.now() - filterStart;
        visibleCount += visible.length;
        if (visible.length > 0) {
          const canReadEntry = (id: string, entryId: string, text: string): boolean => {
            if (id !== context.conversationId && shareableIds.has(id)) {
              return !hasNarrowSessionText(text);
            }
            return canSearchHistoryEntry({ conversationId: context.conversationId }, id, entryId, text);
          };
          const needed = limit - items.length;
          const firstChunkSize = Math.min(visible.length, Math.max(needed, 30));
          const chunks = firstChunkSize < visible.length
            ? [visible.slice(0, firstChunkSize), visible.slice(firstChunkSize)]
            : [visible];
          for (const chunk of chunks) {
            if (items.length >= limit) break;
            const snippetStart = performance.now();
            const snippets = readSessionSearchSnippetsBatch(chunk.map(item => item.key), query, canReadEntry);
            snippetMs += performance.now() - snippetStart;
            for (const item of chunk) {
              const snippet = snippets.get(item.key);
              if (snippet || item.name?.toLowerCase().includes(normalizedQueryLower)) {
                items.push(toSummary(item, snippet));
                if (items.length === limit) break;
              }
            }
          }
        }
        if (!page.hasMore) break;
      }
      const durationMs = Math.round(performance.now() - startedAt);
      const metrics = {
        capabilityId: 'xopc.sessions.search',
        pages,
        candidates,
        visible: visibleCount,
        returned: items.length,
        filterMs: Math.round(filterMs),
        snippetMs: Math.round(snippetMs),
        yields,
        durationMs,
      };
      if (durationMs >= SLOW_SESSION_QUERY_WARN_MS) {
        log.warn(metrics, `Slow MCP session search completed in ${durationMs}ms`);
      } else {
        log.debug(metrics, 'MCP session search completed');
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

      const snapshot = loadCompactionSourceSnapshot(conversationId);
      const indexedRows: ReadonlyArray<{ entryId?: string; row: TranscriptStoredRow }> = snapshot
        ? snapshot.entries
        : loadTranscriptRowsForSession(conversationId).map(row => ({ row }));
      const allMessages = visibleTranscriptMessages(
        indexedRows,
        includeToolCalls,
        maxChars,
        (entryIdForCheck, fullText) => canSearchHistoryEntry({ conversationId: context.conversationId }, conversationId, entryIdForCheck, fullText),
      );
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

  dispatcher.register(defineAtomicCapability({
    majorVersion: 1,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    id: 'xopc.sessions.create',
    description: mcpSessionTools['xopc.sessions.create'].description,
    input: z.strictObject({
      name: z.string().trim().min(1).max(200).optional(),
      agentId: AgentIdSchema.optional(),
      projectId: z.string().trim().min(1).max(200).optional(),
      tags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
      workingDirectory: z.string().trim().min(1).max(1000).optional(),
      model: z.string().trim().min(1).max(200).optional(),
      thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'adaptive']).optional(),
    }),
    output: McpSessionCreateOutput,
    execute(input, context) {
      context.assertCurrent?.();
      const cfg = getConfig();
      const projects = deps.getProjects?.();
      const project = input.projectId ? projects?.get(input.projectId) : undefined;
      if (input.projectId && projects && !project) {
        throw new CapabilityError('NOT_FOUND', `Project not found: ${input.projectId}`);
      }
      if (project && project.status !== undefined && project.status !== 'active') {
        throw new CapabilityError('INVALID_INPUT', 'Cannot create a session inside an archived project');
      }
      if (input.workingDirectory && input.projectId) {
        throw new CapabilityError('INVALID_INPUT', 'A project controls the working directory; omit workingDirectory when projectId is set');
      }
      let normalizedWorkingDir: string | undefined;
      if (input.workingDirectory) {
        const normalized = normalizeWorkingDirectoryInput(input.workingDirectory);
        if (normalized.ok === false) {
          throw new CapabilityError('INVALID_INPUT', normalized.error);
        }
        normalizedWorkingDir = normalized.path;
      }

      let resolvedAgentId: string;
      try {
        if (projects) {
          resolvedAgentId = resolveProjectAgentId({
            config: cfg,
            projects,
            explicitAgentId: input.agentId,
            projectId: input.projectId,
          });
        } else if (input.agentId) {
          if (!agentExists(input.agentId)) {
            throw new CapabilityError('NOT_FOUND', `Agent not found or disabled: ${input.agentId}`);
          }
          resolvedAgentId = input.agentId;
        } else {
          resolvedAgentId = getDefaultAgentId();
        }
      } catch (error) {
        if (error instanceof CapabilityError) throw error;
        throw new CapabilityError('NOT_FOUND', error instanceof Error ? error.message : String(error));
      }

      const created = createConversation({
        agentId: resolvedAgentId,
        sourceChannel: 'webchat',
        ...(input.name ? { name: input.name } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.tags?.length ? { tags: input.tags } : {}),
      });
      if (normalizedWorkingDir || input.model || input.thinkingLevel) {
        updateSessionConfig(
          created.key,
          {
            ...(normalizedWorkingDir ? { workingDirectoryOverride: normalizedWorkingDir } : {}),
            ...(input.model ? { modelOverride: input.model } : {}),
            ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
          },
          '',
        );
      }
      return {
        ok: true as const,
        session: {
          ...toSummary(created),
          ...(created.transcriptId ? { transcriptId: created.transcriptId } : {}),
          ...(normalizedWorkingDir ? { workingDirectory: normalizedWorkingDir } : {}),
        },
      };
    },
    afterCommit(result) {
      deps.onSessionChanged?.(result.session.conversationId, 'created');
    },
  }));

  dispatcher.register(defineAtomicCapability({
    majorVersion: 1,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    id: 'xopc.sessions.update',
    description: mcpSessionTools['xopc.sessions.update'].description,
    input: z.strictObject({
      conversationId: z.string().trim().min(1).max(200),
      name: z.string().trim().min(1).max(200).optional(),
      tags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
      status: z.enum(['active', 'archived', 'pinned']).optional(),
    }).refine(
      value => value.name !== undefined || value.tags !== undefined || value.status !== undefined,
      'Provide at least one field to update (name, tags, or status)',
    ),
    output: McpSessionUpdateOutput,
    execute({ conversationId, name, tags, status }, context) {
      context.assertCurrent?.();
      const existing = getSessionMetadata(conversationId);
      if (!existing || existing.hiddenFromSessionList || isAssistantConversation(conversationId)) {
        throw new CapabilityError('NOT_FOUND', `Session not found: ${conversationId}`);
      }
      const nextStatus = status === undefined
        ? undefined
        : status === 'pinned'
          ? SessionStatus.PINNED
          : status === 'archived'
            ? SessionStatus.ARCHIVED
            : SessionStatus.ACTIVE;
      const updated = patchSessionMetadata(conversationId, {
        ...(name !== undefined ? { name } : {}),
        ...(tags !== undefined ? { tags } : {}),
        ...(nextStatus !== undefined ? { status: nextStatus } : {}),
      });
      return {
        ok: true as const,
        session: {
          ...toSummary(updated),
          status: updated.status,
          tags: updated.tags ?? [],
        },
      };
    },
    afterCommit(result) {
      deps.onSessionChanged?.(result.session.conversationId, 'updated');
    },
  }));

  dispatcher.register(defineExternalCapability({
    majorVersion: 1,
    effect: 'external-write',
    recovery: 'manual',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    id: 'xopc.sessions.delete',
    description: mcpSessionTools['xopc.sessions.delete'].description,
    input: z.strictObject({
      conversationId: z.string().trim().min(1).max(200),
    }),
    output: McpSessionDeleteOutput,
    async execute({ conversationId }, context) {
      context.assertCurrent?.();
      if (isAssistantConversation(conversationId)) {
        throw new CapabilityError('FORBIDDEN', 'Personal AI sessions cannot be deleted');
      }
      const existing = getSessionMetadata(conversationId);
      if (!existing) {
        throw new CapabilityError('NOT_FOUND', `Session not found: ${conversationId}`);
      }
      const outcome = deps.deleteSession
        ? await deps.deleteSession(conversationId)
        : { deleted: deleteSessionRecord(conversationId) };
      if (outcome.deleted) {
        deps.onSessionChanged?.(conversationId, 'deleted');
      }
      return {
        ok: true as const,
        deleted: outcome.deleted,
        conversationId,
      };
    },
  }));
}
