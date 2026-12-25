import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../config/schema.js';
import { VoiceRealtimeRuntime } from '../runtime.js';

function config() {
  return ConfigSchema.parse({
    voice: {
      realtime: {
        enabled: true,
        omni: {
          provider: 'alibaba',
          model: 'qwen3.5-omni-flash-realtime',
          voice: 'Cherry',
          apiKey: 'native-secret',
        },
      },
    },
    tools: {
      media: {
        audio: {
          enabled: true,
          provider: 'alibaba',
          providers: { alibaba: { apiKey: 'stt-key' } },
        },
      },
    },
  });
}

describe('VoiceRealtimeRuntime session creation', () => {
  let runtime: VoiceRealtimeRuntime | undefined;
  const negotiation = { supportedProtocolVersions: [3] as [3], mediaPreferences: ['websocket-pcm'] as ['websocket-pcm'] };

  afterEach(() => { runtime?.close(); vi.restoreAllMocks(); });

  function createRuntime(options?: { exists?: boolean; busy?: boolean; restore?: boolean }) {
    runtime = new VoiceRealtimeRuntime({
      getConfig: config,
      sessionExists: vi.fn(async () => options?.exists ?? true),
      sessionBusy: vi.fn(() => options?.busy ?? false),
      getSessionIdentity: vi.fn(async () => 'stored-session'),
      getConversationContext: async () => ({ identity: '', history: [] }),
      recordOmniTranscript: async () => {},
      agentBroker: {
        delegate: vi.fn(),
        cancel: vi.fn(async () => true),
        ...(options?.restore ? { restore: () => [] } : {}),
      },
    });
    return runtime;
  }

  it('creates a dictation session with only a streaming STT route', async () => {
    const result = await createRuntime().createSession({ purpose: 'dictation', ...negotiation }, 'user-1');

    expect(result.route).toEqual({
      engine: 'dictation',
      stt: {
        provider: 'alibaba',
        model: 'qwen-audio-3.1-asr-flash-streaming',
        managed: false,
      },
    });
    expect(result.inputFormat).toEqual({ encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 });
  });

  it('creates an Omni session independently of STT and TTS and keeps secrets out of the ticket response', async () => {
    const nativeConfig = ConfigSchema.parse({ voice: { realtime: { enabled: true, omni: { provider: 'alibaba', model: 'qwen3-omni-flash-realtime', voice: 'Cherry', apiKey: 'native-secret' } } } });
    runtime = new VoiceRealtimeRuntime({ getConfig: () => nativeConfig, sessionExists: async () => true, sessionBusy: () => false,
      getConversationContext: async () => ({ identity: '', history: [] }), getSessionIdentity: async () => 'stored-session', recordOmniTranscript: async () => {}, agentBroker: { delegate: vi.fn(), cancel: vi.fn(async () => true) } });
    const request = { purpose: 'conversation' as const, conversationId: 'chat', ...negotiation };
    const result = await runtime.createSession(request, 'user');
    expect(result.route).toEqual({ engine: 'omni', omni: { provider: 'alibaba', model: 'qwen3-omni-flash-realtime', managed: false } });
    expect(JSON.stringify(result)).not.toContain('native-secret');
    expect(runtime.hasConversation('chat')).toBe(true);
    await expect(runtime.createSession(request, 'user')).rejects.toThrow('voice connection');
  });

  it('allows a continuous call to reconnect while its durable Agent task is still running', async () => {
    const result = await createRuntime({ busy: true, restore: true }).createSession(
      { purpose: 'conversation', conversationId: 'chat', ...negotiation },
      'owner',
    );
    expect(result.route.engine).toBe('omni');
  });

  it('rejects conversation when no realtime omni model is configured', async () => {
    const noOmni = ConfigSchema.parse({
      voice: { realtime: { enabled: true } },
      tools: { media: { audio: { enabled: true, provider: 'alibaba', providers: { alibaba: { apiKey: 'stt-key' } } } } },
    });
    runtime = new VoiceRealtimeRuntime({ getConfig: () => noOmni, sessionExists: async () => true, sessionBusy: () => false,
      getSessionIdentity: async () => 'stored-session', agentBroker: { delegate: vi.fn(), cancel: vi.fn(async () => true) } });
    await expect(runtime.createSession({ purpose: 'conversation', conversationId: 'chat', ...negotiation }, 'owner')).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      status: 503,
    });
  });

  it('preflights without reserving a chat or issuing a ticket', async () => {
    const service = createRuntime();
    const request = { purpose: 'conversation' as const, conversationId: 'chat', ...negotiation };
    await service.preflight(request);
    await service.preflight(request);
    expect(service.hasConversation('chat')).toBe(false);
    await expect(service.createSession(request, 'user')).resolves.toHaveProperty('ticket');
  });

  it('reserves one voice conversation per chat', async () => {
    const service = createRuntime();
    const request = {
      purpose: 'conversation' as const, ...negotiation,
      conversationId: 'agent:main:webchat:default:direct:voice',
    };
    await service.createSession(request, 'user-1');

    await expect(service.createSession(request, 'user-1')).rejects.toMatchObject({
      code: 'SESSION_CONFLICT',
      status: 409,
    });
  });

  it('releases an unused conversation reservation for its authenticated owner', async () => {
    const service = createRuntime();
    const request = {
      purpose: 'conversation' as const, ...negotiation,
      conversationId: 'agent:main:webchat:default:direct:voice',
    };
    const issued = await service.createSession(request, 'user-1');

    await expect(service.cancelSession(issued.sessionId, issued.ticket, 'user-2')).resolves.toBe(false);
    expect(service.hasConversation(request.conversationId)).toBe(true);
    await expect(service.cancelSession(issued.sessionId, issued.ticket, 'user-1')).resolves.toBe(true);
    await expect(service.cancelSession(issued.sessionId, issued.ticket, 'user-1')).resolves.toBe(false);
    expect(service.hasConversation(request.conversationId)).toBe(false);
    await expect(service.createSession(request, 'user-1')).resolves.toHaveProperty('ticket');
  });

  it('releases an unused conversation reservation when its ticket expires', async () => {
    const service = createRuntime();
    const request = {
      purpose: 'conversation' as const, ...negotiation,
      conversationId: 'agent:main:webchat:default:direct:voice',
    };
    await service.createSession(request, 'user-1', 1_000);

    await expect(service.createSession(request, 'user-1', 61_001)).resolves.toMatchObject({
      purpose: 'conversation', route: { engine: 'omni' },
    });
  });
});
