// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SidebarTaskRow } from '@/components/shell/sidebar-task-list/sidebar-task-row';
import { TaskGroupsContext } from '@/components/shell/sidebar-task-list/sidebar-task-list-shared';
import type { SessionMetadata } from '@/features/sessions/session.types';
import { messages } from '@/i18n/messages';

vi.mock('@/features/automations/automation-api', () => ({ automationApi: { runs: vi.fn(), getRun: vi.fn() } }));
vi.mock('@/features/chat/session/use-sidebar-session-agent-run', () => ({ useSidebarSessionAgentRun: () => false }));
vi.mock('@/features/sessions/session-api', () => ({ pinSession: vi.fn(), unpinSession: vi.fn() }));
vi.mock('@/stores/locale-store', () => ({ useLocaleStore: (select: (state: unknown) => unknown) => select({ language: 'en' }) }));

const m = messages('en');
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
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
  taskGroups: Record<string, { items: Array<{ taskId: string; title: string; phase: string; activeConversationId?: string }> }> = {},
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryCount: 0 }}>
        <MemoryRouter>
          <TaskGroupsContext.Provider value={taskGroups as never}>
            <SidebarTaskRow
              session={session}
              isActive={false}
              onRequestRename={vi.fn()}
              onRequestDelete={vi.fn()}
              sb={m.sidebar}
              sess={m.sessions}
              clipboard={m.clipboard}
              defaultUnnamedTitle="Untitled"
            />
          </TaskGroupsContext.Provider>
        </MemoryRouter>
      </SWRConfig>,
    );
  });
}

describe('SidebarTaskRow leading icon slot', () => {
  it('places channel icon before the title outside the hover-fade title span', () => {
    renderRow(makeSession({ sourceChannel: 'wechat', name: 'Hello and Welcome' }));

    const link = container.querySelector<HTMLAnchorElement>('a[href="/chat/sess-1"]')!;
    const img = link.querySelector<HTMLImageElement>('img[src="/channel-icons/wechat.svg"]')!;
    const title = link.querySelector<HTMLElement>('.sidebar-hover-fade')!;

    expect(img).not.toBeNull();
    expect(title.textContent).toBe('Hello and Welcome');
    expect(title.contains(img)).toBe(false);
    expect(img.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps an empty leading placeholder for ordinary workbench chats', () => {
    renderRow(makeSession({ sourceChannel: 'webchat', name: 'Local chat' }));

    const link = container.querySelector<HTMLAnchorElement>('a[href="/chat/sess-1"]')!;
    expect(link.querySelector('img')).toBeNull();
    expect(link.querySelector('span.w-6')).not.toBeNull();
    expect(link.querySelector('.sidebar-hover-fade')?.textContent).toBe('Local chat');
  });

  it('reuses the leading expand button slot for expandable channel sessions', () => {
    renderRow(
      makeSession({ key: 'sess-expand', sourceChannel: 'telegram', name: 'Telegram task' }),
      {
        'sess-expand': {
          items: [{ taskId: 'task-1', title: 'Child task', phase: 'running', activeConversationId: 'child-conv-1' }],
        },
      },
    );

    const expandButton = container.querySelector<HTMLButtonElement>(`button[aria-label="${m.sidebar.delegatedTasksExpand}"]`)!;
    const link = container.querySelector<HTMLAnchorElement>('a[href="/chat/sess-expand"]')!;

    expect(expandButton).not.toBeNull();
    expect(expandButton.getAttribute('aria-expanded')).toBe('false');
    expect(expandButton.querySelector('img[src="/channel-icons/telegram.svg"]')).not.toBeNull();
    expect(expandButton.querySelector('svg')).not.toBeNull();
    expect(link.querySelector('img')).toBeNull();
    expect(expandButton.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    act(() => {
      expandButton.click();
    });
    expect(expandButton.getAttribute('aria-expanded')).toBe('true');
  });
});
