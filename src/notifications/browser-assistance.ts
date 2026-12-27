import type { ProductNotification } from '@xopcai/gateway-contract';

import { browserAssistance, pendingBrowserAssistanceNotifications, settleBrowserAssistanceNotification } from '../browser/assistance.js';
import type { BrowserAssistanceCategory } from '../browser/takeover-detection.js';
import { runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';

import type { NotificationPlan } from './planner.js';
import type { PlatformPushBrowserAlertMeta } from './platform-push.js';

const VALID_CATEGORIES = new Set<BrowserAssistanceCategory>([
  'login', 'captcha', 'mfa', 'payment', 'form', 'confirmation', 'other',
]);
const SAFE_SITE_HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,118}[a-z0-9])?$/i;

const SHORT_TTL_MS = 20 * 60_000;
const LONG_TTL_MS = 4 * 3_600_000;

export function browserAssistanceNotificationTtlMs(category?: BrowserAssistanceCategory): number {
  if (category === 'captcha' || category === 'mfa' || category === 'payment') {
    return SHORT_TTL_MS;
  }
  return LONG_TTL_MS;
}

export function isBrowserAssistanceNotificationActionable(notification: Pick<ProductNotification, 'target'>): boolean {
  const target = notification.target;
  if ((target.kind !== 'chat' && target.kind !== 'task') || !target.browserWaitId || !target.conversationId) return true;
  const wait = browserAssistance(target.conversationId);
  return wait?.id === target.browserWaitId && wait.status === 'open';
}

export function extractBrowserPushAlertMeta(
  notification: Pick<ProductNotification, 'target' | 'payload'>,
): PlatformPushBrowserAlertMeta | undefined {
  const target = notification.target;
  const browserWaitId = (target.kind === 'chat' || target.kind === 'task') ? target.browserWaitId : undefined;
  if (!browserWaitId) return undefined;
  const rawCategory = notification.payload?.browserCategory;
  const category: BrowserAssistanceCategory = typeof rawCategory === 'string' && VALID_CATEGORIES.has(rawCategory as BrowserAssistanceCategory)
    ? rawCategory as BrowserAssistanceCategory
    : 'other';
  const rawHost = notification.payload?.siteHost;
  const siteHost = typeof rawHost === 'string' && SAFE_SITE_HOST_RE.test(rawHost) ? rawHost.toLowerCase() : undefined;
  return {
    kind: 'browser_takeover',
    category,
    ...(siteHost ? { siteHost } : {}),
    collapseKey: `bw:${browserWaitId}`,
  };
}

function siteHostFromUrl(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    return SAFE_SITE_HOST_RE.test(host) ? host : undefined;
  } catch {
    return undefined;
  }
}

function assistanceNotificationCopy(wait: NonNullable<ReturnType<typeof browserAssistance>>): {
  title: { en: string; zh: string };
  body: { en: string; zh: string };
  siteHost?: string;
} {
  const host = siteHostFromUrl(wait.checkpoint.url);
  const category = wait.checkpoint.category;
  if (!host) {
    return {
      title: { en: 'Browser needs your input', zh: '浏览器需要你操作' },
      body: { en: 'Tap to take over the live browser. Your assistant will resume once you finish.', zh: '点此直接接管页面，完成后助手会自动继续原任务。' },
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
      en: 'Tap to take over this page. Your assistant will resume automatically once you finish.',
      zh: '点此直接接管当前页面，完成后助手会自动继续原任务。',
    },
    siteHost: host,
  };
}

export function flushBrowserAssistanceNotifications(persist: (plan: NotificationPlan) => ProductNotification | null): ProductNotification[] {
  return runSqliteWriteTransaction(db => {
    const published: ProductNotification[] = [];
    for (const [conversationId, waitId] of pendingBrowserAssistanceNotifications()) {
      const wait = browserAssistance(conversationId);
      if (wait?.id === waitId && wait.status === 'open') {
        const session = db.prepare("SELECT json_extract(custom_data_json, '$.assistant') AS assistant FROM sessions WHERE conversation_id = ?")
          .get(conversationId) as { assistant: number | null } | undefined;
        const copy = assistanceNotificationCopy(wait);
        const category = wait.checkpoint.category ?? 'other';
        const expiresAt = wait.createdAt + browserAssistanceNotificationTtlMs(category);
        const notification = persist({
          createdAt: wait.createdAt,
          dedupeKey: `browser.assistance:${waitId}`,
          notification: {
            type: 'chat.needs_input',
            target: { kind: 'chat', conversationId, browserWaitId: waitId, ...(session?.assistant === 1 ? { assistant: true } : {}) },
            priority: 'high',
            title: copy.title,
            body: copy.body,
            payload: {
              browserWaitId: waitId,
              browserCategory: category,
              ...(copy.siteHost ? { siteHost: copy.siteHost } : {}),
              expiresAt,
              ...(wait.taskRunId ? { taskRunId: wait.taskRunId } : {}),
            },
          },
        });
        if (notification) published.push(notification);
      }
      settleBrowserAssistanceNotification(conversationId);
    }
    return published;
  });
}
