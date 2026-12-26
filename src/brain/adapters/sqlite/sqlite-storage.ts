import { getCognitiveProfileStore } from '../../../agent/bootstrap/profile-store.js';
import { getSessionInteractionPolicy } from '../../../agent/session/interaction-policy-state.js';
import { getCognitiveSkillStore } from '../../../agent/skills/skill-store.js';
import { resolveEffectiveAgentConfigForSession } from '../../../config/agent-profile.js';
import {
  getActiveClarification,
  getClarificationResumeInput,
  isClarificationSuspended,
} from '../../../storage/sqlite/clarification-wait-repository.js';
import {
  getConnectionResumeInput,
  isConnectionSuspended,
} from '../../../storage/sqlite/connection-wait-repository.js';
import {
  appendTranscriptEntry,
  ensureSessionRecord,
  getSessionMetadata,
  isXopcDatabaseOpen,
  loadTranscriptRowsForSession,
} from '../../../storage/sqlite/index.js';
import {
  getSecretResumeInput,
  isSecretRequestSuspended,
} from '../../../storage/sqlite/secret-request-repository.js';
import { findSessionInputByRunId } from '../../../storage/sqlite/session-input-repository.js';
import {
  beginToolExecutionJournal,
  findCompletedToolJournalEntry,
  settleToolExecutionJournal,
} from '../../../storage/sqlite/tool-execution-journal-repository.js';
import { TaskConversationRepository } from '../../../tasks/task-conversation-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import type { BrainStorageProvider } from '../../storage.types.js';

function isTaskCollaborationWaitSuspendedSync(conversationId: string): boolean {
  if (!isXopcDatabaseOpen()) return false;
  const active = new TaskConversationRepository().resolveActiveExecutionSession(conversationId);
  if (!active?.runId) return false;
  const runs = new TaskRunRepository();
  if (runs.get(active.runId)?.status !== 'waiting') return false;
  return runs.listActiveWaits(active.taskId).some(
    (wait) => wait.taskRunId === active.runId
      && wait.kind === 'external_event'
      && typeof (wait.condition as { collaborationEntryId?: unknown } | undefined)?.collaborationEntryId === 'string',
  );
}

/**
 * Default single-machine `BrainStorageProvider` backed by the existing local SQLite
 * repositories. Wraps synchronous SQLite calls in async contracts with zero schema changes.
 */
export function createSqliteBrainStorageProvider(): BrainStorageProvider {
  return {
    get profiles() {
      return getCognitiveProfileStore();
    },
    get skills() {
      return getCognitiveSkillStore();
    },
    sessions: {
      async ensureSession(conversationId, cwd) {
        const record = ensureSessionRecord(conversationId, cwd);
        return {
          conversationId,
          transcriptId: record.transcriptId ?? '',
          agentId: record.agentId,
          projectId: record.projectId,
          cwd,
        };
      },
      async getMetadata(conversationId) {
        if (!isXopcDatabaseOpen()) return undefined;
        const meta = getSessionMetadata(conversationId);
        if (!meta) return undefined;
        return {
          conversationId,
          transcriptId: meta.transcriptId ?? '',
          agentId: meta.agentId,
          projectId: meta.projectId,
        };
      },
      async loadTranscriptRows(conversationId) {
        if (!isXopcDatabaseOpen()) return [];
        return loadTranscriptRowsForSession(conversationId);
      },
      async appendTranscriptRow(conversationId, row) {
        if (!isXopcDatabaseOpen()) return;
        appendTranscriptEntry(conversationId, row);
      },
      async findSessionInputByRunId(conversationId, runId) {
        if (!isXopcDatabaseOpen()) return undefined;
        const input = findSessionInputByRunId(conversationId, runId);
        if (!input) return undefined;
        return {
          id: input.id,
          runId: input.runId,
          createdAtMs: input.createdAtMs,
          clientMessageId: input.clientMessageId,
          origin: input.origin,
          restartContinuation: input.restartContinuation,
        };
      },
    },
    turnState: {
      async getInteractionPolicy(conversationId) {
        return getSessionInteractionPolicy(conversationId);
      },
      async isClarificationSuspended(conversationId, runId) {
        return isClarificationSuspended(conversationId, runId);
      },
      async getActiveClarification(conversationId) {
        const active = getActiveClarification(conversationId);
        return active ? { id: active.id, kind: active.kind } : undefined;
      },
      async isSecretRequestSuspended(conversationId, runId) {
        return isSecretRequestSuspended(conversationId, runId);
      },
      async isConnectionSuspended(conversationId, runId) {
        return isConnectionSuspended(conversationId, runId);
      },
      async isTaskWaitSuspended(conversationId) {
        return isTaskCollaborationWaitSuspendedSync(conversationId);
      },
      async getClarificationResumeInput(conversationId, runId) {
        return getClarificationResumeInput(conversationId, runId);
      },
      async getConnectionResumeInput(conversationId, runId) {
        return getConnectionResumeInput(conversationId, runId);
      },
      async getSecretResumeInput(conversationId, runId) {
        return getSecretResumeInput(conversationId, runId);
      },
      async findCompletedToolJournalEntry(params) {
        if (!isXopcDatabaseOpen()) return undefined;
        return findCompletedToolJournalEntry(params);
      },
      async beginToolExecutionJournal(params) {
        if (!isXopcDatabaseOpen()) return;
        beginToolExecutionJournal(params);
      },
      async settleToolExecutionJournal(params) {
        if (!isXopcDatabaseOpen()) return;
        settleToolExecutionJournal(params);
      },
    },
    agentConfig: {
      async resolveEffectiveRuntimeConfig(conversationId) {
        if (!isXopcDatabaseOpen() || !getSessionMetadata(conversationId)) return undefined;
        const meta = getSessionMetadata(conversationId);
        if (!meta) return undefined;
        const resolved = resolveEffectiveAgentConfigForSession(conversationId);
        const deniedTools = new Set(
          Object.entries(resolved.config.tools)
            .filter(([, policy]) => policy?.mode === 'deny')
            .map(([name]) => name),
        );
        return {
          agentId: meta.agentId,
          thinkingLevel: resolved.config.runtime.thinkingLevel,
          cloudCreditLimitPerRunMicro: resolved.config.runtime.cloudCreditLimitPerRunMicro,
          deniedTools,
        };
      },
    },
  };
}
