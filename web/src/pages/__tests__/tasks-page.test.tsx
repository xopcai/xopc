// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { expect, it, vi } from 'vitest';

import { fetchJson } from '@/lib/fetch';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { TasksPage } from '../tasks-page';

vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
vi.mock('@/features/projects/api', () => ({ fetchProjects: async () => ({ items: [] }) }));
vi.mock('@/stores/locale-store', () => ({
  useLocaleStore: (select: (state: { language: string }) => unknown) => select({ language: 'en' }),
}));

it('loads the first and subsequent task pages through the strict read contract', async () => {
  const requests: unknown[] = [];
  const items = Array.from({ length: 101 }, (_, index) => ({
    task: {
      id: `task-${index}`, title: `Task #${index}`, status: 'queued', priority: 'normal',
      source: 'api', version: 1, latestContractVersion: 1, createdAt: 1, updatedAt: 1,
    },
    status: 'queued',
    attention: [],
    presentation: { status: 'queued' },
  }));
  vi.mocked(fetchJson).mockImplementation(async (url) => {
    const parsed = new URL(String(url), 'http://localhost');
    const limit = Number(parsed.searchParams.get('limit') ?? 50);
    const offset = Number(parsed.searchParams.get('offset') ?? 0);
    requests.push({ limit, offset });
    return { ok: true, items: items.slice(offset, offset + limit), total: items.length };
  });

  let onIntersect: IntersectionObserverCallback | null = null;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { onIntersect = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <MemoryRouter><TasksPage /></MemoryRouter>
      </SWRConfig>,
    ));
    await vi.waitFor(() => expect(container.textContent).toContain('Task #99'));
    expect(requests).toContainEqual({ limit: 100, offset: 0 });
    expect(container.textContent).not.toContain('Task #100');
    expect(container.textContent).not.toContain('Load more');

    await act(async () => {
      onIntersect?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    await vi.waitFor(() => expect(container.textContent).toContain('Task #100'));
    expect(requests).toContainEqual({ limit: 100, offset: 100 });
    expect(container.textContent).not.toContain('Load more');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it('registers its title and create action in the primary page header instead of the page body', async () => {
  vi.mocked(fetchJson).mockImplementation(async () => ({ ok: true, items: [], total: 0 }));

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  usePageHeaderStore.getState().clearPageHeader();
  const container = document.body.appendChild(document.createElement('div'));
  const headerContainer = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const headerRoot = createRoot(headerContainer);
  try {
    await act(async () => root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <MemoryRouter><TasksPage /></MemoryRouter>
      </SWRConfig>,
    ));

    expect(container.querySelector('h1')).toBeNull();
    const headerState = usePageHeaderStore.getState();
    expect(headerState.main).not.toBeNull();
    expect(headerState.end).not.toBeNull();

    await act(async () => headerRoot.render(<MemoryRouter>{headerState.main}{headerState.end}</MemoryRouter>));
    expect(headerContainer.querySelector('h1')?.textContent).toBe('Tasks');
    expect(headerContainer.textContent).toContain('New task');
  } finally {
    await act(async () => {
      headerRoot.unmount();
      root.unmount();
    });
    expect(usePageHeaderStore.getState().main).toBeNull();
    expect(usePageHeaderStore.getState().end).toBeNull();
    headerContainer.remove();
    container.remove();
    vi.unstubAllGlobals();
  }
});

it('groups open tasks by status with collapsible sections and flattens single-status tabs', async () => {
  const now = Date.now();
  const items = [
    {
      task: {
        id: 'task-attn', title: 'Review deployment checklist', status: 'waiting_user', priority: 'high',
        source: 'api', version: 1, latestContractVersion: 1, createdAt: now, updatedAt: now,
      },
      status: 'waiting_user',
      attention: [],
      presentation: { status: 'waiting_user', reason: 'Waiting for confirmation' },
    },
    {
      task: {
        id: 'task-queued', title: 'Prepare weekly digest', status: 'queued', priority: 'normal',
        source: 'api', version: 1, latestContractVersion: 1, createdAt: now, updatedAt: now,
      },
      status: 'queued',
      attention: [],
      presentation: { status: 'queued' },
    },
  ];
  vi.mocked(fetchJson).mockImplementation(async () => ({ ok: true, items, total: items.length }));

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <MemoryRouter><TasksPage /></MemoryRouter>
      </SWRConfig>,
    ));
    await vi.waitFor(() => expect(container.textContent).toContain('Review deployment checklist'));
    expect(container.textContent).toContain('Prepare weekly digest');

    const groupToggles = [...container.querySelectorAll<HTMLButtonElement>('section button[aria-expanded]')];
    expect(groupToggles.map((button) => button.textContent)).toEqual(['Needs attention1', 'In progress1']);

    await act(async () => groupToggles[0].click());
    expect(groupToggles[0].getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Review deployment checklist');
    expect(container.textContent).toContain('Prepare weekly digest');

    const needsTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((tab) => tab.textContent?.includes('Needs attention'))!;
    await act(async () => needsTab.click());
    expect(container.querySelectorAll('section button[aria-expanded]')).toHaveLength(0);
    expect(container.textContent).toContain('Review deployment checklist');
    expect(container.textContent).not.toContain('Prepare weekly digest');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
