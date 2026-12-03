import type {
  PersonalOneShotDestination,
  PersonalOneShotDisplayState,
  PersonalOneShotFollowUpDto,
  PersonalOneShotWorkbenchAlert,
  TaskWait,
} from '@xopcai/gateway-contract';

import { runSqliteWriteTransaction } from '../../../storage/sqlite/transaction.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { resolvePersonalOwnerId } from '../../repository.js';
import {
  getAttentionSources,
  type AttentionThread,
  type Outreach,
} from '../attention-repository.js';
import { isActionableOneShotWait } from '../one-shot-coverage.js';
import {
  findLatestOutreachForThread,
  findOneShotThreadByIdAndOwner,
  findProjectNameById,
  findWorkbenchOutreachForAck,
  listTaskOneShotThreadIds,
  listUnreadWorkbenchOutreachRows,
  markWorkbenchOutreachAcknowledged,
} from '../one-shot-repository.js';
import { getProactivitySettings } from '../settings.js';

export class OneShotFollowUpValidationError extends Error {
  constructor(
    public readonly code:
      | 'personal_unavailable'
      | 'access_denied'
      | 'proactivity_disabled'
      | 'scheduler_disabled'
      | 'explicit_request_required'
      | 'task_unavailable'
      | 'wait_unavailable'
      | 'missing_check_time'
      | 'past_check_time'
      | 'invalid_valid_until',
    message: string,
  ) {
    super(message);
    this.name = 'OneShotFollowUpValidationError';
  }
}

export class OneShotFollowUpConflictError extends Error {
  constructor(
    message: string,
    public readonly followUp?: PersonalOneShotFollowUpDto,
  ) {
    super(message);
    this.name = 'OneShotFollowUpConflictError';
  }
}

export function waitSummaryText(wait: TaskWait): string {
  const question = typeof wait.condition.question === 'string' ? wait.condition.question.trim() : '';
  return (question || wait.reason || '').trim().slice(0, 600);
}

export function buildOneShotContractKey(input: {
  taskId: string;
  waitId: string;
  checkAt: number;
  validUntil: number;
  destination: PersonalOneShotDestination;
}): string {
  return `${input.taskId}:${input.waitId}:${input.checkAt}:${input.validUntil}:${input.destination}`;
}

export function oneShotWakeupKey(followUpId: string): string {
  return `follow-up:${followUpId}:check`;
}

function formatLocalTimestamp(ms: number, timezone: string, zh: boolean): string {
  try {
    return new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', {
      timeZone: timezone,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(ms);
  } catch {
    return new Date(ms).toISOString();
  }
}

export function isLikelyChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/u.test(text);
}

export function formatOneShotReminderText(input: {
  taskTitle: string;
  wait: TaskWait;
  validUntil: number;
  timezone: string;
  zh: boolean;
}): string {
  const summary = waitSummaryText(input.wait);
  const untilLabel = formatLocalTimestamp(input.validUntil, input.timezone, input.zh);
  if (input.zh) {
    const actionLabel = input.wait.kind === 'approval' ? '待你审批确认' : '仍需你确认或补充决定';
    return `「${input.taskTitle}」${actionLabel}：${summary}。本次约定跟进在 ${untilLabel} 前有效，可在原事项查看并处理。`;
  }
  const actionLabel = input.wait.kind === 'approval' ? 'still needs your approval' : 'still needs your decision';
  return `"${input.taskTitle}" ${actionLabel}: ${summary}. This follow-up remains valid until ${untilLabel}; open the task to review and respond.`;
}

function computeDisplayState(
  thread: AttentionThread,
  outreach: Outreach | undefined,
): PersonalOneShotDisplayState {
  if (thread.status === 'active') {
    return outreach?.state === 'ready' ? 'queued_delivery' : 'scheduled';
  }
  switch (thread.terminal_reason) {
    case 'delivered':
      return 'delivered';
    case 'resolved_before_check':
    case 'task_closed':
      return 'resolved_before_check';
    case 'stopped':
      return 'stopped';
    case 'expired':
      return 'expired';
    default:
      return 'ended';
  }
}

function readProjectName(projectId: string | null): string | undefined {
  if (!projectId) return undefined;
  return findProjectNameById(projectId);
}

export function getOneShotFollowUpDto(
  followUpId: string,
  ownerId: string,
  opts?: { canReadTask?: (taskId: string) => boolean },
): PersonalOneShotFollowUpDto | undefined {
  const thread = findOneShotThreadByIdAndOwner(followUpId, ownerId);
  if (!thread || !thread.task_id || !thread.wait_id || !thread.destination || thread.check_at === null || thread.valid_until === null) {
    return undefined;
  }

  const outreach = findLatestOutreachForThread(thread.id);
  const taskReadable = thread.terminal_reason !== 'access_revoked'
    && (opts?.canReadTask ? opts.canReadTask(thread.task_id) : true);
  const task = taskReadable ? new TaskRepository().get(thread.task_id) : undefined;
  const wait = taskReadable && task ? new TaskRunRepository().getWait(thread.wait_id) : undefined;
  const rawSources = taskReadable ? getAttentionSources(thread.id) : [];

  return {
    followUpId: thread.id,
    status: thread.status,
    displayState: computeDisplayState(thread, outreach),
    revision: thread.revision,
    subject: taskReadable ? thread.subject : '',
    summary: taskReadable ? thread.summary : '',
    taskId: thread.task_id,
    ...(task ? { taskTitle: task.title } : {}),
    projectId: thread.project_id,
    ...(taskReadable ? { projectName: readProjectName(thread.project_id) } : {}),
    waitId: thread.wait_id,
    ...(wait && isActionableOneShotWait(wait) ? { waitKind: wait.kind, waitSummary: waitSummaryText(wait) } : {}),
    destination: thread.destination,
    timezone: thread.timezone ?? getProactivitySettings(ownerId).timezone,
    checkAt: thread.check_at,
    validUntil: thread.valid_until,
    lastCheckedAt: thread.last_checked_at,
    lastCheckError: thread.last_check_error,
    terminalReason: thread.terminal_reason,
    conversationId: thread.conversation_id,
    outreach: outreach
      ? {
          outreachId: outreach.id,
          state: outreach.state as 'decided' | 'ready' | 'published' | 'stale' | 'cancelled',
          destination: outreach.destination,
          ...(taskReadable && outreach.text ? { text: outreach.text } : { text: null }),
          publishedAt: outreach.published_at,
          acknowledgedAt: outreach.acknowledged_at,
        }
      : null,
    sourcesAvailable: rawSources.length > 0,
    sources: rawSources.map(({ processingPolicy: _p, version: _v, ...source }) => source),
    createdAt: thread.created_at,
    updatedAt: thread.updated_at,
  };
}

export function listTaskOneShotFollowUps(
  taskId: string,
  ownerId = resolvePersonalOwnerId(),
  opts?: { canReadTask?: (taskId: string) => boolean },
): PersonalOneShotFollowUpDto[] {
  return listTaskOneShotThreadIds(ownerId, taskId)
    .map((id) => getOneShotFollowUpDto(id, ownerId, opts))
    .filter((item): item is PersonalOneShotFollowUpDto => Boolean(item));
}

export function listUnreadWorkbenchFollowUps(ownerId = resolvePersonalOwnerId()): PersonalOneShotWorkbenchAlert[] {
  const rows = listUnreadWorkbenchOutreachRows(ownerId);
  const tasks = new TaskRepository();
  return rows.flatMap((row) => {
    const task = tasks.get(row.task_id);
    if (!task) return [];
    return [{
      followUpId: row.follow_up_id,
      outreachId: row.outreach_id,
      taskId: row.task_id,
      waitId: row.wait_id,
      title: task.title || row.subject,
      text: row.text ?? row.subject,
      publishedAt: row.published_at,
    }];
  });
}

export function acknowledgeWorkbenchFollowUp(
  ownerId: string,
  outreachId: string,
  now = Date.now(),
): { ok: true; followUpId: string; taskId: string } | null {
  return runSqliteWriteTransaction((db) => {
    const row = findWorkbenchOutreachForAck(outreachId, ownerId, db);
    if (!row) return null;
    if (row.acknowledged_at === null) {
      markWorkbenchOutreachAcknowledged(outreachId, now, db);
    }
    return { ok: true, followUpId: row.follow_up_id, taskId: row.task_id };
  });
}
