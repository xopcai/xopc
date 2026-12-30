import type { ConnectionWait, TaskRetryResult, TaskRun } from '@xopcai/gateway-contract';

import { isAssistantConversation } from '../assistant/repository.js';
import type { ConnectionRecoveryService } from '../connectors/connection-recovery-service.js';
import { getConnectionWait, publishConnectionWait } from '../storage/sqlite/connection-wait-repository.js';
import { getSessionInputById } from '../storage/sqlite/session-input-repository.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { TaskApplicationService } from './task-application-service.js';
import { TaskConversationRepository } from './task-conversation-repository.js';
import { TaskOriginRepository } from './task-origin-repository.js';
import { TaskRepository } from './task-repository.js';
import { isReadOnlyRetryDecision, isReadOnlyTaskRetry } from './task-retry-policy.js';
import { TaskRunRepository } from './task-run-repository.js';

export type TaskRetryInput = {
  taskId: string;
  idempotencyKey: string;
  expectedRunId?: string;
  conversationId?: string;
};

function mapRunStatusForRetry(status: TaskRun['status']): TaskRetryResult['status'] {
  return status === 'verifying' ? 'running' : status;
}

/** Recheck a saved authorization wait, or create one new attempt of the latest failed run. */
export async function retryTask(input: TaskRetryInput, deps: {
  connectionRecovery: Pick<ConnectionRecoveryService, 'act' | 'snapshot'>;
  wake: () => void;
}): Promise<TaskRetryResult> {
  const tasks = new TaskRepository();
  const runs = new TaskRunRepository();
  const decision = runSqliteWriteTransaction<{ result: TaskRetryResult; wait?: ConnectionWait }>((db) => {
    const taskId = input.taskId;
    const task = tasks.get(taskId);
    const origin = new TaskOriginRepository().getConversationId(taskId);
    const ids = { taskId };
    const result = (status: TaskRetryResult['status'], run?: TaskRun, reason?: TaskRetryResult['reason']) =>
      ({ result: { ...ids, status, runId: run?.id, reason } satisfies TaskRetryResult });
    const withWait = (wait: ConnectionWait, run?: TaskRun) => ({
      wait,
      result: { ...ids, status: 'waiting_connection', connectionConversationId: wait.conversationId, runId: run?.id } satisfies TaskRetryResult,
    });

    if (!task || (input.conversationId && origin !== input.conversationId)) return { result: { status: 'not_found' } as const };
    const personal = Boolean(origin && isAssistantConversation(origin));
    const latest = runs.getLatestRoot(taskId);
    if (task.status === 'cancelled') return result('cancelled', latest);
    if (task.status === 'completed') {
      return result(latest?.status === 'succeeded' ? 'succeeded' : 'not_retryable', latest);
    }
    const taskWaits = runs.listActiveWaits(taskId);
    const runWait = taskWaits.find((wait) => wait.taskRunId === latest?.id && wait.condition.type === 'connection');
    const waitId = runWait?.condition.connectionWaitId;
    const wait = typeof waitId === 'string' ? getConnectionWait(waitId) : undefined;
    const key = `task-retry:${taskId}:${input.idempotencyKey}`;
    const previous = runs.getByIdempotencyKey(key);
    if (input.expectedRunId && latest?.id !== input.expectedRunId && latest?.retryOfRunId !== input.expectedRunId) return result('changed', latest);
    if (wait && wait.status !== 'closed') {
      if (readCurrentTranscriptId(db, wait.conversationId) !== wait.transcriptId) return result('changed', latest);
      return withWait(wait, latest);
    }
    if (previous) return result(mapRunStatusForRetry(previous.status), previous);
    if (!latest) return result('not_retryable');
    if (latest.status !== 'failed') return result(mapRunStatusForRetry(latest.status), latest);
    if (input.expectedRunId && latest.id !== input.expectedRunId) return result('changed', latest);
    if (latest.contractVersion !== task.latestContractVersion || latest.executorKind !== 'agent'
      || typeof latest.executorRef.agentId !== 'string') return result('not_retryable', latest);
    const readOnly = (personal || taskWaits.length > 0) && isReadOnlyTaskRetry(task, latest);
    const failedBeforeExecution = latest.startedAt === undefined && (
      runs.getReceipt(latest.id)?.failure?.phase === 'preflight'
      || (latest.terminalCode === 'dispatch_failed' && latest.terminalMessage === 'Task executor differs from the active conversation')
    );
    if (personal && !readOnly && !failedBeforeExecution) return result('not_retryable', latest, 'read_scope_unverified');
    const decisionWaits = readOnly
      ? taskWaits.filter((w) => w.taskRunId === latest.id && isReadOnlyRetryDecision(w.condition, false))
      : [];
    if (taskWaits.length !== decisionWaits.length || runs.getActiveRoot(task.id)) return result('blocked', latest, 'other_wait');

    const originalInputId = new TaskOriginRepository().getRequestInputId(task.id, db);
    const originalRequestAt = origin
      ? (originalInputId ? getSessionInputById(origin, originalInputId)?.createdAtMs : undefined) ?? task.createdAt
      : undefined;
    const started = new TaskApplicationService().execute({
      taskId: task.id,
      expectedVersion: task.version,
      idempotencyKey: key,
      command: { type: 'start', executor: { kind: 'agent', agentId: latest.executorRef.agentId } },
      retry: { runId: latest.id, readOnly, originalRequestAt, decisionWaitIds: decisionWaits.map((w) => w.id) },
      ...(latest.trigger.context && typeof latest.trigger.context === 'object' && !Array.isArray(latest.trigger.context)
        ? { triggerContext: latest.trigger.context as Record<string, unknown> } : {}),
    });
    if (!started.ok || !started.runId) return result('blocked', latest);
    const run = runs.require(started.runId);
    return result('queued', run);
  });

  if (decision.wait) {
    const { wait, result } = decision;
    publishConnectionWait(wait.conversationId);
    if (wait.status === 'open' && !wait.checking) {
      try {
        await deps.connectionRecovery.act(wait.conversationId, {
          waitId: wait.id,
          expectedTranscriptId: wait.transcriptId,
          expectedVersion: wait.version,
          idempotencyKey: `task-retry-check:${input.idempotencyKey}`,
          action: 'check',
          confirmUnchangedScope: true,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (message === 'SESSION_CHANGED') return { ...result, status: 'changed' };
        if (message !== 'WAIT_CHANGED') return { ...result, reason: 'check_failed' };
      }
    }
    const current = getConnectionWait(wait.id);
    if (current?.resolution === 'continued' && (current.status === 'closed' || current.status === 'queued')) {
      const taskId = result.taskId;
      const run = taskId ? runs.getLatestRoot(taskId) : undefined;
      deps.wake();
      const queued = current.status === 'queued' || (run?.status === 'waiting' && !runs.listActiveWaits(run.taskId).length);
      const status = queued ? 'queued' : (run ? mapRunStatusForRetry(run.status) : 'queued');
      return { taskId, runId: run?.id, status };
    }
    if (!current || current.status === 'closed' || new TaskConversationRepository().getActiveTranscriptId(wait.conversationId) !== wait.transcriptId) {
      return { ...result, status: 'changed' };
    }
    const active = deps.connectionRecovery.snapshot(wait.conversationId).wait;
    return { ...result, connectionPhase: active?.id === wait.id ? active.phase : undefined };
  }
  if (decision.result.status === 'queued') deps.wake();
  return decision.result;
}
