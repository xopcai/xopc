import { z } from 'zod';

export const VOICE_REALTIME_PROTOCOL_VERSION = 4 as const;
export const VOICE_REALTIME_WS_PATH = '/api/voice/realtime/v4/ws' as const;
export const VOICE_REALTIME_PROXY_WS_PATH = '/api/realtime/v1/ws?transport=voice-v4' as const;
export const VOICE_REALTIME_MAX_BINARY_FRAME_BYTES = 64 * 1024;
export const VOICE_REALTIME_START_TIMEOUT_MS = 10_000;
export const VOICE_REALTIME_HEARTBEAT_INTERVAL_MS = 15_000;

export const voicePurposeSchema = z.enum(['dictation', 'conversation']);
export const HIGGS_REALTIME_REF = 'boson/higgs-realtime';
export const HIGGS_REALTIME_VOICES = ['default', 'chloe', 'oliver'] as const;
export const higgsVoiceSchema = z.enum(HIGGS_REALTIME_VOICES);
export type HiggsVoice = z.infer<typeof higgsVoiceSchema>;

export const voiceInputModeSchema = z.enum(['server_vad', 'hybrid_eou']);
export const voiceLanguageSchema = z.enum(['zh', 'en']);
export const VOICE_TIMING_METRICS = [
  'speech_end_to_audio_received',
  'speech_end_to_audio_scheduled',
  'speech_end_to_audio_buffered',
  'local_stop',
] as const;

export const voicePcmFormatSchema = z.strictObject({
  encoding: z.literal('pcm_s16le'),
  sampleRate: z.union([z.literal(16_000), z.literal(24_000)]),
  channels: z.literal(1),
});

export const voiceProviderRouteSchema = z.strictObject({
  provider: z.string().min(1).max(100),
  model: z.string().min(1).max(200),
  managed: z.boolean(),
});

export const voiceRouteSchema = z.discriminatedUnion('engine', [
  z.strictObject({ engine: z.literal('dictation'), stt: voiceProviderRouteSchema }),
  z.strictObject({ engine: z.literal('omni'), omni: voiceProviderRouteSchema }),
]);
