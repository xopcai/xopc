import { z } from 'zod';

export const MIN_CHAT_SCHEDULE_INTERVAL_MS = 60_000;
export const DEFAULT_CHAT_SCHEDULE_MAX_RUNS = 50;
export const DEFAULT_CHAT_SCHEDULE_MAX_FAILURES = 3;
export const DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS = 24;

export const ChatScheduleModeSchema = z.enum(['watch', 'direct']);
export type ChatScheduleMode = z.infer<typeof ChatScheduleModeSchema>;

export const ChatScheduleBusyPolicySchema = z.enum(['skip', 'queue']);
export type ChatScheduleBusyPolicy = z.infer<typeof ChatScheduleBusyPolicySchema>;

export const ChatScheduleRuleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('interval'),
    everyMs: z.number().int().min(MIN_CHAT_SCHEDULE_INTERVAL_MS).max(7 * 24 * 60 * 60 * 1000),
    anchorMs: z.number().int().nonnegative().optional(),
  }),
  z.object({
    kind: z.literal('cron'),
    expr: z.string().trim().min(1).max(120),
    tz: z.string().trim().min(1).max(80).optional(),
  }),
]);

export type ChatScheduleRule = z.infer<typeof ChatScheduleRuleSchema>;

export const ChatScheduleStatusSchema = z.enum([
  'draft',
  'active',
  'paused',
  'completed',
  'expired',
  'failed',
  'cancelled',
]);

export type ChatScheduleStatus = z.infer<typeof ChatScheduleStatusSchema>;

export const ChatScheduleStoppedBySchema = z.enum([
  'user',
  'agent_tool',
  'watcher',
  'max_runs',
  'expired',
  'consecutive_failures',
  'transcript_reset',
]);

export type ChatScheduleStoppedBy = z.infer<typeof ChatScheduleStoppedBySchema>;

export const ChatScheduleRunStatusSchema = z.enum([
  'running',
  'succeeded',
  'noop',
  'skipped',
  'failed',
  'cancelled',
]);

export type ChatScheduleRunStatus = z.infer<typeof ChatScheduleRunStatusSchema>;

export const ChatScheduleWatchDecisionSchema = z.enum(['noop', 'dispatch', 'stop']);
export type ChatScheduleWatchDecision = z.infer<typeof ChatScheduleWatchDecisionSchema>;

export const ChatScheduleSkipReasonSchema = z.enum([
  'active_run',
  'queued_inputs',
  'awaiting_clarification',
  'awaiting_secret',
  'session_blocked',
]);

export type ChatScheduleSkipReason = z.infer<typeof ChatScheduleSkipReasonSchema>;

export const ChatScheduleGovernanceReasonSchema = z.enum([
  'quiet_hours',
  'late_arrival_skip',
  'subject_stopped',
  'mode_off',
  'quota_exhausted',
]);
export type ChatScheduleGovernanceReason = z.infer<typeof ChatScheduleGovernanceReasonSchema>;

export const ChatScheduleSchema = z.object({
  id: z.string().min(1),
  conversationId: z.string().min(1),
  transcriptId: z.string().min(1),
  mode: ChatScheduleModeSchema.default('watch'),
  status: ChatScheduleStatusSchema,
  /** Message template sent to the main chat (on every tick in `direct` mode, or when Watcher dispatches in `watch` mode). */
  prompt: z.string().min(1).max(8000),
  /** Instructions for the isolated sidecar Watcher to fetch data and decide whether to dispatch or stop (`watch` mode). */
  watchPrompt: z.string().max(8000).optional(),
  /** Persisted cursor / summary written by the sidecar Watcher to avoid re-dispatching already-seen changes. */
  watcherState: z.string().max(8000).optional(),
  /** Optional native agent ID used by the sidecar Watcher (`watch` mode). */
  watcherAgentId: z.string().trim().min(1).max(120).optional(),
  /** Optional explicit model ref (`provider/modelId`) used by the sidecar Watcher (`watch` mode). */
  watcherModel: z.string().trim().min(1).max(200).optional(),
  schedule: ChatScheduleRuleSchema,
  stopCondition: z.string().max(2000).optional(),
  busyPolicy: ChatScheduleBusyPolicySchema.default('skip'),
  maxRuns: z.number().int().positive().max(1000).nullable().optional(),
  runCount: z.number().int().nonnegative(),
  skipCount: z.number().int().nonnegative(),
  consecutiveFailures: z.number().int().nonnegative(),
  maxConsecutiveFailures: z.number().int().positive().max(20),
  expiresAtMs: z.number().int().positive().nullable().optional(),
  nextRunAtMs: z.number().int().positive().nullable().optional(),
  lastRunAtMs: z.number().int().positive().nullable().optional(),
  lastRunStatus: ChatScheduleRunStatusSchema.nullable().optional(),
  stoppedReason: z.string().max(1000).optional(),
  stoppedEvidence: z.string().max(2000).optional(),
  stoppedBy: ChatScheduleStoppedBySchema.optional(),
  stoppedAtMs: z.number().int().positive().optional(),
  createdAtMs: z.number().int().nonnegative(),
  updatedAtMs: z.number().int().nonnegative(),
  delegated: z.boolean().optional(),
  respectQuietHours: z.boolean().optional(),
  lastTickAtMs: z.number().int().positive().nullable().optional(),
});

export type ChatSchedule = z.infer<typeof ChatScheduleSchema>;

export const ChatScheduleRunSchema = z.object({
  id: z.string().min(1),
  scheduleId: z.string().min(1),
  conversationId: z.string().min(1),
  roundNumber: z.number().int().nonnegative(),
  status: ChatScheduleRunStatusSchema,
  decision: ChatScheduleWatchDecisionSchema.optional(),
  skipReason: ChatScheduleSkipReasonSchema.optional(),
  sessionInputId: z.string().optional(),
  agentRunId: z.string().optional(),
  stoppedSchedule: z.boolean(),
  stopReason: z.string().optional(),
  stopEvidence: z.string().optional(),
  watcherSummary: z.string().optional(),
  summary: z.string().optional(),
  error: z.string().optional(),
  triggeredAtMs: z.number().int().nonnegative(),
  finishedAtMs: z.number().int().nonnegative().optional(),
  governanceReason: ChatScheduleGovernanceReasonSchema.optional(),
});

export type ChatScheduleRun = z.infer<typeof ChatScheduleRunSchema>;

export const CreateChatScheduleInputSchema = z.object({
  mode: ChatScheduleModeSchema.default('watch'),
  prompt: z.string().trim().min(1).max(8000),
  watchPrompt: z.string().trim().max(8000).optional(),
  /** Optional initial cursor / baseline snapshot captured via read-only probe before activating watch mode. */
  initialWatcherState: z.string().trim().max(8000).optional(),
  watcherAgentId: z.string().trim().min(1).max(120).optional(),
  watcherModel: z.string().trim().min(1).max(200).optional(),
  schedule: ChatScheduleRuleSchema,
  stopCondition: z.string().trim().max(2000).optional(),
  busyPolicy: ChatScheduleBusyPolicySchema.optional(),
  maxRuns: z.number().int().positive().max(1000).nullable().optional(),
  maxConsecutiveFailures: z.number().int().positive().max(20).optional(),
  expiresAtMs: z.number().int().positive().nullable().optional(),
  expiresInHours: z.number().positive().max(24 * 30).nullable().optional(),
  delegated: z.boolean().optional(),
  respectQuietHours: z.boolean().optional(),
});

export type CreateChatScheduleInput = z.infer<typeof CreateChatScheduleInputSchema>;

export const UpdateChatScheduleInputSchema = z.object({
  mode: ChatScheduleModeSchema.optional(),
  prompt: z.string().trim().min(1).max(8000).optional(),
  watchPrompt: z.string().trim().max(8000).nullable().optional(),
  watcherState: z.string().max(8000).nullable().optional(),
  watcherAgentId: z.string().trim().max(120).nullable().optional(),
  watcherModel: z.string().trim().max(200).nullable().optional(),
  schedule: ChatScheduleRuleSchema.optional(),
  stopCondition: z.string().trim().max(2000).nullable().optional(),
  busyPolicy: ChatScheduleBusyPolicySchema.optional(),
  status: z.enum(['active', 'paused', 'completed', 'cancelled']).optional(),
  maxRuns: z.number().int().positive().max(1000).nullable().optional(),
  maxConsecutiveFailures: z.number().int().positive().max(20).optional(),
  expiresAtMs: z.number().int().positive().nullable().optional(),
  expiresInHours: z.number().positive().max(24 * 30).nullable().optional(),
  respectQuietHours: z.boolean().optional(),
  stoppedReason: z.string().trim().max(1000).optional(),
});

export type UpdateChatScheduleInput = z.infer<typeof UpdateChatScheduleInputSchema>;

export const ChatScheduleStatePayloadSchema = z.object({
  conversationId: z.string().min(1),
  /** Primary non-draft schedule (soonest active, else paused, else latest terminal) for single-item compatibility. */
  schedule: ChatScheduleSchema.nullable(),
  /** Latest pending draft proposal for single-item compatibility. */
  draft: ChatScheduleSchema.nullable(),
  /** All non-draft, non-cancelled schedules attached to this conversation. */
  schedules: z.array(ChatScheduleSchema).default([]),
  /** All pending draft proposals attached to this conversation. */
  drafts: z.array(ChatScheduleSchema).default([]),
  runs: z.array(ChatScheduleRunSchema),
});

export type ChatScheduleStatePayload = z.infer<typeof ChatScheduleStatePayloadSchema>;

export const ChatScheduleUpdatedEventSchema = z.object({
  conversationId: z.string().min(1),
  /** The specific schedule that changed (or primary schedule), used by notification planning and compat listeners. */
  schedule: ChatScheduleSchema.nullable(),
  draft: ChatScheduleSchema.nullable(),
  /** Full current list of non-draft, non-cancelled schedules for this conversation. */
  schedules: z.array(ChatScheduleSchema).optional(),
  /** Full current list of pending draft proposals for this conversation. */
  drafts: z.array(ChatScheduleSchema).optional(),
  latestRun: ChatScheduleRunSchema.nullable().optional(),
});

export type ChatScheduleUpdatedEvent = z.infer<typeof ChatScheduleUpdatedEventSchema>;
