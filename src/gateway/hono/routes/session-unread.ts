import type { Hono } from 'hono';
import { z } from 'zod';

import { getAssistant, isAssistantConversation } from '../../../assistant/repository.js';
import {
  markAllOrdinaryConversationsRead,
  markConversationUnread,
  readConversationUnreadSnapshot,
  readConversationUnreadSummary,
  updateConversationReadCursor,
} from '../../../storage/sqlite/conversation-unread-repository.js';
import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { ensureGatewayReadyForSessions } from './sessions/shared.js';

export function registerSessionUnreadRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

  // GET /api/sessions/unread-summary - Aggregated unread & active run snapshot for Ada + Conversations tabs
  authenticated.get('/api/sessions/unread-summary', (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) {
      return blocked;
    }
    const ownerId = getAssistantOwnerId(c);
    const assistantConversationId = ownerId ? getAssistant(ownerId)?.conversationId ?? null : null;
    const activeRunConversationIds = new Set((service.sessions.listActiveRuns?.() ?? []).map((run) => run.conversationId));
    return c.json({
      ok: true,
      payload: readConversationUnreadSummary({ assistantConversationId, activeRunConversationIds }),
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
    const ownerId = getAssistantOwnerId(c);
    const assistantConversationId = ownerId ? getAssistant(ownerId)?.conversationId ?? null : null;
    const activeRunConversationIds = new Set((service.sessions.listActiveRuns?.() ?? []).map((run) => run.conversationId));
    return c.json({
      ok: true,
      payload: readConversationUnreadSummary({ assistantConversationId, activeRunConversationIds }),
    });
  });

  // POST /api/sessions/:key/read - Acknowledge read messages up to lastSeq for a conversation
  authenticated.post('/api/sessions/:key/read', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) {
      return blocked;
    }
    const key = c.req.param('key');
    const parsed = z.object({
      transcriptId: z.string().min(1),
      lastSeq: z.number().int().nonnegative(),
    }).strict().safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid read snapshot' }, 400);
    }
    const existing = readConversationUnreadSnapshot(key);
    if (!existing) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    updateConversationReadCursor(key, parsed.data.transcriptId, parsed.data.lastSeq);
    service.publishConversationUnread?.(key, 'marked_read');
    if (isAssistantConversation(key)) {
      service.emit?.('assistant.unread.updated', { conversationId: key });
    }
    return c.json({ ok: true, payload: readConversationUnreadSnapshot(key) });
  });

  // POST /api/sessions/:key/unread - Explicitly mark a conversation unread until the user opens it again
  authenticated.post('/api/sessions/:key/unread', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.list');
    if (blocked) {
      return blocked;
    }
    const key = c.req.param('key');
    const updated = markConversationUnread(key);
    if (!updated) {
      return c.json({ ok: false, error: 'Session not found' }, 404);
    }
    service.publishConversationUnread?.(key, 'marked_unread');
    if (isAssistantConversation(key)) {
      service.emit?.('assistant.unread.updated', { conversationId: key });
    }
    return c.json({ ok: true, payload: updated });
  });
}
