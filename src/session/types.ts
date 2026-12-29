// Session management types

import type { CompactionAudit } from './compaction-types.js';
import type { SessionActiveScheduleSummary, SessionDiscoveryQuery } from '@xopcai/gateway-contract';
import type { TranscriptStoredRow } from './session-context-for-llm.js';

export interface Message {
  turnId?: string;
  startsNewBubble?: boolean;
  role: 'system' | 'user' | 'assistant' | 'tool' | 'toolResult';
  /** Plain string or structured content blocks (tool calls, multimodal). */
  content: string | unknown[];
  timestamp?: string;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: {
      name: string;
      arguments: string;
    };
  }>;
  tool_call_id$?: string;
  toolName?: string;
  isError?: boolean;
  details?: unknown;
  nestedCalls?: import('@earendil-works/pi-ai').ToolResultMessage['nestedCalls'];
  durationMs?: number;
  name?: string;
  /** Token usage from the LLM response (assistant messages only). */
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    totalTokens?: number;
  };
  /** Inbound attachment metadata (no base64). */
  media?: Array<{
    id: string;
    bucket: string;
    type: string;
    mimeType: string;
    name: string;
    size: number;
    uri: string;
    path: string;
  }>;
  metadata?: unknown;
}

/** Session status enum */
export enum SessionStatus {
  ACTIVE = 'active',
  IDLE = 'idle',
  ARCHIVED = 'archived',
  PINNED = 'pinned',
}

/** Session routing metadata */
export interface SessionRoutingMeta {
  agentId: string;
  source: string;
  accountId: string;
  peerKind: string;
  peerId: string;
  threadId?: string;
  scopeId?: string;
  mainConversationId?: string;
  lastRoutePolicy?: 'main' | 'session';
}

/** Session-level statistics (per session) */
export interface SessionStats {
  messageCount: number;
  tokenCount: number;
  turnCount?: number;
  lastTurnAt?: number;
}

/** Global session statistics (aggregate) */
export interface GlobalSessionStats {
  totalSessions: number;
  activeSessions: number;
  archivedSessions: number;
  pinnedSessions: number;
  totalMessages: number;
  totalTokens: number;
  oldestSession?: string;
  newestSession?: string;
  byChannel: Record<string, number>;
}

export type SessionType = 'subagent' | 'chat' | 'cron' | 'heartbeat';

/** Session metadata (stored in index) */
export interface SessionMetadata {
  key: string;
  agentId: string;
  name?: string;
  status: SessionStatus;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: string;
  messageCount: number;
  estimatedTokens: number;
  compactedCount: number;
  lastFlushedAt?: string;
  flushCount?: number;
  sourceChannel: string;
  sourceChatId: string;
  customData?: Record<string, unknown>;
  /** Optional project grouping for sessions, Tasks, and related context. */
  projectId?: string;
  /** Routing metadata */
  routing?: SessionRoutingMeta;
  /** Session statistics */
  stats?: SessionStats;
  /**
   * High-level origin for filtering/UI (e.g. `cron`, `heartbeat`, `webchat`).
   * Distinct from `sourceChannel` (routing namespace).
   */
  sessionType: SessionType;
  hiddenFromSessionList?: boolean;
  parentConversationId?: string;
  /** Active OpenClaw-style session instance id. Rotates on reset while `key` stays stable. */
  transcriptId?: string;
  /** Workspace/cwd recorded for the active transcript. */
  cwd?: string;
  /** First activity time for this session row (ISO), from transcript header when available. */
  sessionStartedAt?: string;
  /** Last transcript write / interaction (ISO), updated on each persist. */
  lastInteractionAt?: string;
  /** Active recurring follow-up schedule attached to this session, if any. */
  activeSchedule?: SessionActiveScheduleSummary;
}

/** Summary of wrapped transcript (no duplicate message bodies). */
export interface SessionTranscriptSummary {
  id: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  compactionCount: number;
}

/** Session detail (metadata + messages) */
export interface SessionDetail extends SessionMetadata {
  agentReactions?: { available: boolean; enabled: boolean };
  messages: Message[];
  /** Present when loaded with `includeTranscriptSummary` (gateway `?include=transcript`). */
  transcriptSummary?: SessionTranscriptSummary;
  /** Present when loaded with `include=transcriptRows` (full on-disk rows, LLM + `kind: 'context'`). */
  transcriptRows?: TranscriptStoredRow[];
}

/** Session list query parameters */
export interface SessionListQuery extends SessionDiscoveryQuery {
  rootConversationsOnly?: boolean;
  status?: SessionStatus | SessionStatus[];
  /** Single `sourceChannel`, or comma-separated list (e.g. `telegram,weixin`). */
  channel?: string;
  tags?: string[];
  search?: string;
  sessionTypes?: SessionType[];
  includeHidden?: boolean;
  /** Include the personal agent (Ada) conversation even when hidden from the sidebar session list. */
  includePersonalAgent?: boolean;
  projectId?: string;
  unassigned?: boolean;
  updatedAfter?: number;
  updatedBefore?: number;
  includePinned?: boolean;
  excludePinned?: boolean;
  includeConversationId?: string;
  sortBy?: 'updatedAt' | 'createdAt' | 'messageCount' | 'lastAccessedAt';
  sortOrder?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
  /** Apply a saved sidebar layout to the newest candidates before paging. */
  sidebarContainerId?: string;
  /** Skip the `COUNT(*)` query and determine `hasMore` via `LIMIT + 1`. */
  skipTotal?: boolean;
}

/** Paginated result */
export interface PaginatedResult<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

/** Export format */
export type ExportFormat = 'json' | 'markdown';

/** Session export data */
export interface SessionExport {
  version: string;
  exportedAt: string;
  metadata: SessionMetadata;
  messages: Message[];
  /** Full on-disk rows (LLM + `kind: 'context'`) for audit / round-trip. */
  transcriptRows: TranscriptStoredRow[];
}

/** Append-only context boundary produced by compaction. */
export interface CompactionBoundarySummary {
  id: string;
  seq: number;
  createdAt: string;
  messageCount: number;
  tokensBefore: number;
  tokensAfter: number;
  summaryPreview: string;
  audit: CompactionAudit;
}
