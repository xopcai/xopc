import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
vi.mock('@/lib/url', () => ({ apiUrl: (path: string) => path }));
vi.mock('@/features/chat/session/session-manager', () => ({ SessionManager: class {} }));

import { VoiceSessionClient } from '../voice-session-client';
import { fetchJson } from '@/lib/fetch';

describe('voice client timing negotiation', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

  it('connects conversation sessions without mode or openingGreeting handshake', async () => {
    const stopped = new Error('Stop before opening WebSocket');
    vi.mocked(fetchJson).mockRejectedValueOnce(stopped);
    await expect(VoiceSessionClient.connect({ purpose: 'conversation',
      conversationId: 'personal-call', onEvent: vi.fn() })).rejects.toThrow(stopped);
    expect(fetchJson).toHaveBeenCalledExactlyOnceWith('/api/voice/realtime/sessions', expect.any(Object));
    const request = JSON.parse(String(vi.mocked(fetchJson).mock.calls[0][1]?.body));
    expect(request).not.toHaveProperty('mode');
    expect(request).not.toHaveProperty('openingGreeting');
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
