import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import { isAutomationConfigurationSession, resolveSessionIdentity } from '@xopcai/gateway-contract';
import { z } from 'zod';

import type { AuthenticatedRouteDeps } from '../deps.js';
import { getAssistantOwnerId, getGatewayPrincipal } from '../../../security/gateway-principal.js';
import { hasGatewayScope } from '../../../security/gateway-scopes.js';
import { activeExternalTurnReplacements } from '../../../../storage/sqlite/session-turn-replace-repository.js';
import { isSessionOriginatedFromAssistant } from '../../../../assistant/handoff-back-service.js';
import { getAssistant, isAssistantConversation, resolveAssistantOwnerId } from '../../../../assistant/repository.js';
import { deleteMediaUrisNoLongerReferenced } from '../../../../media/session-references.js';
import { evictEmbeddedSessionRunner } from '../../../../agent/embedded/session-runner.js';
import { resolveAgentWorkspaceDir } from '../../../../agent/agent-scope.js';
import { agentExists } from '../../../../routing/resolve-route.js';
import {
  getExternalAgentDriver,
  getExternalConversationAgent,
  getSessionTurnCheckpointDiff,
  hasActiveExternalTurn,
  hasExternalSessionBinding,
  restoreSessionTurnCheckpoint,
  rollbackExternalSession,
} from '../../../../agent/external/index.js';
import { computeTranscriptUserRoundDeleteRange } from '../../../../session/user-round-delete.js';
import {
  isRuntimeOnlyTranscriptMessage,
  isTranscriptCompactionEntry,
} from '../../../../session/session-context-for-llm.js';
import { loadTranscriptRowsForSession } from '../../../../storage/sqlite/transcript-repository.js';
import { classifyConversationUnreadDomain } from '../../../../storage/sqlite/conversation-unread-repository.js';
import { SessionEnvironmentService } from '../../../../execution-environments/session-environment-service.js';
import { deleteBrowserTabBinding } from '../../../../storage/sqlite/browser-tab-binding-repository.js';
import {
  clearSessionServiceTierOverride,
  isXopcDatabaseOpen,
  reassignEmptySessionAgent,
} from '../../../../storage/sqlite/index.js';
import { TaskConversationRepository } from '../../../../tasks/task-conversation-repository.js';
import { getSessionRecoveryState } from '../../../service/restart-recovery.js';
import { ensureGatewayReadyForSessions, sessionsRouteLog } from './shared.js';

export function registerSessionLifecycleAndMutationRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const { service } = deps;
  const environments = new SessionEnvironmentService();

  // GET /api/sessions/:key/recovery - Inspect restart sentinel, unresolved tool journal, and stream checkpoint
  authenticated.get('/api/sessions/:key/recovery', async (c) => {
    const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.run');
    if (blocked) return blocked;
    const key = c.req.param('key');
    const session = typeof service.sessions.getSessionMetadata === 'function'
      ? await service.sessions.getSessionMetadata(key)
      : await service.sessions.getSession(key);
    if (!session) return c.json({ ok: false, error: 'Session not found' }, 404);
    return c.json({ ok: true, payload: getSessionRecoveryState(key) });
  });

  // GET /api/sessions/:key/export - Export session (must be before /:key)
  authenticated.get('/api/sessions/:key/export', async (c) => {
    const key = c.req.param('key');
    const format = c.req.query('format') as any || 'json';
    const result = await service.sessions.export(key, format);
    return c.json(result);
  });

  // GET /api/sessions/:key - Get single session (must be after /stats and /chat-ids)
  authenticated.get('/api/sessions/:key', async (c, next) => {
    const key = c.req.param('key');
    if (key === 'unread-summary') return next();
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
    const parsedLimit = limitRaw !== undefined ? Number.parseInt(limitRaw, 10) : undefined;
    const checkOriginatedFromAssistant = (
      meta: { parentConversationId?: string; customData?: Record<string, unknown> } | null | undefined,
    ): boolean => {
      if (!isXopcDatabaseOpen()) return false;
      const ownerId = getAssistantOwnerId(c);
      const assistant = getAssistant(resolveAssistantOwnerId(ownerId ?? undefined));
      return isSessionOriginatedFromAssistant(key, assistant?.conversationId, meta);
    };

    if (
      parsedLimit === 0 &&
      offsetRaw === undefined &&
      !includeTranscript &&
      !includeTranscriptRows &&
      typeof service.sessions.getSessionMetadata === 'function'
    ) {
      const metadata = await service.sessions.getSessionMetadata(key);
      if (!metadata) {
        return c.json({ error: 'Session not found' }, 404);
      }
      const originatedFromAssistant = checkOriginatedFromAssistant(metadata);
      return c.json({
        session: {
          ...metadata,
          ...(originatedFromAssistant ? { originatedFromAssistant: true } : {}),
          messages: [],
        },
      });
    }

    const hasPagingQuery = offsetRaw !== undefined || limitRaw !== undefined;

    if (hasPagingQuery) {
      const blocked = ensureGatewayReadyForSessions(c, service, 'sessions.history');
      if (blocked) {
        return blocked;
      }
      const parsedOffset = offsetRaw ? Number.parseInt(offsetRaw, 10) : 0;
      const offset = Number.isFinite(parsedOffset) ? Math.max(0, parsedOffset) : 0;
      const limit = parsedLimit !== undefined && Number.isFinite(parsedLimit) ? Math.min(200, Math.max(1, parsedLimit)) : 50;
      const result = await service.sessions.getMessagePage(key, {
        offset,
        limit,
        includeTranscriptSummary: includeTranscript,
        includeTranscriptRows,
      });
      if (!result) {
        return c.json({ error: 'Session not found' }, 404);
      }
      const originatedFromAssistant = checkOriginatedFromAssistant(result.session);
      return c.json(
        originatedFromAssistant
          ? { ...result, session: { ...result.session, originatedFromAssistant: true } }
          : result,
      );
    }

    const session = await service.sessions.getSession(key, {
      includeTranscriptSummary: includeTranscript,
      includeTranscriptRows,
    });
    if (!session) {
      return c.json({ error: 'Session not found' }, 404);
    }
    const originatedFromAssistant = checkOriginatedFromAssistant(session);
    return c.json({
      session: originatedFromAssistant ? { ...session, originatedFromAssistant: true } : session,
    });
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
    let requestedAgentId: string | undefined;
    let agentChanged = false;
    let existingSessionForMutation: Awaited<ReturnType<typeof service.sessions.getSession>> | undefined;
    const loadExistingSession = async () => {
      if (existingSessionForMutation === undefined) {
        existingSessionForMutation = await service.sessions.getSession(key);
      }
      return existingSessionForMutation;
    };

    if ('agentId' in body) {
      if (typeof body.agentId !== 'string' || !body.agentId.trim()) {
        return c.json({ ok: false, error: 'Invalid agentId' }, 400);
      }
      const normalizedAgentId = body.agentId.trim().toLowerCase();
      requestedAgentId = normalizedAgentId;
      if (!agentExists(normalizedAgentId)) {
        return c.json({ ok: false, error: 'Agent not found' }, 404);
      }
      const existingSession = await loadExistingSession();
      const currentAgentId = (existingSession?.routing?.agentId ?? existingSession?.agentId ?? '').trim().toLowerCase();
      if (existingSession && normalizedAgentId !== currentAgentId) {
        agentChanged = true;
        if (isXopcDatabaseOpen() && isAssistantConversation(key)) {
          return c.json({ ok: false, error: 'Personal assistant conversations cannot change agents' }, 409);
        }
        if (isAutomationConfigurationSession(existingSession)) {
          return c.json({ ok: false, error: 'Automation configuration sessions cannot change agents' }, 409);
        }
        const identity = resolveSessionIdentity(existingSession);
        if (identity.source === 'system' || identity.source === 'automation' || identity.purpose !== 'chat') {
          return c.json({ ok: false, error: 'This session type cannot change agents' }, 409);
        }
        if (isXopcDatabaseOpen() && new TaskConversationRepository().resolveActiveExecutionSession(key)) {
          return c.json({ ok: false, error: 'Task execution sessions cannot change agents' }, 409);
        }
        if (
          activeExternalTurnReplacements.has(key)
          || hasActiveExternalTurn(key)
          || service.getActiveWebchatRunId?.(key)
          || service.voiceRealtime?.hasConversation(key)
        ) {
          return c.json({ ok: false, error: 'Wait for the active run to finish before changing its agent' }, 409);
        }
        if (hasExternalSessionBinding(key)) {
          return c.json({ ok: false, error: 'Cannot change the agent of an active external session. Reset or start a new session instead.' }, 409);
        }
        if ((existingSession.messageCount ?? 0) > 0) {
          return c.json({ ok: false, error: 'Changing a conversation agent requires a new conversation' }, 409);
        }
        if (isXopcDatabaseOpen()) {
          const rows = loadTranscriptRowsForSession(key);
          const hasConversationMessage = rows.some(
            (row) => !isTranscriptCompactionEntry(row)
              && !isRuntimeOnlyTranscriptMessage(row)
              && 'role' in row
              && (row.role === 'user' || row.role === 'assistant'),
          );
          if (hasConversationMessage) {
            return c.json({ ok: false, error: 'Changing a conversation agent requires a new conversation' }, 409);
          }
        }
      }
    }

    let requestedProjectId: string | null | undefined;
    let projectChanged = false;
    if ('projectId' in body) {
      requestedProjectId = typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : null;
      const targetProject = requestedProjectId ? service.projects.get(requestedProjectId) : null;
      if (requestedProjectId && !targetProject) {
        return c.json({ ok: false, error: 'Project not found' }, 404);
      }
      if (targetProject && targetProject.status !== undefined && targetProject.status !== 'active') {
        return c.json({ ok: false, error: 'Cannot move a session into an archived project' }, 409);
      }
      const existingSession = await loadExistingSession();
      const currentProjectId = existingSession?.projectId ?? null;
      if (existingSession && requestedProjectId !== currentProjectId) {
        projectChanged = true;
        if (isXopcDatabaseOpen() && isAssistantConversation(key)) {
          return c.json({ ok: false, error: 'Personal assistant conversations cannot change projects' }, 409);
        }
        if (isAutomationConfigurationSession(existingSession)) {
          return c.json({ ok: false, error: 'Automation configuration sessions cannot change projects' }, 409);
        }
        const identity = resolveSessionIdentity(existingSession);
        if (identity.source === 'system' || identity.source === 'automation' || identity.purpose !== 'chat') {
          return c.json({ ok: false, error: 'This session type cannot change projects' }, 409);
        }
        if (isXopcDatabaseOpen() && new TaskConversationRepository().resolveActiveExecutionSession(key)) {
          return c.json({ ok: false, error: 'Task execution sessions cannot change projects' }, 409);
        }
        if (
          activeExternalTurnReplacements.has(key)
          || hasActiveExternalTurn(key)
          || service.getActiveWebchatRunId?.(key)
          || service.voiceRealtime?.hasConversation(key)
        ) {
          return c.json({ ok: false, error: 'Wait for the active run to finish before changing its project' }, 409);
        }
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
    if (agentChanged && requestedAgentId) {
      try {
        reassignEmptySessionAgent(key, requestedAgentId, resolveAgentWorkspaceDir(requestedAgentId));
        clearSessionServiceTierOverride(key);
      } catch (error) {
        return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 409);
      }
      evictEmbeddedSessionRunner(key, 'agent_changed');
      service.agentService?.evictSessionAgent?.(key);
      service.emit?.('session.updated', { key, agentId: requestedAgentId });
    }
    if (requestedProjectId !== undefined) {
      try {
        if (requestedProjectId) {
          service.projects.attachSession(key, requestedProjectId);
          service.projects.flushCommittedEffects?.(requestedProjectId);
        } else {
          service.projects.detachSession(key);
        }
      } catch (error) {
        return c.json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 404);
      }
      if (projectChanged) {
        evictEmbeddedSessionRunner(key, 'project_changed');
        service.agentService?.evictSessionAgent?.(key);
        service.emit?.('session.updated', { key, projectId: requestedProjectId });
      }
    }

    const session = await service.sessions.getSession(key);
    return c.json({ ok: true, session });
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
    const rawTargetKey = typeof body.targetKey === 'string' ? body.targetKey.trim() : '';
    const targetKey = rawTargetKey || randomUUID();
    try {
      const source = typeof service.sessions.getSessionMetadata === 'function'
        ? await service.sessions.getSessionMetadata(key)
        : await service.sessions.getSession(key);
      const result = await service.sessions.fork(key, targetKey);
      if (source?.projectId) {
        try {
          service.projects.attachSession(result.conversationId, source.projectId);
          service.projects.flushCommittedEffects?.(source.projectId);
        } catch (attachErr) {
          sessionsRouteLog.warn({ err: attachErr, conversationId: result.conversationId, projectId: source.projectId }, 'Forked session could not be attached to source project');
        }
      }
      service.emit?.('session.updated', { key: result.conversationId, projectId: source?.projectId ?? null });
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
    service.publishConversationUnread?.(key, 'reset');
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
    if (isAssistantConversation(key)) return c.json({ ok: false, error: 'Personal AI conversation cannot be deleted here' }, 409);
    if (service.voiceRealtime?.hasConversation(key)) return c.json({ error: 'End the voice call before deleting the session' }, 409);
    if (environments.get(key) && service.getActiveWebchatRunId(key)) {
      return c.json({ ok: false, error: 'Stop the active session run before deleting its environment' }, 409);
    }
    const domainBeforeDelete = classifyConversationUnreadDomain(key);
    const result = await service.sessions.delete(key);
    if (result.deleted) {
      service.publishConversationUnread?.(key, 'deleted', domainBeforeDelete ?? 'conversations');
      deleteBrowserTabBinding(key);
      // Session record is already removed; release worktrees/environments in the background so DELETE responds immediately.
      void environments.release(key).catch((error) => {
        sessionsRouteLog.warn({ err: error, conversationId: key }, 'Session deleted but execution environment cleanup failed');
      });
    }
    return c.json(result);
  });

  // POST /api/sessions/:key/archive - Archive session
  authenticated.post('/api/sessions/:key/archive', async (c) => {
    const key = c.req.param('key');
    const domainBefore = classifyConversationUnreadDomain(key);
    const result = await service.sessions.archive(key);
    if (result) {
      service.publishConversationUnread?.(key, 'archived', domainBefore ?? 'conversations');
    }
    return c.json(result);
  });

  // POST /api/sessions/:key/unarchive - Unarchive session
  authenticated.post('/api/sessions/:key/unarchive', async (c) => {
    const key = c.req.param('key');
    const result = await service.sessions.unarchive(key);
    if (result) {
      service.publishConversationUnread?.(key, 'archived', 'conversations');
    }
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
}
