// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  data: { mode: 'remote', origin: 'https://gateway.example', remoteOrigin: 'https://gateway.example', hasCredential: true, endpointConnected: true },
  mutate: vi.fn(), switch: vi.fn(),
}));
vi.mock('@/features/gateway/use-desktop-gateway-connection', () => ({ useDesktopGatewayConnection: () => ({ data: mocks.data, mutate: mocks.mutate }) }));
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: () => 'zh' }));

import { DesktopGatewayConnection } from '../desktop-gateway-connection';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: ReturnType<typeof createRoot>, container: HTMLDivElement;
beforeEach(async () => {
  vi.clearAllMocks();
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { gateway: { connection: vi.fn(), switchConnection: mocks.switch } } });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<DesktopGatewayConnection />));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); delete window.electronAPI; });
async function click(text: string) { const button = [...container.querySelectorAll('button')].find(button => button.textContent === text)!; await act(async () => button.click()); }
async function address(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[autocomplete="url"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function submit() { await act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); }

it('shows a compact current connection and opens editing only on request', async () => {
  expect(container.querySelector('form')).toBeNull();
  expect(container.textContent).toContain('gateway.example'); expect(container.textContent).toContain('本机已授权能力已就绪');
  await click('更改连接'); expect(container.querySelector('form')).not.toBeNull();
  expect(container.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('');
  expect([...container.querySelectorAll('button')].find(button => button.textContent === '连接并切换')?.disabled).toBe(true);
  await address('https://other.example'); await click('取消');
  expect(container.querySelector('form')).toBeNull(); expect(mocks.switch).not.toHaveBeenCalled();
});
it('does not reuse a saved token for another address', async () => {
  await click('更改连接'); await address('https://other.example'); await submit();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('请输入此服务的访问令牌'); expect(mocks.switch).not.toHaveBeenCalled();
});
it('validates the server address without sending a native request', async () => {
  await click('更改连接'); await address('https://gateway.example/private'); await submit();
  expect(container.querySelector('[aria-invalid="true"]')).not.toBeNull(); expect(mocks.switch).not.toHaveBeenCalled();
});
it('discovers XOPC Cloud Brain via /.well-known/xopc-platform and connects in 1 click using saved cloud credentials', async () => {
  const discoverCloud = vi.fn().mockResolvedValue({
    ok: true,
    discovery: {
      platformUrl: 'https://console.xopc.ai',
      platformId: 'xopc-cloud',
      displayName: 'XOPC Cloud',
      region: 'ap-east-1',
      deploymentMode: 'cloud',
      managedRuntime: true,
      brainOrigin: 'https://brain.xopc.ai',
      consoleLoginUrl: 'https://console.xopc.ai/access/models',
      hasSavedCloudToken: true,
    },
  });
  const connectCloud = vi.fn().mockResolvedValue({
    ok: true,
    brainOrigin: 'https://brain.xopc.ai',
    displayName: 'XOPC Cloud',
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      gateway: {
        connection: vi.fn(),
        switchConnection: mocks.switch,
        discoverCloud,
        connectCloud,
      },
    },
  });
  await act(async () => root.render(<DesktopGatewayConnection />));
  await click('更改连接');

  // Open the project PopoverSelect ("连接到") and choose "XOPC Cloud 云端大脑（伴侣模式）"
  const selectTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="连接到"]')!;
  await act(async () => selectTrigger.click());
  const cloudOption = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
    el => el.textContent?.includes('XOPC Cloud 云端大脑（伴侣模式）'),
  )!;
  await act(async () => cloudOption.click());

  expect(discoverCloud).toHaveBeenCalledWith({ platformUrl: 'https://console.xopc.ai' });
  expect(container.textContent).toContain('XOPC Cloud (ap-east-1)');
  expect(container.textContent).toContain('https://brain.xopc.ai');

  await submit();
  expect(connectCloud).toHaveBeenCalledWith({ platformUrl: 'https://console.xopc.ai' });
  expect(mocks.mutate).toHaveBeenCalled();
});

it('signs in to XOPC Cloud with a 2-step email OTP flow', async () => {
  const cloudSendOtp = vi.fn().mockResolvedValue({ ok: true, cloudOrigin: 'https://app.xopc.ai' });
  const cloudVerifyOtp = vi.fn().mockResolvedValue({
    ok: true,
    cloudOrigin: 'https://app.xopc.ai',
    email: 'ada@example.com',
    displayName: 'Ada',
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      gateway: {
        connection: vi.fn(),
        switchConnection: mocks.switch,
        cloudSendOtp,
        cloudVerifyOtp,
      },
    },
  });
  await act(async () => root.render(<DesktopGatewayConnection />));
  await click('更改连接');

  const selectTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="连接到"]')!;
  await act(async () => selectTrigger.click());
  const cloudAccountOption = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
    el => el.textContent?.includes('XOPC Cloud'),
  )!;
  await act(async () => cloudAccountOption.click());

  const emailInput = container.querySelector<HTMLInputElement>('input[type="email"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(emailInput, 'ada@example.com');
    emailInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('发送验证码');
  expect(cloudSendOtp).toHaveBeenCalledWith({ email: 'ada@example.com' });

  const otpInput = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(otpInput, '123456');
    otpInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await submit();
  expect(cloudVerifyOtp).toHaveBeenCalledWith({ email: 'ada@example.com', otp: '123456' });
  expect(mocks.mutate).toHaveBeenCalled();
});
