// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatPageHeaderRegistration } from '@/features/chat/chat-page-header-registration';
import { useLocaleStore } from '@/stores/locale-store';
import { usePageHeaderStore } from '@/stores/page-header-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';
import { useSideChatStore } from '@/stores/side-chat-store';

vi.mock('@/features/chat/context/use-session-context', () => ({
  useSessionContext: (conversationId: string) => ({
    data: { conversationId, work: {}, sources: [], unavailableSections: [], environment: { kind: 'local_checkout', rootPath: '/Users/example/projects/xopc', available: true } },
    mutate: vi.fn(),
  }),
}));

const emptyHeader = {
  startExtra: null,
  main: null,
  end: null,
};

function HeaderEnd() {
  const end = usePageHeaderStore((state) => state.end);
  return <>{end}</>;
}

function HeaderMain() {
  const main = usePageHeaderStore((state) => state.main);
  return <>{main}</>;
}

describe('ChatPageHeaderRegistration', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    window.matchMedia ??= () => ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
    usePageHeaderStore.setState(emptyHeader);
    useLocaleStore.setState({ language: 'en' });
    useRightWorkspaceStore.setState({ panes: {}, scope: 'new', panelOpen: false, conversationIdOverride: null });
    useSideChatStore.setState({ panes: {}, tabs: [], pendingCreate: null });
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    usePageHeaderStore.setState(emptyHeader);
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
  });

  it('renders the full inline chat toolbar without replacing the page header', () => {
    const pageTitle = <span>Automations</span>;
    usePageHeaderStore.setState({ main: pageTitle });
    act(() => root.render(<MemoryRouter><ChatPageHeaderRegistration inline conversationId="task-chat"
      chatHeadline="Task conversation" chatAgents={[]} showChatAgentSelector={false} chatAgentId="main"
      onChatAgentChange={() => {}} chatAgentDisabled={false} hasMessages /></MemoryRouter>));
    expect(container.querySelector('header h1')?.textContent).toBe('Task conversation');
    expect(container.querySelector('header h1 button')).toBeNull();
    expect(container.querySelector('header [aria-label="Chat info"]')?.previousElementSibling?.getAttribute('aria-label')).toBe('Conversation actions');
    expect(container.querySelector('[aria-label="Open workspace tools"]')).not.toBeNull();
    expect(usePageHeaderStore.getState().main).toBe(pageTitle);
    act(() => (container.querySelector('[aria-label="Open workspace tools"]') as HTMLButtonElement).click());
    expect(useRightWorkspaceStore.getState().conversationIdOverride).toBe('task-chat');
    expect(useRightWorkspaceStore.getState().panes['task-chat']?.open).toBe(true);
    act(() => root.render(<MemoryRouter />));
    expect(usePageHeaderStore.getState().main).toBe(pageTitle);
  });

  it('does not clear the shell header while replacing chat session details', () => {
    const states: boolean[] = [];
    const unsubscribe = usePageHeaderStore.subscribe((state) => {
      states.push(state.main === null);
    });

    act(() => {
      root.render(
        <MemoryRouter>
          <ChatPageHeaderRegistration
            chatHeadline="New chat"
            chatAgents={[]}
            showChatAgentSelector={false}
            chatAgentId="main"
            onChatAgentChange={() => {}}
            chatAgentDisabled
          />
        </MemoryRouter>,
      );
    });

    states.length = 0;

    act(() => {
      root.render(
        <MemoryRouter>
          <ChatPageHeaderRegistration
            chatHeadline="Project planning"
            chatAgents={[]}
            showChatAgentSelector={false}
            chatAgentId="main"
            onChatAgentChange={() => {}}
            chatAgentDisabled={false}
          />
        </MemoryRouter>,
      );
    });

    unsubscribe();
    expect(states).toEqual([false]);
  });

  it('keeps one context and workspace control through repeated session switches', () => {
    for (const conversationId of ['session-1', 'session-2', 'session-3', 'session-1']) {
      act(() => {
        root.render(
          <MemoryRouter>
            <ChatPageHeaderRegistration
              chatHeadline={conversationId}
              chatAgents={[]}
              showChatAgentSelector={false}
              chatAgentId="main"
              onChatAgentChange={() => {}}
              chatAgentDisabled={false}
              conversationId={conversationId}
              workspacePath="/Users/example/projects/xopc"
              onWorkspaceChange={async () => {}}
            />
            <HeaderEnd />
          </MemoryRouter>,
        );
      });

      expect(container.querySelectorAll('[aria-label="Chat info"]')).toHaveLength(1);
      const alreadyOpen = useRightWorkspaceStore.getState().panes[conversationId]?.open === true;
      expect(container.querySelectorAll('[aria-label="Open workspace tools"]')).toHaveLength(alreadyOpen ? 0 : 1);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      if (!alreadyOpen) act(() => container.querySelector<HTMLButtonElement>('[aria-label="Open workspace tools"]')!.click());
      expect(useRightWorkspaceStore.getState().panes[conversationId]?.open).toBe(true);
      act(() => container.querySelector<HTMLButtonElement>('[aria-label="Chat info"]')!.click());
      expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    }
  });

  it('opens tools and places directory selection inside session info', () => {
    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/chat/session-1']}>
          <Routes>
            <Route
              path="/chat/:conversationId"
              element={(
                <>
                  <ChatPageHeaderRegistration
                    chatHeadline="Project planning"
                    chatAgents={[]}
                    showChatAgentSelector={false}
                    chatAgentId="main"
                    onChatAgentChange={() => {}}
                    chatAgentDisabled={false}
                    conversationId="session-1"
                    workspacePath="/Users/example/projects/xopc"
                    canChangeWorkspace
                    onWorkspaceChange={async () => {}}
                  />
                  <HeaderEnd />
                </>
              )}
            />
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(container.querySelector('[aria-label="Open workspace tools"]')).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const projectFilesButton = document.querySelector<HTMLButtonElement>(
      '[aria-label="Open workspace tools"]',
    );
    const chooseFolderButton = document.querySelector<HTMLButtonElement>(
      '[aria-label="Choose folder…"]',
    );
    expect(projectFilesButton).not.toBeNull();
    expect(projectFilesButton?.title).toBe('Open workspace tools');
    expect(chooseFolderButton).toBeNull();

    act(() => projectFilesButton?.click());
    expect(useRightWorkspaceStore.getState()).toMatchObject({
      panelOpen: true,
      conversationIdOverride: 'session-1',
    });
    expect(useRightWorkspaceStore.getState().panes['session-1'].tabs[0]?.kind).toBe('home');
    expect(container.querySelector('[aria-label="Open workspace tools"]')).toBeNull();
    expect(container.querySelector('[aria-label="Chat info"]')).not.toBeNull();
    act(() => useRightWorkspaceStore.getState().setOpen(false, 'session-1'));
    expect(container.querySelector('[aria-label="Open workspace tools"]')).not.toBeNull();
    act(() => useRightWorkspaceStore.getState().openFiles('session-1'));
    expect(container.querySelector('[aria-label="Open workspace tools"]')).toBeNull();

    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Chat info"]')!.click());
    expect(document.querySelector('[role="dialog"] [aria-label="Choose folder…"]')).not.toBeNull();
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Chat info"]')!.click());
    act(() => { useRightWorkspaceStore.getState().openBrowser('https://example.test', 'session-1'); });
    const activeId = useRightWorkspaceStore.getState().panes['session-1'].activeId;
    expect(container.querySelector('[aria-label="Open workspace tools"]')).toBeNull();
    act(() => useRightWorkspaceStore.getState().setOpen(false, 'session-1'));
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Open workspace tools"]')!.click());
    expect(useRightWorkspaceStore.getState().panes['session-1'].tabs.find(t => t.id === useRightWorkspaceStore.getState().panes['session-1'].activeId)?.kind).toBe('home');
    expect(container.querySelector('[aria-label="Open workspace tools"]')).toBeNull();
    expect(useRightWorkspaceStore.getState().panes['session-1'].open).toBe(true);
    expect(useRightWorkspaceStore.getState().panes['session-1'].tabs.some(t => t.id === activeId)).toBe(true);
    expect(useRightWorkspaceStore.getState().panes['session-1'].tabs.filter(t => t.kind === 'home')).toHaveLength(1);
  });

  it('opens tools before a session is created', () => {
    useRightWorkspaceStore.setState({ conversationIdOverride: 'previous-session' });
    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/chat/new?projectId=project-1']}>
          <Routes>
            <Route path="/chat/:conversationId" element={(
              <>
                <ChatPageHeaderRegistration
                  chatHeadline="New chat"
                  chatAgents={[]}
                  showChatAgentSelector={false}
                  chatAgentId="main"
                  onChatAgentChange={() => {}}
                  chatAgentDisabled={false}
                  projectId="project-1"
                  context={{ project: { id: 'project-1', name: 'Project', workspaceRoot: '/repo/project' } }}
                  onWorkspaceChange={async () => {}}
                />
                <HeaderEnd />
              </>
            )} />
          </Routes>
        </MemoryRouter>,
      );
    });
    const button = container.querySelector<HTMLButtonElement>('[aria-label="Open workspace tools"]');
    expect(button).not.toBeNull();
    expect(container.querySelector('[aria-label="Conversation actions"]')).toBeNull();
    expect(button?.disabled).toBe(false);
    expect(button?.title).toBe('Open workspace tools');
    act(() => button!.click());
    expect(useRightWorkspaceStore.getState()).toMatchObject({ panelOpen: true, conversationIdOverride: null });
  });

  it('prepares and opens a terminal before the first project message', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { platform: 'darwin', terminal: {} },
    });
    const prepareTerminalSession = vi.fn(async () => 'created-session');
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/chat/new?projectId=project-1']}>
          <Routes>
            <Route path="/chat/:conversationId" element={(
              <>
                <ChatPageHeaderRegistration
                  chatHeadline="New code chat"
                  chatAgents={[]}
                  showChatAgentSelector={false}
                  chatAgentId="coder"
                  onChatAgentChange={() => {}}
                  chatAgentDisabled={false}
                  projectId="project-1"
                  prepareTerminalSession={prepareTerminalSession}
                />
                <HeaderEnd />
              </>
            )} />
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(container.querySelector('[aria-label="Open terminal"]')).toBeNull();
    await act(async () => {
      useRightWorkspaceStore.getState().openTools('new');
      window.dispatchEvent(new Event('workspace-open-terminal'));
    });

    expect(prepareTerminalSession).toHaveBeenCalledOnce();
    const createdPane = useRightWorkspaceStore.getState().panes['created-session'];
    expect(createdPane?.open).toBe(true);
    expect(createdPane?.tabs).toHaveLength(1);
    expect(createdPane?.tabs[0]?.kind).toBe('terminal');
  });

  it('keeps project files available while directory selection is locked', () => {
    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/chat/session-1']}>
          <Routes>
            <Route
              path="/chat/:conversationId"
              element={(
                <>
                  <ChatPageHeaderRegistration
                    chatHeadline="Project planning"
                    chatAgents={[]}
                    showChatAgentSelector={false}
                    chatAgentId="main"
                    onChatAgentChange={() => {}}
                    chatAgentDisabled={false}
                    conversationId="session-1"
                    workspacePath="/Users/example/projects/xopc"
                    canChangeWorkspace={false}
                    workspaceDisabled
                    onWorkspaceChange={async () => {}}
                  />
                  <HeaderEnd />
                </>
              )}
            />
          </Routes>
        </MemoryRouter>,
      );
    });

    const projectFilesButton = document.querySelector<HTMLButtonElement>(
      '[aria-label="Open workspace tools"]',
    );
    expect(projectFilesButton).not.toBeNull();
    expect(projectFilesButton?.disabled).toBe(false);
    expect(document.querySelector('[aria-label="Choose folder…"]')).toBeNull();

    act(() => projectFilesButton?.click());
    expect(useRightWorkspaceStore.getState()).toMatchObject({
      panelOpen: true,
      conversationIdOverride: 'session-1',
    });
  });

  it('opens conversation search through the menu after it closes', async () => {
    const find = vi.fn();
    await act(async () => root.render(<MemoryRouter>
      <ChatPageHeaderRegistration chatHeadline="Search" chatAgents={[]} showChatAgentSelector={false}
        chatAgentId="main" onChatAgentChange={() => {}} chatAgentDisabled={false}
        conversationId="session-1" hasMessages onFindOpen={find} />
      <HeaderMain />
      <HeaderEnd />
    </MemoryRouter>));
    const menu = container.querySelector<HTMLButtonElement>('[aria-label="Conversation actions"][aria-haspopup="menu"]')!;
    expect(container.querySelector('h1')?.textContent).toBe('Search');
    expect(container.querySelector('h1 button')).toBeNull();
    await act(async () => menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(document.querySelector('[role="menu"]')?.getAttribute('data-align')).toBe('end');
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('Find in conversation'))!;
    expect(item).toBeDefined();
    await act(async () => item.click());
    await act(async () => { await vi.waitFor(() => expect(find).toHaveBeenCalledOnce()); });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(menu);
  });

  it.each([
    { pinned: undefined, editPrefix: [], hasLifecycle: false },
    { pinned: false, editPrefix: ['Pin', 'Rename'], hasLifecycle: true },
    { pinned: true, editPrefix: ['Unpin', 'Rename'], hasLifecycle: true },
  ])('shows the editing actions for the current pin state ($pinned)', async ({ pinned, editPrefix, hasLifecycle }) => {
    await act(async () => root.render(<MemoryRouter>
      <ChatPageHeaderRegistration chatHeadline="Project planning" chatAgents={[]} showChatAgentSelector={false}
        chatAgentId="main" onChatAgentChange={() => {}} chatAgentDisabled={false}
        conversationId="session-1" pinned={pinned} />
      <HeaderEnd />
    </MemoryRouter>));

    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Conversation actions"]')!;
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    const labels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(item => item.textContent ?? '');
    expect(labels.slice(0, editPrefix.length)).toEqual(editPrefix);
    expect(labels).toContain('Share conversation');
    expect(labels).toContain('Copy');
    expect(labels).toContain('Scheduled follow-up');
    expect(labels.includes('Archive chat')).toBe(hasLifecycle);
    expect(labels.includes('Delete chat')).toBe(hasLifecycle);
  });

  it('places conversation actions just before session info while retaining the side chat shortcut', () => {
    const renderHeader = (hasMessages: boolean) => {
      act(() => {
        root.render(
          <MemoryRouter initialEntries={['/chat/session-1']}>
            <ChatPageHeaderRegistration
              chatHeadline="Project planning"
              chatAgents={[]}
              showChatAgentSelector={false}
              chatAgentId="main"
              onChatAgentChange={() => {}}
              chatAgentDisabled={false}
              conversationId="session-1"
              hasMessages={hasMessages}
            />
            <HeaderEnd />
          </MemoryRouter>,
        );
      });
    };

    renderHeader(false);
    expect(container.querySelector('[aria-label="Open side chat"]')).toBeNull();

    renderHeader(true);
    expect(container.querySelector('[aria-label="Open side chat"]')).toBeNull();
    expect(container.querySelectorAll('button')).toHaveLength(3);
    const sessionInfo = container.querySelector('[aria-label="Chat info"]');
    expect(sessionInfo?.previousElementSibling?.getAttribute('aria-label')).toBe('Conversation actions');
    expect(container.querySelector('[aria-label="Open workspace tools"]')).not.toBeNull();

    act(() => window.dispatchEvent(new KeyboardEvent('keydown', {
      ctrlKey: true,
      key: 'b',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })));
    expect(useSideChatStore.getState().panes['session-1']?.open).toBe(true);
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'b', shiftKey: true, bubbles: true, cancelable: true })));
    expect(useSideChatStore.getState().panes['session-1']?.open).toBe(false);
  });

  it('shows a running dot on the collapsed workspace trigger and opens the active side chat on click', () => {
    useSideChatStore.setState({
      panes: { 'session-1': { open: false, activeId: 'side-run' } },
      tabs: [
        { id: 'side-run', parentConversationId: 'session-1', title: 'Side chat', runId: 'run-1' },
      ],
    });
    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/chat/session-1']}>
          <ChatPageHeaderRegistration
            chatHeadline="Project planning"
            chatAgents={[]}
            showChatAgentSelector={false}
            chatAgentId="main"
            onChatAgentChange={() => {}}
            chatAgentDisabled={false}
            conversationId="session-1"
            hasMessages
          />
          <HeaderEnd />
        </MemoryRouter>,
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>('[data-workspace-trigger]');
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute('aria-label')).toContain('Side chat is still responding');
    expect(trigger?.querySelector('[data-side-chat-running-indicator="running"]')).not.toBeNull();

    act(() => trigger!.click());
    expect(useRightWorkspaceStore.getState().panes['session-1']?.open).toBe(true);
    expect(useRightWorkspaceStore.getState().panes['session-1']?.activeId).toBe('side:side-run');
    expect(useSideChatStore.getState().panes['session-1']).toEqual({ open: true, activeId: 'side-run' });
  });

  it('does not render Send to Ada in the header or menu for standalone external-agent sessions', () => {
    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/chat/standalone-ext']}>
          <ChatPageHeaderRegistration
            chatHeadline="Standalone Codex"
            chatAgents={[{ id: 'codex', name: 'Codex', execution: 'codex' }]}
            showChatAgentSelector={false}
            chatAgentId="codex"
            onChatAgentChange={() => {}}
            chatAgentDisabled={false}
            conversationId="standalone-ext"
            hasMessages
          />
          <HeaderEnd />
        </MemoryRouter>,
      );
    });

    // No standalone "Send to Ada" button in the top header
    expect(container.textContent).not.toContain('Send to Ada');

    const menuButton = container.querySelector<HTMLButtonElement>('button[aria-label="Conversation actions"]');
    expect(menuButton).not.toBeNull();
    act(() => {
      menuButton!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }));
    });
    expect(document.body.textContent).not.toContain('Summarize & send to Ada');
  });

  it('shows Summarize & send to Ada inside the session menu only when originated or jumped from Ada', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({
        ok: true,
        targetConversationId: 'ada-main',
        entryId: 'entry-1',
        changedFiles: [{ path: 'src/a.ts', status: 'modified' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );

    const openMenuAndReadText = () => {
      const menuButton = container.querySelector<HTMLButtonElement>('button[aria-label="Conversation actions"]');
      expect(menuButton).not.toBeNull();
      act(() => {
        menuButton!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, ctrlKey: false }));
      });
      return document.body.textContent ?? '';
    };

    try {
      // 1. Originated from Ada (persisted lineage) -> present in menu, absent from header bar
      act(() => {
        root.render(
          <MemoryRouter initialEntries={['/chat/from-ada']}>
            <Routes>
              <Route path="/chat/:conversationId" element={(
                <>
                  <ChatPageHeaderRegistration
                    chatHeadline="Delegated Codex"
                    chatAgents={[{ id: 'codex', name: 'Codex', execution: 'codex' }]}
                    showChatAgentSelector={false}
                    chatAgentId="codex"
                    onChatAgentChange={() => {}}
                    chatAgentDisabled={false}
                    conversationId="from-ada"
                    originatedFromAssistant
                    hasMessages
                  />
                  <HeaderEnd />
                </>
              )} />
              <Route path="/assistant" element={<div data-assistant-home>Ada Home</div>} />
            </Routes>
          </MemoryRouter>,
        );
      });

      expect(container.textContent).not.toContain('Send to Ada');
      expect(openMenuAndReadText()).toContain('Summarize & send to Ada');

      const menuItem = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((el) => el.textContent?.includes('Summarize & send to Ada'));
      expect(menuItem).toBeDefined();

      await act(async () => {
        menuItem!.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/sessions/from-ada/handoff-back-to-assistant'),
        expect.objectContaining({ method: 'POST' }),
      );
      expect(container.querySelector('[data-assistant-home]')?.textContent).toBe('Ada Home');

      // 2. Navigated via link from /assistant -> also eligible
      act(() => {
        root.render(
          <MemoryRouter key="jumped" initialEntries={[{ pathname: '/chat/jumped-chat', state: { linkedChatOrigin: '/assistant' } }]}>
            <ChatPageHeaderRegistration
              chatHeadline="Linked Chat"
              chatAgents={[]}
              showChatAgentSelector={false}
              chatAgentId="main"
              onChatAgentChange={() => {}}
              chatAgentDisabled={false}
              conversationId="jumped-chat"
              hasMessages
            />
            <HeaderEnd />
          </MemoryRouter>,
        );
      });
      expect(openMenuAndReadText()).toContain('Summarize & send to Ada');

      // 3. Ada's own page -> never shown
      act(() => {
        root.render(
          <MemoryRouter key="ada" initialEntries={[{ pathname: '/assistant', state: { linkedChatOrigin: '/assistant' } }]}>
            <ChatPageHeaderRegistration
              personal
              originatedFromAssistant
              chatHeadline="Ada"
              chatAgents={[]}
              showChatAgentSelector={false}
              chatAgentId="ada"
              onChatAgentChange={() => {}}
              chatAgentDisabled={false}
              conversationId="ada-main"
              hasMessages
            />
            <HeaderEnd />
          </MemoryRouter>,
        );
      });
      expect(openMenuAndReadText()).not.toContain('Summarize & send to Ada');
    } finally {
      fetchMock.mockRestore();
    }
  });
});
