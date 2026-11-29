import type {
  PersonalOneShotDestination,
  PersonalOneShotDisplayState,
  PersonalOneShotFollowUpDto,
  PersonalOneShotWorkbenchAlert,
  TaskWait,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../../../storage/sqlite/transaction.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { resolvePersonalOwnerId } from '../../repository.js';
import {
  getAttentionSources,
  type AttentionThread,
  type Outreach,
} from '../attention-sources.js';
import { isActionableOneShotWait } from '../one-shot-coverage.js';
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

function readOutreachForThread(threadId: string): Outreach | undefined {
  return getSqliteDatabase()
    .prepare('SELECT * FROM personal_outreach WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(threadId) as unknown as Outreach | undefined;
}

function readProjectName(projectId: string | null): string | undefined {
  if (!projectId) return undefined;
  const row = getSqliteDatabase()
    .prepare('SELECT name FROM projects WHERE project_id = ? LIMIT 1')
    .get(projectId) as { name?: string } | undefined;
  return row?.name?.trim() || undefined;
}

export function getOneShotFollowUpDto(
  followUpId: string,
  ownerId: string,
  opts?: { canReadTask?: (taskId: string) => boolean },
): PersonalOneShotFollowUpDto | undefined {
  const db = getSqliteDatabase();
  const thread = db
    .prepare("SELECT * FROM personal_attention_threads WHERE id = ? AND owner_id = ? AND follow_up_mode = 'one_shot'")
    .get(followUpId, ownerId) as unknown as AttentionThread | undefined;
  if (!thread || !thread.task_id || !thread.wait_id || !thread.destination || thread.check_at === null || thread.valid_until === null) {
    return undefined;
  }

  const outreach = readOutreachForThread(thread.id);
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
  const rows = getSqliteDatabase()
    .prepare(`
      SELECT id FROM personal_attention_threads
      WHERE owner_id = ? AND task_id = ? AND follow_up_mode = 'one_shot'
      ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC, updated_at DESC
      LIMIT 5
    `)
    .all(ownerId, taskId) as Array<{ id: string }>;
  return rows
    .map(row => getOneShotFollowUpDto(row.id, ownerId, opts))
    .filter((item): item is PersonalOneShotFollowUpDto => Boolean(item));
}

export function listUnreadWorkbenchFollowUps(ownerId = resolvePersonalOwnerId()): PersonalOneShotWorkbenchAlert[] {
  const rows = getSqliteDatabase()
    .prepare(`
      SELECT
        t.id AS follow_up_id,
        o.id AS outreach_id,
        t.task_id AS task_id,
        t.wait_id AS wait_id,
        t.subject AS subject,
        o.text AS text,
        o.published_at AS published_at
      FROM personal_outreach o
      JOIN personal_attention_threads t ON t.id = o.thread_id
      WHERE t.owner_id = ?
        AND t.follow_up_mode = 'one_shot'
        AND o.destination = 'workbench'
        AND o.state = 'published'
        AND o.acknowledged_at IS NULL
        AND o.published_at IS NOT NULL
      ORDER BY o.published_at DESC
      LIMIT 20
    `)
    .all(ownerId) as Array<{
      follow_up_id: string;
      outreach_id: string;
      task_id: string;
      wait_id: string;
      subject: string;
      text: string | null;
      published_at: number;
    }>;
  const tasks = new TaskRepository();
  return rows.flatMap(row => {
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
  return runSqliteWriteTransaction(db => {
    const row = db
      .prepare(`
        SELECT o.id AS outreach_id, o.acknowledged_at, t.id AS follow_up_id, t.task_id
        FROM personal_outreach o
        JOIN personal_attention_threads t ON t.id = o.thread_id
        WHERE o.id = ?
          AND t.owner_id = ?
          AND t.follow_up_mode = 'one_shot'
          AND o.destination = 'workbench'
          AND o.state = 'published'
      `)
      .get(outreachId, ownerId) as {
        outreach_id: string;
        acknowledged_at: number | null;
        follow_up_id: string;
        task_id: string;
      } | undefined;
    if (!row) return null;
    if (row.acknowledged_at === null) {
      db.prepare('UPDATE personal_outreach SET acknowledged_at = ? WHERE id = ?').run(now, outreachId);
    }
    return { ok: true, followUpId: row.follow_up_id, taskId: row.task_id };
  });
}
