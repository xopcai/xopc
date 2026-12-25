import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import type { Hono } from 'hono';
import { parseAccept } from 'hono/utils/accept';

import type { AuthenticatedRouteDeps } from '../deps.js';
import { logRouteError } from '../../lib/route-logger.js';
import {
  findToolCallDetailInMessages,
  findToolCallDetailInTranscriptRows,
  messagesToClientHistory,
  stripToolDetailsFromClientHistory,
  type ClientHistoryMessage,
} from '../../../../session/client-history.js';
import { readAgentReactions } from '../../../../storage/sqlite/agent-reaction-repository.js';
import { findSavedSpaceRepliesByEntryIds } from '../../../../space/repository.js';
import { getAssistantByConversation, resolveMessageReactionsEnabled } from '../../../../assistant/repository.js';
import { evictEmbeddedSessionRunner } from '../../../../agent/embedded/session-runner.js';
import {
  compactExternalSession,
  getExternalAgentDriver,
  getExternalConversationAgent,
} from '../../../../agent/external/index.js';
import { loadTranscriptRowsForSession } from '../../../../storage/sqlite/transcript-repository.js';
import {
  ensureGatewayReadyForSessions,
  isHistoryCursor,
  matchesIfNoneMatch,
  parsePositiveInt,
  sessionsRouteLog,
} from './shared.js';

export function registerSessionHistoryAndTranscriptRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;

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
    const alignTailToUser = !compact && c.req.query('alignTail') === 'user';
    const includeToolDetailsRaw = c.req.query('includeToolDetails');
    const includeToolDetails = includeToolDetailsRaw === '1' || includeToolDetailsRaw === 'true';
    const offsetRaw = c.req.query('offset');
    const limitRaw = c.req.query('limit');
    const beforeRaw = c.req.query('before');
    const before = beforeRaw?.trim();
    if (beforeRaw !== undefined && (!before || !isHistoryCursor(before))) {
      return c.json({ error: 'Invalid session history cursor' }, 400);
    }
    const syncTokenRaw = c.req.query('syncToken')?.trim();
    const syncToken = compact && !before && syncTokenRaw && syncTokenRaw.length <= 256 ? syncTokenRaw : undefined;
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
      ...(alignTailToUser ? { alignTailToUser: true } : {}),
      ...(syncToken ? { syncToken } : {}),
    });

    if (!result) {
      return c.json({ error: 'Session not found' }, 404);
    }

    const actor = getAssistantByConversation(key);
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

    const historyMessages = result.session.messages as unknown as ClientHistoryMessage[];
    const assistantEntryIds = historyMessages.flatMap(row => row.role === 'assistant' && row.transcriptEntryId ? [row.transcriptEntryId] : []);
    if (assistantEntryIds.length > 0) {
      const savedSpaceReplies = findSavedSpaceRepliesByEntryIds(assistantEntryIds);
      for (const row of historyMessages) {
        if (row.role !== 'assistant' || !row.transcriptEntryId) continue;
        const itemId = savedSpaceReplies.get(row.transcriptEntryId);
        if (itemId) row.savedSpaceItemId = itemId;
      }
    }

    if (!compact && !includeToolDetails) {
      result.session.messages = stripToolDetailsFromClientHistory(
        result.session.messages as unknown as ClientHistoryMessage[],
      ) as unknown as typeof result.session.messages;
    }

    const serialized = JSON.stringify(result);
    // Streaming compression can leave a small page waiting behind the concurrent
    // agent-config request. Keep large bodies and other encodings on Hono's stream.
    c.header('Vary', 'Accept-Encoding', { append: true });
    const gzipPage = alignTailToUser && !before && offset === 0 && c.req.method === 'GET'
      && serialized.length <= 64 * 1024 && Buffer.byteLength(serialized) <= 64 * 1024
      && parseAccept(c.req.header('Accept-Encoding') ?? '').find(({ type }) => type.toLowerCase() === 'gzip')?.q === 1;
    const revision = result.pagination.revision;
    if (typeof revision === 'number') {
      const contentHash = createHash('sha256').update(serialized).digest('base64url');
      const syncTag = result.pagination.syncMode ? `:${result.pagination.syncMode}` : '';
      const alignTag = alignTailToUser ? ':align=user' : '';
      const etag = `"${result.session.transcriptId ?? key}:${revision}:${compact ? 'compact' : includeToolDetails ? 'full:details' : 'full:stripped'}${syncTag}${alignTag}:${before ?? offset}:${limit}:${contentHash}"`;
      c.header('ETag', gzipPage ? 'W/' + etag : etag);
      if (matchesIfNoneMatch(c.req.header('If-None-Match'), etag)) return c.body(null, 304);
    }
    if (gzipPage) {
      const body = gzipSync(serialized, { level: 1 });
      return c.body(body, 200, {
        'Content-Type': 'application/json; charset=UTF-8',
        'Content-Encoding': 'gzip',
        'Content-Length': String(body.byteLength),
      });
    }

    return c.body(serialized, 200, { 'Content-Type': 'application/json; charset=UTF-8' });
  });

  // GET /api/sessions/:key/timeline — row-backed conversation outline for Web / TUI navigation.
  authenticated.get('/api/sessions/:key/timeline', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.history');
    if (blocked) {
      return blocked;
    }
    const key = c.req.param('key');
    if (c.req.query('sync') === '1') {
      const result = await service.sessions.syncTimeline(key, c.req.query('since'));
      if (!result) return c.json({ ok: false, error: 'Session not found' }, 404);
      c.header('Cache-Control', 'no-store');
      return c.json({ ok: true, ...result });
    }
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
      logRouteError(sessionsRouteLog, c, err, 'gateway.route.sessions', { operation: 'restoreCompactionBoundary', conversationId: key });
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
}
