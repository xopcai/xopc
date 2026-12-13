// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchExternalAgentRuntimesFast: vi.fn(),
  fetchChatAgents: vi.fn(),
  quickSetupExternalAgentRuntimes: vi.fn(),
  probeExternalAgentRuntime: vi.fn(),
}));

vi.mock('@/features/settings/agents-admin-api', () => ({
  fetchExternalAgentRuntimesFast: mocks.fetchExternalAgentRuntimesFast,
  quickSetupExternalAgentRuntimes: mocks.quickSetupExternalAgentRuntimes,
  probeExternalAgentRuntime: mocks.probeExternalAgentRuntime,
}));

vi.mock('@/features/chat/agent-selection/chat-agents-api', () => ({
  fetchChatAgents: mocks.fetchChatAgents,
}));

import {
  ExternalRuntimeHotDetectBanner,
  HOT_DETECT_DISMISSED_STORAGE_KEY,
} from '@/features/settings/agents/external-runtime-hot-detect-banner';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

describe('ExternalRuntimeHotDetectBanner', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    useGatewayStore.setState({ conversationId: 'token-1', baseUrl: '' });
    useLocaleStore.setState({ language: 'zh' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('surfaces newly detected unconnected host CLIs and persists dismissal', async () => {
    mocks.fetchExternalAgentRuntimesFast.mockResolvedValue([
      { kind: 'claude', label: 'Claude Code', installed: true, checkedAt: 1 },
      { kind: 'codex', label: 'Codex', installed: false, checkedAt: 1 },
      { kind: 'agy', label: 'Antigravity', installed: false, checkedAt: 1 },
    ]);
    mocks.fetchChatAgents.mockResolvedValue({
      defaultId: 'main',
      items: [{ id: 'main', name: 'Main' }],
    });

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <MemoryRouter initialEntries={['/chat']}>
            <ExternalRuntimeHotDetectBanner />
          </MemoryRouter>
        </SWRConfig>,
      );
    });
    await flush();

    const banner = container.querySelector('[data-external-runtime-hot-detect-banner]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Claude Code');

    const dismissBtn = banner?.querySelector<HTMLButtonElement>('button[aria-label="暂不提示外部智能体接入"]');
    expect(dismissBtn).not.toBeNull();
    await act(async () => {
      dismissBtn?.click();
    });

    expect(container.querySelector('[data-external-runtime-hot-detect-banner]')).toBeNull();
    expect(JSON.parse(localStorage.getItem(HOT_DETECT_DISMISSED_STORAGE_KEY) ?? '[]')).toEqual(['claude']);
  });

  it('stays hidden when the detected runtime is already connected as an agent', async () => {
    mocks.fetchExternalAgentRuntimesFast.mockResolvedValue([
      { kind: 'claude', label: 'Claude Code', installed: true, checkedAt: 1 },
    ]);
    mocks.fetchChatAgents.mockResolvedValue({
      defaultId: 'main',
      items: [
        { id: 'main', name: 'Main' },
        { id: 'claude-code', name: 'Claude Code', execution: 'claude' },
      ],
    });

    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <MemoryRouter initialEntries={['/chat']}>
            <ExternalRuntimeHotDetectBanner />
          </MemoryRouter>
        </SWRConfig>,
      );
    });
    await flush();

    expect(container.querySelector('[data-external-runtime-hot-detect-banner]')).toBeNull();
  });
});
