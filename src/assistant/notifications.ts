import type { ProductNotification } from '@xopcai/gateway-contract';

import {
  findDeliveredAssistantReplyRow,
  getAssistantByConversation,
  hasDelegatedOriginRun,
  hasAssistantWorkerSession,
  isAssistantOriginTask,
} from './repository.js';

export function allowsAssistantTaskNotification(notification: Pick<ProductNotification, 'target' | 'type'>): boolean {
  if (notification.target.kind === 'task') {
    // Questions/approvals still require attention; results are reported by Personal AI.
    return notification.type === 'task.needs_input' || !isAssistantOriginTask(notification.target.taskId);
  }
  if (notification.target.kind === 'chat') {
    return !hasAssistantWorkerSession(notification.target.conversationId);
  }
  return true;
}

export function assistantReplyNotification(conversationId: string, deliveryId: string): Record<string, unknown> | null {
  if (!deliveryId.startsWith('reply:')) return null;
  const personal = getAssistantByConversation(conversationId);
  if (!personal) return null;
  const row = findDeliveredAssistantReplyRow(deliveryId.slice(6), conversationId);
  if (!row || row.reply_status !== 'delivered') return null;
  const delivery = JSON.parse(row.payload_json) as { outcome: { status: string } };
  return {
    conversationId,
    deliveryId,
    text: row.reply_text,
    displayName: personal.displayName,
    failed: delivery.outcome.status === 'failed' || delivery.outcome.status === 'partial',
  };
}

export function assistantRunDelegated(conversationId: string, runId: string): boolean {
  return hasDelegatedOriginRun(conversationId, runId);
}
