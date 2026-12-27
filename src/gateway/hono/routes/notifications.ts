import type { Hono } from 'hono';
import type { ProductNotification } from '@xopcai/gateway-contract';

import { browserAssistance } from '../../../browser/assistance.js';
import {
  acknowledgeNotification,
  getNotificationEvent,
  listNotificationEvents,
  notificationDeliveryMetrics,
} from '../../../notifications/store.js';

import { getDevice } from '../../../storage/sqlite/device-access-repository.js';
import { getGatewayPrincipal, resolveCloudMobilePushIdentity } from '../../security/gateway-principal.js';

import type { AuthenticatedRouteDeps } from './deps.js';

function integerQuery(value: string | undefined, min: number, max: number): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : undefined;
}

function stringField(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= maxLength
    ? value.trim()
    : null;
}

function resolveBrowserTakeoverAckState(
  event: ProductNotification | null,
  deps: AuthenticatedRouteDeps | undefined,
): Record<string, unknown> | undefined {
  if (!event) return undefined;
  const target = event.target;
  if ((target.kind !== 'chat' && target.kind !== 'task') || !target.browserWaitId || !target.conversationId) {
    return undefined;
  }
  const wait = browserAssistance(target.conversationId);
  const live = deps?.service?.managedBrowserLive;
  if (!live && !wait) return undefined;

  const isOpenMatch = Boolean(wait && wait.id === target.browserWaitId && wait.status === 'open');
  if (!isOpenMatch || !wait) {
    return {
      state: 'settled',
      waitId: target.browserWaitId,
      conversationId: target.conversationId,
    };
  }

  const liveSnapshot = live?.status(target.conversationId);
  const isLive = Boolean(liveSnapshot?.available && liveSnapshot.browserSessionId === wait.checkpoint.browserSessionId);
  if (isLive) {
    return {
      state: 'live',
      waitId: wait.id,
      conversationId: target.conversationId,
      browserSessionId: wait.checkpoint.browserSessionId,
      ...(wait.checkpoint.category ? { category: wait.checkpoint.category } : {}),
      url: liveSnapshot?.url || wait.checkpoint.url,
      title: liveSnapshot?.title || wait.checkpoint.title,
      reason: wait.checkpoint.reason,
    };
  }

  const recoverable = !wait.checkpoint.extensionTab && /^https?:\/\//i.test(wait.checkpoint.url);
  return {
    state: recoverable ? 'recoverable' : 'settled',
    waitId: wait.id,
    conversationId: target.conversationId,
    browserSessionId: wait.checkpoint.browserSessionId,
    ...(wait.checkpoint.category ? { category: wait.checkpoint.category } : {}),
    url: wait.checkpoint.url,
    title: wait.checkpoint.title,
    reason: wait.checkpoint.reason,
  };
}

export function registerNotificationRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  authenticated.get('/api/notifications', (c) => {
    const result = listNotificationEvents({
      afterId: c.req.query('after')?.trim() || undefined,
      since: integerQuery(c.req.query('since'), 0, Number.MAX_SAFE_INTEGER),
      limit: integerQuery(c.req.query('limit'), 1, 100),
    });
    return c.json({ ok: true, ...result });
  });

  authenticated.post('/api/notifications/:id/ack', async (c) => {
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    const principal = getGatewayPrincipal(c);
    const cloudIdentity = resolveCloudMobilePushIdentity(principal);
    const deviceId = principal.kind === 'device' ? principal.deviceId : cloudIdentity?.deviceId;
    const device = deviceId ? getDevice(deviceId) : undefined;
    const devicePlatform = device?.platform ?? cloudIdentity?.platform;
    const deviceConsumer = deviceId && devicePlatform ? `${devicePlatform}:${deviceId}` : undefined;
    const consumerId = body?.consumerId === undefined ? deviceConsumer : stringField(body.consumerId, 160);
    const surface = body?.surface;
    if (!consumerId || (surface !== 'web' && surface !== 'electron' && surface !== 'mobile')) {
      return c.json({ ok: false, error: 'Invalid notification acknowledgement' }, 400);
    }
    if (principal.kind === 'device') {
      if (!deviceConsumer || surface !== 'mobile' || consumerId !== deviceConsumer) {
        return c.json({ ok: false, error: 'Invalid device acknowledgement' }, 403);
      }
    }
    if (!acknowledgeNotification(c.req.param('id'), consumerId, surface, deviceId)) {
      return c.json({ ok: false, error: 'Notification not found' }, 404);
    }
    const event = deviceId ? getNotificationEvent(c.req.param('id')) : null;
    const browserTakeover = deviceId ? resolveBrowserTakeoverAckState(event, deps) : undefined;
    return c.json({
      ok: true,
      ...(event ? { target: event.target } : {}),
      ...(browserTakeover ? { browserTakeover } : {}),
    });
  });

  authenticated.get('/api/notifications/metrics', (c) => {
    return c.json({ ok: true, deliveries: notificationDeliveryMetrics() });
  });
}
