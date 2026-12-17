import type { Hono } from 'hono';
import { SessionDiscoveryQuerySchema } from '@xopcai/gateway-contract';

import type { AuthenticatedRouteDeps } from '../deps.js';
import { patchChatModelConfig } from '../chat-model-config.js';
import { summarizeAiUsageByConversations } from '../../../../storage/sqlite/ai-usage-repository.js';
import {
  readConversationLastMessagePreviewMap,
  readConversationUnreadMap,
} from '../../../../storage/sqlite/conversation-unread-repository.js';
import { hasSidebarPositions } from '../../../../storage/sqlite/sidebar-layout-repository.js';
import { listActiveChatSchedulesByConversation } from '../../../../chat-schedules/repository.js';
import { listSidebarTaskGroups } from '../../../../tasks/task-sidebar-hierarchy.js';
import { listMobileSessionPage, type SessionListPosition } from '../../../../storage/sqlite/session-repository.js';
import type { SessionListQuery, SessionMetadata, SessionStatus } from '../../../../session/types.js';
import { ensureGatewayReadyForSessions, isSessionType, parsePositiveInt } from './shared.js';

type MobileSessionCursor = [SessionListPosition | null, SessionListPosition | null];

function isSessionListPosition(value: unknown): value is SessionListPosition | null {
  if (value === null) return true;
  if (!value || typeof value !== 'object') return false;
  const { updatedAt, id } = value as Partial<SessionListPosition>;
  return Number.isSafeInteger(updatedAt) && typeof id === 'string' && id.length > 0 && id.length <= 128;
}

function parseMobileCursor(encoded: string): MobileSessionCursor | undefined {
  if (!/^[\w-]{1,1024}$/.test(encoded)) return;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (Array.isArray(decoded) && decoded.length === 2 && decoded.every(isSessionListPosition)) {
      return [decoded[0], decoded[1]];
    }
  } catch { /* Invalid opaque cursor. */ }
}

function listMobileSessions(query: SessionListQuery, limit: number, cursor?: MobileSessionCursor, excludeId?: string) {
  function listBranch(pinned: boolean, after: SessionListPosition | null | undefined) {
    return after === null ? { items: [], next: null } : listMobileSessionPage(query, {
      pinned, limit: pinned ? Math.min(8, limit) : limit, after, excludeId,
    });
  }
  const pinned = listBranch(true, cursor?.[0]);
  const recent = listBranch(false, cursor?.[1]);
  const items = [...pinned.items, ...recent.items];
  const hasMore = Boolean(pinned.next || recent.next);
  return {
    view: 'mobile', items, hasMore,
    nextCursor: hasMore ? Buffer.from(JSON.stringify([pinned.next, recent.next])).toString('base64url') : null,
  };
}

function mobileSummary(item: SessionMetadata) {
  const { key, name, agentId, status, updatedAt, messageCount, projectId, transcriptId, customData } = item;
  return { key, name, agentId, status, updatedAt, messageCount, projectId, transcriptId, customData };
}

export function registerSessionDiscoveryAndConfigRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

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
    const filters: SessionListQuery = {
      ...discovery.data,
      status: query.status as SessionStatus | undefined,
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
    };
    const mobile = query.view === 'mobile';
    const sidebar = !mobile && filters.rootConversationsOnly
      && (query.sidebarOrder === 'recent' || query.sidebarOrder === 'manual');
    if (sidebar && filters.projectId && !filters.includePinned) filters.excludePinned = true;
    if (sidebar && query.sidebarOrder === 'manual') {
      // Apply the layout before LIMIT/OFFSET, including items outside the first page.
      const containerId = filters.projectId ? `project:${filters.projectId}`
        : filters.unassigned ? 'inbox' : undefined;
      if (containerId && hasSidebarPositions(containerId)) filters.sidebarContainerId = containerId;
    }
    const cursor = mobile && query.cursor !== undefined ? parseMobileCursor(query.cursor) : undefined;
    if (mobile && query.cursor !== undefined && !cursor) return c.json({ error: 'Invalid session list cursor' }, 400);
    const result = mobile
      ? listMobileSessions(filters, parsePositiveInt(query.limit, 20, 50), cursor, query.excludeConversationId)
      : await service.sessions.listSessions(filters);
    const conversationIds = result.items.map((item) => item.key);
    const activeSchedulesByConversation = listActiveChatSchedulesByConversation(conversationIds);
    if (sidebar) {
      return c.json({
        ...result,
        items: result.items.map((item) => {
          const activeSchedule = activeSchedulesByConversation.get(item.key);
          return activeSchedule ? { ...item, activeSchedule } : item;
        }),
        childrenByConversationId: listSidebarTaskGroups(conversationIds),
      });
    }
    const usageByConversation = mobile ? undefined : summarizeAiUsageByConversations(conversationIds);
    const unreadByConversation = readConversationUnreadMap(conversationIds);
    const previewByConversation = readConversationLastMessagePreviewMap(conversationIds);
    const activeRunIds = new Set((service.sessions.listActiveRuns?.() ?? []).map((run) => run.conversationId));
    return c.json({
      ...result,
      ...(query.rootConversationsOnly === 'true' && (!mobile || query.sidebar !== 'true')
        ? { childrenByConversationId: listSidebarTaskGroups(conversationIds) }
        : {}),
      items: result.items.map((item) => {
        const unread = unreadByConversation.get(item.key);
        const lastMessagePreview = previewByConversation.get(item.key);
        const activeSchedule = activeSchedulesByConversation.get(item.key);
        return {
          ...(mobile ? mobileSummary(item) : item),
          unreadCount: unread?.unreadCount ?? 0,
          ...(unread ? { lastSeq: unread.lastSeq } : {}),
          ...(lastMessagePreview ? { lastMessagePreview } : {}),
          ...(activeSchedule ? { activeSchedule } : {}),
          hasActiveRun: activeRunIds.has(item.key),
          ...(!usageByConversation ? {} : { usage: usageByConversation.get(item.key) ?? {
            calls: 0,
            unknownCostCalls: 0,
            totalTokens: 0,
            knownCostUsd: '0',
            costCompleteness: 'unknown' as const,
          } }),
        };
      }),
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

  // GET /api/sessions/:key/run — read-only active webchat agent run (for UI resume)
  authenticated.get('/api/sessions/:key/run', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.run');
    if (blocked) {
      return blocked;
    }
    const key = c.req.param('key');
    const session = typeof service.sessions.getSessionMetadata === 'function'
      ? await service.sessions.getSessionMetadata(key)
      : await service.sessions.getSession(key);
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
}
