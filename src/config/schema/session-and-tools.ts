import semver from 'semver';
import { z } from 'zod';

import { deepseekSearchEndpoint } from '../../agent/tools/search/providers/deepseek-protocol.js';

export const SessionDmScopeSchema = z.enum([
  'main',
  'per-peer',
  'per-channel-peer',
  'per-account-channel-peer',
]);

export const SessionStorageConfigSchema = z.object({
  pruneAfterMs: z.number().optional(),
  maxEntries: z.number().optional(),
});

export const SessionResetModeSchema = z.enum(['daily', 'idle']);

export const SessionResetConfigSchema = z
  .object({
    mode: SessionResetModeSchema.optional(),
    /** Local hour (0–23) for the daily reset boundary. */
    atHour: z.number().int().min(0).max(23).optional(),
    /** Sliding idle window (minutes). When set with daily mode, whichever expires first wins. */
    idleMinutes: z.number().int().min(0).optional(),
  })
  .strict();

export const SessionResetByTypeSchema = z
  .object({
    direct: SessionResetConfigSchema.optional(),
    group: SessionResetConfigSchema.optional(),
    thread: SessionResetConfigSchema.optional(),
  })
  .strict();

export const SessionScopeSchema = z.enum(['per-sender', 'global']);

export const SessionConfigSchema = z
  .object({
    scope: SessionScopeSchema.default('per-sender'),
    mainKey: z.string().default('main'),
    dmScope: SessionDmScopeSchema.default('main'),
    identityLinks: z.record(z.string(), z.array(z.string())).optional(),
    resetTriggers: z.array(z.string()).optional(),
    reset: SessionResetConfigSchema.optional(),
    resetByType: SessionResetByTypeSchema.optional(),
    resetByChannel: z.record(z.string(), SessionResetConfigSchema).optional(),
    storage: SessionStorageConfigSchema.optional(),
  })
  .strict()
  .prefault({});

/** Channel buckets — shapes validated post-parse by registered channel plugins. */
export const ChannelsConfigSchema = z.record(z.string(), z.unknown()).default({});

export const SearchProviderEntrySchema = z.object({
  type: z.enum(['brave', 'tavily', 'bing', 'searxng', 'deepseek']),
  apiKey: z.string().optional(),
  /** SearXNG instance URL or optional DeepSeek HTTPS API base URL. */
  url: z.string().optional(),
  disabled: z.boolean().optional(),
}).superRefine((entry, context) => {
  if (entry.type !== 'deepseek' || !entry.url) return;
  try {
    deepseekSearchEndpoint(entry.url);
  } catch {
    context.addIssue({ code: 'custom', path: ['url'], message: 'Invalid DeepSeek API base URL' });
  }
});

export type SearchProviderEntry = z.infer<typeof SearchProviderEntrySchema>;

export const WebSearchConfigSchema = z.object({
  maxResults: z.number().default(5),
  /** Ordered manual providers; when none are usable, try XOPC Cloud then HTML fallback. */
  providers: z.array(SearchProviderEntrySchema).default([]),
});

export type WebSearchConfig = z.infer<typeof WebSearchConfigSchema>;

export const WebsiteBlocklistSchema = z.object({
  /** Master switch. Default false (no blocking). */
  enabled: z.boolean().default(false),
  /** Domain patterns to block (e.g. "example.com", "*.evil.org"). */
  domains: z.array(z.string()).default([]),
});

export type WebsiteBlocklistConfig = z.infer<typeof WebsiteBlocklistSchema>;

export const WebToolsConfigSchema = z.object({
  /** Search result HTML fallback: cn → Bing, otherwise DuckDuckGo */
  region: z.enum(['cn', 'global']).optional(),
  search: WebSearchConfigSchema.optional(),
  /** Domain blocklist for web_fetch / web_extract / browser tools. */
  blocklist: WebsiteBlocklistSchema.optional(),
});

export type WebToolsConfig = z.infer<typeof WebToolsConfigSchema>;

const SttProviderConfigCatchallSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.unknown()),
  z.record(z.string(), z.unknown()),
]);

export const STTProviderConfigSchema = z
  .object({
    apiKey: z.string().optional(),
    model: z.string().optional(),
    baseUrl: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    language: z.string().optional(),
    prompt: z.string().optional(),
  })
  .catchall(SttProviderConfigCatchallSchema);

export const STTFallbackConfigSchema = z.object({
  enabled: z.boolean().default(false),
  order: z.array(z.string().min(1)).default([]),
});

export const MediaUnderstandingCapabilitiesSchema = z
  .array(z.enum(['image', 'audio', 'video']))
  .optional();

export const MediaUnderstandingModelSchema = z
  .object({
    provider: z.string().optional(),
    model: z.string().optional(),
    capabilities: MediaUnderstandingCapabilitiesSchema,
    type: z.union([z.literal('provider'), z.literal('cli')]).optional(),
    command: z.string().optional(),
    baseUrl: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    apiKey: z.string().optional(),
    language: z.string().optional(),
    prompt: z.string().optional(),
  })
  .catchall(SttProviderConfigCatchallSchema);

export const STTConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Primary provider id — any registered MediaUnderstandingProvider id. */
    provider: z.string().min(1).default('openai'),
    fallback: STTFallbackConfigSchema.prefault({}),
    timeoutMs: z.number().int().min(1000).max(180000).optional(),
    /** Ordered model entries for this capability (OpenClaw `tools.media.audio.models`). */
    models: z.array(MediaUnderstandingModelSchema).optional(),
    /** Provider settings map keyed by provider id. */
    providers: z.record(z.string(), STTProviderConfigSchema).optional(),
  })
  .strict();

export type STTConfig = z.infer<typeof STTConfigSchema>;

export const ToolsMediaAudioConfigSchema = STTConfigSchema;

export const ToolsMediaConfigSchema = z
  .object({
    /** Shared model entries applied across media capabilities when entry lacks capabilities. */
    models: z.array(MediaUnderstandingModelSchema).optional(),
    /** Audio (speech-to-text) capability provider config. */
    audio: ToolsMediaAudioConfigSchema.optional(),
  })
  .optional();

export const ToolsConfigSchema = z.object({
  web: WebToolsConfigSchema.optional(),
  /**
   * Per-capability media providers. Currently only `audio` (STT) is wired;
   * `image` / `video` slots are reserved for future capabilities.
   */
  media: ToolsMediaConfigSchema,
}).prefault({
  web: {
    search: {},
  },
});

const RuntimePreferenceSchema = z.enum([
  'managed-only',
  'managed-first',
  'system-first',
  'system-only',
]);

const RuntimeProvisionSchema = z.enum(['eager', 'on-demand', 'disabled']);

const RuntimeVersionRequestSchema = z.string()
  .trim()
  .min(1)
  .max(128)
  .refine(
    (value) => !value.includes('/') && !value.includes('\\') && !value.includes('\0'),
    'Runtime version must not contain path separators',
  )
  .refine((value) => semver.validRange(value) !== null, 'Runtime version must be a valid SemVer version or range');

const LanguageRuntimeSchema = z.object({
  enabled: z.boolean().default(true),
  version: RuntimeVersionRequestSchema.optional(),
  preference: RuntimePreferenceSchema.default('managed-first'),
  provision: RuntimeProvisionSchema.default('on-demand'),
});

export const RuntimeToolsConfigSchema = z.object({
  enabled: z.boolean().default(true),
  node: LanguageRuntimeSchema.prefault({ provision: 'eager' }),
  python: LanguageRuntimeSchema.prefault({}),
  uv: z.object({
    enabled: z.boolean().default(true),
    version: RuntimeVersionRequestSchema.optional(),
  }).prefault({}),
  download: z.object({
    bundleDir: z.string().min(1).optional(),
    proxy: z.string().url().optional(),
    source: z.enum(['auto', 'website-only', 'direct-only']).default('auto'),
    gatewayBaseUrl: z.string().url().default('https://xopc.ai/api/runtime/v1'),
    timeoutMs: z.number().int().min(10_000).max(1_800_000).default(600_000),
  }).strict().prefault({}),
  retention: z.object({
    keepVersions: z.number().int().min(1).max(5).default(2),
    maxCacheBytes: z.number().int().positive().optional(),
  }).prefault({}),
}).prefault({});

export type RuntimeToolsConfig = z.infer<typeof RuntimeToolsConfigSchema>;
