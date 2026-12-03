import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../config/schema.js';
import { resolveStreamingStt } from '../runtime.js';
import { getModelCatalogStore, resetModelCatalogStore } from '../../../providers/model-catalog-store.js';
import { voiceFixture } from '../../__tests__/voice-fixture.js';

function settings() {
  return ConfigSchema.parse({
    voice: { realtime: { enabled: true } },
    tools: { media: { audio: { enabled: true, provider: 'alibaba', providers: { alibaba: { apiKey: 'input-key' } } } } },
    messages: { tts: { enabled: true, provider: 'edge', trigger: 'inbound', providers: {
      edge: { voice: 'zh-CN-XiaoxiaoNeural' }, alibaba: { apiKey: 'readout-key', model: 'qwen-tts', voice: 'longxiaochun' },
    } } },
  });
}

describe('independent realtime voice settings', () => {
  afterEach(() => { vi.unstubAllEnvs(); resetModelCatalogStore(); });

  it('keeps explicitly selected stream-only Cloud recognition independent of batch availability', () => {
    getModelCatalogStore().saveSource('xopc-cloud', { providerId: 'xopc-cloud', baseUrl: 'https://example.test/v1',
      api: 'openai-completions', etag: null, recommendedModel: null, lastSuccessAt: 1,
      models: [{ id: 'stream-only', name: 'Streaming STT', availability: 'available', kind: 'stt',
        input: ['audio'], output: ['text'], operations: ['audio.transcription'], reasoning: false,
        contextWindow: 0, maxOutputTokens: null, voice: voiceFixture(['transcription.stream']) }] });
    const config = settings();
    config.voice!.realtime.stt = { provider: 'xopc-cloud', model: 'stream-only' };
    expect(resolveStreamingStt(config)?.route).toEqual({ provider: 'xopc-cloud', model: 'stream-only', managed: true });
  });

  it('pins direct streaming recognition independently of batch dictation and resolves its credential', () => {
    const config = settings();
    config.voice!.realtime.stt = { provider: 'alibaba', model: 'qwen-audio-3.1-asr-flash-streaming' };
    config.tools.media!.audio!.provider = 'openai';
    expect(resolveStreamingStt(config)).toMatchObject({ apiKey: 'input-key',
      route: { provider: 'alibaba', model: 'qwen-audio-3.1-asr-flash-streaming', managed: false } });
    expect(config.tools.media!.audio!.provider).toBe('openai');
  });

  it('does not silently replace an unavailable explicitly selected recognition route', () => {
    const config = settings();
    config.voice!.realtime.stt = { provider: 'alibaba', model: 'not-a-streaming-model' };
    expect(resolveStreamingStt(config)).toBeUndefined();
  });

  it('rejects removed assistant voice fields in realtime config', () => {
    expect(ConfigSchema.safeParse({ voice: { realtime: { defaultEngine: 'agent' } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ voice: { realtime: { tts: { provider: 'alibaba' } } } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ voice: { realtime: { assistant: { thinkingLevel: 'off' } } } }).success).toBe(false);
  });
});
