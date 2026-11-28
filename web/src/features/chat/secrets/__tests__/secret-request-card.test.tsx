// @vitest-environment jsdom
import type { SecretRequestView, SecretSubmissionPayload } from '@xopcai/gateway-contract';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

import { SecretRequestCard } from '../secret-request-card';
import type { SecretRequestSubmitResult } from '../use-chat-secret-requests';

const enLabels = messages('en').chat.secretRequest;

function makeRequest(overrides: Partial<SecretRequestView> = {}): SecretRequestView {
  return {
    requestId: 'req-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    toolCallId: 'tc-1',
    label: 'OpenAI API Key',
    reason: 'Required to run the evaluation script.',
    delivery: 'tool',
    status: 'pending',
    supportsReference: false,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('SecretRequestCard', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    useLocaleStore.setState({ language: 'en' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('renders password hygiene attributes and preserves caret selection across eye reveal toggle', () => {
    act(() => {
      root.render(
        <SecretRequestCard
          request={makeRequest({ url: 'https://platform.openai.com/api-keys' })}
          onSubmit={vi.fn(async () => ({ ok: true as const }))}
        />,
      );
    });

    const form = container.querySelector('form')!;
    expect(form.getAttribute('autocomplete')).toBe('off');

    const input = container.querySelector('input')!;
    expect(input.type).toBe('password');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('autocorrect')).toBe('off');
    expect(input.getAttribute('autocapitalize')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
    expect(input.hasAttribute('data-1p-ignore')).toBe(true);
    expect(input.getAttribute('data-lpignore')).toBe('true');
    expect(input.getAttribute('data-bwignore')).toBe('');

    const link = container.querySelector('a')!;
    expect(link.href).toBe('https://platform.openai.com/api-keys');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    expect(link.textContent).toContain('Open platform.openai.com');
    expect(container.textContent).toContain(enLabels.privacyTool);

    act(() => {
      setInputValue(input, 'sk-secret-value');
      input.focus();
      input.setSelectionRange(3, 9);
    });

    const toggleBtn = container.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
    const setSelSpy = vi.spyOn(input, 'setSelectionRange');

    act(() => {
      toggleBtn.click();
    });

    expect(input.type).toBe('text');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
    expect(setSelSpy).toHaveBeenCalledWith(3, 9);
  });

  it('clears input immediately on submit before RPC settles and restores only on failure', async () => {
    let resolveRpc!: (result: SecretRequestSubmitResult) => void;
    const onSubmit = vi.fn(
      (_payload: SecretSubmissionPayload) =>
        new Promise<SecretRequestSubmitResult>((resolve) => {
          resolveRpc = resolve;
        }),
    );

    act(() => {
      root.render(<SecretRequestCard request={makeRequest()} onSubmit={onSubmit} />);
    });

    const input = container.querySelector('input')!;
    const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitBtn.disabled).toBe(true);

    act(() => {
      setInputValue(input, 'super-secret-token');
    });
    expect(submitBtn.disabled).toBe(false);

    await act(async () => {
      submitBtn.click();
    });

    expect(onSubmit).toHaveBeenCalledWith({ action: 'save', value: 'super-secret-token' });
    // Cleared immediately while RPC is still in-flight
    expect(input.value).toBe('');

    await act(async () => {
      resolveRpc({ ok: false, error: 'Agent stopped before receiving secret' });
    });

    // Restored on error and card stays pending with role="alert"
    expect(input.value).toBe('super-secret-token');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Agent stopped before receiving secret',
    );
    expect(container.querySelector('[data-secret-request-status="pending"]')).toBeTruthy();

    // Now test success path leaves input cleared
    await act(async () => {
      submitBtn.click();
    });
    expect(input.value).toBe('');
    await act(async () => {
      resolveRpc({ ok: true });
    });
    expect(input.value).toBe('');
  });

  it('uses PopoverSelect (never native <select>) for 1Password references when supportsReference && !fields?.length', async () => {
    const onSubmit = vi.fn(async () => ({ ok: true as const }));
    act(() => {
      root.render(
        <SecretRequestCard
          request={makeRequest({ supportsReference: true, delivery: 'file' })}
          onSubmit={onSubmit}
        />,
      );
    });

    expect(container.querySelector('select')).toBeNull();
    expect(container.textContent).toContain(enLabels.privacyFileOne);

    const sourceTrigger = container.querySelector<HTMLButtonElement>(
      `button[aria-label="Secret source for OpenAI API Key"]`,
    )!;
    expect(sourceTrigger).toBeTruthy();

    await act(async () => {
      sourceTrigger.click();
    });

    const onePassOption = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent === enLabels.onePasswordLabel,
    )!;
    expect(onePassOption).toBeTruthy();

    await act(async () => {
      onePassOption.click();
    });

    const refInput = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(refInput.placeholder).toBe('op://vault/item/field');

    // Invalid op:// reference shows inline alert without calling onSubmit
    act(() => {
      setInputValue(refInput, 'bad-reference');
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(enLabels.invalidReference);

    // Valid op:// reference submits reference payload
    act(() => {
      setInputValue(refInput, 'op://Engineering/OpenAI/api_key');
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    expect(onSubmit).toHaveBeenCalledWith({
      action: 'save',
      reference: { provider: 'one_password', reference: 'op://Engineering/OpenAI/api_key' },
    });
  });

  it('never shows reference selector for multi-field requests and renders compact answered rows', async () => {
    const onSubmit = vi.fn(async () => ({ ok: true as const }));
    act(() => {
      root.render(
        <SecretRequestCard
          request={makeRequest({
            supportsReference: true,
            delivery: 'file',
            fields: [
              { id: 'user', label: 'Username', secret: false },
              { id: 'pass', label: 'Password', secret: true },
            ],
          })}
          onSubmit={onSubmit}
        />,
      );
    });

    expect(
      container.querySelector(`button[aria-label="Secret source for OpenAI API Key"]`),
    ).toBeNull();
    expect(container.textContent).toContain(enLabels.privacyFileMany);

    const inputs = container.querySelectorAll('input');
    expect(inputs).toHaveLength(2);
    expect(inputs[0].type).toBe('text');
    expect(inputs[1].type).toBe('password');

    act(() => {
      setInputValue(inputs[0], 'alice');
      setInputValue(inputs[1], 'hunter2');
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    expect(onSubmit).toHaveBeenCalledWith({
      action: 'save',
      values: { user: 'alice', pass: 'hunter2' },
    });

    // Answered states
    for (const [status, expectedText] of [
      ['saved', enLabels.savedNotice],
      ['declined', enLabels.declinedNotice],
      ['cancelled', enLabels.cancelledNotice],
    ] as const) {
      act(() => {
        root.render(
          <SecretRequestCard
            request={makeRequest({ status })}
            onSubmit={onSubmit}
          />,
        );
      });
      expect(container.querySelector('form')).toBeNull();
      expect(container.textContent).toContain(`OpenAI API Key · ${expectedText}`);
    }
  });

  it('does not render an anchor when url uses a dangerous scheme or userinfo', () => {
    for (const unsafeRequest of [
      makeRequest({ url: 'javascript:alert(1)' }),
      makeRequest({ url: 'https://user:pass@example.com/login' }),
      makeRequest({ reason: 'Open https://user:pass@example.com/login to copy your token.' }),
    ]) {
      act(() => {
        root.render(
          <SecretRequestCard
            request={unsafeRequest}
            onSubmit={vi.fn(async () => ({ ok: true as const }))}
          />,
        );
      });
      expect(container.querySelector('a')).toBeNull();
      expect(container.textContent).not.toContain('Open example.com');
    }
  });

  it('clears both localError and parent submitError when editing input or switching source mode after 422', async () => {
    const onClearErrorSpy = vi.fn();

    function ControlledCard() {
      const [submitError, setSubmitError] = useState<string | null>(null);
      return (
        <SecretRequestCard
          request={makeRequest({ supportsReference: true })}
          submitError={submitError}
          onSubmit={async () => {
            const error = 'Unlock 1Password';
            setSubmitError(error);
            return { ok: false, error };
          }}
          onClearError={(requestId) => {
            onClearErrorSpy(requestId);
            setSubmitError(null);
          }}
        />
      );
    }

    act(() => {
      root.render(<ControlledCard />);
    });

    // Trigger 422 error on direct input
    const directInput = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    act(() => {
      setInputValue(directInput, 'val-1');
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Unlock 1Password');

    // Editing direct input clears role="alert" (both localError and parent submitError)
    act(() => {
      setInputValue(directInput, 'val-2');
    });
    expect(onClearErrorSpy).toHaveBeenCalledWith('req-1');
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // Switch to 1Password mode, trigger 422 error on reference input, then edit reference input
    const sourceTrigger = container.querySelector<HTMLButtonElement>(
      `button[aria-label="Secret source for OpenAI API Key"]`,
    )!;
    await act(async () => {
      sourceTrigger.click();
    });
    const onePassOption = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent === enLabels.onePasswordLabel,
    )!;
    await act(async () => {
      onePassOption.click();
    });

    const refInput = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    act(() => {
      setInputValue(refInput, 'op://Engineering/OpenAI/api_key');
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Unlock 1Password');

    act(() => {
      setInputValue(refInput, 'op://Engineering/OpenAI/api_key_2');
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // Trigger 422 again, then switch source mode back to direct -> clears parent error too
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Unlock 1Password');

    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(`button[aria-label="Secret source for OpenAI API Key"]`)!
        .click();
    });
    const directOption = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent === enLabels.valueSource,
    )!;
    await act(async () => {
      directOption.click();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});
