import type { Hono } from 'hono';
import { z } from 'zod';
import { SessionDiscoveryQuerySchema } from '@xopcai/gateway-contract';

import type { AuthenticatedRouteDeps } from '../deps.js';
import { patchChatModelConfig } from '../chat-model-config.js';
import { getPersonalOwnerId } from '../../../security/gateway-principal.js';
import { getPersonalAgent } from '../../../../personal-agent/repository.js';
import { summarizeAiUsageByConversations } from '../../../../storage/sqlite/ai-usage-repository.js';
import {
  markAllOrdinaryConversationsRead,
  readConversationUnreadMap,
  readConversationUnreadSummary,
} from '../../../../storage/sqlite/conversation-unread-repository.js';
import { listSidebarTaskGroups } from '../../../../tasks/task-sidebar-hierarchy.js';
import { ensureGatewayReadyForSessions, isSessionType } from './shared.js';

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
    const unreadByConversation = readConversationUnreadMap(result.items.map((item) => item.key));
    const activeRunIds = new Set((service.sessions.listActiveRuns?.() ?? []).map((run) => run.conversationId));
    return c.json({
      ...result,
      ...(query.rootConversationsOnly === 'true'
        ? { childrenByConversationId: listSidebarTaskGroups(result.items.map((item) => item.key)) }
        : {}),
      items: result.items.map((item) => {
        const unread = unreadByConversation.get(item.key);
        return {
          ...item,
          unreadCount: unread?.unreadCount ?? 0,
          ...(unread ? { lastSeq: unread.lastSeq } : {}),
          hasActiveRun: activeRunIds.has(item.key),
          usage: usageByConversation.get(item.key) ?? {
            calls: 0,
            unknownCostCalls: 0,
            totalTokens: 0,
            knownCostUsd: '0',
            costCompleteness: 'unknown' as const,
          },
        };
      }),
    });
  });

  // GET /api/sessions/unread-summary - Aggregated unread & active run snapshot for Ada + Conversations tabs
  authenticated.get('/api/sessions/unread-summary', (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) {
      return blocked;
    }
    const ownerId = getPersonalOwnerId(c);
    const adaConversationId = ownerId ? getPersonalAgent(ownerId)?.conversationId ?? null : null;
    const activeRunConversationIds = new Set((service.sessions.listActiveRuns?.() ?? []).map((run) => run.conversationId));
    return c.json({
      ok: true,
      payload: readConversationUnreadSummary({ adaConversationId, activeRunConversationIds }),
    });
  });

  // POST /api/sessions/read-all - Mark all visible ordinary conversations read (never clears Ada)
  authenticated.post('/api/sessions/read-all', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) {
      return blocked;
    }
    const body = await c.req.json().catch(() => ({}));
    const parsed = z.object({ scope: z.literal('conversations').default('conversations') }).strict().safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid read-all scope' }, 400);
    }
    markAllOrdinaryConversationsRead();
    service.publishAllOrdinaryConversationsRead?.();
    const ownerId = getPersonalOwnerId(c);
    const adaConversationId = ownerId ? getPersonalAgent(ownerId)?.conversationId ?? null : null;
    const activeRunConversationIds = new Set((service.sessions.listActiveRuns?.() ?? []).map((run) => run.conversationId));
    return c.json({
      ok: true,
      payload: readConversationUnreadSummary({ adaConversationId, activeRunConversationIds }),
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
}
