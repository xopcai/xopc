// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CapabilityHeaderActions,
  type CapabilityHeaderContribution,
} from '@/features/capabilities/capability-header-actions';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';

vi.mock('@/lib/use-media-query', () => ({
  useMediaQuery: () => true,
}));
vi.mock('@/features/settings/agents/agent-avatar-dicebear', () => ({
  dicebearToDataUri: () => 'data:image/svg+xml,<svg/>',
}));
vi.mock('@/features/assistant/use-assistant-profile', () => ({
  useAssistantProfile: () => ({ profile: null }),
}));
vi.mock('@/features/gateway/gateway-config-swr', () => ({
  useGatewayConfigSwr: () => ({ data: null }),
}));
vi.mock('@/features/settings/agents/agent-store-panel', () => ({
  AgentStorePanel: () => <div data-testid="agent-store-panel" />,
}));
vi.mock('@/features/settings/agents-admin-api', () => ({
  fetchGatewayAgents: vi.fn(async () => ({
    defaultId: 'main',
    builtinToolIds: [],
    agents: [
      {
        id: 'main',
        name: 'main',
        isDefault: true,
        workspace: '/tmp',
        profileDir: '/tmp',
        sources: {},
        override: { id: 'main', enabled: true },
        effective: {
          id: 'main',
          enabled: true,
          workspace: '/tmp',
          models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} },
          skills: { mode: 'all-enabled', exclude: [] },
          tools: {},
          runtime: {},
        },
      },
    ],
  })),
  fetchExternalAgentRuntimes: vi.fn(async () => [
    { kind: 'codex', label: 'Codex', status: 'ready', installed: true, checkedAt: 1, models: [] },
  ]),
  createGatewayAgent: vi.fn(),
  deleteGatewayAgent: vi.fn(),
  uploadGatewayAgentAvatar: vi.fn(),
}));

import { AgentsSettingsPanel } from '@/features/settings/agents/agents-settings-panel';

function LocationEcho() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function Harness() {
  const [contribution, setContribution] = useState<CapabilityHeaderContribution | null>(null);
  return (
    <>
      <header data-testid="test-header">
        <CapabilityHeaderActions contribution={contribution} />
      </header>
      <AgentsSettingsPanel onHeaderActionChange={setContribution} />
      <LocationEcho />
    </>
  );
}

describe('AgentsSettingsPanel header IA', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    useGatewayStore.setState({ conversationId: 'token' });
    useLocaleStore.setState({ language: 'zh' });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('renders a clean 3-control header with concise search, unified create trigger, and direct defaults button', async () => {
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <MemoryRouter initialEntries={['/capabilities/agents']}>
            <Routes>
              <Route path="/capabilities/agents" element={<Harness />} />
              <Route path="/settings/agent-defaults" element={<LocationEcho />} />
            </Routes>
          </MemoryRouter>
        </SWRConfig>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const header = container.querySelector('[data-testid="test-header"]');
    expect(header).not.toBeNull();

    const searchInput = header?.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput?.placeholder).toBe('搜索智能体');

    // No redundant top-level external agent button or overflow ellipsis menu
    expect(header?.querySelector('button[aria-label="接入外部 Agent"]')).toBeNull();
    expect(header?.querySelector('button[aria-label="更多操作"]')).toBeNull();

    // Primary create trigger + direct default settings button
    const createTrigger = header?.querySelector<HTMLButtonElement>('button[aria-label="新建智能体"]');
    const defaultsButton = header?.querySelector<HTMLButtonElement>('button[aria-label="智能体默认设置"]');
    expect(createTrigger).not.toBeNull();
    expect(defaultsButton).not.toBeNull();

    // Clicking defaults button navigates directly to /settings/agent-defaults
    await act(async () => {
      defaultsButton!.click();
    });
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/settings/agent-defaults');
  });

  it('updates header search placeholder based on active tab', async () => {
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <MemoryRouter initialEntries={['/capabilities/agents?tab=external']}>
            <Routes>
              <Route path="/capabilities/agents" element={<Harness />} />
            </Routes>
          </MemoryRouter>
        </SWRConfig>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const header = container.querySelector('[data-testid="test-header"]');
    expect(header?.querySelector<HTMLInputElement>('input[type="search"]')?.placeholder).toBe('搜索外部智能体或 CLI');

    const storeTab = container.querySelector<HTMLButtonElement>('#agents-directory-tab-store');
    expect(storeTab).not.toBeNull();
    await act(async () => {
      storeTab!.click();
    });
    expect(header?.querySelector<HTMLInputElement>('input[type="search"]')?.placeholder).toBe('搜索智能体市场');
  });
});
