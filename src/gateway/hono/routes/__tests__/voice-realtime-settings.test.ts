import { Hono } from 'hono';
import { realtimeVoiceStatusSchema } from '@xopcai/realtime-protocol/voice';
import { describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import { registerVoiceRoutes } from '../voice.js';

function app(withOmni = true) {
  const config = ConfigSchema.parse({
    voice: {
      language: 'zh',
      realtime: {
        enabled: true,
        ...(withOmni ? { omni: { provider: 'alibaba', model: 'qwen3.5-omni-flash-realtime', voice: 'Cherry', apiKey: 'private-key' } } : {}),
      },
    },
    tools: { media: { audio: { enabled: true, provider: 'alibaba', providers: { alibaba: { apiKey: 'private-key' } } } } },
    messages: { tts: { enabled: false, provider: 'edge' } },
  });
  const hono = new Hono();
  registerVoiceRoutes(hono, {
    service: {
      currentConfig: config,
      voiceRealtime: { getSupportedMediaTransports: () => ['websocket-pcm'] },
    },
    strictRateLimitMiddleware: async (_c, next) => next(),
  } as never);
  return hono;
}

describe('realtime voice setup endpoints', () => {
  it('reports actual routes without credentials or a verified claim', async () => {
    const response = await app().request('/api/voice/realtime/status');
    const data = await response.json();
    expect(data).toMatchObject({ ok: true, payload: {
      enabled: true,
      stt: { provider: 'alibaba' },
      omni: { provider: 'alibaba', model: 'qwen3.5-omni-flash-realtime', managed: false },
    } });
    expect(JSON.stringify(data)).not.toContain('private-key');
    expect(data.payload).not.toHaveProperty('verified');
    expect(realtimeVoiceStatusSchema.parse(data.payload)).toMatchObject({
      capabilities: {
        dictation: { available: true },
        natural: { available: true },
        mediaTransports: ['websocket-pcm'],
        protocolVersions: [4],
      },
    });
  });

  it('keeps dictation configured when realtime conversation is unavailable', async () => {
    const response = await app(false).request('/api/voice/realtime/status');
    expect(await response.json()).toMatchObject({ payload: {
      stt: { provider: 'alibaba' },
      omni: null,
      capabilities: { dictation: { available: true }, natural: { available: false, reasonCode: 'PROVIDER_UNAVAILABLE' } },
    } });
  });

  it('does not expose the removed assistant realtime preview endpoint', async () => {
    expect((await app().request('/api/voice/realtime/preview', { method: 'POST' })).status).toBe(404);
  });
});
