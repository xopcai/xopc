// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MobilePrimaryNav } from '@/components/shell/mobile-primary-nav';
import { CapabilitiesSectionSwitcher } from '@/features/capabilities/capabilities-section-switcher';
import { LibrarySectionSwitcher } from '@/features/space/library-section-switcher';
import { TasksSectionSwitcher } from '@/features/tasks/tasks-section-switcher';
import {
  NAV_ROUTE_MEMORY_STORAGE_KEY,
  resolveRememberedRoute,
  routeMemoryKeysForPath,
  useNavRouteMemory,
  useNavRouteMemoryStore,
} from '@/stores/nav-route-memory-store';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

describe('nav-route-memory-store', () => {
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    window.sessionStorage.clear();
    useNavRouteMemoryStore.getState().reset();
  });

  afterEach(() => {
    useNavRouteMemoryStore.getState().reset();
    window.sessionStorage.clear();
  });

  it('maps paths into top-level and hub-section memory buckets', () => {
    expect(routeMemoryKeysForPath('/notes/note-1')).toEqual(['nav:space-library', 'library:notes']);
    expect(routeMemoryKeysForPath('/space')).toEqual(['nav:space-library', 'library:files']);
    expect(routeMemoryKeysForPath('/tasks/task-42')).toEqual(['nav:work-tasks', 'work:tasks']);
    expect(routeMemoryKeysForPath('/projects/p1/notes/n2')).toEqual(['nav:work-tasks', 'work:projects']);
    expect(routeMemoryKeysForPath('/tasks/automations')).toEqual(['nav:work-tasks', 'work:automations']);
    expect(routeMemoryKeysForPath('/tasks/calendar')).toEqual(['nav:work-tasks', 'work:calendar']);
    expect(routeMemoryKeysForPath('/apps/demo-app')).toEqual(['nav:apps-library']);
    expect(routeMemoryKeysForPath('/capabilities/agents/main')).toEqual(['nav:capabilities', 'capabilities:agents']);
    expect(routeMemoryKeysForPath('/user-model')).toEqual(['nav:me-overview']);
    expect(routeMemoryKeysForPath('/extensions/my-ext/panel/sub')).toEqual(['ext:my-ext:panel']);
    expect(routeMemoryKeysForPath('/open')).toEqual([]);
  });

  it('remembers last visited routes per bucket, persists to sessionStorage, and resets active tabs to root', () => {
    const { recordLocation } = useNavRouteMemoryStore.getState();
    recordLocation('/notes/note-9', '?tag=work');
    recordLocation('/projects/proj-1/overview');
    recordLocation('/capabilities/skills/review');
    recordLocation('/extensions/demo/main', '?chrome=compact'); // ignored popout

    const routes = useNavRouteMemoryStore.getState().routes;
    expect(routes['nav:space-library']).toBe('/notes/note-9?tag=work');
    expect(routes['library:notes']).toBe('/notes/note-9?tag=work');
    expect(routes['nav:work-tasks']).toBe('/projects/proj-1/overview');
    expect(routes['work:projects']).toBe('/projects/proj-1/overview');
    expect(routes['nav:capabilities']).toBe('/capabilities/skills/review');
    expect(routes['capabilities:skills']).toBe('/capabilities/skills/review');
    expect(routes['ext:demo:main']).toBeUndefined();

    // Inactive tabs restore cached destination; active tabs return root fallback.
    expect(resolveRememberedRoute(routes, 'nav:space-library', '/notes', false)).toBe('/notes/note-9?tag=work');
    expect(resolveRememberedRoute(routes, 'nav:space-library', '/notes', true)).toBe('/notes');
    expect(resolveRememberedRoute(routes, 'nav:work-tasks', '/tasks', false)).toBe('/projects/proj-1/overview');
    expect(resolveRememberedRoute(routes, 'nav:work-tasks', '/tasks', true)).toBe('/tasks');

    const persisted = JSON.parse(window.sessionStorage.getItem(NAV_ROUTE_MEMORY_STORAGE_KEY) ?? '{}');
    expect(persisted['nav:space-library']).toBe('/notes/note-9?tag=work');
  });

  it('restores last note and hub sub-pages when navigating across top-level tabs and section switchers', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    function Harness() {
      useNavRouteMemory();
      const location = useLocation();
      return (
        <div>
          <output data-location="">{`${location.pathname}${location.search}`}</output>
          <Routes>
            <Route path="/notes/*" element={<LibrarySectionSwitcher active="notes" />} />
            <Route path="/space" element={<LibrarySectionSwitcher active="files" />} />
            <Route path="/tasks/*" element={<TasksSectionSwitcher active="tasks" />} />
            <Route path="/projects/*" element={<TasksSectionSwitcher active="projects" />} />
            <Route path="/capabilities/skills/*" element={<CapabilitiesSectionSwitcher active="skills" />} />
            <Route path="/capabilities/agents/*" element={<CapabilitiesSectionSwitcher active="agents" />} />
          </Routes>
          <MobilePrimaryNav />
        </div>
      );
    }

    try {
      act(() => {
        root.render(
          <MemoryRouter initialEntries={['/notes/note-abc?tag=pinned']}>
            <Harness />
          </MemoryRouter>,
        );
      });
      expect(container.querySelector('output[data-location]')?.textContent).toBe('/notes/note-abc?tag=pinned');

      // Switch to Work via MobilePrimaryNav.
      const workLink = container.querySelector<HTMLAnchorElement>('nav[data-mobile-primary-nav] a[href="/tasks"]');
      expect(workLink).not.toBeNull();
      act(() => {
        workLink!.click();
      });
      expect(container.querySelector('output[data-location]')?.textContent).toBe('/tasks');

      // Switch back to Library -> should restore /notes/note-abc?tag=pinned.
      const libraryLink = container.querySelector<HTMLAnchorElement>(
        'nav[data-mobile-primary-nav] a[href="/notes/note-abc?tag=pinned"]',
      );
      expect(libraryLink).not.toBeNull();
      act(() => {
        libraryLink!.click();
      });
      expect(container.querySelector('output[data-location]')?.textContent).toBe('/notes/note-abc?tag=pinned');

      // Inside Library, switch to Files (/space) and back to Notes -> restores /notes/note-abc?tag=pinned.
      const filesTab = container.querySelector<HTMLAnchorElement>('a[href="/space"]');
      expect(filesTab).not.toBeNull();
      act(() => {
        filesTab!.click();
      });
      expect(container.querySelector('output[data-location]')?.textContent).toBe('/space');

      const notesTab = container.querySelector<HTMLAnchorElement>('a[href="/notes/note-abc?tag=pinned"]');
      expect(notesTab).not.toBeNull();
      act(() => {
        notesTab!.click();
      });
      expect(container.querySelector('output[data-location]')?.textContent).toBe('/notes/note-abc?tag=pinned');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});
