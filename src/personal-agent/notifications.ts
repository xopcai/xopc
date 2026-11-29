import type { ProductNotification } from '@xopcai/gateway-contract';

import {
  findDeliveredPersonalReplyRow,
  getPersonalAgentByConversation,
  hasDelegatedOriginRun,
  hasPersonalWorkerSession,
  isPersonalAgentOriginTask,
} from './repository.js';

export function allowsPersonalTaskNotification(notification: Pick<ProductNotification, 'target' | 'type'>): boolean {
  if (notification.target.kind === 'task') {
    // Questions/approvals still require attention; results are reported by Personal AI.
    return notification.type === 'task.needs_input' || !isPersonalAgentOriginTask(notification.target.taskId);
  }
  if (notification.target.kind === 'chat') {
    return !hasPersonalWorkerSession(notification.target.conversationId);
  }
  return true;
}

export function personalReplyNotification(conversationId: string, deliveryId: string): Record<string, unknown> | null {
  if (!deliveryId.startsWith('reply:')) return null;
  const personal = getPersonalAgentByConversation(conversationId);
  if (!personal) return null;
  const row = findDeliveredPersonalReplyRow(deliveryId.slice(6), conversationId);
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

export function personalRunDelegated(conversationId: string, runId: string): boolean {
  return hasDelegatedOriginRun(conversationId, runId);
}
