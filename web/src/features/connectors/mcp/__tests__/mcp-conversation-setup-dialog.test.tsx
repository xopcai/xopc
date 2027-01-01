// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ data: undefined as Record<string, unknown> | undefined, fetch: vi.fn(), mutate: vi.fn() }));
vi.mock('swr', () => ({ default: () => ({ data: mocks.data, error: undefined, mutate: mocks.mutate }) }));
vi.mock('@/lib/fetch', () => ({ fetchJson: mocks.fetch }));
vi.mock('@/lib/url', () => ({ apiUrl: (path: string) => path }));
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: (select: (state: { language: 'zh' }) => unknown) => select({ language: 'zh' }) }));

import { McpConversationSetupDialog } from '../mcp-conversation-setup-page';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
const onClose = vi.fn();
beforeEach(() => {
  vi.clearAllMocks(); mocks.fetch.mockResolvedValue({}); mocks.mutate.mockResolvedValue(undefined);
  mocks.data = { setupId: 'test', serverId: 'docs', conversationId: 'original', displayName: '资料服务', endpointOrigin: 'https://docs.example.com', version: 3, phase: 'token_required', expired: false };
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
async function render() { await act(async () => root.render(<McpConversationSetupDialog setupId="test" onClose={onClose} />)); }
function button(label: string) { return [...document.querySelectorAll('button')].find(node => node.textContent === label)!; }

it('keeps keyboard focus in a labelled dialog and hides secondary connection actions in details', async () => {
  await render();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.getAttribute('aria-labelledby')).toBe(document.querySelector('h2')!.id);
  expect(document.activeElement).toBe(document.querySelector('h2'));
  expect((document.querySelector('details') as HTMLDetailsElement).open).toBe(false);
  expect(button('保存并连接').disabled).toBe(true);
  expect(document.querySelector('input')!.type).toBe('password');
});

it('shows the provider Token page and secret form together before approval', async () => {
  mocks.data = { ...mocks.data, phase: 'approval_required', approveWithToken: true,
    helpUrl: 'https://account.example.com/keys',
    planApproval: { endpoint: 'https://docs.example.com/mcp', purpose: 'Read', sources: [{ url: 'https://docs.example.com/setup' }] } };
  await render();
  const input = document.querySelector('input')!;
  expect(input.type).toBe('password');
  expect(input.labels?.[0].textContent).toBe('MCP Token');
  expect(document.querySelector<HTMLAnchorElement>('form a')?.href).toBe(mocks.data.helpUrl);
  expect(document.querySelector('form')?.textContent).toContain('https://docs.example.com/mcp');
  expect(button('保存并连接').disabled).toBe(true);
  expect(button('允许这次连接')).toBeUndefined();
  expect(button('重新检查')).toBeUndefined();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('offers first-time Token input for a blocked access refusal without claiming a key was rejected', async () => {
  mocks.data = { ...mocks.data, phase: 'blocked', errorCode: 'access_denied', canProvideToken: true, canReplaceToken: false };
  await render(); expect(document.querySelector('input')!.type).toBe('password');
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain('账号或服务权限');
  expect(document.querySelector('[role="alert"]')).toBeNull(); expect(button('保存并连接')).toBeTruthy();
});

it('keeps non-authentication failures out of the Token form', async () => {
  mocks.data = { ...mocks.data, phase: 'blocked', errorCode: 'tls', canProvideToken: false };
  await render(); expect(document.querySelector('input')).toBeNull(); expect(button('重新检查')).toBeTruthy();
});

it('clears the secret before a pending save and uses the current form version', async () => {
  await render(); const input = document.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'fixture-secret');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.querySelector('button[aria-label*="复制"]')).toBeNull();
  let finish!: () => void;
  mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({}); }));
  await act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(input.value).toBe('');
  expect(input.disabled).toBe(true);
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({ action: 'token', expectedVersion: 3, value: 'fixture-secret' });
  await act(async () => finish());
});

it('dismissing the sheet does not cancel the durable request or submit credentials', async () => {
  await render(); await act(async () => button('稍后继续').click());
  expect(onClose).toHaveBeenCalledWith(mocks.data);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('shows the exact peer, full endpoint, objective and shared impact before owner approval', async () => {
  mocks.data = { ...mocks.data, phase: 'approval_required', approval: { accountId: 'bot-a', peerId: 'alice@im.wechat', endpoint: 'https://docs.example.com/private', purpose: '读取我的资料' } };
  await render();
  const text = document.querySelector('[role="dialog"]')!.textContent;
  for (const value of ['bot-a / alice@im.wechat', 'https://docs.example.com/private', '读取我的资料', '不会授予微信用户管理权限']) expect(text).toContain(value);
  expect(document.querySelector('input')).toBeNull();
  expect(document.querySelector('[role="alert"]')).toBeNull();
  await act(async () => button('允许这次连接').click());
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).action).toBe('approve');
});

it('keeps Weixin completion in the sheet and retries only the saved result on delivery failure', async () => {
  mocks.data = { ...mocks.data, phase: 'ready', returnChannel: 'weixin', replyDelivery: 'failed' };
  await render(); expect(onClose).not.toHaveBeenCalled();
  await act(async () => button('重试发送结果').click());
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).action).toBe('retry_delivery');
});

it('returns a ready Web connection to its original chat without another confirmation', async () => {
  mocks.data = { ...mocks.data, phase: 'ready' }; await render();
  expect(onClose).toHaveBeenCalledWith(mocks.data);
});

it('offers the native OAuth link without entering secrets into the conversation', async () => {
  mocks.data = { ...mocks.data, phase: 'authorizing', authorizationUrl: 'https://docs.example.com/authorize?state=fixture' };
  await render(); const link = document.querySelector('a')!;
  expect(link.textContent).toBe('继续登录');
  expect(link.target).toBe('_blank'); expect(link.rel).toContain('noopener');
  expect(document.querySelector('input')).toBeNull();
});

it('submits all documented secret fields together and clears them before the pending request', async () => {
  mocks.data = { ...mocks.data, secretFields: [{ id: 'api', label: 'API key', name: 'X-API-Key', location: 'header' }, { id: 'tenant', label: 'Tenant token', name: 'X-Tenant-Token', location: 'header' }] };
  await render();
  for (const [id, value] of [['api', 'fixture-api'], ['tenant', 'fixture-tenant']]) await act(async () => {
    const input = document.getElementById(`mcp-setup-${id}`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  let finish!: () => void;
  mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({}); }));
  await act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect([...document.querySelectorAll('input')].every(input => input.value === '')).toBe(true);
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({ action: 'token', expectedVersion: 3, value: { api: 'fixture-api', tenant: 'fixture-tenant' } });
  await act(async () => finish());
});

it('disables every recheck action and credential input during the service cooldown', async () => {
  mocks.data = { ...mocks.data, phase: 'auth_unknown', canProvideToken: true, nextRetryAt: Date.now() + 120000 };
  await render();
  expect([...document.querySelectorAll('input')].every(input => input.disabled)).toBe(true);
  expect([...document.querySelectorAll('button')].filter(node => node.textContent === '重新检查').every(node => node.disabled)).toBe(true);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('supports flexible auth methods and custom headers for in-chat MCP re-authorization', async () => {
  mocks.data = {
    ...mocks.data,
    displayName: 'open.teambition.com',
    phase: 'token_required',
    reauth: true,
    defaultAuthMethod: 'headers',
  };
  await render();
  expect(button('验证并继续').disabled).toBe(true);
  const inputs = [...document.querySelectorAll<HTMLInputElement>('form input:not([hidden])')];
  expect(inputs.length).toBeGreaterThanOrEqual(2);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inputs[0], 'Authorization');
    inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    const updatedInputs = [...document.querySelectorAll<HTMLInputElement>('form input:not([hidden])')];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(updatedInputs[1], 'Bearer tb-web-secret');
    updatedInputs[1].dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(button('验证并继续').disabled).toBe(false);
  await act(async () => {
    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({
    action: 'token',
    expectedVersion: 3,
    value: {
      method: 'headers',
      requestHeaders: JSON.stringify([['Authorization', 'Bearer tb-web-secret']]),
    },
  });
});

it('shows the local program, each argument and source before approval and prevents duplicate submissions', async () => {
  const sourceUrl = 'https://example.com/guide';
  mocks.data = { ...mocks.data, phase: 'approval_required', transport: 'stdio', endpointOrigin: 'Gateway local process',
    planApproval: { purpose: '读取项目', sources: [{ url: sourceUrl }],
      execution: { command: 'node', args: ['server file.js', '--read-only'], cwd: '/workspace', sourceUrl } } };
  await render();
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('本地进程');
  expect(dialog.textContent).toContain('Gateway 主机');
  expect([...dialog.querySelectorAll('code')].map(node => node.textContent)).toEqual(['node', '"server file.js"', '"--read-only"', '/workspace']);
  expect(dialog.querySelectorAll('a[href="https://example.com/guide"]')).toHaveLength(1);
  expect(mocks.fetch).not.toHaveBeenCalled();
  let finish!: () => void;
  mocks.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({}); }));
  await act(async () => button('允许运行并连接').click());
  expect(button('正在验证连接').disabled).toBe(true);
  await act(async () => button('正在验证连接').click());
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({ action: 'approve', expectedVersion: 3 });
  await act(async () => finish());
});

it.each([['sse', 'SSE'], ['streamable-http', 'Streamable HTTP']])('reviews the full %s endpoint without local program controls', async (transport, label) => {
  const endpoint = 'https://example.com/service/endpoint';
  mocks.data = { ...mocks.data, phase: 'approval_required', transport, planApproval: { purpose: 'Connect', endpoint, sources: [] } };
  await render();
  expect(document.body.textContent).toContain(label);
  expect(document.body.textContent).toContain(endpoint);
  expect(button('允许这次连接')).toBeTruthy();
  expect(button('允许运行并连接')).toBeUndefined();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('keeps the same dialog and moves focus to the credential after approval', async () => {
  mocks.data = { ...mocks.data, phase: 'approval_required', transport: 'sse',
    planApproval: { purpose: 'Read', endpoint: 'https://example.com/events', sources: [] } };
  await render();
  const dialog = document.querySelector('[role="dialog"]');
  mocks.data = { ...mocks.data, phase: 'token_required', version: 4 };
  await render();
  expect(document.querySelector('[role="dialog"]')).toBe(dialog);
  expect(document.activeElement).toBe(document.querySelector('input'));
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('closes once when the router is still navigating and the ready snapshot refreshes', async () => {
  mocks.data = { ...mocks.data, phase: 'ready' };
  await render();
  mocks.data = { ...mocks.data, version: 5, continuationQueued: true };
  await act(async () => root.render(<McpConversationSetupDialog setupId="test" onClose={value => onClose(value)} />));
  expect(onClose).toHaveBeenCalledTimes(1);
});
