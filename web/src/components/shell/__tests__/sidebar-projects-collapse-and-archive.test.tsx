// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { useChatRunPresenceStore } from '@/features/chat/session/chat-run-presence-store';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';
import type { Project } from '@/features/projects/api';
import { archiveSession, deleteSession, fetchSidebarChatList, listSessions, unarchiveSession } from '@/features/sessions/session-api';
import type { SessionMetadata } from '@/features/sessions/session.types';

import { SidebarTaskList } from '../sidebar-task-list';

vi.mock('@/features/automations/automation-api', () => ({ automationApi: { runs: vi.fn(), getRun: vi.fn() } }));
vi.mock('@/stores/gateway-store', async () => {
  const { create } = await import('zustand');
  return { useGatewayStore: create(() => ({ baseUrl: 'http://test', conversationId: 'token' })) };
});
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: (select: (state: unknown) => unknown) => select({ language: 'en' }) }));
vi.mock('@/features/chat/agent-selection/chat-agents-api', () => ({ fetchChatAgents: async () => ({ items: [], defaultId: 'main' }) }));
vi.mock('@/features/chat/session/use-sidebar-session-agent-run', () => ({ useSidebarSessionAgentRun: () => false }));
vi.mock('@/features/chat/composer/composer-notifications', () => ({ showComposerNotification: vi.fn() }));
vi.mock('@/features/fs/working-directory-picker-modal', () => ({ WorkingDirectoryPickerModal: () => null }));
vi.mock('@/features/sessions/session-filter-projects', () => ({ allProjectOptions: vi.fn(async () => []) }));
vi.mock('@/features/sessions/session-api', () => ({
  archiveSession: vi.fn(),
  deleteSession: vi.fn(),
  fetchSidebarChatList: vi.fn(),
  listSessions: vi.fn(),
  patchSessionProject: vi.fn(),
  pinSession: vi.fn(),
  renameSession: vi.fn(),
  saveSidebarLayout: vi.fn(),
  unarchiveSession: vi.fn(),
  unpinSession: vi.fn(),
}));

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

beforeAll(() => {
  class TestResizeObserver implements ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = TestResizeObserver;
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  localStorage.clear();
  useChatRunPresenceStore.setState({ runs: {} });
  vi.clearAllMocks();
});

function makeSession(key: string, name: string, projectId?: string): SessionMetadata {
  const now = new Date().toISOString();
  return {
    key,
    name,
    agentId: 'main',
    sourceChannel: 'webchat',
    sourceChatId: key,
    status: 'active',
    tags: [],
    createdAt: now,
    updatedAt: now,
    lastAccessedAt: now,
    messageCount: 1,
    estimatedTokens: 10,
    compactedCount: 0,
    projectId,
    customData: {},
  };
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

describe('sidebar project collapse persistence, status bubbling, and archive', () => {
  it('defaults to expanding top 2 projects plus active project, persists collapse state, and bubbles unread status', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.setItem('xopc-web-sidebar-session-view', 'projects');

    const projects = [
      { id: 'p1', name: 'Alpha', status: 'active' } as Project,
      { id: 'p2', name: 'Beta', status: 'active' } as Project,
      { id: 'p3', name: 'Gamma', status: 'active' } as Project,
      { id: 'p4', name: 'Delta', status: 'active' } as Project,
    ];
    const sessions = [
      makeSession('s1', 'Alpha chat', 'p1'),
      makeSession('s2', 'Beta chat', 'p2'),
      makeSession('s3', 'Gamma chat', 'p3'),
      makeSession('s4', 'Delta chat', 'p4'),
    ];
    useChatRunPresenceStore.getState().markCompleted('s4', true);

    vi.mocked(fetchSidebarChatList).mockResolvedValue({
      ok: true,
      projects: {
        items: projects.map((project, idx) => ({
          project,
          sessions: [sessions[idx]],
          sessionTotal: idx === 3 ? 4 : 1,
          sessionHasMore: false,
        })),
        total: 4,
        limit: 12,
        offset: 0,
        hasMore: false,
      },
      inbox: { items: [], total: 0, limit: 20, offset: 0, hasMore: false },
      pinned: [],
      layouts: {},
      childrenByConversationId: {},
    });
    vi.mocked(listSessions).mockResolvedValue({ items: sessions, total: 4, limit: 20, offset: 0, hasMore: false });

    const renderList = async () => {
      container = document.createElement('div');
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
            <MemoryRouter initialEntries={['/chat/s3']}>
              <SidebarTaskList />
            </MemoryRouter>
          </SWRConfig>,
        );
      });
    };

    await renderList();

    // Top 2 (Alpha, Beta) + active project (Gamma) are expanded; Delta is collapsed.
    expect(container.querySelector('section[aria-label="Alpha"] a[href="/chat/s1"]')).not.toBeNull();
    expect(container.querySelector('section[aria-label="Beta"] a[href="/chat/s2"]')).not.toBeNull();
    expect(container.querySelector('section[aria-label="Gamma"] a[href="/chat/s3"]')).not.toBeNull();
    expect(container.querySelector('section[aria-label="Delta"] a[href="/chat/s4"]')).toBeNull();

    // Collapsed Delta header displays session count and bubbled unread completion status dot.
    const deltaSection = container.querySelector('section[aria-label="Delta"]')!;
    expect(deltaSection.textContent).toContain('4');
    expect(deltaSection.querySelector('[aria-label="New response ready"]')).not.toBeNull();

    // Collapse all projects via Display options menu and verify persistence across remount.
    const displayOptions = container.querySelector<HTMLButtonElement>('button[aria-label="Display options"]')!;
    expect(displayOptions).not.toBeNull();
    await act(async () => displayOptions.click());
    const collapseAll = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === 'Collapse all projects',
    )!;
    expect(collapseAll).toBeDefined();
    await act(async () => collapseAll.click());

    expect(container.querySelector('section[aria-label="Alpha"] a')).toBeNull();
    expect(container.querySelector('section[aria-label="Gamma"] a')).toBeNull();

    await act(async () => displayOptions.click());
    expect(
      [...document.body.querySelectorAll<HTMLButtonElement>('button')].some(
        (btn) => btn.textContent?.trim() === 'Expand all projects',
      ),
    ).toBe(true);

    await act(async () => root.unmount());
    container.remove();
    await renderList();

    expect(container.querySelector('section[aria-label="Alpha"] a')).toBeNull();
    expect(container.querySelector('section[aria-label="Gamma"] a')).toBeNull();
  });

  it('toggles Archived Only in Display options and restores an archived session', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.setItem('xopc-web-sidebar-session-view', 'projects');

    const project = { id: 'p1', name: 'Alpha', status: 'active' } as Project;
    const activeSession = makeSession('s1', 'Active chat', 'p1');
    const archivedSession: SessionMetadata = { ...makeSession('s-arch', 'Old archived chat', 'p1'), status: 'archived' };

    vi.mocked(fetchSidebarChatList).mockResolvedValue({
      ok: true,
      projects: {
        items: [{ project, sessions: [activeSession], sessionTotal: 1, sessionHasMore: false }],
        total: 1,
        limit: 12,
        offset: 0,
        hasMore: false,
      },
      inbox: { items: [], total: 0, limit: 20, offset: 0, hasMore: false },
      pinned: [],
      layouts: {},
      childrenByConversationId: {},
    });
    vi.mocked(listSessions).mockImplementation(async (query) => {
      if (query?.status === 'archived') {
        return { items: [archivedSession], total: 1, limit: 20, offset: 0, hasMore: false };
      }
      return { items: [activeSession], total: 1, limit: 20, offset: 0, hasMore: false };
    });
    vi.mocked(unarchiveSession).mockResolvedValue(undefined);

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
          <MemoryRouter><SidebarTaskList /></MemoryRouter>
        </SWRConfig>,
      );
    });

    const displayOptions = container.querySelector<HTMLButtonElement>('button[aria-label="Display options"]')!;
    await act(async () => displayOptions.click());
    const archivedSwitch = document.body.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Archived Only"]')!;
    expect(archivedSwitch).not.toBeNull();
    await act(async () => {
      archivedSwitch.click();
      await Promise.resolve();
    });

    expect(container.querySelector('a[href="/chat/s-arch"]')).not.toBeNull();
    expect(container.querySelector('a[href="/chat/s1"]')).toBeNull();

    const row = container.querySelector('a[href="/chat/s-arch"]')!.parentElement!;
    await act(async () => {
      row.querySelector<HTMLButtonElement>('button[aria-label="Session actions"]')!.click();
    });
    const unarchiveBtn = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === 'Unarchive chat',
    );
    expect(unarchiveBtn).toBeDefined();
    await act(async () => {
      unarchiveBtn!.click();
      await Promise.resolve();
    });
    expect(unarchiveSession).toHaveBeenCalledWith('s-arch');
  });

  it('archives an active session from the row action menu and navigates to a clean new chat', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.setItem('xopc-web-sidebar-session-view', 'projects');

    const project = { id: 'p1', name: 'Alpha', status: 'active' } as Project;
    const session = makeSession('s1', 'Active chat', 'p1');
    vi.mocked(fetchSidebarChatList).mockResolvedValue({
      ok: true,
      projects: {
        items: [{ project, sessions: [session], sessionTotal: 1, sessionHasMore: false }],
        total: 1,
        limit: 12,
        offset: 0,
        hasMore: false,
      },
      inbox: { items: [], total: 0, limit: 20, offset: 0, hasMore: false },
      pinned: [],
      layouts: {},
      childrenByConversationId: {},
    });
    vi.mocked(listSessions).mockResolvedValue({ items: [session], total: 1, limit: 20, offset: 0, hasMore: false });
    vi.mocked(archiveSession).mockResolvedValue(undefined);

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
          <MemoryRouter initialEntries={['/chat/s1']}>
            <SidebarTaskList />
            <LocationProbe />
          </MemoryRouter>
        </SWRConfig>,
      );
    });

    const row = container.querySelector('a[href="/chat/s1"]')!.parentElement!;
    await act(async () => {
      row.querySelector<HTMLButtonElement>('button[aria-label="Session actions"]')!.click();
    });
    const archiveButton = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === 'Archive chat',
    );
    expect(archiveButton).toBeDefined();

    await act(async () => {
      archiveButton!.click();
      await Promise.resolve();
    });

    expect(archiveSession).toHaveBeenCalledWith('s1');
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/chat/new?projectScope=none');
  });
  it('hides a deletion immediately, restores on failure, and ignores stale results after success', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.setItem('xopc-web-sidebar-session-view', 'projects');
    const project = { id: 'p-delete', name: 'Deletion project', status: 'active' } as Project;
    const session = makeSession('delete-target', 'Delete me', project.id);
    vi.mocked(fetchSidebarChatList).mockResolvedValue({
      ok: true,
      projects: {
        items: [{ project, sessions: [session], sessionTotal: 1, sessionHasMore: false }],
        total: 1, limit: 12, offset: 0, hasMore: false,
      },
      inbox: { items: [], total: 0, limit: 20, offset: 0, hasMore: false },
      pinned: [],
      layouts: {},
      childrenByConversationId: {},
    });
    vi.mocked(listSessions).mockResolvedValue({ items: [session], total: 1, limit: 20, offset: 0, hasMore: false });
    let rejectDeletion!: (error: Error) => void;
    let confirmDeletionResponse!: () => void;
    const failure = new Promise<void>((_resolve, reject) => { rejectDeletion = reject; });
    const success = new Promise<void>((resolve) => { confirmDeletionResponse = resolve; });
    vi.mocked(deleteSession).mockReturnValueOnce(failure).mockReturnValueOnce(success);

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
          <MemoryRouter initialEntries={['/chat/delete-target']}>
            <SidebarTaskList />
            <LocationProbe />
          </MemoryRouter>
        </SWRConfig>,
      );
    });

    const row = () => container.querySelector('a[href="/chat/delete-target"]');
    const location = () => container.querySelector('[data-testid="location"]')?.textContent;
    const clickButton = async (label: string) => {
      const button = [...document.body.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === label);
      expect(button).toBeDefined();
      await act(async () => button!.click());
    };
    const confirmDeletion = async () => {
      await act(async () => row()!.parentElement!.querySelector<HTMLButtonElement>('[aria-label="Session actions"]')!.click());
      await clickButton('Delete chat');
      await clickButton('Delete');
    };

    expect(row()).not.toBeNull();
    await confirmDeletion();
    expect(row()).toBeNull();
    expect(location()).toBe('/chat/delete-target');
    await act(async () => rejectDeletion(new Error('Delete refused')));
    expect(row()).not.toBeNull();
    expect(location()).toBe('/chat/delete-target');
    expect(showComposerNotification).toHaveBeenCalledWith('warning', 'Could not delete conversation');

    await confirmDeletion();
    expect(row()).toBeNull();
    await act(async () => confirmDeletionResponse());
    expect(deleteSession).toHaveBeenCalledTimes(2);
    expect(location()).toBe('/chat/new?projectScope=none');
    expect(row()).toBeNull();
  });

  it('caps pinned sessions at 5 by default, expands/collapses on click, and keeps active pinned session visible', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.setItem('xopc-web-sidebar-session-view', 'projects');

    const project = { id: 'p1', name: 'Alpha', status: 'active' } as Project;
    const pinnedSessions = Array.from({ length: 8 }, (_, idx) => ({
      ...makeSession(`pin-${idx + 1}`, `Pinned ${idx + 1}`, 'p1'),
      status: 'pinned' as const,
    }));
    const unpinnedSession = makeSession('unpinned-1', 'Regular chat', 'p1');

    vi.mocked(fetchSidebarChatList).mockResolvedValue({
      ok: true,
      projects: {
        items: [{ project, sessions: [...pinnedSessions, unpinnedSession], sessionTotal: 9, sessionHasMore: false }],
        total: 1,
        limit: 12,
        offset: 0,
        hasMore: false,
      },
      inbox: { items: [], total: 0, limit: 20, offset: 0, hasMore: false },
      pinned: pinnedSessions,
      layouts: {},
      childrenByConversationId: {},
    });
    vi.mocked(listSessions).mockResolvedValue({
      items: [...pinnedSessions, unpinnedSession],
      total: 9,
      limit: 20,
      offset: 0,
      hasMore: false,
    });

    const mountAt = async (path: string) => {
      container = document.createElement('div');
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
            <MemoryRouter initialEntries={[path]}>
              <SidebarTaskList />
            </MemoryRouter>
          </SWRConfig>,
        );
      });
    };

    await mountAt('/chat/unpinned-1');

    const pinnedSection = () => container.querySelector('section[aria-label="Pinned"]')!;
    expect(pinnedSection().querySelectorAll('a[href^="/chat/pin-"]')).toHaveLength(5);
    expect(pinnedSection().querySelector('a[href="/chat/pin-6"]')).toBeNull();
    // Hidden pinned items must not leak into their project group.
    expect(container.querySelector('section[aria-label="Alpha"] a[href="/chat/pin-6"]')).toBeNull();
    expect(container.querySelector('section[aria-label="Alpha"] a[href="/chat/unpinned-1"]')).not.toBeNull();

    const showMoreBtn = [...pinnedSection().querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === 'Show 3 more',
    )!;
    expect(showMoreBtn).toBeDefined();
    expect(showMoreBtn.hasAttribute('data-sidebar-load-more')).toBe(false);

    await act(async () => showMoreBtn.click());
    expect(pinnedSection().querySelectorAll('a[href^="/chat/pin-"]')).toHaveLength(8);
    expect(pinnedSection().querySelector('a[href="/chat/pin-8"]')).not.toBeNull();

    const collapseBtn = [...pinnedSection().querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === 'Collapse',
    )!;
    expect(collapseBtn).toBeDefined();
    await act(async () => collapseBtn.click());
    expect(pinnedSection().querySelectorAll('a[href^="/chat/pin-"]')).toHaveLength(5);

    // Active pinned session beyond the default 5 remains visible.
    await act(async () => root.unmount());
    container.remove();
    await mountAt('/chat/pin-6');
    expect(pinnedSection().querySelectorAll('a[href^="/chat/pin-"]')).toHaveLength(6);
    expect(pinnedSection().querySelector('a[href="/chat/pin-6"]')).not.toBeNull();
    const showRemainingBtn = [...pinnedSection().querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === 'Show 2 more',
    );
    expect(showRemainingBtn).toBeDefined();
  });

  it('never leaks pinned sessions into a project list even if excludedConversationIds is stale', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.setItem('xopc-web-sidebar-session-view', 'projects');

    const project = { id: 'p1', name: 'Alpha', status: 'active' } as Project;
    const pinnedInProject = {
      ...makeSession('pin-stale', 'Pinned in project', 'p1'),
      status: 'pinned' as const,
      updatedAt: '2026-12-13T10:00:00.000Z',
    };
    const regularNew = {
      ...makeSession('reg-new', 'Regular newer', 'p1'),
      updatedAt: '2026-12-13T09:00:00.000Z',
    };
    const regularOld = {
      ...makeSession('reg-old', 'Regular older', 'p1'),
      updatedAt: '2026-12-13T08:00:00.000Z',
    };

    vi.mocked(fetchSidebarChatList).mockResolvedValue({
      ok: true,
      projects: {
        items: [{ project, sessions: [pinnedInProject, regularNew, regularOld], sessionTotal: 3, sessionHasMore: false }],
        total: 1,
        limit: 12,
        offset: 0,
        hasMore: false,
      },
      inbox: { items: [], total: 0, limit: 20, offset: 0, hasMore: false },
      // Simulate stale pinned list not yet containing pin-stale.
      pinned: [],
      layouts: {},
      childrenByConversationId: {},
    });
    vi.mocked(listSessions).mockResolvedValue({
      items: [pinnedInProject, regularNew, regularOld],
      total: 3,
      limit: 20,
      offset: 0,
      hasMore: false,
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
          <MemoryRouter initialEntries={['/chat/reg-new']}>
            <SidebarTaskList />
          </MemoryRouter>
        </SWRConfig>,
      );
    });

    const projectLinks = [...container.querySelectorAll('section[aria-label="Alpha"] a[href^="/chat/"]')].map(
      (anchor) => anchor.getAttribute('href'),
    );
    expect(projectLinks).toEqual(['/chat/reg-new', '/chat/reg-old']);
  });

});
