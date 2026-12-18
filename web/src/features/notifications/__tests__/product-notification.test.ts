import { describe, expect, it } from 'vitest';

import {
  parseProductNotification,
  presentProductNotification,
} from '@/features/notifications/product-notification';

const event = {
  schemaVersion: 1 as const,
  id: 'notification-1',
  type: 'automation.failed' as const,
  target: { kind: 'automation_run' as const, automationId: 'auto one', runId: 'run/one' },
  priority: 'high' as const,
  title: { en: 'Automation needs attention', zh: '自动化需要处理' },
  body: { en: 'Nightly backup', zh: '夜间备份' },
  payload: { runId: 'run/one' },
  createdAt: 1,
};

describe('product notification presentation', () => {
  it('validates, localizes, and derives the web destination', () => {
    expect(parseProductNotification(event)).toEqual(event);
    expect(presentProductNotification(event, 'zh')).toMatchObject({
      title: '自动化需要处理',
      body: '夜间备份',
      route: '/automations?automation=auto%20one&run=run%2Fone',
      status: 'error',
      source: 'automation',
    });
  });

  it('leaves automatic device delivery to the durable push queue', () => {
    expect(presentProductNotification({ ...event, payload: { deliveryMode: 'auto', deliveryChannel: 'browser' } }, 'en').systemAllowed).toBe(false);
    expect(presentProductNotification({ ...event, payload: { deliveryChannel: 'telegram' } }, 'en').systemAllowed).toBe(false);
  });

  it('opens Personal AI for its replies', () => {
    expect(presentProductNotification({ ...event, type: 'chat.completed',
      target: { kind: 'chat', conversationId: 'personal-chat', assistant: true } }, 'zh').route).toBe('/assistant');
  });

  it('rejects malformed realtime payloads', () => {
    expect(parseProductNotification({ ...event, target: { kind: 'chat', conversationId: '' } })).toBeNull();
  });
});
