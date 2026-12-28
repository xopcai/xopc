// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureLocaleLoaded } from '@/i18n/messages';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useUiPreferencesStore } from '@/stores/ui-preferences-store';

const MOCK_CONFIG_RESPONSE = {
  payload: {
    config: {
      gateway: {
        bind: 'loopback',
        port: 18790,
        auth: { mode: 'token', token: '***' },
        outboundProxy: { mode: 'environment', url: '', noProxy: '' },
      },
    },
  },
};

vi.mock('@/features/gateway/gateway-config-swr', () => ({
  useGatewayConfigSwr: () => ({
    data: MOCK_CONFIG_RESPONSE,
    error: undefined,
    isLoading: false,
    mutate: vi.fn(),
  }),
  revalidateGatewayConfig: vi.fn(),
}));

vi.mock('@/features/gateway/use-desktop-gateway-connection', () => ({
  useDesktopGatewayConnection: () => ({ data: undefined, error: undefined, mutate: vi.fn() }),
}));

vi.mock('@/features/settings/gateway-security-audit-api', () => ({
  gatewaySecurityAuditSwrKey: () => 'gateway-security-audit',
  fetchGatewaySecurityAudit: vi.fn().mockResolvedValue({
    status: 'pass',
    message: 'All checks passed',
    findings: [],
    hints: [],
  }),
}));

import { GatewaySettingsPanel } from '../gateway-settings';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let container: HTMLDivElement;

beforeAll(async () => {
  await ensureLocaleLoaded('zh');
  await ensureLocaleLoaded('en');
});

beforeEach(() => {
  useLocaleStore.setState({ language: 'zh' });
  useUiPreferencesStore.setState({ settingsMode: 'simple' });
  useGatewayStore.setState({
    baseUrl: 'http://127.0.0.1:18790',
    conversationId: 'test-token',
    tokenExpired: false,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function renderAt(initialEntry: string) {
  await act(async () => {
    root.render(
      <MemoryRouter key={initialEntry} initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/settings/gateway" element={<GatewaySettingsPanel />} />
          <Route path="/settings/mcp-server" element={<div data-testid="mcp-server-page">MCP Page</div>} />
          <Route path="/settings/updates" element={<div data-testid="updates-page">Updates Page</div>} />
          <Route path="/settings/remote-access" element={<div data-testid="remote-access-page">Remote Page</div>} />
        </Routes>
      </MemoryRouter>,
    );
  });
}

describe('GatewaySettingsPanel', () => {
  it('shows proxy, human-readable access scope summary, and both core tabs in simple mode', async () => {
    await renderAt('/settings/gateway');

    const tabs = [...container.querySelectorAll('[role="tab"]')].map((el) => el.textContent?.trim());
    expect(tabs).toEqual(['网络与运行', '访问与安全']);
    expect(container.textContent).toContain('联网代理');
    expect(container.textContent).toContain('当前仅本机可访问（127.0.0.1:18790）');
    expect(container.textContent).toContain('前往远程访问');
  });

  it('redirects legacy ?tab=mcp-server and ?tab=updates to standalone settings pages', async () => {
    await renderAt('/settings/gateway?tab=mcp-server');
    expect(container.querySelector('[data-testid="mcp-server-page"]')).not.toBeNull();

    await renderAt('/settings/gateway?tab=updates');
    expect(container.querySelector('[data-testid="updates-page"]')).not.toBeNull();
  });

  it('maps legacy ?tab=access to the access & security tab with security audit visible in simple mode', async () => {
    await renderAt('/settings/gateway?tab=access');

    const activeTab = container.querySelector('[role="tab"][aria-selected="true"]');
    expect(activeTab?.textContent?.trim()).toBe('访问与安全');
    expect(container.textContent).toContain('安全审计');
    expect(container.textContent).toContain('服务访问保护');
  });
});
