// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import type { SessionMetadata } from '@/features/sessions/session.types';

import { SidebarSessionRows } from '../sidebar-task-list/sidebar-session-rows';

it('windows large lists with a shared observer and keeps interactive batches mounted', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const observe = vi.fn();
  const unobserve = vi.fn();
  const disconnect = vi.fn();
  let update!: (entries: Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>[]) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: typeof update) { update = cb; }
    observe = observe;
    unobserve = unobserve;
    disconnect = disconnect;
  });
  const container = document.createElement('div');
  container.className = 'app-sidebar-nav-scroll';
  document.body.append(container);
  const root = createRoot(container);
  try {
    const sessions = Array.from({ length: 120 }, (_, index) => ({
      key: String(index), projectId: index < 12 ? 'project' : undefined,
    }) as SessionMetadata);
    await act(async () => root.render(
      <SidebarSessionRows sessions={sessions} projectNames={new Map([['project', 'Project']])}>
        {row => <button key={row.key}>{row.key}</button>}
      </SidebarSessionRows>,
    ));
    expect(observe).toHaveBeenCalledTimes(10);
    expect(container.querySelectorAll('button')).toHaveLength(48);
    const batches = [...container.querySelectorAll<HTMLElement>('[data-sidebar-window]')];
    const leave = () => update(batches.map((target, i) => ({ target, isIntersecting: i === 9 })));
    batches[0].querySelector('button')!.focus();
    batches[1].firstElementChild!.setAttribute('aria-expanded', 'true');
    batches[2].firstElementChild!.setAttribute('data-sidebar-dragging', 'true');
    await act(async () => leave());
    expect(batches[0].contains(document.activeElement)).toBe(true);
    expect(batches[1].children.length).toBe(12);
    expect(batches[2].children.length).toBe(12);
    expect(batches[3].style.height).toBe('23.875rem');
    expect(batches[9].lastElementChild?.textContent).toBe('119');
    batches[0].querySelector('button')!.blur();
    await act(async () => leave());
    expect(batches[0].style.height).toBe('32.875rem');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
  expect(disconnect).toHaveBeenCalledOnce();
  expect(unobserve).toHaveBeenCalledTimes(10);
});
