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
      loadingMore: false,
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
    vi.advanceTimersByTime(40);
    cancelSessionPrefetch('chat-b');
    vi.advanceTimersByTime(100);

    expect(mocks.loadSession).not.toHaveBeenCalled();
    expect(mocks.loadSessionAgentConfig).not.toHaveBeenCalled();
    expect(mocks.getSessionDetail).not.toHaveBeenCalled();
  });

  it('warms history, agent config, and limit=0 metadata without changing focus', async () => {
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
    mocks.getSessionDetail.mockResolvedValue({ key: 'chat-b', messages: [] });

    prefetchChatSession('chat-b');
    await vi.runAllTimersAsync();

    expect(mocks.loadSession).toHaveBeenCalledWith('chat-b', 0, undefined, undefined, undefined);
    expect(mocks.loadSessionAgentConfig).toHaveBeenCalledWith('chat-b');
    expect(mocks.getSessionDetail).toHaveBeenCalledWith('chat-b', { limit: 0 });
    expect(useChatSessionStore.getState().focusedConversationId).toBe('active-chat');
    const slice = useChatSessionStore.getState().sessions['chat-b'];
    expect(slice?.historyStatus).toBe('ready');
    expect(slice?.name).toBe('Large session');
    expect(slice?.model).toBe('openai/gpt-5');
    expect(slice?.beforeCursor).toBe('42');
    expect(slice?.messages).toHaveLength(1);
  });

  it('skips prefetching the currently focused conversation', () => {
    prefetchChatSession('active-chat');
    expect(mocks.loadSession).not.toHaveBeenCalled();
    expect(mocks.getSessionDetail).not.toHaveBeenCalled();
  });
});
