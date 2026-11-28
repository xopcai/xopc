import { patchChatModelConfig } from './chat-model-config.js';

import { createHash } from 'node:crypto';
import type { Hono } from 'hono';
import { compress } from 'hono/compress';
import { SessionDiscoveryQuerySchema } from '@xopcai/gateway-contract';

import { getSessionContextSummary } from '../../session-context-summary.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';

import type { AuthenticatedRouteDeps } from './deps.js';
import { createGatewayRouteLogger, logRouteError } from '../lib/route-logger.js';
import {
  findToolCallDetailInMessages,
  findToolCallDetailInTranscriptRows,
  messagesToClientHistory,
  stripToolDetailsFromClientHistory,
  type ClientHistoryMessage,
} from '../../../session/client-history.js';
import { activeExternalTurnReplacements } from '../../../storage/sqlite/session-turn-replace-repository.js';
import { readAgentReactions } from '../../../storage/sqlite/agent-reaction-repository.js';
import { getPersonalAgentByConversation, isPersonalConversation, resolveMessageReactionsEnabled } from '../../../personal-agent/repository.js';
import { SessionStatus, type SessionType } from '../../../session/types.js';
import { deleteMediaUrisNoLongerReferenced } from '../../../media/session-references.js';
import { respondStartupUnavailable } from '../lib/startup-unavailable.js';
import type { StartupUnavailableGatewayMethod } from '../../startup-readiness.js';
import { evictEmbeddedSessionRunner } from '../../../agent/embedded/session-runner.js';
import {
  compactExternalSession,
  getExternalAgentDriver,
  getExternalConversationAgent,
  getSessionTurnCheckpointDiff,
  hasActiveExternalTurn,
  hasExternalSessionBinding,
  restoreSessionTurnCheckpoint,
  rollbackExternalSession,
} from '../../../agent/external/index.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import { computeTranscriptUserRoundDeleteRange } from '../../../session/user-round-delete.js';
import {
  isRuntimeOnlyTranscriptMessage,
  isTranscriptCompactionEntry,
} from '../../../session/session-context-for-llm.js';
import { loadTranscriptRowsForSession } from '../../../storage/sqlite/transcript-repository.js';
import { SessionEnvironmentService } from '../../../execution-environments/session-environment-service.js';
import type { Project } from '../../../projects/types.js';
import { deleteBrowserTabBinding } from '../../../storage/sqlite/browser-tab-binding-repository.js';
import {
  getSidebarLayout,
  replaceSidebarLayout,
  SidebarLayoutConflictError,
  sortBySidebarLayout,
} from '../../../storage/sqlite/sidebar-layout-repository.js';
import { summarizeAiUsageByConversations } from '../../../storage/sqlite/ai-usage-repository.js';
import { listSidebarTaskGroups } from '../../../tasks/task-sidebar-hierarchy.js';

const log = createGatewayRouteLogger('Sessions');

type SessionsStartupMethod = StartupUnavailableGatewayMethod;

const SESSION_TYPES = new Set<SessionType>(['chat', 'cron', 'heartbeat']);
const DEFAULT_SIDEBAR_STALE_DAYS = 60;

function isSessionType(value: string): value is SessionType {
  return SESSION_TYPES.has(value as SessionType);
}

function ensureGatewayReadyForSessions(
  c: Parameters<typeof respondStartupUnavailable>[0],
  service: AuthenticatedRouteDeps['service'],
  method: SessionsStartupMethod,
): Response | null {
  if (service.isGatewayReady()) {
    return null;
  }
  return respondStartupUnavailable(c, method);
}

function parsePositiveInt(value: string | undefined, fallback: number, max: number): number {
  const parsed = value ? Number.parseInt(value, 10) : fallback;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(1, parsed));
}

function parseOffset(value: string | undefined): number {
  const parsed = value ? Number.parseInt(value, 10) : 0;
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function parseIfNoneMatchTags(header: string): string[] {
  const tags: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === ',' && !inQuotes) {
      const trimmed = current.trim();
      if (trimmed) tags.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }
  const trailing = current.trim();
  if (trailing) tags.push(trailing);
  return tags;
}

function matchesIfNoneMatch(header: string | undefined, currentEtag: string): boolean {
  if (!header) return false;
  const normalizedTarget = currentEtag.replace(/^W\//, '');
  for (const tag of parseIfNoneMatchTags(header)) {
    if (tag === '*') return true;
    if (tag.replace(/^W\//, '') === normalizedTarget) return true;
  }
  return false;
}

function listAllSidebarProjects(
  service: AuthenticatedRouteDeps['service'],
  options: { updatedAfter?: number; includePinned?: boolean; includeConversationId?: string } = {},
): Project[] {
  const items: Project[] = [];
  let offset = 0;
  while (true) {
    const page = service.projects.listWithSidebarSessions({
      status: 'active',
      limit: 50,
      offset,
      ...options,
    });
    items.push(...page.items);
    if (!page.hasMore || page.items.length === 0) return items;
    offset += page.items.length;
  }
}

function isHistoryCursor(value: string): boolean {
  if (!/^(0|[1-9]\d*)$/.test(value)) return false;
  return Number.isSafeInteger(Number(value));
}

export function registerSessionsRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;
  const environments = new SessionEnvironmentService();
  const sessionCompress = compress();
  authenticated.use('/api/sessions/:key/messages', sessionCompress);
  authenticated.use('/api/sessions/:key/history', sessionCompress);
  authenticated.use('/api/sessions/:key/tool-calls/:toolCallId', sessionCompress);

  // ========== Session REST API (/api/sessions) ==========

  authenticated.get('/api/sessions/:key/context-summary', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    c.header('Cache-Control', 'no-store');
    const summary = await getSessionContextSummary(service.currentConfig, c.req.param('key'), getGatewayPrincipal(c).scopes);
    return summary ? c.json({ summary }) : c.json({ error: 'Session not found' }, 404);
  });

  authenticated.get('/api/session-runs', (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    return c.json({ ok: true, payload: { runs: service.sessions.listActiveRuns() } });
  });

  authenticated.get('/api/runtime/quit-impact', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, payload: await service.sessions.getQuitImpact() });
  });

  authenticated.get('/api/sidebar/chat-list', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) {
      return blocked;
    }

    const projectLimit = parsePositiveInt(c.req.query('projectLimit'), 12, 50);
    const projectOffset = parseOffset(c.req.query('projectOffset'));
    const sessionPreviewLimit = parsePositiveInt(c.req.query('sessionPreviewLimit'), 5, 20);
    const inboxLimit = parsePositiveInt(c.req.query('inboxLimit'), 20, 100);
    const inboxOffset = parseOffset(c.req.query('inboxOffset'));
    const staleDays = parsePositiveInt(c.req.query('staleDays'), DEFAULT_SIDEBAR_STALE_DAYS, 3650);
    const updatedAfter = Date.now() - staleDays * 24 * 60 * 60 * 1000;
    const includeConversationId = c.req.query('includeConversationId')?.trim() || undefined;

    const allProjectItems = listAllSidebarProjects(service, {
      updatedAfter,
      includePinned: true,
      includeConversationId,
    });
    const projectLayout = getSidebarLayout('projects');
    const orderedProjects = sortBySidebarLayout(allProjectItems, projectLayout, (project) => project.id);
    const projects = {
      items: orderedProjects.slice(projectOffset, projectOffset + projectLimit),
      total: orderedProjects.length,
      limit: projectLimit,
      offset: projectOffset,
      hasMore: projectOffset + projectLimit < orderedProjects.length,
    };
    const projectItems = await Promise.all(
      projects.items.map(async (project) => {
        const sessionLayout = getSidebarLayout(`project:${project.id}`);
        const allSessions = await service.sessions.listSessions({
          projectId: project.id,
          limit: 5000,
          offset: 0,
          updatedAfter,
          includePinned: true,
          includeConversationId,
          rootConversationsOnly: true,
          excludeAutomationRuns: true,
          sortBy: 'updatedAt',
          sortOrder: 'desc',
        });
        const orderedSessions = sortBySidebarLayout(allSessions.items, sessionLayout, (session) => session.key);
        const sessions = orderedSessions.slice(0, sessionPreviewLimit);
        return {
          project,
          sessions,
          sessionTotal: allSessions.total,
          sessionHasMore: sessionPreviewLimit < allSessions.total,
        };
      }),
    );
    const inboxLayout = getSidebarLayout('inbox');
    const allInbox = await service.sessions.listSessions({
      unassigned: true,
      limit: 5000,
      offset: 0,
      updatedAfter,
      includePinned: true,
      includeConversationId,
      rootConversationsOnly: true,
      excludeAutomationRuns: true,
      sortBy: 'updatedAt',
      sortOrder: 'desc',
    });
    const orderedInbox = sortBySidebarLayout(allInbox.items, inboxLayout, (session) => session.key);
    const inbox = {
      ...allInbox,
      items: orderedInbox.slice(inboxOffset, inboxOffset + inboxLimit),
      limit: inboxLimit,
      offset: inboxOffset,
      hasMore: inboxOffset + inboxLimit < allInbox.total,
    };
    const pinnedLayout = getSidebarLayout('pinned');
    const pinnedResult = await service.sessions.listSessions({
      status: SessionStatus.PINNED,
      limit: 5000,
      offset: 0,
      updatedAfter,
      includePinned: true,
      includeConversationId,
      rootConversationsOnly: true,
      excludeAutomationRuns: true,
      sortBy: 'updatedAt',
      sortOrder: 'desc',
    });
    const pinned = sortBySidebarLayout(pinnedResult.items, pinnedLayout, (session) => session.key);
    const layouts = Object.fromEntries([
      projectLayout,
      inboxLayout,
      pinnedLayout,
      ...projects.items.map((project) => getSidebarLayout(`project:${project.id}`)),
    ].map((layout) => [layout.containerId, { itemIds: layout.itemIds, revision: layout.revision }]));

    const parentIds = [
      ...projectItems.flatMap((entry) => entry.sessions.map((session) => session.key)),
      ...inbox.items.map((session) => session.key),
      ...pinned.map((session) => session.key),
    ];
    return c.json({
      ok: true,
      projects: {
        items: projectItems,
        total: projects.total,
        limit: projects.limit,
        offset: projects.offset,
        hasMore: projects.hasMore,
      },
      inbox,
      pinned,
      layouts,
      childrenByConversationId: listSidebarTaskGroups(parentIds),
    });
  });

  authenticated.put('/api/sidebar/layouts/:containerId', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) return blocked;
    const containerId = decodeURIComponent(c.req.param('containerId'));
    if (containerId !== 'projects' && containerId !== 'pinned' && containerId !== 'inbox' && !containerId.startsWith('project:')) {
      return c.json({ ok: false, error: 'Invalid sidebar container' }, 400);
    }
    const body = await c.req.json().catch(() => ({})) as { itemIds?: unknown; expectedRevision?: unknown };
    if (!Array.isArray(body.itemIds) || body.itemIds.length > 5000 || body.itemIds.some((id) => typeof id !== 'string' || !id.trim())) {
      return c.json({ ok: false, error: 'itemIds must be an array of non-empty strings' }, 400);
    }
    if (!Number.isInteger(body.expectedRevision) || (body.expectedRevision as number) < 0) {
      return c.json({ ok: false, error: 'expectedRevision must be a non-negative integer' }, 400);
    }
    const itemIds = [...new Set(body.itemIds as string[])];
    if (itemIds.length !== body.itemIds.length) {
      return c.json({ ok: false, error: 'itemIds must be unique' }, 400);
    }

    let completeItemIds: string[] = itemIds;
    if (containerId === 'projects') {
      if (itemIds.some((id) => !service.projects.get(id))) {
        return c.json({ ok: false, error: 'Project not found' }, 404);
      }
      const allIds = listAllSidebarProjects(service).map((project) => project.id);
      completeItemIds = [...itemIds, ...allIds.filter((id) => !itemIds.includes(id))];
    } else {
      const projectId = containerId.startsWith('project:') ? containerId.slice('project:'.length) : undefined;
      if (projectId && !service.projects.get(projectId)) {
        return c.json({ ok: false, error: 'Project not found' }, 404);
      }
      const sessions = await Promise.all(itemIds.map((id) => service.sessions.getSession(id)));
      const invalid = sessions.some((session) => {
        if (!session || session.status === 'archived') return true;
        if (containerId === 'pinned') return session.status !== 'pinned';
        if (session.status === 'pinned') return true;
        if (containerId === 'inbox') return Boolean(session.projectId);
        return session.projectId !== projectId;
      });
      if (invalid) return c.json({ ok: false, error: 'Sidebar item does not belong to the container' }, 409);
      const all = await service.sessions.listSessions({
        ...(containerId === 'pinned'
          ? { status: SessionStatus.PINNED }
          : containerId === 'inbox'
            ? { unassigned: true, excludeArchived: true }
            : { projectId, excludeArchived: true }),
        limit: 5000,
        offset: 0,
        sortBy: 'updatedAt',
        sortOrder: 'desc',
      });
      const eligibleIds = all.items
        .filter((session) => containerId === 'pinned' || session.status !== SessionStatus.PINNED)
        .map((session) => session.key);
      completeItemIds = [...itemIds, ...eligibleIds.filter((id) => !itemIds.includes(id))];
    }

    try {
      const layout = replaceSidebarLayout(containerId, completeItemIds, body.expectedRevision as number);
      return c.json({ ok: true, layout });
    } catch (error) {
      if (error instanceof SidebarLayoutConflictError) {
        return c.json({ ok: false, error: error.message, layout: error.current }, 409);
      }
      throw error;
    }
  });


  // GET /api/sessions - List sessions
  authenticated.get('/api/sessions', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) {
      return blocked;
    }
    const query = c.req.query();
    const discovery = SessionDiscoveryQuerySchema.safeParse({
      sources: query.sources?.split(','),
      purposes: query.purposes?.split(','),
      activity: query.activity,
      excludeAutomationRuns: query.excludeAutomationRuns === 'true',
      agentId: query.agentId,
      excludeArchived: query.excludeArchived === 'true',
    });
    if (!discovery.success) return c.json({ error: 'Invalid session filters' }, 400);
    if (query.updatedAfter && !Number.isFinite(Number(query.updatedAfter))) {
      return c.json({ error: 'Invalid session time filter' }, 400);
    }
    const sessionTypes = query.types
      ?.split(',')
      .map((value) => value.trim())
      .filter(isSessionType);
    const result = await service.sessions.listSessions({
      ...discovery.data,
      status: query.status as any,
      search: query.search,
      channel: query.channel,
      sessionTypes: sessionTypes?.length ? sessionTypes : undefined,
      includeHidden: query.includeHidden === 'true',
      projectId: query.projectId,
      unassigned: query.unassigned === 'true',
      updatedAfter: query.updatedAfter ? parseInt(query.updatedAfter) : undefined,
      includePinned: query.includePinned === 'true',
      includeConversationId: query.includeConversationId,
      rootConversationsOnly: query.rootConversationsOnly === 'true',
      limit: query.limit ? parseInt(query.limit) : undefined,
      offset: query.offset ? parseInt(query.offset) : undefined,
    });
    const usageByConversation = summarizeAiUsageByConversations(result.items.map((item) => item.key));
    return c.json({
      ...result,
      ...(query.rootConversationsOnly === 'true'
        ? { childrenByConversationId: listSidebarTaskGroups(result.items.map((item) => item.key)) }
        : {}),
      items: result.items.map((item) => ({
        ...item,
        usage: usageByConversation.get(item.key) ?? {
          calls: 0,
          unknownCostCalls: 0,
          totalTokens: 0,
          knownCostUsd: '0',
          costCompleteness: 'unknown' as const,
        },
      })),
    });
  });

  // GET /api/sessions/stats - Get session stats (must be before /:key)
  authenticated.get('/api/sessions/stats', async (c) => {
    const result = await service.sessions.stats();
    return c.json(result);
  });

  // GET /api/sessions/chat-ids - Get unique chat IDs from sessions (must be before /:key)
  authenticated.get('/api/sessions/chat-ids', async (c) => {
    const channel = c.req.query('channel');
    const chatIds = await service.sessions.chatIds(channel || undefined);
    return c.json({ ok: true, payload: { chatIds } });
  });

  // GET /api/sessions/resolve?transcriptId=... - Find the conversation owning an active transcript.
  authenticated.get('/api/sessions/resolve', async (c) => {
    const result = await service.sessions.resolveSession({
      transcriptId: c.req.query('transcriptId'),
      conversationId: c.req.query('conversationId'),
    });
    if (!result) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    return c.json({ ok: true, payload: result });
  });

  // POST /api/sessions/resolve - Resolve by JSON body (`transcriptId` or `conversationId`).
  authenticated.post('/api/sessions/resolve', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const result = await service.sessions.resolveSession({
      transcriptId: typeof body.transcriptId === 'string' ? body.transcriptId : undefined,
      conversationId: typeof body.conversationId === 'string' ? body.conversationId : undefined,
    });
    if (!result) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    return c.json({ ok: true, payload: result });
  });

  // GET /api/sessions/:key/run — read-only active webchat agent run (for UI resume)
  authenticated.get('/api/sessions/:key/run', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.run');
    if (blocked) {
      return blocked;
    }
    const key = c.req.param('key');
    const session = await service.sessions.getSession(key);
    if (!session) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    return c.json({ ok: true, payload: service.sessions.getActiveRun(key) });
  });

  // GET /api/sessions/:key/agent-config — resolved session agent settings (thinking, etc.)
  authenticated.get('/api/sessions/:key/agent-config', async (c) => {
    const key = c.req.param('key');
    const session = await service.sessionIndexInstance.getSessionMetadata(key);
    if (!session) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Session not found' } }, 404);
    }
    const payload = await service.sessions.getFixedAgentConfig(key);
    return c.json({ ok: true, payload: { ...payload, transcriptId: session.transcriptId } });
  });

  authenticated.patch('/api/sessions/:key/agent-config', async (c) => {
    const key = c.req.param('key');
    const body = await c.req.json().catch(() => ({}));
    return patchChatModelConfig(c, service, key, body);
  });

  // GET /api/sessions/:key/messages — flattened transcript for TUI / clients
  authenticated.get('/api/sessions/:key/messages', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.messages');
    if (blocked) {
      return blocked;
    }
    const key = c.req.param('key');
    const limitRaw = c.req.query('limit');
    const parsedLimit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
    const limit =
      parsedLimit !== undefined && Number.isFinite(parsedLimit)
        ? Math.min(500, Math.max(1, parsedLimit))
        : undefined;

    const beforeRaw = c.req.query('before');
    const before = beforeRaw?.trim();
    if (beforeRaw !== undefined && (!before || !isHistoryCursor(before))) {
      return c.json({ ok: false, error: 'Invalid session history cursor' }, 400);
    }
    const offsetRaw = c.req.query('offset');
    const parsedOffset = offsetRaw ? Number.parseInt(offsetRaw, 10) : 0;
    const offset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;

    const result = await service.sessions.getMessagePage(key, {
      limit,
      offset,
      ...(before ? { before } : {}),
    });
    if (!result) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }

    const includeToolDetailsRaw = c.req.query('includeToolDetails');
    const includeToolDetails = includeToolDetailsRaw === '1' || includeToolDetailsRaw === 'true';
    const messages = messagesToClientHistory(result.session.messages, { limit, includeToolDetails });
    const responseBody = {
      ok: true,
      payload: {
        messages,
        ...(result.session.transcriptId ? { transcriptId: result.session.transcriptId } : {}),
      },
      pagination: result.pagination,
    };
    const revision = result.pagination.revision ?? result.pagination.total;
    const contentHash = createHash('sha256').update(JSON.stringify(responseBody)).digest('base64url');
    const etag = `"messages:${result.session.transcriptId ?? key}:${revision}:${includeToolDetails ? 'details' : 'stripped'}:${before ?? offset}:${limit ?? 'all'}:${contentHash}"`;
    c.header('ETag', etag);
    if (matchesIfNoneMatch(c.req.header('If-None-Match'), etag)) return c.body(null, 304);
    return c.json(responseBody);
  });

  // GET /api/sessions/:key/execution-detail — public steps for one assistant turn.
  authenticated.get('/api/sessions/:key/execution-detail', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.history');
    if (blocked) return blocked;
    const turnId = c.req.query('turnId')?.trim();
    if (!turnId || turnId.length > 256) return c.json({ error: 'Invalid turn id' }, 400);
    c.header('Cache-Control', 'no-store');
    const detail = await service.sessions.getExecutionDetail(c.req.param('key'), turnId);
    return detail ? c.json({ detail }) : c.json({ error: 'Execution detail not found' }, 404);
  });

  // GET /api/sessions/:key/tool-calls/:toolCallId — lazy detail for one tool call.
  authenticated.get('/api/sessions/:key/tool-calls/:toolCallId', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.history');
    if (blocked) return blocked;
    const key = c.req.param('key')?.trim();
    const toolCallId = c.req.param('toolCallId')?.trim();
    if (!key || !toolCallId || toolCallId.length > 256) {
      return c.json({ error: 'Invalid tool call id' }, 400);
    }

    const sessionMeta = service.sessions.getSessionMetadata
      ? await service.sessions.getSessionMetadata(key)
      : await service.sessions.getSession?.(key);
    if (!sessionMeta) {
      return c.json({ error: 'Session not found' }, 404);
    }

    let detail = null;
    const sessionWithRows = sessionMeta as { transcriptRows?: unknown[]; messages?: unknown[] };
    if (Array.isArray(sessionWithRows.transcriptRows)) {
      detail = findToolCallDetailInTranscriptRows(sessionWithRows.transcriptRows as never, toolCallId);
    } else {
      try {
        const rows = loadTranscriptRowsForSession(key);
        if (rows.length > 0) {
          detail = findToolCallDetailInTranscriptRows(rows, toolCallId);
        }
      } catch {
        // Fallback for minimal unit mocks without an initialized SQLite handle.
      }
      if (!detail) {
        const fullSession = await service.sessions.getSession?.(key, { includeTranscriptRows: true });
        if (Array.isArray(fullSession?.transcriptRows)) {
          detail = findToolCallDetailInTranscriptRows(fullSession.transcriptRows as never, toolCallId);
        } else if (Array.isArray(fullSession?.messages)) {
          detail = findToolCallDetailInMessages(fullSession.messages as never, toolCallId);
        } else if (Array.isArray(sessionWithRows.messages)) {
          detail = findToolCallDetailInMessages(sessionWithRows.messages as never, toolCallId);
        }
      }
    }

    if (!detail) {
      return c.json({ error: 'Tool call not found' }, 404);
    }

    c.header('Cache-Control', 'no-store');
    return c.json(detail);
  });

  // GET /api/sessions/:key/history — UI chat history page from the newest tail.
  authenticated.get('/api/sessions/:key/history', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.history');
    if (blocked) {
      return blocked;
    }
    const key = c.req.param('key');
    const compact = c.req.query('view') === 'compact';
    const includeToolDetailsRaw = c.req.query('includeToolDetails');
    const includeToolDetails = includeToolDetailsRaw === '1' || includeToolDetailsRaw === 'true';
    const offsetRaw = c.req.query('offset');
    const limitRaw = c.req.query('limit');
    const beforeRaw = c.req.query('before');
    const before = beforeRaw?.trim();
    if (beforeRaw !== undefined && (!before || !isHistoryCursor(before))) {
      return c.json({ error: 'Invalid session history cursor' }, 400);
    }
    const parsedOffset = offsetRaw ? Number.parseInt(offsetRaw, 10) : 0;
    const parsedLimit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
    const offset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;
    const limit = Number.isFinite(parsedLimit) ? Math.min(200, Math.max(1, parsedLimit)) : 50;
    const result = await service.sessions.getMessagePage(key, {
      offset,
      limit,
      ...(before ? { before } : {}),
      includeContextRows: true,
      compact,
    });

    if (!result) {
      return c.json({ error: 'Session not found' }, 404);
    }

    const actor = getPersonalAgentByConversation(key);
    const transcriptId = result.session.transcriptId;
    if (actor && transcriptId) {
      const enabled = resolveMessageReactionsEnabled(actor.messageReactionsEnabled, service.currentConfig);
      result.session.agentReactions = { available: true, enabled };
      if (enabled) {
        const messages = result.session.messages as unknown as ClientHistoryMessage[];
        const entries = messages.flatMap(row => row.role === 'user' && row.transcriptEntryId ? [row.transcriptEntryId] : []);
        const reactions = new Map(readAgentReactions(key, transcriptId, entries, actor.displayName)
          .map(reaction => [reaction.entryId, reaction]));
        for (const row of messages) {
          const entryId = row.transcriptEntryId;
          if (row.role !== 'user' || !entryId) continue;
          const saved = reactions.get(entryId);
          if (saved) row.agentReaction = saved;
        }
      }
    }

    if (!compact && !includeToolDetails) {
      result.session.messages = stripToolDetailsFromClientHistory(
        result.session.messages as unknown as ClientHistoryMessage[],
      ) as unknown as typeof result.session.messages;
    }

    const revision = result.pagination.revision;
    if (typeof revision === 'number') {
      const contentHash = createHash('sha256').update(JSON.stringify(result)).digest('base64url');
      const etag = `"${result.session.transcriptId ?? key}:${revision}:${compact ? 'compact' : includeToolDetails ? 'full:details' : 'full:stripped'}:${before ?? offset}:${limit}:${contentHash}"`;
      c.header('ETag', etag);
      if (matchesIfNoneMatch(c.req.header('If-None-Match'), etag)) return c.body(null, 304);
    }

    return c.json(result);
  });

  // GET /api/sessions/:key/timeline — row-backed conversation outline for Web / TUI navigation.
  authenticated.get('/api/sessions/:key/timeline', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.history');
    if (blocked) {
      return blocked;
    }
    const key = c.req.param('key');
    const items = await service.sessions.getTimeline(key);
    if (!items) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    return c.json({ ok: true, items });
  });

  authenticated.get('/api/sessions/:key/find', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.history');
    if (blocked) return blocked;
    const query = c.req.query('q')?.trim() ?? '';
    if (!query || query.length > 256) {
      return c.json({ ok: false, error: 'q must contain 1 to 256 characters' }, 400);
    }
    const result = await service.sessions.findMessages(
      c.req.param('key'),
      query,
      parsePositiveInt(c.req.query('limit'), 1_000, 1_000),
    );
    return result ? c.json({ ok: true, ...result }) : c.json({ ok: false, error: 'Session not found' }, 404);
  });

  // GET /api/sessions/:key/transcript/window — TUI-focused transcript slice around a row.
  authenticated.get('/api/sessions/:key/transcript/window', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.history');
    if (blocked) {
      return blocked;
    }
    const key = c.req.param('key');
    const rowNumberRaw = c.req.query('rowNumber');
    const rowNumber = rowNumberRaw ? Number.parseInt(rowNumberRaw, 10) : NaN;
    if (!Number.isFinite(rowNumber) || rowNumber < 1) {
      return c.json({ ok: false, error: 'rowNumber must be a positive integer' }, 400);
    }
    const before = parsePositiveInt(c.req.query('before'), 80, 2000);
    const after = parsePositiveInt(c.req.query('after'), 120, 2000);
    const window = await service.sessions.getTranscriptWindow(key, { rowNumber, before, after });
    if (!window) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    return c.json({ ok: true, payload: window });
  });

  // POST /api/sessions/:key/transcript/context — append persisted-only `kind: 'context'` row (not in LLM context)
  authenticated.post('/api/sessions/:key/transcript/context', async (c) => {
    const key = c.req.param('key');
    const meta = await service.sessionIndexInstance.getSessionMetadata(key);
    if (!meta) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    const body = await c.req.json().catch(() => ({}));
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined;
    const text = typeof body.text === 'string' ? body.text : undefined;
    const data =
      body.data !== undefined && typeof body.data === 'object' && body.data !== null && !Array.isArray(body.data)
        ? (body.data as Record<string, unknown>)
        : undefined;
    await service.sessionIndexInstance.appendTranscriptContextEntry(key, { id, text, data });
    return c.json({ ok: true });
  });

  // POST /api/sessions/:key/transcript/label — append label change for a transcript entry.
  authenticated.post('/api/sessions/:key/transcript/label', async (c) => {
    const key = c.req.param('key');
    const meta = await service.sessionIndexInstance.getSessionMetadata(key);
    if (!meta) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    const body = await c.req.json().catch(() => ({}));
    const targetId = typeof body.targetId === 'string' ? body.targetId.trim() : '';
    if (!targetId) {
      return c.json({ ok: false, error: 'targetId is required' }, 400);
    }
    const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim() : undefined;
    await service.sessionIndexInstance.appendTranscriptLabelEntry(key, { targetId, label });
    return c.json({ ok: true });
  });

  // POST /api/sessions/:key/transcript/custom — append extension state for TUI replay.
  authenticated.post('/api/sessions/:key/transcript/custom', async (c) => {
    const key = c.req.param('key');
    const meta = await service.sessionIndexInstance.getSessionMetadata(key);
    if (!meta) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    const body = await c.req.json().catch(() => ({}));
    const customType = typeof body.customType === 'string' ? body.customType.trim() : '';
    if (!customType) {
      return c.json({ ok: false, error: 'customType is required' }, 400);
    }
    await service.sessionIndexInstance.appendTranscriptCustomEntry(key, {
      customType,
      data: body.data,
    });
    return c.json({ ok: true });
  });

  // POST /api/sessions/:key/transcript/custom-message — append visible extension custom message.
  authenticated.post('/api/sessions/:key/transcript/custom-message', async (c) => {
    const key = c.req.param('key');
    const meta = await service.sessionIndexInstance.getSessionMetadata(key);
    if (!meta) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    const body = await c.req.json().catch(() => ({}));
    const customType = typeof body.customType === 'string' ? body.customType.trim() : '';
    if (!customType) {
      return c.json({ ok: false, error: 'customType is required' }, 400);
    }
    const content =
      typeof body.content === 'string' || Array.isArray(body.content) ? body.content : '';
    await service.sessionIndexInstance.appendTranscriptCustomMessageEntry(key, {
      customType,
      content,
      display: typeof body.display === 'boolean' ? body.display : undefined,
      details: body.details,
    });
    evictEmbeddedSessionRunner(key, 'gateway_custom_message_appended');
    return c.json({ ok: true });
  });

  // POST /api/sessions/:key/transcript/bash — append local TUI shell execution.
  authenticated.post('/api/sessions/:key/transcript/bash', async (c) => {
    const key = c.req.param('key');
    const meta = await service.sessionIndexInstance.getSessionMetadata(key);
    if (!meta) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    const body = await c.req.json().catch(() => ({}));
    const command = typeof body.command === 'string' ? body.command.trim() : '';
    if (!command) {
      return c.json({ ok: false, error: 'command is required' }, 400);
    }
    await service.sessionIndexInstance.appendTranscriptBashExecutionEntry(key, {
      command,
      output: typeof body.output === 'string' ? body.output : '',
      exitCode: typeof body.exitCode === 'number' ? body.exitCode : body.exitCode === null ? null : undefined,
      signal: typeof body.signal === 'string' ? body.signal : body.signal === null ? null : undefined,
      excludeFromContext: body.excludeFromContext === true,
      truncated: body.truncated === true,
      fullOutputPath: typeof body.fullOutputPath === 'string' ? body.fullOutputPath : undefined,
    });
    evictEmbeddedSessionRunner(key, 'gateway_bash_execution_appended');
    return c.json({ ok: true });
  });

  authenticated.get('/api/sessions/:key/compaction/boundaries', async (c) => {
    const key = c.req.param('key');
    const meta = await service.sessionIndexInstance.getSessionMetadata(key);
    if (!meta) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    const boundaries = await service.sessions.listCompactionBoundaries(key);
    return c.json({ ok: true, payload: { boundaries } });
  });

  authenticated.post('/api/sessions/:key/compaction/restore', async (c) => {
    const key = c.req.param('key');
    const external = getExternalConversationAgent(key);
    if (external) {
      const driver = getExternalAgentDriver(external.execution.kind);
      return c.json({ ok: false, error: `${driver.label} sessions manage their own context window.` }, 400);
    }
    const body = await c.req.json().catch(() => ({}));
    const compactionId = typeof body.compactionId === 'string' ? body.compactionId.trim() : '';
    if (!compactionId) {
      return c.json({ ok: false, error: 'compactionId required' }, 400);
    }
    try {
      await service.sessions.restoreBeforeCompactionBoundary(key, compactionId);
    } catch (err) {
      logRouteError(log, c, err, 'gateway.route.sessions', { operation: 'restoreCompactionBoundary', conversationId: key });
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('not found')) {
        return c.json({ ok: false, error: msg }, 404);
      }
      return c.json({ ok: false, error: msg }, 500);
    }
    const session = await service.sessions.getSession(key);
    if (!session) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    return c.json({ ok: true, session });
  });

  authenticated.post('/api/sessions/:key/compaction/run', async (c) => {
    const key = c.req.param('key');
    const external = getExternalConversationAgent(key);
    if (external) {
      const driver = getExternalAgentDriver(external.execution.kind);
      if (!driver.compactSession) {
        return c.json({ ok: false, error: `${driver.label} sessions manage their own context window.` }, 400);
      }
      try {
        const result = await compactExternalSession(key);
        return c.json({ ok: true, payload: { result } });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return c.json({ ok: false, error: msg }, 500);
      }
    }
    const session = await service.sessions.getSession(key);
    if (!session) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    const body = await c.req.json().catch(() => ({}));
    const instructions = typeof body.instructions === 'string' ? body.instructions : undefined;
    const force = typeof body.force === 'boolean' ? body.force : true;
    const result = await service.sessions.runCompaction(key, { instructions, force });
    return c.json({ ok: true, payload: { result } });
  });

  // GET /api/sessions/:key - Get single session (must be after /stats and /chat-ids)
  authenticated.get('/api/sessions/:key', async (c) => {
    const key = c.req.param('key');
    const includeRaw = c.req.query('include') ?? '';
    const includeSet = new Set(
      includeRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    const includeTranscript = includeSet.has('transcript');
    const includeTranscriptRows = includeSet.has('transcriptRows');
    const offsetRaw = c.req.query('offset');
    const limitRaw = c.req.query('limit');
    const hasPagingQuery = offsetRaw !== undefined || limitRaw !== undefined;

    if (hasPagingQuery) {
      const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.history');
      if (blocked) {
        return blocked;
      }
      const parsedOffset = offsetRaw ? Number.parseInt(offsetRaw, 10) : 0;
      const parsedLimit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
      const offset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;
      const limit = Number.isFinite(parsedLimit) ? Math.min(200, Math.max(1, parsedLimit)) : 50;
      const result = await service.sessions.getMessagePage(key, {
        offset,
        limit,
        includeTranscriptSummary: includeTranscript,
        includeTranscriptRows,
      });
      if (!result) {
        return c.json({ error: 'Session not found' }, 404);
      }
      return c.json(result);
    }

    const session = await service.sessions.getSession(key, {
      includeTranscriptSummary: includeTranscript,
      includeTranscriptRows,
    });
    if (!session) {
      return c.json({ error: 'Session not found' }, 404);
    }
    return c.json({ session });
  });

  // PATCH /api/sessions/:key - Partial metadata (name, tags, customData); OpenClaw-style patch subset
  authenticated.patch('/api/sessions/:key', async (c) => {
    const key = c.req.param('key');
    const body = await c.req.json().catch(() => ({}));
    const patch: {
      name?: string;
      tags?: string[];
      replaceTags?: boolean;
      customData?: Record<string, unknown>;
    } = {};
    if (typeof body.name === 'string') {
      patch.name = body.name;
    }
    if (Array.isArray(body.tags)) {
      patch.tags = body.tags;
    }
    if (typeof body.replaceTags === 'boolean') {
      patch.replaceTags = body.replaceTags;
    }
    if (body.customData !== undefined && typeof body.customData === 'object' && body.customData !== null) {
      if (Object.hasOwn(body.customData, 'automationSetup')) {
        return c.json({ ok: false, error: 'Automation configuration metadata is managed by the gateway' }, 400);
      }
      patch.customData = body.customData as Record<string, unknown>;
    }
    let requestedProjectId: string | null | undefined;
    if ('projectId' in body) {
      requestedProjectId = typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : null;
      if (requestedProjectId && !service.projects.get(requestedProjectId)) {
        return c.json({ ok: false, error: 'Project not found' }, 404);
      }
      const currentProjectId = (await service.sessions.getSession(key))?.projectId ?? null;
      if (requestedProjectId !== currentProjectId) {
        const external = getExternalConversationAgent(key);
        if (external) {
          const driver = getExternalAgentDriver(external.execution.kind);
          if (hasExternalSessionBinding(key)) {
            return c.json({ ok: false, error: `Cannot change the project of an active ${driver.label} session. Reset or start a new session instead.` }, 409);
          }
        }
        if (environments.get(key)) {
          return c.json({
            ok: false,
            code: 'execution_environment_active',
            error: 'Release the session execution environment before changing its project',
          }, 409);
        }
      }
    }
    const result = await service.sessions.patch(key, patch);
    if (result.ok === false) {
      return c.json({ ok: false, error: result.error }, 404);
    }
    deleteBrowserTabBinding(key);
    if (requestedProjectId !== undefined) {
      try {
        if (requestedProjectId) {
          service.projects.attachSession(key, requestedProjectId);
        } else {
          service.projects.detachSession(key);
        }
      } catch (error) {
        return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 404);
      }
    }

    const session = await service.sessions.getSession(key);
    return c.json({ ok: true, session });
  });

  // GET /api/sessions/:key/export - Export session (must be before /:key)
  authenticated.get('/api/sessions/:key/export', async (c) => {
    const key = c.req.param('key');
    const format = c.req.query('format') as any || 'json';
    const result = await service.sessions.export(key, format);
    return c.json(result);
  });

  authenticated.post('/api/sessions/import', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const targetKey = typeof body.targetKey === 'string' ? body.targetKey : '';
    const content = typeof body.content === 'string' ? body.content : '';
    if (!targetKey.trim()) {
      return c.json({ ok: false, error: 'targetKey is required' }, 400);
    }
    if (!content.trim()) {
      return c.json({ ok: false, error: 'content is required' }, 400);
    }
    try {
      const result = await service.sessions.importExport(targetKey, content);
      return c.json({ ok: true, ...result });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: errorMessage }, 400);
    }
  });

  authenticated.post('/api/sessions/:key/btw', async (c) => {
    const key = c.req.param('key');
    const body = await c.req.json().catch(() => ({}));
    const question = typeof body.question === 'string' ? body.question : '';
    const result = await service.sessions.btwQuery(key, question);
    return c.json(result);
  });

  authenticated.get('/api/sessions/:key/checkpoints/:turnId/diff', async (c) => {
    const key = c.req.param('key');
    const turnId = c.req.param('turnId');
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'workspace.read')) {
      return c.json({ ok: false, error: 'Reading workspace checkpoints requires workspace access' }, 403);
    }
    try {
      const payload = await getSessionTurnCheckpointDiff(key, turnId);
      return c.json({ ok: true, payload });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: msg }, 400);
    }
  });

  authenticated.post('/api/sessions/:key/checkpoints/:turnId/restore', async (c) => {
    const key = c.req.param('key');
    const turnId = c.req.param('turnId');
    if (!hasGatewayScope(getGatewayPrincipal(c).scopes, 'workspace.write')) {
      return c.json({ ok: false, error: 'Restoring workspace checkpoints requires workspace write access' }, 403);
    }
    if (activeExternalTurnReplacements.has(key) || hasActiveExternalTurn(key) || service.getActiveWebchatRunId(key)) {
      return c.json({ ok: false, error: 'Stop the active run before restoring workspace files' }, 409);
    }
    const body = await c.req.json().catch(() => ({})) as { stage?: unknown };
    const stage = body.stage === 'after' ? 'after' : 'before';
    try {
      const result = await restoreSessionTurnCheckpoint(key, turnId, stage);
      return c.json({ ok: true, payload: result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: msg }, 400);
    }
  });

  authenticated.post('/api/sessions/:key/fork', async (c) => {
    const key = c.req.param('key');
    const external = getExternalConversationAgent(key);
    if (external) {
      const driver = getExternalAgentDriver(external.execution.kind);
      if (!driver.forkSession) {
        return c.json({ ok: false, error: `${driver.label} sessions cannot be forked. Start a new session instead.` }, 400);
      }
    }
    const body = await c.req.json().catch(() => ({}));
    const targetKey = typeof body.targetKey === 'string' ? body.targetKey : '';
    if (!targetKey.trim()) {
      return c.json({ ok: false, error: 'targetKey is required' }, 400);
    }
    try {
      const result = await service.sessions.fork(key, targetKey);
      return c.json({ ok: true, ...result });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: errorMessage }, 400);
    }
  });

  // POST /api/sessions/:key/fork-at-turn — server-generated chat session fork.
  authenticated.post('/api/sessions/:key/fork-at-turn', async (c) => {
    const key = c.req.param('key');
    const external = getExternalConversationAgent(key);
    if (external) {
      const driver = getExternalAgentDriver(external.execution.kind);
      if (!driver.forkSession) {
        return c.json({ ok: false, error: `${driver.label} sessions cannot be forked. Start a new session instead.` }, 400);
      }
    }
    const body = await c.req.json().catch(() => ({}));
    const lastTurnId = typeof body.lastTurnId === 'string' ? body.lastTurnId.trim() : '';
    if (!lastTurnId) {
      return c.json({ ok: false, error: 'lastTurnId is required' }, 400);
    }
    try {
      const result = await service.sessions.forkAtTurn(key, lastTurnId);
      return c.json({ ok: true, ...result }, 201);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const status = errorMessage.startsWith('Session not found:') ? 404 : 409;
      return c.json({ ok: false, error: errorMessage }, status);
    }
  });

  authenticated.post('/api/sessions/:key/fork-row', async (c) => {
    const key = c.req.param('key');
    const external = getExternalConversationAgent(key);
    if (external) {
      const driver = getExternalAgentDriver(external.execution.kind);
      return c.json({ ok: false, error: `${driver.label} sessions cannot be forked. Start a new session instead.` }, 400);
    }
    const body = await c.req.json().catch(() => ({}));
    const targetKey = typeof body.targetKey === 'string' ? body.targetKey : '';
    const throughRow = typeof body.throughRow === 'number' ? Math.trunc(body.throughRow) : NaN;
    if (!targetKey.trim()) {
      return c.json({ ok: false, error: 'targetKey is required' }, 400);
    }
    if (!Number.isFinite(throughRow) || throughRow < 1) {
      return c.json({ ok: false, error: 'throughRow must be a positive integer' }, 400);
    }
    try {
      const result = await service.sessions.forkRows(key, targetKey, { throughRow });
      return c.json({ ok: true, ...result });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: errorMessage }, 400);
    }
  });

  // DELETE /api/sessions/:key/messages — atomically delete one visible user turn from raw rows.
  authenticated.delete('/api/sessions/:key/messages', async (c) => {
    const key = c.req.param('key');
    const external = getExternalConversationAgent(key);
    if (external) {
      const driver = getExternalAgentDriver(external.execution.kind);
      if (!driver.rollbackSession) {
        return c.json({ error: `${driver.label} sessions cannot delete individual turns. Reset or start a new session instead.` }, 400);
      }
    }
    if (service.voiceRealtime?.hasConversation(key)) return c.json({ error: 'End the voice call before editing its history' }, 409);
    const body = await c.req.json().catch(() => ({}));
    const userRoundIndex =
      typeof body.userRoundIndex === 'number' ? body.userRoundIndex : undefined;
    const steerId = typeof body.steerId === 'string' ? body.steerId.trim() : '';
    if (steerId && (steerId.length > 128 || body.userRoundIndex !== undefined)) {
      return c.json({ error: 'Specify one valid message target' }, 400);
    }
    const target = steerId ? { steerId } : userRoundIndex;
    if (target === undefined || (typeof target === 'number' && (!Number.isInteger(target) || target < 0))) {
      return c.json({ error: 'userRoundIndex must be a non-negative integer' }, 400);
    }

    if (external) {
      const driver = getExternalAgentDriver(external.execution.kind);
      const rows = loadTranscriptRowsForSession(key);
      const canonicalRows = rows.filter(
        (row) => !isTranscriptCompactionEntry(row) && !isRuntimeOnlyTranscriptMessage(row),
      );
      const range = computeTranscriptUserRoundDeleteRange(canonicalRows, target);
      if (!range) {
        return c.json({ error: 'User round index out of range' }, 400);
      }
      if (range.startIndex + range.count !== canonicalRows.length) {
        return c.json({ error: `Only the latest turn can be deleted in ${driver.label} sessions.` }, 400);
      }
      try {
        await rollbackExternalSession(key, 1);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return c.json({ error: msg }, 500);
      }
    }

    const result = await service.sessionIndexInstance.deleteUserRound(key, target);
    if (!result) {
      return c.json({ error: 'User round index out of range' }, 400);
    }
    await deleteMediaUrisNoLongerReferenced({
      removed: result.removedMessages,
      remaining: result.remainingMessages,
    });
    evictEmbeddedSessionRunner(key, 'gateway_user_round_deleted');
    service.agentService.evictSessionAgent(key);
    return c.json({ ok: true, deleted: result.deleted });
  });

  // POST /api/sessions/:key/reset - Reset session (archive transcript, new session id; keep key + overrides)
  authenticated.post('/api/sessions/:key/reset', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.reset');
    if (blocked) {
      return blocked;
    }
    const key = c.req.param('key');
    if (service.voiceRealtime?.hasConversation(key)) return c.json({ error: 'End the voice call before resetting the session' }, 409);
    const result = await service.sessions.reset(key);
    if (result.ok === false) {
      const status = result.error === 'Session not found' ? 404 : 400;
      return c.json({ ok: false, error: result.error }, status);
    }
    const session = await service.sessions.getSession(key);
    return c.json({
      ok: true,
      reset: true,
      transcriptId: result.transcriptId,
      previousTranscriptId: result.previousTranscriptId,
      session,
    });
  });

  // DELETE /api/sessions/:key - Delete session (removes key from index)
  authenticated.delete('/api/sessions/:key', async (c) => {
    const key = c.req.param('key');
    if (isPersonalConversation(key)) return c.json({ ok: false, error: 'Personal AI conversation cannot be deleted here' }, 409);
    if (service.voiceRealtime?.hasConversation(key)) return c.json({ error: 'End the voice call before deleting the session' }, 409);
    if (environments.get(key) && service.getActiveWebchatRunId(key)) {
      return c.json({ ok: false, error: 'Stop the active session run before deleting its environment' }, 409);
    }
    const result = await service.sessions.delete(key);
    if (result.deleted) {
      deleteBrowserTabBinding(key);
      await environments.release(key).catch((error) => {
        log.warn({ err: error, conversationId: key }, 'Session deleted but execution environment cleanup failed');
      });
    }
    return c.json(result);
  });

  // POST /api/sessions/:key/archive - Archive session
  authenticated.post('/api/sessions/:key/archive', async (c) => {
    const key = c.req.param('key');
    const result = await service.sessions.archive(key);
    return c.json(result);
  });

  // POST /api/sessions/:key/unarchive - Unarchive session
  authenticated.post('/api/sessions/:key/unarchive', async (c) => {
    const key = c.req.param('key');
    const result = await service.sessions.unarchive(key);
    return c.json(result);
  });

  // POST /api/sessions/:key/pin - Pin session
  authenticated.post('/api/sessions/:key/pin', async (c) => {
    const key = c.req.param('key');
    const result = await service.sessions.pin(key);
    return c.json(result);
  });

  // POST /api/sessions/:key/unpin - Unpin session
  authenticated.post('/api/sessions/:key/unpin', async (c) => {
    const key = c.req.param('key');
    const result = await service.sessions.unpin(key);
    return c.json(result);
  });

  // POST /api/sessions/:key/rename - Rename session
  authenticated.post('/api/sessions/:key/rename', async (c) => {
    const key = c.req.param('key');

    const body = await c.req.json();
    const { name } = body;
    const result = await service.sessions.rename(key, name);
    return c.json(result);
  });

  // ========== Subagent REST API (/api/subagents) ==========

  // GET /api/subagents - List subagent sessions
  authenticated.get('/api/subagents', async (c) => {
    const query = c.req.query();
    const result = await service.sessions.listSubagents({
      limit: query.limit ? parseInt(query.limit) : undefined,
      offset: query.offset ? parseInt(query.offset) : undefined,
    });
    return c.json(result);
  });

  // GET /api/subagents/:key - Get subagent session detail
  authenticated.get('/api/subagents/:key', async (c) => {
    const key = c.req.param('key');
    // Verify it's a subagent session

    const includeRaw = c.req.query('include') ?? '';
    const includeSet = new Set(
      includeRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
    const session = await service.sessions.getSession(key, {
      includeTranscriptSummary: includeSet.has('transcript'),
      includeTranscriptRows: includeSet.has('transcriptRows'),
    });
    if (!session) {
      return c.json({ error: 'Subagent session not found' }, 404);
    }
    return c.json({ session });
  });
}
