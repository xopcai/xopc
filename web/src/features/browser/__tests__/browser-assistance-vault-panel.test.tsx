// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  fetchAssistanceBrowserVault,
  submitAssistanceVaultLogin,
  submitAssistanceVaultOtp,
  type BrowserVaultEntry,
} from '../browser-vault-api';
import { BrowserAssistanceVaultPanel } from '../browser-assistance-vault-panel';

vi.mock('../browser-vault-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../browser-vault-api')>()),
  fetchAssistanceBrowserVault: vi.fn(),
  submitAssistanceVaultLogin: vi.fn(),
  submitAssistanceVaultOtp: vi.fn(),
}));

const savedEntry: BrowserVaultEntry = {
  id: 'vault_12306',
  origin: 'https://kyfw.12306.cn',
  label: '12306 个人账号',
  username: '138****8888',
  usernameHint: '138****8888',
  policy: 'ask',
  sensitiveOrigin: false,
  hasTotp: true,
  createdAt: 1,
  updatedAt: 1,
};

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('BrowserAssistanceVaultPanel', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.mocked(fetchAssistanceBrowserVault).mockReset();
    vi.mocked(submitAssistanceVaultLogin).mockReset();
    vi.mocked(submitAssistanceVaultOtp).mockReset();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('shows inline secure login form on cold start, submits with saveToVault, and resumes', async () => {
    vi.mocked(fetchAssistanceBrowserVault).mockResolvedValue({
      origin: 'https://kyfw.12306.cn',
      assistanceId: 'wait-1',
      mode: 'extension',
      category: 'login',
      sensitiveOrigin: false,
      canFill: true,
      canSave: true,
      entries: [],
    });
    vi.mocked(submitAssistanceVaultLogin).mockResolvedValue({
      origin: 'https://kyfw.12306.cn',
      credentialId: 'vault_new',
      filledUsername: true,
      filledPassword: true,
      resumed: true,
      savedEntry,
    });
    const onResumed = vi.fn();

    await act(async () => {
      root.render(
        <BrowserAssistanceVaultPanel
          conversationId="conv-1"
          assistanceId="wait-1"
          category="login"
          site="kyfw.12306.cn"
          zh
          onResumed={onResumed}
        />,
      );
    });

    const userInput = container.querySelector<HTMLInputElement>('input[name="username"]')!;
    const passInput = container.querySelector<HTMLInputElement>('input[name="password"]')!;
    expect(userInput).toBeTruthy();
    expect(passInput).toBeTruthy();

    await act(async () => {
      setNativeInputValue(userInput, '13812348888');
      setNativeInputValue(passInput, 'Secret12306!');
    });

    const submitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('安全填入并登录'),
    );
    expect(submitBtn).toBeTruthy();
    await act(async () => {
      submitBtn!.click();
    });

    expect(submitAssistanceVaultLogin).toHaveBeenCalledWith('conv-1', {
      mode: 'direct',
      assistanceId: 'wait-1',
      username: '13812348888',
      password: 'Secret12306!',
      saveToVault: true,
      deferSaveUntilVerified: true,
      policy: 'ask',
      autoResume: true,
    });
    expect(onResumed).toHaveBeenCalledTimes(1);
    expect(passInput.value).toBe('');
  });

  it('lists saved Vault accounts first and supports one-click sign-in without entering the browser', async () => {
    vi.mocked(fetchAssistanceBrowserVault).mockResolvedValue({
      origin: 'https://kyfw.12306.cn',
      assistanceId: 'wait-2',
      mode: 'managed',
      category: 'login',
      sensitiveOrigin: false,
      canFill: true,
      canSave: true,
      entries: [savedEntry],
    });
    vi.mocked(submitAssistanceVaultLogin).mockResolvedValue({
      origin: 'https://kyfw.12306.cn',
      credentialId: savedEntry.id,
      filledUsername: true,
      filledPassword: true,
      resumed: true,
    });
    const onResumed = vi.fn();

    await act(async () => {
      root.render(
        <BrowserAssistanceVaultPanel
          conversationId="conv-1"
          assistanceId="wait-2"
          category="login"
          site="kyfw.12306.cn"
          zh
          onResumed={onResumed}
        />,
      );
    });

    expect(container.textContent).toContain('12306 个人账号');
    expect(container.textContent).toContain('138****8888');
    expect(container.querySelector('input[name="password"]')).toBeNull();

    const signInBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('一键登录'),
    );
    expect(signInBtn).toBeTruthy();
    await act(async () => {
      signInBtn!.click();
    });

    expect(submitAssistanceVaultLogin).toHaveBeenCalledWith('conv-1', {
      mode: 'saved',
      assistanceId: 'wait-2',
      credentialId: 'vault_12306',
      autoResume: true,
    });
    expect(onResumed).toHaveBeenCalledTimes(1);
  });

  it('shows inline notice without resuming when the page has no password inputs', async () => {
    vi.mocked(fetchAssistanceBrowserVault).mockResolvedValue({
      origin: 'https://kyfw.12306.cn',
      assistanceId: 'wait-3',
      mode: 'extension',
      category: 'login',
      sensitiveOrigin: false,
      canFill: true,
      canSave: true,
      entries: [savedEntry],
    });
    vi.mocked(submitAssistanceVaultLogin).mockResolvedValue({
      origin: 'https://kyfw.12306.cn',
      credentialId: savedEntry.id,
      filledUsername: false,
      filledPassword: false,
      resumed: false,
    });
    const onResumed = vi.fn();

    await act(async () => {
      root.render(
        <BrowserAssistanceVaultPanel
          conversationId="conv-1"
          assistanceId="wait-3"
          category="login"
          site="kyfw.12306.cn"
          zh
          onResumed={onResumed}
        />,
      );
    });

    const signInBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('一键登录'),
    );
    await act(async () => {
      signInBtn!.click();
    });

    expect(onResumed).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('未检测到账号密码输入框');
  });

  it('supports both saved TOTP and direct SMS/email verification codes on mfa assistance and prevents duplicate submit after resume', async () => {
    vi.mocked(fetchAssistanceBrowserVault).mockResolvedValue({
      origin: 'https://kyfw.12306.cn',
      assistanceId: 'wait-mfa',
      mode: 'managed',
      category: 'mfa',
      sensitiveOrigin: false,
      canFill: true,
      canSave: true,
      entries: [savedEntry],
    });
    vi.mocked(submitAssistanceVaultOtp).mockResolvedValue({
      origin: 'https://kyfw.12306.cn',
      filled: true,
      resumed: true,
    });
    const onResumed = vi.fn();

    await act(async () => {
      root.render(
        <BrowserAssistanceVaultPanel
          conversationId="conv-1"
          assistanceId="wait-mfa"
          category="mfa"
          site="kyfw.12306.cn"
          zh
          onResumed={onResumed}
        />,
      );
    });

    const totpBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('填入 2FA'),
    );
    expect(totpBtn).toBeTruthy();
    await act(async () => {
      totpBtn!.click();
    });
    expect(submitAssistanceVaultOtp).toHaveBeenCalledWith('conv-1', {
      mode: 'totp',
      assistanceId: 'wait-mfa',
      credentialId: 'vault_12306',
      autoResume: true,
    });
    // After resumed=true, controls stay disabled to prevent double-submit while preview refreshes.
    expect(totpBtn!.disabled).toBe(true);
    expect(onResumed).toHaveBeenCalledTimes(1);

    // Remount with a new assistanceId for direct SMS/email verification code submission.
    vi.mocked(fetchAssistanceBrowserVault).mockResolvedValue({
      origin: 'https://kyfw.12306.cn',
      assistanceId: 'wait-mfa-2',
      mode: 'managed',
      category: 'mfa',
      sensitiveOrigin: false,
      canFill: true,
      canSave: true,
      entries: [],
    });
    await act(async () => {
      root.render(
        <BrowserAssistanceVaultPanel
          conversationId="conv-1"
          assistanceId="wait-mfa-2"
          category="mfa"
          site="kyfw.12306.cn"
          zh
          onResumed={onResumed}
        />,
      );
    });

    const otpInput = container.querySelector<HTMLInputElement>('input[name="one-time-code"]')!;
    await act(async () => {
      setNativeInputValue(otpInput, '492817');
    });
    const fillOtpBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('填入并继续'),
    );
    await act(async () => {
      fillOtpBtn!.click();
    });
    expect(submitAssistanceVaultOtp).toHaveBeenLastCalledWith('conv-1', {
      mode: 'code',
      assistanceId: 'wait-mfa-2',
      code: '492817',
      autoResume: true,
    });
    expect(onResumed).toHaveBeenCalledTimes(2);
  });

  it('keeps pure QR-only login compact until the user chooses password sign-in', async () => {
    vi.mocked(fetchAssistanceBrowserVault).mockResolvedValue({
      origin: 'https://qr.example.test',
      assistanceId: 'wait-qr',
      mode: 'managed',
      category: 'login',
      sensitiveOrigin: false,
      canFill: true,
      canSave: true,
      formHints: { hasPasswordInput: false, hasOtpInput: false, hasQrLoginCue: true },
      entries: [],
    });

    await act(async () => {
      root.render(
        <BrowserAssistanceVaultPanel
          conversationId="conv-1"
          assistanceId="wait-qr"
          category="login"
          site="qr.example.test"
          zh
        />,
      );
    });

    expect(container.querySelector('input[name="password"]')).toBeNull();
    expect(container.textContent).toContain('当前页为扫码登录');

    const switchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('改用账号密码'),
    );
    expect(switchBtn).toBeTruthy();
    await act(async () => {
      switchBtn!.click();
    });
    expect(container.querySelector('input[name="password"]')).toBeTruthy();
  });
});
