// @vitest-environment jsdom
import type { SecretRequestView } from '@xopcai/gateway-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const subscribeRealtimeTopicMock = vi.fn();

vi.mock('@/features/gateway/gateway-realtime', () => ({
  subscribeRealtimeTopic: (...args: unknown[]) => subscribeRealtimeTopicMock(...args),
}));

import { createAgentStreamMessagingCallbacks } from '@/features/chat/messages/agent-stream-messaging-callbacks';
import { MessageSender } from '@/features/chat/messages/message-sender';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { defaultSessionMeta } from '@/features/chat/session/chat-session-defaults';
import type { SessionManager } from '@/features/chat/session/session-manager';

function makeSecretRequest(overrides: Partial<SecretRequestView> = {}): SecretRequestView {
  return {
    requestId: 'req-stream-1',
    conversationId: 'conv-stream-1',
    runId: 'run-stream-1',
    toolCallId: 'tc-stream-1',
    label: 'API Key',
    reason: 'Need key to deploy',
    delivery: 'tool',
    status: 'pending',
    supportsReference: true,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('secret_request stream dispatch and callback wiring', () => {
  beforeEach(() => {
    subscribeRealtimeTopicMock.mockReset();
    sessionStorage.clear();
    useChatSessionStore.setState({ sessions: {} });
  });

  afterEach(() => {
    useChatSessionStore.setState({ sessions: {} });
    sessionStorage.clear();
  });

  it('dispatches secret_request events from run:<runId> stripping petFeedback and wiring onSecretRequest', async () => {
    const convId = 'conv-stream-1';
    useChatSessionStore.getState().initSessionSnapshot(convId, {
      ...defaultSessionMeta(),
      historyStatus: 'ready',
      messages: [],
      hasMore: false,
      streamingMsg: null,
      progress: { stage: 'thinking', message: 'Thinking', timestamp: 1000 },
      taskPlan: null,
      sending: true,
      streaming: true,
    });

    let capturedListener:
      | { onEvent: (msg: { topic: string; seq: number; event: string; data: unknown }) => void }
      | undefined;
    subscribeRealtimeTopicMock.mockImplementation((_topic, listener) => {
      capturedListener = listener as typeof capturedListener;
      return vi.fn();
    });

    const onSecret = vi.fn();
    const refreshSecretRequestsForSession = vi.fn();

    const callbacks = createAgentStreamMessagingCallbacks({
      chatId: convId,
      shouldApplyStreamUpdate: () => true,
      beforeAssistantDelta: () => {},
      reconcileHydratedAssistantText: false,
      setStreamingOnStreamStart: false,
      clearResumeRunIdOnBackgroundTerminal: false,
      clearResumeRunIdOnVisibleError: false,
      setError: vi.fn(),
      sessionMgrRef: { current: { loadSession: vi.fn(async () => ({ messages: [], hasMore: false })) } as unknown as SessionManager },
      applyLoadedSessionSnapshot: vi.fn(),
      finalizeMessage: vi.fn(),
      fq: {
        dismissClarifyForSession: vi.fn(),
        makeOnClarifyRequest: () => vi.fn(),
        makeOnSecretRequest: () => onSecret,
        refreshSecretRequestsForSession,
      },
    });

    const sender = new MessageSender();
    const resumePromise = sender.resume('run-stream-1', convId, callbacks, {
      replayFromStart: true,
    });

    const secretPayload = makeSecretRequest();
    capturedListener!.onEvent({
      topic: 'run:run-stream-1',
      seq: 1,
      event: 'secret_request',
      data: {
        type: 'secret_request',
        runId: 'run-stream-1',
        conversationId: convId,
        timestamp: 1000,
        payload: {
          ...secretPayload,
          petFeedback: {
            version: 2,
            taskState: 'waiting',
            sensitivity: 'private',
          },
        },
      },
    });

    expect(onSecret).toHaveBeenCalledTimes(1);
    expect(onSecret).toHaveBeenCalledWith(secretPayload);

    // Suspended run_end does NOT trigger refreshSecretRequestsForSession, whereas success does
    capturedListener!.onEvent({
      topic: 'run:run-stream-1',
      seq: 2,
      event: 'run_end',
      data: {
        type: 'run_end',
        runId: 'run-stream-1',
        conversationId: convId,
        timestamp: 1001,
        payload: { status: 'suspended' },
      },
    });
    await expect(resumePromise).resolves.toBe(true);
    expect(refreshSecretRequestsForSession).not.toHaveBeenCalled();

    // Terminal 'success' refreshes secret requests for the session
    callbacks.onResult({ runId: 'run-stream-1', conversationId: convId, status: 'success' });
    expect(refreshSecretRequestsForSession).toHaveBeenCalledWith(convId);
  });
});
