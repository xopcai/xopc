import {
  isTerminalTaskStatus,
  type TaskAttentionItem,
  type TaskPresentation,
  type TaskStatus,
} from '@xopcai/gateway-contract';

import { isAssistantDelegatedTask } from '../assistant/repository.js';

import { TaskCollaborationRepository } from './task-collaboration-repository.js';
import { resolveTaskLocale } from './task-language.js';
import { TaskRepository, type TaskAggregate } from './task-repository.js';
import { isReadOnlyRetryDecision, isReadOnlyTaskRetry } from './task-retry-policy.js';
import { TaskRunRepository } from './task-run-repository.js';

export interface TaskReadModel {
  task: TaskAggregate;
  status: TaskStatus;
  presentation: TaskPresentation;
  attention: TaskAttentionItem[];
  personalAttention?: TaskAttentionItem | null;
  allowedCommands: string[];
}

export class TaskReadModelProjector {
  readonly #tasks = new TaskRepository();
  readonly #runs = new TaskRunRepository();

  get(taskId: string): TaskReadModel | undefined {
    const task = this.#tasks.get(taskId);
    return task ? this.project(task) : undefined;
  }

  project(task: TaskAggregate, now = Date.now()): TaskReadModel {
    const activeRun = this.#runs.getActiveRoot(task.id);
    const latestRun = activeRun ?? this.#runs.getLatestRoot(task.id);
    const waits = this.#runs.listActiveWaits(task.id);
    const personal = isAssistantDelegatedTask(task.id);
    const board = personal ? new TaskCollaborationRepository() : undefined;
    const paused = waits.some((wait) => wait.kind === 'paused');

    const attention: TaskAttentionItem[] = [];
    const internalQuestions = new Set<string>();
    for (const wait of waits) {
      if (wait.kind === 'external_event' && wait.condition.type === 'run_decision') {
        attention.push({ kind: 'run_decision_required', summary: wait.reason, sourceId: wait.taskRunId });
        continue;
      }
      const kind = wait.kind === 'approval'
        ? 'approval_required'
        : (wait.kind === 'user_input' || (wait.kind === 'external_event' && typeof wait.condition.collaborationEntryId === 'string'))
          ? 'input_required'
          : undefined;
      if (kind === 'input_required' && typeof wait.condition.collaborationEntryId === 'string'
        && board?.hasPendingMainQuestion(task.id, wait.condition.collaborationEntryId)) {
        internalQuestions.add(wait.id);
      }
      if (kind) attention.push({ kind, summary: wait.reason, sourceId: wait.id });
    }

    let preflightFailure = false;
    if (latestRun && latestRun.contractVersion === task.latestContractVersion && latestRun.status === 'failed') {
      const receipt = this.#runs.getReceipt(latestRun.id);
      preflightFailure = receipt?.failure?.phase === 'preflight';
      const zh = resolveTaskLocale(task) === 'zh';
      const label = zh ? '执行失败' : 'Execution failed';
      const detail = receipt?.failure?.phase === 'preflight'
        ? receipt.failure.recoveryAction
        : latestRun.terminalMessage ?? receipt?.summary;
      attention.push({
        kind: 'run_failed',
        summary: detail && !detail.trimStart().startsWith('{') ? `${label} · ${detail}` : label,
        sourceId: latestRun.id,
      });
    }

    if (task.dueAt !== undefined && !isTerminalTaskStatus(task.status) && task.dueAt < now) {
      attention.push({
        kind: 'overdue',
        summary: resolveTaskLocale(task) === 'zh' ? '任务已逾期' : 'Task is overdue',
      });
    }

    const foreground = internalQuestions.size === 0
      ? attention
      : attention.filter((item) => !item.sourceId || !internalQuestions.has(item.sourceId));

    const status = this.deriveStatus(task, activeRun, latestRun, waits, foreground);
    const hasResolvableWait = waits.some((wait) => wait.condition.type !== 'connection' && wait.condition.type !== 'run_decision');
    const allowedCommands = this.allowedCommands(status, activeRun?.status, hasResolvableWait, paused);
    const presentation = this.buildPresentation(task, status, waits, foreground, allowedCommands, latestRun);

    const visibleAttention = (isTerminalTaskStatus(status) && status !== 'failed') || paused ? [] : attention;
    const actionable = visibleAttention.length ? foreground : [];
    const personalAttention = actionable.find((item) => item.kind === 'input_required' || item.kind === 'approval_required')
      ?? actionable.find((item) => (item.kind === 'run_decision_required' && status === 'waiting_user')
        || (item.kind === 'run_failed' && preflightFailure));

    return {
      task: task.status === status ? task : { ...task, status },
      status,
      presentation,
      attention: visibleAttention,
      ...(personal ? { personalAttention: personalAttention ?? null } : {}),
      allowedCommands,
    };
  }

  private deriveStatus(
    task: TaskAggregate,
    activeRun: ReturnType<TaskRunRepository['getActiveRoot']>,
    latestRun: ReturnType<TaskRunRepository['getLatestRoot']>,
    waits: ReturnType<TaskRunRepository['listActiveWaits']>,
    foregroundAttention: TaskAttentionItem[],
  ): TaskStatus {
    if (task.status === 'cancelled') return 'cancelled';
    if (task.status === 'completed' && !activeRun && waits.length === 0) return 'completed';
    if (waits.some((wait) => wait.kind === 'paused')) return 'waiting_user';
    if (foregroundAttention.some((item) => item.kind === 'input_required' || item.kind === 'approval_required')) {
      return 'waiting_user';
    }
    if (activeRun?.status === 'running' || activeRun?.status === 'verifying') return 'running';
    if (activeRun?.status === 'queued') return 'queued';
    if (activeRun?.status === 'waiting') {
      return waits.some((wait) => wait.kind === 'approval' || wait.kind === 'user_input' || wait.kind === 'paused')
        ? 'waiting_user'
        : 'running';
    }
    if (waits.some((wait) => wait.condition.type === 'run_decision')) return 'waiting_user';
    if (task.status === 'failed' || (latestRun?.contractVersion === task.latestContractVersion && latestRun.status === 'failed')) {
      return 'failed';
    }
    if (task.status === 'completed') return 'completed';
    return task.status;
  }

  private buildPresentation(
    task: TaskAggregate,
    status: TaskStatus,
    waits: ReturnType<TaskRunRepository['listActiveWaits']>,
    attention: TaskAttentionItem[],
    commands: string[],
    latestRun: ReturnType<TaskRunRepository['getLatestRoot']>,
  ): TaskPresentation {
    if (status === 'completed') {
      return { status, primaryAction: { type: 'view_results' } };
    }
    if (status === 'cancelled') {
      return {
        status,
        ...(latestRun?.terminalMessage ? { reason: latestRun.terminalMessage } : {}),
      };
    }
    if (status === 'waiting_user') {
      const pause = waits.find((wait) => wait.kind === 'paused');
      if (pause) return { status, reason: pause.reason, primaryAction: { type: 'resume', waitId: pause.id } };
      const pending = attention.find((item) => item.kind === 'input_required' || item.kind === 'approval_required');
      if (pending?.sourceId) return { status, reason: pending.summary, primaryAction: { type: 'resolve_wait', waitId: pending.sourceId } };
      const decision = attention.find((item) => item.kind === 'run_decision_required');
      if (decision?.sourceId) {
        if (latestRun?.id === decision.sourceId && latestRun.status === 'failed' && latestRun.contractVersion === task.latestContractVersion
          && latestRun.executorKind === 'agent' && typeof latestRun.executorRef.agentId === 'string'
          && waits.every((wait) => wait.taskRunId === latestRun.id && isReadOnlyRetryDecision(wait.condition, false))
          && isReadOnlyTaskRetry(task, latestRun)) {
          return { status: 'failed', reason: decision.summary, primaryAction: { type: 'retry_run', runId: latestRun.id } };
        }
        return { status, reason: decision.summary, primaryAction: { type: 'inspect_run', runId: decision.sourceId } };
      }
      return { status, reason: waits[0]?.reason };
    }
    if (status === 'failed') {
      const failure = attention.find((item) => item.kind === 'run_failed');
      return {
        status,
        reason: failure?.summary ?? latestRun?.terminalMessage,
        primaryAction: latestRun ? { type: 'resume' } : { type: 'start' },
      };
    }
    if (status === 'running') {
      return { status, reason: waits[0]?.reason };
    }
    return {
      status: 'queued',
      ...(commands.includes('start') ? { primaryAction: { type: 'start' } } : {}),
    };
  }

  private allowedCommands(
    status: TaskStatus,
    activeRunStatus: NonNullable<ReturnType<TaskRunRepository['getActiveRoot']>>['status'] | undefined,
    hasResolvableWait: boolean,
    paused: boolean,
  ): string[] {
    if (status === 'completed') {
      return ['reopen', ...(hasResolvableWait ? ['resolve_wait'] : [])];
    }
    if (status === 'cancelled') {
      return ['reopen'];
    }
    if (status === 'failed') {
      return ['resume', 'start', 'cancel', 'revise_contract'];
    }
    const commands = ['revise_contract', 'cancel', 'complete'];
    if (!paused) commands.push('add_wait');
    if (hasResolvableWait) commands.unshift('resolve_wait');
    if (paused) commands.unshift('resume');
    if (!activeRunStatus && status === 'queued') commands.unshift('start');
    return commands;
  }
}
