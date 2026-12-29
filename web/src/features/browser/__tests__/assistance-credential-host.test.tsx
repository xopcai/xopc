// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AssistanceCredentialHost,
  AssistanceCredentialTrigger,
  useAssistanceCredentialStore,
} from '@/features/browser/assistance-credential-host';

const vaultApi = vi.hoisted(() => ({
  fetchAssistanceBrowserVault: vi.fn(),
  submitAssistanceVaultLogin: vi.fn(),
  submitAssistanceVaultOtp: vi.fn(),
  vaultErrorText: vi.fn((err: unknown) => String(err)),
}));

vi.mock('@/features/browser/browser-vault-api', () => vaultApi);

describe('AssistanceCredentialHost', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    useAssistanceCredentialStore.setState({ session: null, hostCount: 0 });
    vaultApi.fetchAssistanceBrowserVault.mockResolvedValue({
      origin: 'https://example.com',
      sensitiveOrigin: false,
      entries: [],
      formHints: { hasPasswordInput: true, hasQrLoginCue: false },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAssistanceCredentialStore.setState({ session: null, hostCount: 0 });
    vi.clearAllMocks();
  });

  it('keeps an open credential dialog and typed draft intact even after the triggering message card unmounts', async () => {
    function Harness({ showCard, conversationId }: { showCard: boolean; conversationId: string }) {
      return (
        <div>
          <AssistanceCredentialHost conversationId={conversationId} />
          {showCard ? (
            <AssistanceCredentialTrigger
              conversationId={conversationId}
              assistanceId="wait-42"
              category="login"
              site="example.com"
              zh={false}
            />
          ) : null}
        </div>
      );
    }

    await act(async () => {
      root.render(<Harness showCard conversationId="conv-1" />);
    });

    const triggerBtn = container.querySelector<HTMLButtonElement>('[data-assistance-credential-trigger="login"] button');
    expect(triggerBtn).not.toBeNull();

    await act(async () => {
      triggerBtn!.click();
    });

    const dialog = document.body.querySelector('[data-assistance-credential-host]');
    expect(dialog).not.toBeNull();
    const usernameInput = dialog?.querySelector<HTMLInputElement>('input[name="username"]');
    expect(usernameInput).not.toBeNull();

    // Simulate user typing into the credential dialog.
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(usernameInput, 'alice@example.com');
      usernameInput!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(usernameInput!.value).toBe('alice@example.com');

    // Simulate virtualized list recycling: unmount the message card while dialog stays open.
    await act(async () => {
      root.render(<Harness showCard={false} conversationId="conv-1" />);
    });

    const stillOpenDialog = document.body.querySelector('[data-assistance-credential-host]');
    expect(stillOpenDialog).not.toBeNull();
    expect(stillOpenDialog?.querySelector<HTMLInputElement>('input[name="username"]')?.value).toBe('alice@example.com');

    // Switching conversations closes and clears the credential host automatically.
    await act(async () => {
      root.render(<Harness showCard={false} conversationId="conv-2" />);
    });
    expect(document.body.querySelector('[data-assistance-credential-host]')).toBeNull();
  });
});
