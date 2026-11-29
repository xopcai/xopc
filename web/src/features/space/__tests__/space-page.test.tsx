// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

import { PrimaryAppHeader } from '@/components/shell/primary-app-header';

import { getSpaceList } from '../space-api';
import { SpacePage } from '../space-page';

vi.mock('../space-api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../space-api')>(),
  getSpaceList: vi.fn(),
}));

it('keeps file views accessible below the Library header', async () => {
  vi.mocked(getSpaceList).mockResolvedValue({ items: [] });
  const router = createMemoryRouter([
    { path: '/space', element: <><PrimaryAppHeader /><main><SpacePage /></main></> },
  ], { initialEntries: ['/space?projectId=project-1'] });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  try {
    await act(async () => root.render(<RouterProvider router={router} />));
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
