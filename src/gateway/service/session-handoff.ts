import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { normalizeAgentId, resolveAgentWorkspaceDir } from '../../agent/agent-scope.js';
import {
  getExternalAgent,
  getExternalAgentDriver,
  hasActiveExternalTurn,
} from '../../agent/external/index.js';
import { isPersonalConversation } from '../../personal-agent/repository.js';
import { getProjectForSession } from '../../projects/workspace.js';
import { resolveAgentIdFromConversationId } from '../../routing/agent-session-key.js';
import { buildPortableSessionHandoff } from '../../session/handoff-context.js';
import type { SessionIndex } from '../../session/manager.js';
import { projectWorkspacePath } from '../../session/session-workspace.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';
import { loadCompactionSourceSnapshot } from '../../storage/sqlite/transcript-repository.js';
import { createLogger } from '../../utils/logger.js';
import { externalAgentAccessError } from '../security/external-agent-access.js';
import type { GatewayPrincipal } from '../security/gateway-principal.js';

const log = createLogger('Gateway:SessionHandoff');

export type SessionHandoffErrorCode =
  | 'NOT_FOUND'
  | 'BAD_REQUEST'
  | 'EMPTY_SESSION'
  | 'FORBIDDEN'
  | 'SESSION_BUSY'
  | 'PRIVACY_CONFIRMATION_REQUIRED';

export class SessionHandoffError extends Error {
  constructor(
    public readonly code: SessionHandoffErrorCode,
    message: string,
    public readonly status: 400 | 403 | 404 | 409,
  ) {
    super(message);
    this.name = 'SessionHandoffError';
  }
}

export interface PerformSessionHandoffInput {
  sessionIndex: SessionIndex;
  sourceConversationId: string;
  targetAgentId: string;
  confirmRestrictedContext?: boolean;
  throughTurnId?: string;
  principal?: GatewayPrincipal;
  getActiveWebchatRunId: (conversationId: string) => string | undefined;
}

export async function performSessionHandoff(input: PerformSessionHandoffInput): Promise<{
  conversationId: string;
  sourceConversationId: string;
  sourceAgentId: string;
  targetAgentId: string;
  selectedCount: number;
  omittedCount: number;
}> {
  const sourceKey = input.sourceConversationId.trim();
  if (!sourceKey) {
    throw new SessionHandoffError('BAD_REQUEST', 'Source conversation id is required', 400);
  }
  if (isPersonalConversation(sourceKey)) {
    throw new SessionHandoffError('FORBIDDEN', 'Personal AI conversation cannot be handed off', 403);
  }

  const source = await input.sessionIndex.getSessionMetadata(sourceKey);
  if (!source) {
    throw new SessionHandoffError('NOT_FOUND', `Session not found: ${sourceKey}`, 404);
  }
  if (source.sessionType !== 'chat') {
    throw new SessionHandoffError('BAD_REQUEST', 'Only chat sessions can be handed off', 400);
  }

  if (input.getActiveWebchatRunId(sourceKey)?.trim() || hasActiveExternalTurn(sourceKey)) {
    throw new SessionHandoffError(
      'SESSION_BUSY',
      'Cannot hand off while a turn is currently running in this session',
      409,
    );
  }

  const targetAgentId = normalizeAgentId(input.targetAgentId);
  const sourceAgentId = normalizeAgentId(
    source.routing?.agentId?.trim() || source.agentId || resolveAgentIdFromConversationId(sourceKey),
  );
  if (!targetAgentId) {
    throw new SessionHandoffError('BAD_REQUEST', 'targetAgentId is required', 400);
  }
  if (targetAgentId === sourceAgentId) {
    throw new SessionHandoffError('BAD_REQUEST', 'Target agent must be different from the current session agent', 400);
  }

  const catalog = new AgentCatalogRepository();
  const targetStored = catalog.get(targetAgentId);
  if (!targetStored || !targetStored.enabled || targetStored.provisioningState !== 'ready') {
    throw new SessionHandoffError('NOT_FOUND', `Target agent not available: ${targetAgentId}`, 404);
  }
  const sourceStored = catalog.get(sourceAgentId, { includeDeleted: true });

  const targetExternal = getExternalAgent(targetAgentId);
  if (input.principal) {
    const accessErr = externalAgentAccessError(targetExternal, input.principal);
    if (accessErr) {
      throw new SessionHandoffError('FORBIDDEN', accessErr, 403);
    }
  }

  const sourceConfig = getSessionConfig(sourceKey);
  const requiresPrivacyConfirmation = Boolean(
    (targetExternal && (targetExternal.execution.contextAccess ?? 'read_only') === 'off')
    || sourceConfig?.userContextMode === 'temporary'
    || sourceConfig?.userContextMode === 'off',
  );
  if (requiresPrivacyConfirmation && input.confirmRestrictedContext !== true) {
    throw new SessionHandoffError(
      'PRIVACY_CONFIRMATION_REQUIRED',
      'Explicit confirmation is required before sharing restricted or temporary session context with this agent',
      409,
    );
  }

  const snapshot = loadCompactionSourceSnapshot(sourceKey);
  if (!snapshot || snapshot.entries.length === 0) {
    throw new SessionHandoffError('EMPTY_SESSION', 'Session has no messages to hand off', 400);
  }

  const targetKey = randomUUID();
  const chatId = `chat_${randomUUID()}`;
  const createdAt = new Date().toISOString();
  const sourceAgentName = sourceStored?.profile?.name?.trim() || undefined;
  const targetAgentName = targetStored.profile?.name?.trim() || undefined;

  const handoff = buildPortableSessionHandoff({
    sourceConversationId: sourceKey,
    sourceTranscriptId: snapshot.transcriptId,
    sourceSessionName: source.name,
    sourceAgentId,
    sourceAgentName,
    targetConversationId: targetKey,
    targetAgentId,
    targetAgentName,
    entries: snapshot.entries,
    throughTurnId: input.throughTurnId,
    createdAt,
  });

  if (!handoff) {
    throw new SessionHandoffError('EMPTY_SESSION', 'Session has no visible conversation turns to hand off', 400);
  }

  const project = source.projectId ? getProjectForSession(sourceKey) : null;
  const preservedOverride = !source.projectId ? sourceConfig?.workingDirectoryOverride?.trim() : undefined;
  const targetCwd =
    projectWorkspacePath(project)
    || preservedOverride
    || resolveAgentWorkspaceDir(targetAgentId);

  if (targetExternal) {
    const driver = getExternalAgentDriver(targetExternal.execution.kind);
    if (driver.capabilities.requiresWorkspace && !targetCwd.trim()) {
      throw new SessionHandoffError('BAD_REQUEST', `${driver.label} requires a valid workspace directory`, 400);
    }
  }
  await mkdir(targetCwd, { recursive: true }).catch(() => {});

  const inheritedTags = (source.tags ?? []).filter((tag) => tag !== 'fork');
  const nextTags = [...new Set([...inheritedTags, 'handoff'])];

  await input.sessionIndex.createSessionFromRows({
    targetKey,
    cwd: targetCwd,
    metadata: {
      agentId: targetAgentId,
      ...(source.name?.trim() ? { name: source.name.trim() } : {}),
      sourceChannel: 'webchat',
      sourceChatId: `default:direct:${chatId}`,
      sessionType: 'chat',
      tags: nextTags,
      ...(source.projectId ? { projectId: source.projectId } : {}),
      parentConversationId: sourceKey,
      hiddenFromSessionList: false,
      routing: {
        agentId: targetAgentId,
        source: 'webchat',
        accountId: 'default',
        peerKind: 'direct',
        peerId: chatId,
      },
      customData: {
        handoffFrom: {
          conversationId: sourceKey,
          agentId: sourceAgentId,
          ...(sourceAgentName ? { agentName: sourceAgentName } : {}),
          ...(source.name?.trim() ? { name: source.name.trim() } : {}),
          ...(handoff.stats.contextPreview ? { contextPreview: handoff.stats.contextPreview } : {}),
          createdAt,
          selectedCount: handoff.stats.selectedCount,
          omittedCount: handoff.stats.omittedCount,
        },
      },
    },
    rows: [handoff.originEntry, handoff.incomingContextEntry],
    config: {
      ...(preservedOverride ? { workingDirectoryOverride: preservedOverride } : {}),
      ...(sourceConfig?.responseLanguage ? { responseLanguage: sourceConfig.responseLanguage } : {}),
      ...(sourceConfig?.userContextMode ? { userContextMode: sourceConfig.userContextMode } : {}),
    },
  });

  try {
    await input.sessionIndex.appendTranscriptContextEntry(sourceKey, handoff.outgoingContextEntry);
    const latestSource = await input.sessionIndex.getSessionMetadata(sourceKey);
    const prevHandoffs = Array.isArray(latestSource?.customData?.handoffs)
      ? latestSource.customData.handoffs
      : [];
    await input.sessionIndex.patchSession(sourceKey, {
      customData: {
        handoffs: [
          ...prevHandoffs.slice(-19),
          {
            conversationId: targetKey,
            targetAgentId,
            ...(targetAgentName ? { targetAgentName } : {}),
            createdAt,
          },
        ],
      },
    });
  } catch (err) {
    log.warn(
      { err, sourceConversationId: sourceKey, targetConversationId: targetKey, phase: 'handoff_source_audit' },
      'Created handoff target session but failed to record outgoing handoff audit on source session',
    );
  }

  log.info(
    {
      sourceConversationId: sourceKey,
      targetConversationId: targetKey,
      sourceAgentId,
      targetAgentId,
      selectedCount: handoff.stats.selectedCount,
      omittedCount: handoff.stats.omittedCount,
      phase: 'session_handoff',
    },
    `Handed off session from ${sourceAgentId} to ${targetAgentId}`,
  );

  return {
    conversationId: targetKey,
    sourceConversationId: sourceKey,
    sourceAgentId,
    targetAgentId,
    selectedCount: handoff.stats.selectedCount,
    omittedCount: handoff.stats.omittedCount,
  };
}
