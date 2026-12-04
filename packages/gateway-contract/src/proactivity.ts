import { z } from 'zod';

export const PROACTIVE_MESSAGE_TYPE = 'proactive_message';
export const ProactiveProvenanceSchema = z.object({
  outreachId: z.string().uuid(),
  reasonKind: z.enum(['follow_up', 'discussion', 'change', 'prepared']),
  authority: z.enum(['user_explicit', 'inferred']),
}).strict();
export type ProactiveProvenance = z.infer<typeof ProactiveProvenanceSchema>;
export const ProactiveMessageSchema = z.object({
  version: z.literal(1),
  outreachId: z.string().uuid(),
  threadId: z.string().uuid(),
  conversationId: z.string().uuid(),
  originTranscriptId: z.string().min(1),
  text: z.string().trim().min(1).max(12000),
  provenance: ProactiveProvenanceSchema,
  createdAt: z.number().int().nonnegative(),
}).strict();
export type ProactiveMessage = z.infer<typeof ProactiveMessageSchema>;
export function parseProactiveMessage(value: unknown): ProactiveMessage | undefined {
  const result = ProactiveMessageSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
export const ProactivitySettingsSchema = z.object({
  revision: z.number().int().positive().default(1),
  mode: z.enum(['off', 'follow_up', 'balanced']).default('balanced'),
  timezone: z.string().max(100).default('Asia/Shanghai').refine(value => {
    try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
  }, 'Invalid timezone'),
  quietStart: z.number().int().min(0).max(23).default(22),
  quietEnd: z.number().int().min(0).max(23).default(8),
  dailyMessages: z.number().int().min(0).max(10).default(2),
  dailyModelCalls: z.number().int().min(0).max(100).default(12),
}).strict();
export type ProactivitySettings = z.infer<typeof ProactivitySettingsSchema>;
export const ProactiveFeedbackSchema = z.object({
  idempotencyKey: z.string().min(1).max(200),
  kind: z.enum(['helpful', 'irrelevant', 'stop', 'defer', 'adjust']),
  scope: z.enum(['message', 'thread']).default('message'),
  until: z.number().int().positive().optional(),
  preparation: z.enum(['brief', 'thorough']).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.kind === 'defer' && !value.until) ctx.addIssue({ code: 'custom', message: 'A defer time is required' });
  if (value.kind === 'adjust' && !value.preparation) ctx.addIssue({ code: 'custom', message: 'A preparation preference is required' });
  if ((value.kind === 'stop' || value.kind === 'adjust') && value.scope !== 'thread') {
    ctx.addIssue({ code: 'custom', message: 'A lasting change requires thread scope' });
  }
});
export type ProactiveFeedback = z.infer<typeof ProactiveFeedbackSchema>;
export const ProactiveStrategyRollbackSchema = z.object({
  versionId: z.string().uuid(), revision: z.number().int().positive(),
  idempotencyKey: z.string().min(1).max(200),
}).strict();
export const ProactiveStrategyStateSchema = z.object({
  preparation: z.enum(['brief', 'thorough']).nullable(),
  versions: z.array(z.object({ id: z.string().uuid(), revision: z.number().int().positive(),
    kind: z.enum(['stop', 'defer', 'adjust', 'rollback']), createdAt: z.number(),
    preparation: z.enum(['brief', 'thorough']).nullable(),
  })),
});
export const ProactiveInterestCandidateSchema = z.object({
  id: z.string().uuid(), subject: z.string(), summary: z.string(),
  status: z.enum(['candidate', 'completed', 'expired']), confidence: z.number().min(0).max(1),
  independentStatements: z.number().int(), independentDays: z.number().int(),
  lastSupportedAt: z.number(), expiresAt: z.number(),
  sources: z.array(z.object({ entryId: z.string(), excerpt: z.string(), observedAt: z.number() })),
});
export const OneShotDestinationSchema = z.enum(['assistant', 'workbench']);
export type OneShotDestination = z.infer<typeof OneShotDestinationSchema>;

export const OneShotTerminalReasonSchema = z.enum([
  'delivered',
  'resolved_before_check',
  'stopped',
  'expired',
  'task_closed',
  'task_deleted',
  'access_revoked',
  'conversation_reset',
]);
export type OneShotTerminalReason = z.infer<typeof OneShotTerminalReasonSchema>;

export const OneShotDisplayStateSchema = z.enum([
  'scheduled',
  'queued_delivery',
  'delivered',
  'resolved_before_check',
  'stopped',
  'expired',
  'ended',
]);
export type OneShotDisplayState = z.infer<typeof OneShotDisplayStateSchema>;

export const OneShotOutreachSummarySchema = z.object({
  outreachId: z.string().uuid(),
  state: z.enum(['decided', 'ready', 'published', 'stale', 'cancelled']),
  destination: OneShotDestinationSchema,
  text: z.string().nullable().optional(),
  publishedAt: z.number().nullable(),
  acknowledgedAt: z.number().nullable(),
});
export type OneShotOutreachSummary = z.infer<typeof OneShotOutreachSummarySchema>;

/**
 * One-Shot Conditional Follow-Up (`proactive_attention_threads` with `follow_up_mode = 'one_shot'`).
 * Represents a single-check conditional reminder tied to one active `TaskWait` (`user_input | approval`).
 *
 * Distinct from Home Intelligence Continuing Goals (`HomeContinuingGoal` / `FollowUp` in `./follow-ups.ts`,
 * stored in `home_followups`).
 */
export const OneShotFollowUpDtoSchema = z.object({
  followUpId: z.string().uuid(),
  status: z.enum(['candidate', 'active', 'paused', 'completed', 'expired']),
  displayState: OneShotDisplayStateSchema,
  revision: z.number().int().positive(),
  subject: z.string(),
  summary: z.string(),
  taskId: z.string(),
  taskTitle: z.string().optional(),
  projectId: z.string().nullable(),
  projectName: z.string().optional(),
  waitId: z.string(),
  waitKind: z.enum(['user_input', 'approval']).optional(),
  waitSummary: z.string().optional(),
  destination: OneShotDestinationSchema,
  timezone: z.string(),
  checkAt: z.number(),
  validUntil: z.number(),
  lastCheckedAt: z.number().nullable(),
  lastCheckError: z.string().nullable(),
  terminalReason: OneShotTerminalReasonSchema.nullable(),
  conversationId: z.string(),
  outreach: OneShotOutreachSummarySchema.nullable(),
  sourcesAvailable: z.boolean(),
  sources: z.array(z.object({
    conversationId: z.string(),
    transcriptId: z.string(),
    entryId: z.string(),
    excerpt: z.string(),
  })),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type OneShotFollowUpDto = z.infer<typeof OneShotFollowUpDtoSchema>;

export const OneShotWorkbenchAlertSchema = z.object({
  followUpId: z.string().uuid(),
  outreachId: z.string().uuid(),
  taskId: z.string(),
  waitId: z.string(),
  title: z.string(),
  text: z.string(),
  publishedAt: z.number(),
});
export type OneShotWorkbenchAlert = z.infer<typeof OneShotWorkbenchAlertSchema>;

export const StopOneShotFollowUpRequestSchema = z.object({
  expectedRevision: z.number().int().positive().optional(),
  idempotencyKey: z.string().min(1).max(200),
}).strict();
export type StopOneShotFollowUpRequest = z.infer<typeof StopOneShotFollowUpRequestSchema>;

export const StopOneShotFollowUpResponseSchema = z.object({
  outcome: z.enum(['stopped', 'already_delivered', 'already_ended']),
  followUp: OneShotFollowUpDtoSchema,
}).strict();
export type StopOneShotFollowUpResponse = z.infer<typeof StopOneShotFollowUpResponseSchema>;

export const ProactiveProvenanceDetailSchema = z.object({
  provenance: ProactiveProvenanceSchema,
  thread: z.object({ id: z.string(), subject: z.string(), status: z.string(), revision: z.number(), nextCheckAt: z.number().nullable() }),
  whyNow: z.string(),
  sources: z.array(z.object({ conversationId: z.string(), transcriptId: z.string(), entryId: z.string(), excerpt: z.string() })),
  sourcesAvailable: z.boolean(),
  strategy: ProactiveStrategyStateSchema.optional(),
  oneShotFollowUp: OneShotFollowUpDtoSchema.optional(),
});
export type ProactiveProvenanceDetail = z.infer<typeof ProactiveProvenanceDetailSchema>;
