import { z } from 'zod';

import { ResponseLanguageSchema } from '../i18n/response-language.js';
import type { KnowledgeReadPolicy } from './domain.js';

export const DEFAULT_ASSISTANT_IDLE_COMPACTION = {
  enabled: true,
  idleMs: 10_000,
  triggerThreshold: 0.6,
  maxTriggerTokens: 45_000,
  cooldownMs: 60_000,
  timeoutMs: 30_000,
  keepRecentTokens: 12_000,
  summaryMaxTokens: 16_000,
};

export const DEFAULT_CONTEXT_COMPACTION_POLICY = {
  enabled: true,
  triggerThreshold: 0.8,
  reserveTokens: 8_192,
  minMessagesBeforeCompact: 10,
  keepRecentTokens: 20_000,
  recentTurnsPreserve: 3,
  summaryMaxTokens: 16_000,
  summaryChunkTokens: 24_000,
  summaryTimeoutMs: 180_000,
  summaryRetries: 2,
  reasoningLevel: 'off' as const,
  qualityGuard: true,
  gapAudit: true,
  minToolResultKeepChars: 1_000,
  maxActiveTranscriptBytes: 2_000_000,
  postCompactionSections: ['Session Startup', 'Red Lines'],
  assistantIdle: DEFAULT_ASSISTANT_IDLE_COMPACTION,
};

export const ContextCompactionPolicySchema = z
  .object({
    assistantIdle: z.object({
      enabled: z.boolean().default(true),
      idleMs: z.number().int().min(1000).max(300_000).default(10_000),
      triggerThreshold: z.number().min(0.1).max(0.9).default(0.6),
      maxTriggerTokens: z.number().int().min(4_000).max(500_000).default(45_000),
      cooldownMs: z.number().int().min(1000).max(600_000).default(60_000),
      timeoutMs: z.number().int().min(1000).max(120_000).default(30_000),
      keepRecentTokens: z.number().int().min(1000).default(12_000),
      summaryMaxTokens: z.number().int().min(256).default(16_000),
      model: z.string().min(1).optional(),
    }).strict().default(DEFAULT_ASSISTANT_IDLE_COMPACTION),
    enabled: z.boolean().default(true),
    triggerThreshold: z.number().min(0.1).max(0.98).default(0.8),
    reserveTokens: z.number().int().min(1_024).default(8_192),
    minMessagesBeforeCompact: z.number().int().min(2).default(10),
    keepRecentTokens: z.number().int().min(1_000).default(20_000),
    recentTurnsPreserve: z.number().int().min(1).max(12).default(3),
    summaryMaxTokens: z.number().int().min(256).default(16_000),
    summaryChunkTokens: z.number().int().min(1_000).default(24_000),
    summaryTimeoutMs: z.number().int().min(1_000).max(600_000).default(180_000),
    summaryRetries: z.number().int().min(0).max(5).default(2),
    reasoningLevel: z.enum(['off', 'low']).default('off'),
    qualityGuard: z.boolean().default(true),
    gapAudit: z.boolean().default(true),
    model: z.string().min(1).optional(),
    minToolResultKeepChars: z.number().int().min(200).default(1_000),
    maxActiveTranscriptBytes: z.number().int().min(64_000).default(2_000_000),
    postCompactionSections: z.array(z.string().min(1)).max(12).default(['Session Startup', 'Red Lines']),
  })
  .strict()
  .default(DEFAULT_CONTEXT_COMPACTION_POLICY);

const WritePolicySchema = z.enum(['deny', 'confirm', 'allow']);

export const UserModelConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    writePolicy: z.enum(['deny', 'allow']).default('allow'),
    sensitiveWritePolicy: WritePolicySchema.default('confirm'),
    showMemoryReferences: z.boolean().default(true),
    processingPolicy: z.enum(['local_only', 'remote_allowed']).default('remote_allowed'),
    extraction: z.object({
      reviewIntervalTurns: z.number().int().min(1).max(1_000).default(10),
      maxHistoryMessages: z.number().int().min(1).max(200).default(80),
      maxDurationMs: z.number().int().min(1_000).max(600_000).default(120_000),
    }).strip().default({
      reviewIntervalTurns: 10,
      maxHistoryMessages: 80,
      maxDurationMs: 120_000,
    }),
  })
  .strict()
  .default({
    enabled: true,
    writePolicy: 'allow',
    sensitiveWritePolicy: 'confirm',
    showMemoryReferences: true,
    processingPolicy: 'remote_allowed',
    extraction: {
      reviewIntervalTurns: 10,
      maxHistoryMessages: 80,
      maxDurationMs: 120_000,
    },
  });

export const KnowledgeMemoryConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    writePolicy: z.enum(['deny', 'allow']).default('allow'),
    learning: z.object({
      idleFlushMs: z.number().int().min(1_000).max(600_000).default(60_000),
      maxBatchChars: z.number().int().min(4_000).max(120_000).default(30_000),
      maxDailyBatches: z.number().int().min(1).max(10_000).default(100),
    }).strip().optional(),
    readScopes: z.array(z.enum(['global', 'agent', 'workspace', 'project', 'session']))
      .default(['global', 'agent', 'workspace', 'project', 'session']),
    contentSources: z.array(z.enum(['memory', 'local_import', 'connector']))
      .default(['memory', 'local_import']),
  }).strip()
  .default({
    enabled: true,
    writePolicy: 'allow',
    readScopes: ['global', 'agent', 'workspace', 'project', 'session'],
    contentSources: ['memory', 'local_import'],
  });

const DeepRecallConfigSchema = z.object({
  enabled: z.boolean().default(true),
  timeoutMs: z.number().int().min(100).max(30_000).default(8_000),
  maxSessions: z.number().int().min(1).max(200).default(60),
  maxEvidence: z.number().int().min(2).max(12).default(6),
}).strict().default({ enabled: true, timeoutMs: 8_000, maxSessions: 60, maxEvidence: 6 });

export const ContextPlanningConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    maxAssertions: z.number().int().min(1).max(100).default(20),
    maxKnowledge: z.number().int().min(0).max(100).default(12),
    maxChars: z.number().int().min(500).max(50_000).default(6_000),
    deepRecall: DeepRecallConfigSchema,
    compaction: ContextCompactionPolicySchema,
  })
  .strict()
  .default({
    enabled: true,
    maxAssertions: 20,
    maxKnowledge: 12,
    maxChars: 6_000,
    deepRecall: DeepRecallConfigSchema.parse({}),
    compaction: DEFAULT_CONTEXT_COMPACTION_POLICY,
  });

export const UserContextConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    preferences: z
      .object({
        responseLanguage: ResponseLanguageSchema.default('auto'),
      })
      .strict()
      .default({ responseLanguage: 'auto' }),
    // Accept retired settings in installed configs while keeping PATCH validation strict.
    userModel: z.preprocess((value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value) || !('maintenance' in value)) return value;
      const { maintenance: _retired, ...current } = value;
      return current;
    }, UserModelConfigSchema),
    knowledgeMemory: KnowledgeMemoryConfigSchema,
    contextPlanning: ContextPlanningConfigSchema,
  })
  .strict()
  .default({
    enabled: true,
    preferences: { responseLanguage: 'auto' },
    userModel: UserModelConfigSchema.parse({}),
    knowledgeMemory: KnowledgeMemoryConfigSchema.parse({}),
    contextPlanning: ContextPlanningConfigSchema.parse({}),
  });

export type UserContextConfig = z.infer<typeof UserContextConfigSchema>;
export type UserModelConfig = z.infer<typeof UserModelConfigSchema>;
export type KnowledgeMemoryConfig = z.infer<typeof KnowledgeMemoryConfigSchema>;
export type ContextPlanningConfig = z.infer<typeof ContextPlanningConfigSchema>;

export function resolveKnowledgeReadPolicy(config: KnowledgeMemoryConfig): KnowledgeReadPolicy {
  return {
    scopes: config.readScopes,
    contentSources: config.contentSources,
  };
}
