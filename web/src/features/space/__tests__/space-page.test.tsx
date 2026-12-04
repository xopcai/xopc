// @vitest-environment jsdom

import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { expect, it, vi } from 'vitest';
import { SPACE_WORKBOOK_MIME, type SpaceDetail } from '@xopcai/gateway-contract';

import { PrimaryAppHeader } from '@/components/shell/primary-app-header';
import { useLocaleStore } from '@/stores/locale-store';

import { getSpaceDetail, getSpaceList } from '../space-api';
import { SpacePage } from '../space-page';

vi.mock('../space-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../space-api')>(),
  getSpaceList: vi.fn(),
  getSpaceDetail: vi.fn(),
}));
vi.mock('../space-preview', () => ({
  SpacePreview: () => <div data-space-preview-mock />,
}));
vi.mock('../space-workbook', () => ({
  default: () => <div data-space-workbook-mock />,
}));

function SpaceRouteShell() {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <div className="flex">
      <div>
        <PrimaryAppHeader />
        <main><Outlet context={host} /></main>
      </div>
      <div ref={setHost} data-space-preview-host />
    </div>
  );
}

function makeSpaceDetail(overrides: Partial<SpaceDetail> = {}): SpaceDetail {
  const version = {
    id: 'ver-1',
    ordinal: 1,
    fileName: 'notes.md',
    mimeType: 'text/markdown',
    sizeBytes: 120,
    createdAt: 1_700_000_000_000,
    indexStatus: 'ready' as const,
  };
  return {
    id: 'item-1',
    title: 'Notes',
    kind: 'document',
    favorite: false,
    trashedAt: null,
    revision: 1,
    updatedAt: 1_700_000_000_000,
    currentVersion: version,
    versions: [version],
    origins: [],
    ...overrides,
  };
}

it('keeps file views accessible below the Library header', async () => {
  useLocaleStore.setState({ language: 'en' });
  vi.mocked(getSpaceList).mockResolvedValue({ items: [] });
  const router = createMemoryRouter([
    { path: '/space', element: <><PrimaryAppHeader /><main><SpacePage /></main></> },
  ], { initialEntries: ['/space?projectId=project-1'] });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  try {
    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><RouterProvider router={router} /></SWRConfig>));
    const headerTabs = [...container.querySelectorAll('header [role="tab"]')];
    expect(headerTabs.map(tab => tab.textContent)).toEqual(['Files', 'Notes']);
    const views = [...container.querySelectorAll<HTMLButtonElement>('main [role="tab"]')];
    expect(views.map(tab => tab.textContent)).toEqual(['All files', 'Favorites', 'Trash']);
    await act(async () => views[1].click());
    expect(router.state.location.search).toBe('?projectId=project-1&view=favorites');
    expect(views[1].getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(views[1].id);
  } finally {
    act(() => root.unmount());
    router.dispose();
    container.remove();
  }
});

it('expands and restores file preview in the Library, exiting expand before closing on Escape', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  useLocaleStore.setState({ language: 'en' });
  const detail = makeSpaceDetail();
  vi.mocked(getSpaceList).mockResolvedValue({ items: [detail] });
  vi.mocked(getSpaceDetail).mockResolvedValue(detail);

  const router = createMemoryRouter([
    {
      element: <SpaceRouteShell />,
      children: [{ path: '/space', element: <SpacePage /> }],
    },
  ], { initialEntries: ['/space?item=item-1'] });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><RouterProvider router={router} /></SWRConfig>);
      await Promise.resolve();
    });

    const preview = container.querySelector<HTMLElement>('#space-file-preview')!;
    expect(preview).not.toBeNull();
    expect(preview.hasAttribute('data-space-preview-expanded')).toBe(false);
    expect(preview.querySelector('[role="separator"]')).not.toBeNull();

    const expandButton = preview.querySelector<HTMLButtonElement>('[aria-label="Expand preview"]')!;
    expect(expandButton).not.toBeNull();
    expect(expandButton.getAttribute('aria-pressed')).toBe('false');

    // Expand preview -> covers container, hides resize divider
    await act(async () => expandButton.click());
    expect(preview.hasAttribute('data-space-preview-expanded')).toBe(true);
    expect(preview.querySelector('[role="separator"]')).toBeNull();
    const collapseButton = preview.querySelector<HTMLButtonElement>('[aria-label="Exit expanded preview"]')!;
    expect(collapseButton.getAttribute('aria-pressed')).toBe('true');

    // First Escape exits expanded mode without closing preview
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })));
    expect(preview.hasAttribute('data-space-preview-expanded')).toBe(false);
    expect(container.querySelector('#space-file-preview')).not.toBeNull();

    // Expand again, then close -> reopening starts un-expanded
    await act(async () => preview.querySelector<HTMLButtonElement>('[aria-label="Expand preview"]')!.click());
    expect(preview.hasAttribute('data-space-preview-expanded')).toBe(true);
    await act(async () => preview.querySelector<HTMLButtonElement>('[aria-label="Close preview"]')!.click());
    expect(container.querySelector('#space-file-preview')).toBeNull();

    await act(async () => container.querySelector<HTMLButtonElement>('ul li button')!.click());
    expect(container.querySelector('#space-file-preview')?.hasAttribute('data-space-preview-expanded')).toBe(false);
  } finally {
    act(() => root.unmount());
    router.dispose();
    container.remove();
  }
});

it('omits the expand toggle for full-surface workbooks in the Library', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  useLocaleStore.setState({ language: 'en' });
  const version = {
    id: 'ver-wb',
    ordinal: 1,
    fileName: 'budget.xopc-workbook.json',
    mimeType: SPACE_WORKBOOK_MIME,
    sizeBytes: 200,
    createdAt: 1_700_000_000_000,
    indexStatus: 'ready' as const,
  };
  const detail = makeSpaceDetail({ id: 'wb-1', title: 'Budget', kind: 'spreadsheet', currentVersion: version, versions: [version] });
  vi.mocked(getSpaceList).mockResolvedValue({ items: [detail] });
  vi.mocked(getSpaceDetail).mockResolvedValue(detail);

  const router = createMemoryRouter([
    {
      element: <SpaceRouteShell />,
      children: [{ path: '/space', element: <SpacePage /> }],
    },
  ], { initialEntries: ['/space?item=wb-1'] });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><RouterProvider router={router} /></SWRConfig>);
      await Promise.resolve();
    });

    const preview = container.querySelector<HTMLElement>('#space-file-preview')!;
    expect(preview.hasAttribute('data-space-workbook-surface')).toBe(true);
    expect(preview.querySelector('[aria-label="Expand preview"]')).toBeNull();
    expect(preview.querySelector('[aria-label="Exit expanded preview"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    router.dispose();
    container.remove();
  }
});

it.each(['music', 'video'] as const)('opens the exact generated %s library version in chat', async kind => {
  useLocaleStore.setState({ language: 'en' });
  const first = { ...makeSpaceDetail().currentVersion, mimeType: kind === 'music' ? 'audio/mpeg' : 'video/mp4' };
  const current = { ...first, id: 'ver-2', ordinal: 2 };
  const detail = makeSpaceDetail({ currentVersion: current, versions: [current, first], origins: [
    { kind: 'chat', versionId: current.id, conversationId: 'current-chat', available: true, mediaGeneration: { kind, jobId: 'current-job' } },
    { kind: 'chat', versionId: first.id, conversationId: 'original-chat', available: true, mediaGeneration: { kind, jobId: 'original-job' } },
  ] });
  vi.mocked(getSpaceList).mockResolvedValue({ items: [detail] });
  vi.mocked(getSpaceDetail).mockResolvedValue(detail);
  const router = createMemoryRouter([
    { element: <SpaceRouteShell />, children: [
      { path: '/space', element: <SpacePage /> },
      { path: '/chat/:conversationId', element: <p>Source chat</p> },
    ] },
  ], { initialEntries: ['/space?item=item-1&version=ver-1'] });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SWRConfig value={{ provider: () => new Map() }}><RouterProvider router={router} /></SWRConfig>));
    const link = [...container.querySelectorAll('a')].find(anchor => anchor.textContent === 'Open source');
    expect(link).toBeTruthy();
    await act(async () => link!.click());
    expect(router.state.location.pathname).toBe('/chat/original-chat');
    expect(new URLSearchParams(router.state.location.search).get('media')).toBe(`${kind}-generation:original-job`);
  } finally {
    act(() => root.unmount());
    router.dispose();
    container.remove();
  }
});
