// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('swr', () => ({
  default: (key: unknown) => {
    if (Array.isArray(key) && key[0] === 'gateway-chat-agents') {
      return {
        data: {
          defaultId: 'main',
          items: [
            { id: 'main', name: 'Main Assistant' },
            { id: 'codex', name: 'Codex', execution: 'codex' },
          ],
        },
        mutate: vi.fn(),
      };
    }
    return { data: undefined, mutate: vi.fn() };
  },
}));

vi.mock('@/features/chat/session/chat-session-agent-context', () => ({
  useChatSessionAgentContext: (conversationId: string | null) => ({
    data: conversationId ? { agentId: 'main', projectId: 'proj-1' } : undefined,
  }),
}));

vi.mock('@/stores/gateway-store', () => ({
  useGatewayStore: (selector: (s: { conversationId: string }) => unknown) =>
    selector({ conversationId: 'test-token' }),
}));

import { useChatSessionAgents } from '../use-chat-session-agents';

describe('useChatSessionAgents handoff confirmation vs immediate switch', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const navigate = vi.fn();

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    window.localStorage.clear();
    navigate.mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('switches immediately without opening handoff state when session has no messages', () => {
    let latest: ReturnType<typeof useChatSessionAgents> | undefined;

    function Harness() {
      const ref = useRef<string | null>(null);
      latest = useChatSessionAgents({
        navigate,
        conversationIdRef: ref,
        conversationId: null,
        isNewRoute: true,
        hasMessages: false,
        locationState: null,
        locationSearch: '',
      });
      return null;
    }

    act(() => root.render(<Harness />));
    act(() => latest!.onChatAgentChange('codex'));

    expect(latest!.pendingHandoffTargetAgentId).toBeNull();
    expect(navigate).toHaveBeenCalledWith(
      '/chat/new',
      expect.objectContaining({
        state: expect.objectContaining({ agentId: 'codex', forceNewChat: true }),
      }),
    );
  });

  it('stages pendingHandoffTargetAgentId when active session already has messages, supporting cancel, blank chat, and handoff navigation', () => {
    let latest: ReturnType<typeof useChatSessionAgents> | undefined;

    function Harness() {
      const ref = useRef<string | null>('conv-existing');
      latest = useChatSessionAgents({
        navigate,
        conversationIdRef: ref,
        conversationId: 'conv-existing',
        isNewRoute: false,
        hasMessages: true,
        locationState: null,
        locationSearch: '',
      });
      return null;
    }

    act(() => root.render(<Harness />));

    // Selecting another agent stages pendingHandoffTargetAgentId instead of immediately navigating away
    act(() => latest!.onChatAgentChange('codex'));
    expect(latest!.pendingHandoffTargetAgentId).toBe('codex');
    expect(latest!.displayAgentId).toBe('main');
    expect(navigate).not.toHaveBeenCalled();

    // Cancelling keeps current session untouched
    act(() => latest!.cancelPendingHandoff());
    expect(latest!.pendingHandoffTargetAgentId).toBeNull();
    expect(navigate).not.toHaveBeenCalled();

    // Staging again and choosing blank chat navigates to new project chat
    act(() => latest!.onChatAgentChange('codex'));
    act(() => latest!.startBlankChatWithPendingAgent());
    expect(latest!.pendingHandoffTargetAgentId).toBeNull();
    expect(navigate).toHaveBeenCalledWith(
      '/chat/new?projectId=proj-1',
      expect.objectContaining({
        state: { agentId: 'codex', forceNewChat: true },
      }),
    );

    // Completing handoff navigates directly to the new linked conversation
    navigate.mockReset();
    act(() => latest!.onChatAgentChange('codex'));
    act(() => latest!.completePendingHandoffNavigation('conv-handoff-2', 'codex'));
    expect(latest!.pendingHandoffTargetAgentId).toBeNull();
    expect(navigate).toHaveBeenCalledWith('/chat/conv-handoff-2');
  });
});
