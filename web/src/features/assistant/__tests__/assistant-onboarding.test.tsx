// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AssistantOnboarding } from '../assistant-onboarding';

const mocks = vi.hoisted(() => ({
  fetchJson: vi.fn(),
  fetchCatalog: vi.fn(),
  fetchInstallPlan: vi.fn(),
  fetchInstances: vi.fn(),
  getSetupStatus: vi.fn(),
  installConnector: vi.fn(),
  startAuth: vi.fn(),
  waitForActive: vi.fn(),
  reservePopup: vi.fn(),
  openPopup: vi.fn(),
  closePopup: vi.fn(),
}));

vi.mock('@/lib/fetch', () => ({ fetchJson: mocks.fetchJson }));
vi.mock('@/stores/locale-store', () => ({
  useLocaleStore: (select: (state: { language: 'en' | 'zh' }) => unknown) => select({ language: 'en' }),
}));
vi.mock('@/features/assistant/assistant-avatar', () => ({
  AssistantAvatar: ({ appearance }: { appearance: string }) => <span data-testid="avatar" data-appearance={appearance} />,
}));
vi.mock('@/features/connectors/components/connector-logo', () => ({
  ConnectorLogo: ({ connector }: { connector: { displayName: string } }) => <span>{connector.displayName} icon</span>,
}));
vi.mock('@/features/connectors/components/install-connector-dialog', () => ({
  InstallConnectorDialog: () => <div role="dialog">Install dialog</div>,
}));
vi.mock('@/features/connectors/connectors-api', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/connectors/connectors-api')>(),
  fetchStoreConnectorCatalog: mocks.fetchCatalog,
  fetchStoreConnectorInstallPlan: mocks.fetchInstallPlan,
  fetchConnectorInstances: mocks.fetchInstances,
  getComposioSetupStatus: mocks.getSetupStatus,
  installStoreConnector: mocks.installConnector,
  startConnectorAuthorization: mocks.startAuth,
  waitForActiveComposioConnection: mocks.waitForActive,
}));
vi.mock('@/features/settings/oauth-authorization-window', () => ({
  reserveOAuthAuthorizationWindow: mocks.reservePopup,
  openOAuthAuthorizationUrl: mocks.openPopup,
  closeOAuthAuthorizationWindow: mocks.closePopup,
}));

describe('chat-native AssistantOnboarding', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onCreated = vi.fn();

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    window.localStorage.clear();
    vi.clearAllMocks();
    mocks.reservePopup.mockReturnValue({});
    mocks.openPopup.mockResolvedValue(true);
    mocks.getSetupStatus.mockResolvedValue({ configured: true, mode: 'managed' });
    mocks.fetchInstallPlan.mockResolvedValue({
      packageName: 'gmail',
      version: '1.0.0',
      reviewHash: 'hash-1',
      permissions: {},
      requiresRestart: false,
      definition: {
        id: 'gmail',
        version: '1.0.0',
        displayName: 'Gmail',
        description: 'Read and draft email',
        category: 'automation',
        kind: 'composio',
        source: 'store',
        capabilities: ['tools', 'auth.oauth'],
        auth: { mode: 'oauth', provider: 'composio' },
        setup: {},
        runtime: { type: 'composio', role: 'toolkit', toolkit: 'gmail' },
      },
    });
    mocks.installConnector.mockResolvedValue({ instanceId: 'gmail', connectorId: 'gmail', enabled: true, status: 'pending' });
    mocks.startAuth.mockResolvedValue({
      connectorId: 'gmail',
      provider: 'composio',
      authorizationUrl: 'https://example.test/gmail-oauth',
      connectionId: 'conn-1',
      attemptId: 'att-1',
      status: 'INITIATED',
    });
    mocks.fetchCatalog.mockResolvedValue({
      items: [{
        id: 'pkg-gmail',
        name: 'gmail',
        type: 'connector',
        category: 'productivity',
        description: 'Read and draft email',
        downloads: 100,
        author: { username: 'xopc', avatarUrl: null },
        latestVersion: '1.0.0',
        updatedAt: Date.now(),
        connectorManifest: {
          contractVersion: 1,
          id: 'gmail',
          displayName: 'Gmail',
          description: 'Read and draft email',
          category: 'productivity',
          capabilities: ['tools', 'auth.oauth'],
          auth: { mode: 'oauth', provider: 'composio' },
          runtime: { type: 'composio', role: 'toolkit', toolkit: 'gmail' },
        },
      }],
      meta: { page: 1, pageSize: 24, total: 1, totalPages: 1 },
    });
    mocks.fetchInstances.mockResolvedValue([]);
    mocks.fetchJson.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
      if (url.includes('/api/assistant/onboarding') && !init?.method) {
        return { ok: true, payload: { step: 'intro', draft: { displayName: 'Ada', appearance: 'loopi', voice: null } } };
      }
      if (url.includes('/api/assistant') && init?.method === 'POST' && !url.includes('welcome')) {
        const body = JSON.parse(init.body ?? '{}');
        return {
          ok: true,
          payload: {
            agentId: 'personal',
            conversationId: 'conv-1',
            state: 'ready',
            displayName: body.displayName ?? 'Ada',
            appearance: 'loopi',
            revision: 1,
            errorMessage: null,
          },
        };
      }
      return { ok: true, payload: {} };
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AssistantOnboarding modelsAvailable onCreated={onCreated} />
        </MemoryRouter>,
      );
    });
  };

  it('guides the user through inline naming, Reopen during OAuth, and read-only first-task suggestion', async () => {
    let finishWait!: () => void;
    mocks.waitForActive.mockImplementation(() => new Promise<void>(resolve => { finishWait = resolve; }));

    await render();
    expect(container.textContent).toContain('What would you like to call me?');

    const input = container.querySelector<HTMLInputElement>('input[aria-label="Custom agent name"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(input, 'Jules');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const confirmBtn = [...container.querySelectorAll('button')].find(btn => btn.textContent === 'Confirm')!;
    await act(async () => { confirmBtn.click(); });

    await vi.waitFor(() => expect(container.textContent).toContain('Jules it is!'));
    expect(container.textContent).toContain('Renamed to Jules');
    expect(container.textContent).toContain('Let Jules use Gmail');
    expect(container.textContent).toContain('Jules always asks before making changes. Disconnect at any time.');

    const connectBtn = [...container.querySelectorAll('button')].find(btn => btn.textContent === 'Connect')!;
    await act(async () => { connectBtn.click(); });

    await vi.waitFor(() => expect(container.textContent).toContain('Waiting for Gmail authorization…'));
    const reopenBtn = [...container.querySelectorAll('button')].find(btn => btn.textContent === 'Reopen')!;
    await act(async () => { reopenBtn.click(); });
    expect(mocks.openPopup).toHaveBeenCalledWith('https://example.test/gmail-oauth', expect.anything());

    mocks.fetchInstances.mockResolvedValue([{
      instanceId: 'gmail-inst',
      connectorId: 'composio-gmail',
      enabled: true,
      status: 'connected',
      authStatus: 'connected',
    }]);
    await act(async () => { finishWait(); });

    await vi.waitFor(() => expect(container.textContent).toContain("Gmail is connected, and I'm ready to get to work."));
    expect(container.textContent).toContain('Nothing gets sent, deleted, or changed.');

    const suggestBtn = [...container.querySelectorAll('button')].find(btn => btn.textContent?.includes('Suggest a first task'))!;
    await act(async () => { suggestBtn.click(); });

    await vi.waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated).toHaveBeenCalledWith(
      expect.objectContaining({ displayName: 'Jules', conversationId: 'conv-1' }),
      false,
      expect.stringContaining('read-only check of my recent Gmail'),
    );
  });

  it('lets the user type a first message directly in the bottom composer without connecting an app', async () => {
    await render();
    const adaButton = [...container.querySelectorAll('button')].find(btn => btn.textContent?.includes('Ada'))!;
    await act(async () => { adaButton.click(); });
    await vi.waitFor(() => expect(container.textContent).toContain('Ada it is!'));

    const composer = container.querySelector<HTMLInputElement>('input[aria-label="Message Ada"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(composer, 'Plan my week');
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const sendBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Send and start chatting"]')!;
    await act(async () => { sendBtn.click(); });

    await vi.waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated).toHaveBeenCalledWith(
      expect.objectContaining({ displayName: 'Ada' }),
      false,
      'Plan my week',
    );
  });
});
