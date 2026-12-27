import { describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../config/schema.js';
import type { StreamingSttEvent } from '../../../media-understanding/types.js';
import { createDictationVoiceEngine } from '../dictationEngine.js';
import type { VoiceTicketClaim } from '../runtime.types.js';

describe('createDictationVoiceEngine', () => {
  it('streams transcripts and commits cleanly', async () => {
    let emitStt!: (event: StreamingSttEvent) => void;
    const appendAudio = vi.fn();
    const commit = vi.fn(async () => {
      emitStt({ type: 'transcript_final', utteranceId: 'u1', revision: 1, text: 'hello world', language: 'en' });
    });
    const abort = vi.fn();
    const send = vi.fn();
    const onClose = vi.fn(async () => {});
    const claim: VoiceTicketClaim = {
      sessionId: crypto.randomUUID(),
      protocolVersion: 4,
      connectionEpoch: 1,
      resumeToken: 'r'.repeat(32),
      resumeGraceMs: 30_000,
      negotiatedTransport: 'websocket-pcm',
      negotiatedMediaV4: { transport: 'websocket-pcm', codec: 'pcm_s16le', frameDurationMs: 20 },
      bargeInConfig: { enabled: true, mode: 'transcript_guarded', localFadeMs: 15 },
      principalId: 'owner',
      request: {
        purpose: 'dictation',
        supportedProtocolVersions: [4],
        mediaPreferences: ['websocket-pcm'],
      },
      inputMode: 'server_vad',
      idleTimeoutMs: 60_000,
      maxSessionMs: 600_000,
      silenceDurationMs: 1200,
      stt: {
        plugin: {
          id: 'alibaba',
          streamingAudio: { defaultModel: 'test', models: ['test'], turnDetection: ['server_vad'] },
          openAudioStream: vi.fn(async ({ onEvent }) => {
            emitStt = onEvent;
            return { appendAudio, commit, abort };
          }),
        } as unknown as NonNullable<VoiceTicketClaim['stt']>['plugin'],
        model: 'test',
        route: { provider: 'alibaba', model: 'test', managed: false },
      },
      config: ConfigSchema.parse({ voice: { realtime: { enabled: true } } }),
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };

    const engine = createDictationVoiceEngine({
      claim,
      signal: new AbortController().signal,
      send,
      onClose,
    });
    await engine.start();
    const audio = new Uint8Array(640);
    engine.appendAudio(audio);
    expect(appendAudio).toHaveBeenCalledWith(audio);

    emitStt({ type: 'speech_started', utteranceId: 'u1' });
    emitStt({ type: 'transcript_delta', utteranceId: 'u1', revision: 1, text: 'hello' });
    await engine.commit();

    expect(send).toHaveBeenCalledWith('input.speech_started', { utteranceId: 'u1' });
    expect(send).toHaveBeenCalledWith('input.transcript.delta', { utteranceId: 'u1', revision: 1, text: 'hello' });
    expect(send).toHaveBeenCalledWith('input.transcript.final', { utteranceId: 'u1', revision: 1, text: 'hello world', language: 'en' });
    expect(onClose).toHaveBeenCalledWith('input_committed', true);
    await engine.close();
    expect(abort).toHaveBeenCalledWith('session_closed');
  });
});
