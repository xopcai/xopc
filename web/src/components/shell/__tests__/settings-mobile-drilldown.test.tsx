// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mediaState = vi.hoisted(() => ({ mobile: true }));

vi.mock('@/lib/use-media-query', () => ({
  useMediaQuery: (query: string) => query.includes('max-width: 767px') && mediaState.mobile,
}));
vi.mock('@/features/assistant/use-assistant-profile', () => ({
  useAssistantProfile: () => ({ displayName: 'Assistant' }),
}));
vi.mock('@/features/extensions/extension-settings-nav', () => ({
  ExtensionSettingsNav: () => null,
}));
vi.mock('@/components/shell/settings-mode-toggle', () => ({
  SettingsModeToggle: () => null,
}));

import { SettingsPageLayout } from '@/components/shell/settings-page-layout';

describe('SettingsPageLayout mobile drill-down stack', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mediaState.mobile = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  function renderAt(initialEntry: string) {
    act(() => {
      root.render(
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="/settings" element={<SettingsPageLayout />}>
              <Route path=":section" element={<div data-testid="settings-detail-outlet">Detail View</div>} />
              <Route path="capabilities/:capability" element={<div data-testid="settings-detail-outlet">Models View</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
  }

  it('starts on grouped settings list at /settings/overview and drills into detail on tap, then pops back', () => {
    renderAt('/settings/overview');

    expect(container.querySelector('[data-settings-mobile-stack="list"]')).not.toBeNull();
    expect(container.querySelector('[data-settings-mobile-panel="list"]')).not.toBeNull();

    const firstLink = container.querySelector<HTMLAnchorElement>('[data-settings-mobile-panel="list"] a')!;
    expect(firstLink).not.toBeNull();

    act(() => {
      firstLink.click();
    });

    expect(container.querySelector('[data-settings-mobile-stack="detail"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="settings-detail-outlet"]')).not.toBeNull();

    const backButton = container.querySelector<HTMLButtonElement>('[data-settings-mobile-back]')!;
    expect(backButton).not.toBeNull();

    act(() => {
      backButton.click();
    });

    expect(container.querySelector('[data-settings-mobile-stack="list"]')).not.toBeNull();
  });

  it('opens directly in detail view for deep links and pops back to the settings list', () => {
    renderAt('/settings/appearance');

    expect(container.querySelector('[data-settings-mobile-stack="detail"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="settings-detail-outlet"]')).not.toBeNull();

    const backButton = container.querySelector<HTMLButtonElement>('[data-settings-mobile-back]')!;
    act(() => {
      backButton.click();
    });

    expect(container.querySelector('[data-settings-mobile-stack="list"]')).not.toBeNull();
  });

  it('syncs mobile stack state on browser back and programmatic route navigation', () => {
    let nav: ReturnType<typeof useNavigate> | null = null;
    function NavCapture() {
      nav = useNavigate();
      return null;
    }

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/settings/overview']}>
          <NavCapture />
          <Routes>
            <Route path="/settings" element={<SettingsPageLayout />}>
              <Route path=":section" element={<div data-testid="settings-detail-outlet">Detail View</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(container.querySelector('[data-settings-mobile-stack="list"]')).not.toBeNull();

    // Programmatic navigation from list to a deep settings route opens detail view.
    act(() => {
      nav!('/settings/appearance');
    });
    expect(container.querySelector('[data-settings-mobile-stack="detail"]')).not.toBeNull();

    // Browser back to /settings/overview returns to list view.
    act(() => {
      nav!(-1);
    });
    expect(container.querySelector('[data-settings-mobile-stack="list"]')).not.toBeNull();
  });
});
