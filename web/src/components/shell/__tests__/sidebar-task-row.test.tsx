// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SidebarTaskRow } from '@/components/shell/sidebar-task-list/sidebar-task-row';
import { SidebarAgentsContext, TaskGroupsContext } from '@/components/shell/sidebar-task-list/sidebar-task-list-shared';
import type { ChatAgentOption } from '@/features/chat/agent-selection/chat-agents-api';
import {
  applyChatScheduleListPresence,
  applyChatSchedulePresence,
  clearChatSchedulePresence,
} from '@/features/chat/schedules/chat-schedule-presence-store';
import type { SessionMetadata } from '@/features/sessions/session.types';
import { messages } from '@/i18n/messages';
import { useSideChatStore } from '@/stores/side-chat-store';

const mockUseSidebarSessionAgentRun = vi.fn((_conversationId: string) => false);

vi.mock('@/features/automations/automation-api', () => ({ automationApi: { runs: vi.fn(), getRun: vi.fn() } }));
vi.mock('@/features/chat/session/use-sidebar-session-agent-run', () => ({
  useSidebarSessionAgentRun: (conversationId: string) => mockUseSidebarSessionAgentRun(conversationId),
}));
vi.mock('@/features/sessions/session-api', () => ({ pinSession: vi.fn(), unpinSession: vi.fn() }));
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: (select: (state: unknown) => unknown) => select({ language: 'en' }) }));

const m = messages('en');
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  useSideChatStore.setState({ panes: {}, tabs: [], drafts: {}, readings: {}, pendingCreate: null, creatingRequests: {} });
  clearChatSchedulePresence();
  mockUseSidebarSessionAgentRun.mockReset();
  mockUseSidebarSessionAgentRun.mockReturnValue(false);
  vi.clearAllMocks();
});

function makeSession(overrides: Partial<SessionMetadata> = {}): SessionMetadata {
  const now = new Date().toISOString();
  return {
    key: 'sess-1',
    name: 'Hello and Welcome',
    agentId: 'main',
    sourceChannel: 'wechat',
    sourceChatId: 'chat-1',
    status: 'active',
    tags: [],
    createdAt: now,
    updatedAt: now,
    lastAccessedAt: now,
    messageCount: 1,
    estimatedTokens: 10,
    compactedCount: 0,
    ...overrides,
  };
}

function renderRow(
  session: SessionMetadata,
  options: {
    taskGroups?: Record<string, { items: Array<{ taskId: string; title: string; status: string; activeConversationId?: string }> }>;
    agents?: { defaultId: string; items: ChatAgentOption[] };
    projectDefaultAgentId?: string | null;
    contextLabel?: string;
    onRequestRename?: (session: SessionMetadata) => void;
    onRequestArchive?: (key: string) => void;
  } = {},
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const agentsCtx = {
    defaultAgentId: options.agents?.defaultId ?? 'main',
    byId: new Map((options.agents?.items ?? []).map((item) => [item.id.trim().toLowerCase(), item] as const)),
  };
  act(() => {
    root.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
        <MemoryRouter>
          <SidebarAgentsContext.Provider value={agentsCtx}>
            <TaskGroupsContext.Provider value={(options.taskGroups ?? {}) as never}>
              <SidebarTaskRow
                session={session}
                isActive={false}
                contextLabel={options.contextLabel}
                projectDefaultAgentId={options.projectDefaultAgentId}
                onRequestRename={options.onRequestRename ?? vi.fn()}
                onRequestArchive={options.onRequestArchive}
                onRequestDelete={vi.fn()}
                sb={m.sidebar}
                sess={m.sessions}
                clipboard={m.clipboard}
                defaultUnnamedTitle="Untitled"
              />
            </TaskGroupsContext.Provider>
          </SidebarAgentsContext.Provider>
        </MemoryRouter>
      </SWRConfig>,
    );
  });
}

describe('SidebarTaskRow Option A layout & trailing metadata', () => {
  it('places the channel icon beside the title, separate from trailing metadata', () => {
    renderRow(makeSession({ sourceChannel: 'wechat', name: 'Hello and Welcome' }));

    const link = container.querySelector<HTMLAnchorElement>('a[href="/chat/sess-1"]')!;
    const img = link.querySelector<HTMLImageElement>('img[src="/channel-icons/wechat.svg"]')!;
    const title = link.querySelector<HTMLElement>('.sidebar-hover-fade')!;
    const trailing = link.querySelector<HTMLElement>('.sidebar-hover-hide')!;

    expect(img).not.toBeNull();
    expect(title.textContent).toBe('Hello and Welcome');
    expect(title.contains(img)).toBe(false);
    expect(trailing.contains(img)).toBe(false);
    expect(img.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('omits empty leading placeholder for ordinary workbench chats and renders relative time', () => {
    renderRow(makeSession({ sourceChannel: 'webchat', name: 'Local chat' }));

    const link = container.querySelector<HTMLAnchorElement>('a[href="/chat/sess-1"]')!;
    expect(link.querySelector('img')).toBeNull();
    expect(link.querySelector('span.w-6')).toBeNull();
    expect(link.querySelector('.sidebar-hover-fade')?.textContent).toBe('Local chat');
    expect(link.querySelector('.sidebar-hover-hide')?.textContent).toContain('now');
  });

  it('keeps the expand button before the channel badge and title for expandable sessions', () => {
    renderRow(
      makeSession({ key: 'sess-expand', sourceChannel: 'telegram', name: 'Telegram task' }),
      {
        taskGroups: {
          'sess-expand': {
            items: [{ taskId: 'task-1', title: 'Child task', status: 'running', activeConversationId: 'child-conv-1' }],
          },
        },
      },
    );

    const expandButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${m.sidebar.delegatedTasksExpand}"]`)!;
    const link = container.querySelector<HTMLAnchorElement>('a[href="/chat/sess-expand"]')!;

    expect(expandButton).not.toBeNull();
    expect(expandButton.getAttribute('aria-expanded')).toBe('false');
    expect(expandButton.querySelector('svg')).not.toBeNull();
    expect(expandButton.querySelector('img')).toBeNull();
    expect(link.querySelector('img[src="/channel-icons/telegram.svg"]')).not.toBeNull();
    expect(link.querySelector('.sidebar-hover-hide img')).toBeNull();
    expect(expandButton.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    act(() => {
      expandButton.click();
    });
    expect(expandButton.getAttribute('aria-expanded')).toBe('true');
  });

  it('suppresses runtime badge when matching project default agent and shows it muted when different', () => {
    const agyAgent = { id: 'agy', name: 'Antigravity', execution: 'agy' } as ChatAgentOption;
    const mainAgent = { id: 'main', name: 'Main' } as ChatAgentOption;

    renderRow(makeSession({ sourceChannel: 'webchat', agentId: 'agy', name: 'Matching default' }), {
      agents: { defaultId: 'main', items: [mainAgent, agyAgent] },
      projectDefaultAgentId: 'agy',
    });
    expect(container.querySelector('[data-session-runtime="agy"]')).toBeNull();

    act(() => root.unmount());
    container.remove();

    renderRow(makeSession({ sourceChannel: 'webchat', agentId: 'agy', name: 'Different runtime' }), {
      agents: { defaultId: 'main', items: [mainAgent, agyAgent] },
      projectDefaultAgentId: 'main',
    });
    const badge = container.querySelector('[data-session-runtime="agy"]');
    expect(badge).not.toBeNull();
    expect(badge?.closest('.sidebar-hover-hide')).not.toBeNull();
  });

  it('keeps project context in row tooltip without adding a second subtitle line and triggers archive action', async () => {
    const onRequestArchive = vi.fn();
    renderRow(makeSession({ sourceChannel: 'webchat', name: 'Pinned review' }), {
      contextLabel: 'acme-cloud',
      onRequestArchive,
    });

    const link = container.querySelector<HTMLAnchorElement>('a[href="/chat/sess-1"]')!;
    expect(link.getAttribute('title')).toContain('acme-cloud');
    expect(link.getAttribute('aria-label')).toContain('acme-cloud');
    expect(link.textContent).not.toContain('acme-cloud');

    const trigger = container.querySelector<HTMLButtonElement>(`button[aria-label="${m.sidebar.taskSessionMenuAria}"]`)!;
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const archiveItem = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.includes(m.sidebar.taskArchive),
    );
    expect(archiveItem).toBeDefined();

    act(() => {
      archiveItem!.click();
    });
    expect(onRequestArchive).toHaveBeenCalledWith('sess-1');
  });

  it('opens the session menu on right-click and supports focused keyboard shortcuts', async () => {
    const onRequestRename = vi.fn();
    const onRequestArchive = vi.fn();
    renderRow(makeSession({ sourceChannel: 'webchat', name: 'Shortcut chat' }), {
      onRequestRename,
      onRequestArchive,
    });

    const link = container.querySelector<HTMLAnchorElement>('a[href="/chat/sess-1"]')!;
    await act(async () => {
      link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();

    act(() => {
      link.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }));
    });
    expect(onRequestRename).toHaveBeenCalledTimes(1);

    act(() => {
      link.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
    });
    expect(onRequestArchive).toHaveBeenCalledWith('sess-1');
  });

  it('shows the running indicator when only a side chat is active without disabling session archive', async () => {
    useSideChatStore.setState({
      tabs: [{ id: 'side-1', parentConversationId: 'sess-1', title: 'Side chat', runId: 'run-side-1' }],
    });
    const onRequestArchive = vi.fn();
    renderRow(makeSession({ key: 'sess-1', sourceChannel: 'webchat', name: 'Main idle' }), { onRequestArchive });

    const indicator = container.querySelector<HTMLElement>(`[aria-label="${m.sidebar.taskSessionSideChatRunning}"]`);
    expect(indicator).not.toBeNull();
    expect(indicator?.getAttribute('title')).toBe(m.sidebar.taskSessionSideChatRunning);

    const trigger = container.querySelector<HTMLButtonElement>(`button[aria-label="${m.sidebar.taskSessionMenuAria}"]`)!;
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const archiveItem = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.includes(m.sidebar.taskArchive),
    );
    expect(archiveItem).toBeDefined();
    expect(archiveItem?.hasAttribute('data-disabled')).toBe(false);
    expect(archiveItem?.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('distinguishes side chat waiting state and ignores ended or other-parent side chats', () => {
    useSideChatStore.setState({
      tabs: [
        { id: 'side-ended', parentConversationId: 'sess-1', title: 'Ended', runId: 'run-old', ended: 'idle' },
        { id: 'side-other', parentConversationId: 'sess-2', title: 'Other', runId: 'run-other' },
      ],
    });
    renderRow(makeSession({ key: 'sess-1', sourceChannel: 'webchat', name: 'Main idle' }));
    expect(container.querySelector(`[aria-label="${m.sidebar.taskSessionSideChatRunning}"]`)).toBeNull();
    expect(container.querySelector(`[aria-label="${m.sidebar.taskSessionSideChatWaiting}"]`)).toBeNull();

    act(() => {
      useSideChatStore.setState({
        tabs: [
          { id: 'side-running', parentConversationId: 'sess-1', title: 'Running', runId: 'run-1' },
          { id: 'side-waiting', parentConversationId: 'sess-1', title: 'Waiting', runId: 'run-2', waiting: true },
        ],
      });
    });
    expect(container.querySelector(`[aria-label="${m.sidebar.taskSessionSideChatWaiting}"]`)).not.toBeNull();
  });

  it('prefers the main agent running label when both main chat and side chat are running', () => {
    mockUseSidebarSessionAgentRun.mockReturnValue(true);
    useSideChatStore.setState({
      tabs: [{ id: 'side-1', parentConversationId: 'sess-1', title: 'Side chat', runId: 'run-side-1' }],
    });
    renderRow(makeSession({ key: 'sess-1', sourceChannel: 'webchat', name: 'Both running' }));

    expect(container.querySelector(`[aria-label="${m.sidebar.taskSessionAgentRunning}"]`)).not.toBeNull();
    expect(container.querySelector(`[aria-label="${m.sidebar.taskSessionSideChatRunning}"]`)).toBeNull();
  });

  it('shows a small trailing follow-up icon for active watch and direct schedules and updates live from presence store', () => {
    renderRow(makeSession({
      key: 'sess-watch',
      sourceChannel: 'webchat',
      name: 'Watch PR #42',
      activeSchedule: { id: 'cs_1', mode: 'watch', nextRunAtMs: Date.now() + 60_000 },
    }));

    const link = container.querySelector<HTMLAnchorElement>('a[href="/chat/sess-watch"]')!;
    const trailing = link.querySelector<HTMLElement>('.sidebar-hover-hide')!;
    const badge = trailing.querySelector<HTMLElement>('[data-session-active-schedule="watch"]');
    expect(badge).not.toBeNull();
    expect(badge?.getAttribute('aria-label')).toBe(m.sidebar.taskSessionScheduleWatching);
    expect(badge?.getAttribute('title')).toBe(m.sidebar.taskSessionScheduleWatching);

    // Live pause clears the icon immediately without refetching session metadata.
    act(() => {
      applyChatSchedulePresence('sess-watch', {
        id: 'cs_1',
        conversationId: 'sess-watch',
        transcriptId: 'tx-1',
        mode: 'watch',
        status: 'paused',
        prompt: 'Check PR',
        schedule: { kind: 'interval', everyMs: 180_000 },
        busyPolicy: 'skip',
        runCount: 0,
        skipCount: 0,
        consecutiveFailures: 0,
        maxConsecutiveFailures: 3,
        createdAtMs: 1,
        updatedAtMs: 2,
      });
    });
    expect(container.querySelector('[data-session-active-schedule]')).toBeNull();

    // Live activation of a direct schedule shows the direct icon immediately.
    act(() => {
      applyChatSchedulePresence('sess-watch', {
        id: 'cs_2',
        conversationId: 'sess-watch',
        transcriptId: 'tx-1',
        mode: 'direct',
        status: 'active',
        prompt: 'Send reminder',
        schedule: { kind: 'interval', everyMs: 300_000 },
        busyPolicy: 'skip',
        runCount: 0,
        skipCount: 0,
        consecutiveFailures: 0,
        maxConsecutiveFailures: 3,
        createdAtMs: 1,
        updatedAtMs: 3,
      });
    });
    const directBadge = container.querySelector<HTMLElement>('[data-session-active-schedule="direct"]');
    expect(directBadge).not.toBeNull();
    expect(directBadge?.getAttribute('aria-label')).toBe(m.sidebar.taskSessionScheduleDirect);
    expect(directBadge?.textContent?.trim()).toBe('');

    // Multiple active schedules still render a single small icon with no count number,
    // and keep showing until all active schedules are paused.
    const makeSched = (id: string, mode: 'watch' | 'direct', status: 'active' | 'paused') => ({
      id,
      conversationId: 'sess-watch',
      transcriptId: 'tx-1',
      mode,
      status,
      prompt: 'Check',
      schedule: { kind: 'interval' as const, everyMs: 180_000 },
      busyPolicy: 'skip' as const,
      runCount: 0,
      skipCount: 0,
      consecutiveFailures: 0,
      maxConsecutiveFailures: 3,
      createdAtMs: 1,
      updatedAtMs: 4,
    });
    act(() => {
      applyChatScheduleListPresence('sess-watch', [
        makeSched('cs_a', 'watch', 'active'),
        makeSched('cs_b', 'direct', 'active'),
      ]);
    });
    const multiBadges = container.querySelectorAll<HTMLElement>('[data-session-active-schedule]');
    expect(multiBadges).toHaveLength(1);
    expect(multiBadges[0].getAttribute('data-session-active-schedule')).toBe('watch');
    expect(multiBadges[0].textContent?.trim()).toBe('');

    // Pausing one leaves the other active -> icon stays visible.
    act(() => {
      applyChatScheduleListPresence('sess-watch', [
        makeSched('cs_a', 'watch', 'paused'),
        makeSched('cs_b', 'direct', 'active'),
      ]);
    });
    expect(container.querySelector('[data-session-active-schedule="direct"]')).not.toBeNull();

    // Pausing all hides the icon.
    act(() => {
      applyChatScheduleListPresence('sess-watch', [
        makeSched('cs_a', 'watch', 'paused'),
        makeSched('cs_b', 'direct', 'paused'),
      ]);
    });
    expect(container.querySelector('[data-session-active-schedule]')).toBeNull();
  });
});
