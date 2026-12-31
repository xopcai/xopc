import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import { STTTranscriptionError } from '../../../../voice/stt/index.js';

const { completeWithResolvedCredentials, transcribe, syncVoiceLanguage, speak, getDevice, resolveApiKeySource } = vi.hoisted(() => ({
  completeWithResolvedCredentials: vi.fn(),
  transcribe: vi.fn(),
  syncVoiceLanguage: vi.fn(),
  speak: vi.fn(),
  getDevice: vi.fn(),
  resolveApiKeySource: vi.fn(),
}));

vi.mock('../../../../providers/model-call.js', () => ({ completeWithResolvedCredentials }));

vi.mock('../../../../storage/sqlite/device-access-repository.js', () => ({ getDevice }));

vi.mock('../../../../auth/credentials.js', () => ({
  getCredentialResolver: () => ({ resolveApiKeySource }),
}));

vi.mock('../../../../voice/stt/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../voice/stt/index.js')>();
  return { ...actual, isSTTAvailable: () => true, transcribe };
});

vi.mock('../../../../voice/tts/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../voice/tts/index.js')>();
  return { ...actual, isTTSAvailable: () => true, speak };
});

import { setGatewayPrincipal, type GatewayPrincipal } from '../../../security/gateway-principal.js';
import { DEFAULT_BROWSER_EXTENSION_SCOPES, DEFAULT_MOBILE_SCOPES } from '../../../security/gateway-scopes.js';
import { gatewayScopes } from '../../middleware/scopes.js';
import { registerVoiceRoutes } from '../voice.js';

function createApp(options: { refinement?: boolean; principal?: GatewayPrincipal } = {}) {
  const app = new Hono();
  if (options.principal) {
    const principal = options.principal;
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, principal);
      await next();
    });
    app.use('*', gatewayScopes());
  }
  const config = ConfigSchema.parse({});
  config.tools.media = {
    audio: {
      enabled: true,
      provider: 'openai',
      duration: 1.25,
      providers: { openai: { apiKey: 'test' } },
    },
  };
  if (options.refinement) {
    config.voice = { input: { refinement: { mode: 'punctuation' } } };
  }
  registerVoiceRoutes(app, {
    service: { currentConfig: config, syncVoiceLanguage },
    strictRateLimitMiddleware: async (_c, next) => next(),
  } as never);
  return app;
}

describe('voice transcription routes', () => {
  beforeEach(() => {
    transcribe.mockReset();
    completeWithResolvedCredentials.mockReset();
    syncVoiceLanguage.mockReset();
    syncVoiceLanguage.mockResolvedValue({ applied: true, language: 'zh', mode: 'auto' });
    transcribe.mockResolvedValue({
      text: 'hello',
      provider: 'openai',
      attempts: [{ provider: 'openai', task: 'success', reasonCode: 'success', latencyMs: 12 }],
      attemptedProviders: ['openai'],
    });
  });

  it('rejects a changed recording provider before sending audio to a service', async () => {
    const form = new FormData();
    form.append('audio', new File(['audio'], 'sample.wav', { type: 'audio/wav' }));
    form.append('expectedProvider', 'qwen-token-plan-cn');
    const response = await createApp().request('/api/voice/transcriptions', { method: 'POST', body: form });
    expect(response.status).toBe(409);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('returns provider text without waiting for configured refinement', async () => {
    const form = new FormData();
    form.append('audio', new File(['audio'], 'sample.wav', { type: 'audio/wav' }));

    const res = await createApp({ refinement: true }).request('/api/voice/transcriptions', {
      method: 'POST',
      body: form,
    });

    expect(res.status).toBe(200);
    expect(completeWithResolvedCredentials).not.toHaveBeenCalled();
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      payload: { text: 'hello', refinementAvailable: true },
    });
  });

  it('accepts multipart audio and preserves its MIME type and file name', async () => {
    const form = new FormData();
    form.append('audio', new File(['audio'], 'sample.wav', { type: 'audio/wav' }));

    const res = await createApp().request('/api/voice/transcriptions', {
      method: 'POST',
      body: form,
    });

    expect(res.status).toBe(200);
    expect(transcribe).toHaveBeenCalledWith(
      expect.any(Buffer),
      expect.objectContaining({ enabled: true }),
      expect.objectContaining({ mime: 'audio/wav', fileName: 'sample.wav', signal: expect.any(AbortSignal) }),
    );
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      payload: { text: 'hello', refinementAvailable: false, provider: 'openai' },
    });
  });

  it('keeps transcript refinement on a separate request', async () => {
    completeWithResolvedCredentials.mockResolvedValue({
      content: [{ type: 'text', text: 'Hello.' }],
    });
    const res = await createApp({ refinement: true }).request('/api/voice/transcriptions/refine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });

    expect(res.status).toBe(200);
    expect(completeWithResolvedCredentials).toHaveBeenCalledOnce();
    await expect(res.json()).resolves.toEqual({ ok: true, payload: { text: 'Hello.' } });
  });

  it('returns a stable client error for unsupported audio', async () => {
    transcribe.mockRejectedValueOnce(new STTTranscriptionError('Unsupported audio codec', 'unsupported_format'));
    const form = new FormData();
    form.append('audio', new File(['invalid'], 'sample.webm', { type: 'audio/webm' }));

    const res = await createApp().request('/api/voice/transcriptions', {
      method: 'POST',
      body: form,
    });

    expect(res.status).toBe(415);
    await expect(res.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'unsupported_format' },
    });
  });

  it('syncs the product language through the gateway policy', async () => {
    const res = await createApp().request('/api/voice/language', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language: 'zh' }),
    });

    expect(res.status).toBe(200);
    expect(syncVoiceLanguage).toHaveBeenCalledWith('zh');
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      payload: { applied: true, language: 'zh', mode: 'auto' },
    });
  });

  it('rejects unsupported product languages', async () => {
    const res = await createApp().request('/api/voice/language', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ language: 'fr' }),
    });

    expect(res.status).toBe(400);
    expect(syncVoiceLanguage).not.toHaveBeenCalled();
  });

  it('passes audioOnlyContext to speak only for the first chunk of a read-aloud reply', async () => {
    speak.mockReset();
    speak.mockResolvedValue({
      audio: Buffer.from('ID3mock'),
      format: 'mp3',
      provider: 'edge',
    });

    const first = await createApp().request('/api/voice/speech', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'First sentence.', language: 'zh-CN', audioOnlyContext: true, chunkIndex: 0 }),
    });
    expect(first.status).toBe(200);
    expect(speak).toHaveBeenLastCalledWith(
      'First sentence.',
      expect.objectContaining({ enabled: true }),
      expect.objectContaining({ audioOnly: true }),
    );

    const second = await createApp().request('/api/voice/speech', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Second sentence.', language: 'zh-CN', audioOnlyContext: true, chunkIndex: 1 }),
    });
    expect(second.status).toBe(200);
    expect(speak).toHaveBeenLastCalledWith(
      'Second sentence.',
      expect.objectContaining({ enabled: true }),
      expect.objectContaining({ audioOnly: false }),
    );
  });
});

describe('boson voice settings access control', () => {
  beforeEach(() => {
    getDevice.mockReset();
    resolveApiKeySource.mockReset();
    resolveApiKeySource.mockResolvedValue('env');
  });

  it.each(['android', 'ios', 'harmonyos'] as const)(
    'allows paired %s devices to read /api/voice/boson while keeping mutations and reveal owner-only',
    async (platform) => {
      getDevice.mockReturnValue({ id: `device-${platform}`, platform });
      const app = createApp({
        principal: {
          kind: 'device',
          principalId: `device-${platform}`,
          deviceId: `device-${platform}`,
          scopes: [...DEFAULT_MOBILE_SCOPES],
        },
      });

      const readRes = await app.request('/api/voice/boson');
      expect(readRes.status).toBe(200);
      await expect(readRes.json()).resolves.toMatchObject({
        ok: true,
        payload: { credentialSource: 'env', defaultForNatural: false, voice: 'default', naturalModels: [] },
      });

      const writeRes = await app.request('/api/voice/boson', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ voice: 'chloe' }),
      });
      expect(writeRes.status).toBe(403);

      const revealRes = await app.request('/api/voice/boson/reveal-api-key', { method: 'POST' });
      expect(revealRes.status).toBe(403);
    },
  );

  it('allows legacy paired mobile devices without voice.configure scope to read /api/voice/boson', async () => {
    getDevice.mockReturnValue({ id: 'legacy-android', platform: 'android' });
    const app = createApp({
      principal: {
        kind: 'device',
        principalId: 'legacy-android',
        deviceId: 'legacy-android',
        scopes: ['sessions.read', 'sessions.write'],
      },
    });

    const readRes = await app.request('/api/voice/boson');
    expect(readRes.status).toBe(200);
  });

  it('rejects paired chrome extensions from reading /api/voice/boson', async () => {
    getDevice.mockReturnValue({ id: 'ext-1', platform: 'chrome' });
    const app = createApp({
      principal: {
        kind: 'device',
        principalId: 'ext-1',
        deviceId: 'ext-1',
        scopes: [...DEFAULT_BROWSER_EXTENSION_SCOPES],
      },
    });

    const readRes = await app.request('/api/voice/boson');
    expect(readRes.status).toBe(403);
  });

  it('keeps /api/voice/reveal-api-key owner-only with no-store caching', async () => {
    getDevice.mockReturnValue({ id: 'device-android', platform: 'android' });
    const mobileApp = createApp({
      principal: {
        kind: 'device',
        principalId: 'device-android',
        deviceId: 'device-android',
        scopes: [...DEFAULT_MOBILE_SCOPES],
      },
    });
    const mobileReveal = await mobileApp.request('/api/voice/reveal-api-key', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'stt', provider: 'openai' }),
    });
    expect(mobileReveal.status).toBe(403);

    const ownerApp = createApp({
      principal: {
        kind: 'owner',
        principalId: 'gateway-owner',
        scopes: ['gateway.admin'],
      },
    });
    const ownerReveal = await ownerApp.request('/api/voice/reveal-api-key', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'stt', provider: 'openai' }),
    });
    expect(ownerReveal.status).toBe(200);
    expect(ownerReveal.headers.get('cache-control')).toBe('no-store');
    await expect(ownerReveal.json()).resolves.toMatchObject({
      ok: true,
      payload: { kind: 'stt', provider: 'openai', apiKey: 'test', source: 'config' },
    });
  });
});
