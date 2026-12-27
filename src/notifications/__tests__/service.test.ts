import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeXopcDatabase,
  createDevice,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { registerNotificationDevice } from '../device-store.js';
import { NotificationService } from '../service.js';
import {
  notificationDeliveryMetrics,
  rescheduleNotificationDelivery,
} from '../store.js';

const chatEvent = {
  schemaVersion: 1,
  runId: 'run-chat',
  conversationId: 'session-1',
  status: 'success',
  completedAtMs: 1,
  source: 'webchat',
  target: { kind: 'chat', conversationId: 'session-1' },
};

describe('NotificationService', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-notification-service-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    createDevice({
      id: 'device-1', displayName: 'Phone', platform: 'harmonyos',
      publicKeyJwk: { kty: 'EC' }, scopes: ['notifications.self'],
    });
    registerNotificationDevice({
      deviceId: 'device-1',
      platform: 'harmonyos',
      pushToken: 'harmony-token',
      permissions: 'granted',
      locale: 'en',
    });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('delivers ordinary notifications', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const sendPush = vi.fn().mockResolvedValue('huawei-request-id');
    const service = new NotificationService({ publish: vi.fn(), fetch: fetchMock, sendPush });
    service.persistGatewayEvent('agent.run.ended', chatEvent);
    await service.drain();
    expect(notificationDeliveryMetrics()).toMatchObject({ accepted: 1 });
    expect(sendPush).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });


  it('honors injected notification preferences before persistence and queued delivery', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    let allowed = false;
    const service = new NotificationService({ publish: vi.fn(), fetch: fetchMock, allowsNotification: () => allowed });
    expect(service.persistGatewayEvent('agent.run.ended', chatEvent)).toBeNull();
    allowed = true;
    expect(service.persistGatewayEvent('agent.run.ended', chatEvent)).not.toBeNull();
    allowed = false;
    await service.drain();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notificationDeliveryMetrics()).toMatchObject({ dead: 1 });
  });


  it('routes HarmonyOS only to its own provider without receipt polling', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const sendPush = vi.fn().mockResolvedValue('huawei-request-id');
    const published: Array<{ id: string }> = [];
    const service = new NotificationService({ publish: (_type, value) => published.push(value as { id: string }), fetch: fetchMock, sendPush });
    service.handleGatewayEvent('agent.run.ended', chatEvent);
    await vi.waitFor(() => expect(notificationDeliveryMetrics()).toMatchObject({ accepted: 1, delivered: 0 }));
    expect(sendPush).toHaveBeenCalledOnce(); expect(fetchMock).not.toHaveBeenCalled();
    rescheduleNotificationDelivery(published[0]!.id, 'device-1', 'accepted', 0, 'receipt now');
    await service.drain(); expect(fetchMock).not.toHaveBeenCalled();
  });

  it('delivers browser takeover alertMeta with short MFA TTL and dispatches silent dismiss when settled', async () => {
    const { createConversation } = await import('../../storage/sqlite/conversation-repository.js');
    const { queueBrowserAssistance, requireBrowserAssistance } = await import('../../browser/assistance.js');
    createDevice({
      id: 'ios-1', displayName: 'iPhone', platform: 'ios',
      publicKeyJwk: { kty: 'EC' }, scopes: ['notifications.self'],
    });
    registerNotificationDevice({
      deviceId: 'ios-1',
      platform: 'ios',
      pushToken: 'platform-push:11111111-1111-4111-8111-111111111111',
      permissions: 'granted',
      locale: 'zh',
    });

    const conv = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'takeover-push-test' });
    const wait = requireBrowserAssistance(conv.key, 'run-mfa-1', 'tc-mfa-1', {
      browserSessionId: 'pw-mfa-1',
      category: 'mfa',
      reason: 'Enter GitHub 2FA code',
      url: 'https://github.com/sessions/two-factor?secret=abc',
      title: 'Two-factor authentication',
    });

    const sendPush = vi.fn().mockResolvedValue('platform:ticket');
    const service = new NotificationService({ publish: vi.fn(), sendPush });
    await service.drain();

    const iosCall = sendPush.mock.calls.find(([msg]) => msg.endpointId === '11111111-1111-4111-8111-111111111111');
    expect(iosCall).toBeDefined();
    expect(iosCall?.[0]).toMatchObject({
      target: { kind: 'chat', conversationId: conv.key, browserWaitId: wait.id },
      alertMeta: {
        kind: 'browser_takeover',
        category: 'mfa',
        siteHost: 'github.com',
        collapseKey: `bw:${wait.id}`,
      },
    });
    expect(iosCall?.[0].expiresAt - wait.createdAt).toBe(20 * 60_000);

    // Settling the wait queues a silent dismiss push to previously notified iOS devices.
    sendPush.mockClear();
    queueBrowserAssistance(conv.key, wait.id);
    await service.drain();
    expect(sendPush).toHaveBeenCalledWith(
      expect.objectContaining({
        endpointId: '11111111-1111-4111-8111-111111111111',
        action: 'dismiss',
        alertMeta: expect.objectContaining({ collapseKey: `bw:${wait.id}` }),
      }),
      expect.any(Function),
    );
  });
});
