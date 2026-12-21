import type { TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import type { TaskEvidence, TaskRunReceipt, ToolActivity, TurnOutcome } from '@xopcai/gateway-contract';
import { taskCheckId } from '@xopcai/gateway-contract';

import type { ExecutionContext } from './execution-context.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { TaskApplicationService } from './task-application-service.js';
import { TaskContextRepository } from './task-context-repository.js';
import { TaskCollaborationRepository } from './task-collaboration-repository.js';
import {
  clearTaskLiveActivity,
  recordTaskLiveResponding,
  recordTaskLiveStart,
  recordTaskLiveToolEnd,
  recordTaskLiveToolStart,
} from './task-live-activity.js';
import { TaskRepository } from './task-repository.js';
import { TaskRunRepository } from './task-run-repository.js';
import { TaskResultDeliveryRepository } from './task-result-delivery-repository.js';
import { taskInstructionSequence } from './task-instruction-sequence.js';
import { isAssistantDelegatedTask } from '../assistant/repository.js';
import { resolveTaskLocale } from './task-language.js';
import { loadTranscriptRowsForSession } from '../storage/sqlite/index.js';
import {
  ACCEPTANCE_REPAIR_READ_TOOLS,
  RECOVERY_READ_TOOLS,
  findUnconfirmedToolEffect,
  type UnconfirmedToolEffect,
} from '../agent/orchestration/turn-recovery.js';
import { isTransientProviderErrorMessage } from '../providers/model-response.js';

export class TaskRunCoordinator {
  readonly #evidence: TaskEvidence[] = [];
  readonly #application = new TaskApplicationService();
  readonly #runs = new TaskRunRepository();
  #hasDeliverables = false;
  #capturedFinalText?: string;

  readonly #taskId: string;
  readonly #zh: boolean;

  private constructor(readonly runId: string) {
    const run = this.#runs.require(runId);
    this.#taskId = run.taskId;
    this.#zh = resolveTaskLocale(new TaskRepository().require(run.taskId)) === 'zh';
  }

  static start(input: {
    runId: string;
    context: ExecutionContext;
    inputOrigin?: TurnOrigin;
    fallbackObjective: string;
    timeoutMs?: number;
  }): TaskRunCoordinator | undefined {
    if (!input.context.taskId) return undefined;
    const tasks = new TaskRepository();
    const task = tasks.get(input.context.taskId);
    if (!task || (task.phase === 'closed' && task.resolution !== 'done')) return undefined;
    const runs = new TaskRunRepository();
    if (runs.listActiveWaits(task.id).length > 0) return undefined;
    let run = runs.get(input.runId);
    if (run && (run.taskId !== task.id || run.parentRunId
      || (run.conversationId && run.conversationId !== input.context.conversationId))) return undefined;
    if (!run) {
      if (task.phase === 'closed') return undefined;
      if (runs.getActiveRoot(task.id)) return undefined;
      const agentId = task.delegateAgentId ?? input.context.agentId;
      if (!agentId) return undefined;
      run = runSqliteWriteTransaction(() => {
        if (tasks.require(task.id).version !== task.version) return undefined;
        const userInitiated = input.inputOrigin?.type === 'endpoint' || input.inputOrigin?.type === 'channel'
          || (input.inputOrigin?.type === 'system' && input.inputOrigin.source === 'cli');
        if (userInitiated) tasks.authorizeAutomaticPhase(task.id);
        else if (!tasks.automaticStartAllowed(task.id)) return undefined;
        const created = runs.create({
          id: input.runId,
          taskId: task.id,
          executorKind: 'agent',
          executorRef: { agentId },
          trigger: { kind: input.context.triggerKind },
          correlationId: input.runId,
          idempotencyKey: input.runId,
          contractVersion: task.latestContractVersion,
          conversationId: input.context.conversationId,
          retryPolicy: { maxAttempts: 3 },
        });
        if (task.phase !== 'active') {
          tasks.setLifecycle({ taskId: task.id, expectedVersion: task.version, phase: 'active', runId: created.id });
        }
        return created;
      });
      if (!run) return undefined;
    }
    const startingQueuedRun = run.status === 'queued';
    if (startingQueuedRun) {
      const context = new TaskContextRepository();
      const snapshot = context.captureSnapshot({
        ownerKind: 'task_run',
        ownerId: run.id,
        conversationId: input.context.conversationId,
        query: task.contract?.objective ?? input.fallbackObjective,
        selectedItems: context.list(task.id),
        authorizationSnapshot: { grants: context.listActiveGrants(task.id) },
      });
      const startNow = Date.now();
      const budgetDurationMs = task.contract?.delegationPolicy?.budget?.maxDurationMs;
      const durationTimeoutAt = startNow + (input.timeoutMs ?? budgetDurationMs ?? 4 * 60 * 60 * 1000);
      const effectiveTimeoutAt = task.dueAt !== undefined
        ? Math.min(durationTimeoutAt, task.dueAt)
        : durationTimeoutAt;
      run = runs.start({
        runId: run.id,
        expectedVersion: run.version,
        contextSnapshotId: snapshot.id,
        policySnapshot: { executorKind: 'agent' },
        conversationId: input.context.conversationId,
        timeoutAt: effectiveTimeoutAt,
      }) ?? run;
    }
    if (run.status === 'running') {
      recordTaskLiveStart(task.id, run.id, resolveTaskLocale(task) === 'zh');
      return new TaskRunCoordinator(run.id);
    }
    return undefined;
  }

  captureToolStart(toolName: string, activity?: ToolActivity): void {
    recordTaskLiveToolStart(this.#taskId, this.runId, toolName, activity, this.#zh);
  }

  captureToolEnd(toolName: string): void {
    recordTaskLiveToolEnd(this.#taskId, this.runId, toolName, this.#zh);
  }

  captureResponding(): void {
    recordTaskLiveResponding(this.#taskId, this.runId, this.#zh);
  }

  addEvidence(evidence: TaskEvidence): void {
    if (this.#evidence.some((item) => item.kind === evidence.kind && item.title === evidence.title)) return;
    this.#evidence.push(evidence);
  }

  capturePlan(items: Array<{ title: string; status: string }>): void {
    for (const item of items) {
      if (item.status !== 'completed') continue;
      this.addEvidence({
        kind: 'state',
        title: this.#zh ? `计划项已完成：${item.title}` : `Plan item completed: ${item.title}`,
        summary: this.#zh ? '助手已完成此计划项。' : 'The agent completed this plan item.',
        provenance: 'tool',
        strength: 'observed',
        observedAt: Date.now(),
      });
    }
  }

  captureOutcome(outcome: TurnOutcome): void {
    new TaskResultDeliveryRepository().capture(this.runId, outcome);
    this.#hasDeliverables ||= outcome.deliverables.some((item) => item.availability === 'available');
    const finalText = outcome.research?.finalText?.trim();
    if (finalText) this.#capturedFinalText = finalText;
    for (const item of outcome.evidence) {
      if (item.kind !== 'check') continue;
      this.addEvidence({
        kind: 'test',
        title: item.label,
        summary: this.#zh
          ? `最终工作区检查：${({ passed: '通过', failed: '失败', warning: '警告' })[item.status]}`
          : `Final workspace check: ${item.status}`,
        provenance: 'tool',
        strength: item.status === 'passed' ? 'verified' : 'observed',
        observedAt: Date.now(),
      });
    }
  }

  capturePatch(added: number, removed: number): void {
    this.addEvidence({
      kind: 'state',
      title: this.#zh ? '已应用变更' : 'Changes applied',
      summary: this.#zh ? `新增 ${added} 处，删除 ${removed} 处` : `${added} additions and ${removed} removals`,
      provenance: 'tool',
      strength: 'observed',
      observedAt: Date.now(),
    });
  }

  finalize(input: { status: TaskRunReceipt['status']; summary: string; assistantText?: string }): void {
    clearTaskLiveActivity(this.#taskId, this.runId);
    const run = this.#runs.get(this.runId);
    if (!run || !['running', 'waiting', 'verifying'].includes(run.status)) return;
    if (run.status === 'waiting' && run.policySnapshot?.continuation) return;
    if (run.status === 'waiting' && this.#runs.listActiveWaits(run.taskId).length > 0) return;

    const effectiveAssistantText = this.#capturedFinalText || input.assistantText;
    const hasAssistantResult = Boolean(effectiveAssistantText?.trim() && effectiveAssistantText.trim() !== 'NO_REPLY');
    const collaborationBoard = new TaskCollaborationRepository();
    const hasBoardResult = collaborationBoard.recent(run.taskId, undefined, 20)
      .some((entry) => entry.taskRunId === run.id && entry.kind === 'result');
    const task = new TaskRepository().require(run.taskId);
    const instructionSequence = taskInstructionSequence(task.id);
    const instructionsChanged = instructionSequence !== (run.instructionSequenceAtStart ?? 0);
    const emptySuccess = input.status === 'succeeded' && !hasAssistantResult && !hasBoardResult
      && !this.#hasDeliverables && this.#evidence.length === 0;
    const zh = resolveTaskLocale(task) === 'zh';
    const status = emptySuccess ? 'failed' : input.status;

    const recoveryOptions = { allowFailedReadTools: ACCEPTANCE_REPAIR_READ_TOOLS, allowMissingReadTools: RECOVERY_READ_TOOLS };
    const unconfirmedEffects: UnconfirmedToolEffect | undefined = status === 'failed' && run.conversationId
      ? findUnconfirmedToolEffect(loadTranscriptRowsForSession(run.conversationId), recoveryOptions)
      : undefined;

    const safelyRetryable = isTransientProviderErrorMessage(input.summary)
      || (emptySuccess && task.contract?.acceptancePolicy === 'verified_auto' && isAssistantDelegatedTask(task.id));
    if (status === 'failed' && safelyRetryable && !unconfirmedEffects
      && this.#runs.scheduleContinuation({
        runId: run.id,
        expectedVersion: run.version,
        reason: 'model_failure',
        message: [
          emptySuccess ? 'The previous turn did not produce a result.' : 'The previous model request failed transiently.',
          'Continue this same task from recorded completed operations. Do not replay external effects.',
          'Finish only the remaining work.',
        ].join('\n'),
      })) {
      return;
    }

    const systemSummaries: Record<string, string> = {
      'Message processed': '消息已处理',
      Interrupted: '执行已中断',
      'Agent run ended unexpectedly': '助手执行意外结束',
    };
    const resultSummary = status === 'succeeded' && hasAssistantResult
      && /^Message processed(?: successfully)?$/.test(input.summary)
      ? effectiveAssistantText!.trim()
      : input.summary;
    const summary = emptySuccess
      ? (zh ? '助手执行未返回结果或证据' : 'Agent run returned no result or evidence')
      : zh ? (systemSummaries[resultSummary] ?? resultSummary) : resultSummary;

    const achieved = status === 'succeeded' && !unconfirmedEffects;
    const deliveryEvidence: TaskEvidence[] = achieved && (task.contract?.acceptanceCriteria.length ?? 0) > 0
      ? [{
          kind: 'test',
          title: 'Task delivery',
          summary: zh ? '任务已完成执行与结果交付。' : 'Completed via direct task execution.',
          verifies: [...(task.contract?.acceptanceCriteria ?? [])],
          provenance: 'tool',
          strength: 'verified',
          observedAt: Date.now(),
        }]
      : [];
    const checks = (task.contract?.acceptanceCriteria ?? []).map((criterion, criterionIndex) => ({
      criterion,
      status: achieved ? 'passed' as const : 'unverified' as const,
      checkId: taskCheckId(task.id, run.contractVersion, criterionIndex),
      evidenceTitles: achieved
        ? ['Task delivery', ...this.#evidence.slice(0, 2).map((item) => item.title)]
        : this.#evidence.slice(0, 3).map((item) => item.title),
      method: achieved ? 'tool_verified' as const : 'unverified' as const,
      note: achieved
        ? (zh ? '任务已完成执行与结果交付。' : 'Completed via direct task execution.')
        : (zh ? '任务尚未完成。' : 'Task did not complete.'),
    }));

    this.#application.completeRun({
      runId: run.id,
      expectedRunVersion: run.version,
      resultText: effectiveAssistantText,
      ...(achieved && instructionsChanged ? { reviewedInstructionSequence: instructionSequence } : {}),
      ...(unconfirmedEffects ? { unconfirmedEffect: unconfirmedEffects } : {}),
      receipt: {
        status,
        summary,
        changes: this.#evidence.filter((item) => item.kind === 'state'),
        evidence: [...this.#evidence, ...deliveryEvidence],
        verification: {
          status: achieved ? 'passed' : 'unverified',
          checks,
        },
        remainingWork: emptySuccess
          ? [task.contract?.objective ?? (zh ? '完成任务' : 'Complete the task')]
          : [],
        needsUser: Boolean(unconfirmedEffects),
        completionVerdict: achieved ? 'achieved' : 'not_achieved',
        ...(status === 'failed' ? {
          failure: {
            code: unconfirmedEffects ? 'tool_outcome_unconfirmed' : emptySuccess ? 'empty_agent_run' : 'agent_run_failed',
            phase: 'execution',
            recoveryAction: unconfirmedEffects
              ? (zh ? '检查上次操作的实际影响后再恢复任务' : 'Confirm the previous operation effects before resuming')
              : (zh ? '使用其他可用助手或模型重试任务' : 'Retry the task run with another available Agent or model'),
          },
        } : {}),
      },
    });
  }
}
