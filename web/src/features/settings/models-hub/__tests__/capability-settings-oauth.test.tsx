// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchModelSetup: vi.fn(),
  previewModelSetup: vi.fn(),
  applyModelSetup: vi.fn(),
  startOAuth: vi.fn(),
  fetchOAuthStatus: vi.fn(),
  submitOAuthCode: vi.fn(),
  cancelOAuth: vi.fn(),
  cleanupOAuthSession: vi.fn(),
  revalidateCaches: vi.fn(),
}));

vi.mock('@/lib/electron-env', () => ({ isElectron: () => false }));
vi.mock('@/stores/locale-store', () => ({
  useLocaleStore: (selector: (state: { language: 'en' }) => unknown) => selector({ language: 'en' }),
}));
vi.mock('../connected-providers-grid', () => ({
  useConnectedProviders: () => ({
    cards: [],
    builtinRows: [
      {
        id: 'openai',
        name: 'OpenAI',
        configured: false,
        supportsApiKey: true,
        supportsOAuth: true,
        authMode: 'api-key',
        authStatus: 'disconnected',
        setupProfile: { name: 'OpenAI', brand: 'openai' },
      },
    ],
    customConfig: undefined,
    allModels: [],
    loading: false,
  }),
  ConnectedProvidersGrid: () => null,
}));
vi.mock('../model-uses-list', () => ({ ModelUsesList: () => <div data-testid="model-uses" /> }));
vi.mock('../model-execution-settings', () => ({ ModelExecutionSettings: () => null }));
vi.mock('../media-service-connections', () => ({ MediaServiceConnections: () => null }));
vi.mock('../../voice-settings', () => ({ VoiceSettingsPanel: () => null }));
vi.mock('../../image-models-settings', () => ({ ImageModelsSettingsPanel: () => null }));
vi.mock('../provider-setup-api', () => ({
  fetchModelSetup: mocks.fetchModelSetup,
  previewModelSetup: mocks.previewModelSetup,
  applyModelSetup: mocks.applyModelSetup,
}));
vi.mock('@/features/settings/oauth-api', () => ({
  startAsyncOAuthLogin: mocks.startOAuth,
  fetchOAuthSessionStatus: mocks.fetchOAuthStatus,
  submitOAuthCode: mocks.submitOAuthCode,
  cancelOAuth: mocks.cancelOAuth,
  cleanupOAuthSession: mocks.cleanupOAuthSession,
}));
vi.mock('../models-hub-cache', () => ({
  revalidateModelsHubCaches: mocks.revalidateCaches,
}));
vi.mock('@/components/ui/popover-select', () => ({
  Select: (props: Record<string, unknown>) => <select {...props} />,
  SelectOption: (props: Record<string, unknown>) => <option {...props} />,
}));

import '../capabilities-settings-panel';
import { CapabilitySettingsSheet } from '../capability-settings-sheet';
import { openCapabilitySettings } from '../open-capability-settings';

const openaiSetupPreview = (configured = false) => ({
  providerId: 'openai',
  configured,
  revision: 'rev-1',
  profile: {
    id: 'openai',
    name: 'OpenAI',
    access: 'api',
    credential: 'oauth',
  },
  taskModels: {},
  uses: [
    {
      id: 'chat',
      recommended: 'openai/gpt-5',
      selected: true,
      choices: [{ id: 'openai/gpt-5', name: 'GPT-5' }],
    },
  ],
});

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('CapabilitySettingsSheet inline OAuth flow', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    vi.spyOn(window, 'open').mockReturnValue(null);
    mocks.fetchModelSetup.mockResolvedValue(openaiSetupPreview(false));
    mocks.previewModelSetup.mockResolvedValue(openaiSetupPreview(false));
    mocks.applyModelSetup.mockResolvedValue(undefined);
    mocks.submitOAuthCode.mockResolvedValue(undefined);
    mocks.cancelOAuth.mockResolvedValue(undefined);
    mocks.cleanupOAuthSession.mockResolvedValue(undefined);
    mocks.revalidateCaches.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  async function openOpenAIOAuthToWaitingCode() {
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <MemoryRouter>
            <CapabilitySettingsSheet />
          </MemoryRouter>
        </SWRConfig>,
      );
    });

    await act(async () => {
      openCapabilitySettings('chat', 'services');
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks(12);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks(12);
    });

    const openaiButton = [...document.querySelectorAll('button')].find(
      (btn) => btn.textContent?.includes('OpenAI') && btn.textContent?.includes('Connect'),
    );
    expect(openaiButton).toBeDefined();
    await act(async () => {
      openaiButton!.click();
      await flushMicrotasks();
    });

    const oauthRadio = document.querySelector<HTMLInputElement>('input[type="radio"][value="oauth"]');
    expect(oauthRadio).not.toBeNull();
    await act(async () => {
      oauthRadio!.click();
      await flushMicrotasks();
    });

    const authorizeButton = [...document.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === 'Authorize',
    );
    expect(authorizeButton).toBeDefined();
    await act(async () => {
      authorizeButton!.click();
      await flushMicrotasks();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      await flushMicrotasks();
    });
  }

  it('keeps redirect URL input editable and Submit usable during waiting_code while distinguishing waiting from saving', async () => {
    mocks.startOAuth.mockResolvedValueOnce({ sessionId: 'oauth-session-1' });
    mocks.fetchOAuthStatus
      .mockResolvedValueOnce({
        status: 'waiting_code',
        authUrl: 'https://auth.openai.com/authorize?state=xyz',
        message: 'Paste the final redirect URL if the browser did not redirect back.',
      })
      .mockResolvedValueOnce({ status: 'completed' });

    await openOpenAIOAuthToWaitingCode();

    const dialog = document.querySelector('[data-capability-settings-sheet]')!;
    expect(dialog.querySelector('footer')?.textContent).toContain('Waiting for authorization…');
    expect(dialog.querySelector('footer')?.textContent).not.toContain('Saving…');

    const redirectInput = dialog.querySelector<HTMLInputElement>('input[type="text"]');
    expect(redirectInput).not.toBeNull();
    expect(redirectInput!.disabled).toBe(false);
    expect(redirectInput!.matches(':disabled')).toBe(false);

    const cancelButton = [...dialog.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === 'Cancel');
    expect(cancelButton).toBeDefined();
    expect(cancelButton!.matches(':disabled')).toBe(false);

    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      nativeSetter.call(redirectInput!, 'http://localhost:1455/auth/callback?code=abc&state=xyz');
      redirectInput!.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const submitButton = [...dialog.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === 'Submit');
    expect(submitButton).toBeDefined();
    expect(submitButton!.matches(':disabled')).toBe(false);

    await act(async () => {
      submitButton!.click();
      await flushMicrotasks();
    });
    expect(mocks.submitOAuthCode).toHaveBeenCalledWith(
      'oauth-session-1',
      'http://localhost:1455/auth/callback?code=abc&state=xyz',
    );

    mocks.previewModelSetup.mockResolvedValue(openaiSetupPreview(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      await flushMicrotasks();
    });

    const doneButton = [...dialog.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === 'Done');
    expect(doneButton?.disabled).toBe(false);
    expect(dialog.querySelector('footer')?.textContent).not.toContain('Waiting for authorization…');
  });

  it('allows cancelling pending OAuth in the sheet and releases the backend session', async () => {
    mocks.startOAuth.mockResolvedValueOnce({ sessionId: 'oauth-session-cancel' });
    mocks.fetchOAuthStatus.mockResolvedValue({
      status: 'waiting_code',
      authUrl: 'https://auth.openai.com/authorize?state=cancel',
    });

    await openOpenAIOAuthToWaitingCode();

    const dialog = document.querySelector('[data-capability-settings-sheet]')!;
    const doneButton = [...dialog.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === 'Done')!;
    expect(doneButton.disabled).toBe(true);

    const cancelButton = [...dialog.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === 'Cancel')!;
    expect(cancelButton.matches(':disabled')).toBe(false);

    await act(async () => {
      cancelButton.click();
      await flushMicrotasks();
    });

    expect(mocks.cancelOAuth).toHaveBeenCalledWith('oauth-session-cancel');
    expect(mocks.cleanupOAuthSession).toHaveBeenCalledWith('oauth-session-cancel');
    expect(doneButton.disabled).toBe(false);
    expect(dialog.querySelector('footer')?.textContent).not.toContain('Waiting for authorization…');
  });
});
