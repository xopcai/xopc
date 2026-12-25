import { z } from 'zod';

export const voiceDisplayNamesSchema = z.strictObject({
  'zh-CN': z.string().min(1).optional(), en: z.string().min(1).optional(),
});

export const voiceModeCapabilitySchema = z.enum(['transcription', 'transcription.stream', 'speech', 'speech.stream', 'conversation']);
export const voiceManifestSchema = z.strictObject({
  protocolVersion: z.literal(1),
  serviceVersion: z.number().int().positive(),
  modes: z.array(voiceModeCapabilitySchema),
  transport: z.literal('websocket-pcm'),
  inputFormat: z.strictObject({ encoding: z.literal('pcm_s16le'), sampleRate: z.literal(16000), channels: z.literal(1) }),
  outputFormat: z.strictObject({ encoding: z.literal('pcm_s16le'), sampleRate: z.literal(24000), channels: z.literal(1) }),
  turnDetection: z.array(z.literal('server_vad')),
  bargeIn: z.boolean(), tools: z.boolean(), resumable: z.literal(false),
  voices: z.array(z.strictObject({
    id: z.string().min(1), name: z.string(), displayNames: voiceDisplayNamesSchema.optional(), languages: z.array(z.string()),
    gender: z.enum(['female', 'male']).optional(),
    style: z.string().optional(), description: z.string().optional(),
    modes: z.array(voiceModeCapabilitySchema).optional(),
  })),
  defaultVoice: z.string().min(1).optional(),
  limits: z.strictObject({ maxFrameBytes: z.number().int().positive().max(65536), maxSessionSeconds: z.number().int().positive() }),
});
export type VoiceManifest = z.infer<typeof voiceManifestSchema>;
export type VoiceModeCapability = z.infer<typeof voiceModeCapabilitySchema>;

/** Older catalogs apply each voice to every mode published by its model. */
export function voiceSupportsMode(voice: { modes?: VoiceModeCapability[] }, mode: VoiceModeCapability): boolean {
  return voice.modes === undefined || voice.modes.includes(mode);
}

export const voiceSelectionModeSchema = z.enum(['transcription', 'transcription.stream', 'speech', 'conversation']);
export const voiceSelectionSchema = z.strictObject({
  mode: voiceSelectionModeSchema,
  model: z.string().min(1).max(200),
  voice: z.string().min(1).max(200).optional(),
});
export const voiceSettingsCatalogSchema = z.strictObject({
  revision: z.string().min(1),
  catalogVersion: z.string().nullable(),
  selections: z.array(voiceSelectionSchema),
  models: z.array(z.strictObject({ id: z.string(), name: z.string(), displayNames: voiceDisplayNamesSchema.optional(), voice: voiceManifestSchema })),
});
export type VoiceSettingsCatalog = z.infer<typeof voiceSettingsCatalogSchema>;
export type VoiceSelection = z.infer<typeof voiceSelectionSchema>;
