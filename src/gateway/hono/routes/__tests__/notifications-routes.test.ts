import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import { requiredGatewayScope } from '../../../security/gateway-scopes.js';
import { registerNotificationDevice } from '../../../../notifications/device-store.js';
import { createNotificationEvent } from '../../../../notifications/store.js';
import {
  closeXopcDatabase,
  createDevice,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../../storage/sqlite/index.js';
import { registerNotificationRoutes } from '../notifications.js';

describe('notification routes', () => {
  let stateDir: string;
  let app: Hono;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-notification-routes-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    app = new Hono();
    app.use('*', async (c, next) => {
      const deviceId = c.req.header('x-test-device');
      setGatewayPrincipal(c, deviceId
        ? { kind: 'device', principalId: deviceId, deviceId, scopes: ['notifications.self'] }
        : { kind: 'owner', principalId: 'owner', scopes: ['gateway.admin'] });
      await next();
    });
    registerNotificationRoutes(app, {} as never);
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('serves catch-up events and records a cross-surface acknowledgement', async () => {
    const { notification } = createNotificationEvent({
      dedupeKey: 'chat.completed:run-1',
      notification: {
        type: 'chat.completed',
        target: { kind: 'chat', conversationId: 'session-1' },
        priority: 'normal',
        title: { en: 'Response ready', zh: '回答已就绪' },
        payload: { runId: 'run-1' },
      },
      deviceIds: [],
      createdAt: 10,
    });
    const list = await app.request('/api/notifications?since=0');
    expect(await list.json()).toMatchObject({
      ok: true,
      items: [{ id: notification.id, target: { kind: 'chat', conversationId: 'session-1' } }],
      nextCursor: notification.id,
    });
    const ack = await app.request(`/api/notifications/${notification.id}/ack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ consumerId: 'browser-1', surface: 'web' }),
    });
    expect(ack.status).toBe(200);
    const metrics = await app.request('/api/notifications/metrics');
    expect(await metrics.json()).toMatchObject({
      ok: true,
      deliveries: {
        pending: 0,
        accepted: 0,
        delivered: 0,
        dead: 0,
        devices: { deliverable: 0, expired: 0, disabled: 0 },
      },
    });
  });

  it.each(['android', 'ios', 'harmonyos'] as const)('only allows the %s device to acknowledge its browser takeover', async (platform) => {
    createDevice({ id: 'phone-1', displayName: 'Phone', platform,
      publicKeyJwk: { kty: 'EC' }, scopes: ['notifications.self'] });
    registerNotificationDevice({ deviceId: 'phone-1', platform, pushToken: 'test-token',
      permissions: 'granted', locale: 'zh' });
    const plan = {
      notification: {
        type: 'chat.needs_input' as const,
        target: { kind: 'chat' as const, conversationId: 'test-chat', browserWaitId: 'browser-wait-1' },
        priority: 'high' as const,
        title: { en: 'Browser needs your input', zh: '浏览器需要你操作' },
        payload: {},
      },
    };
    const assigned = createNotificationEvent({ ...plan, dedupeKey: 'assigned', deviceIds: ['phone-1'] }).notification.id;
    const other = createNotificationEvent({ ...plan, dedupeKey: 'other', deviceIds: [] }).notification.id;
    const ack = (id: string, consumerId?: string) => app.request(`/api/notifications/${id}/ack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-device': 'phone-1' },
      body: JSON.stringify({ consumerId, surface: 'mobile' }),
    });
    expect(requiredGatewayScope('POST', `/api/notifications/${assigned}/ack`)).toBe('notifications.self');
    expect(requiredGatewayScope('GET', '/api/notifications')).toBe('gateway.admin');
    expect((await ack(assigned, `${platform}:phone-2`)).status).toBe(403);
    expect((await ack(other, `${platform}:phone-1`)).status).toBe(404);
    expect((await ack(assigned, `${platform}:phone-1`)).status).toBe(200);
    expect(await (await ack(assigned)).json()).toEqual({
      ok: true, target: { kind: 'chat', conversationId: 'test-chat', browserWaitId: 'browser-wait-1' },
    });
    expect((await ack(other)).status).toBe(404);
  });

  it('acknowledges notifications and returns target for Cloud Cell iOS clients', async () => {
    const prev = process.env.XOPC_CLOUD_CELL;
    process.env.XOPC_CLOUD_CELL = 'true';
    try {
      const { resolveCloudMobilePushIdentity } = await import('../../../security/gateway-principal.js');
      const { ensureCloudMobileDevice } = await import('../../../../storage/sqlite/device-access-repository.js');
      const cloudPrincipal = {
        kind: 'owner' as const,
        principalId: 'user-cloud-1',
        accessSessionId: 'cmg-grant-1',
        clientKind: 'ios',
        scopes: ['gateway.admin'] as const,
      };
      const cloudDevice = resolveCloudMobilePushIdentity(cloudPrincipal)!;
      ensureCloudMobileDevice({ id: cloudDevice.deviceId, platform: 'ios' });
      registerNotificationDevice({
        deviceId: cloudDevice.deviceId,
        platform: 'ios',
        pushToken: 'platform-push:00000000-0000-4000-8000-000000000099',
        permissions: 'granted',
        locale: 'zh',
      });

      const cloudApp = new Hono();
      cloudApp.use('*', async (c, next) => {
        setGatewayPrincipal(c, cloudPrincipal);
        await next();
      });
      registerNotificationRoutes(cloudApp, {} as never);

      const { notification } = createNotificationEvent({
        dedupeKey: 'cloud-auto-done',
        deviceIds: [cloudDevice.deviceId],
        notification: {
          type: 'automation.completed',
          target: { kind: 'automation_run', automationId: 'auto-1', runId: 'run-1' },
          priority: 'normal',
          title: { en: 'Automation finished', zh: '定时任务已完成' },
          payload: {},
        },
      });

      const res = await cloudApp.request(`/api/notifications/${notification.id}/ack`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ surface: 'mobile' }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        target: { kind: 'automation_run', automationId: 'auto-1', runId: 'run-1' },
      });
    } finally {
      if (prev === undefined) delete process.env.XOPC_CLOUD_CELL;
      else process.env.XOPC_CLOUD_CELL = prev;
    }
  });

  it('returns authoritative browserTakeover state (live, recoverable, settled) on mobile ack', async () => {
    const { createConversation } = await import('../../../../storage/sqlite/conversation-repository.js');
    const { cancelBrowserAssistance, requireBrowserAssistance } = await import('../../../../browser/assistance.js');
    createDevice({
      id: 'ios-takeover', displayName: 'iPhone', platform: 'ios',
      publicKeyJwk: { kty: 'EC' }, scopes: ['notifications.self'],
    });
    registerNotificationDevice({
      deviceId: 'ios-takeover', platform: 'ios', pushToken: 'token-1', permissions: 'granted', locale: 'zh',
    });
    const conv = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'ack-takeover' });
    const wait = requireBrowserAssistance(conv.key, 'run-1', 'tc-1', {
      browserSessionId: 'pw-live-1',
      category: 'captcha',
      reason: 'Complete slide verification',
      url: 'https://portal.example.com/verify',
      title: 'Verify',
    });

    let liveAvailable = true;
    const ackApp = new Hono();
    ackApp.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'device', principalId: 'ios-takeover', deviceId: 'ios-takeover', scopes: ['notifications.self'] });
      await next();
    });
    registerNotificationRoutes(ackApp, {
      service: {
        managedBrowserLive: {
          status: () => liveAvailable
            ? { available: true, browserSessionId: 'pw-live-1', url: 'https://portal.example.com/verify', title: 'Verify' }
            : undefined,
        },
      },
    } as never);

    const { notification } = createNotificationEvent({
      dedupeKey: `browser.assistance:${wait.id}`,
      deviceIds: ['ios-takeover'],
      notification: {
        type: 'chat.needs_input',
        target: { kind: 'chat', conversationId: conv.key, browserWaitId: wait.id },
        priority: 'high',
        title: { en: 'Verify', zh: '需要安全验证' },
        payload: {},
      },
    });

    const postAck = () => ackApp.request(`/api/notifications/${notification.id}/ack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ surface: 'mobile' }),
    });

    expect(await (await postAck()).json()).toMatchObject({
      ok: true,
      browserTakeover: { state: 'live', waitId: wait.id, browserSessionId: 'pw-live-1', category: 'captcha' },
    });

    liveAvailable = false;
    expect(await (await postAck()).json()).toMatchObject({
      ok: true,
      browserTakeover: { state: 'recoverable', waitId: wait.id, url: 'https://portal.example.com/verify' },
    });

    cancelBrowserAssistance(conv.key);
    expect(await (await postAck()).json()).toMatchObject({
      ok: true,
      browserTakeover: { state: 'settled', waitId: wait.id },
    });
  });
});
