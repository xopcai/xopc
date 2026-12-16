import { randomUUID } from 'node:crypto';

import type {
  TaskOutboxDecisionResult,
  TaskOutboxItem,
  TaskOutboxStatus,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import { TaskCollaborationRepository } from './task-collaboration-repository.js';
import { TaskOutboxRepository, type StageOutboxItemInput } from './task-outbox-repository.js';

const log = createLogger('TaskOutboxService');

export type TaskOutboxToolExecutor = (
  item: TaskOutboxItem,
  effectiveArgs: Record<string, unknown>,
) => Promise<unknown>;

export class TaskOutboxService {
  readonly #repo = new TaskOutboxRepository();
  readonly #collaboration = new TaskCollaborationRepository();

  stage(input: StageOutboxItemInput): { item: TaskOutboxItem; created: boolean } {
    if (input.toolName === 'github_review_reply') throw new Error('Requires a dedicated review approval');
    const result = this.#repo.stage(input);
    if (result.created) {
      try {
        this.#collaboration.append({
          taskId: result.item.taskId,
          taskRunId: result.item.taskRunId,
          authorKind: 'system',
          authorId: 'task-outbox',
          kind: 'progress',
          body: `[Outbox staged] ${result.item.category}:${result.item.toolName} — ${result.item.targetSummary}`,
          idempotencyKey: `outbox-stage:${result.item.id}`,
        });
      } catch (err) {
        log.warn({ err, outboxId: result.item.id, taskId: result.item.taskId }, 'Failed to append outbox stage audit entry');
      }
    }
    return result;
  }

  // The caller consumes the approval in the same SQLite transaction.
  reserveReviewReply(input: Omit<StageOutboxItemInput, 'category' | 'toolName'>): string {
    const { item, created } = this.#repo.stage({
      ...input, category: 'external_doc', toolName: 'github_review_reply',
    });
    if (!created || !getSqliteDatabase().prepare(
      "UPDATE task_outbox_items SET status='executing',decided_at=? WHERE id=? AND status='pending'",
    ).run(Date.now(), item.id).changes) {
      throw new Error('Reply already reserved');
    }
    return item.id;
  }

  completeReviewReply(id: string, receipt: unknown) {
    if (this.#repo.get(id)?.toolName === 'github_review_reply') this.#repo.markExecuted(id, receipt);
  }

  get(id: string): TaskOutboxItem | undefined {
    return this.#repo.get(id);
  }

  list(query: { taskId?: string; status?: TaskOutboxStatus; limit?: number } = {}): {
    items: TaskOutboxItem[];
    pendingCount: number;
  } {
    return {
      items: this.#repo.list(query),
      pendingCount: this.#repo.countPending(query.taskId),
    };
  }

  countPending(taskId?: string): number {
    return this.#repo.countPending(taskId);
  }

  async approveAndExecute(input: {
    id: string;
    editedArgs?: Record<string, unknown>;
    decisionNote?: string;
    actorId?: string;
    executor: TaskOutboxToolExecutor;
  }): Promise<TaskOutboxDecisionResult> {
    const existing = this.#repo.get(input.id);
    if (!existing) {
      return { id: input.id, ok: false, reason: 'not_found', error: 'Outbox item not found' };
    }
    if (input.editedArgs && existing.toolName === 'xopc_tool_execute') {
      const origRef = typeof existing.args.toolRef === 'string' ? existing.args.toolRef : undefined;
      const nextRef = typeof input.editedArgs.toolRef === 'string' ? input.editedArgs.toolRef : undefined;
      if (origRef && nextRef && origRef !== nextRef) {
        return {
          id: input.id,
          ok: false,
          item: existing,
          reason: 'invalid_edit',
          error: `Cannot change target toolRef from "${origRef}" to "${nextRef}" during outbox approval`,
        };
      }
    }
    const claimed = this.#repo.claimForExecution({
      id: input.id,
      editedArgs: input.editedArgs,
      decisionNote: input.decisionNote,
    });
    if (!claimed) {
      return {
        id: input.id,
        ok: false,
        item: this.#repo.get(input.id),
        reason: 'conflict',
        error: `Outbox item is already ${existing.status}`,
      };
    }

    const effectiveArgs = claimed.editedArgs ?? claimed.args;
    try {
      const executionResult = await input.executor(claimed, effectiveArgs);
      const finalized = this.#repo.markExecuted(claimed.id, executionResult) ?? this.#repo.get(claimed.id)!;
      this.recordAudit(finalized, 'ack', input.actorId ?? 'user',
        `[Outbox approved & executed] ${finalized.category}:${finalized.toolName} — ${finalized.targetSummary}${finalized.decisionNote ? ` (${finalized.decisionNote})` : ''}`);
      log.info({ outboxId: finalized.id, taskId: finalized.taskId, toolName: finalized.toolName }, 'Executed approved outbox item');
      return { id: finalized.id, ok: true, item: finalized };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const failed = this.#repo.markFailed(claimed.id, errorMessage) ?? this.#repo.get(claimed.id)!;
      this.recordAudit(failed, 'failure', input.actorId ?? 'user',
        `[Outbox execution failed] ${failed.category}:${failed.toolName} — ${errorMessage}`);
      log.warn({ err: error, outboxId: failed.id, taskId: failed.taskId, toolName: failed.toolName }, `Approved outbox execution failed: ${errorMessage}`);
      return { id: failed.id, ok: false, item: failed, reason: 'execution_failed', error: errorMessage };
    }
  }

  discard(input: {
    id: string;
    decisionNote?: string;
    actorId?: string;
  }): TaskOutboxDecisionResult {
    const existing = this.#repo.get(input.id);
    if (!existing) {
      return { id: input.id, ok: false, reason: 'not_found', error: 'Outbox item not found' };
    }
    const discarded = this.#repo.discard(input.id, input.decisionNote);
    if (!discarded) {
      return {
        id: input.id,
        ok: false,
        item: this.#repo.get(input.id),
        reason: 'conflict',
        error: `Outbox item is already ${existing.status}`,
      };
    }
    this.recordAudit(discarded, 'ack', input.actorId ?? 'user',
      `[Outbox discarded] ${discarded.category}:${discarded.toolName} — ${discarded.targetSummary}${discarded.decisionNote ? ` (${discarded.decisionNote})` : ''}`);
    return { id: discarded.id, ok: true, item: discarded };
  }

  async batchDecide(input: {
    ids: readonly string[];
    decision: 'approve' | 'discard';
    decisionNote?: string;
    actorId?: string;
    executor?: TaskOutboxToolExecutor;
  }): Promise<TaskOutboxDecisionResult[]> {
    const results: TaskOutboxDecisionResult[] = [];
    for (const id of [...new Set(input.ids)]) {
      if (input.decision === 'discard') {
        results.push(this.discard({ id, decisionNote: input.decisionNote, actorId: input.actorId }));
      } else {
        if (!input.executor) {
          results.push({ id, ok: false, reason: 'executor_unavailable', error: 'No outbox executor configured' });
        } else {
          results.push(await this.approveAndExecute({
            id,
            decisionNote: input.decisionNote,
            actorId: input.actorId,
            executor: input.executor,
          }));
        }
      }
    }
    return results;
  }

  reconcileStaleExecuting(staleAfterMs = 5 * 60 * 1000, now = Date.now()): number {
    return this.#repo.reconcileStaleExecuting(now - Math.max(0, staleAfterMs), now);
  }

  private recordAudit(
    item: TaskOutboxItem,
    kind: 'ack' | 'failure',
    actorId: string,
    body: string,
  ): void {
    try {
      this.#collaboration.append({
        taskId: item.taskId,
        taskRunId: item.taskRunId,
        authorKind: 'user',
        authorId: actorId,
        kind,
        body,
        idempotencyKey: `outbox-decision:${item.id}:${item.status}:${randomUUID().slice(0, 8)}`,
      });
    } catch (err) {
      log.warn({ err, outboxId: item.id, taskId: item.taskId }, 'Failed to append outbox decision audit entry');
    }
  }
}
