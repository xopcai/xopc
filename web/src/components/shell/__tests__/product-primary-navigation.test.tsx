// @vitest-environment jsdom

import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const extensionState = vi.hoisted(() => ({ unreadCount: 0, items: [] as Array<Record<string, unknown>> }));

vi.mock('@/features/assistant/use-assistant-unread', () => ({
  useAssistantUnread: () => extensionState.unreadCount,
  assistantUnreadLabel: (count: number) => count > 99 ? '99+' : String(count),
}));

vi.mock('@/features/extensions/extension-provider', () => ({
  useUiExtensions: () => extensionState.items,
}));

import { MobilePrimaryNav } from '@/components/shell/mobile-primary-nav';
import { SidebarNavItems } from '@/components/shell/sidebar-nav-items';
import { useNavOrderStore } from '@/stores/nav-order-store';
import { createDefaultDisclosureState, useWorkspaceDisclosureStore } from '@/stores/workspace-disclosure-store';

let container: HTMLDivElement;
let unmount: () => void;

afterEach(() => {
  act(unmount);
  container.remove();
  useNavOrderStore.getState().setOrder([]);
  useWorkspaceDisclosureStore.setState({ disclosure: createDefaultDisclosureState(), justUnlocked: null, spotlight: null });
  localStorage.removeItem('xopc-web-sidebar-nav-order');
  extensionState.items.length = 0;
  extensionState.unreadCount = 0;
});

function enableFullPreset() {
  useWorkspaceDisclosureStore.setState({
    disclosure: { ...createDefaultDisclosureState(), preset: 'full' },
  });
}

function renderAt(path: string, node: ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  unmount = () => root.unmount();
  act(() => root.render(<MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>));
}

function openMore(): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="More navigation items"]')!;
  act(() => button.click());
  return button;
}

describe('product primary navigation', () => {
  it('keeps the personal assistant first and active on its page', () => {
    renderAt('/assistant', <SidebarNavItems />);

    expect(container.querySelector('a')?.getAttribute('href')).toBe('/assistant');
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe('/assistant');
  });

  it('shows only Personal and Work by default in focused mode and reveals unlocked domains', () => {
    renderAt('/work', <SidebarNavItems />);
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/work',
    ]);

    act(() => {
      const base = createDefaultDisclosureState();
      useWorkspaceDisclosureStore.setState({
        disclosure: {
          ...base,
          modules: {
            ...base.modules,
            space: { unlocked: true, pinnedInNav: true, seenSpotlight: false },
          },
        },
      });
    });

    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/work',
      '/space',
    ]);
  });

  it('places Library below Work by default', () => {
    enableFullPreset();
    renderAt('/projects/example', <SidebarNavItems />);

    const links = [...container.querySelectorAll('a')];
    expect(links.find(link => link.getAttribute('href') === '/space')?.textContent).toBe('Library');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/work',
      '/space',
      '/capabilities/extensions',
      '/apps',
    ]);
    expect(container.querySelector('a[href="/work"]')?.getAttribute('aria-current')).toBe('page');
    expect(container.querySelector('button[aria-label="More navigation items"]')).toBeNull();
    for (const path of ['/projects', '/notes', '/automations', '/capabilities/connectors', '/capabilities/skills']) {
      expect(document.body.querySelector(`a[href="${path}"]`)).toBeNull();
    }
  });

  it.each(['/capabilities/connectors/service', '/capabilities/agents/main', '/capabilities/channels/telegram', '/capabilities/extensions'])('keeps Capabilities active for %s', (path) => {
    enableFullPreset();
    renderAt(path, <SidebarNavItems />);
    expect(container.querySelector('a[href="/capabilities/extensions"]')?.getAttribute('aria-current')).toBe('page');
    expect(container.querySelector('a[href="/capabilities/extensions"]')?.textContent).toBe('Capabilities');
  });

  it.each(['/work', '/automations/example', '/automations?view=activity'])('keeps Work active for %s', (path) => {
    renderAt(path, <SidebarNavItems />);
    expect(container.querySelector('a[href="/work"]')?.getAttribute('aria-current')).toBe('page');
  });

  it.each(['/notes', '/notes/note-1'])('keeps Library active for %s', (path) => {
    enableFullPreset();
    renderAt(path, <SidebarNavItems />);
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe('/space');
  });

  it.each([1, 9, 99, 100, 123])('shows %i unread replies beside Personal AI', count => {
    extensionState.unreadCount = count;
    renderAt('/', <SidebarNavItems />);
    const badge = container.querySelector('a[href="/assistant"] span[aria-label$="unread messages"]');
    expect(badge?.textContent).toBe(count > 99 ? '99+' : String(count));
  });

  it('shows the unread badge with collapsed navigation', () => {
    extensionState.unreadCount = 123;
    renderAt('/', <SidebarNavItems collapsed />);
    expect(container.querySelector('a[href="/assistant"] span[aria-label$="unread messages"]')?.textContent).toBe('99+');
  });

  it('puts Apps in More when the shortcut area is limited to three items', () => {
    enableFullPreset();
    renderAt('/', <SidebarNavItems visibleLimit={3} />);

    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/work',
      '/space',
      '/capabilities/extensions',
    ]);
    openMore();
    expect(document.body.querySelector('a[href="/apps"]')?.textContent).toBe('Apps');
  });

  it('allows the visible shortcut area to shrink to one item', () => {
    enableFullPreset();
    renderAt('/', <SidebarNavItems visibleLimit={1} />);

    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['/assistant', '/work']);
    expect(container.querySelector('button[aria-label="More navigation items"]')).not.toBeNull();
  });

  it('groups Automations under Work on mobile', () => {
    renderAt('/automations?view=activity', <MobilePrimaryNav />);

    const links = [...container.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/work', '/space', '/capabilities/extensions', '/apps', '/user-model',
    ]);
    expect(links[0]?.getAttribute('aria-current')).toBe('page');
  });

  it('groups Notes under Library on mobile', () => {
    renderAt('/notes/note-1', <MobilePrimaryNav />);
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe('/space');
  });

  it('keeps Me active as the final mobile destination', () => {
    renderAt('/user-model', <MobilePrimaryNav />);

    const links = [...container.querySelectorAll('a')];
    expect(links.at(-1)?.textContent).toBe('Me');
    expect(links.at(-1)?.getAttribute('aria-current')).toBe('page');
  });

  it('appends installed extension pages that opt into sidebar navigation', () => {
    enableFullPreset();
    extensionState.items.push({
      id: 'sample-extension',
      name: 'Sample extension',
      source: 'local',
      active: true,
      activationEligible: true,
      hasUi: true,
      ui: {
        contributions: {
          pages: [
            { id: 'dashboard', title: 'Sample dashboard', path: '/dashboard', entrypoint: 'dashboard.js', showInNav: true, navIcon: 'sparkles' },
            { id: 'hidden', title: 'Hidden page', path: '/hidden', entrypoint: 'hidden.js', showInNav: false },
          ],
        },
      },
    });

    renderAt('/extensions/sample-extension/dashboard', <SidebarNavItems />);

    const links = [...container.querySelectorAll('a')];
    expect(links).toHaveLength(5);
    const more = openMore();
    expect(more.className).toContain('bg-surface-active');
    const extensionLink = document.body.querySelector<HTMLAnchorElement>('a[href="/extensions/sample-extension/dashboard"]');
    expect(extensionLink?.getAttribute('aria-current')).toBe('page');
    expect(extensionLink?.textContent).toBe('Sample dashboard');
    expect(document.body.textContent).toContain('Plugin apps');
    expect(document.body.textContent).not.toContain('Hidden page');
  });

  it('drags a plugin app out of More, persists its position, and moves it back', () => {
    enableFullPreset();
    extensionState.items.push({
      id: 'reading', activationEligible: true,
      ui: { contributions: { pages: [
        { id: 'list', title: 'Reading list', path: '/list', entrypoint: 'list.js', showInNav: true },
      ] } },
    });
    renderAt('/', <SidebarNavItems />);
    openMore();
    const plugin = document.body.querySelector<HTMLAnchorElement>('a[href="/extensions/reading/list"]')!;
    const work = container.querySelector<HTMLAnchorElement>('a[href="/work"]')!;
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
    };
    const drag = (element: Element, type: string) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: -1 });
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
      act(() => element.dispatchEvent(event));
    };
    expect(plugin.draggable).toBe(true);
    drag(plugin, 'dragstart');
    drag(work, 'dragover');
    drag(work, 'drop');
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant', '/extensions/reading/list', '/work', '/space', '/capabilities/extensions',
    ]);
    const saved = JSON.parse(localStorage.getItem('xopc-web-sidebar-nav-order')!);
    expect(saved[0]).toBe('ext:reading:list');

    act(unmount);
    container.remove();
    renderAt('/extensions/reading/list', <SidebarNavItems collapsed />);
    const pinned = container.querySelector<HTMLAnchorElement>('a[href="/extensions/reading/list"]')!;
    expect(pinned.getAttribute('aria-current')).toBe('page');
    drag(pinned, 'dragstart');
    const more = container.querySelector('button[aria-label="More navigation items"]')!;
    drag(more, 'dragover');
    drag(more, 'drop');
    expect(container.querySelector('a[href="/extensions/reading/list"]')).toBeNull();
    openMore();
    expect(document.body.querySelector('a[href="/extensions/reading/list"]')).not.toBeNull();
  });

  it('moves Library above Work and preserves its position on remount', () => {
    enableFullPreset();
    useNavOrderStore.getState().setOrder(['builtin:capabilities', 'builtin:work']);
    renderAt('/space', <SidebarNavItems />);
    const space = container.querySelector<HTMLAnchorElement>('a[href="/space"]')!;
    const work = container.querySelector<HTMLAnchorElement>('a[href="/work"]')!;
    expect(work.nextElementSibling).toBe(space);
    expect(space.draggable).toBe(true);
    expect(space.getAttribute('aria-current')).toBe('page');

    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
    };
    for (const [target, type] of [[space, 'dragstart'], [work, 'dragover'], [work, 'drop']] as const) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: -1 });
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
      act(() => target.dispatchEvent(event));
    }
    expect(JSON.parse(localStorage.getItem('xopc-web-sidebar-nav-order')!).slice(0, 3))
      .toEqual(['builtin:capabilities', 'builtin:space', 'builtin:work']);

    act(unmount);
    container.remove();
    renderAt('/space', <SidebarNavItems collapsed />);
    expect(container.querySelector('a[href="/space"]')?.nextElementSibling?.getAttribute('href')).toBe('/work');
  });

  it('ignores unrelated drops and safely reconciles unavailable and duplicate entries', () => {
    enableFullPreset();
    useNavOrderStore.getState().setOrder(['ext:missing:page', 'builtin:automations', 'builtin:automations']);
    renderAt('/', <SidebarNavItems />);
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant', '/work', '/space', '/capabilities/extensions', '/apps',
    ]);
    const work = container.querySelector('a[href="/work"]')!;
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { getData: () => 'builtin:localApps' } });
    act(() => work.dispatchEvent(event));
    expect(useNavOrderStore.getState().order).toEqual(['ext:missing:page', 'builtin:automations']);
  });

  it('hides extension pages disabled pending a gateway restart', () => {
    enableFullPreset();
    extensionState.items.push({
      id: 'disabled-extension',
      name: 'Disabled extension',
      source: 'local',
      active: true,
      activationEligible: false,
      hasUi: true,
      ui: {
        contributions: {
          pages: [{ id: 'dashboard', title: 'Disabled dashboard', path: '/dashboard', entrypoint: 'dashboard.js', showInNav: true }],
        },
      },
    });

    renderAt('/', <SidebarNavItems visibleLimit={3} />);

    openMore();
    expect(document.body.textContent).not.toContain('Disabled dashboard');
  });

  it('keeps extension pages available in the More group', () => {
    enableFullPreset();
    extensionState.items.push({
      id: 'many-pages',
      name: 'Many pages',
      source: 'local',
      active: true,
      activationEligible: true,
      hasUi: true,
      ui: {
        contributions: {
          pages: [
            { id: 'one', title: 'Extension one', path: '/one', entrypoint: 'one.js', showInNav: true },
            { id: 'two', title: 'Extension two', path: '/two', entrypoint: 'two.js', showInNav: true },
          ],
        },
      },
    });

    renderAt('/', <SidebarNavItems />);

    expect(container.textContent).not.toContain('Extension one');
    openMore();
    expect(document.body.textContent).toContain('Extension one');
    expect(document.body.textContent).toContain('Extension two');
  });
});
