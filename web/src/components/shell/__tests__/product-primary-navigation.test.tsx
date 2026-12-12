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
import { resetNavDragForTests } from '@/features/navigation/nav-drag-controller';
import { NavDragHost } from '@/features/navigation/nav-drag-overlay';
import {
  DEFAULT_VISIBLE_NAV_ITEMS,
  NAV_ORDER_STORAGE_KEY,
  VISIBLE_APP_COUNT_STORAGE_KEY,
  useNavOrderStore,
} from '@/stores/nav-order-store';

let container: HTMLDivElement;
let unmount: () => void;

afterEach(() => {
  resetNavDragForTests();
  act(unmount);
  container.remove();
  useNavOrderStore.getState().resetNav();
  localStorage.removeItem(NAV_ORDER_STORAGE_KEY);
  localStorage.removeItem(VISIBLE_APP_COUNT_STORAGE_KEY);
  extensionState.items.length = 0;
  extensionState.unreadCount = 0;
  vi.restoreAllMocks();
});

function renderAt(path: string, node: ReactNode) {
  container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  unmount = () => root.unmount();
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <NavDragHost />
        {node}
      </MemoryRouter>,
    ),
  );
}

function openMore(): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="More navigation items"]')!;
  act(() => button.click());
  return button;
}

function mockRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
  const full: DOMRect = {
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({}),
  };
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(full);
}

function dispatchPointer(
  target: EventTarget,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  coords: { clientX: number; clientY: number; pointerId?: number; button?: number },
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: coords.clientX,
    clientY: coords.clientY,
    button: coords.button ?? 0,
  });
  Object.defineProperty(event, 'pointerId', { value: coords.pointerId ?? 1 });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  act(() => {
    target.dispatchEvent(event);
  });
}

function mockSidebarGeometry() {
  const visibleList = container.querySelector<HTMLElement>('[data-nav-visible-list]')!;
  const visibleLinks = [...visibleList.querySelectorAll<HTMLElement>('[data-nav-slot-id]')];
  visibleLinks.forEach((link, idx) => {
    mockRect(link, { left: 16, top: 100 + idx * 38, width: 208, height: 36 });
  });
  mockRect(visibleList, { left: 16, top: 100, width: 208, height: visibleLinks.length * 38 });
  const moreBtn = container.querySelector<HTMLElement>('[data-nav-more-trigger]');
  if (moreBtn) {
    mockRect(moreBtn, { left: 16, top: 100 + visibleLinks.length * 38 + 4, width: 208, height: 36 });
  }
  return { visibleList, visibleLinks, moreBtn };
}

describe('flat product primary navigation', () => {
  it('keeps the personal assistant first and active on its page', () => {
    renderAt('/assistant', <SidebarNavItems />);

    expect(container.querySelector('a')?.getAttribute('href')).toBe('/assistant');
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe('/assistant');
  });

  it('flattens top-level navigation with Workbench first and groups remaining items inside More', () => {
    renderAt('/work', <SidebarNavItems />);

    const visibleLinks = [...container.querySelectorAll('a')];
    expect(visibleLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/work',
      '/tasks',
      '/notes',
      '/space',
    ]);
    expect(container.querySelector('a[href="/work"]')?.getAttribute('aria-current')).toBe('page');
    expect(container.querySelector('button[aria-label="More navigation items"]')).not.toBeNull();

    openMore();
    const popoverLinks = [...document.body.querySelectorAll('[data-nav-popover-list] a')];
    expect(popoverLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/projects',
      '/calendar',
      '/automations',
      '/user-model',
      '/capabilities/extensions',
      '/capabilities/skills',
      '/capabilities/connectors',
      '/capabilities/agents',
      '/capabilities/devices',
      '/capabilities/channels',
      '/apps',
    ]);
    // /user-model (Memory) lives in the Library (space) overflow group alongside Work, Capabilities, and Apps.
    const headings = [...document.body.querySelectorAll('[data-nav-popover-list] section > div[id]')].map((el) => el.textContent);
    expect(headings).toEqual(['Work', 'Library', 'Capabilities', 'Apps']);
  });

  it.each([
    ['/work', '/work', false],
    ['/tasks', '/tasks', false],
    ['/tasks/task-123', '/tasks', false],
    ['/notes/note-1', '/notes', false],
    ['/space', '/space', false],
    ['/projects/example', '/projects', true],
    ['/calendar', '/calendar', true],
    ['/automations?view=activity', '/automations', true],
    ['/capabilities/extensions', '/capabilities/extensions', true],
    ['/capabilities/skills', '/capabilities/skills', true],
    ['/capabilities/connectors/service', '/capabilities/connectors', true],
    ['/capabilities/agents/main', '/capabilities/agents', true],
    ['/capabilities/devices', '/capabilities/devices', true],
    ['/capabilities/channels/telegram', '/capabilities/channels', true],
    ['/apps/demo', '/apps', true],
  ])('highlights exact flat entry for %s → %s', (path, expectedHref, inOverflow) => {
    renderAt(path, <SidebarNavItems />);
    if (inOverflow) {
      const more = openMore();
      expect(more.className).toContain('bg-surface-active');
      const active = document.body.querySelector<HTMLAnchorElement>('[data-nav-popover-list] a[aria-current="page"]');
      expect(active?.getAttribute('href')).toBe(expectedHref);
    } else {
      expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe(expectedHref);
    }
  });

  it.each([1, 9, 99, 100, 123])('shows %i unread replies beside Personal AI', (count) => {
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

  it('allows shrinking visible shortcut area to one item', () => {
    renderAt('/', <SidebarNavItems visibleLimit={1} />);

    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['/assistant', '/work']);
    expect(container.querySelector('button[aria-label="More navigation items"]')).not.toBeNull();
  });

  it('reorders visible sidebar items smoothly via pointer drag and persists across remount', () => {
    renderAt('/space', <SidebarNavItems />);
    const { visibleLinks } = mockSidebarGeometry();
    const files = visibleLinks[3]; // /space at index 3 (top: 214)

    // Drag Files (index 3) up above Workbench (index 0, top: 100).
    dispatchPointer(files, 'pointerdown', { clientX: 60, clientY: 230 });
    dispatchPointer(window, 'pointermove', { clientX: 60, clientY: 110 });
    // Live drop pocket and floating overlay should render during drag.
    expect(container.querySelector('[data-nav-drop-pocket]')).not.toBeNull();
    expect(document.body.querySelector('[data-nav-drag-overlay]')).not.toBeNull();
    dispatchPointer(window, 'pointerup', { clientX: 60, clientY: 110 });

    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/space',
      '/work',
      '/tasks',
      '/notes',
    ]);
    const saved = JSON.parse(localStorage.getItem(NAV_ORDER_STORAGE_KEY)!);
    expect(saved.slice(0, 2)).toEqual(['nav:space-files', 'nav:work-overview']);

    act(unmount);
    container.remove();
    renderAt('/space', <SidebarNavItems collapsed />);
    expect(container.querySelector('a[href="/space"]')?.nextElementSibling?.getAttribute('href')).toBe('/work');
  });

  it('promotes an item out of More into visible sidebar (auto-expanding visible count) and demotes back to More', () => {
    renderAt('/', <SidebarNavItems />);
    openMore();
    const { moreBtn } = mockSidebarGeometry();
    const popover = document.body.querySelector<HTMLElement>('[data-nav-popover-list]')!;
    mockRect(popover, { left: 240, top: 180, width: 220, height: 320 });
    const skills = document.body.querySelector<HTMLAnchorElement>('[data-nav-popover-list] a[href="/capabilities/skills"]')!;
    mockRect(skills, { left: 248, top: 280, width: 204, height: 34 });

    // Drag Skills from More into the top of the visible sidebar.
    dispatchPointer(skills, 'pointerdown', { clientX: 300, clientY: 295 });
    dispatchPointer(window, 'pointermove', { clientX: 80, clientY: 110 });
    dispatchPointer(window, 'pointerup', { clientX: 80, clientY: 110 });

    // Auto-expanded from 4 to 5 visible items with Skills at position 0.
    expect(useNavOrderStore.getState().visibleAppCount).toBe(DEFAULT_VISIBLE_NAV_ITEMS + 1);
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/capabilities/skills',
      '/work',
      '/tasks',
      '/notes',
      '/space',
    ]);

    // Now drag Skills back onto More trigger to demote & auto-contract back to 4.
    const nextGeom = mockSidebarGeometry();
    const skillsVisible = nextGeom.visibleLinks[0];
    const moreTarget = nextGeom.moreBtn ?? moreBtn!;
    const moreRect = moreTarget.getBoundingClientRect();
    dispatchPointer(skillsVisible, 'pointerdown', { clientX: 60, clientY: 118 });
    dispatchPointer(window, 'pointermove', { clientX: 60, clientY: moreRect.top + 16 });
    dispatchPointer(window, 'pointerup', { clientX: 60, clientY: moreRect.top + 16 });

    expect(useNavOrderStore.getState().visibleAppCount).toBe(DEFAULT_VISIBLE_NAV_ITEMS);
    expect(container.querySelector('a[href="/capabilities/skills"]')).toBeNull();
    openMore();
    expect(document.body.querySelector('[data-nav-popover-list] a[href="/capabilities/skills"]')).not.toBeNull();
  });

  it('supports keyboard reordering (Alt+ArrowUp/Down) and right-click context menu actions', () => {
    renderAt('/', <SidebarNavItems />);
    const tasks = container.querySelector<HTMLAnchorElement>('a[href="/tasks"]')!;

    act(() => {
      tasks.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    });
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href')).slice(1, 3)).toEqual([
      '/tasks',
      '/work',
    ]);

    // Right-click Tasks → Move to More
    act(() => {
      tasks.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
    });
    const menuItems = [...document.body.querySelectorAll<HTMLButtonElement>('[data-nav-context-menu] [role="menuitem"]')];
    const moveToMore = menuItems.find((btn) => btn.textContent?.includes('Move to More'))!;
    act(() => moveToMore.click());
    expect(container.querySelector('a[href="/tasks"]')).toBeNull();
    expect(useNavOrderStore.getState().visibleAppCount).toBe(DEFAULT_VISIBLE_NAV_ITEMS - 1);

    // Right-click Workbench → Reset navigation
    const work = container.querySelector<HTMLAnchorElement>('a[href="/work"]')!;
    act(() => {
      work.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
    });
    const resetBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[data-nav-context-menu] [role="menuitem"]')]
      .find((btn) => btn.textContent?.includes('Reset navigation'))!;
    act(() => resetBtn.click());
    expect(useNavOrderStore.getState().visibleAppCount).toBe(DEFAULT_VISIBLE_NAV_ITEMS);
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/work',
      '/tasks',
      '/notes',
      '/space',
    ]);
  });

  it('appends installed extension pages into More and hides disabled ones', () => {
    extensionState.items.push(
      {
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
      },
      {
        id: 'disabled-extension',
        name: 'Disabled extension',
        source: 'local',
        active: true,
        activationEligible: false,
        hasUi: true,
        ui: {
          contributions: {
            pages: [{ id: 'disabled', title: 'Disabled dashboard', path: '/disabled', entrypoint: 'disabled.js', showInNav: true }],
          },
        },
      },
    );

    renderAt('/extensions/sample-extension/dashboard', <SidebarNavItems />);

    const more = openMore();
    expect(more.className).toContain('bg-surface-active');
    const extensionLink = document.body.querySelector<HTMLAnchorElement>('a[href="/extensions/sample-extension/dashboard"]');
    expect(extensionLink?.getAttribute('aria-current')).toBe('page');
    expect(extensionLink?.textContent).toBe('Sample dashboard');
    expect(document.body.textContent).toContain('Plugin apps');
    expect(document.body.textContent).not.toContain('Hidden page');
    expect(document.body.textContent).not.toContain('Disabled dashboard');
  });

  it('renders the five flat primary destinations in MobilePrimaryNav', () => {
    renderAt('/notes/note-1', <MobilePrimaryNav />);

    const links = [...container.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/work',
      '/tasks',
      '/notes',
      '/space',
      '/user-model',
    ]);
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe('/notes');
  });
});
