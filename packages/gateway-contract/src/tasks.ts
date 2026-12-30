import { z } from 'zod';

import {
  TaskAttentionItemSchema,
  TaskStatusSchema,
  TaskWaitSchema,
} from './task-lifecycle.js';
import { TaskRunSchema } from './task-runs.js';
import { DeliverableSchema } from './turn-outcome.js';
import { OneShotFollowUpDtoSchema } from './proactivity.js';

export {
  TaskAttentionItemSchema,
  TaskStatusSchema,
  TaskWaitSchema,
  isTerminalTaskStatus,
  TERMINAL_TASK_STATUSES,
  type TaskStatus,
} from './task-lifecycle.js';

export const TaskPrioritySchema = z.enum(['low', 'normal', 'high', 'critical']);

export const TaskChangedFieldSchema = z.enum([
  'title',
  'body',
  'status',
  'priority',
  'dueAt',
  'projectId',
  'parentTaskId',
  'ownerId',
  'delegateAgentId',
  'contract',
  'context',
  'runs',
  'receipts',
  'attention',
  'conversation',
]);

export const TaskChangedEventSchema = z.object({
  taskId: z.string().min(1),
  projectId: z.string().min(1).optional(),
  version: z.number().int().positive(),
  changedFields: z.array(TaskChangedFieldSchema).min(1),
  source: z.enum(['user', 'agent', 'runtime']),
  actorId: z.string().min(1).optional(),
  occurredAt: z.number().int().nonnegative(),
});

export const TaskDeletedEventSchema = z.object({
  taskId: z.string().min(1),
  projectId: z.string().min(1).optional(),
  deletedAt: z.number().int().nonnegative(),
});

export const ActorRefSchema = z.object({
  kind: z.enum(['user', 'agent', 'system', 'integration']),
  id: z.string().optional(),
});

export const TaskResultPolicySchema = z.enum(['standard', 'selected', 'connected']);
export type TaskResultPolicy = z.infer<typeof TaskResultPolicySchema>;

export const TaskWorkspaceDestinationSchema = z.object({
  kind: z.literal('workspace_file'),
  workspaceId: z.string().regex(/^(agent|project):[a-zA-Z0-9_-]{1,200}$/),
  expectedRoot: z.string().min(1).max(2048).optional(),
  relativePath: z.string().min(1).max(2048).refine(
    (path) => !/[\\:\u0000-\u001f]/u.test(path) && path.split('/').every((part) => part && part !== '.' && part !== '..'),
  ),
}).strict();
export type TaskWorkspaceDestination = z.infer<typeof TaskWorkspaceDestinationSchema>;

export const TaskRiskTierSchema = z.enum(['low', 'medium', 'high']);
export const TaskOutboxPolicySchema = z.enum(['stage_all_external', 'confirm_high_impact']);
export const TaskForbiddenActionSchema = z.enum([
  'send_message',
  'send_email',
  'write_external_doc',
  'git_push',
  'delete_files',
  'payment',
]);

export const TaskBudgetSpecSchema = z.object({
  maxDurationMs: z.number().int().positive().max(24 * 60 * 60 * 1000).optional(),
  maxTotalTokens: z.number().int().positive().max(50_000_000).optional(),
  maxCostMicrousd: z.number().int().positive().max(1_000_000_000).optional(),
  maxToolCalls: z.number().int().positive().max(5_000).optional(),
  handoffRatio: z.number().min(0.5).max(0.95).optional(),
}).strict();

export const TaskPermissionScopeSchema = z.object({
  readablePaths: z.array(z.string().trim().min(1).max(2048)).max(50).optional(),
  writablePaths: z.array(z.string().trim().min(1).max(2048)).max(50).optional(),
  allowedDomains: z.array(z.string().trim().min(1).max(255)).max(100).optional(),
  outboxPolicy: TaskOutboxPolicySchema.optional(),
}).strict();

export const TaskDelegationPolicySchema = z.object({
  riskTier: TaskRiskTierSchema.optional(),
  budget: TaskBudgetSpecSchema.optional(),
  scope: TaskPermissionScopeSchema.optional(),
  forbidden: z.array(TaskForbiddenActionSchema).max(20).optional(),
  worktreeIsolation: z.enum(['auto', 'always', 'off']).optional(),
}).strict();

export const TaskContractSchema = z.object({
  taskId: z.string(),
  version: z.number().int().positive(),
  objective: z.string(),
  brief: z.string().optional(),
  resultPolicy: TaskResultPolicySchema,
  expectedOutputs: z.array(z.string()).default([]),
  constraints: z.array(z.string()).default([]),
  outputDestinations: z.array(z.record(z.string(), z.unknown())).default([]),
  delegationPolicy: TaskDelegationPolicySchema.optional(),
  createdBy: ActorRefSchema,
  createdAt: z.number().int().nonnegative(),
});

export const TaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string().optional(),
  status: TaskStatusSchema,
  priority: TaskPrioritySchema,
  dueAt: z.number().int().nonnegative().optional(),
  projectId: z.string().optional(),
  parentTaskId: z.string().optional(),
  ownerId: z.string().optional(),
  delegateAgentId: z.string().optional(),
  source: z.string(),
  locale: z.enum(['en', 'zh']).optional(),
  latestContractVersion: z.number().int().positive(),
  version: z.number().int().positive(),
  contract: TaskContractSchema.optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  closedAt: z.number().int().nonnegative().optional(),
});

export const TaskContextRoleSchema = z.enum([
  'input',
  'reference',
  'constraint',
  'deliverable',
  'evidence',
]);

export const TaskContextEdgeSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  targetKind: z.enum([
    'document', 'file', 'url', 'session', 'memory', 'task', 'artifact', 'source',
  ]),
  targetId: z.string(),
  role: TaskContextRoleSchema,
  title: z.string().optional(),
  pinned: z.boolean(),
  retrievalPolicy: z.record(z.string(), z.unknown()),
  metadata: z.record(z.string(), z.unknown()),
  createdBy: ActorRefSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export const TaskEvidenceSchema = z.object({
  kind: z.enum(['artifact', 'test', 'state', 'source']),
  title: z.string(),
  summary: z.string(),
  uri: z.string().optional(),
  verifies: z.array(z.string()).optional(),
  provenance: z.enum(['tool', 'external', 'user', 'judge']),
  strength: z.enum(['observed', 'verified']),
  observedAt: z.number().int().nonnegative(),
});

export const TaskJudgmentSchema = z.object({
  recommendation: z.string(),
  reasons: z.array(z.string()),
  rejectedAlternatives: z.array(z.object({ option: z.string(), reason: z.string() })),
  uncertainty: z.string().optional(),
  confidence: z.number().min(0).max(1),
});

export const TaskRunReceiptSchema = z.object({
  runId: z.string(),
  status: z.enum(['succeeded', 'failed', 'cancelled']),
  summary: z.string(),
  changes: z.array(TaskEvidenceSchema),
  evidence: z.array(TaskEvidenceSchema),
  verification: z.object({
    status: z.enum(['passed', 'failed', 'unverified']),
    checks: z.array(z.object({
      checkId: z.string().optional(),
      criterion: z.string(),
      status: z.enum(['passed', 'failed', 'unverified']),
      evidenceTitles: z.array(z.string()),
      note: z.string().optional(),
      method: z.enum(['tool_verified', 'model_reviewed', 'unverified']).optional(),
    })),
  }),
  remainingWork: z.array(z.string()),
  nextAction: z.string().optional(),
  needsUser: z.boolean(),
  completionVerdict: z.enum(['achieved', 'partial', 'not_achieved']).optional(),
  failure: z.object({
    code: z.string(),
    phase: z.string(),
    recoveryAction: z.string(),
  }).optional(),
  judgment: TaskJudgmentSchema.optional(),
  contextTraceId: z.string().optional(),
  finalizedAt: z.number().int().nonnegative(),
});

export const TaskExecutorSelectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent'), agentId: z.string().min(1) }),
  z.object({ kind: z.literal('human'), actorId: z.string().min(1) }),
  z.object({ kind: z.literal('external'), provider: z.string().min(1), config: z.unknown() }),
]);

export const TaskContractInputSchema = z.object({
  objective: z.string().trim().min(1),
  expectedOutputs: z.array(z.string()).default([]),
  constraints: z.array(z.string()).default([]),
  outputDestinations: z.array(z.record(z.string(), z.unknown())).default([]),
  delegationPolicy: TaskDelegationPolicySchema.optional(),
});

export const TaskContextInputSchema = TaskContextEdgeSchema.omit({
  id: true,
  taskId: true,
  createdBy: true,
  createdAt: true,
  updatedAt: true,
});

export const TaskCreateRequestSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(500),
  body: z.string().trim().max(50_000).optional(),
  projectId: z.string().trim().min(1).optional(),
  parentTaskId: z.string().trim().min(1).optional(),
  priority: TaskPrioritySchema.default('normal'),
  dueAt: z.number().int().nonnegative().optional(),
  ownerId: z.string().trim().min(1).optional(),
  delegateAgentId: z.string().trim().min(1).optional(),
  originConversationId: z.string().trim().min(1).optional(),
  locale: z.enum(['en', 'zh']).optional(),
  contract: TaskContractInputSchema,
  context: z.array(TaskContextInputSchema).default([]),
  activation: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('capture') }),
    z.object({
      mode: z.literal('start'),
      executor: TaskExecutorSelectionSchema.optional(),
      scheduleAt: z.number().int().nonnegative().optional(),
    }),
  ]).default({ mode: 'start' }),
}).strict();

export const TaskPatchRequestSchema = z.object({
  expectedVersion: z.number().int().positive(),
  title: z.string().trim().min(1).max(500).optional(),
  body: z.string().trim().max(50_000).nullable().optional(),
  projectId: z.string().trim().min(1).nullable().optional(),
  parentTaskId: z.string().trim().min(1).nullable().optional(),
  priority: TaskPrioritySchema.optional(),
  dueAt: z.number().int().nonnegative().nullable().optional(),
  ownerId: z.string().trim().min(1).nullable().optional(),
}).strict();

const TaskWaitInputSchema = z.object({
  kind: z.enum([
    'user_input', 'approval', 'external_event',
    'scheduled_time', 'retry_backoff', 'paused',
  ]),
  reason: z.string().min(1),
  condition: z.record(z.string(), z.unknown()).default({}),
  resumeAt: z.number().int().nonnegative().optional(),
});

export const TaskCommandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    executor: TaskExecutorSelectionSchema.optional(),
    scheduleAt: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('resume'),
    reason: z.string().trim().max(2000).optional(),
  }),
  z.object({ type: z.literal('complete') }),
  z.object({
    type: z.literal('cancel'),
    reason: z.string().trim().max(2000).optional(),
  }),
  z.object({ type: z.literal('reopen') }),
  z.object({ type: z.literal('add_wait'), wait: TaskWaitInputSchema }),
  z.object({ type: z.literal('resolve_wait'), waitId: z.string(), resolution: z.unknown().optional() }),
  z.object({ type: z.literal('revise_contract'), contract: TaskContractInputSchema }),
]);

export const TaskChangeSourceSchema = z.enum(['web', 'mobile', 'api', 'runtime']);
export type TaskChangeSource = z.infer<typeof TaskChangeSourceSchema>;

export const TaskCommandRequestSchema = z.object({
  source: TaskChangeSourceSchema.optional(),
  idempotencyKey: z.string().trim().min(1).max(200),
  expectedVersion: z.number().int().positive(),
  command: TaskCommandSchema,
}).strict();

export const TaskFollowUpRequestSchema = z.object({
  instruction: z.string().trim().min(1).max(20_000),
  agentId: z.string().trim().min(1).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

export const TaskResumeRequestSchema = z.object({
  reason: z.string().trim().max(2000).optional(),
  instruction: z.string().trim().max(20_000).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

export const TaskCancelRequestSchema = z.object({
  reason: z.string().trim().max(2000).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

export const TaskWaitResolveRequestSchema = z.object({
  resolution: z.unknown().optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
}).strict();

export const TaskRetryRequestSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(200),
  expectedRunId: z.string().min(1),
}).strict();

export const TaskRetryResultSchema = z.object({
  status: z.enum([
    'queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled',
    'waiting_connection', 'not_found', 'changed', 'blocked', 'not_retryable',
  ]),
  taskId: z.string().optional(),
  requestId: z.string().optional(),
  runId: z.string().optional(),
  connectionConversationId: z.string().optional(),
  connectionPhase: z.enum(['needs_connection', 'ready', 'review_scope', 'queued']).optional(),
  reason: z.enum(['check_failed', 'other_wait', 'read_scope_unverified', 'account_unavailable']).optional(),
});
export type TaskRetryResult = z.infer<typeof TaskRetryResultSchema>;

export const TaskPresentationSchema = z.object({
  status: TaskStatusSchema,
  reason: z.string().optional(),
  primaryAction: z.discriminatedUnion('type', [
    z.object({ type: z.literal('view_results') }),
    z.object({ type: z.literal('resume'), waitId: z.string().optional() }),
    z.object({ type: z.literal('resolve_wait'), waitId: z.string() }),
    z.object({ type: z.literal('inspect_run'), runId: z.string() }),
    z.object({ type: z.literal('start') }),
    z.object({ type: z.literal('retry_run'), runId: z.string() }),
  ]).optional(),
});

export type TaskPresentation = z.infer<typeof TaskPresentationSchema>;

export const TaskListResponseSchema = z.object({
  ok: z.literal(true),
  items: z.array(z.object({
    task: TaskSchema,
    status: TaskStatusSchema,
    attention: z.array(TaskAttentionItemSchema),
    presentation: TaskPresentationSchema,
  })),
});

export const TaskCreateResponseSchema = z.object({
  ok: z.literal(true),
  task: TaskSchema,
  status: TaskStatusSchema,
  run: TaskRunSchema.optional(),
});

export const TaskConversationStateSchema = z.object({
  taskId: z.string(),
  activeConversationId: z.string().optional(),
  currentExecutorAgentId: z.string().optional(),
  assignmentEpoch: z.number().int().nonnegative(),
  status: z.enum(['idle', 'active']),
  updatedAt: z.number().int().nonnegative(),
});

export const TaskSessionLinkSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  conversationId: z.string(),
  role: z.enum(['primary', 'discussion', 'execution']),
  agentId: z.string().optional(),
  runId: z.string().optional(),
  assignmentEpoch: z.number().int().nonnegative(),
  status: z.enum(['active', 'completed', 'superseded', 'failed']),
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative().optional(),
  createdAt: z.number().int().nonnegative(),
});

export const TaskHandoffRequestSchema = z.object({
  toAgentId: z.string().trim().min(1),
  expectedVersion: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(1).max(200),
}).strict();

export const TaskHandoffResponseSchema = z.object({
  ok: z.literal(true),
  task: TaskSchema,
  conversation: TaskConversationStateSchema,
  fromAgentId: z.string().optional(),
  toAgentId: z.string(),
  activeConversationId: z.string(),
  assignmentEpoch: z.number().int().positive(),
});

export const TaskDetailResponseSchema = z.object({
  ok: z.literal(true),
  task: TaskSchema,
  status: TaskStatusSchema,
  presentation: TaskPresentationSchema,
  attention: z.array(TaskAttentionItemSchema),
  waits: z.array(TaskWaitSchema),
  runs: z.array(TaskRunSchema),
  receipts: z.array(TaskRunReceiptSchema),
  deliverables: z.array(DeliverableSchema).optional(),
  context: z.array(TaskContextEdgeSchema),
  conversation: TaskConversationStateSchema,
  sessions: z.array(TaskSessionLinkSchema),
  oneShotFollowUps: z.array(OneShotFollowUpDtoSchema).optional(),
  allowedCommands: z.array(z.string()),
});

export const TaskRunReceiptListResponseSchema = z.object({
  ok: z.literal(true),
  items: z.array(TaskRunReceiptSchema),
});

export type TaskPriority = z.infer<typeof TaskPrioritySchema>;
export type TaskRiskTier = z.infer<typeof TaskRiskTierSchema>;
export type TaskOutboxPolicy = z.infer<typeof TaskOutboxPolicySchema>;
export type TaskForbiddenAction = z.infer<typeof TaskForbiddenActionSchema>;
export type TaskBudgetSpec = z.infer<typeof TaskBudgetSpecSchema>;
export type TaskPermissionScope = z.infer<typeof TaskPermissionScopeSchema>;
export type TaskDelegationPolicy = z.infer<typeof TaskDelegationPolicySchema>;
export type ActorRef = z.infer<typeof ActorRefSchema>;
export type TaskContract = z.infer<typeof TaskContractSchema>;
export type Task = z.infer<typeof TaskSchema>;
export type TaskContextRole = z.infer<typeof TaskContextRoleSchema>;
export type TaskContextEdge = z.infer<typeof TaskContextEdgeSchema>;
export type TaskEvidence = z.infer<typeof TaskEvidenceSchema>;
export type TaskJudgment = z.infer<typeof TaskJudgmentSchema>;
export type TaskRunReceipt = z.infer<typeof TaskRunReceiptSchema>;
export type TaskExecutorSelection = z.infer<typeof TaskExecutorSelectionSchema>;
export type TaskContractInput = z.infer<typeof TaskContractInputSchema>;
export type TaskContextInput = z.infer<typeof TaskContextInputSchema>;
export type TaskCreateRequest = z.infer<typeof TaskCreateRequestSchema>;
export type TaskPatchRequest = z.infer<typeof TaskPatchRequestSchema>;
export type TaskChangedField = z.infer<typeof TaskChangedFieldSchema>;
export type TaskChangedEvent = z.infer<typeof TaskChangedEventSchema>;
export type TaskDeletedEvent = z.infer<typeof TaskDeletedEventSchema>;
export type TaskCommand = z.infer<typeof TaskCommandSchema>;
export type TaskCommandRequest = z.infer<typeof TaskCommandRequestSchema>;
export type TaskFollowUpRequest = z.infer<typeof TaskFollowUpRequestSchema>;
export type TaskResumeRequest = z.infer<typeof TaskResumeRequestSchema>;
export type TaskCancelRequest = z.infer<typeof TaskCancelRequestSchema>;
export type TaskWaitResolveRequest = z.infer<typeof TaskWaitResolveRequestSchema>;
export type TaskListResponse = z.infer<typeof TaskListResponseSchema>;
export type TaskCreateResponse = z.infer<typeof TaskCreateResponseSchema>;
export type TaskConversationState = z.infer<typeof TaskConversationStateSchema>;
export type TaskSessionLink = z.infer<typeof TaskSessionLinkSchema>;
export type TaskHandoffRequest = z.infer<typeof TaskHandoffRequestSchema>;
export type TaskHandoffResponse = z.infer<typeof TaskHandoffResponseSchema>;
export type TaskDetailResponse = z.infer<typeof TaskDetailResponseSchema>;
export type TaskRunReceiptListResponse = z.infer<typeof TaskRunReceiptListResponseSchema>;

export function taskRunResultKind(receipt: Pick<TaskRunReceipt, 'status' | 'verification' | 'failure'>) {
  if (receipt.status === 'cancelled') return 'cancelled';
  if (receipt.status === 'failed') return 'execution_failed';
  return receipt.verification.status === 'failed'
    ? 'verification_failed'
    : 'passed';
}

export function parseTaskRunReceipt(value: unknown): TaskRunReceipt {
  return TaskRunReceiptSchema.parse(value);
}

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
    totalCostMicrousd: z.number().optional(),
    avgCostMicrousdPerDelivery: z.number().nullable().optional(),
    totalTokens: z.number().optional(),
    unknownCostDeliveries: z.number().optional(),
  }),
});
export type TaskValueMetrics = z.infer<typeof TaskValueMetricsSchema>;
