// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  status: vi.fn(),
  submitCode: vi.fn(),
  cancel: vi.fn(),
  cleanup: vi.fn(),
  refreshModels: vi.fn(),
  onConnected: vi.fn(),
}));

vi.mock('@/lib/electron-env', () => ({ isElectron: () => false }));
vi.mock('@/stores/locale-store', () => ({
  useLocaleStore: (selector: (state: { language: 'zh' }) => unknown) => selector({ language: 'zh' }),
}));
vi.mock('@/features/settings/oauth-api', () => ({
  startAsyncOAuthLogin: mocks.start,
  fetchOAuthSessionStatus: mocks.status,
  submitOAuthCode: mocks.submitCode,
  cancelOAuth: mocks.cancel,
  cleanupOAuthSession: mocks.cleanup,
}));
vi.mock('../models-hub-cache', () => ({
  revalidateModelsHubCaches: mocks.refreshModels,
}));

import { OAuthProviderConnect } from '../oauth-provider-connect';

describe('OAuthProviderConnect callback and manual URL flow', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    vi.spyOn(window, 'open').mockReturnValue(null);
    mocks.cleanup.mockResolvedValue(undefined);
    mocks.cancel.mockResolvedValue(undefined);
    mocks.refreshModels.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('supports pasting the redirect URL while waiting for Google AI Ultra OAuth callback', async () => {
    mocks.start.mockResolvedValueOnce({ sessionId: 'ultra-1' });
    mocks.status
      .mockResolvedValueOnce({
        status: 'waiting_code',
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
        message: 'Complete authorization in browser, or paste the redirect URL below',
      })
      .mockResolvedValueOnce({ status: 'completed' });
    mocks.submitCode.mockResolvedValueOnce(undefined);

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <OAuthProviderConnect
            providerId="google-ai-ultra"
            displayName="Google AI Ultra"
            connected={false}
            onConnected={mocks.onConnected}
          />
        </SWRConfig>,
      );
    });

    const authorizeButton = [...container.querySelectorAll('button')].find(btn => btn.textContent?.includes('授权'))!;
    await act(async () => authorizeButton.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

    const input = container.querySelector<HTMLInputElement>('input[type="text"]');
    expect(input).not.toBeNull();
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      nativeSetter.call(input!, 'http://127.0.0.1:43210/oauth2callback?code=ok&state=abc');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submitButton = [...container.querySelectorAll('button')].find(btn => btn.textContent?.includes('提交'))!;
    await act(async () => submitButton.click());
    expect(mocks.submitCode).toHaveBeenCalledWith('ultra-1', 'http://127.0.0.1:43210/oauth2callback?code=ok&state=abc');

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(mocks.onConnected).toHaveBeenCalledOnce();
    expect(mocks.refreshModels).toHaveBeenCalledOnce();
  });

  it('cancels and cleans up an in-flight OAuth session on unmount', async () => {
    mocks.start.mockResolvedValueOnce({ sessionId: 'openai-unmount-1' });
    mocks.status.mockResolvedValue({
      status: 'waiting_code',
      authUrl: 'https://auth.openai.com/authorize?state=unmount',
    });

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <OAuthProviderConnect
            providerId="openai"
            displayName="OpenAI"
            connected={false}
            onConnected={mocks.onConnected}
          />
        </SWRConfig>,
      );
    });

    const authorizeButton = [...container.querySelectorAll('button')].find(btn => btn.textContent?.includes('授权'))!;
    await act(async () => authorizeButton.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

    await act(async () => root.unmount());
    await act(async () => { await Promise.resolve(); });

    expect(mocks.cancel).toHaveBeenCalledWith('openai-unmount-1');
    expect(mocks.cleanup).toHaveBeenCalledWith('openai-unmount-1');
  });
});
