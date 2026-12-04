import { abortEmbeddedRun, getEmbeddedRunByConversationId } from '../agent/embedded/runs.js';
import { getSessionInputById, getSessionInputState } from '../storage/sqlite/session-input-repository.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { TaskAllocationRepository } from '../tasks/task-allocation-repository.js';
import { TaskApplicationService } from '../tasks/task-application-service.js';
import { TaskCommandRepository } from '../tasks/task-command-repository.js';
import { TaskOriginRepository } from '../tasks/task-origin-repository.js';
import { TaskRepository } from '../tasks/task-repository.js';
import { TaskRunRepository } from '../tasks/task-run-repository.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('PersonalTaskCancel');
const pendingStops = new Set<string>();

function finalizeCancellation(runId: string | undefined): void {
  const runs = new TaskRunRepository();
  const run = runId ? runs.get(runId) : undefined;
  if (!run || !['queued', 'running', 'waiting', 'verifying', 'cancelled'].includes(run.status)) return;
  runs.resolveCancelledRunWaits(run.id, { kind: 'user' });
  if (run.status === 'cancelled') return;
  const result = new TaskApplicationService().completeRun({
    runId: run.id,
    expectedRunVersion: run.version,
    actor: { kind: 'user' },
    terminalCode: 'cancelled_by_user',
    suppressAttention: true,
    receipt: {
      status: 'cancelled',
      summary: 'Task cancelled',
      changes: [],
      evidence: [],
      verification: { status: 'unverified', checks: [] },
      remainingWork: [],
      needsUser: false,
      completionVerdict: 'not_achieved',
    },
  });
  if (!result.ok) throw new Error('Task changed while cancelling');
}

/** Close before aborting so a late router decision or receipt cannot restart the task. */
export async function cancelAssistantTask(taskId: string, conversationId: string, key: string) {
  if (!new TaskOriginRepository().owns(taskId, conversationId)) {
    throw new Error('Task does not belong to this personal conversation');
  }
  const runs = new TaskRunRepository();
  const commands = new TaskCommandRepository();
  const allocations = new TaskAllocationRepository();
  const idempotencyKey = `personal-cancel:${key}`;
  const { active, changed, targetKnown } = runSqliteWriteTransaction((db) => {
    const previous = commands.findRawCommand(idempotencyKey, db);
    if (previous) {
      if (previous.subjectId !== taskId) throw new Error('Cancellation key belongs to another Task');
      const saved = JSON.parse(previous.resultJson) as { cancellationRunId: string | null };
      if (!Object.hasOwn(saved, 'cancellationRunId')) throw new Error('Invalid cancellation receipt');
      const active = saved.cancellationRunId ? runs.get(saved.cancellationRunId) : undefined;
      finalizeCancellation(active?.id);
      return { active, changed: false, targetKnown: true };
    }
    const task = new TaskRepository().require(taskId);
    if (task.phase === 'closed' && task.resolution !== 'cancelled') throw new Error('Task is already closed');
    const run = runs.getActiveRoot(taskId) ?? (task.phase === 'closed' ? runs.getLatestRoot(taskId) : undefined);
    // Every accepted key needs a durable target, including retries while already closed.
    const result = new TaskApplicationService().execute({
      taskId,
      expectedVersion: task.version,
      idempotencyKey,
      command: { type: 'close', resolution: 'cancelled' },
      actor: { kind: 'user' },
    });
    if (!result.ok) throw new Error('Task changed while cancelling');
    commands.patchCommandResultField(idempotencyKey, '$.cancellationRunId', run?.id ?? null, db);
    allocations.cancelAll(taskId, { touchUpdatedAt: true }, db);
    finalizeCancellation(run?.id);
    return { active: run, changed: task.phase !== 'closed', targetKnown: true };
  });
  let executionStopConfirmed = targetKnown && (!active || (!active.conversationId && !active.startedAt && ['queued', 'cancelled'].includes(active.status)));
  if (active?.conversationId) {
    // Abort acknowledgement does not certify that external side effects have stopped.
    const state = getSessionInputState(active.conversationId);
    const input = state.activeInputId ? getSessionInputById(active.conversationId, state.activeInputId) : undefined;
    const embedded = getEmbeddedRunByConversationId(active.conversationId);
    const executionId = input?.taskRunId === active.id ? state.activeRunId : embedded?.runId === active.id ? active.id : undefined;
    if (executionId && !pendingStops.has(executionId)) {
      pendingStops.add(executionId);
      void abortEmbeddedRun(active.conversationId, 'user_cancelled', executionId).catch((err) => {
        log.warn({ err, taskId, runId: active.id, executionId }, 'Task cancelled; execution stop was not confirmed');
      }).finally(() => { pendingStops.delete(executionId); });
    }
    executionStopConfirmed = false;
  }
  if (changed && allocations.get(taskId)) {
    const zh = new TaskRepository().require(taskId).locale === 'zh';
    runSqliteWriteTransaction(() => allocations.publish(taskId, zh ? '任务已取消。' : 'Task cancelled.'));
  }
  return { ok: true, taskId, status: 'cancelled', executionStopConfirmed };
}
