// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadSession: vi.fn(),
  loadSessionAgentConfig: vi.fn(),
  getSessionDetail: vi.fn(),
}));

vi.mock('@/features/chat/session/session-manager', () => ({
  SessionManager: class {
    loadSession = mocks.loadSession;
    loadSessionAgentConfig = mocks.loadSessionAgentConfig;
  },
}));

vi.mock('@/features/sessions/session-api', () => ({
  getSessionDetail: mocks.getSessionDetail,
}));

import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import {
  cancelSessionPrefetch,
  noteSidebarScroll,
  pendingChatHistory,
  prefetchChatSession,
  resetSessionPrefetchState,
  scheduleSessionPrefetch,
} from '@/features/chat/session/session-prefetch';
import { useGatewayStore } from '@/stores/gateway-store';

describe('session prefetch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetSessionPrefetchState();
    mocks.loadSession.mockReset();
    mocks.loadSessionAgentConfig.mockReset();
    mocks.getSessionDetail.mockReset();
    useGatewayStore.setState({ conversationId: 'gw-token' });
    useChatSessionStore.setState({
      focusedConversationId: 'active-chat',
      initLoading: false,
      loadingHistory: new Set(),
      shellError: null,
      sessions: {},
    });
  });

  afterEach(() => {
    resetSessionPrefetchState();
    vi.useRealTimers();
  });

  it('cancels scheduled hover prefetch if pointer leaves before the dwell window', () => {
    scheduleSessionPrefetch('chat-b');
    vi.advanceTimersByTime(25);
    cancelSessionPrefetch('chat-b');
    vi.advanceTimersByTime(100);

    expect(mocks.loadSession).not.toHaveBeenCalled();
    expect(mocks.loadSessionAgentConfig).not.toHaveBeenCalled();
    expect(mocks.getSessionDetail).not.toHaveBeenCalled();
  });

  it('suppresses hover during scrolling and after virtual rows unmount without delaying focus', async () => {
    mocks.loadSession.mockResolvedValue({ messages: [], hasMore: false });
    mocks.loadSessionAgentConfig.mockResolvedValue({ configVersion: 1 });
    const link = document.createElement('a');
    document.body.append(link);
    scheduleSessionPrefetch('before', link);
    noteSidebarScroll();
    scheduleSessionPrefetch('passing', link);
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.loadSession).not.toHaveBeenCalled();
    scheduleSessionPrefetch('keyboard');
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.loadSession).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    scheduleSessionPrefetch('settled', link);
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.loadSession).toHaveBeenCalledTimes(2);
    scheduleSessionPrefetch('removed', link);
    link.remove();
    await vi.advanceTimersByTimeAsync(50);
    expect(mocks.loadSession).toHaveBeenCalledTimes(2);
  });

  it('only suspends a matching route briefly while its history request is in flight', async () => {
    let finish!: () => void;
    mocks.loadSession.mockReturnValue(new Promise<void>(resolve => { finish = resolve; })
      .then(() => ({ messages: [], hasMore: false })));
    mocks.loadSessionAgentConfig.mockResolvedValue({ model: 'test', configVersion: 1 });
    const history = prefetchChatSession('chat-b');
    const pending = pendingChatHistory('chat-b');
    expect(pending).toBeDefined();
    expect(pendingChatHistory('chat-b')).toBe(pending);
    expect(pendingChatHistory('chat-c')).toBeUndefined();
    useGatewayStore.setState({ conversationId: 'another-owner' });
    expect(pendingChatHistory('chat-b')).toBeUndefined();
    useGatewayStore.setState({ conversationId: 'gw-token' });
    await vi.advanceTimersByTimeAsync(48);
    await pending;
    expect(pendingChatHistory('chat-b')).toBeUndefined();
    expect(useChatSessionStore.getState().sessions['chat-b']?.historyStatus).not.toBe('ready');
    finish();
    await history;
    expect(useChatSessionStore.getState().sessions['chat-b'].historyStatus).toBe('ready');
  });

  it('warms history and config without changing focus or duplicating the page metadata request', async () => {
    mocks.loadSession.mockResolvedValue({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: 1 }],
      hasMore: true,
      name: 'Large session',
      nextBeforeCursor: '42',
    });
    mocks.loadSessionAgentConfig.mockResolvedValue({
      model: 'openai/gpt-5',
      configVersion: 3,
      thinkingLevel: 'medium',
      activityDetail: { default: 'on', override: null, effective: 'on', source: 'default' },
      effectiveWorkspacePath: '/tmp/ws',
      workingDirectoryLocked: false,
      workspaceSource: 'agent_default_root',
      userContextMode: 'enabled',
    });

    prefetchChatSession('chat-b');
    await vi.runAllTimersAsync();

    expect(mocks.loadSession).toHaveBeenCalledWith('chat-b', 0, undefined, undefined, undefined);
    expect(mocks.loadSessionAgentConfig).toHaveBeenCalledWith('chat-b');
    expect(mocks.getSessionDetail).not.toHaveBeenCalled();
    expect(useChatSessionStore.getState().focusedConversationId).toBe('active-chat');
    const slice = useChatSessionStore.getState().sessions['chat-b'];
    expect(slice?.historyStatus).toBe('ready');
    expect(slice?.name).toBe('Large session');
    expect(slice?.model).toBe('openai/gpt-5');
    expect(slice?.beforeCursor).toBe('42');
    expect(slice?.messages).toHaveLength(1);
  });

  it('lets an overlapping foreground load commit the shared history exactly once', async () => {
    mocks.loadSession.mockResolvedValue({ messages: [], hasMore: false, name: 'Prefetch' });
    mocks.loadSessionAgentConfig.mockResolvedValue({ model: 'test', configVersion: 1 });
    prefetchChatSession('chat-b');
    useChatSessionStore.getState().setSessionHistoryStatus('chat-b', 'loading');
    await vi.runAllTimersAsync();
    expect(useChatSessionStore.getState().sessions['chat-b'].historyStatus).toBe('loading');
  });

  it('signals direct-link history readiness without waiting for configuration', async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    mocks.loadSession.mockResolvedValue({ messages: [], hasMore: false });
    mocks.loadSessionAgentConfig.mockReturnValue(pending.then(() => ({ model: 'test' })));
    await prefetchChatSession('chat-b');
    await pendingChatHistory('chat-b');
    expect(pendingChatHistory('chat-b')).toBeUndefined();
    expect(useChatSessionStore.getState().sessions['chat-b'].historyStatus).toBe('ready');
    release();
    await vi.runAllTimersAsync();
  });

  it('bounds resident histories when hovering many rows without switching', async () => {
    mocks.loadSession.mockResolvedValue({ messages: [], hasMore: false });
    mocks.loadSessionAgentConfig.mockResolvedValue({ model: 'test', configVersion: 1 });
    for (let i = 0; i < 12; i++) {
      prefetchChatSession('hover-' + i);
      await vi.runAllTimersAsync();
    }
    const state = useChatSessionStore.getState();
    expect(state.focusedConversationId).toBe('active-chat');
    expect(Object.keys(state.sessions)).toHaveLength(4);
    expect(state.sessions['hover-11'].historyStatus).toBe('ready');
  });

  it('skips prefetching the currently focused conversation', () => {
    prefetchChatSession('active-chat');
    expect(mocks.loadSession).not.toHaveBeenCalled();
    expect(mocks.getSessionDetail).not.toHaveBeenCalled();
  });
});
