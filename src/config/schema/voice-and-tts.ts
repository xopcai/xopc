import { higgsVoiceSchema } from '@xopcai/realtime-protocol/voice';
import { z } from 'zod';

const TtsProviderConfigCatchallSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.unknown()),
  z.record(z.string(), z.unknown()),
]);

export const TTSProviderConfigSchema = z
  .object({
    apiKey: z.string().optional(),
    model: z.string().optional(),
    voice: z.string().optional(),
  })
  .catchall(TtsProviderConfigCatchallSchema);

export const TTSFallbackConfigSchema = z.object({
  enabled: z.boolean().default(true),
  order: z
    .array(z.string().min(1))
    .default(['openai', 'alibaba', 'minimax', 'edge']),
});

export const TTSModelOverridesConfigSchema = z.object({
  enabled: z.boolean().default(true),
  allowText: z.boolean().default(true),
  allowProvider: z.boolean().default(false),
  allowVoice: z.boolean().default(true),
  allowModelId: z.boolean().default(true),
  allowVoiceSettings: z.boolean().default(false),
  allowNormalization: z.boolean().default(false),
  allowSeed: z.boolean().default(false),
});

export const TTSEdgeConfigSchema = z.object({
  enabled: z.boolean().default(true),
  voice: z.string().optional(),
  lang: z.string().optional(),
  outputFormat: z.string().optional(),
  pitch: z.string().optional(),
  rate: z.string().optional(),
  volume: z.string().optional(),
  proxy: z.string().optional(),
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
});

export const TTSSummarizationConfigSchema = z.object({
  enabled: z.boolean().optional(),
  targetLength: z.number().int().min(1).optional(),
  threshold: z.number().int().min(1).optional(),
  model: z.string().optional(),
});

export const TTSConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    /** Primary provider id — any registered SpeechProviderPlugin id. */
    provider: z.string().min(1).default('edge'),
    trigger: z.enum(['off', 'always', 'inbound', 'tagged']).default('off'),
    fallback: TTSFallbackConfigSchema.optional(),
    maxTextLength: z.number().int().min(1).default(512),
    timeoutMs: z.number().int().min(1000).max(180000).default(60000),
    summarization: TTSSummarizationConfigSchema.optional(),
    modelOverrides: TTSModelOverridesConfigSchema.optional(),
    /** Provider settings map keyed by provider id. */
    providers: z.record(z.string(), TTSProviderConfigSchema).optional(),
  })
  .strict();

export type TTSConfig = z.infer<typeof TTSConfigSchema>;

export const VoiceRefinementConfigSchema = z
  .object({
    mode: z.enum(['off', 'punctuation', 'light', 'custom']).default('off'),
    /** Optional provider/model reference used only when refinement is enabled. */
    model: z.string().min(1).optional(),
    customInstruction: z.string().max(4000).optional(),
  })
  .strict();

export const VoiceConfigSchema = z
  .object({
    languageMode: z.enum(['auto', 'manual']).optional(),
    language: z.enum(['en', 'zh']).optional(),
    input: z
      .object({
        refinement: VoiceRefinementConfigSchema.optional(),
      })
      .strict()
      .optional(),
    realtime: z
      .object({
        enabled: z.boolean().default(false),
        defaultEngine: z.enum(['auto', 'agent', 'omni']).default('auto'),
        silenceDurationMs: z.number().int().min(300).max(2_000).default(1200),
        idleTimeoutMs: z.number().int().min(10_000).max(300_000).default(60_000),
        maxDictationMs: z.number().int().min(10_000).max(3_600_000).default(600_000),
        maxConversationMs: z.number().int().min(10_000).max(7_200_000).default(3_600_000),
        bargeIn: z.boolean().default(true),
        assistant: z.object({
          model: z.string().trim().min(1).max(200).optional(),
          historyTokens: z.number().int().min(1000).max(16000).optional(),
          thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).default('off'),
        }).strict().prefault({}),
        boson: z.strictObject({ defaultForNatural: z.boolean(), voice: higgsVoiceSchema }).optional(),
        stt: z.object({
          provider: z.enum(['alibaba', 'xopc-cloud']),
          model: z.string().min(1).max(200),
          speechNoiseThreshold: z.number().min(-1).max(1).optional(),
        }).strict().optional(),
        /** Conversation output selection; credentials stay in the provider configuration. */
        tts: z.object({
          provider: z.enum(['alibaba', 'xopc-cloud']),
          model: z.string().min(1).max(200).optional(),
          voice: z.string().trim().min(1).max(200).optional(),
        }).strict().optional(),
        omni: z.object({
          provider: z.enum(['alibaba', 'xopc-cloud', 'qwen-token-plan-cn']),
          model: z.string().min(1).max(200),
          voice: z.string().min(1).max(100),
          baseUrl: z.string().url().optional(),
          apiKey: z.string().min(1).optional(),
          instructions: z.string().max(8_000).default('You are a friendly voice companion. Keep replies conversational and concise.'),
        }).strict().optional(),
      })
      .strict()
      .prefault({}),
  })
  .strict()
  .optional();

export type VoiceConfig = z.infer<typeof VoiceConfigSchema>;

export const MessagesConfigSchema = z.object({
  /** Voice (text-to-speech) output configuration. */
  tts: TTSConfigSchema.optional(),
}).optional();
