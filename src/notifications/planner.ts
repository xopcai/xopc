import {
  NotificationTargetSchema,
  type AgentRunEndedEvent,
  type ChatScheduleUpdatedEvent,
  type ProductNotification,
  type ProductNotificationType,
} from '@xopcai/gateway-contract';

import type { AutomationRun } from '../automations/domain/types.js';
import type { ResolvedCompliancePolicy } from '../compliance/profiles.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { markdownNotificationPreview } from './plain-text.js';

export type NotificationPlan = {
  createdAt?: number;
  dedupeKey: string;
  notification: Omit<ProductNotification, 'schemaVersion' | 'id' | 'createdAt'>;
};

type TaskPayload = {
  sourceEventId?: unknown;
  task?: { id?: unknown; title?: unknown };
  taskId?: unknown;
  waitId?: unknown;
  reason?: unknown;
  to?: unknown;
  resolution?: unknown;
};

function chatPlan(payload: unknown): NotificationPlan | null {
  if (!payload || typeof payload !== 'object') return null;
  const event = payload as Partial<AgentRunEndedEvent>;
  if (event.status !== 'success' && event.status !== 'error') return null;
  if (typeof event.runId !== 'string' || !event.runId) return null;
  const target = NotificationTargetSchema.safeParse(event.target);
  if (!target.success || target.data.kind !== 'chat' || target.data.conversationId !== event.conversationId) return null;
  const completed = event.status === 'success';
  const type: ProductNotificationType = completed ? 'chat.completed' : 'chat.failed';
  const fallback = {
    en: 'Open the conversation to review the result.',
    zh: '打开对话查看结果。',
  };
  const sessionTitle = typeof event.sessionTitle === 'string' ? event.sessionTitle.trim().slice(0, 120) : '';
  const responsePreview = completed && typeof event.responsePreview === 'string'
    ? markdownNotificationPreview(event.responsePreview, 180)
    : '';
  return {
    dedupeKey: `${type}:${event.runId}`,
    notification: {
      type,
      target: target.data,
      priority: completed ? 'normal' : 'high',
      title: completed
        ? { en: 'Response ready', zh: '回答已就绪' }
        : { en: 'Response needs attention', zh: '回答需要处理' },
      body: responsePreview
        ? { en: responsePreview, zh: responsePreview }
        : sessionTitle ? { en: sessionTitle, zh: sessionTitle } : fallback,
      payload: { runId: event.runId },
    },
  };
}

function personalReplyPlan(payload: unknown): NotificationPlan | null {
  if (!payload || typeof payload !== 'object') return null;
  const event = payload as { conversationId?: string; deliveryId?: string; text?: string; failed?: boolean; displayName?: string };
  if (typeof event.conversationId !== 'string' || !event.conversationId
    || typeof event.deliveryId !== 'string' || !event.deliveryId.startsWith('reply:')) return null;
  const preview = markdownNotificationPreview(typeof event.text === 'string' ? event.text : '', 180);
  const displayName = typeof event.displayName === 'string' ? event.displayName.trim().slice(0, 120) : '';
  return {
    dedupeKey: `assistant.reply:${event.deliveryId}`,
    notification: {
      type: event.failed === true ? 'chat.failed' : 'chat.completed',
      target: { kind: 'chat', conversationId: event.conversationId, assistant: true },
      priority: event.failed === true ? 'high' : 'normal',
      title: { en: displayName || 'Personal AI', zh: displayName || 'Personal AI' },
      body: preview ? { en: preview, zh: preview } : { en: 'Your task result is ready.', zh: '你的任务有了新结果。' },
      payload: { deliveryId: event.deliveryId },
    },
  };
}

export function isTaskInputNotificationActionable(notification: Pick<ProductNotification, 'type' | 'target' | 'payload'>): boolean {
  const waitId = notification.payload?.waitId;
  if (notification.type !== 'task.needs_input' || notification.target.kind !== 'task'
    || typeof waitId !== 'string' || !isXopcDatabaseOpen()) return true;
  return Boolean(getSqliteDatabase().prepare("SELECT 1 FROM task_waits WHERE task_id = ? AND wait_id = ? AND status = 'active'")
    .get(notification.target.taskId, waitId));
}

function taskPlan(payload: unknown): NotificationPlan | null {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload as TaskPayload;
  const taskId = typeof data.task?.id === 'string'
    ? data.task.id
    : typeof data.taskId === 'string' ? data.taskId : '';
  const sourceEventId = typeof data.sourceEventId === 'string' ? data.sourceEventId : '';
  if (!taskId || !sourceEventId) return null;
  const type: ProductNotificationType | undefined = data.reason === 'blocked'
    ? 'task.blocked'
    : data.reason === 'failed'
      ? 'task.failed'
    : data.reason === 'user_input' || data.reason === 'approval'
      ? 'task.needs_input'
      : data.to === 'closed' && data.resolution === 'done'
        ? 'task.completed'
        : undefined;
  if (!type) return null;
  const waitId = typeof data.waitId === 'string' ? data.waitId : undefined;
  if (type === 'task.needs_input' && waitId && isXopcDatabaseOpen()) {
    const browserWait = getSqliteDatabase()
      .prepare("SELECT json_extract(condition_json, '$.browserAssistanceId') AS assistanceId FROM task_waits WHERE task_id = ? AND wait_id = ?")
      .get(taskId, waitId) as { assistanceId: string | null } | undefined;
    // Browser takeover waits publish a dedicated high-priority browser assistance notification with direct WebRTC route.
    if (browserWait?.assistanceId) return null;
  }
  const target = { kind: 'task' as const, taskId };
  const notificationPayload = { taskId, sourceEventId, ...(waitId ? { waitId } : {}) };
  if (!isTaskInputNotificationActionable({ type, target, payload: notificationPayload })) return null;
  const taskTitle = typeof data.task?.title === 'string' ? data.task.title.trim().slice(0, 120) : '';
  const title = type === 'task.needs_input'
    ? { en: 'Action needed', zh: '需要你的操作' }
    : type === 'task.blocked'
      ? { en: 'Task blocked', zh: '任务受阻' }
      : type === 'task.failed'
        ? { en: 'Task failed', zh: '任务失败' }
      : { en: 'Task completed', zh: '任务已完成' };
  return {
    dedupeKey: `${type}:${sourceEventId}`,
    notification: {
      type,
      target,
      priority: type === 'task.completed' ? 'normal' : 'high',
      title,
      ...(taskTitle ? { body: { en: taskTitle, zh: taskTitle } } : {}),
      payload: notificationPayload,
    },
  };
}

function automationPlan(payload: unknown): NotificationPlan | null {
  if (!payload || typeof payload !== 'object') return null;
  const event = payload as {
    run?: AutomationRun;
    notificationPolicy?: 'attention' | 'all' | 'none';
    requiresAttention?: boolean;
  };
  if (event.notificationPolicy === 'none') return null;
  if (event.notificationPolicy === 'attention' && event.requiresAttention !== true) return null;
  const run = event.run;
  if (!run || (run.status !== 'failed' && run.status !== 'timeout' && run.status !== 'succeeded')) return null;
  const completed = run.status === 'succeeded';
  const type: ProductNotificationType = completed ? 'automation.completed' : 'automation.failed';
  return {
    dedupeKey: `${type}:${run.id}`,
    notification: {
      type,
      target: { kind: 'automation_run', automationId: run.automationId, runId: run.id },
      priority: completed ? 'normal' : 'high',
      title: completed
        ? { en: `${run.automationName} · Completed`, zh: `${run.automationName} · 已完成` }
        : { en: `${run.automationName} · Needs attention`, zh: `${run.automationName} · 需要处理` },
      body: {
        en: completed ? (run.summary || run.automationName).slice(0, 180) : 'This run did not finish. Open it to see the reason and fix it in chat.',
        zh: completed ? (run.summary || run.automationName).slice(0, 180) : '这次运行未完成，打开查看原因，或通过对话修复。',
      },
      payload: { automationId: run.automationId, runId: run.id },
    },
  };
}

function chatSchedulePlan(payload: unknown): NotificationPlan | null {
  if (!payload || typeof payload !== 'object') return null;
  const event = payload as Partial<ChatScheduleUpdatedEvent>;
  const conversationId = typeof event.conversationId === 'string' ? event.conversationId.trim() : '';
  const schedule = event.schedule;
  const latestRun = event.latestRun ?? null;
  if (!conversationId || !schedule || typeof schedule.id !== 'string') return null;
  if (schedule.status === 'draft' || schedule.status === 'cancelled') return null;

  const target = { kind: 'chat' as const, conversationId };

  if (
    latestRun?.decision === 'stop'
    || (latestRun?.stoppedSchedule === true && schedule.status === 'completed')
  ) {
    const detail = markdownNotificationPreview(
      latestRun?.stopReason || schedule.stoppedReason || latestRun?.watcherSummary || '',
      180,
    );
    return {
      dedupeKey: `chat_schedule.stopped:${latestRun?.id ?? `${schedule.id}:${schedule.stoppedAtMs ?? schedule.updatedAtMs}`}`,
      notification: {
        type: 'chat.completed',
        target,
        priority: 'normal',
        title: { en: 'Watch completed', zh: '定时跟进已自动停止' },
        body: detail
          ? { en: detail, zh: detail }
          : { en: 'The stop condition was satisfied.', zh: '已满足停止条件，跟进自动结束。' },
        payload: {
          scheduleId: schedule.id,
          ...(latestRun?.id ? { runId: latestRun.id } : {}),
          scheduleOutcome: 'stopped',
        },
      },
    };
  }

  if (
    latestRun?.status === 'failed'
    || (schedule.status === 'paused' && schedule.stoppedBy === 'consecutive_failures')
  ) {
    const pausedByFailures = schedule.status === 'paused' && schedule.stoppedBy === 'consecutive_failures';
    const detail = markdownNotificationPreview(
      latestRun?.error || schedule.stoppedReason || '',
      180,
    );
    return {
      dedupeKey: `chat_schedule.failed:${latestRun?.id ?? `${schedule.id}:${schedule.updatedAtMs}`}`,
      notification: {
        type: 'chat.failed',
        target,
        priority: 'high',
        title: pausedByFailures
          ? { en: 'Watch paused after failures', zh: '定时跟进因检查失败已暂停' }
          : { en: 'Watch check failed', zh: '跟进检查失败' },
        body: detail
          ? { en: detail, zh: detail }
          : { en: 'Open the conversation to inspect the watch log.', zh: '打开对话查看检查记录与错误原因。' },
        payload: {
          scheduleId: schedule.id,
          ...(latestRun?.id ? { runId: latestRun.id } : {}),
          scheduleOutcome: 'failed',
        },
      },
    };
  }

  if (schedule.status === 'expired' && schedule.stoppedBy === 'expired') {
    const detail = markdownNotificationPreview(schedule.stoppedReason || '', 180);
    return {
      dedupeKey: `chat_schedule.expired:${schedule.id}:${schedule.stoppedAtMs ?? schedule.updatedAtMs}`,
      notification: {
        type: 'chat.completed',
        target,
        priority: 'normal',
        title: { en: 'Watch expired', zh: '定时跟进已到期结束' },
        body: detail
          ? { en: detail, zh: detail }
          : { en: 'Reached configured expiration window.', zh: '已到达设定的有效期，跟进自动结束。' },
        payload: {
          scheduleId: schedule.id,
          scheduleOutcome: 'expired',
        },
      },
    };
  }

  if (
    schedule.mode === 'watch'
    && latestRun?.decision === 'dispatch'
    && (latestRun.status === 'running' || latestRun.status === 'succeeded')
  ) {
    const detail = markdownNotificationPreview(latestRun.watcherSummary || latestRun.summary || '', 180);
    return {
      dedupeKey: `chat_schedule.dispatched:${latestRun.id}`,
      notification: {
        type: 'chat.completed',
        target,
        priority: 'normal',
        title: { en: 'Watch detected changes', zh: '定时跟进发现新变化' },
        body: detail
          ? { en: detail, zh: detail }
          : { en: 'Sent a follow-up update to the conversation.', zh: '已派发最新变化到当前对话处理。' },
        payload: {
          scheduleId: schedule.id,
          runId: latestRun.id,
          scheduleOutcome: 'dispatched',
        },
      },
    };
  }

  return null;
}

const AIGC_EXCERPT_NOTIFICATION_TYPES = new Set<ProductNotificationType>([
  'chat.completed',
  'automation.completed',
]);

function prefixAigcTag(text: string, prefix: string): string {
  const trimmed = text.trim();
  if (!trimmed) return text;
  if (trimmed.startsWith(prefix)) return trimmed;
  return `${prefix} ${trimmed}`;
}

/**
 * Apply TC260 Intelligent Dialogue §7.2a background excerpt tagging when
 * `policy.chat.backgroundNotificationTag` is enabled. Pure status/action alerts
 * (e.g. `task.needs_input`, `browser.assistance`) are left untagged.
 */
export function applyComplianceToNotificationPlan(
  plan: NotificationPlan,
  policy?: ResolvedCompliancePolicy,
): NotificationPlan {
  if (!policy?.chat.backgroundNotificationTag) return plan;
  if (!AIGC_EXCERPT_NOTIFICATION_TYPES.has(plan.notification.type)) return plan;
  if (plan.notification.payload?.scheduleOutcome === 'expired') return plan;
  if (!plan.notification.body) return plan;
  return {
    ...plan,
    notification: {
      ...plan.notification,
      body: {
        en: prefixAigcTag(plan.notification.body.en, '[AI-generated]'),
        zh: prefixAigcTag(plan.notification.body.zh, '[AI生成]'),
      },
      payload: {
        ...(plan.notification.payload ?? {}),
        aigc: true,
      },
    },
  };
}

export function notificationPlanFromGatewayEvent(
  type: string,
  payload: unknown,
  compliancePolicy?: ResolvedCompliancePolicy,
): NotificationPlan | null {
  let plan: NotificationPlan | null = null;
  if (type === 'assistant.reply.delivered') plan = personalReplyPlan(payload);
  else if (type === 'agent.run.ended') plan = chatPlan(payload);
  else if (type === 'session.schedule.updated') plan = chatSchedulePlan(payload);
  else if (type === 'task.attention_required.v2' || type === 'task.phase_changed.v2') plan = taskPlan(payload);
  else if (type === 'automation.run.completed') plan = automationPlan(payload);
  return plan ? applyComplianceToNotificationPlan(plan, compliancePolicy) : null;
}
