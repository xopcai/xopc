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

function siteHostFromUrl(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname.replace(/^www\./, '') : undefined;
  } catch {
    return undefined;
  }
}

function assistanceNotificationCopy(wait: NonNullable<ReturnType<typeof browserAssistance>>): {
  title: { en: string; zh: string };
  body: { en: string; zh: string };
} {
  const host = siteHostFromUrl(wait.checkpoint.url);
  const category = wait.checkpoint.category;
  if (!host) {
    return {
      title: { en: 'Browser needs your input', zh: '浏览器需要你操作' },
      body: { en: 'Open the conversation to continue the browser task.', zh: '打开对话继续浏览器任务。' },
    };
  }
  const titleMap: Record<string, { en: string; zh: string }> = {
    login: { en: `Sign in to ${host}`, zh: `${host} 需要你登录` },
    form: { en: `Fill out details on ${host}`, zh: `${host} 需要你补充填写` },
    captcha: { en: `Complete verification on ${host}`, zh: `${host} 需要安全验证` },
    mfa: { en: `Enter 2FA code for ${host}`, zh: `${host} 需要二次验证` },
    payment: { en: `Confirm payment on ${host}`, zh: `${host} 需要确认支付` },
    confirmation: { en: `Confirm action on ${host}`, zh: `${host} 需要你确认` },
  };
  return {
    title: (category && titleMap[category]) || { en: `Action needed on ${host}`, zh: `${host} 需要你操作` },
    body: {
      en: 'Tap to jump back to this page. Your assistant will resume automatically once you finish.',
      zh: '点此直接回到当前页面，完成后助手会自动继续原任务。',
    },
  };
}

export function flushBrowserAssistanceNotifications(persist: (plan: NotificationPlan) => ProductNotification | null): ProductNotification[] {
  return runSqliteWriteTransaction(db => {
    const published: ProductNotification[] = [];
    for (const [conversationId, waitId] of pendingBrowserAssistanceNotifications()) {
      const wait = browserAssistance(conversationId);
      if (wait?.id === waitId && wait.status === 'open' && !wait.taskRunId) {
        const session = db.prepare("SELECT json_extract(custom_data_json, '$.assistant') AS assistant FROM sessions WHERE conversation_id = ?")
          .get(conversationId) as { assistant: number | null } | undefined;
        const copy = assistanceNotificationCopy(wait);
        const notification = persist({
          createdAt: wait.createdAt,
          dedupeKey: `browser.assistance:${waitId}`,
          notification: {
            type: 'chat.needs_input',
            target: { kind: 'chat', conversationId, browserWaitId: waitId, ...(session?.assistant === 1 ? { assistant: true } : {}) },
            priority: 'high',
            title: copy.title,
            body: copy.body,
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
