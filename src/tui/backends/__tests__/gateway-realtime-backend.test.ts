import { describe, expect, it, vi } from 'vitest';

import type { RealtimeEventPayload } from '@xopcai/realtime-protocol';

import { GatewayRealtimeBackend } from '../gateway-realtime-backend.js';

describe('GatewayRealtimeBackend', () => {
  it('attaches to a queued run when the sessions topic announces it', () => {
    const backend = new GatewayRealtimeBackend({ url: 'http://127.0.0.1:19777' });
    const resumeChat = vi.spyOn(backend, 'resumeChat').mockResolvedValue({ ok: true });
    const internals = backend as unknown as {
      observedConversationId: string;
      handleRealtimeEvent(event: RealtimeEventPayload): void;
    };
    internals.observedConversationId = 'agent:main:web:chat-1';

    internals.handleRealtimeEvent({
      topic: 'sessions',
      seq: 1,
      event: 'run.started',
      data: { conversationId: 'agent:main:web:chat-1', runId: 'run-2' },
    });

    expect(resumeChat).toHaveBeenCalledWith({
      conversationId: 'agent:main:web:chat-1',
      runId: 'run-2',
    });
  });

  it('merges tool_update textDelta with overlap deduplication and deduplicates review_delta on active run topics', () => {
    const backend = new GatewayRealtimeBackend({ url: 'http://127.0.0.1:19777' });
    const events: unknown[] = [];
    backend.onEvent = (evt) => events.push(evt);
    const internals = backend as unknown as {
      activeRunId: string | null;
      handleRealtimeEvent(event: RealtimeEventPayload): void;
    };
    internals.activeRunId = 'run-1';

    internals.handleRealtimeEvent({
      topic: 'run:run-1',
      seq: 1,
      event: 'tool_update',
      data: {
        type: 'tool_update',
        runId: 'run-1',
        conversationId: 'conv-1',
        timestamp: 100,
        payload: { messageId: 'm1', toolCallId: 'tc-1', toolName: 'exec', textDelta: 'hello world' },
      },
    });
    internals.handleRealtimeEvent({
      topic: 'run:run-1',
      seq: 2,
      event: 'tool_update',
      data: {
        type: 'tool_update',
        runId: 'run-1',
        conversationId: 'conv-1',
        timestamp: 101,
        payload: { messageId: 'm1', toolCallId: 'tc-1', toolName: 'exec', textDelta: 'world!' },
      },
    });
    internals.handleRealtimeEvent({
      topic: 'run:run-1',
      seq: 3,
      event: 'review_delta',
      data: {
        type: 'review_delta',
        runId: 'run-1',
        conversationId: 'conv-1',
        timestamp: 102,
        payload: { messageId: 'm1', reviewId: 'rev-1', delta: 'Checking auth' },
      },
    });
    internals.handleRealtimeEvent({
      topic: 'run:run-1',
      seq: 4,
      event: 'review_delta',
      data: {
        type: 'review_delta',
        runId: 'run-1',
        conversationId: 'conv-1',
        timestamp: 103,
        payload: { messageId: 'm1', reviewId: 'rev-1', delta: 'auth module' },
      },
    });

    expect(events[1]).toMatchObject({
      event: 'tool_update',
      source: 'realtime-run',
      data: {
        seq: 2,
        payload: { details: { text: 'hello world!' } },
      },
    });
    expect(events[3]).toMatchObject({
      event: 'review_delta',
      source: 'realtime-run',
      data: {
        seq: 4,
        payload: { reviewId: 'rev-1', delta: ' module' },
      },
    });
  });

  it('delegates active run replay gaps to onGap without emitting a synchronous error event', () => {
    const backend = new GatewayRealtimeBackend({ url: 'http://127.0.0.1:19777' });
    const events: unknown[] = [];
    const gaps: Array<{ expected: number; received: number }> = [];
    backend.onEvent = (evt) => events.push(evt);
    backend.onGap = (gap) => gaps.push(gap);

    const internals = backend as unknown as {
      activeRunId: string | null;
      handleRealtimeGap(gap: { topic: string; requestedSeq: number; earliestSeq: number }): void;
    };
    internals.activeRunId = 'run-gap';
    internals.handleRealtimeGap({ topic: 'run:run-gap', requestedSeq: 5, earliestSeq: 9 });

    expect(gaps).toEqual([{ expected: 6, received: 9 }]);
    expect(internals.activeRunId).toBeNull();
    expect(events).toEqual([]);
  });
});
