import { z } from 'zod';

export {
  voiceManifestSchema,
  voiceModeCapabilitySchema,
  voiceSelectionSchema,
  voiceSettingsCatalogSchema,
  voiceSupportsMode,
  type VoiceManifest,
  type VoiceModeCapability,
  type VoiceSelection,
  type VoiceSettingsCatalog,
} from './voice-catalog.js';

import {
  HIGGS_REALTIME_REF,
  HIGGS_REALTIME_VOICES,
  VOICE_REALTIME_HEARTBEAT_INTERVAL_MS,
  VOICE_REALTIME_MAX_BINARY_FRAME_BYTES,
  VOICE_REALTIME_PROTOCOL_VERSION,
  VOICE_REALTIME_PROXY_WS_PATH,
  VOICE_REALTIME_START_TIMEOUT_MS,
  VOICE_REALTIME_WS_PATH,
  VOICE_TIMING_METRICS,
  higgsVoiceSchema,
  voiceInputModeSchema,
  voiceLanguageSchema,
  voicePcmFormatSchema,
  voiceProviderRouteSchema,
  voicePurposeSchema,
  voiceRouteSchema,
  type HiggsVoice,
} from './voice-common.js';
export {
  HIGGS_REALTIME_REF,
  HIGGS_REALTIME_VOICES,
  VOICE_REALTIME_HEARTBEAT_INTERVAL_MS,
  VOICE_REALTIME_MAX_BINARY_FRAME_BYTES,
  VOICE_REALTIME_PROTOCOL_VERSION,
  VOICE_REALTIME_PROXY_WS_PATH,
  VOICE_REALTIME_START_TIMEOUT_MS,
  VOICE_REALTIME_WS_PATH,
  VOICE_TIMING_METRICS,
  higgsVoiceSchema,
  voiceInputModeSchema,
  voiceLanguageSchema,
  voicePcmFormatSchema,
  voiceProviderRouteSchema,
  voicePurposeSchema,
  voiceRouteSchema,
  type HiggsVoice,
};

import {
  VOICE_REALTIME_PROTOCOL_V4,
  VoiceReceiveStateV4,
  createVoiceSessionRequestV4Schema,
  createVoiceSessionResponseV4Schema,
  parseVoiceClientMessageV4,
  parseVoiceServerEventV4,
  voiceClientMessageV4Schema,
  voiceServerEventV4Schema,
  type CreateVoiceSessionRequestV4,
  type CreateVoiceSessionResponseV4,
  type VoiceClientMessageV4,
  type VoiceServerEventV4,
} from './voice-v4.js';

export const voiceCallPreferencesSchema = z.strictObject({
  naturalModel: z.string().trim().min(1).max(300).optional(),
  higgsVoice: higgsVoiceSchema.optional(),
});
export type VoiceCallPreferences = z.infer<typeof voiceCallPreferencesSchema>;
export const voiceCallPreferencesPatchSchema = voiceCallPreferencesSchema.partial().extend({
  naturalModel: voiceCallPreferencesSchema.shape.naturalModel.unwrap().nullable().optional(),
  higgsVoice: higgsVoiceSchema.nullable().optional(),
});
export type VoiceCallPreferencesPatch = z.infer<typeof voiceCallPreferencesPatchSchema>;

const availabilitySchema = z.strictObject({
  available: z.boolean(),
  reasonCode: z.enum(['VOICE_DISABLED', 'PROVIDER_UNAVAILABLE']).optional(),
});

export const realtimeVoiceStatusSchema = z.object({
  enabled: z.boolean(),
  omni: voiceProviderRouteSchema.nullable(),
  stt: voiceProviderRouteSchema.nullable(),
  capabilities: z.strictObject({
    dictation: availabilitySchema,
    natural: availabilitySchema,
    languages: z.array(voiceLanguageSchema),
    bargeIn: z.boolean(),
    mediaTransports: z.array(z.enum(['quic-opus', 'webrtc-opus', 'websocket-opus', 'websocket-pcm'])).min(1),
    protocolVersions: z.array(z.literal(VOICE_REALTIME_PROTOCOL_V4)).optional(),
  }),
});
export type RealtimeVoiceStatus = z.infer<typeof realtimeVoiceStatusSchema>;

// Canonical voice realtime schemas & parsers (v4 is the sole protocol after M4 retirement of v3).
export const createVoiceSessionRequestSchema = createVoiceSessionRequestV4Schema;
export const createVoiceSessionResponseSchema = createVoiceSessionResponseV4Schema;
export const voiceClientMessageSchema = voiceClientMessageV4Schema;
export const voiceServerEventSchema = voiceServerEventV4Schema;
export const parseVoiceClientMessage = parseVoiceClientMessageV4;
export const parseVoiceServerEvent = parseVoiceServerEventV4;
export const VoiceReceiveState = VoiceReceiveStateV4;

export type VoicePurpose = z.infer<typeof voicePurposeSchema>;
export type VoiceInputMode = z.infer<typeof voiceInputModeSchema>;
export type VoiceLanguage = z.infer<typeof voiceLanguageSchema>;
export type VoicePcmFormat = z.infer<typeof voicePcmFormatSchema>;
export type VoiceProviderRoute = z.infer<typeof voiceProviderRouteSchema>;
export type VoiceRoute = z.infer<typeof voiceRouteSchema>;
export type CreateVoiceSessionRequest = CreateVoiceSessionRequestV4;
export type NaturalVoiceBackend = CreateVoiceSessionRequest['naturalBackend'];
export type CreateVoiceSessionResponse = CreateVoiceSessionResponseV4;
export type VoiceClientMessage = VoiceClientMessageV4;
export type VoiceServerEvent = VoiceServerEventV4;

export const VOICE_REALTIME_MAX_CONTROL_FRAME_BYTES = 192 * 1024;

export function parseVoiceClientJsonFrame(text: string): unknown {
  if (new TextEncoder().encode(text).byteLength > VOICE_REALTIME_MAX_CONTROL_FRAME_BYTES) {
    throw new Error(`Voice control frame exceeds ${VOICE_REALTIME_MAX_CONTROL_FRAME_BYTES} bytes`);
  }
  return JSON.parse(text) as unknown;
}

export * from './voice-frame-v4.js';
export * from './voice-v4.js';
