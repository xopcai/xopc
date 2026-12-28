// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shell/sidebar-footer', () => ({
  SidebarFooter: () => <div data-testid="sidebar-footer" />,
}));

const extensions = vi.hoisted(() => ({ items: [] as Array<Record<string, unknown>> }));

vi.mock('@/features/extensions/extension-provider', () => ({
  useUiExtensions: () => extensions.items,
}));

const sidebarTaskListRenderCount = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/components/shell/sidebar-task-list', () => ({
  SidebarTaskList: ({ scrollHeader }: { scrollHeader?: ReactNode }) => {
    sidebarTaskListRenderCount.count += 1;
    return (
      <div data-testid="sidebar-scroll-region">
        {scrollHeader}
        <div data-testid="session-list" />
      </div>
    );
  },
}));

import { SidebarNav } from '@/components/shell/sidebar';
import { MAX_VISIBLE_NAV_ITEMS, useNavOrderStore } from '@/stores/nav-order-store';

let container: HTMLDivElement;
let unmount: () => void;

afterEach(() => {
  act(unmount);
  container.remove();
  useNavOrderStore.getState().resetNav();
  localStorage.clear();
  extensions.items.length = 0;
  sidebarTaskListRenderCount.count = 0;
  vi.restoreAllMocks();
});

describe('sidebar scroll layout', () => {
  it('keeps new chat sticky while menu links and sessions share one scroll region', () => {
    container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    unmount = () => root.unmount();

    act(() => {
      root.render(<MemoryRouter><SidebarNav /></MemoryRouter>);
    });

    const scrollRegion = container.querySelector<HTMLElement>('[data-testid="sidebar-scroll-region"]');
    const newChat = scrollRegion?.querySelector<HTMLAnchorElement>('a[href="/chat/new"]');
    const menu = scrollRegion?.querySelector<HTMLElement>('nav[aria-label="Main"]');
    const inactiveMenuLink = [...(menu?.querySelectorAll<HTMLAnchorElement>('a') ?? [])]
      .find((link) => !link.hasAttribute('aria-current'));
    const sessionList = scrollRegion?.querySelector<HTMLElement>('[data-testid="session-list"]');

    expect(scrollRegion).not.toBeNull();
    expect(scrollRegion?.parentElement?.className).toContain('app-sidebar-scroll-fade');
    expect(newChat?.parentElement?.className).toContain('sticky');
    expect(newChat?.parentElement?.className).toContain('app-sidebar-sticky-surface');
    expect(newChat?.parentElement?.className).not.toContain('bg-surface-rail');
    expect(newChat?.parentElement?.className).not.toContain('border-b');
    expect(scrollRegion?.querySelector('.bg-edge-subtle')).toBeNull();
    expect(scrollRegion?.querySelector('[role="separator"] span')?.className).toContain('bg-transparent');
    expect(scrollRegion?.querySelector('[role="separator"]')?.getAttribute('aria-valuenow')).toBe('4');
    expect(menu?.querySelector('a[href="/assistant"]')).not.toBeNull();
    expect(menu?.querySelector('a[href="/work"]')).toBeNull();
    expect(menu?.querySelector('a[href="/tasks"]')).not.toBeNull();
    expect(menu?.querySelector('a[href="/notes"]')).not.toBeNull();
    expect(menu?.querySelector('a[href="/apps"]')).not.toBeNull();
    expect(menu?.querySelector('a[href="/capabilities/extensions"]')).not.toBeNull();
    expect(newChat?.className).toContain('leading-6');
    expect(newChat?.className).toContain('text-fg-muted');
    expect(newChat?.className).toContain('md:py-1.5');
    expect(inactiveMenuLink?.className).toContain('leading-6');
    expect(inactiveMenuLink?.className).toContain('text-fg-muted');
    expect(inactiveMenuLink?.className).toContain('md:py-1.5');
    expect(menu).not.toBeNull();
    expect(sessionList).not.toBeNull();
    const menuBeforeSessions = menu && sessionList
      ? menu.compareDocumentPosition(sessionList) & Node.DOCUMENT_POSITION_FOLLOWING
      : 0;
    expect(menuBeforeSessions).toBeTruthy();
    expect(container.querySelector('[data-testid="sidebar-footer"]')).not.toBeNull();
  });

  it('allows expanding the visible shortcut area up to MAX_VISIBLE_NAV_ITEMS with the keyboard', () => {
    for (let i = 0; i < 5; i += 1) {
      extensions.items.push({
        id: `extra-extension-${i}`,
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
    container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    unmount = () => root.unmount();

    act(() => {
      root.render(<MemoryRouter><SidebarNav /></MemoryRouter>);
    });

    const separator = container.querySelector<HTMLElement>('[role="separator"]')!;
    expect(container.querySelector('nav[aria-label="Main"] a[href="/extensions/extra-extension-0/main"]')).toBeNull();
    act(() => separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));

    expect(separator.getAttribute('aria-valuenow')).toBe(String(MAX_VISIBLE_NAV_ITEMS));
    expect(container.querySelector('nav[aria-label="Main"] a[href="/extensions/extra-extension-0/main"]')).not.toBeNull();
  });

  it('does not re-render SidebarTaskList or spam storage when dragging the top nav resize separator', () => {
    container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    unmount = () => root.unmount();

    act(() => {
      root.render(<MemoryRouter><SidebarNav /></MemoryRouter>);
    });

    expect(sidebarTaskListRenderCount.count).toBe(1);
    const separator = container.querySelector<HTMLElement>('[role="separator"]')!;
    separator.setPointerCapture = vi.fn();
    separator.hasPointerCapture = vi.fn(() => true);
    separator.releasePointerCapture = vi.fn();

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const storeNotifySpy = vi.fn();
    const unsubscribe = useNavOrderStore.subscribe(storeNotifySpy);

    const dispatchPointer = (type: string, clientY: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      act(() => {
        separator.dispatchEvent(event);
      });
    };

    try {
      dispatchPointer('pointerdown', 200);
      // Multiple sub-row pointer moves should not notify subscribers or write localStorage.
      dispatchPointer('pointermove', 196);
      dispatchPointer('pointermove', 192);
      dispatchPointer('pointermove', 188);
      expect(storeNotifySpy).toHaveBeenCalledTimes(0);
      expect(setItemSpy).toHaveBeenCalledTimes(0);

      // Crossing two rows updates visibleAppCount without re-rendering SidebarTaskList.
      dispatchPointer('pointermove', 160);
      dispatchPointer('pointermove', 158);
      dispatchPointer('pointermove', 120);
      dispatchPointer('pointerup', 120);

      expect(useNavOrderStore.getState().visibleAppCount).toBe(2);
      expect(separator.getAttribute('aria-valuenow')).toBe('2');
      expect(storeNotifySpy).toHaveBeenCalledTimes(2);
      expect(setItemSpy).toHaveBeenCalledTimes(2);
      expect(sidebarTaskListRenderCount.count).toBe(1);
    } finally {
      unsubscribe();
    }
  });
});
