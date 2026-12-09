import { describe, expect, it } from 'vitest';
import { isBrowserTakeoverNotification, notificationRoute } from '../entry/src/main/ets/common/notificationRoute';

describe('notification navigation trust boundary', () => {
  it('opens only known read-only destinations within the active Gateway', () => {
    const route = { gatewayId: 'gateway', eventId: 'event', target: { kind: 'chat', conversationId: 'conversation-1' } };
    expect(notificationRoute(JSON.stringify(route), 'gateway')).toEqual(route);
    expect(notificationRoute(JSON.stringify({ ...route, target: { kind: 'browser_takeover', conversationId: 'conversation-1' } }), 'gateway'))
      .toMatchObject({ target: { kind: 'browser_takeover', conversationId: 'conversation-1' } });
    expect(notificationRoute(JSON.stringify(route), 'other')).toBeUndefined();
    expect(notificationRoute(JSON.stringify({ ...route, target: { kind: 'home' } }), 'gateway')).toMatchObject({ target: { kind: 'home' } });
    expect(notificationRoute(JSON.stringify({ ...route, target: { kind: 'task', taskId: '../delete' } }), 'gateway')).toBeUndefined();
    expect(notificationRoute(JSON.stringify({ ...route, target: { kind: 'url', url: 'https://external.example' } }), 'gateway')).toBeUndefined();
  });

  it('refreshes browser status for the current Gateway chat notification', () => {
    const target = { kind: 'chat', conversationId: 'conversation-1', browserWaitId: 'browser-wait-1' };
    const route = notificationRoute(JSON.stringify({ gatewayId: 'gateway', eventId: 'event', target }), 'gateway');
    expect(route?.target).toEqual(target);
    expect(route && isBrowserTakeoverNotification(route.target)).toBe(true);
    expect(isBrowserTakeoverNotification({ kind: 'chat', conversationId: 'conversation-1' })).toBe(false);
  });
});
