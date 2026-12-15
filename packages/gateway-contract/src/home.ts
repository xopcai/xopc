import { z } from 'zod';
import { TaskOutboxItemSchema } from './task-outbox.js';
import { ObservationStateSchema } from './observation.js';
import { OneShotWorkbenchAlertSchema } from './proactivity.js';
import { SpaceGlanceCardSchema } from './space-layout.js';

export const HomeDecisionSchema = z.object({
  id: z.string(),
  kind: z.enum(['task', 'connector_approval']),
  title: z.string(),
  detail: z.string().optional(),
  reason: z.enum([
    'needs_input',
    'blocked',
    'user_input',
    'user_approval',
    'dependency',
    'external',
    'scheduled',
    'retry',
    'paused',
    'overdue',
    'due_soon',
    'decision_needed',
    'approval_required',
  ]),
  urgency: z.enum(['now', 'soon']),
  href: z.string(),
  projectId: z.string().optional(),
  projectName: z.string().optional(),
  dueAt: z.number().int().nonnegative().optional(),
  updatedAt: z.number(),
  response: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('connector_approval'), approvalId: z.string() }),
    z.object({ kind: z.literal('task'), taskId: z.string(), canRetry: z.boolean() }),
  ]).optional(),
});

export const HomeAttentionSchema = z.object({
  id: z.string(),
  kind: z.enum(['automation_run']),
  runId: z.string(),
  title: z.string(),
  detail: z.string(),
  reason: z.enum(['run_failed', 'run_timeout']),
  href: z.string(),
  updatedAt: z.number(),
  conversationId: z.string().optional(),
});

export const HomeActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('task_review'), label: z.string(), taskId: z.string() }),
  z.object({ type: z.literal('retry_task'), label: z.string(), taskId: z.string() }),
  z.object({
    type: z.literal('open'),
    label: z.string(),
    href: z.string(),
  }),
  z.object({
    type: z.literal('connector_decision'),
    label: z.string(),
    approvalId: z.string(),
    decision: z.enum(['approve', 'deny']),
  }),
  z.object({
    type: z.literal('retry_run'),
    label: z.string(),
    subjectKind: z.enum(['automation_run']),
    runId: z.string(),
  }),
  z.object({
    type: z.literal('acknowledge_run'),
    label: z.string(),
    subjectKind: z.enum(['automation_run']),
    runId: z.string(),
  }),
]);

export const HomeWorkbenchItemSchema = z.object({
  id: z.string(),
  kind: z.enum(['decision', 'failure', 'running', 'scheduled']),
  title: z.string(),
  summary: z.string(),
  projectId: z.string().optional(),
  projectName: z.string().optional(),
  recommendation: z.string().optional(),
  dueAt: z.number().int().nonnegative().optional(),
  statusLabel: z.string().optional(),
  backgroundState: z.enum(['waiting', 'paused']).optional(),
  updatedAt: z.number(),
  openAction: HomeActionSchema.optional(),
  primaryAction: HomeActionSchema.optional(),
  secondaryActions: z.array(HomeActionSchema).max(2).default([]),
  unreadFollowUp: OneShotWorkbenchAlertSchema.optional(),
});

export const HomeRunningConversationSchema = z.object({
  conversationId: z.string(),
  runId: z.string(),
  title: z.string().optional(),
  agentId: z.string().optional(),
  updatedAt: z.number(),
});

export const HomeEvidenceSchema = z.strictObject({
  id: z.string().trim().min(1).max(300),
  sourceType: z.enum(['project', 'task', 'conversation', 'calendar', 'mail', 'communication', 'file', 'user_model']),
  sourceRef: z.string().trim().min(1).max(1_000),
  revision: z.string().trim().min(1).max(300),
  observation: z.string().trim().min(1).max(1_000),
  observedAt: z.number().int().nonnegative(),
  freshUntil: z.number().int().nonnegative(),
  href: z.string().trim().min(1).max(2_000).optional(),
});

export const HomeCapabilityReadinessSchema = z.strictObject({
  kind: z.enum(['connector', 'skill', 'agent']),
  capability: z.string().trim().min(1).max(200),
  resolvedId: z.string().trim().min(1).max(300).optional(),
  readiness: z.enum(['ready', 'needs_setup', 'unavailable']),
  required: z.boolean(),
  recoveryPath: z.string().trim().min(1).max(2_000).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
});

export const HomeCapabilityBlockerSchema = z.strictObject({
  kind: z.enum(['connector', 'skill', 'agent']),
  capability: z.string().trim().min(1).max(200),
  code: z.enum([
    'not_installed', 'disabled', 'agent_not_allowed', 'scope_too_narrow',
    'connection_missing', 'account_selection_required', 'reauthorization_required',
    'requirements_unmet', 'model_invocation_disabled', 'tool_gated', 'agent_unavailable',
  ]),
  message: z.string().trim().min(1).max(500),
  recoveryPath: z.string().trim().min(1).max(2_000),
});

export const HomeCapabilityPreflightSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('ready') }),
  z.strictObject({
    state: z.literal('needs_setup'),
    blockers: z.array(HomeCapabilityBlockerSchema).min(1).max(12),
    recoveryActions: z.array(z.strictObject({
      capability: z.string().trim().min(1).max(200),
      href: z.string().trim().min(1).max(2_000),
    })).min(1).max(12),
    degradedAction: z.strictObject({ mode: z.literal('degraded_start') }).optional(),
  }),
]);

export const HomeEvidenceGroupSchema = z.strictObject({
  summary: z.string().trim().min(1).max(300),
  evidenceIds: z.array(z.string().trim().min(1).max(300)).min(1).max(8),
});

export const HomeEvidencePresentationSchema = z.strictObject({
  version: z.literal(1),
  locale: z.enum(['zh', 'en']),
  groups: z.array(HomeEvidenceGroupSchema).min(1).max(8),
});

export const HomeOpportunitySchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  revision: z.number().int().positive(),
  kind: z.enum(['project_next_step', 'delivery_risk', 'meeting_prep', 'commitment_follow_up', 'automation_candidate']),
  projectId: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(160),
  outcome: z.string().trim().min(1).max(1_000),
  rationale: z.string().trim().min(1).max(1_500),
  evidence: z.array(HomeEvidenceSchema).min(1).max(8),
  evidencePresentation: HomeEvidencePresentationSchema.optional(),
  confidence: z.enum(['high', 'medium', 'low']),
  urgency: z.enum(['now', 'today', 'this_week']),
  estimatedMinutes: z.number().int().min(1).max(480).optional(),
  risk: z.enum(['analysis', 'external_read', 'file_write', 'external_write']),
  proposedSteps: z.array(z.string().trim().min(1).max(500)).min(1).max(6),
  capabilities: z.array(HomeCapabilityReadinessSchema).max(12),
  verification: z.array(z.string().trim().min(1).max(500)).max(8),
  ctaLabel: z.string().trim().min(1).max(60).optional(),
  actionPrompt: z.string().trim().min(1).max(4_000),
  degradedActionPrompt: z.string().trim().min(1).max(4_000).optional(),
  continuation: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('automation'),
      reason: z.literal('repeated_success'),
      href: z.string().trim().min(1).max(4_000),
      successCount: z.number().int().min(2),
    }),
  ]).optional(),
  actions: z.strictObject({
    canStart: z.boolean(),
    canDiscuss: z.boolean(),
    degradedStartAvailable: z.boolean(),
  }),
  generatedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
});

export const HomeClarificationSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  revision: z.number().int().positive(),
  question: z.string().trim().min(1).max(500),
  options: z.array(z.strictObject({
    id: z.string().trim().min(1).max(100),
    label: z.string().trim().min(1).max(200),
  })).min(2).max(3),
  evidenceIds: z.array(z.string().trim().min(1).max(300)).min(1).max(8),
});

export const HomeAdvisorSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('disabled') }),
  z.strictObject({
    state: z.literal('quiet'),
    reason: z.enum([
      'no_change',
      'insufficient_value',
      'model_unavailable',
      'generation_failed',
      'budget_exhausted',
    ]),
  }),
  z.strictObject({
    state: z.literal('refreshing'),
    previous: HomeOpportunitySchema.optional(),
    requestedAt: z.number().int().nonnegative(),
  }),
  z.strictObject({
    state: z.literal('clarification'),
    question: HomeClarificationSchema,
    generatedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
  }),
  z.strictObject({
    state: z.literal('ready'),
    primary: HomeOpportunitySchema,
    alternatives: z.array(HomeOpportunitySchema).max(2),
    placement: z.enum(['primary', 'compact']),
    generatedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
    stale: z.boolean(),
  }),
]);

export const HomeAdvisorRefreshRequestSchema = z.strictObject({
  idempotencyKey: z.string().trim().min(1).max(200),
  locale: z.string().trim().max(30).optional(),
});

export const HomeOpportunityFeedbackRequestSchema = z.strictObject({
  idempotencyKey: z.string().trim().min(1).max(200),
  expectedRevision: z.number().int().positive(),
  kind: z.enum(['already_done', 'irrelevant', 'too_early', 'source_incorrect', 'less_like_this', 'snoozed']),
  reasonCode: z.string().trim().min(1).max(100).optional(),
  note: z.string().trim().min(1).max(1_000).optional(),
  snoozedUntil: z.number().int().nonnegative().optional(),
});

export const HomeOpportunityFeedbackUndoRequestSchema = z.strictObject({
  idempotencyKey: z.string().trim().min(1).max(200),
});

export const HomeOpportunityHistoryItemSchema = z.strictObject({
  opportunity: HomeOpportunitySchema,
  status: z.enum([
    'available',
    'started',
    'discussing',
    'completed',
    'snoozed',
    'dismissed',
    'expired',
    'superseded',
  ]),
  feedbackKind: z.enum([
    'started',
    'discussed',
    'already_done',
    'irrelevant',
    'too_early',
    'source_incorrect',
    'less_like_this',
    'snoozed',
  ]).optional(),
  updatedAt: z.number().int().nonnegative(),
  snoozedUntil: z.number().int().nonnegative().optional(),
  href: z.string().trim().min(1).max(2_000).optional(),
});

export const HomeOpportunityHistoryResponseSchema = z.strictObject({
  items: z.array(HomeOpportunityHistoryItemSchema).max(100),
});

export const HomeOpportunityActionRequestSchema = z.strictObject({
  idempotencyKey: z.string().trim().min(1).max(200),
  expectedRevision: z.number().int().positive(),
  mode: z.enum(['start', 'degraded_start', 'discuss']),
});

export const HomeOpportunityActionResponseSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('task'), taskId: z.string(), href: z.string() }),
  z.strictObject({ outcome: z.literal('chat_draft'), href: z.string() }),
  z.strictObject({ outcome: z.literal('needs_setup'), preflight: HomeCapabilityPreflightSchema }),
]);

export const HomeOvernightDeliverySummarySchema = z.object({
  taskId: z.string(),
  title: z.string(),
  summary: z.string(),
  phase: z.string(),
  verdict: z.enum(['achieved', 'partial', 'not_achieved']).optional(),
  criteriaPassed: z.number().int().nonnegative(),
  criteriaTotal: z.number().int().nonnegative(),
  costUsd: z.string().optional(),
  costCompleteness: z.enum(['complete', 'partial', 'unknown']),
  totalTokens: z.number().int().nonnegative(),
  pendingOutboxCount: z.number().int().nonnegative(),
  completedAt: z.number().int().nonnegative(),
  projectName: z.string().optional(),
});

export const HomeEveningCandidateSchema = z.object({
  id: z.string(),
  title: z.string(),
  objective: z.string(),
  templateId: z.enum(['research_brief', 'weekly_digest', 'competitor_scan', 'data_synthesis', 'code_audit']),
  projectName: z.string().optional(),
});

export const HomeResponseSchema = z.object({
  observation: ObservationStateSchema.optional(),
  runningConversations: z.array(HomeRunningConversationSchema).default([]),
  recentDeliveries: z.array(z.object({
    id: z.string(),
    kind: z.enum(['task', 'automation']),
    subjectId: z.string(),
    projectId: z.string().optional(),
    title: z.string(),
    summary: z.string(),
    completedAt: z.number(),
    read: z.boolean(),
    href: z.string(),
  })).default([]),
  overnightDeliveries: z.array(HomeOvernightDeliverySummarySchema).optional(),
  pendingOutbox: z.array(TaskOutboxItemSchema).optional(),
  eveningCandidates: z.array(HomeEveningCandidateSchema).optional(),
  resumable: z.array(z.object({
    id: z.string(),
    kind: z.enum(['task', 'conversation']),
    title: z.string(),
    summary: z.string().optional(),
    projectName: z.string().optional(),
    updatedAt: z.number(),
    href: z.string(),
  })).default([]),
  needsUser: z.array(HomeWorkbenchItemSchema),
  background: z.array(HomeWorkbenchItemSchema),
  backgroundCount: z.number().int().nonnegative(),
  decisions: z.array(HomeDecisionSchema),
  unreadFollowUps: z.array(OneShotWorkbenchAlertSchema).optional(),
  spaceGlances: z.array(SpaceGlanceCardSchema).max(6).optional(),
  advisor: HomeAdvisorSchema,
  attentionPolicy: z.object({
    visibleDecisionCount: z.number().int().nonnegative(),
    suppressedDecisionCount: z.number().int().nonnegative(),
    visibleAttentionCount: z.number().int().nonnegative(),
    suppressedAttentionCount: z.number().int().nonnegative(),
  }).default({
    visibleDecisionCount: 0,
    suppressedDecisionCount: 0,
    visibleAttentionCount: 0,
    suppressedAttentionCount: 0,
  }),
});

export const HomeAdviceMetricsSchema = z.strictObject({
  window: z.strictObject({ since: z.number().int().nonnegative(), until: z.number().int().nonnegative() }),
  currentStrategyVersion: z.string().trim().min(1).max(100),
  generations: z.strictObject({
    total: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    quiet: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    estimatedCostUsd: z.number().nonnegative(),
  }),
  outcomes: z.strictObject({
    opportunities: z.number().int().nonnegative(),
    started: z.number().int().nonnegative(),
    discussed: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    corrected: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
  }),
  rates: z.strictObject({
    start: z.number().min(0).max(1),
    completionFromStarted: z.number().min(0).max(1),
    correction: z.number().min(0).max(1),
  }),
  feedback: z.strictObject({
    alreadyDone: z.number().int().nonnegative(),
    irrelevant: z.number().int().nonnegative(),
    tooEarly: z.number().int().nonnegative(),
    sourceIncorrect: z.number().int().nonnegative(),
    lessLikeThis: z.number().int().nonnegative(),
  }),
  strategies: z.array(z.strictObject({
    version: z.string().trim().min(1).max(100),
    generations: z.number().int().nonnegative(),
    opportunities: z.number().int().nonnegative(),
    started: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
  })),
});

export const TaskValueMetricsSchema = z.object({
  northStar: z.object({
    weeklyTrustedProgress: z.number(),
    weeklyActiveUsers: z.number(),
    trustedProgressPerWeeklyActiveUser: z.number(),
  }),
  tasks: z.object({
    total: z.number(),
    achieved: z.number(),
    partial: z.number(),
    notAchieved: z.number(),
    userCorrected: z.number(),
    achievementRate: z.number(),
    correctionRate: z.number(),
    trusted: z.number(),
    trustedRate: z.number(),
    firstPassAccepted: z.number().optional(),
    firstPassAcceptanceRate: z.number().optional(),
    avgReviewLatencyMs: z.number().nullable().optional(),
    totalCostMicrousd: z.number().optional(),
    avgCostMicrousdPerDelivery: z.number().nullable().optional(),
    totalTokens: z.number().optional(),
    unknownCostDeliveries: z.number().optional(),
  }),
});

export const MobileChatStarterCitationSchema = z.strictObject({
  anchorText: z.string().trim().min(1).max(120),
  sourceType: z.enum([
    'project',
    'task',
    'conversation',
    'calendar',
    'mail',
    'communication',
    'github',
    'local_git',
    'local_folder',
    'web_watch',
    'file',
    'user_model',
  ]),
  sourceLabel: z.string().trim().min(1).max(120),
  excerpt: z.string().trim().min(1).max(600),
  observedAt: z.number().int().nonnegative().optional(),
  href: z.string().trim().min(1).max(2_000).optional(),
});

export const MobileChatStarterCardSchema = z.strictObject({
  id: z.string().trim().min(1).max(240),
  source: z.enum([
    'project_context',
    'proactive_inbox',
    'follow_up_matter',
    'home_opportunity',
    'pulse_digest',
    'welcome_readiness',
  ]),
  iconKind: z.enum([
    'integration',
    'code_change',
    'mail',
    'calendar',
    'risk',
    'research',
    'digest',
    'project',
    'setup',
  ]),
  title: z.string().trim().min(1).max(180),
  teaser: z.string().trim().min(1).max(240),
  summary: z.string().trim().min(1).max(800),
  citations: z.array(MobileChatStarterCitationSchema).max(6).default([]),
  ctaLabel: z.string().trim().min(1).max(60),
  prefillPrompt: z.string().trim().min(1).max(4_000),
  contextBinding: z.strictObject({
    projectId: z.string().trim().min(1).max(200).optional(),
    projectName: z.string().trim().min(1).max(200).optional(),
    evidenceCount: z.number().int().nonnegative(),
  }).optional(),
  backgroundAction: z.strictObject({
    kind: z.enum(['start_opportunity', 'approve_proactive_item']),
    targetId: z.string().trim().min(1).max(200),
    expectedRevision: z.number().int().positive().optional(),
    label: z.string().trim().min(1).max(60),
  }).optional(),
  feedbackTarget: z.strictObject({
    kind: z.enum(['home_opportunity', 'proactive_item', 'follow_up_matter', 'readiness_idea']),
    targetId: z.string().trim().min(1).max(200),
    expectedRevision: z.number().int().positive().optional(),
  }).optional(),
  expiresAt: z.number().int().nonnegative().optional(),
});

export const MobileChatStartersResponseSchema = z.strictObject({
  greeting: z.strictObject({
    callName: z.string().trim().min(1).max(120).optional(),
    timezone: z.string().trim().min(1).max(100).optional(),
  }),
  scope: z.strictObject({
    kind: z.enum(['global', 'project']),
    projectId: z.string().trim().min(1).max(200).optional(),
    projectName: z.string().trim().min(1).max(200).optional(),
  }),
  cards: z.array(MobileChatStarterCardSchema).max(5),
  clarification: HomeClarificationSchema.optional(),
  isColdStart: z.boolean(),
  generatedAt: z.number().int().nonnegative(),
});

export type HomeDecision = z.infer<typeof HomeDecisionSchema>;
export type HomeAttention = z.infer<typeof HomeAttentionSchema>;
export type HomeAction = z.infer<typeof HomeActionSchema>;
export type HomeWorkbenchItem = z.infer<typeof HomeWorkbenchItemSchema>;
export type HomeRunningConversation = z.infer<typeof HomeRunningConversationSchema>;
export type HomeEvidence = z.infer<typeof HomeEvidenceSchema>;
export type HomeEvidencePresentation = z.infer<typeof HomeEvidencePresentationSchema>;
export type HomeCapabilityReadiness = z.infer<typeof HomeCapabilityReadinessSchema>;
export type HomeCapabilityBlocker = z.infer<typeof HomeCapabilityBlockerSchema>;
export type HomeCapabilityPreflight = z.infer<typeof HomeCapabilityPreflightSchema>;
export type HomeOpportunity = z.infer<typeof HomeOpportunitySchema>;
export type HomeClarification = z.infer<typeof HomeClarificationSchema>;
export type HomeAdvisor = z.infer<typeof HomeAdvisorSchema>;
export type HomeAdvisorRefreshRequest = z.infer<typeof HomeAdvisorRefreshRequestSchema>;
export type HomeOpportunityFeedbackRequest = z.infer<typeof HomeOpportunityFeedbackRequestSchema>;
export type HomeOpportunityFeedbackUndoRequest = z.infer<typeof HomeOpportunityFeedbackUndoRequestSchema>;
export type HomeOpportunityHistoryItem = z.infer<typeof HomeOpportunityHistoryItemSchema>;
export type HomeOpportunityHistoryResponse = z.infer<typeof HomeOpportunityHistoryResponseSchema>;
export type HomeOpportunityActionRequest = z.infer<typeof HomeOpportunityActionRequestSchema>;
export type HomeOpportunityActionResponse = z.infer<typeof HomeOpportunityActionResponseSchema>;
export type HomeResponse = z.infer<typeof HomeResponseSchema>;
export type HomeOvernightDeliverySummary = z.infer<typeof HomeOvernightDeliverySummarySchema>;
export type HomeEveningCandidate = z.infer<typeof HomeEveningCandidateSchema>;
export type HomeDelivery = HomeResponse['recentDeliveries'][number];
export type HomeResumeItem = HomeResponse['resumable'][number];
export type HomeAdviceMetrics = z.infer<typeof HomeAdviceMetricsSchema>;
export type TaskValueMetrics = z.infer<typeof TaskValueMetricsSchema>;
export type MobileChatStarterCitation = z.infer<typeof MobileChatStarterCitationSchema>;
export type MobileChatStarterCard = z.infer<typeof MobileChatStarterCardSchema>;
export type MobileChatStartersResponse = z.infer<typeof MobileChatStartersResponseSchema>;

export function parseHomeResponse(value: unknown): HomeResponse {
  return HomeResponseSchema.parse(value);
}
