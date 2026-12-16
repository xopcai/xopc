// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { fetchNotificationCatchUp } from '../notification-api';
import { ProductNotificationCoordinator } from '../product-notification-coordinator';
import { useActivityStore } from '@/stores/activity-store';
import { useLocaleStore } from '@/stores/locale-store';

vi.mock('../notification-api', () => ({ fetchNotificationCatchUp: vi.fn(async () => []), isNotificationActionable: async () => true, saveNotificationCursor: vi.fn(), acknowledgeProductNotification: async () => {} }));
vi.mock('../browser-notification-delivery', () => ({ deliverBrowserNotification: async () => false }));
vi.mock('../electron-notification-delivery', () => ({ deliverElectronNotification: async () => false }));

it('keeps the original execution link for each notification after newer events arrive', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useLocaleStore.setState({ language: 'en' });
  useActivityStore.setState({ items: [] });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MemoryRouter><ProductNotificationCoordinator /></MemoryRouter>));
    for (const [runId, type, title] of [['first', 'automation.completed', 'First success'], ['second', 'automation.failed', 'Second failure']] as const) {
      await act(async () => { window.dispatchEvent(new CustomEvent('notification-created', { detail: { schemaVersion: 1, id: runId, type, target: { kind: 'automation_run', automationId: 'task', runId }, priority: 'normal', title: { en: title, zh: title }, payload: {}, createdAt: Date.now() } })); });
    }
    expect(useActivityStore.getState().items).toHaveLength(2);
    for (const [title, run] of [['First success', 'first'], ['Second failure', 'second']]) {
      expect(useActivityStore.getState().items.find(item => item.dedupeKey === run)).toMatchObject({
        title,
        href: `/automations?automation=task&run=${run}`,
        read: false,
      });
    }
  } finally { act(() => root.unmount()); container.remove(); useActivityStore.setState({ items: [] }); }
});

it('only catches up on startup, gateway gaps and reconnects, not window focus', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  vi.mocked(fetchNotificationCatchUp).mockClear();
  try {
    await act(async () => root.render(<ProductNotificationCoordinator />));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new CustomEvent('realtime-gap', { detail: { topic: 'sessions' } }));
    expect(fetchNotificationCatchUp).toHaveBeenCalledTimes(1);
    await act(async () => { window.dispatchEvent(new CustomEvent('realtime-gap', { detail: { topic: 'gateway' } })); });
    await act(async () => { window.dispatchEvent(new Event('gateway-realtime-connected')); });
    expect(fetchNotificationCatchUp).toHaveBeenCalledTimes(3);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
