import type { ProductNotification } from '@xopcai/gateway-contract';

import { browserAssistance, pendingBrowserAssistanceNotifications, settleBrowserAssistanceNotification } from '../browser/assistance.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';

import type { NotificationPlan } from './planner.js';

export function isBrowserAssistanceNotificationActionable(notification: Pick<ProductNotification, 'target'>): boolean {
  const target = notification.target;
  if (target.kind !== 'chat' || !target.browserWaitId) return true;
  const wait = browserAssistance(target.conversationId);
  return wait?.id === target.browserWaitId && wait.status === 'open';
}

export function flushBrowserAssistanceNotifications(persist: (plan: NotificationPlan) => ProductNotification | null): ProductNotification[] {
  return runSqliteWriteTransaction(db => {
    const published: ProductNotification[] = [];
    for (const [conversationId, waitId] of pendingBrowserAssistanceNotifications()) {
      const wait = browserAssistance(conversationId);
      if (wait?.id === waitId && wait.status === 'open' && !wait.taskRunId) {
        const session = db.prepare("SELECT json_extract(custom_data_json, '$.assistant') AS assistant FROM sessions WHERE conversation_id = ?")
          .get(conversationId) as { assistant: number | null } | undefined;
        const notification = persist({
          createdAt: wait.createdAt,
          dedupeKey: `browser.assistance:${waitId}`,
          notification: {
            type: 'chat.needs_input',
            target: { kind: 'chat', conversationId, browserWaitId: waitId, ...(session?.assistant === 1 ? { assistant: true } : {}) },
            priority: 'high',
            title: { en: 'Browser needs your input', zh: '浏览器需要你操作' },
            body: { en: 'Open the conversation to continue the browser task.', zh: '打开对话继续浏览器任务。' },
            payload: {},
          },
        });
        if (notification) published.push(notification);
      }
      settleBrowserAssistanceNotification(conversationId);
    }
    return published;
  });
}
