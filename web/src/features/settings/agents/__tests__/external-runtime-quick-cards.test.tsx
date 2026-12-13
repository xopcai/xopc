// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/settings/agents/agent-avatar-dicebear', () => ({
  dicebearToDataUri: () => 'data:image/svg+xml,<svg/>',
}));
vi.mock('@/stores/gateway-store', () => ({
  useGatewayStore: (select: (state: { conversationId: string }) => unknown) => select({ conversationId: 'token' }),
}));

import { AgentsListGrid, type AgentDirectoryTab } from '@/features/settings/agents/agents-list-grid';
import { ExternalRuntimeCatalogSection } from '@/features/settings/agents/external-runtime-config';
import type { ExternalRuntimeProbeResult, GatewayAgentRow } from '@/features/settings/types/agent-gateway';
import { messages } from '@/i18n/messages';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const zhMessages = messages('zh').agentsSettings;

const missingProbes: ExternalRuntimeProbeResult[] = [
  { kind: 'codex', label: 'Codex', status: 'not_installed', installed: false, checkedAt: 1, models: [] },
  { kind: 'agy', label: 'Antigravity', status: 'not_installed', installed: false, checkedAt: 1, models: [] },
  { kind: 'claude', label: 'Claude Code', status: 'not_installed', installed: false, checkedAt: 1, models: [] },
];

const mixedProbes: ExternalRuntimeProbeResult[] = [
  {
    kind: 'codex',
    label: 'Codex',
    status: 'ready',
    installed: true,
    checkedAt: 1,
    version: '0.171.0',
    models: [{ id: 'gpt-5.4-codex', label: 'GPT-5.4 Codex', isDefault: true }],
    rateLimits: { primary: { usedPercent: 35, windowDurationMins: 300 } },
  },
  {
    kind: 'agy',
    label: 'Antigravity',
    status: 'ready',
    installed: true,
    checkedAt: 1,
    version: '1.2.0',
    models: [],
  },
  {
    kind: 'claude',
    label: 'Claude Code',
    status: 'unauthenticated',
    installed: true,
    checkedAt: 1,
    version: '2.1.0',
    models: [],
  },
];

function makeAgent(partial: {
  id: string;
  name: string;
  isDefault?: boolean;
  executionKind?: 'codex' | 'agy' | 'claude';
  purpose?: 'specialist';
}): GatewayAgentRow {
  return {
    id: partial.id,
    name: partial.name,
    isDefault: Boolean(partial.isDefault),
    workspace: '/tmp',
    profileDir: '/tmp',
    sources: {},
    override: {
      id: partial.id,
      enabled: true,
      ...(partial.purpose ? { purpose: partial.purpose } : {}),
      ...(partial.executionKind ? { execution: { kind: partial.executionKind } } : {}),
    },
    effective: {
      id: partial.id,
      enabled: true,
      workspace: '/tmp',
      models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} },
      skills: { mode: 'all-enabled', exclude: [] },
      tools: {},
      runtime: {},
    },
  };
}

const sampleAgents: GatewayAgentRow[] = [
  makeAgent({ id: 'personal-a1b2c3d4e5f6', name: 'ada' }),
  makeAgent({ id: 'main', name: 'main', isDefault: true }),
  makeAgent({ id: 'coder', name: 'coder' }),
  makeAgent({ id: 'codex-1', name: 'Codex', executionKind: 'codex' }),
  makeAgent({ id: 'agy-1', name: 'Antigravity', executionKind: 'agy' }),
];

describe('AgentsListGrid and ExternalRuntimeCatalogSection', () => {
  it('separates external coding agents from specialized agents and places unconnected detected CLIs inline', async () => {
    const onTabChange = vi.fn();
    const onAddRuntime = vi.fn();

    await act(async () => {
      root.render(
        <AgentsListGrid
          agents={sampleAgents}
          externalRuntimes={mixedProbes}
          activeTab="all"
          search=""
          busy={false}
          zh
          messages={zhMessages}
          onTabChange={onTabChange}
          onOpen={vi.fn()}
          onChat={vi.fn()}
          onAddRuntime={onAddRuntime}
          onRefreshRuntimes={vi.fn()}
        />,
      );
    });

    const externalSection = container.querySelector('[data-external-agents-section]');
    expect(externalSection).not.toBeNull();
    expect(externalSection?.querySelector('[data-agent-card="codex-1"]')).not.toBeNull();
    expect(externalSection?.querySelector('[data-agent-card="agy-1"]')).not.toBeNull();
    expect(externalSection?.querySelector('[data-connectable-runtime="claude"]')).not.toBeNull();
    expect(externalSection?.querySelector('[data-agent-card="coder"]')).toBeNull();
    expect(externalSection?.textContent).toContain('登录并接入');
    expect(container.querySelector('[data-external-runtime-strip]')).toBeNull();

    const connectClaudeButton = externalSection?.querySelector<HTMLButtonElement>('[data-connectable-runtime="claude"] button');
    expect(connectClaudeButton).not.toBeNull();
    await act(async () => connectClaudeButton!.click());
    expect(onAddRuntime).toHaveBeenCalledWith('claude');

    const manageButton = Array.from(externalSection!.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('管理运行时'),
    );
    expect(manageButton).toBeDefined();
    await act(async () => manageButton!.click());
    expect(onTabChange).toHaveBeenCalledWith('external');
  });

  it('hides the external section in All view when no external agent is configured and no host CLI is detected', async () => {
    const standardOnly = sampleAgents.filter((agent) => !agent.override.execution);

    await act(async () => {
      root.render(
        <AgentsListGrid
          agents={standardOnly}
          externalRuntimes={missingProbes}
          activeTab="all"
          search=""
          busy={false}
          zh
          messages={zhMessages}
          onTabChange={vi.fn()}
          onOpen={vi.fn()}
          onChat={vi.fn()}
          onAddRuntime={vi.fn()}
          onRefreshRuntimes={vi.fn()}
        />,
      );
    });

    expect(container.querySelector('[data-external-agents-section]')).toBeNull();
    expect(container.querySelector('[data-external-agents-promo]')).not.toBeNull();
    expect(container.querySelector('[data-agent-card="coder"]')).not.toBeNull();
  });

  it('supports one-click quick connect on ready runtimes and shows install command on missing runtimes', async () => {
    const onQuickConnect = vi.fn();
    const probesWithInstallHint: ExternalRuntimeProbeResult[] = [
      {
        kind: 'codex',
        label: 'Codex',
        status: 'ready',
        installed: true,
        checkedAt: 1,
        version: '0.171.0',
        models: [{ id: 'gpt-5.4-codex', label: 'GPT-5.4 Codex', isDefault: true }],
      },
      {
        kind: 'agy',
        label: 'Antigravity',
        status: 'not_installed',
        installed: false,
        hintCommand: 'npm i -g @google/antigravity',
        checkedAt: 1,
        models: [],
      },
      {
        kind: 'claude',
        label: 'Claude Code',
        status: 'unauthenticated',
        installed: true,
        checkedAt: 1,
        models: [],
      },
    ];

    await act(async () => {
      root.render(
        <ExternalRuntimeCatalogSection
          runtimes={probesWithInstallHint}
          loading={false}
          refreshing={false}
          agents={[]}
          zh
          messages={zhMessages}
          onRefresh={vi.fn()}
          onAddRuntime={vi.fn()}
          onQuickConnect={onQuickConnect}
          onOpenAgent={vi.fn()}
        />,
      );
    });

    const agyCard = container.querySelector('[data-external-runtime-card="agy"]');
    expect(agyCard?.textContent).toContain('npm i -g @google/antigravity');

    const codexBtn = container.querySelector<HTMLButtonElement>('[data-external-runtime-card="codex"] button');
    expect(codexBtn?.textContent).toContain('一键接入');
    await act(async () => {
      codexBtn?.click();
    });
    expect(onQuickConnect).toHaveBeenCalledWith('codex');
  });

  it('renders connected external agents and all local coding runtimes in the External coding tab without rate-limit clutter', async () => {
    const onRefresh = vi.fn();
    const onAddRuntime = vi.fn();
    const renderTab = async (activeTab: AgentDirectoryTab) => {
      await act(async () => {
        root.render(
          <AgentsListGrid
            agents={sampleAgents}
            externalRuntimes={mixedProbes}
            activeTab={activeTab}
            search=""
            busy={false}
            zh
            messages={zhMessages}
            onTabChange={vi.fn()}
            onOpen={vi.fn()}
            onChat={vi.fn()}
            onAddRuntime={onAddRuntime}
            onRefreshRuntimes={onRefresh}
          />,
        );
      });
    };

    await renderTab('external');

    expect(container.querySelector('[data-external-connected-section] [data-agent-card="codex-1"]')).not.toBeNull();
    expect(container.querySelector('[data-external-runtime-catalog]')).not.toBeNull();
    expect(container.querySelector('[data-external-runtime-card="codex"]')).not.toBeNull();
    expect(container.querySelector('[data-external-runtime-card="agy"]')).not.toBeNull();
    expect(container.querySelector('[data-external-runtime-card="claude"]')).not.toBeNull();
    expect(container.querySelector('[data-agent-card="coder"]')).toBeNull();
    expect(container.textContent).toContain('重新检测');
    expect(container.textContent).not.toContain('35%');
  });

  it('filters runtime catalog cards by search query', async () => {
    await act(async () => {
      root.render(
        <ExternalRuntimeCatalogSection
          runtimes={mixedProbes}
          loading={false}
          refreshing={false}
          agents={sampleAgents}
          zh
          messages={zhMessages}
          query="claude"
          onRefresh={vi.fn()}
          onAddRuntime={vi.fn()}
          onOpenAgent={vi.fn()}
        />,
      );
    });

    expect(container.querySelector('[data-external-runtime-card="claude"]')).not.toBeNull();
    expect(container.querySelector('[data-external-runtime-card="codex"]')).toBeNull();
    expect(container.querySelector('[data-external-runtime-card="agy"]')).toBeNull();
  });
});
