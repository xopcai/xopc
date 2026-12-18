// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/route-preload', () => ({
  loadSetupStatusPanel: vi.fn(),
  loadAppearanceSettingsPanel: vi.fn(async () => ({
    AppearanceSettingsPanel: () => <div data-testid="appearance-panel" />,
  })),
  loadSystemSettingsPanel: vi.fn(async () => ({
    SystemSettingsPanel: () => <div data-testid="system-panel" />,
  })),
  loadAssistantSettingsPanel: vi.fn(),
  loadGatewaySettingsPanel: vi.fn(),
  loadMcpServerSettingsPage: vi.fn(),
  loadUpdatesSettingsPanel: vi.fn(),
  loadRuntimeToolsSettingsPanel: vi.fn(),
  loadEndpointToolsManagementSettings: vi.fn(),
  loadAgentDefaultsSettingsPanel: vi.fn(),
  loadRemoteAccessHub: vi.fn(),
  loadSharesSettingsPanel: vi.fn(),
}));

import { SettingsPage } from '../settings-page';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{`${loc.pathname}${loc.search}`}</div>;
}

describe('SettingsPage legacy redirects', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  async function renderPath(path: string) {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <LocationProbe />
          <Routes>
            <Route path="/settings/:section" element={<SettingsPage />} />
          </Routes>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });
  }

  it('redirects /settings/desktop-app to /settings/system', async () => {
    await renderPath('/settings/desktop-app');
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/settings/system');
  });

  it('redirects /settings/keyboard-shortcuts to /settings/appearance?tab=shortcuts', async () => {
    await renderPath('/settings/keyboard-shortcuts');
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/settings/appearance?tab=shortcuts');
  });
});
