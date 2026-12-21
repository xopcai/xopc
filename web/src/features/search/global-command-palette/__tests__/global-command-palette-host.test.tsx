// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ portal: false, uiExtensions: [] as never[] }));
vi.mock('@/lib/use-media-query', () => ({ useMediaQuery: () => mocks.portal }));
vi.mock('@/features/extensions/extension-provider', () => ({ useUiExtensions: () => mocks.uiExtensions }));
vi.mock('@/features/chat/palette/command-palette-api', () => ({
  fetchCommandsCached: vi.fn().mockResolvedValue([]),
  getSkillsCached: vi.fn().mockResolvedValue({ catalog: [] }),
}));
vi.mock('@/features/search/global-command-palette/search-api', () => ({
  searchGlobal: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/features/sessions/session-api', () => ({
  listSessions: vi.fn().mockResolvedValue({ items: [] }),
}));
vi.mock('@/features/chat/palette/at-mention-api', () => ({
  searchWorkspaceEntries: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/features/search/global-command-palette/desktop-menu-provider', () => ({
  buildDesktopMenuActionHits: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/features/search/global-command-palette/connector-palette-api', () => ({
  getConnectorPaletteIndex: vi.fn().mockResolvedValue({ catalog: [], instances: [] }),
}));

import { SettingsSheet } from '@/components/shell/settings-sheet';
import { GlobalCommandPaletteHost } from '../global-command-palette-host';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function Location() {
  return <output data-testid="route">{useLocation().pathname}</output>;
}

const route = () => document.querySelector('[data-testid="route"]')?.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  if (!HTMLElement.prototype.scrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  }
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  mocks.portal = false;
});

afterEach(async () => {
  try {
    await act(async () => {
      root.unmount();
      await vi.advanceTimersByTimeAsync(0);
    });
  } finally {
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

async function renderSettingsWithPalette(portal: boolean) {
  mocks.portal = portal;
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={['/settings/overview']}>
        <GlobalCommandPaletteHost />
        <SettingsSheet>
          <button type="button">Settings control</button>
        </SettingsSheet>
        <Location />
      </MemoryRouter>,
    );
  });
}

describe('GlobalCommandPaletteHost over SettingsSheet', () => {
  it.each([false, true])('focuses the search input and allows typing when opened via Cmd+K on settings (portal=%s)', async (portal) => {
    await renderSettingsWithPalette(portal);

    const settingsButton = document.querySelector<HTMLButtonElement>('button')!;
    await act(async () => {
      settingsButton.focus();
    });
    expect(document.activeElement).toBe(settingsButton);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
      await vi.advanceTimersByTimeAsync(0);
    });

    const input = document.querySelector<HTMLInputElement>('input[type="search"]');
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);

    const paletteDialog = input!.closest<HTMLElement>('[role="dialog"]')!;
    expect(paletteDialog.style.pointerEvents).toBe('auto');

    // Focusing the search input programmatically must not be stolen back by SettingsSheet's FocusScope.
    await act(async () => {
      input!.focus();
    });
    expect(document.activeElement).toBe(input);

    // Typing updates the controlled search input value.
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      nativeSetter.call(input, 'appearance');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input!.value).toBe('appearance');

    // Pressing Escape closes only the command palette and keeps the settings route open.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(document.querySelector('input[type="search"]')).toBeNull();
    expect(route()).toBe('/settings/overview');

    // A second Escape dismisses SettingsSheet itself.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(route()).toBe('/chat');
  });

  it('opens with Caps Lock enabled (uppercase K), renders calendar_event hits safely, and keeps backend fuzzy file matches', async () => {
    const { searchGlobal } = await import('@/features/search/global-command-palette/search-api');
    const { searchWorkspaceEntries } = await import('@/features/chat/palette/at-mention-api');
    vi.mocked(searchGlobal).mockResolvedValue([
      {
        id: 'calendar_event:evt-1',
        score: 0.1,
        reference: {
          kind: 'calendar_event',
          id: 'evt-1',
          title: 'Architecture Review',
          summary: '2026-12-22 10:00',
          capabilities: ['open'],
        },
      },
    ]);
    vi.mocked(searchWorkspaceEntries).mockResolvedValue([
      {
        id: 'file:1',
        kind: 'file',
        name: 'global-command-palette-host.tsx',
        description: 'web/src/features/search/global-command-palette/global-command-palette-host.tsx',
        relativePath: 'web/src/features/search/global-command-palette/global-command-palette-host.tsx',
        isDirectory: false,
      },
    ]);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/conv-1']}>
          <GlobalCommandPaletteHost />
          <Location />
        </MemoryRouter>,
      );
    });

    // Caps Lock produces uppercase 'K'
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'K', metaKey: true, bubbles: true, cancelable: true }));
      await vi.advanceTimersByTimeAsync(0);
    });

    const input = document.querySelector<HTMLInputElement>('input[type="search"]');
    expect(input).not.toBeNull();

    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      nativeSetter.call(input, 'gcp');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(70);
    });

    const text = document.body.textContent ?? '';
    expect(text).toContain('Architecture Review');
    expect(text).toContain('global-command-palette-host.tsx');
  });

  it('cycles search scopes with Tab and renders automation, local_app, and agent hits with metadata', async () => {
    const { searchGlobal } = await import('@/features/search/global-command-palette/search-api');
    vi.mocked(searchGlobal).mockResolvedValue([
      {
        id: 'automation:auto-1',
        score: 0.2,
        updatedAt: Date.now() - 120_000,
        reference: {
          kind: 'automation',
          id: 'auto-1',
          title: 'Daily Digest',
          summary: 'Runs every morning',
          status: 'enabled',
          capabilities: ['open'],
        },
      },
      {
        id: 'agent:researcher',
        score: 0.1,
        reference: {
          kind: 'agent',
          id: 'researcher',
          title: 'Research Analyst',
          summary: 'Deep research helper',
          capabilities: ['open'],
        },
      },
    ]);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/tasks']}>
          <GlobalCommandPaletteHost />
          <Location />
        </MemoryRouter>,
      );
    });

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
      await vi.advanceTimersByTimeAsync(0);
    });

    const tabs = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs().find((b) => b.getAttribute('aria-selected') === 'true')?.textContent).toBe('All');

    // Press Tab to cycle from All -> Content
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(tabs().find((b) => b.getAttribute('aria-selected') === 'true')?.textContent).toBe('Content');

    // Click Apps & Agents tab and type query
    const appsTab = tabs().find((b) => b.textContent === 'Apps & Agents');
    expect(appsTab).toBeDefined();
    await act(async () => {
      appsTab!.click();
    });

    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      nativeSetter.call(input, 'digest');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(70);
    });

    const body = document.body.textContent ?? '';
    expect(body).toContain('Daily Digest');
    expect(body).toContain('Research Analyst');
    expect(body).toContain('Enabled');
  });
});
