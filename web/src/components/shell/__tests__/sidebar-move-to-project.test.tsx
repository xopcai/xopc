// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Project } from '@/features/projects/api';
import type { SessionMetadata } from '@/features/sessions/session.types';
import { allProjectOptions } from '@/features/sessions/session-filter-projects';
import {
  fetchSidebarChatList,
  listSessions,
  patchSessionProject,
  saveSidebarLayout,
} from '@/features/sessions/session-api';
import { showComposerNotification } from '@/features/chat/composer/composer-notifications';

import { SidebarTaskList } from '../sidebar-task-list';
import { SIDEBAR_DRAG_MIME } from '../sidebar-task-list/sidebar-task-list-shared';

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
  fetchSidebarChatList: vi.fn(),
  listSessions: vi.fn(),
  deleteSession: vi.fn(),
  pinSession: vi.fn(),
  patchSessionProject: vi.fn(),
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
  vi.clearAllMocks();
});

function makeSession(overrides: Partial<SessionMetadata> & { key: string; name: string }): SessionMetadata {
  const now = new Date().toISOString();
  return {
    agentId: 'main',
    sourceChannel: 'webchat',
    sourceChatId: overrides.key,
    status: 'active',
    tags: [],
    createdAt: now,
    updatedAt: now,
    lastAccessedAt: now,
    messageCount: 1,
    estimatedTokens: 10,
    compactedCount: 0,
    customData: {},
    ...overrides,
  };
}

function makeDataTransfer() {
  const store = new Map<string, string>();
  return {
    effectAllowed: 'all',
    dropEffect: 'move',
    setData: (type: string, value: string) => store.set(type, value),
    getData: (type: string) => store.get(type) ?? '',
  };
}

function dispatchDragEvent(target: Element, type: string, dataTransfer: ReturnType<typeof makeDataTransfer>, clientY = 0) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    dataTransfer: ReturnType<typeof makeDataTransfer>;
    clientY: number;
  };
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  Object.defineProperty(event, 'clientY', { value: clientY });
  target.dispatchEvent(event);
  return event;
}

describe('sidebar move conversation to project', () => {
  it('drags an unbound inbox session onto a project section to bind it', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.setItem('xopc-web-sidebar-session-view', 'projects');

    const project = { id: 'proj-1', name: 'Project Alpha', status: 'active' } as Project;
    const inboxSession = makeSession({ key: 'sess-inbox', name: 'Unbound Chat' });
    const existingSession = makeSession({ key: 'sess-proj', name: 'Existing Project Chat', projectId: project.id });

    vi.mocked(fetchSidebarChatList).mockResolvedValue({
      ok: true,
      projects: {
        items: [{ project, sessions: [existingSession], sessionTotal: 1, sessionHasMore: false }],
        total: 1,
        limit: 12,
        offset: 0,
        hasMore: false,
      },
      inbox: { items: [inboxSession], total: 1, limit: 20, offset: 0, hasMore: false },
      pinned: [],
      layouts: { 'project:proj-1': { itemIds: [existingSession.key], revision: 2 } },
      childrenByConversationId: {},
    });
    vi.mocked(listSessions).mockResolvedValue({ items: [inboxSession, existingSession], total: 2, limit: 20, offset: 0, hasMore: false });
    vi.mocked(patchSessionProject).mockResolvedValue({ ...inboxSession, projectId: project.id } as never);
    vi.mocked(saveSidebarLayout).mockResolvedValue({ containerId: 'project:proj-1', itemIds: [inboxSession.key, existingSession.key], revision: 3 });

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

    const inboxLink = container.querySelector('a[href="/chat/sess-inbox"]')!;
    const draggableSource = inboxLink.closest('[draggable="true"]')!;
    const projectSection = container.querySelector('section[aria-label="Project Alpha"]')!;
    const dt = makeDataTransfer();

    await act(async () => {
      dispatchDragEvent(draggableSource, 'dragstart', dt);
    });
    expect(JSON.parse(dt.getData(SIDEBAR_DRAG_MIME))).toMatchObject({
      containerId: 'inbox',
      itemId: 'sess-inbox',
      canMoveToProject: true,
    });

    await act(async () => {
      dispatchDragEvent(projectSection, 'dragover', dt);
    });
    expect(projectSection.getAttribute('data-project-drop-target')).toBe('true');

    await act(async () => {
      dispatchDragEvent(projectSection, 'drop', dt);
      await Promise.resolve();
    });

    expect(patchSessionProject).toHaveBeenCalledWith('sess-inbox', 'proj-1');
    expect(showComposerNotification).toHaveBeenCalledWith('success', 'Moved to Project Alpha', undefined, { duration: 2500 });
  });

  it('drags a pinned unbound session onto a project without reordering unpinned project layout', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.setItem('xopc-web-sidebar-session-view', 'projects');

    const project = { id: 'proj-1', name: 'Project Alpha', status: 'active' } as Project;
    const pinnedUnbound = makeSession({ key: 'sess-pinned', name: 'Pinned Unbound', status: 'pinned' });

    vi.mocked(fetchSidebarChatList).mockResolvedValue({
      ok: true,
      projects: {
        items: [{ project, sessions: [], sessionTotal: 0, sessionHasMore: false }],
        total: 1,
        limit: 12,
        offset: 0,
        hasMore: false,
      },
      inbox: { items: [], total: 0, limit: 20, offset: 0, hasMore: false },
      pinned: [pinnedUnbound],
      layouts: {},
      childrenByConversationId: {},
    });
    vi.mocked(listSessions).mockResolvedValue({ items: [pinnedUnbound], total: 1, limit: 20, offset: 0, hasMore: false });
    vi.mocked(patchSessionProject).mockResolvedValue({ ...pinnedUnbound, projectId: project.id } as never);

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

    const pinnedDraggable = container.querySelector('a[href="/chat/sess-pinned"]')!.closest('[draggable="true"]')!;
    const projectSection = container.querySelector('section[aria-label="Project Alpha"]')!;
    const dt = makeDataTransfer();

    await act(async () => {
      dispatchDragEvent(pinnedDraggable, 'dragstart', dt);
      dispatchDragEvent(projectSection, 'dragover', dt);
      dispatchDragEvent(projectSection, 'drop', dt);
      await Promise.resolve();
    });

    expect(patchSessionProject).toHaveBeenCalledWith('sess-pinned', 'proj-1');
    expect(saveSidebarLayout).not.toHaveBeenCalled();
  });

  it('moves an unbound session via the row action menu dialog and hides the action for bound sessions', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    localStorage.setItem('xopc-web-sidebar-session-view', 'projects');

    const projectA = { id: 'proj-a', name: 'Project Alpha', status: 'active' } as Project;
    const projectB = { id: 'proj-b', name: 'Project Beta', status: 'active' } as Project;
    const inboxSession = makeSession({ key: 'sess-inbox', name: 'Unbound Chat' });
    const boundSession = makeSession({ key: 'sess-bound', name: 'Bound Chat', projectId: projectA.id });

    vi.mocked(allProjectOptions).mockResolvedValue([projectA, projectB]);
    vi.mocked(fetchSidebarChatList).mockResolvedValue({
      ok: true,
      projects: {
        items: [{ project: projectA, sessions: [boundSession], sessionTotal: 1, sessionHasMore: false }],
        total: 1,
        limit: 12,
        offset: 0,
        hasMore: false,
      },
      inbox: { items: [inboxSession], total: 1, limit: 20, offset: 0, hasMore: false },
      pinned: [],
      layouts: {},
      childrenByConversationId: {},
    });
    vi.mocked(listSessions).mockResolvedValue({ items: [inboxSession, boundSession], total: 2, limit: 20, offset: 0, hasMore: false });
    vi.mocked(patchSessionProject).mockResolvedValue({ ...inboxSession, projectId: projectB.id } as never);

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

    // Bound session should NOT offer "Move to project".
    const boundRow = container.querySelector('a[href="/chat/sess-bound"]')!.parentElement!;
    await act(async () => {
      boundRow.querySelector<HTMLButtonElement>('button[aria-label="Session actions"]')!.click();
    });
    const boundMenuButtons = [...document.body.querySelectorAll('button')].map((btn) => btn.textContent?.trim());
    expect(boundMenuButtons).not.toContain('Move to project');

    // Close bound menu and open unbound session menu.
    await act(async () => {
      boundRow.querySelector<HTMLButtonElement>('button[aria-label="Session actions"]')!.click();
    });
    const inboxRow = container.querySelector('a[href="/chat/sess-inbox"]')!.parentElement!;
    await act(async () => {
      inboxRow.querySelector<HTMLButtonElement>('button[aria-label="Session actions"]')!.click();
    });
    const moveMenuButton = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === 'Move to project',
    );
    expect(moveMenuButton).toBeDefined();

    await act(async () => {
      moveMenuButton!.click();
      await Promise.resolve();
    });

    const betaOption = [...document.body.querySelectorAll<HTMLButtonElement>('button[role="option"]')].find(
      (btn) => btn.textContent?.includes('Project Beta'),
    );
    expect(betaOption).toBeDefined();
    await act(async () => {
      betaOption!.click();
    });

    const confirmButton = [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (btn) => btn.textContent?.trim() === 'Move to project',
    );
    expect(confirmButton).toBeDefined();
    await act(async () => {
      confirmButton!.click();
      await Promise.resolve();
    });

    expect(patchSessionProject).toHaveBeenCalledWith('sess-inbox', 'proj-b');
  });
});
