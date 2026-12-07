import { z } from 'zod';

import { TaskCommandSchema } from './tasks.js';

export const AutomationScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), at: z.string() }),
  z.object({ kind: z.literal('interval'), everyMs: z.number().positive(), anchorMs: z.number().optional() }),
  z.object({ kind: z.literal('cron'), expr: z.string(), tz: z.string().optional() }),
]);

export const AutomationTriggerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual') }),
  z.object({ kind: z.literal('schedule'), schedule: AutomationScheduleSchema }),
  z.object({ kind: z.literal('webhook'), secretId: z.string().optional() }),
  z.object({
    kind: z.literal('event'),
    eventType: z.string(),
    source: z.string().optional(),
    payloadMatch: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  }),
]);

export const AutomationActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('routine'), routineId: z.string(), version: z.number().int().positive(), hash: z.string() }),
  z.object({
    kind: z.literal('browser_workflow'),
    workflowId: z.string(),
    params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
    selfHeal: z.boolean().optional(),
    agentId: z.string().optional(),
    model: z.string().optional(),
    timeoutSeconds: z.number().positive().optional(),
  }),
  z.object({
    kind: z.literal('agent'),
    agentId: z.string().optional(),
    instruction: z.string(),
    mcpSourceId: z.string().max(200).optional(),
    workingDirectory: z.string().optional(),
    model: z.string().optional(),
    timeoutSeconds: z.number().positive().optional(),
  }),
  z.object({ kind: z.literal('task_command'), taskId: z.string(), command: TaskCommandSchema }),
  z.object({ kind: z.literal('assistant_task'), conversationId: z.string(), agentId: z.string(), instruction: z.string(),
    locale: z.enum(['zh', 'en']) }),
  z.object({
    kind: z.literal('system'),
    capability: z.enum([
      'home.advisor.refresh',
      'proactivity.tick',
      'proactive.pulse.flush',
      'memory.temporal_sweep',
      'memory.daily_reconciliation',
      'memory.weekly_knowledge',
    ]),
  }),
]);

export const AutomationRunStatusSchema = z.enum([
  'queued',
  'running',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
  'timeout',
]);

export const AutomationDeliveryDestinationSchema = z.discriminatedUnion('kind', [
  z.object({ key: z.string(), kind: z.literal('gateway_event') }),
  z.object({ key: z.string(), kind: z.literal('weixin'), conversationId: z.string().uuid(), principalId: z.string().min(1) }),
  z.object({ key: z.string(), kind: z.literal('webhook'), endpoint: z.string().url().startsWith('https://'), secretId: z.string() }),
  z.object({ key: z.string(), kind: z.literal('file'), targetId: z.string(), pathTemplate: z.string() }),
  z.object({ key: z.string(), kind: z.literal('card'), channelId: z.string(), templateId: z.string() }),
]);

export const AutomationSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  projectId: z.string().optional(),
  enabled: z.boolean(),
  trigger: AutomationTriggerSchema,
  action: AutomationActionSchema,
  safety: z.object({ mode: z.enum(['suggest_only', 'ask_before_apply', 'auto_apply']) }).optional(),
  conversationMode: z.enum(['new_session', 'continuous']).optional(),
  delivery: z.object({
    notificationPolicy: z.enum(['attention', 'all', 'none']),
    destinations: z.array(AutomationDeliveryDestinationSchema),
  }),
  reliability: z.object({
    executionTimeoutSeconds: z.number().positive().optional(),
    retryCount: z.number().int().nonnegative().optional(),
    maxConcurrentRuns: z.number().int().positive().optional(),
    disableAfterConsecutiveFailures: z.number().int().positive().optional(),
  }).optional(),
  management: z.object({
    owner: z.string(),
    editable: z.array(z.enum(['enabled', 'trigger'])),
    runnable: z.boolean(),
    deletable: z.boolean(),
  }).optional(),
  state: z.object({
    nextRunAtMs: z.number().optional(),
    runningRunId: z.string().optional(),
    lastRunAtMs: z.number().optional(),
    lastRunStatus: AutomationRunStatusSchema.optional(),
    lastError: z.string().optional(),
    consecutiveFailures: z.number().int().nonnegative().optional(),
  }),
  createdAtMs: z.number(),
  updatedAtMs: z.number(),
});

export const AutomationRunSchema = z.object({
  id: z.string(),
  automationId: z.string(),
  automationName: z.string(),
  status: AutomationRunStatusSchema,
  triggerSnapshot: AutomationTriggerSchema,
  actionSnapshot: AutomationActionSchema,
  manual: z.boolean(),
  createdAtMs: z.number(),
  startedAtMs: z.number().optional(),
  endedAtMs: z.number().optional(),
  durationMs: z.number().optional(),
  summary: z.string().optional(),
  error: z.string().optional(),
  conversationId: z.string().optional(),
  conversationShared: z.boolean().optional(),
  model: z.string().optional(),
  deadlineAtMs: z.number().optional(),
  currentPhase: z.enum(['queued', 'action', 'cancelling', 'completed']).optional(),
  cancelRequestedAtMs: z.number().optional(),
  cancelConfirmedAtMs: z.number().optional(),
  termination: z.object({
    reason: z.enum(['completed', 'failed', 'user_cancelled', 'deadline_exceeded']),
    component: z.enum(['automation', 'agent_turn', 'tool', 'mcp', 'process']).optional(),
    componentName: z.string().optional(),
    cancellationConfirmed: z.boolean(),
  }).optional(),
  heartbeatAtMs: z.number().optional(),
  leaseOwner: z.string().optional(),
  leaseExpiresAtMs: z.number().optional(),
  attemptNumber: z.number().int().positive().optional(),
  rootRunId: z.string().optional(),
});

export const AutomationRunEventSchema = z.object({
  id: z.string(),
  runId: z.string(),
  automationId: z.string(),
  type: z.enum([
    'run.queued',
    'run.started',
    'run.deadline_resolved',
    'run.cancel_requested',
    'run.cancel_confirmed',
    'run.cancellation_unconfirmed',
    'run.recovered',
    'action.started',
    'action.retry_scheduled',
    'action.completed',
    'action.failed',
    'run.completed',
  ]),
  message: z.string(),
  data: z.unknown().optional(),
  createdAtMs: z.number(),
});

export const AutomationMetricsSchema = z.object({
  totalAutomations: z.number().int().nonnegative(),
  enabledAutomations: z.number().int().nonnegative(),
  runningRuns: z.number().int().nonnegative(),
  failedLastHour: z.number().int().nonnegative(),
  nextRun: z.object({ automationId: z.string(), name: z.string(), runAtMs: z.number() }).optional(),
  pendingEvents: z.number().int().nonnegative(),
  oldestPendingEventAgeMs: z.number().int().nonnegative(),
  projectionDeadLetters: z.number().int().nonnegative(),
  pendingRunDeliveries: z.number().int().nonnegative(),
  runDeliveryDeadLetters: z.number().int().nonnegative(),
  pendingResultDeliveries: z.number().int().nonnegative(),
  resultDeliveryDeadLetters: z.number().int().nonnegative(),
  activeExecutions: z.number().int().nonnegative(),
  activeDeliveryLeases: z.number().int().nonnegative(),
});

export type Automation = z.infer<typeof AutomationSchema>;
export type AutomationAction = z.infer<typeof AutomationActionSchema>;
export type AutomationMetrics = z.infer<typeof AutomationMetricsSchema>;
export type AutomationRun = z.infer<typeof AutomationRunSchema>;
export type AutomationRunEvent = z.infer<typeof AutomationRunEventSchema>;
export type AutomationRunStatus = z.infer<typeof AutomationRunStatusSchema>;
export type AutomationSchedule = z.infer<typeof AutomationScheduleSchema>;
export type AutomationTrigger = z.infer<typeof AutomationTriggerSchema>;
