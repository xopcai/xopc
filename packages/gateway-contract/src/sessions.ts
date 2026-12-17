import { z } from 'zod';
import { ChatScheduleModeSchema, type ChatScheduleMode } from './chat-schedules.js';
import { transcriptIdSchema } from './conversation-identity.js';
import type { SessionDiscoveryQuery } from './session-identity.js';

export type SessionStatus = 'active' | 'idle' | 'archived' | 'pinned';

export type SessionContextItemKind = 'link' | 'file' | 'note' | 'fact';

export type SessionContextItemCategory =
  | 'pr'
  | 'pr_review'
  | 'issue'
  | 'repo'
  | 'discussion'
  | 'doc'
  | 'design'
  | 'alert'
  | 'env'
  | 'decision'
  | 'code'
  | 'other';

export type ExternalLinkProvider =
  | 'github'
  | 'gitlab'
  | 'slack'
  | 'linear'
  | 'jira'
  | 'notion'
  | 'figma'
  | 'feishu'
  | 'dingtalk'
  | 'google_docs'
  | 'confluence'
  | 'sentry'
  | 'web';

export interface SessionContextItem {
  id: string;
  kind: SessionContextItemKind;
  category: SessionContextItemCategory;
  scope: 'project' | 'session';
  origin: 'pinned' | 'agent' | 'extracted';
  title: string;
  summary?: string;
  subtitle?: string;
  target: string;
  url?: string;
  provider?: ExternalLinkProvider;
  pinned?: boolean;
  mentionedInSession?: boolean;
  updatedAt: number;
}

/** Current associations and the latest explicit references, not a record of what a model has read. */
export interface SessionContextSource {
  kind: 'result' | 'note' | 'task' | 'file' | 'session' | 'browser_tab' | 'workbook' | 'mcp_resource' | 'attachment' | 'browser_page' | 'app_context';
  id: string;
  title?: string;
  unavailable?: boolean;
  fileKind?: 'file' | 'directory';
  origins: Array<{ kind: 'session' | 'task' | 'recent' }>;
}

export interface SessionContextSummary {
  eventSubscriptionsEnabled?: boolean;
  conversationId: string;
  observedAt: string;
  work: {
    project?: { id: string; title: string };
    task?: { id: string; title: string; phase: string };
    delegatedTasks?: Array<{ id: string; title: string; phase: string; runStatus?: string; updatedAt: number;
      latestUpdate?: { kind: string; body: string; createdAt: number } }>;
    delegatedTaskCount?: number;
  };
  sources: SessionContextSource[];
  sourcesHasMore: boolean;
  contextItems?: SessionContextItem[];
  environment?: {
    kind: 'local_checkout' | 'managed_worktree';
    rootPath: string;
    available: boolean;
    branch?: string;
    headSha?: string;
    detached?: boolean;
    repoUrl?: string;
  };
  unavailableSections: Array<'work' | 'sources' | 'environment'>;
}

export interface SessionRoutingMeta {
  agentId?: string;
  source?: string;
  accountId?: string;
  peerKind?: string;
  peerId?: string;
  threadId?: string;
  scopeId?: string;
}

export interface SessionActiveScheduleSummary {
  id: string;
  mode: ChatScheduleMode;
  nextRunAtMs?: number | null;
}

export interface SessionListItem {
  agentId?: string;
  projectId?: string;
  key: string;
  transcriptId?: string;
  name?: string;
  title?: string;
  displayName?: string;
  messageCount: number;
  usage?: SessionAiUsageSummary;
  updatedAt: string;
  sourceChannel?: string;
  status?: SessionStatus;
  routing?: SessionRoutingMeta;
  activeSchedule?: SessionActiveScheduleSummary;
}

export interface SessionMetadata {
  agentId: string;
  key: string;
  name?: string;
  status: SessionStatus;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: string;
  messageCount: number;
  estimatedTokens: number;
  usage?: SessionAiUsageSummary;
  compactedCount: number;
  sourceChannel: string;
  sourceChatId: string;
  projectId?: string;
  routing?: {
    agentId?: string;
  };
  sessionType?: string;
  customData?: Record<string, unknown>;
  parentConversationId?: string;
  transcriptId?: string;
  sessionStartedAt?: string;
  lastInteractionAt?: string;
  activeSchedule?: SessionActiveScheduleSummary;
}

export interface SessionAiUsageSummary {
  calls: number;
  unknownCostCalls: number;
  totalTokens: number;
  knownCostUsd: string;
  costCompleteness: 'complete' | 'partial' | 'unknown';
}

export interface SessionTranscriptSummary {
  id: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  compactionCount: number;
}

export interface SessionAgentReaction {
  conversationId: string;
  transcriptId: string;
  clientMessageId: string;
  entryId: string;
  actorAgentId: string;
  actorName: string;
  runId: string;
  emoji: string;
  createdAtMs: number;
}

export interface SessionMessage {
  transcriptEntryId?: string;
  agentReaction?: SessionAgentReaction;
  role: string;
  content: string | unknown[];
  timestamp?: string | number;
}

export interface SessionDetail extends SessionMetadata {
  agentReactions?: { available: boolean; enabled: boolean };
  messages: SessionMessage[];
  transcriptSummary?: SessionTranscriptSummary;
  transcriptRows?: unknown[];
}

export interface SessionListQuery extends SessionDiscoveryQuery {
  /** Sidebar rows omit detail-page enrichment and can follow a saved layout. */
  sidebarOrder?: 'recent' | 'manual';
  status?: SessionStatus;
  search?: string;
  channel?: string | null;
  projectId?: string;
  unassigned?: boolean;
  updatedAfter?: number;
  includePinned?: boolean;
  includeConversationId?: string;
  rootConversationsOnly?: boolean;
  sessionTypes?: string[];
  sortBy?: string;
  sortOrder?: 'asc' | 'desc' | string;
  limit?: number;
  offset?: number;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export type SessionsListResponse = PaginatedResult<unknown>;

export interface SessionStats {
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

export interface SessionActiveRunPayload {
  active: boolean;
  runId?: string;
}

export interface SessionResponse {
  session: SessionDetail;
}

export interface SessionInitialAgentConfig {
  model?: string;
  thinkingLevel?: string;
  serviceTier?: string;
}

export interface LocalSessionOptions {
  agentId?: string;
  projectId?: string;
  executionMode?: 'local_checkout' | 'managed_worktree';
  baseRef?: string;
  temporary?: boolean;
  initialAgentConfig?: SessionInitialAgentConfig;
}

/** Read-only availability; session creation validates the workspace again. */
export interface ProjectEnvironmentOptions {
  localAvailable: boolean;
  worktreeUnavailableReason?: 'workspace_unavailable' | 'git_commit_required' | 'uncommitted_changes';
}

export interface SessionForkAtTurnRequest {
  lastTurnId: string;
}

export interface SessionForkAtTurnResponse {
  ok: true;
  conversationId: string;
  rowCount: number;
  lastTurnId: string;
  session: SessionDetail;
}

export interface SessionHandoffFromMeta {
  conversationId: string;
  agentId: string;
  agentName?: string;
  name?: string;
  contextPreview?: string;
  createdAt: string;
  selectedCount: number;
  omittedCount: number;
}

export interface SessionHandoffLinkMeta {
  conversationId: string;
  targetAgentId: string;
  targetAgentName?: string;
  createdAt: string;
}

export interface SessionHandoffRequest {
  targetAgentId: string;
  confirmRestrictedContext?: boolean;
  throughTurnId?: string;
}

export interface SessionHandoffResponse {
  ok: true;
  conversationId: string;
  sourceConversationId: string;
  sourceAgentId: string;
  targetAgentId: string;
  selectedCount: number;
  omittedCount: number;
  session: SessionDetail;
}

export interface SessionMetadataPatchRequest {
  name?: string;
  tags?: string[];
  replaceTags?: boolean;
  customData?: Record<string, unknown>;
  projectId?: string | null;
}

export interface SessionActiveRunResponse {
  ok?: boolean;
  payload?: SessionActiveRunPayload;
}

export interface SessionActionResponse {
  ok?: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface SessionRenameResponse extends SessionActionResponse {
  renamed?: boolean;
}

export interface SessionResetResponse extends SessionActionResponse {
  reset?: boolean;
  transcriptId?: string;
  previousTranscriptId?: string;
  session?: unknown;
}

export interface SessionResolveResponse {
  ok: boolean;
  payload?: {
    conversationId: string;
    transcriptId: string;
    session: unknown;
  };
  error?: string;
}

export interface SidebarChatListProject<TProject = unknown> {
  project: TProject;
  sessions: SessionMetadata[];
  sessionTotal: number;
  sessionHasMore: boolean;
}

export interface SidebarTaskChild {
  taskId: string;
  title: string;
  phase: string;
  runStatus?: string;
  activeConversationId?: string;
}

export interface SidebarTaskGroup {
  total: number;
  activeCount: number;
  items: SidebarTaskChild[];
}

export interface SidebarChatListResponse<TProject = unknown> {
  ok: true;
  projects: PaginatedResult<SidebarChatListProject<TProject>>;
  inbox: PaginatedResult<SessionMetadata>;
  pinned: SessionMetadata[];
  layouts: Record<string, { itemIds: string[]; revision: number }>;
  childrenByConversationId: Record<string, SidebarTaskGroup>;
}

export interface SessionMessagePage {
  session: {
    key: string;
    transcriptId?: string;
    messages: SessionMessage[];
    name?: string;
    status?: SessionStatus;
    sourceChannel?: string;
    sourceChatId?: string;
    projectId?: string;
    customData?: Record<string, unknown>;
    routing?: SessionRoutingMeta;
  };
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
    before?: string;
    nextBeforeCursor?: string;
    /** Monotonic sequence of the newest visible row in the active transcript. */
    revision?: number;
  };
}

export interface SessionsPage {
  items: SessionListItem[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export const sessionStatusSchema = z.enum(['active', 'idle', 'archived', 'pinned']);

export const sessionRoutingMetaSchema = z
  .object({
    agentId: z.string().optional(),
    source: z.string().optional(),
    accountId: z.string().optional(),
    peerKind: z.string().optional(),
    peerId: z.string().optional(),
    threadId: z.string().optional(),
    scopeId: z.string().optional(),
  })
  .passthrough();

export const sessionActiveScheduleSummarySchema = z.object({
  id: z.string().min(1),
  mode: ChatScheduleModeSchema,
  nextRunAtMs: z.number().int().positive().nullable().optional(),
});

export const sessionListItemSchema = z
  .object({
    agentId: z.string().optional(),
    projectId: z.string().optional(),
    key: z.string(),
    transcriptId: transcriptIdSchema.optional(),
    name: z.string().optional(),
    title: z.string().optional(),
    displayName: z.string().optional(),
    messageCount: z.number(),
    updatedAt: z.string(),
    sourceChannel: z.string().optional(),
    status: sessionStatusSchema.optional(),
    usage: z.object({
      calls: z.number().int().nonnegative(),
      unknownCostCalls: z.number().int().nonnegative(),
      totalTokens: z.number().int().nonnegative(),
      knownCostUsd: z.string(),
      costCompleteness: z.enum(['complete', 'partial', 'unknown']),
    }).optional(),
    routing: sessionRoutingMetaSchema.optional(),
    activeSchedule: sessionActiveScheduleSummarySchema.optional(),
  })
  .passthrough();

export const sessionsListResponseSchema = z.object({
  items: z.array(z.unknown()),
  total: z.number(),
  limit: z.number(),
  offset: z.number(),
  hasMore: z.boolean(),
});

export const sessionMessageSchema = z
  .object({
    role: z.string(),
    content: z.unknown(),
    timestamp: z.union([z.string(), z.number()]).optional(),
  })
  .passthrough();

export const sessionDetailSchema = z
  .object({
    key: z.string(),
    messages: z.array(sessionMessageSchema),
  })
  .passthrough();

export const sessionResponseSchema = z.object({
  session: sessionDetailSchema,
});

export const sessionMessagePageSchema = z
  .object({
    session: z
      .object({
        key: z.string(),
        transcriptId: transcriptIdSchema.optional(),
        messages: z.array(sessionMessageSchema),
        name: z.string().optional(),
        status: sessionStatusSchema.optional(),
        sourceChannel: z.string().optional(),
        sourceChatId: z.string().optional(),
        projectId: z.string().optional(),
        customData: z.record(z.string(), z.unknown()).optional(),
        routing: sessionRoutingMetaSchema.optional(),
      })
      .passthrough(),
    pagination: z
      .object({
        total: z.number(),
        limit: z.number(),
        offset: z.number(),
        hasMore: z.boolean(),
        before: z.string().optional(),
        nextBeforeCursor: z.string().optional(),
        revision: z.number().int().nonnegative().optional(),
      })
      .passthrough(),
  })
  .passthrough();

export const sessionForkAtTurnResponseSchema = z
  .object({
    ok: z.literal(true),
    conversationId: z.uuid(),
    rowCount: z.number().int().nonnegative(),
    lastTurnId: z.string().min(1),
    session: sessionDetailSchema,
  })
  .passthrough();

export const sessionHandoffRequestSchema = z.strictObject({
  targetAgentId: z.string().trim().min(1).max(120),
  confirmRestrictedContext: z.boolean().optional(),
  throughTurnId: z.string().trim().min(1).max(200).optional(),
});

export const sessionHandoffResponseSchema = z
  .object({
    ok: z.literal(true),
    conversationId: z.uuid(),
    sourceConversationId: z.string().min(1),
    sourceAgentId: z.string().min(1),
    targetAgentId: z.string().min(1),
    selectedCount: z.number().int().nonnegative(),
    omittedCount: z.number().int().nonnegative(),
    session: sessionDetailSchema,
  })
  .passthrough();

export const sessionActiveRunResponseSchema = z
  .object({
    ok: z.boolean().optional(),
    payload: z
      .object({
        active: z.boolean(),
        runId: z.string().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const sessionActionResponseSchema = z
  .object({
    ok: z.boolean().optional(),
    error: z.string().optional(),
  })
  .passthrough();

export const sessionRenameResponseSchema = sessionActionResponseSchema.extend({
  renamed: z.boolean().optional(),
});

export const sessionResetResponseSchema = sessionActionResponseSchema.extend({
  reset: z.boolean().optional(),
  transcriptId: transcriptIdSchema.optional(),
  previousTranscriptId: z.string().optional(),
  session: z.unknown().optional(),
});

export const sessionStatsResponseSchema = z
  .object({
    totalSessions: z.number(),
    activeSessions: z.number(),
    archivedSessions: z.number(),
    pinnedSessions: z.number(),
    totalMessages: z.number(),
    totalTokens: z.number(),
    oldestSession: z.string().optional(),
    newestSession: z.string().optional(),
    byChannel: z.record(z.string(), z.number()),
  })
  .passthrough();

export const sessionResolveResponseSchema = z
  .object({
    ok: z.boolean(),
    payload: z
      .object({
        conversationId: z.uuid(),
        transcriptId: transcriptIdSchema,
        session: z.unknown(),
      })
      .passthrough()
      .optional(),
    error: z.string().optional(),
  })
  .passthrough();

export const sidebarChatListResponseSchema = z
  .object({
    ok: z.literal(true),
    projects: z.object({
      items: z.array(
        z
          .object({
            project: z.unknown(),
            sessions: z.array(z.unknown()),
            sessionTotal: z.number(),
            sessionHasMore: z.boolean(),
          })
          .passthrough(),
      ),
      total: z.number(),
      limit: z.number(),
      offset: z.number(),
      hasMore: z.boolean(),
    }),
    inbox: sessionsListResponseSchema,
    pinned: z.array(z.unknown()).default([]),
    layouts: z.record(z.string(), z.object({
      itemIds: z.array(z.string()),
      revision: z.number().int().nonnegative(),
    })).default({}),
    childrenByConversationId: z.record(z.string(), z.object({
      total: z.number(),
      activeCount: z.number(),
      items: z.array(z.object({
        taskId: z.string(),
        title: z.string(),
        phase: z.string(),
        runStatus: z.string().optional(),
        activeConversationId: z.string().optional(),
      })),
    })).default({}),
  })
  .passthrough();

export function parseSessionsListResponse(raw: unknown): SessionsListResponse {
  return sessionsListResponseSchema.parse(raw);
}

export function tryParseSessionListItem(raw: unknown): SessionListItem | null {
  const parsed = sessionListItemSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function parseSessionResponse(raw: unknown): SessionResponse {
  return sessionResponseSchema.parse(raw) as unknown as SessionResponse;
}

export function parseSessionMessagePage(raw: unknown): SessionMessagePage {
  return sessionMessagePageSchema.parse(raw) as unknown as SessionMessagePage;
}

export function parseSessionForkAtTurnResponse(raw: unknown): SessionForkAtTurnResponse {
  return sessionForkAtTurnResponseSchema.parse(raw) as unknown as SessionForkAtTurnResponse;
}

export function parseSessionHandoffResponse(raw: unknown): SessionHandoffResponse {
  return sessionHandoffResponseSchema.parse(raw) as unknown as SessionHandoffResponse;
}

export function parseSessionActiveRunResponse(raw: unknown): SessionActiveRunResponse {
  return sessionActiveRunResponseSchema.parse(raw) as SessionActiveRunResponse;
}

export function parseSessionActionResponse(raw: unknown): SessionActionResponse {
  return sessionActionResponseSchema.parse(raw) as SessionActionResponse;
}

export function parseSessionRenameResponse(raw: unknown): SessionRenameResponse {
  return sessionRenameResponseSchema.parse(raw) as SessionRenameResponse;
}

export function parseSessionResetResponse(raw: unknown): SessionResetResponse {
  return sessionResetResponseSchema.parse(raw) as SessionResetResponse;
}

export function parseSessionStatsResponse(raw: unknown): SessionStats {
  return sessionStatsResponseSchema.parse(raw) as SessionStats;
}

export function parseSessionResolveResponse(raw: unknown): SessionResolveResponse {
  return sessionResolveResponseSchema.parse(raw) as SessionResolveResponse;
}

export function parseSidebarChatListResponse(raw: unknown): SidebarChatListResponse {
  return sidebarChatListResponseSchema.parse(raw) as unknown as SidebarChatListResponse;
}

export function normalizeSessionActiveRunResponse(raw: unknown): SessionActiveRunPayload {
  const data = parseSessionActiveRunResponse(raw);
  const payload = data.payload;
  const runId = typeof payload?.runId === 'string' ? payload.runId.trim() : '';
  if (!payload?.active || !runId) return { active: false };
  return { active: true, runId };
}

export function buildSessionListQueryString(query?: SessionListQuery): string {
  const params = new URLSearchParams();
  if (!query) return '';
  if (query.status) params.set('status', query.status);
  if (query.search) params.set('search', query.search);
  if (query.channel) params.set('channel', query.channel);
  if (query.sources?.length) params.set('sources', query.sources.join(','));
  if (query.purposes?.length) params.set('purposes', query.purposes.join(','));
  if (query.activity) params.set('activity', query.activity);
  if (query.excludeAutomationRuns) params.set('excludeAutomationRuns', 'true');
  if (query.agentId) params.set('agentId', query.agentId);
  if (query.excludeArchived) params.set('excludeArchived', 'true');
  if (query.projectId) params.set('projectId', query.projectId);
  if (query.unassigned) params.set('unassigned', 'true');
  if (query.updatedAfter != null) params.set('updatedAfter', String(query.updatedAfter));
  if (query.includePinned) params.set('includePinned', 'true');
  if (query.includeConversationId) params.set('includeConversationId', query.includeConversationId);
  if (query.sidebarOrder) params.set('sidebarOrder', query.sidebarOrder);
  if (query.rootConversationsOnly) params.set('rootConversationsOnly', 'true');
  if (query.sessionTypes?.length) params.set('types', query.sessionTypes.join(','));
  if (query.sortBy) params.set('sortBy', query.sortBy);
  if (query.sortOrder) params.set('sortOrder', query.sortOrder);
  if (query.limit != null) params.set('limit', String(query.limit));
  if (query.offset != null) params.set('offset', String(query.offset));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function buildSessionListPath(query?: SessionListQuery): string {
  return `/api/sessions${buildSessionListQueryString(query)}`;
}

export function buildSessionDetailPath(
  key: string,
  options?: { includeTranscript?: boolean; includeTranscriptRows?: boolean; limit?: number },
): string {
  const includeParts: string[] = [];
  if (options?.includeTranscript) includeParts.push('transcript');
  if (options?.includeTranscriptRows) includeParts.push('transcriptRows');
  const params = [];
  if (includeParts.length) params.push(`include=${includeParts.join(',')}`);
  if (options?.limit !== undefined) params.push(`limit=${options.limit}`);
  return `/api/sessions/${encodeURIComponent(key)}${params.length ? `?${params.join('&')}` : ''}`;
}

export function buildSessionForkAtTurnPath(key: string): string {
  return `/api/sessions/${encodeURIComponent(key)}/fork-at-turn`;
}

export function buildSessionHandoffPath(key: string): string {
  return `/api/sessions/${encodeURIComponent(key)}/handoff`;
}

export function buildSessionHistoryPath(
  key: string,
  options?: { limit?: number; offset?: number; before?: string | null; alignTail?: 'user' },
): string {
  const params = new URLSearchParams();
  params.set('limit', String(options?.limit ?? 50));
  const before = options?.before?.trim();
  if (before) {
    params.set('before', before);
  } else if (options?.offset != null) {
    params.set('offset', String(options.offset));
  }
  if (options?.alignTail === 'user' && !before && (options.offset == null || options.offset === 0)) {
    params.set('alignTail', 'user');
  }
  return `/api/sessions/${encodeURIComponent(key)}/history?${params.toString()}`;
}

export function buildSessionRunPath(key: string): string {
  return `/api/sessions/${encodeURIComponent(key)}/run`;
}

export function buildSessionStatsPath(): string {
  return '/api/sessions/stats';
}

export function buildSessionResolvePath(query?: { transcriptId?: string; conversationId?: string }): string {
  const params = new URLSearchParams();
  if (query?.transcriptId) params.set('transcriptId', query.transcriptId);
  if (query?.conversationId) params.set('conversationId', query.conversationId);
  const qs = params.toString();
  return `/api/sessions/resolve${qs ? `?${qs}` : ''}`;
}

export function buildSidebarChatListPath(query?: {
  projectLimit?: number;
  projectOffset?: number;
  sessionPreviewLimit?: number;
  inboxLimit?: number;
  inboxOffset?: number;
  staleDays?: number;
  includeConversationId?: string;
}): string {
  const params = new URLSearchParams();
  if (query?.projectLimit != null) params.set('projectLimit', String(query.projectLimit));
  if (query?.projectOffset != null) params.set('projectOffset', String(query.projectOffset));
  if (query?.sessionPreviewLimit != null) params.set('sessionPreviewLimit', String(query.sessionPreviewLimit));
  if (query?.inboxLimit != null) params.set('inboxLimit', String(query.inboxLimit));
  if (query?.inboxOffset != null) params.set('inboxOffset', String(query.inboxOffset));
  if (query?.staleDays != null) params.set('staleDays', String(query.staleDays));
  if (query?.includeConversationId) params.set('includeConversationId', query.includeConversationId);
  const qs = params.toString();
  return `/api/sidebar/chat-list${qs ? `?${qs}` : ''}`;
}

export function buildSidebarLayoutPath(containerId: string): string {
  return `/api/sidebar/layouts/${encodeURIComponent(containerId)}`;
}

export function buildSessionActionPath(
  key: string,
  action: 'delete' | 'archive' | 'unarchive' | 'pin' | 'unpin' | 'rename' | 'reset',
): string {
  const encoded = encodeURIComponent(key);
  if (action === 'delete') return `/api/sessions/${encoded}`;
  return `/api/sessions/${encoded}/${action}`;
}

export function buildSessionAgentConfigPath(key: string): string {
  return `/api/sessions/${encodeURIComponent(key)}/agent-config`;
}

export function sessionListDedupeKey(query?: SessionListQuery): string {
  if (!query) return 'default';
  return JSON.stringify({
    status: query.status,
    search: query.search,
    channel: query.channel,
    sources: query.sources,
    purposes: query.purposes,
    activity: query.activity,
    excludeAutomationRuns: query.excludeAutomationRuns,
    agentId: query.agentId,
    excludeArchived: query.excludeArchived,
    projectId: query.projectId,
    unassigned: query.unassigned,
    updatedAfter: query.updatedAfter,
    includePinned: query.includePinned,
    includeConversationId: query.includeConversationId,
    rootConversationsOnly: query.rootConversationsOnly,
    sidebarOrder: query.sidebarOrder,
    sessionTypes: query.sessionTypes,
    sortBy: query.sortBy,
    sortOrder: query.sortOrder,
    limit: query.limit,
    offset: query.offset,
  });
}
