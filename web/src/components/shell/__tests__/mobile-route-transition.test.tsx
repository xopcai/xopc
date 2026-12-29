// @vitest-environment jsdom

import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mediaState = vi.hoisted(() => ({ mobile: true }));

vi.mock('@/lib/use-media-query', () => ({
  useMediaQuery: () => mediaState.mobile,
}));

import {
  MobileRouteTransition,
  resolveMobileRouteDepth,
} from '@/components/shell/mobile-route-transition';
import { clearHistoryTraversal, markHistoryTraversal } from '@/lib/ios-history-traversal';

describe('MobileRouteTransition', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mediaState.mobile = true;
    clearHistoryTraversal();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    clearHistoryTraversal();
    vi.restoreAllMocks();
  });

  it('classifies top-level hubs as depth 0 and detail routes as deeper levels', () => {
    expect(resolveMobileRouteDepth('/assistant')).toBe(0);
    expect(resolveMobileRouteDepth('/tasks')).toBe(0);
    expect(resolveMobileRouteDepth('/tasks/automations')).toBe(0);
    expect(resolveMobileRouteDepth('/chat')).toBe(0);
    expect(resolveMobileRouteDepth('/chat/session-123')).toBe(1);
    expect(resolveMobileRouteDepth('/projects/p1')).toBe(1);
    expect(resolveMobileRouteDepth('/projects/p1/tasks/t1')).toBe(2);
  });

  it('keeps tab switches instant, slides on push/pop, and suppresses animation during iOS traversal', () => {
    const render = (pathname: string, transitionKey: string) => {
      act(() => {
        root.render(
          <MobileRouteTransition pathname={pathname} transitionKey={transitionKey} className="page-enter">
            <div>{pathname}</div>
          </MobileRouteTransition>,
        );
      });
    };

    const node = () => container.querySelector<HTMLElement>('[data-mobile-route-depth]')!;

    // Initial top-level tab — mobile strips CSS page-enter to prevent opacity-0 tab flashes
    render('/tasks', 'work');
    const initialWrapper = node();
    expect(initialWrapper.getAttribute('data-mobile-route-direction')).toBe('0');
    expect(initialWrapper.classList.contains('page-enter')).toBe(false);

    // Sibling top-level tab switch -> instant (direction 0), reuses same wrapper DOM node without remount flash
    render('/notes', 'library');
    expect(node()).toBe(initialWrapper);
    expect(node().getAttribute('data-mobile-route-direction')).toBe('0');
    expect(node().classList.contains('page-enter')).toBe(false);

    // Push into detail -> direction 1, strips CSS page-enter to avoid double animation
    render('/chat/abc', 'chat');
    expect(node().getAttribute('data-mobile-route-depth')).toBe('1');
    expect(node().getAttribute('data-mobile-route-direction')).toBe('1');
    expect(node().classList.contains('page-enter')).toBe(false);

    // Pop back to top-level -> direction -1
    render('/notes', 'library');
    expect(node().getAttribute('data-mobile-route-direction')).toBe('-1');

    // Push again, then simulate iOS native edge-swipe traversal before pop -> instant (direction 0)
    render('/projects/p1', 'work');
    expect(node().getAttribute('data-mobile-route-direction')).toBe('1');

    markHistoryTraversal(Date.now());
    render('/projects', 'work');
    expect(node().getAttribute('data-mobile-route-direction')).toBe('0');
  });

  it('keeps CSS page-enter and transitionKey remounting intact on desktop viewports', () => {
    mediaState.mobile = false;
    const render = (pathname: string, transitionKey: string) => {
      act(() => {
        root.render(
          <MobileRouteTransition pathname={pathname} transitionKey={transitionKey} className="page-enter">
            <div>{pathname}</div>
          </MobileRouteTransition>,
        );
      });
    };

    const node = () => container.querySelector<HTMLElement>('[data-mobile-route-depth]')!;
    render('/tasks', 'work');
    const workNode = node();
    expect(workNode.classList.contains('page-enter')).toBe(true);

    render('/notes', 'library');
    expect(node()).not.toBe(workNode);
    expect(node().classList.contains('page-enter')).toBe(true);
  });

  it('preserves mounted children across intra-domain depth and sibling detail changes', () => {
    let mountCount = 0;
    function CountingProbe({ label }: { label: string }) {
      useEffect(() => {
        mountCount += 1;
      }, []);
      return <div data-testid="counting-probe">{label}</div>;
    }

    const render = (pathname: string, transitionKey: string) => {
      act(() => {
        root.render(
          <MobileRouteTransition pathname={pathname} transitionKey={transitionKey}>
            <CountingProbe label={pathname} />
          </MobileRouteTransition>,
        );
      });
    };

    render('/projects', 'work');
    expect(mountCount).toBe(1);

    render('/projects/p1', 'work');
    render('/projects/p1/tasks', 'work');
    render('/projects/p1/notes', 'work');
    expect(mountCount).toBe(1);
  });

  it('freezes outgoing route context with FrozenRouter during push so the exiting view never flashes to the new route', () => {
    let nav: ReturnType<typeof useNavigate> | null = null;

    function Shell() {
      const { pathname } = useLocation();
      nav = useNavigate();
      return (
        <MobileRouteTransition pathname={pathname} transitionKey={pathname}>
          <Outlet />
        </MobileRouteTransition>
      );
    }

    function HubPage() {
      const { pathname } = useLocation();
      return <div data-testid="hub-page">HUB:{pathname}</div>;
    }

    function DetailPage() {
      const { pathname } = useLocation();
      return <div data-testid="detail-page">DETAIL:{pathname}</div>;
    }

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/projects']}>
          <Routes>
            <Route element={<Shell />}>
              <Route path="/projects" element={<HubPage />} />
              <Route path="/projects/:id" element={<DetailPage />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(container.querySelector('[data-testid="hub-page"]')?.textContent).toBe('HUB:/projects');

    // Push into detail route -> frozen layer keeps HUB:/projects while live layer renders DETAIL:/projects/p1.
    act(() => {
      nav!('/projects/p1');
    });

    const frozenLayer = container.querySelector('[data-mobile-route-frozen="true"]');
    expect(frozenLayer).not.toBeNull();
    expect(frozenLayer?.textContent).toBe('HUB:/projects');

    const activeLayer = container.querySelector('[data-mobile-route-depth="1"]');
    expect(activeLayer?.textContent).toBe('DETAIL:/projects/p1');
  });
});
