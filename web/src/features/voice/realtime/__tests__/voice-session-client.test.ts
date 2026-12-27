// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VOICE_REALTIME_PROTOCOL_VERSION, VOICE_REALTIME_WS_PATH } from '@xopcai/realtime-protocol/voice';

vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
vi.mock('@/lib/url', () => ({ apiUrl: (path: string) => `http://localhost:18791${path}` }));
vi.mock('@/features/chat/session/session-manager', () => ({ SessionManager: class {} }));

import { VoiceSessionClient } from '../voice-session-client';
import { fetchJson } from '@/lib/fetch';

function fakeSessionPayload() {
  return {
    sessionId: '11111111-1111-4111-8111-111111111111',
    ticket: 't'.repeat(40),
    ticketExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    websocketPath: VOICE_REALTIME_WS_PATH,
    protocolVersion: VOICE_REALTIME_PROTOCOL_VERSION,
    connectionEpoch: 1,
    purpose: 'conversation' as const,
    inputMode: 'server_vad' as const,
    bargeIn: true,
    inputFormat: { encoding: 'pcm_s16le' as const, sampleRate: 16_000 as const, channels: 1 as const },
    media: { transport: 'websocket-pcm' as const, codec: 'pcm_s16le' as const, frameDurationMs: 20 as const },
    limits: { maxBinaryFrameBytes: 65_536 as const, maxSessionMs: 600_000, idleTimeoutMs: 60_000 },
    route: { engine: 'omni' as const, omni: { provider: 'boson', model: 'higgs-realtime', managed: false } },
  };
}

describe('voice client timing negotiation', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

  it('connects conversation sessions without mode, naturalBackend, or openingGreeting handshake', async () => {
    const stopped = new Error('Stop before opening WebSocket');
    vi.mocked(fetchJson).mockRejectedValueOnce(stopped);
    await expect(VoiceSessionClient.connect({ purpose: 'conversation',
      conversationId: 'personal-call', onEvent: vi.fn() })).rejects.toThrow(stopped);
    expect(fetchJson).toHaveBeenCalledExactlyOnceWith('http://localhost:18791/api/voice/realtime/sessions', expect.any(Object));
    const request = JSON.parse(String(vi.mocked(fetchJson).mock.calls[0][1]?.body));
    expect(request).not.toHaveProperty('mode');
    expect(request).not.toHaveProperty('openingGreeting');
    expect(request).not.toHaveProperty('naturalBackend');
  });

  it('computes playedDurationMs from the provided sampleRate instead of hardcoded 24 kHz', () => {
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    const send = vi.fn();
    const client = Object.assign(Object.create(VoiceSessionClient.prototype), {
      socket: { readyState: 1, send },
    }) as VoiceSessionClient;
    client.acknowledgeAudio('reply', 24_000, 24_000);
    client.acknowledgeAudio('reply', 16_000, 16_000);
    const durations = send.mock.calls.map(([text]) => JSON.parse(text).payload.playedDurationMs);
    expect(durations).toEqual([500, 500]);
  });

  it('cancels a pending session when connection aborts before session.ready', async () => {
    const session = fakeSessionPayload();
    vi.mocked(fetchJson)
      .mockResolvedValueOnce({ ok: true, payload: session })
      .mockResolvedValueOnce({ ok: true });
    class FakeWebSocket {
      static OPEN = 1;
      binaryType = '';
      readyState = 0;
      close = vi.fn();
      send = vi.fn();
      addEventListener = vi.fn();
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const controller = new AbortController();
    const pending = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'personal-call',
      signal: controller.signal,
      onEvent: vi.fn(),
    });
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toThrow('Realtime voice connection cancelled');
    expect(fetchJson).toHaveBeenCalledWith('http://localhost:18791/api/voice/realtime/sessions/cancel', {
      method: 'POST',
      body: JSON.stringify({ sessionId: session.sessionId, ticket: session.ticket }),
    });
  });

  it('cancels a pending session when connection times out before session.ready', async () => {
    vi.useFakeTimers();
    const session = fakeSessionPayload();
    vi.mocked(fetchJson)
      .mockResolvedValueOnce({ ok: true, payload: session })
      .mockResolvedValueOnce({ ok: true });
    class FakeWebSocket {
      static OPEN = 1;
      binaryType = '';
      readyState = 0;
      close = vi.fn();
      send = vi.fn();
      addEventListener = vi.fn();
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const pending = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'personal-call',
      onEvent: vi.fn(),
    });
    const rejection = expect(pending).rejects.toThrow('Realtime voice connection timed out');
    await vi.advanceTimersByTimeAsync(15_000);
    await rejection;
    expect(fetchJson).toHaveBeenCalledWith('http://localhost:18791/api/voice/realtime/sessions/cancel', {
      method: 'POST',
      body: JSON.stringify({ sessionId: session.sessionId, ticket: session.ticket }),
    });
  });

  it('cancels a pending session and awaits cancellation when WebSocket construction throws', async () => {
    const session = fakeSessionPayload();
    let resolveCancel!: () => void;
    vi.mocked(fetchJson)
      .mockResolvedValueOnce({ ok: true, payload: session })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveCancel = () => resolve({ ok: true }); }));
    vi.stubGlobal('WebSocket', class {
      constructor() {
        throw new Error('WebSocket blocked');
      }
    });
    let settled = false;
    const pending = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'personal-call',
      onEvent: vi.fn(),
    });
    pending.then(() => { settled = true; }, () => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchJson).toHaveBeenCalledWith('http://localhost:18791/api/voice/realtime/sessions/cancel', {
      method: 'POST',
      body: JSON.stringify({ sessionId: session.sessionId, ticket: session.ticket }),
    });
    expect(settled).toBe(false);
    resolveCancel();
    await expect(pending).rejects.toThrow('WebSocket blocked');
  });

  it('cancels a pending session unconditionally and awaits cancel on socket error, close, or non-recoverable session.error before session.ready', async () => {
    for (const scenario of ['error', 'close', 'session_error'] as const) {
      vi.resetAllMocks();
      const session = fakeSessionPayload();
      let resolveCancel!: () => void;
      vi.mocked(fetchJson)
        .mockResolvedValueOnce({ ok: true, payload: session })
        .mockImplementationOnce(() => new Promise((resolve) => { resolveCancel = () => resolve({ ok: true }); }));
      let socket!: {
        onerror: (() => void) | null;
        onclose: ((event: { reason: string }) => void) | null;
        onmessage: ((event: { data: string }) => void) | null;
        close: ReturnType<typeof vi.fn>;
      };
      class FakeWebSocket {
        static OPEN = 1;
        binaryType = '';
        readyState = 0;
        onerror: (() => void) | null = null;
        onclose: ((event: { reason: string }) => void) | null = null;
        onmessage: ((event: { data: string }) => void) | null = null;
        close = vi.fn();
        send = vi.fn();
        addEventListener = vi.fn();
        constructor() {
          socket = this;
        }
      }
      vi.stubGlobal('WebSocket', FakeWebSocket);
      let settled = false;
      const onClose = vi.fn();
      const pending = VoiceSessionClient.connect({
        purpose: 'conversation',
        conversationId: 'personal-call',
        onEvent: vi.fn(),
        onClose,
      });
      pending.then(() => { settled = true; }, () => { settled = true; });
      await Promise.resolve();
      await Promise.resolve();
      if (scenario === 'error') {
        socket.onerror?.();
      } else if (scenario === 'close') {
        socket.onclose?.({ reason: 'handshake_rejected' });
      } else {
        socket.onmessage?.({
          data: JSON.stringify({
            protocolVersion: VOICE_REALTIME_PROTOCOL_VERSION,
            eventId: '22222222-2222-4222-8222-222222222222',
            seq: 1,
            sessionId: session.sessionId,
            type: 'session.error',
            sentAt: Date.now(),
            payload: { code: 'SESSION_CONFLICT', message: 'Already active', recoverable: false },
          }),
        });
      }
      expect(fetchJson).toHaveBeenCalledWith('http://localhost:18791/api/voice/realtime/sessions/cancel', {
        method: 'POST',
        body: JSON.stringify({ sessionId: session.sessionId, ticket: session.ticket }),
      });
      expect(settled).toBe(false);
      // Socket close triggered by cleanup before session.ready must not invoke onClose.
      socket.onclose?.({ reason: '' });
      expect(onClose).not.toHaveBeenCalled();
      resolveCancel();
      await expect(pending).rejects.toThrow(
        scenario === 'error'
          ? 'Realtime voice connection failed'
          : scenario === 'close'
            ? 'handshake_rejected'
            : 'Already active',
      );
    }
  });

  it('bounds waiting for pending session cancellation when cancel hangs', async () => {
    vi.useFakeTimers();
    const session = fakeSessionPayload();
    vi.mocked(fetchJson)
      .mockResolvedValueOnce({ ok: true, payload: session })
      .mockImplementationOnce(() => new Promise(() => {}));
    let socket!: { onerror: (() => void) | null };
    class FakeWebSocket {
      static OPEN = 1;
      binaryType = '';
      readyState = 0;
      onerror: (() => void) | null = null;
      close = vi.fn();
      send = vi.fn();
      addEventListener = vi.fn();
      constructor() {
        socket = this;
      }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);
    let settled = false;
    const pending = VoiceSessionClient.connect({
      purpose: 'conversation',
      conversationId: 'personal-call',
      onEvent: vi.fn(),
    });
    const rejection = expect(pending).rejects.toThrow('Realtime voice connection failed');
    pending.then(() => { settled = true; }, () => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    socket.onerror?.();
    await vi.advanceTimersByTimeAsync(1_199);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejection;
    expect(settled).toBe(true);
  });

  it.each([false, true])('keeps legacy gateways safe while reporting advertised metrics: %s', supported => {
    vi.stubGlobal('WebSocket', { OPEN: 1 });
    const send = vi.fn();
    const client = Object.assign(Object.create(VoiceSessionClient.prototype), {
      socket: { readyState: 1, send },
      timingMetrics: supported ? ['speech_end_to_audio_scheduled'] : [],
    }) as VoiceSessionClient;
    client.reportMetric('reply', 'speech_end_to_audio_received', 100);
    client.reportMetric('reply', 'speech_end_to_audio_scheduled', 180);
    const metrics = send.mock.calls.map(([text]) => JSON.parse(text).payload.metric);
    expect(metrics).toEqual(supported
      ? ['speech_end_to_audio_received', 'speech_end_to_audio_scheduled']
      : ['speech_end_to_audio_received']);
  });
});
