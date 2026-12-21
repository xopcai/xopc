import type { ProductNotification } from '@xopcai/gateway-contract';

import { hasCoveringOneShotFollowUp } from '../proactive-hub/proactivity/one-shot-coverage.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import {
  findDeliveredAssistantReplyRow,
  getAssistantByConversation,
  hasDelegatedOriginRun,
  hasAssistantWorkerSession,
  isAssistantOriginTask,
  resolveAssistantOwnerId,
} from './repository.js';

export function allowsAssistantTaskNotification(
  notification: Pick<ProductNotification, 'target' | 'type'> & Partial<Pick<ProductNotification, 'payload'>>,
): boolean {
  if (notification.target.kind === 'task') {
    if (notification.type === 'task.needs_input') {
      const waitId = notification.payload?.waitId;
      return !isXopcDatabaseOpen() || !hasCoveringOneShotFollowUp(
        resolveAssistantOwnerId(),
        notification.target.taskId,
        typeof waitId === 'string' ? waitId : undefined,
      );
    }
    return !isAssistantOriginTask(notification.target.taskId);
  }
  if (notification.target.kind === 'chat') {
    return !hasAssistantWorkerSession(notification.target.conversationId);
  }
  return true;
}

export function assistantReplyNotification(conversationId: string, deliveryId: string): Record<string, unknown> | null {
  const personal = getAssistantByConversation(conversationId);
  if (!personal) return null;
  const rawId = deliveryId.startsWith('reply:') ? deliveryId.slice(6) : deliveryId;
  const row = findDeliveredAssistantReplyRow(rawId, conversationId);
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
