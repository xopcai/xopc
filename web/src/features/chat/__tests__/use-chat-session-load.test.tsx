// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Message } from '@/features/chat/messages/messages.types';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import type { SessionManager } from '@/features/chat/session/session-manager';
import { useChatSessionLoad } from '@/features/chat/session/use-chat-session-load';
import { openNewChatHandoff } from '@/features/chat/session/new-chat-handoff';

vi.mock('@/features/chat/session/new-chat-handoff', () => ({
  openNewChatHandoff: vi.fn(async () => 'new-session'),
}));
vi.mock('@/features/chat/ui-surface/ui-surface-store', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/features/chat/ui-surface/ui-surface-store')>(),
  hydrateConversationUiSurfaces: vi.fn(async () => {}),
}));

const conversationId = 'agent:main:webchat:default:direct:chat_auth_error';

describe('useChatSessionLoad', () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    useChatSessionStore.setState({
      focusedConversationId: conversationId,
      initLoading: false,
      loadingHistory: new Set(),
      shellError: null,
      sessions: {},
    });
  });

  it('explicitly drops an inherited project when creating an unscoped chat', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    let createNewSession!: ReturnType<typeof useChatSessionLoad>['createNewSession'];
    function Harness() {
      ({ createNewSession } = useChatSessionLoad({
        sessionMgrRef: { current: {} as SessionManager },
        routeConversationIdRef: { current: conversationId },
        sendingRef: { current: false },
        streamingRef: { current: false },
        loadingSessionRef: { current: false },
        thinkingSupportGenRef: { current: 0 },
        navigateToSession: vi.fn(),
        resolveAgentIdForPost: () => 'main',
        detachForNewConversation: vi.fn(),
        conversationId,
        sessionAgentId: 'main',
        currentProjectId: 'inherited-project',
        hasMore: false,
      }));
      return null;
    }
    try {
      await act(async () => root.render(<Harness />));
      await act(async () => createNewSession({ forceNew: true, projectId: null }));
      expect(openNewChatHandoff).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: null, forceNew: true }));
      await act(async () => createNewSession({ forceNew: true }));
      expect(openNewChatHandoff).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 'inherited-project' }));
    } finally {
      act(() => root.unmount());
    }
  });

  it('resets /new in place instead of creating another project session', async () => {
    vi.mocked(openNewChatHandoff).mockClear();
    const container = document.createElement('div');
    const root = createRoot(container);
    const resetSession = vi.fn(async () => ({ ok: true, reset: true }));
    const detachForNewConversation = vi.fn();
    let resetCurrentSession!: ReturnType<typeof useChatSessionLoad>['resetCurrentSession'];

    function Harness() {
      ({ resetCurrentSession } = useChatSessionLoad({
        sessionMgrRef: { current: {
          resetSession,
          loadSessionAgentConfig: vi.fn(async () => { throw new Error('not needed'); }),
        } as unknown as SessionManager },
        routeConversationIdRef: { current: conversationId },
        sendingRef: { current: false },
        streamingRef: { current: false },
        loadingSessionRef: { current: false },
        thinkingSupportGenRef: { current: 0 },
        navigateToSession: vi.fn(),
        resolveAgentIdForPost: () => 'main',
        detachForNewConversation,
        conversationId,
        sessionAgentId: 'main',
        currentProjectId: 'project-with-dirty-checkout',
        hasMore: false,
      }));
      return null;
    }

    try {
      useChatSessionStore.getState().setCommittedSnapshot(conversationId, {
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: 1 }],
        hasMore: false,
      });
      await act(async () => root.render(<Harness />));
      await act(async () => resetCurrentSession());

      expect(resetSession).toHaveBeenCalledWith(conversationId);
      expect(openNewChatHandoff).not.toHaveBeenCalled();
      expect(detachForNewConversation).toHaveBeenCalledOnce();
      expect(useChatSessionStore.getState().sessions[conversationId]?.messages).toEqual([]);
    } finally {
      act(() => root.unmount());
    }
  });

  it('preserves a run error during a background transcript refresh', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const messages: Message[] = [
      { role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: 1 },
    ];
    const sessionManager = {
      loadSession: vi.fn(async () => ({
        messages,
        hasMore: false,
        name: 'Auth failure',
        nextBeforeCursor: null,
      })),
      loadSessionAgentConfig: vi.fn(async () => ({
        model: 'test/model',
        thinkingLevel: 'medium',
        reasoningLevel: 'stream',
        activityDetail: {
          default: 'on',
          override: 'stream',
          effective: 'stream',
          source: 'session' as const,
        },
        effectiveWorkspacePath: '/tmp/test',
        workingDirectoryLocked: false,
        workspaceSource: 'agent_workspace' as const,
      })),
    } as unknown as SessionManager;
    let loadSessionById: ((key: string, offset?: number) => Promise<Message[] | undefined>) | undefined;

    function Harness() {
      ({ loadSessionById } = useChatSessionLoad({
        sessionMgrRef: { current: sessionManager },
        routeConversationIdRef: { current: conversationId },
        sendingRef: { current: false },
        streamingRef: { current: false },
        loadingSessionRef: { current: false },
        thinkingSupportGenRef: { current: 0 },
        navigateToSession: vi.fn(),
        resolveAgentIdForPost: () => 'main',
        detachForNewConversation: vi.fn(),
        conversationId,
        sessionAgentId: 'main',
        currentProjectId: null,
        hasMore: false,
      }));
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });
    useChatSessionStore.getState().setShellError('provider_auth_invalid');

    await act(async () => {
      await loadSessionById?.(conversationId, 0);
    });

    expect(useChatSessionStore.getState().shellError).toBe('provider_auth_invalid');

    act(() => root.unmount());
    container.remove();
  });

  it('does not roll back a completed turn when a refresh started during streaming returns late', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const store = useChatSessionStore.getState();
    const user: Message = { role: 'user', turnId: 'run-1', content: [{ type: 'text', text: 'hello' }], timestamp: 1 };
    store.setCommittedSnapshot(conversationId, { messages: [user], hasMore: false });
    store.mutateSessionStreaming(conversationId, message => {
      message.turnId = 'run-1';
      message.content.push({ type: 'text', text: 'complete reply' });
    });
    let resolveLoad!: (data: { messages: Message[]; hasMore: boolean }) => void;
    const sessionManager = {
      loadSession: vi.fn(() => new Promise(resolve => { resolveLoad = resolve; })),
      loadSessionAgentConfig: vi.fn(),
    } as unknown as SessionManager;
    let load!: ReturnType<typeof useChatSessionLoad>;
    function Harness() {
      load = useChatSessionLoad({
        sessionMgrRef: { current: sessionManager },
        routeConversationIdRef: { current: conversationId },
        sendingRef: { current: false }, streamingRef: { current: false },
        loadingSessionRef: { current: false },
        thinkingSupportGenRef: { current: 0 }, navigateToSession: vi.fn(),
        resolveAgentIdForPost: () => 'main', detachForNewConversation: vi.fn(),
        conversationId, sessionAgentId: 'main', currentProjectId: null, hasMore: false,
      });
      return null;
    }
    try {
      act(() => root.render(<Harness />));
      const request = load.loadSessionById(conversationId);
      await vi.waitFor(() => expect(sessionManager.loadSession).toHaveBeenCalledOnce());
      const reply = useChatSessionStore.getState().sessions[conversationId].streamingMsg!;
      store.finalizeStreamingTurn(conversationId, reply);
      const committed = useChatSessionStore.getState().sessions[conversationId].messages;
      resolveLoad({ messages: [user], hasMore: false });
      await request;
      expect(useChatSessionStore.getState().sessions[conversationId].messages).toBe(committed);
      expect(sessionManager.loadSessionAgentConfig).toHaveBeenCalledOnce();
      // Replay-gap reloads use the same fence, including a response arriving after reset.
      const beforeReset = { messages: committed };
      store.setCommittedSnapshot(conversationId, { messages: [], hasMore: false });
      load.applyLoadedSessionSnapshot(conversationId, { messages: committed, hasMore: false }, beforeReset);
      expect(useChatSessionStore.getState().sessions[conversationId].messages).toEqual([]);
    } finally {
      act(() => root.unmount());
    }
  });

  it('reports a missing routed session explicitly', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const sessionManager = {
      loadSession: vi.fn(async () => {
        throw new Error('HTTP 404: Not Found');
      }),
      loadSessions: vi.fn(async () => []),
    } as unknown as SessionManager;
    let loadSessionById: ((key: string, offset?: number) => Promise<Message[] | undefined>) | undefined;

    function Harness() {
      ({ loadSessionById } = useChatSessionLoad({
        sessionMgrRef: { current: sessionManager },
        routeConversationIdRef: { current: conversationId },
        sendingRef: { current: false },
        streamingRef: { current: false },
        loadingSessionRef: { current: false },
        thinkingSupportGenRef: { current: 0 },
        navigateToSession: vi.fn(),
        resolveAgentIdForPost: () => 'main',
        detachForNewConversation: vi.fn(),
        conversationId,
        sessionAgentId: 'main',
        currentProjectId: null,
        hasMore: false,
      }));
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });
    await act(async () => {
      await loadSessionById?.(conversationId, 0);
    });

    expect(JSON.parse(useChatSessionStore.getState().shellError ?? '{}')).toMatchObject({
      kind: 'session_not_found',
      code: 'session_not_found',
    });
    expect(sessionManager.loadSessions).not.toHaveBeenCalled();

    act(() => root.unmount());
    container.remove();
  });

  it('keeps the oldest loaded pagination cursor when refreshing the tail', async () => {
    const root = createRoot(document.createElement('div'));
    const row = (timestamp: number): Message => ({ role: 'user', timestamp, turnId: `turn-${timestamp}`, content: [] });
    const sessionManager = {
      loadSession: vi.fn()
        .mockResolvedValueOnce({ messages: [row(30)], hasMore: true, nextBeforeCursor: 'tail-cursor' })
        .mockResolvedValueOnce({ messages: [row(20)], hasMore: true, nextBeforeCursor: 'older-cursor' })
        .mockResolvedValueOnce({ messages: [row(30), row(40)], hasMore: true, nextBeforeCursor: 'new-tail-cursor' })
        .mockResolvedValueOnce({ messages: [row(10)], hasMore: false }),
      loadSessionAgentConfig: vi.fn(async () => ({
        model: '', thinkingLevel: 'off', reasoningLevel: 'stream', effectiveWorkspacePath: '',
        workspaceSource: 'agent_workspace', userContextMode: 'enabled',
        activityDetail: { default: 'stream', override: null, effective: 'stream', source: 'default' },
      })),
    } as unknown as SessionManager;
    let load!: ReturnType<typeof useChatSessionLoad>;
    function Harness() {
      load = useChatSessionLoad({
        sessionMgrRef: { current: sessionManager }, routeConversationIdRef: { current: conversationId },
        sendingRef: { current: false }, streamingRef: { current: false }, loadingSessionRef: { current: false },
        thinkingSupportGenRef: { current: 0 }, navigateToSession: vi.fn(),
        resolveAgentIdForPost: () => 'main', detachForNewConversation: vi.fn(),
        conversationId, sessionAgentId: 'main', currentProjectId: null, hasMore: true,
      });
      return null;
    }
    try {
      act(() => root.render(<Harness />));
      await load.loadSessionById(conversationId);
      await load.loadSessionById(conversationId, 1, 'tail-cursor');
      await load.loadSessionById(conversationId);
      await load.loadMoreMessages();
      expect(sessionManager.loadSession).toHaveBeenLastCalledWith(conversationId, 3, 'older-cursor', undefined, expect.any(Array));
      expect(useChatSessionStore.getState().sessions[conversationId].messages.map(message => message.timestamp)).toEqual([10, 20, 30, 40]);
    } finally {
      act(() => root.unmount());
    }
  });

  it('paginates the new session immediately and ignores late pages from the previous route', async () => {
    const root = createRoot(document.createElement('div'));
    const route = { current: 'a' };
    const row = (timestamp: number): Message => ({ role: 'user', timestamp, content: [] });
    const releases = new Map<string, () => void>();
    const manager = {
      loadSession: vi.fn((key: string) => new Promise(resolve => {
        releases.set(key, () => resolve({ messages: [row(1)], hasMore: false }));
      })),
    } as unknown as SessionManager;
    const store = useChatSessionStore.getState;
    for (const id of ['a', 'b']) store().mergeCommittedFromServer(id, [row(2)], true, undefined, undefined, '1');
    let load!: ReturnType<typeof useChatSessionLoad>;
    function Harness({ id }: { id: string }) {
      load = useChatSessionLoad({
        sessionMgrRef: { current: manager }, routeConversationIdRef: route,
        sendingRef: { current: false }, streamingRef: { current: false }, loadingSessionRef: { current: false },
        thinkingSupportGenRef: { current: 0 }, navigateToSession: vi.fn(),
        resolveAgentIdForPost: () => 'main', detachForNewConversation: vi.fn(),
        conversationId: id, sessionAgentId: 'main', currentProjectId: null, hasMore: true,
      });
      return null;
    }
    try {
      act(() => root.render(<Harness id="a" />));
      const first = load.loadMoreMessages();
      await load.loadMoreMessages();
      route.current = 'b';
      act(() => root.render(<Harness id="b" />));
      const second = load.loadMoreMessages();
      await Promise.resolve();
      expect(manager.loadSession).toHaveBeenCalledTimes(2);
      expect(store().loadingHistory).toEqual(new Set(['a', 'b']));
      releases.get('a')!();
      await first;
      expect(store().loadingHistory).toEqual(new Set(['b']));
      expect(store().sessions.a.messages).toHaveLength(1);
      releases.get('b')!();
      await second;
      expect(store().loadingHistory.size).toBe(0);
      expect(store().sessions.b.messages.map(message => message.timestamp)).toEqual([1, 2]);
    } finally { act(() => root.unmount()); }
  });

  it('requests configuration before history resolves instead of adding a second network round trip', async () => {
    const root = createRoot(document.createElement('div'));
    let resolveHistory!: (value: { messages: Message[]; hasMore: boolean }) => void;
    const manager = {
      loadSession: vi.fn(() => new Promise(resolve => { resolveHistory = resolve; })),
      loadSessionAgentConfig: vi.fn(async () => ({ model: '', thinkingLevel: 'off' })),
    } as unknown as SessionManager;
    let load!: ReturnType<typeof useChatSessionLoad>;
    function Harness() {
      load = useChatSessionLoad({
        sessionMgrRef: { current: manager }, routeConversationIdRef: { current: conversationId },
        sendingRef: { current: false }, streamingRef: { current: false }, loadingSessionRef: { current: false },
        thinkingSupportGenRef: { current: 0 }, navigateToSession: vi.fn(),
        resolveAgentIdForPost: () => 'main', detachForNewConversation: vi.fn(),
        conversationId, sessionAgentId: 'main', currentProjectId: null, hasMore: false,
      });
      return null;
    }
    try {
      act(() => root.render(<Harness />));
      const request = load.loadSessionById(conversationId);
      await vi.waitFor(() => expect(manager.loadSessionAgentConfig).toHaveBeenCalledOnce());
      expect(manager.loadSession).toHaveBeenCalledOnce();
      resolveHistory({ messages: [], hasMore: false });
      await request;
      expect(useChatSessionStore.getState().sessions[conversationId].historyStatus).toBe('ready');
    } finally { act(() => root.unmount()); }
  });

  it('loads the selected session while an old request is pending and ignores its late error', async () => {
    const root = createRoot(document.createElement('div'));
    let rejectOld!: (error: Error) => void;
    const route = { current: 'old' };
    const manager = {
      loadSession: vi.fn((key: string) => key === 'old'
        ? new Promise((_resolve, reject) => { rejectOld = reject; })
        : Promise.resolve({ messages: [], hasMore: false })),
      loadSessionAgentConfig: vi.fn(async () => ({ model: '', thinkingLevel: 'off' })),
      loadSessions: vi.fn(),
    } as unknown as SessionManager;
    let load!: ReturnType<typeof useChatSessionLoad>;
    function Harness() {
      load = useChatSessionLoad({
        sessionMgrRef: { current: manager }, routeConversationIdRef: route,
        sendingRef: { current: false }, streamingRef: { current: false }, loadingSessionRef: { current: false },
        thinkingSupportGenRef: { current: 0 }, navigateToSession: vi.fn(),
        resolveAgentIdForPost: () => 'main', detachForNewConversation: vi.fn(),
        conversationId: 'selected', sessionAgentId: 'main', currentProjectId: null, hasMore: false,
      });
      return null;
    }
    try {
      act(() => root.render(<Harness />));
      const old = load.loadSessionById('old');
      await Promise.resolve();
      route.current = 'selected';
      useChatSessionStore.setState({ focusedConversationId: 'selected' });
      await load.loadSessionById('selected');
      expect(useChatSessionStore.getState().sessions.selected.historyStatus).toBe('ready');
      rejectOld(new Error('HTTP 404: gone'));
      await old;
      expect(useChatSessionStore.getState().shellError).toBeNull();
      expect(manager.loadSessions).not.toHaveBeenCalled();
      expect(useChatSessionStore.getState().sessions.old.historyStatus).toBe('unknown');
    } finally { act(() => root.unmount()); }
  });

  it('applies a workspace override and refreshes the effective workspace', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const sessionManager = {
      patchSessionAgentConfig: vi.fn(async () => {}),
      loadSessionAgentConfig: vi.fn(async () => ({
        model: '',
        thinkingLevel: 'medium',
        reasoningLevel: 'on',
        activityDetail: {
          default: 'on',
          override: null,
          effective: 'on',
          source: 'default' as const,
        },
        effectiveWorkspacePath: '/Users/example/projects/next',
        workingDirectoryLocked: true,
        workspaceSource: 'session_override' as const,
      })),
    } as unknown as SessionManager;
    let onSessionWorkingDirectoryChange: ((path: string) => Promise<void>) | undefined;

    function Harness() {
      ({ onSessionWorkingDirectoryChange } = useChatSessionLoad({
        sessionMgrRef: { current: sessionManager },
        routeConversationIdRef: { current: conversationId },
        sendingRef: { current: false },
        streamingRef: { current: false },
        loadingSessionRef: { current: false },
        thinkingSupportGenRef: { current: 0 },
        navigateToSession: vi.fn(),
        resolveAgentIdForPost: () => 'main',
        detachForNewConversation: vi.fn(),
        conversationId,
        sessionAgentId: 'main',
        currentProjectId: null,
        hasMore: false,
      }));
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });
    await act(async () => {
      await onSessionWorkingDirectoryChange?.('  /Users/example/projects/next  ');
    });

    expect(sessionManager.patchSessionAgentConfig).toHaveBeenCalledWith(conversationId, {
      workingDirectory: '/Users/example/projects/next',
    });
    expect(useChatSessionStore.getState().sessions[conversationId]).toMatchObject({
      effectiveWorkspacePath: '/Users/example/projects/next',
      workspaceSource: 'session_override',
    });

    act(() => root.unmount());
    container.remove();
  });
});
