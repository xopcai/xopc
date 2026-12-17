// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Project } from '@/features/projects/api';
import type { SessionMetadata } from '@/features/sessions/session.types';
import { messages } from '@/i18n/messages';
import { useLocaleStore } from '@/stores/locale-store';

import { SidebarGroupActions } from '../sidebar-task-list/sidebar-group-actions';

const listSessionsMock = vi.fn();

vi.mock('@/features/sessions/session-api', () => ({
  listSessions: (...args: unknown[]) => listSessionsMock(...args),
}));

function LocationDisplay() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}</output>;
}

function makeSession(index: number, title?: string): SessionMetadata {
  return {
    key: `conv-${index}`,
    name: title ?? `Session ${index}`,
    updatedAt: Date.now() - index * 60_000,
    projectId: 'proj-1',
  } as unknown as SessionMetadata;
}

const project = {
  id: 'proj-1',
  name: 'today-cloud',
} as Project;

describe('SidebarGroupActions all-sessions keyboard navigation', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    useLocaleStore.setState({ language: 'en' });
    listSessionsMock.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function openDialog(onNavigate = vi.fn()) {
    const sb = messages('en').sidebar;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <LocationDisplay />
          <SidebarGroupActions
            project={project}
            sb={sb}
            hasMore
            expanded={false}
            onLoadMore={vi.fn()}
            onCollapse={vi.fn()}
            onNavigate={onNavigate}
          />
        </MemoryRouter>,
      );
    });
    const trigger = container.querySelector<HTMLButtonElement>('button:last-of-type')!;
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    return { onNavigate };
  }

  function getSearchInput(): HTMLInputElement {
    return document.body.querySelector<HTMLInputElement>('input[type="search"]')!;
  }

  function getRows(): HTMLAnchorElement[] {
    return [...document.body.querySelectorAll<HTMLAnchorElement>('[data-group-session-index]')];
  }

  function pressKey(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
    return act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    });
  }

  it('navigates with ArrowDown/ArrowUp and enters the highlighted session on Enter', async () => {
    const sessions = [makeSession(0, 'PR 发布'), makeSession(1, '基准测试'), makeSession(2, 'PR #14500')];
    listSessionsMock.mockResolvedValue({
      items: sessions,
      total: sessions.length,
      offset: 0,
      limit: 80,
      hasMore: false,
    });

    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    const { onNavigate } = await openDialog();
    const input = getSearchInput();
    expect(document.activeElement).toBe(input);

    let rows = getRows();
    expect(rows).toHaveLength(3);
    expect(rows[0].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(rows[0].id);

    // Clamped at top on ArrowUp
    await pressKey(input, 'ArrowUp');
    expect(getRows()[0].getAttribute('aria-selected')).toBe('true');

    // ArrowDown twice selects index 2
    await pressKey(input, 'ArrowDown');
    expect(getRows()[1].getAttribute('aria-selected')).toBe('true');
    await pressKey(input, 'ArrowDown');
    rows = getRows();
    expect(rows[2].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(rows[2].id);
    expect(scrollSpy).toHaveBeenCalled();

    // Clamped at bottom
    await pressKey(input, 'ArrowDown');
    expect(getRows()[2].getAttribute('aria-selected')).toBe('true');

    // ArrowUp moves back to index 1
    await pressKey(input, 'ArrowUp');
    expect(getRows()[1].getAttribute('aria-selected')).toBe('true');

    // Enter navigates to conv-1, closes dialog, and calls onNavigate
    await pressKey(input, 'Enter');
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/chat/conv-1');
    expect(document.body.querySelector('input[type="search"]')).toBeNull();
    expect(onNavigate).toHaveBeenCalledOnce();
  });

  it('ignores Enter during IME composition and while a new search query is still loading', async () => {
    const initial = [makeSession(0, 'Initial A'), makeSession(1, 'Initial B')];
    const filtered = [makeSession(9, 'PR #14500 评审意见修复')];
    listSessionsMock.mockImplementation(async (query?: { search?: string }) => {
      const items = query?.search === '14500' ? filtered : initial;
      return { items, total: items.length, offset: 0, limit: 80, hasMore: false };
    });

    await openDialog();
    const input = getSearchInput();

    // IME composing Enter should not navigate
    await pressKey(input, 'Enter', { isComposing: true });
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/');
    expect(document.body.querySelector('input[type="search"]')).not.toBeNull();

    // Move to second row, then type a new search query
    await pressKey(input, 'ArrowDown');
    expect(getRows()[1].getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, '14500');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Before debounce resolves, pressing Enter must not navigate to stale results
    await pressKey(input, 'Enter');
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/');

    // After debounce resolves, selection resets to index 0 of filtered results
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    const rows = getRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute('aria-selected')).toBe('true');

    await pressKey(input, 'Enter');
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/chat/conv-9');
  });

  it('does not hijack Enter when focus is on a dialog button', async () => {
    listSessionsMock.mockResolvedValue({
      items: [makeSession(0, 'First')],
      total: 1,
      offset: 0,
      limit: 80,
      hasMore: false,
    });

    await openDialog();
    const closeButton = document.body.querySelector<HTMLButtonElement>(`button[aria-label="${messages('en').sidebar.projectCloseList}"]`)!;
    closeButton.focus();
    await pressKey(closeButton, 'Enter');
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/');
  });

  it('loads the next page when arrowing near the end and renders windowed active items', async () => {
    vi.stubGlobal('IntersectionObserver', class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    });

    const allSessions = Array.from({ length: 90 }, (_, index) => makeSession(index, `Chat ${index}`));
    listSessionsMock.mockImplementation(async (query?: { offset?: number; limit?: number }) => {
      const offset = query?.offset ?? 0;
      const limit = query?.limit ?? 80;
      const slice = allSessions.slice(offset, offset + limit);
      return {
        items: slice,
        total: allSessions.length,
        offset,
        limit,
        hasMore: offset + limit < allSessions.length,
      };
    });

    await openDialog();
    const input = getSearchInput();

    // Arrow down to index 76 (past the 48-row windowing threshold and within 5 of 80)
    for (let i = 0; i < 76; i += 1) {
      await pressKey(input, 'ArrowDown');
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Next page should have been requested and the active windowed row should be mounted
    expect(listSessionsMock).toHaveBeenCalledWith(expect.objectContaining({ offset: 80, limit: 80 }));
    const activeRow = document.body.querySelector<HTMLAnchorElement>('[data-group-session-index="76"]');
    expect(activeRow?.getAttribute('aria-selected')).toBe('true');

    // Continue arrowing into the newly loaded second page (index 80) and press Enter
    for (let i = 0; i < 4; i += 1) {
      await pressKey(input, 'ArrowDown');
    }
    expect(document.body.querySelector<HTMLAnchorElement>('[data-group-session-index="80"]')?.getAttribute('aria-selected')).toBe('true');

    await pressKey(input, 'Enter');
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/chat/conv-80');
  });
});
