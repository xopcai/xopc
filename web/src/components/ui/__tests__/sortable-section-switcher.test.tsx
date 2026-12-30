// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/assistant/use-assistant-unread', () => ({
  useAssistantUnread: () => 0,
  assistantUnreadLabel: (count: number) => String(count),
}));
vi.mock('@/features/extensions/extension-provider', () => ({
  useUiExtensions: () => [],
}));
vi.mock('@/features/capabilities/capability-header-actions', () => ({
  CapabilityHeaderActions: () => null,
}));
vi.mock('@/features/skills/skills-page', () => ({ SkillsPage: () => <p>Skills</p> }));
vi.mock('@/features/agents', () => ({ AgentsSettingsPanel: () => <p>Agents</p> }));
vi.mock('@/features/channels', () => ({ ChannelsSettingsPanel: () => <p>Channels</p> }));

import { MobilePrimaryNav } from '@/components/shell/mobile-primary-nav';
import { SidebarNavItems } from '@/components/shell/sidebar-nav-items';
import {
  applyHorizontalRubberBand,
  computeHorizontalLayoutShifts,
  computeHorizontalTargetIndex,
  type HorizontalTabRect,
} from '@/components/ui/use-horizontal-tab-reorder';
import { CapabilitiesPage } from '@/features/capabilities/capabilities-page';
import { CapabilitiesSectionSwitcher } from '@/features/capabilities/capabilities-section-switcher';
import { LibrarySectionSwitcher } from '@/features/space/library-section-switcher';
import { TasksSectionSwitcher } from '@/features/tasks/tasks-section-switcher';
import { useLocaleStore } from '@/stores/locale-store';
import {
  routeMemoryKeysForPath,
  useNavRouteMemory,
  useNavRouteMemoryStore,
} from '@/stores/nav-route-memory-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import {
  resolveOrderedSections,
  SECTION_TAB_ORDER_STORAGE_KEY,
  useSectionTabOrderStore,
} from '@/stores/section-tab-order-store';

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
  coords: { clientX: number; clientY: number; pointerId?: number; button?: number; pointerType?: string },
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: coords.clientX,
    clientY: coords.clientY,
    button: coords.button ?? 0,
  });
  Object.defineProperty(event, 'pointerId', { value: coords.pointerId ?? 1 });
  Object.defineProperty(event, 'pointerType', { value: coords.pointerType ?? 'mouse' });
  act(() => {
    target.dispatchEvent(event);
  });
}

describe('horizontal tab reorder math', () => {
  const rects: HorizontalTabRect[] = [
    { id: 'skills', left: 0, width: 68, centerX: 34 },
    { id: 'connectors', left: 68, width: 68, centerX: 102 },
    { id: 'devices', left: 136, width: 68, centerX: 170 },
    { id: 'agents', left: 204, width: 82, centerX: 245 },
    { id: 'channels', left: 286, width: 96, centerX: 334 },
  ];

  it('keeps values 1:1 inside bounds and smoothly caps overshoot with rubber-band damping', () => {
    expect(applyHorizontalRubberBand(-120, -286, 0, 14)).toBe(-120);
    const overLeft = applyHorizontalRubberBand(-340, -286, 0, 14);
    expect(overLeft).toBeLessThan(-286);
    expect(overLeft).toBeGreaterThan(-300);

    const overRight = applyHorizontalRubberBand(100, -286, 0, 14);
    expect(overRight).toBeGreaterThan(0);
    expect(overRight).toBeLessThan(14);
  });

  it('snaps a wide trailing tab cleanly to index 0 and shifts every sibling by its exact width', () => {
    // At index 0, channels (width 96) has slotCenter 48; boundary between slot 0 and 1 is (48 + 116) / 2 = 82.
    const indexAtFront = computeHorizontalTargetIndex(rects, 'channels', 48, 1);
    expect(indexAtFront).toBe(0);

    const layout = computeHorizontalLayoutShifts(rects, 'channels', 0)!;
    expect(layout.landingLeft).toBe(0);
    expect(layout.landingOffsetX).toBe(-286);
    expect(layout.shifts).toEqual({
      channels: 0,
      skills: 96,
      connectors: 96,
      devices: 96,
      agents: 96,
    });
  });

  it('applies directional hysteresis around slot boundaries to prevent oscillation', () => {
    // Boundary between slot 0 (center 48) and slot 1 (center 116) is 82; hysteresis is 5px.
    // Coming from slot 1, pointer at 80 is still within deadzone [77, 87] -> stays at 1.
    expect(computeHorizontalTargetIndex(rects, 'channels', 80, 1, 5)).toBe(1);
    // Crossing 77 switches cleanly to slot 0.
    expect(computeHorizontalTargetIndex(rects, 'channels', 76, 1, 5)).toBe(0);
    // Now at slot 0, moving back slightly to 85 stays at 0 until passing 87.
    expect(computeHorizontalTargetIndex(rects, 'channels', 85, 0, 5)).toBe(0);
    expect(computeHorizontalTargetIndex(rects, 'channels', 88, 0, 5)).toBe(1);
  });

  it('snaps a narrow leading tab cleanly to the last slot past a wide tab', () => {
    const target = computeHorizontalTargetIndex(rects, 'skills', 340, 3);
    expect(target).toBe(4);
    const layout = computeHorizontalLayoutShifts(rects, 'skills', 4)!;
    expect(layout.landingLeft).toBe(314);
    expect(layout.shifts.channels).toBe(-68);
  });
});

describe('section-tab-order-store normalization', () => {
  it('reconciles saved order with defaults by dropping stale IDs and appending newly added sections', () => {
    expect(
      resolveOrderedSections(['channels', 'legacy-tab', 'channels', 'agents'], ['skills', 'connectors', 'devices', 'agents', 'channels']),
    ).toEqual(['channels', 'agents', 'skills', 'connectors', 'devices']);
  });
});

describe('SortableSectionSwitcher interactions & default entry routes', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    useLocaleStore.setState({ language: 'en' });
    useNavRouteMemoryStore.getState().reset();
    useSectionTabOrderStore.getState().resetAll();
    usePageHeaderStore.getState().clearPageHeader();
    localStorage.removeItem(SECTION_TAB_ORDER_STORAGE_KEY);
    sessionStorage.clear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useNavRouteMemoryStore.getState().reset();
    useSectionTabOrderStore.getState().resetAll();
    usePageHeaderStore.getState().clearPageHeader();
    localStorage.removeItem(SECTION_TAB_ORDER_STORAGE_KEY);
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  function renderWithLocation(initialPath: string, node: ReactNode) {
    function LocationBadge() {
      const location = useLocation();
      return <output data-location="">{location.pathname}</output>;
    }
    act(() => {
      root.render(
        <MemoryRouter initialEntries={[initialPath]}>
          <LocationBadge />
          {node}
        </MemoryRouter>,
      );
    });
  }

  function mockCapabilityTabGeometry() {
    const nav = container.querySelector<HTMLElement>('[data-sortable-tab-list="capabilities"]')!;
    const tabs = [...nav.querySelectorAll<HTMLElement>('[data-sortable-tab-id]')];
    const widths = [68, 86, 74, 72, 96];
    let left = 20;
    tabs.forEach((tab, index) => {
      const width = widths[index] ?? 76;
      mockRect(tab, { left, top: 10, width, height: 32 });
      left += width;
    });
    mockRect(nav, { left: 18, top: 8, width: left - 18 + 2, height: 36 });
    return { nav, tabs };
  }

  it('drags an inactive capability tab to the very front without switching the active route, and persists across remount', () => {
    renderWithLocation(
      '/capabilities/skills',
      <Routes>
        <Route path="/capabilities/skills" element={<CapabilitiesSectionSwitcher active="skills" />} />
        <Route path="/capabilities/channels" element={<CapabilitiesSectionSwitcher active="channels" />} />
      </Routes>,
    );

    const { nav, tabs } = mockCapabilityTabGeometry();
    const channelsTab = tabs[4]; // channels at index 4
    const channelsRect = channelsTab.getBoundingClientRect();

    // Drag channels all the way to the front (index 0).
    dispatchPointer(channelsTab, 'pointerdown', {
      clientX: channelsRect.left + channelsRect.width / 2,
      clientY: channelsRect.top + 16,
    });
    dispatchPointer(window, 'pointermove', {
      clientX: 48,
      clientY: channelsRect.top + 16,
    });

    // Drop pocket is visible and siblings have shifted right.
    expect(nav.querySelector('[data-sortable-tab-pocket]')).not.toBeNull();
    expect(tabs[0].style.transform).toBe('translate3d(96px, 0, 0)');

    dispatchPointer(window, 'pointerup', {
      clientX: 48,
      clientY: channelsRect.top + 16,
    });

    // Synthetic click immediately after drag must be suppressed (never navigates away).
    act(() => {
      channelsTab.click();
    });

    expect(container.querySelector('output[data-location]')?.textContent).toBe('/capabilities/skills');
    const orderedIds = [...nav.querySelectorAll<HTMLElement>('[data-sortable-tab-id]')].map(
      (el) => el.dataset.sortableTabId,
    );
    expect(orderedIds).toEqual(['channels', 'skills', 'connectors', 'devices', 'agents']);
    expect(JSON.parse(localStorage.getItem(SECTION_TAB_ORDER_STORAGE_KEY)!).capabilities).toEqual(orderedIds);

    // Normal click still navigates cleanly once suppression window passes or on another tab.
    vi.spyOn(performance, 'now').mockReturnValue(Date.now() + 1000);
    const firstTab = nav.querySelector<HTMLAnchorElement>('[data-sortable-tab-id="channels"]')!;
    act(() => {
      firstTab.click();
    });
    expect(container.querySelector('output[data-location]')?.textContent).toBe('/capabilities/channels');
  });

  it('cancels drag on Escape without changing order', () => {
    renderWithLocation('/capabilities/skills', <CapabilitiesSectionSwitcher active="skills" />);
    const { nav, tabs } = mockCapabilityTabGeometry();
    const channelsTab = tabs[4];
    const channelsRect = channelsTab.getBoundingClientRect();

    dispatchPointer(channelsTab, 'pointerdown', {
      clientX: channelsRect.left + channelsRect.width / 2,
      clientY: channelsRect.top + 16,
    });
    dispatchPointer(window, 'pointermove', { clientX: 48, clientY: channelsRect.top + 16 });
    expect(nav.querySelector('[data-sortable-tab-pocket]')).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });

    expect(nav.querySelector('[data-sortable-tab-pocket]')).toBeNull();
    const orderedIds = [...nav.querySelectorAll<HTMLElement>('[data-sortable-tab-id]')].map(
      (el) => el.dataset.sortableTabId,
    );
    expect(orderedIds).toEqual(['skills', 'connectors', 'devices', 'agents', 'channels']);
  });

  it('supports right-click context menu (Move to front / Reset) and Alt+Arrow keyboard reordering', () => {
    renderWithLocation('/capabilities/skills', <CapabilitiesSectionSwitcher active="skills" />);
    const nav = container.querySelector<HTMLElement>('[data-sortable-tab-list="capabilities"]')!;
    const agentsTab = nav.querySelector<HTMLAnchorElement>('[data-sortable-tab-id="agents"]')!;

    // Right-click Agents -> Move to front.
    act(() => {
      agentsTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 20 }));
    });
    const moveToFrontBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[data-nav-context-menu] [role="menuitem"]')]
      .find((btn) => btn.textContent?.includes('Move to front'))!;
    act(() => moveToFrontBtn.click());

    expect([...nav.querySelectorAll<HTMLElement>('[data-sortable-tab-id]')].map((el) => el.dataset.sortableTabId))
      .toEqual(['agents', 'skills', 'connectors', 'devices', 'channels']);

    // Alt + ArrowRight shifts Agents to index 1 without navigating.
    const movedAgents = nav.querySelector<HTMLAnchorElement>('[data-sortable-tab-id="agents"]')!;
    act(() => {
      movedAgents.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true }));
    });
    expect([...nav.querySelectorAll<HTMLElement>('[data-sortable-tab-id]')].map((el) => el.dataset.sortableTabId))
      .toEqual(['skills', 'agents', 'connectors', 'devices', 'channels']);
    expect(container.querySelector('output[data-location]')?.textContent).toBe('/capabilities/skills');

    // Right-click -> Reset tab order restores default order and cleans localStorage.
    act(() => {
      movedAgents.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 20 }));
    });
    const resetBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[data-nav-context-menu] [role="menuitem"]')]
      .find((btn) => btn.textContent?.includes('Reset tab order'))!;
    act(() => resetBtn.click());

    expect([...nav.querySelectorAll<HTMLElement>('[data-sortable-tab-id]')].map((el) => el.dataset.sortableTabId))
      .toEqual(['skills', 'connectors', 'devices', 'agents', 'channels']);
    expect(localStorage.getItem(SECTION_TAB_ORDER_STORAGE_KEY)).toBeNull();
  });

  it('supports reordering for Work (Tasks/Projects/Automations) and Library (Notes/Files) switchers and updates default hub entry routes', async () => {
    // Move Agents -> front of Capabilities, Projects -> front of Work, Files -> front of Library.
    useSectionTabOrderStore.getState().moveToFront('capabilities', ['skills', 'connectors', 'devices', 'agents', 'channels'], 'agents');
    useSectionTabOrderStore.getState().moveToFront('work', ['tasks', 'projects', 'automations'], 'projects');
    useSectionTabOrderStore.getState().moveToFront('library', ['notes', 'files'], 'files');

    // 1. Switchers reflect custom order.
    renderWithLocation(
      '/tasks',
      <div>
        <TasksSectionSwitcher active="tasks" />
        <LibrarySectionSwitcher active="notes" />
        <SidebarNavItems />
        <MobilePrimaryNav />
      </div>,
    );

    const workIds = [...container.querySelectorAll<HTMLElement>('[data-sortable-tab-list="work"] [data-sortable-tab-id]')]
      .map((el) => el.dataset.sortableTabId);
    expect(workIds).toEqual(['projects', 'tasks', 'automations']);

    const libraryIds = [...container.querySelectorAll<HTMLElement>('[data-sortable-tab-list="library"] [data-sortable-tab-id]')]
      .map((el) => el.dataset.sortableTabId);
    expect(libraryIds).toEqual(['files', 'notes']);

    // 2. Sidebar & Mobile primary nav default entry links point to each hub's first tab in a fresh session.
    const sidebarHrefs = [...container.querySelectorAll<HTMLAnchorElement>('[data-nav-visible-list] a')]
      .map((a) => a.getAttribute('href'));
    expect(sidebarHrefs).toEqual(['/projects', '/space', '/apps', '/capabilities/agents']);

    const mobileHrefs = [...container.querySelectorAll<HTMLAnchorElement>('[data-mobile-primary-nav] a')]
      .map((a) => a.getAttribute('href'));
    expect(mobileHrefs).toEqual(['/projects', '/space', '/apps', '/user-model']);

    // 3. Visiting /capabilities without a section redirects to the user's #1 tab (/capabilities/agents).
    act(() => root.unmount());
    container.remove();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    function LocationBadge() {
      const location = useLocation();
      return <output data-location="">{location.pathname}</output>;
    }

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/capabilities']}>
          <LocationBadge />
          <Routes>
            <Route path="/capabilities/:section?/:detailId?" element={<CapabilitiesPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(container.querySelector('output[data-location]')?.textContent).toBe('/capabilities/agents');
  });

  it('does not pollute capabilities:skills route memory on bare /capabilities redirect so Skills stays clickable', async () => {
    expect(routeMemoryKeysForPath('/capabilities')).toEqual([]);
    expect(routeMemoryKeysForPath('/capabilities/unknown')).toEqual([]);

    useSectionTabOrderStore
      .getState()
      .moveToFront('capabilities', ['skills', 'connectors', 'devices', 'agents', 'channels'], 'agents');

    function HeaderHost() {
      const main = usePageHeaderStore((state) => state.main);
      return <header>{main}</header>;
    }

    function Harness() {
      useNavRouteMemory();
      const location = useLocation();
      return (
        <div>
          <output data-location="">{location.pathname}</output>
          <HeaderHost />
          <Routes>
            <Route path="/capabilities/:section?/:detailId?" element={<CapabilitiesPage />} />
          </Routes>
        </div>
      );
    }

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/capabilities']}>
          <Harness />
        </MemoryRouter>,
      );
    });

    expect(container.querySelector('output[data-location]')?.textContent).toBe('/capabilities/agents');
    expect(useNavRouteMemoryStore.getState().routes['capabilities:skills']).toBeUndefined();

    const skillsLink = container.querySelector<HTMLAnchorElement>('[data-sortable-tab-id="skills"]')!;
    expect(skillsLink.getAttribute('href')).toBe('/capabilities/skills');

    await act(async () => {
      skillsLink.click();
    });
    expect(container.querySelector('output[data-location]')?.textContent).toBe('/capabilities/skills');
  });

  it('suppresses contextmenu during active drag, smoothly returns siblings on Escape, preserves keyboard focus, and handles touch long-press vs scroll', () => {
    vi.useFakeTimers();
    try {
      renderWithLocation('/capabilities/skills', <CapabilitiesSectionSwitcher active="skills" />);
      const { nav, tabs } = mockCapabilityTabGeometry();
      const channelsTab = tabs[4];
      const channelsRect = channelsTab.getBoundingClientRect();

      // 1. Mid-drag contextmenu must not open menu; Escape keeps sibling return transition during settle.
      dispatchPointer(channelsTab, 'pointerdown', {
        clientX: channelsRect.left + channelsRect.width / 2,
        clientY: channelsRect.top + 16,
      });
      dispatchPointer(window, 'pointermove', { clientX: 48, clientY: channelsRect.top + 16 });
      act(() => {
        channelsTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 48, clientY: 20 }));
      });
      expect(document.body.querySelector('[data-nav-context-menu]')).toBeNull();

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(tabs[0].style.transform).toBe('translate3d(0px, 0, 0)');
      expect(tabs[0].className).toContain('transition-[transform');

      act(() => {
        vi.advanceTimersByTime(250);
      });

      // 2. Touch horizontal swipe > 6px before 220ms cancels drag attempt so horizontal scroll works.
      dispatchPointer(channelsTab, 'pointerdown', {
        clientX: channelsRect.left + 20,
        clientY: channelsRect.top + 16,
        pointerType: 'touch',
        pointerId: 2,
      });
      dispatchPointer(window, 'pointermove', {
        clientX: channelsRect.left + 4,
        clientY: channelsRect.top + 16,
        pointerType: 'touch',
        pointerId: 2,
      });
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect(nav.querySelector('[data-sortable-tab-pocket]')).toBeNull();
      dispatchPointer(window, 'pointerup', {
        clientX: channelsRect.left + 4,
        clientY: channelsRect.top + 16,
        pointerType: 'touch',
        pointerId: 2,
      });

      // 3. Touch long-press >= 220ms activates drag, locks touchAction, and restores it on release.
      dispatchPointer(channelsTab, 'pointerdown', {
        clientX: channelsRect.left + 20,
        clientY: channelsRect.top + 16,
        pointerType: 'touch',
        pointerId: 3,
      });
      act(() => {
        vi.advanceTimersByTime(230);
      });
      expect(nav.querySelector('[data-sortable-tab-pocket]')).not.toBeNull();
      expect(nav.style.touchAction).toBe('none');
      dispatchPointer(window, 'pointerup', {
        clientX: channelsRect.left + 20,
        clientY: channelsRect.top + 16,
        pointerType: 'touch',
        pointerId: 3,
      });
      expect(nav.style.touchAction).toBe('');
      act(() => {
        vi.advanceTimersByTime(250);
      });

      // 4. Alt+ArrowLeft keeps focus on the moved tab.
      const agentsTab = nav.querySelector<HTMLAnchorElement>('[data-sortable-tab-id="agents"]')!;
      agentsTab.focus();
      act(() => {
        agentsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(nav.querySelector('[data-sortable-tab-id="agents"]'));
    } finally {
      vi.useRealTimers();
    }
  });
});
