// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { messages } from '@/i18n/messages';
import type { ConnectorInstance } from '../connectors-api';
import { InstalledConnectorRow } from '../components/installed-connector-row';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; });

it('uses background-only highlighting and an inset keyboard focus ring for connection cards', async () => {
  const container = document.createElement('div');
  root = createRoot(container);
  const instance = { instanceId: 'github', displayName: 'GitHub', connectionStatus: 'connected', usage: {} } as ConnectorInstance;
  const onOpenDetails = vi.fn();
  await act(async () => root!.render(<InstalledConnectorRow instance={instance} highlighted onOpenDetails={onOpenDetails} t={messages('zh').connectorsSettings} />));
  const button = container.querySelector('button')!;
  expect(button.classList.contains('bg-accent-soft')).toBe(true);
  expect(button.classList.contains('ring-2')).toBe(false);
  expect(button.classList.contains('focus-visible:ring-inset')).toBe(true);
  expect(button.className).not.toContain('ring-offset');
  expect(button.classList.contains('rounded-xl')).toBe(true);
  expect(button.textContent).toContain('已就绪');
  expect(button.textContent).toContain('查看详情');
  await act(async () => button.click());
  expect(onOpenDetails).toHaveBeenCalledWith(instance);
});

it.each([
  ['auth_expired', { authStatus: 'expired', status: 'unauthorized' }, '授权已过期', '去续签'],
  ['account_missing', { authStatus: 'missing', status: 'not_configured' }, '未连账号', '去连接'],
  ['device_offline', { status: 'failed', connectionStatus: 'error' }, '暂不可用', '去排查'],
  ['disabled', { enabled: false, status: 'disabled' }, '已停用', '查看详情'],
] as const)('renders 5-state label and single clear action for %s', async (_name, patch, statusText, actionText) => {
  const container = document.createElement('div');
  root = createRoot(container);
  const instance = { instanceId: 'mail', displayName: 'Work Mail', enabled: true, usage: {}, ...patch } as ConnectorInstance;
  await act(async () => root!.render(<InstalledConnectorRow instance={instance} onOpenDetails={() => {}} t={messages('zh').connectorsSettings} />));
  expect(container.textContent).toContain(statusText);
  expect(container.textContent).toContain(actionText);
});
