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

function mockOverflowGridGeometry() {
  const popover = document.body.querySelector<HTMLElement>('[data-nav-popover-list]')!;
  const grid = document.body.querySelector<HTMLElement>('[data-nav-popover-grid]')!;
  const tiles = [...grid.querySelectorAll<HTMLElement>('[data-nav-slot-id]')];
  const cols = 3;
  const tileW = 88;
  const tileH = 74;
  const gap = 6;
  const originLeft = 252;
  const originTop = 192;
  tiles.forEach((tile, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    mockRect(tile, {
      left: originLeft + col * (tileW + gap),
      top: originTop + row * (tileH + gap),
      width: tileW,
      height: tileH,
    });
  });
  const rows = Math.max(1, Math.ceil(tiles.length / cols));
  const gridW = cols * tileW + (cols - 1) * gap;
  const gridH = rows * tileH + (rows - 1) * gap;
  mockRect(grid, { left: originLeft, top: originTop, width: gridW, height: gridH });
  mockRect(popover, { left: originLeft - 12, top: originTop - 12, width: gridW + 24, height: gridH + 56 });
  return { popover, grid, tiles };
}

function addMockExtensions(count: number, prefix = 'extra') {
  for (let i = 0; i < count; i += 1) {
    extensionState.items.push({
      id: `${prefix}-extension-${i}`,
      name: `Extra app ${i}`,
      source: 'local',
      active: true,
      activationEligible: true,
      hasUi: true,
      ui: {
        contributions: {
          pages: [
            { id: 'main', title: `Extra dashboard ${i}`, path: '/main', entrypoint: 'main.js', showInNav: true, navIcon: 'sparkles' },
          ],
        },
      },
    });
  }
}

describe('flat product primary navigation', () => {
  it('keeps the personal assistant first and active on its page', () => {
    renderAt('/assistant', <SidebarNavItems />);

    expect(container.querySelector('a')?.getAttribute('href')).toBe('/assistant');
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe('/assistant');
  });

  it('shows the four core top-level destinations without More when no extra apps overflow, and renders overflow apps in a flat 3-column More grid', () => {
    renderAt('/tasks', <SidebarNavItems />);

    const visibleLinks = [...container.querySelectorAll('a')];
    expect(visibleLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/tasks',
      '/notes',
      '/apps',
      '/capabilities/extensions',
    ]);
    expect(container.querySelector('a[href="/tasks"]')?.getAttribute('aria-current')).toBe('page');
    expect(container.querySelector('button[aria-label="More navigation items"]')).toBeNull();

    // With custom extension pages beyond the default visible limit, More appears as a flat 3-column grid.
    act(unmount);
    container.remove();
    addMockExtensions(5);
    renderAt('/tasks', <SidebarNavItems />);
    expect(container.querySelector('button[aria-label="More navigation items"]')).not.toBeNull();

    openMore();
    const grid = document.body.querySelector('[data-nav-popover-grid]');
    expect(grid).not.toBeNull();
    expect(grid?.className).toContain('grid-cols-3');
    const popoverLinks = [...document.body.querySelectorAll('[data-nav-popover-list] a')];
    expect(popoverLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/extensions/extra-extension-0/main',
      '/extensions/extra-extension-1/main',
      '/extensions/extra-extension-2/main',
      '/extensions/extra-extension-3/main',
      '/extensions/extra-extension-4/main',
    ]);
    // Flat grid omits category headings, hides search, and expands naturally when <= 12 overflow items.
    expect(document.body.querySelectorAll('[data-nav-popover-list] section')).toHaveLength(0);
    expect(document.body.querySelector('[data-nav-more-search]')).toBeNull();
    const popoverClass = document.body.querySelector('[data-nav-popover-list]')?.className ?? '';
    expect(popoverClass).toContain('max-h-[min(26.5rem,var(--radix-popover-content-available-height))]');
    expect(popoverClass).not.toContain(' h-[min(26.5rem,');
  });

  it.each([
    ['/tasks', '/tasks'],
    ['/tasks/task-123', '/tasks'],
    ['/tasks/automations?view=activity', '/tasks'],
    ['/tasks/calendar', '/tasks'],
    ['/calendar', '/tasks'],
    ['/automations?view=activity', '/tasks'],
    ['/projects', '/tasks'],
    ['/projects/example/settings', '/tasks'],
    ['/notes/note-1', '/notes'],
    ['/space', '/notes'],
    ['/apps/demo', '/apps'],
    ['/capabilities/extensions', '/capabilities/extensions'],
    ['/capabilities/skills', '/capabilities/extensions'],
    ['/capabilities/connectors/service', '/capabilities/extensions'],
    ['/capabilities/agents/main', '/capabilities/extensions'],
    ['/capabilities/devices', '/capabilities/extensions'],
    ['/capabilities/channels/telegram', '/capabilities/extensions'],
  ])('highlights unified top-level entry for %s → %s', (path, expectedHref) => {
    renderAt(path, <SidebarNavItems />);
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe(expectedHref);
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

    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['/assistant', '/tasks']);
    expect(container.querySelector('button[aria-label="More navigation items"]')).not.toBeNull();
  });

  it('reorders visible sidebar items smoothly via pointer drag and persists across remount', () => {
    renderAt('/capabilities/extensions', <SidebarNavItems />);
    const { visibleLinks } = mockSidebarGeometry();
    const extensions = visibleLinks[3]; // /capabilities/extensions at index 3 (top: 214)

    // Drag Capabilities (index 3) up above Work (index 0, top: 100).
    dispatchPointer(extensions, 'pointerdown', { clientX: 60, clientY: 230 });
    dispatchPointer(window, 'pointermove', { clientX: 60, clientY: 110 });
    // Live drop pocket and floating overlay should render during drag.
    expect(container.querySelector('[data-nav-drop-pocket]')).not.toBeNull();
    expect(document.body.querySelector('[data-nav-drag-overlay]')).not.toBeNull();
    dispatchPointer(window, 'pointerup', { clientX: 60, clientY: 110 });

    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/capabilities/extensions',
      '/tasks',
      '/notes',
      '/apps',
    ]);
    const saved = JSON.parse(localStorage.getItem(NAV_ORDER_STORAGE_KEY)!);
    expect(saved.slice(0, 2)).toEqual(['nav:capabilities', 'nav:work-tasks']);

    act(unmount);
    container.remove();
    renderAt('/capabilities/extensions', <SidebarNavItems collapsed />);
    expect(container.querySelector('a[href="/capabilities/extensions"]')?.nextElementSibling?.getAttribute('href')).toBe('/tasks');
  });

  it('avoids body style invalidation and repeated layout reads during pointer drag moves', () => {
    addMockExtensions(2);
    renderAt('/capabilities/extensions', <SidebarNavItems />);
    const { visibleList, visibleLinks, moreBtn } = mockSidebarGeometry();
    const visibleRectSpy = vi.mocked(visibleList.getBoundingClientRect);
    const moreRectSpy = vi.mocked(moreBtn!.getBoundingClientRect);
    const capabilities = visibleLinks[3];

    dispatchPointer(capabilities, 'pointerdown', { clientX: 60, clientY: 230 });
    dispatchPointer(window, 'pointermove', { clientX: 60, clientY: 200 });

    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
    expect(document.body.querySelector('[data-nav-drag-shield]')).not.toBeNull();

    const readsAfterActivation = {
      visible: visibleRectSpy.mock.calls.length,
      more: moreRectSpy.mock.calls.length,
    };

    // High-frequency moves across visible slots should reuse cached geometry without DOM reflow reads.
    for (let y = 195; y >= 105; y -= 10) {
      dispatchPointer(window, 'pointermove', { clientX: 60, clientY: y });
    }

    expect(visibleRectSpy.mock.calls.length).toBe(readsAfterActivation.visible);
    expect(moreRectSpy.mock.calls.length).toBe(readsAfterActivation.more);

    dispatchPointer(window, 'pointerup', { clientX: 60, clientY: 110 });
    expect(document.body.querySelector('[data-nav-drag-shield]')).toBeNull();
  });

  it('promotes an item out of More into visible sidebar (auto-expanding visible count) and demotes back to More', () => {
    addMockExtensions(2);
    renderAt('/', <SidebarNavItems />);
    openMore();
    const { moreBtn } = mockSidebarGeometry();
    const popover = document.body.querySelector<HTMLElement>('[data-nav-popover-list]')!;
    mockRect(popover, { left: 240, top: 180, width: 220, height: 320 });
    const extra0 = document.body.querySelector<HTMLAnchorElement>('[data-nav-popover-list] a[href="/extensions/extra-extension-0/main"]')!;
    mockRect(extra0, { left: 248, top: 280, width: 204, height: 34 });

    // Drag Extra 0 from More into the top of the visible sidebar.
    dispatchPointer(extra0, 'pointerdown', { clientX: 300, clientY: 295 });
    dispatchPointer(window, 'pointermove', { clientX: 80, clientY: 110 });
    dispatchPointer(window, 'pointerup', { clientX: 80, clientY: 110 });

    // Auto-expanded from 4 to 5 visible items with Extra 0 at position 0.
    expect(useNavOrderStore.getState().visibleAppCount).toBe(DEFAULT_VISIBLE_NAV_ITEMS + 1);
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/extensions/extra-extension-0/main',
      '/tasks',
      '/notes',
      '/apps',
      '/capabilities/extensions',
    ]);

    // Now drag Extra 0 back onto More trigger to demote & auto-contract back to 4.
    const nextGeom = mockSidebarGeometry();
    const extra0Visible = nextGeom.visibleLinks[0];
    const moreTarget = nextGeom.moreBtn ?? moreBtn!;
    const moreRect = moreTarget.getBoundingClientRect();
    dispatchPointer(extra0Visible, 'pointerdown', { clientX: 60, clientY: 118 });
    dispatchPointer(window, 'pointermove', { clientX: 60, clientY: moreRect.top + 16 });
    dispatchPointer(window, 'pointerup', { clientX: 60, clientY: moreRect.top + 16 });

    expect(useNavOrderStore.getState().visibleAppCount).toBe(DEFAULT_VISIBLE_NAV_ITEMS);
    expect(container.querySelector('a[href="/extensions/extra-extension-0/main"]')).toBeNull();
    openMore();
    expect(document.body.querySelector('[data-nav-popover-list] a[href="/extensions/extra-extension-0/main"]')).not.toBeNull();
  });

  it('reorders items inside the More 3-column grid via pointer drag in real time and persists across remount', () => {
    addMockExtensions(5);
    renderAt('/', <SidebarNavItems />);
    openMore();
    mockSidebarGeometry();
    const { tiles } = mockOverflowGridGeometry();
    const firstTile = tiles[0]; // extra-0 at (row 0, col 0)
    const fifthTile = tiles[4]; // extra-4 at (row 1, col 1)
    const firstRect = firstTile.getBoundingClientRect();
    const fifthRect = fifthTile.getBoundingClientRect();

    dispatchPointer(firstTile, 'pointerdown', {
      clientX: firstRect.left + 40,
      clientY: firstRect.top + 35,
    });
    dispatchPointer(window, 'pointermove', {
      clientX: fifthRect.left + 44,
      clientY: fifthRect.top + 37,
    });

    // Live 2D drop pocket and tile-shaped floating overlay render during drag.
    expect(document.body.querySelector('[data-nav-grid-drop-pocket]')).not.toBeNull();
    expect(document.body.querySelector('[data-nav-drag-overlay]')?.getAttribute('data-nav-drag-visual')).toBe('tile');

    dispatchPointer(window, 'pointerup', {
      clientX: fifthRect.left + 44,
      clientY: fifthRect.top + 37,
    });

    // Popover stays open after in-grid reorder, and order updates immediately.
    const reorderedHrefs = [...document.body.querySelectorAll('[data-nav-popover-grid] a')]
      .map((link) => link.getAttribute('href'));
    expect(reorderedHrefs.slice(0, 5)).toEqual([
      '/extensions/extra-extension-1/main',
      '/extensions/extra-extension-2/main',
      '/extensions/extra-extension-3/main',
      '/extensions/extra-extension-4/main',
      '/extensions/extra-extension-0/main',
    ]);

    // Persists across remount.
    act(unmount);
    container.remove();
    renderAt('/', <SidebarNavItems />);
    openMore();
    const persistedHrefs = [...document.body.querySelectorAll('[data-nav-popover-grid] a')]
      .map((link) => link.getAttribute('href'));
    expect(persistedHrefs.slice(0, 5)).toEqual([
      '/extensions/extra-extension-1/main',
      '/extensions/extra-extension-2/main',
      '/extensions/extra-extension-3/main',
      '/extensions/extra-extension-4/main',
      '/extensions/extra-extension-0/main',
    ]);
  });

  it('demotes a visible sidebar item into a targeted slot inside the More 3-column grid', () => {
    addMockExtensions(2);
    renderAt('/', <SidebarNavItems />);
    openMore();
    const { visibleLinks } = mockSidebarGeometry();
    const { tiles } = mockOverflowGridGeometry();
    const tasksVisible = visibleLinks[0]; // /tasks
    const secondTile = tiles[1]; // overflow slot 1
    const secondRect = secondTile.getBoundingClientRect();

    dispatchPointer(tasksVisible, 'pointerdown', { clientX: 60, clientY: 155 });
    dispatchPointer(window, 'pointermove', {
      clientX: secondRect.left + 44,
      clientY: secondRect.top + 37,
    });
    expect(document.body.querySelector('[data-nav-grid-drop-pocket]')).not.toBeNull();
    expect(document.body.querySelector('[data-nav-drag-overlay]')?.getAttribute('data-nav-drag-visual')).toBe('tile');

    dispatchPointer(window, 'pointerup', {
      clientX: secondRect.left + 44,
      clientY: secondRect.top + 37,
    });

    expect(useNavOrderStore.getState().visibleAppCount).toBe(DEFAULT_VISIBLE_NAV_ITEMS - 1);
    openMore();
    const overflowHrefs = [...document.body.querySelectorAll('[data-nav-popover-grid] a')]
      .map((link) => link.getAttribute('href'));
    expect(overflowHrefs.slice(0, 3)).toEqual([
      '/extensions/extra-extension-0/main',
      '/tasks',
      '/extensions/extra-extension-1/main',
    ]);
  });

  it('shows search only when More exceeds 12 items, filters tiles, and disables drag while searching', () => {
    addMockExtensions(10);
    renderAt('/', <SidebarNavItems visibleLimit={1} />);
    openMore();

    const searchInput = document.body.querySelector<HTMLInputElement>('[data-nav-more-search]');
    expect(searchInput).not.toBeNull();
    // Fixed height prevents visual jumps while typing/clearing search queries.
    expect(document.body.querySelector('[data-nav-popover-list]')?.className).toContain(
      'h-[min(26.5rem,var(--radix-popover-content-available-height))]',
    );

    const setInputValue = (input: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      act(() => {
        setter?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    setInputValue(searchInput!, 'capabilit');
    const filteredLinks = [...document.body.querySelectorAll('[data-nav-popover-grid] a')];
    expect(filteredLinks.map((link) => link.getAttribute('href'))).toEqual(['/capabilities/extensions']);

    // Dragging is disabled while search filtering is active.
    mockOverflowGridGeometry();
    const capabilitiesTile = filteredLinks[0];
    const capabilitiesRect = capabilitiesTile.getBoundingClientRect();
    dispatchPointer(capabilitiesTile, 'pointerdown', { clientX: capabilitiesRect.left + 40, clientY: capabilitiesRect.top + 35 });
    dispatchPointer(window, 'pointermove', { clientX: capabilitiesRect.left + 120, clientY: capabilitiesRect.top + 35 });
    expect(document.body.querySelector('[data-nav-drag-overlay]')).toBeNull();
    dispatchPointer(window, 'pointerup', { clientX: capabilitiesRect.left + 120, clientY: capabilitiesRect.top + 35 });

    // Empty query state
    setInputValue(searchInput!, 'no-such-app-xyz');
    expect(document.body.querySelector('[data-nav-popover-grid]')).toBeNull();
    expect(document.body.querySelector('[data-nav-popover-list]')?.textContent).toContain('No matching apps');

    // Escape clears search text without closing the popover.
    act(() => {
      searchInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(searchInput!.value).toBe('');
    expect(document.body.querySelectorAll('[data-nav-popover-grid] a')).toHaveLength(13);
  });

  it('supports Alt+Arrow keyboard reordering inside the More 3-column grid', () => {
    addMockExtensions(5);
    renderAt('/', <SidebarNavItems />);
    openMore();
    const firstTile = document.body.querySelector<HTMLAnchorElement>('[data-nav-popover-grid] a[href="/extensions/extra-extension-0/main"]')!;

    act(() => {
      firstTile.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    });
    expect(
      [...document.body.querySelectorAll('[data-nav-popover-grid] a')].slice(0, 2).map((l) => l.getAttribute('href')),
    ).toEqual(['/extensions/extra-extension-1/main', '/extensions/extra-extension-0/main']);

    const movedFirst = document.body.querySelector<HTMLAnchorElement>('[data-nav-popover-grid] a[href="/extensions/extra-extension-0/main"]')!;
    act(() => {
      movedFirst.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
    });
    expect(
      [...document.body.querySelectorAll('[data-nav-popover-grid] a')].slice(0, 5).map((l) => l.getAttribute('href')),
    ).toEqual([
      '/extensions/extra-extension-1/main',
      '/extensions/extra-extension-2/main',
      '/extensions/extra-extension-3/main',
      '/extensions/extra-extension-4/main',
      '/extensions/extra-extension-0/main',
    ]);
  });

  it('supports keyboard reordering (Alt+ArrowUp/Down) and right-click context menu actions', () => {
    renderAt('/', <SidebarNavItems />);
    const notes = container.querySelector<HTMLAnchorElement>('a[href="/notes"]')!;

    act(() => {
      notes.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    });
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href')).slice(1, 3)).toEqual([
      '/notes',
      '/tasks',
    ]);

    // Right-click Notes → Move to More
    act(() => {
      notes.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
    });
    const menuItems = [...document.body.querySelectorAll<HTMLButtonElement>('[data-nav-context-menu] [role="menuitem"]')];
    const moveToMore = menuItems.find((btn) => btn.textContent?.includes('Move to More'))!;
    act(() => moveToMore.click());
    expect(container.querySelector('a[href="/notes"]')).toBeNull();
    expect(useNavOrderStore.getState().visibleAppCount).toBe(DEFAULT_VISIBLE_NAV_ITEMS - 1);

    // Right-click Work → Reset navigation
    const tasks = container.querySelector<HTMLAnchorElement>('a[href="/tasks"]')!;
    act(() => {
      tasks.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
    });
    const resetBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[data-nav-context-menu] [role="menuitem"]')]
      .find((btn) => btn.textContent?.includes('Reset navigation'))!;
    act(() => resetBtn.click());
    expect(useNavOrderStore.getState().visibleAppCount).toBe(DEFAULT_VISIBLE_NAV_ITEMS);
    expect([...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/assistant',
      '/tasks',
      '/notes',
      '/apps',
      '/capabilities/extensions',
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

    renderAt('/extensions/sample-extension/dashboard', <SidebarNavItems visibleLimit={3} />);

    const more = openMore();
    expect(more.className).toContain('bg-surface-active');
    const extensionLink = document.body.querySelector<HTMLAnchorElement>('a[href="/extensions/sample-extension/dashboard"]');
    expect(extensionLink?.getAttribute('aria-current')).toBe('page');
    expect(extensionLink?.textContent).toBe('Sample dashboard');
    expect(extensionLink?.getAttribute('data-nav-custom-app')).toBe('true');
    expect(extensionLink?.getAttribute('title')).toContain('My app');
    expect(extensionLink?.querySelector('[data-nav-custom-badge]')).not.toBeNull();
    // Built-in entries stay bare monochrome icons without the custom app badge.
    const builtinLink = document.body.querySelector<HTMLAnchorElement>('[data-nav-popover-grid] a[href="/capabilities/extensions"]');
    expect(builtinLink?.getAttribute('data-nav-custom-app')).toBeNull();
    expect(builtinLink?.querySelector('[data-nav-custom-badge]')).toBeNull();
    expect(document.body.textContent).not.toContain('Hidden page');
    expect(document.body.textContent).not.toContain('Disabled dashboard');
  });

  it('renders a distinct monogram squircle for custom local apps using the generic default icon', () => {
    extensionState.items.push({
      id: 'local-reading-list',
      name: 'Reading List',
      source: 'global',
      active: true,
      activationEligible: true,
      hasUi: true,
      ui: {
        contributions: {
          pages: [
            { id: 'app', title: '阅读清单', path: '/extensions/local-reading-list', entrypoint: 'ui/index.html', showInNav: true, navIcon: 'layout-dashboard' },
          ],
        },
      },
    });

    renderAt('/', <SidebarNavItems />);
    openMore();
    const customLink = document.body.querySelector<HTMLAnchorElement>('a[href="/apps/run/local-reading-list/app"]');
    expect(customLink?.getAttribute('data-nav-custom-app')).toBe('true');
    expect(customLink?.querySelector('[data-nav-custom-badge]')?.textContent).toBe('阅');
  });

  it('closes More popover on outside click (including stopPropagation targets & iframes) and window blur', () => {
    addMockExtensions(2);
    renderAt('/', <SidebarNavItems />);
    openMore();
    expect(document.documentElement.dataset.navMoreOpen).toBe('true');
    expect(document.body.querySelector('[data-nav-popover-list]')).not.toBeNull();

    // Outside click on an element that stops propagation still dismisses via capture phase.
    const outside = document.createElement('div');
    outside.addEventListener('pointerdown', (e) => e.stopPropagation());
    document.body.append(outside);
    try {
      dispatchPointer(outside, 'pointerdown', { clientX: 600, clientY: 300 });
      expect(document.body.querySelector('[data-nav-popover-list]')).toBeNull();
      expect(document.documentElement.dataset.navMoreOpen).toBeUndefined();
    } finally {
      outside.remove();
    }

    // Window blur (e.g. clicking into an iframe/webview or another window) also dismisses.
    openMore();
    expect(document.body.querySelector('[data-nav-popover-list]')).not.toBeNull();
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(document.body.querySelector('[data-nav-popover-list]')).toBeNull();
    expect(document.documentElement.dataset.navMoreOpen).toBeUndefined();
  });

  it('renders the flat primary destinations in MobilePrimaryNav', () => {
    renderAt('/notes/note-1', <MobilePrimaryNav />);

    const links = [...container.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/tasks',
      '/notes',
      '/apps',
      '/user-model',
    ]);
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute('href')).toBe('/notes');
  });
});
