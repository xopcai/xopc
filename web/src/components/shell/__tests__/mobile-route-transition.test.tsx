// @vitest-environment jsdom

import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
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

    // Initial top-level tab
    render('/tasks', 'work');
    expect(node().getAttribute('data-mobile-route-direction')).toBe('0');

    // Sibling top-level tab switch -> instant (direction 0)
    render('/notes', 'library');
    expect(node().getAttribute('data-mobile-route-direction')).toBe('0');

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
});
