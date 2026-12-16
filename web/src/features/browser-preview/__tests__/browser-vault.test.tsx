// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserVaultPanel } from '@/features/settings/browser/browser-vault-panel';

import { fetchExternalVaultProviders, listBrowserVaultEntries, type BrowserVaultEntry } from '../browser-vault-api';
import { canResumeWait } from '../managed-browser-control';
import { ManagedBrowserVaultMenu } from '../managed-browser-vault-menu';

vi.mock('../browser-vault-api', async importOriginal => ({
  ...await importOriginal<typeof import('../browser-vault-api')>(),
  listBrowserVaultEntries: vi.fn(),
  fetchExternalVaultProviders: vi.fn(),
}));

const entry: BrowserVaultEntry = {
  id: 'example', label: 'Example account', origin: 'https://example.test', username: 'alice',
  usernameHint: 'al***', policy: 'ask', sensitiveOrigin: false, hasTotp: false, createdAt: 1, updatedAt: 1,
};
const list = vi.mocked(listBrowserVaultEntries);
const props = { conversationId: 'c', clientId: 'client', epoch: 1, zh: false, origin: entry.origin };

describe('browser vault surfaces', () => {
  let container: HTMLDivElement;
  let root: Root;
  const click = async (label: string) => {
    const button = Array.from(document.querySelectorAll('button')).find(node =>
      node.textContent?.trim() === label || node.getAttribute('aria-label') === label);
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    list.mockReset().mockResolvedValue({ entries: [entry], canManage: true });
    vi.mocked(fetchExternalVaultProviders).mockResolvedValue([]);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('drops the open form on a site change and ignores responses for the previous lease', async () => {
    await act(async () => root.render(<ManagedBrowserVaultMenu {...props} />));
    await click('Credential Vault');
    await click('Save a new login');
    const field = document.querySelector<HTMLInputElement>('input[name="password"]')!;
    field.value = 'unsaved';
    let finish!: (value: Awaited<ReturnType<typeof listBrowserVaultEntries>>) => void;
    list.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await act(async () => root.render(<ManagedBrowserVaultMenu {...props} origin="https://other.test" />));
    expect(document.querySelector('input[name="password"]')).toBeNull();
    list.mockResolvedValue({ entries: [], canManage: false });
    await act(async () => root.render(<ManagedBrowserVaultMenu {...props} epoch={2} origin="https://other.test" />));
    await act(async () => finish({ entries: [entry], canManage: true }));
    expect(container.textContent).not.toContain('1');
    await click('Credential Vault');
    expect(document.body.textContent).not.toContain('Example account');
    expect(document.body.textContent).not.toContain('Save a new login');
  });

  it('distinguishes an unavailable vault from an empty vault and retries without a reload', async () => {
    list.mockRejectedValueOnce(new Error('private internal reason'));
    await act(async () => root.render(<BrowserVaultPanel zh={false} />));
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
    expect(container.textContent).not.toMatch(/private internal reason|No saved credentials/);
    await click('Retry');
    expect(container.textContent).toContain('Example account');
    await click('Edit credential');
    expect(document.querySelector('input[type="password"]')?.getAttribute('value')).toBe('');
    await click('Cancel');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('allows direct return only during an actionable managed wait', () => {
    const waiting = { mode: 'managed', status: 'needs_user', available: true, assistanceId: 'wait' } as const;
    expect(canResumeWait(waiting)).toBe(true);
    expect(canResumeWait({ ...waiting, approvalPending: true })).toBe(false);
    expect(canResumeWait({ ...waiting, assistanceStatus: 'queued' })).toBe(false);
    expect(canResumeWait({ ...waiting, takeoverPending: true })).toBe(false);
    expect(canResumeWait({ ...waiting, privacyPaused: true })).toBe(false);
  });
});
