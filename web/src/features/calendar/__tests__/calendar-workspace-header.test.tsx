// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { expect, it, vi } from 'vitest';

import { usePageHeaderStore } from '@/stores/page-header-store';
import { CalendarWorkspace } from '../calendar-workspace';

vi.mock('../calendar-api', () => ({
  createCalendarEvent: vi.fn(),
  deleteCalendarEvent: vi.fn(),
  fetchCalendarEvent: vi.fn(),
  fetchCalendarOccurrences: vi.fn(async () => ({ occurrences: [], sources: [] })),
  getBrowserTimezone: () => 'UTC',
  updateCalendarEvent: vi.fn(),
}));

vi.mock('@/stores/locale-store', () => ({
  useLocaleStore: (select: (state: { language: 'en' | 'zh' }) => unknown) => select({ language: 'zh' }),
}));

it('renders its toolbar in PrimaryAppHeader slots rather than inside the workspace body', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  usePageHeaderStore.getState().clearPageHeader();
  const container = document.body.appendChild(document.createElement('div'));
  const headerContainer = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const headerRoot = createRoot(headerContainer);

  try {
    await act(async () => root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <MemoryRouter><CalendarWorkspace /></MemoryRouter>
      </SWRConfig>,
    ));

    expect(container.querySelector('header')).toBeNull();
    expect(container.querySelector('h1')).toBeNull();

    const headerState = usePageHeaderStore.getState();
    expect(headerState.startExtra).not.toBeNull();
    expect(headerState.main).not.toBeNull();
    expect(headerState.end).not.toBeNull();
    expect(headerState.className).toContain('border-b');

    await act(async () => headerRoot.render(
      <>{headerState.startExtra}{headerState.main}{headerState.end}</>,
    ));
    expect(headerContainer.querySelector('h1')?.textContent?.trim()).toBeTruthy();
    expect(headerContainer.textContent).toContain('今天');
    expect(headerContainer.textContent).toContain('新建日程');
    expect(headerContainer.querySelector('[role="tablist"]')).not.toBeNull();
  } finally {
    await act(async () => {
      headerRoot.unmount();
      root.unmount();
    });
    expect(usePageHeaderStore.getState().startExtra).toBeNull();
    expect(usePageHeaderStore.getState().main).toBeNull();
    expect(usePageHeaderStore.getState().end).toBeNull();
    headerContainer.remove();
    container.remove();
    vi.unstubAllGlobals();
  }
});
