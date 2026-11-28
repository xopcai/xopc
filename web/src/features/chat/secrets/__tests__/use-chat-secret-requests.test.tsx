// @vitest-environment jsdom
import type { SecretRequestView } from '@xopcai/gateway-contract';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetchMock = vi.fn();
const subscribeRealtimeTopicMock = vi.fn();
let sessionTopicHandler: ((msg: { topic: string; seq: number; event: string; data: unknown }) => void) | undefined;

vi.mock('@/lib/fetch', () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

vi.mock('@/features/gateway/gateway-realtime', () => ({
  subscribeRealtimeTopic: (topic: string, listener: { onEvent: typeof sessionTopicHandler }) => {
    subscribeRealtimeTopicMock(topic, listener);
    sessionTopicHandler = listener.onEvent;
    return vi.fn();
  },
}));

vi.mock('@/features/chat/session/local-session-drafts', () => ({
  readLocalSessionDraft: vi.fn(async () => undefined),
}));

import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { useGatewayStore } from '@/stores/gateway-store';

import { useChatSecretRequests } from '../use-chat-secret-requests';

function makeRequest(overrides: Partial<SecretRequestView> = {}): SecretRequestView {
  return {
    requestId: 'req-1',
    conversationId: 'conv-1',
    runId: 'run-1',
    toolCallId: 'tc-1',
    label: 'Stripe Secret',
    reason: 'Needed to run billing sync.',
    delivery: 'tool',
    status: 'pending',
    supportsReference: false,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('useChatSecretRequests', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    useGatewayStore.setState({ conversationId: 'gw-token-1' });
    useChatSessionStore.setState({ sessions: {} });
    apiFetchMock.mockReset();
    subscribeRealtimeTopicMock.mockReset();
    sessionTopicHandler = undefined;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
  });

  it('treats GET /api/sessions/:conversationId/secret-requests as authoritative for supportsReference over unverified realtime broadcasts', async () => {
    let latest!: ReturnType<typeof useChatSecretRequests>;

    // Initial load returns empty list
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ requests: [] }));

    function Harness() {
      const conversationIdRef = useRef<string | null>('conv-1');
      const sendingRef = useRef(true);
      const streamingRef = useRef(true);
      latest = useChatSecretRequests({
        conversationId: 'conv-1',
        decodedKey: 'conv-1',
        conversationIdRef,
        sendingRef,
        streamingRef,
        shouldApplyStreamUpdate: () => true,
      });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    expect(subscribeRealtimeTopicMock).toHaveBeenCalledWith(
      'session:conv-1',
      expect.any(Object),
    );

    // Deferred GET response returning supportsReference: false (non-admin device)
    let resolveGet!: (res: Response) => void;
    apiFetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveGet = resolve;
        }),
    );

    // Realtime broadcast arrives with raw server hint supportsReference: true
    const broadcast = makeRequest({ supportsReference: true });
    await act(async () => {
      window.dispatchEvent(new CustomEvent('secret-request-created', { detail: broadcast }));
    });

    // Must NOT enable reference mode before authoritative GET confirms!
    expect(latest.pending).toHaveLength(1);
    expect(latest.pending[0].supportsReference).toBe(false);

    await act(async () => {
      resolveGet(jsonResponse({ requests: [makeRequest({ supportsReference: false })] }));
    });

    expect(latest.pending[0].supportsReference).toBe(false);

    // Admin GET returns supportsReference: true -> reference mode becomes enabled
    apiFetchMock.mockResolvedValueOnce(
      jsonResponse({ requests: [makeRequest({ supportsReference: true })] }),
    );
    await act(async () => {
      window.dispatchEvent(new CustomEvent('gateway-realtime-connected'));
    });

    expect(latest.pending[0].supportsReference).toBe(true);
  });

  it('reconciles cancellation from session:<id> topic and keeps pending + role=alert error on 422 reference_unreadable', async () => {
    let latest!: ReturnType<typeof useChatSecretRequests>;
    const initial = makeRequest({ supportsReference: true });
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ requests: [initial] }));

    function Harness() {
      const conversationIdRef = useRef<string | null>('conv-1');
      const sendingRef = useRef(false);
      const streamingRef = useRef(false);
      latest = useChatSecretRequests({
        conversationId: 'conv-1',
        decodedKey: 'conv-1',
        conversationIdRef,
        sendingRef,
        streamingRef,
        shouldApplyStreamUpdate: () => true,
      });
      return null;
    }

    await act(async () => {
      root.render(<Harness />);
    });

    expect(latest.pending).toHaveLength(1);

    // 422 reference_unreadable keeps request pending and populates errorsById
    apiFetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          ok: false,
          error: {
            code: 'reference_unreadable',
            message: 'Could not read the secret from the secret provider "1Password". Unlock it and try again, or enter the value.',
          },
        },
        422,
      ),
    );

    let submitResult!: Awaited<ReturnType<typeof latest.respond>>;
    await act(async () => {
      submitResult = await latest.respond('req-1', {
        action: 'save',
        reference: { provider: 'one_password', reference: 'op://vault/item/field' },
      });
    });

    expect(submitResult).toEqual({
      ok: false,
      error: 'Could not read the secret from the secret provider "1Password". Unlock it and try again, or enter the value.',
    });
    expect(latest.pending).toHaveLength(1);
    expect(latest.errorsById['req-1']).toContain('1Password');

    // Session topic secret_request cancellation event transitions pending -> cancelled
    const cancelled = makeRequest({ status: 'cancelled', updatedAt: 2000, supportsReference: true });
    apiFetchMock.mockResolvedValueOnce(jsonResponse({ requests: [cancelled] }));

    await act(async () => {
      sessionTopicHandler?.({
        topic: 'session:conv-1',
        seq: 5,
        event: 'secret_request',
        data: cancelled,
      });
    });

    expect(latest.pending).toHaveLength(0);
    expect(latest.answered).toHaveLength(1);
    expect(latest.answered[0].status).toBe('cancelled');
    expect(latest.errorsById['req-1']).toBeUndefined();
  });
});
