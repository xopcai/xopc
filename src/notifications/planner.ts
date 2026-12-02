import {
  NotificationTargetSchema,
  type AgentRunEndedEvent,
  type ChatScheduleUpdatedEvent,
  type ProductNotification,
  type ProductNotificationType,
} from '@xopcai/gateway-contract';

import type { AutomationRun } from '../automations/domain/types.js';
import { hasCoveringOneShotFollowUp } from '../personal-agent/proactivity/one-shot-follow-up.js';
import { resolvePersonalOwnerId } from '../personal-agent/repository.js';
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
    dedupeKey: `personal.reply:${event.deliveryId}`,
    notification: {
      type: event.failed === true ? 'chat.failed' : 'chat.completed',
      target: { kind: 'chat', conversationId: event.conversationId, personal: true },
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
  const target = { kind: 'task' as const, taskId };
  const notificationPayload = { taskId, sourceEventId, ...(waitId ? { waitId } : {}) };
  if (!isTaskInputNotificationActionable({ type, target, payload: notificationPayload })) return null;
  if (type === 'task.needs_input' && isXopcDatabaseOpen()) {
    if (hasCoveringOneShotFollowUp(resolvePersonalOwnerId(), taskId, waitId)) return null;
  }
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

function workDiscoveryPlan(
  eventType: 'work-discovery.completed' | 'work-discovery.failed',
  payload: unknown,
): NotificationPlan | null {
  if (!payload || typeof payload !== 'object') return null;
  const event = payload as { runId?: unknown; conversationId?: unknown; status?: unknown };
  const completed = eventType === 'work-discovery.completed';
  if (
    typeof event.runId !== 'string'
    || !event.runId
    || typeof event.conversationId !== 'string'
    || !event.conversationId
    || event.status !== (completed ? 'completed' : 'failed')
  ) return null;
  const type: ProductNotificationType = completed
    ? 'work_discovery.completed'
    : 'work_discovery.failed';
  return {
    dedupeKey: `${type}:${event.runId}`,
    notification: {
      type,
      target: { kind: 'work_discovery', runId: event.runId, conversationId: event.conversationId },
      priority: completed ? 'normal' : 'high',
      title: completed
        ? { en: 'Understanding updated', zh: '用户理解已更新' }
        : { en: 'Understanding needs attention', zh: '用户理解需要处理' },
      body: completed
        ? { en: 'See what xopc learned. You can edit or delete it anytime.', zh: '理解已自动整理，可随时查看、修改或删除。' }
        : { en: 'Open user understanding to review or retry.', zh: '打开用户理解，查看详情或重试。' },
      payload: { runId: event.runId },
    },
  };
}

function homeOpportunityPlan(payload: unknown): NotificationPlan | null {
  if (!payload || typeof payload !== 'object') return null;
  const event = payload as {
    notificationKey?: unknown;
    opportunityId?: unknown;
    title?: unknown;
  };
  if (typeof event.notificationKey !== 'string' || !event.notificationKey
    || typeof event.opportunityId !== 'string' || !event.opportunityId
    || typeof event.title !== 'string' || !event.title.trim()) return null;
  const body = event.title.trim().slice(0, 180);
  return {
    dedupeKey: `home.opportunity:${event.notificationKey}`,
    notification: {
      type: 'home.opportunity',
      target: { kind: 'home' },
      priority: 'high',
      title: { en: 'A timely next step is ready', zh: '有一项值得现在推进的事情' },
      body: { en: body, zh: body },
      payload: { opportunityId: event.opportunityId },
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
        title: { en: 'Watch completed', zh: '定时监听已自动停止' },
        body: detail
          ? { en: detail, zh: detail }
          : { en: 'The stop condition was satisfied.', zh: '已满足停止条件，监听自动结束。' },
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
          ? { en: 'Watch paused after failures', zh: '定时监听异常暂停' }
          : { en: 'Watch check failed', zh: '定时监听检查失败' },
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
        title: { en: 'Watch expired', zh: '定时监听已到期结束' },
        body: detail
          ? { en: detail, zh: detail }
          : { en: 'Reached configured expiration window.', zh: '已到达设定的有效期，监听自动结束。' },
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
        title: { en: 'Watch detected changes', zh: '定时监听发现新变化' },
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

export function notificationPlanFromGatewayEvent(type: string, payload: unknown): NotificationPlan | null {
  if (type === 'personal.reply.delivered') return personalReplyPlan(payload);
  if (type === 'agent.run.ended') return chatPlan(payload);
  if (type === 'session.schedule.updated') return chatSchedulePlan(payload);
  if (type === 'task.attention_required.v2' || type === 'task.phase_changed.v2') return taskPlan(payload);
  if (type === 'automation.run.completed') return automationPlan(payload);
  if (type === 'work-discovery.completed' || type === 'work-discovery.failed') {
    return workDiscoveryPlan(type, payload);
  }
  if (type === 'home.opportunity.ready') return homeOpportunityPlan(payload);
  return null;
}
