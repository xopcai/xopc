import { z } from 'zod';
import { SpecialistTaskRequirementsSchema } from './specialists.js';

import {
  TaskAttentionItemSchema,
  TaskOperationalStateSchema,
  TaskPhaseSchema,
  TaskResolutionSchema,
  TaskWaitSchema,
} from './task-lifecycle.js';
import { TaskRunSchema } from './task-runs.js';
import { DeliverableSchema } from './turn-outcome.js';
import { OneShotFollowUpDtoSchema } from './proactivity.js';

export {
  TaskAttentionItemSchema,
  TaskOperationalStateSchema,
  TaskPhaseSchema,
  TaskResolutionSchema,
  TaskWaitSchema,
} from './task-lifecycle.js';

export const TaskAllocationSchema = z.object({
  id: z.string(), taskId: z.string(),
  status: z.enum(['pending', 'selecting', 'assigned', 'blocked', 'failed', 'cancelled']),
  selectedAgentId: z.string().optional(), selectionReason: z.string().optional(),
  reasonCode: z.string().optional(), attempts: z.number(), updatedAt: z.number(),
});
export type TaskAllocation = z.infer<typeof TaskAllocationSchema>;

export const TaskPrioritySchema = z.enum(['low', 'normal', 'high', 'critical']);
export const TaskChangedFieldSchema = z.enum([
  'title',
  'body',
  'phase',
  'resolution',
  'priority',
  'dueAt',
  'projectId',
  'milestoneId',
  'parentTaskId',
  'ownerId',
  'delegateAgentId',
  'boardRank',
  'contract',
  'dependencies',
  'context',
  'runs',
  'receipts',
  'acceptance',
  'feedback',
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
export const TaskAcceptancePolicySchema = z.enum([
  'verified_auto',
  'verified_then_review',
  'manual',
]);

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
  relativePath: z.string().min(1).max(2048).refine(path =>
    !/[\\:\u0000-\u001f]/u.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..')),
}).strict();
export type TaskWorkspaceDestination = z.infer<typeof TaskWorkspaceDestinationSchema>;

export const TaskExecutionModeSchema = z.enum(['standard', 'overnight']);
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
  executionMode: TaskExecutionModeSchema.default('standard'),
  riskTier: TaskRiskTierSchema.optional(),
  templateId: z.string().trim().min(1).max(120).optional(),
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
  expectedOutputs: z.array(z.string()),
  acceptanceCriteria: z.array(z.string()),
  constraints: z.array(z.string()),
  approvalRequired: z.array(z.string()),
  assumptions: z.array(z.string()),
  risks: z.array(z.string()),
  acceptancePolicy: TaskAcceptancePolicySchema,
  outputDestinations: z.array(z.record(z.string(), z.unknown())),
  delegationPolicy: TaskDelegationPolicySchema.optional(),
  createdBy: ActorRefSchema,
  createdAt: z.number().int().nonnegative(),
});

export const TaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string().optional(),
  phase: TaskPhaseSchema,
  resolution: TaskResolutionSchema.optional(),
  priority: TaskPrioritySchema,
  dueAt: z.number().int().nonnegative().optional(),
  projectId: z.string().optional(),
  milestoneId: z.string().optional(),
  parentTaskId: z.string().optional(),
  ownerId: z.string().optional(),
  delegateAgentId: z.string().optional(),
  source: z.string(),
  locale: z.enum(['en', 'zh']).optional(),
  latestContractVersion: z.number().int().positive(),
  boardRank: z.number().finite().default(0),
  version: z.number().int().positive(),
  contract: TaskContractSchema.optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  closedAt: z.number().int().nonnegative().optional(),
}).superRefine((task, context) => {
  if ((task.phase === 'closed') !== Boolean(task.resolution)) {
    context.addIssue({
      code: 'custom',
      path: ['resolution'],
      message: 'Closed tasks require a resolution and open tasks cannot have one',
    });
  }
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

export const TaskAuthorityGrantSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  capability: z.string(),
  scope: z.record(z.string(), z.unknown()),
  grantedBy: ActorRefSchema,
  grantedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative().optional(),
  revokedAt: z.number().int().nonnegative().optional(),
});

export const TaskDependencySummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  phase: TaskPhaseSchema,
  resolution: TaskResolutionSchema.optional(),
  allocation: TaskAllocationSchema.optional(),
  operationalState: TaskOperationalStateSchema,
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

export function taskCheckId(taskId: string, contractVersion: number, criterionIndex: number): string {
  return `${taskId}:${contractVersion}:${criterionIndex}`;
}

export const TaskCriterionReviewSchema = z.object({
  checkId: z.string(),
  contractVersion: z.number().int().positive(),
  criterionIndex: z.number().int().nonnegative(),
  criterionText: z.string(),
  status: z.enum(['passed', 'failed', 'unverified']),
  note: z.string().optional(),
  reviewedBy: ActorRefSchema,
  reviewedAt: z.number().int().nonnegative(),
});

export const TaskCriterionReviewInputSchema = z.object({
  expectedVersion: z.number().int().positive(),
  contractVersion: z.number().int().positive(),
  resultId: z.string().min(1),
  status: z.enum(['passed', 'failed', 'unverified']),
  note: z.string().trim().max(2000).optional(),
}).strict();

export const TaskExecutorSelectionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent'), agentId: z.string().min(1) }),
  z.object({ kind: z.literal('human'), actorId: z.string().min(1) }),
  z.object({ kind: z.literal('external'), provider: z.string().min(1), config: z.unknown() }),
]);

export const TaskContractInputSchema = TaskContractSchema.omit({
  taskId: true,
  version: true,
  createdBy: true,
  createdAt: true,
  brief: true,
  resultPolicy: true,
}).extend({ acceptancePolicy: TaskAcceptancePolicySchema.default('verified_auto') });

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
  milestoneId: z.string().trim().min(1).optional(),
  parentTaskId: z.string().trim().min(1).optional(),
  priority: TaskPrioritySchema.default('normal'),
  dueAt: z.number().int().nonnegative().optional(),
  ownerId: z.string().trim().min(1).optional(),
  delegateAgentId: z.string().trim().min(1).optional(),
  originConversationId: z.string().trim().min(1).optional(),
  locale: z.enum(['en', 'zh']).optional(),
  contract: TaskContractInputSchema,
  dependencies: z.array(z.string().trim().min(1)).default([]),
  context: z.array(TaskContextInputSchema).default([]),
  authorityGrants: z.array(z.object({
    capability: z.string().min(1),
    scope: z.record(z.string(), z.unknown()).default({}),
    expiresAt: z.number().int().nonnegative().optional(),
  })).default([]),
  activation: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('allocate'), requirements: SpecialistTaskRequirementsSchema }).strict(),
    z.object({ mode: z.literal('capture'), phase: z.enum(['backlog', 'ready']).default('backlog') }),
    z.object({
      mode: z.literal('start'),
      executor: TaskExecutorSelectionSchema.optional(),
      scheduleAt: z.number().int().nonnegative().optional(),
    }),
  ]),
}).strict();

export const TaskPatchRequestSchema = z.object({
  expectedVersion: z.number().int().positive(),
  title: z.string().trim().min(1).max(500).optional(),
  body: z.string().trim().max(50_000).nullable().optional(),
  projectId: z.string().trim().min(1).nullable().optional(),
  milestoneId: z.string().trim().min(1).nullable().optional(),
  parentTaskId: z.string().trim().min(1).nullable().optional(),
  priority: TaskPrioritySchema.optional(),
  dueAt: z.number().int().nonnegative().nullable().optional(),
  ownerId: z.string().trim().min(1).nullable().optional(),
}).strict();

const TaskWaitInputSchema = z.object({
  kind: z.enum([
    'dependency', 'user_input', 'approval', 'external_event',
    'scheduled_time', 'retry_backoff', 'paused',
  ]),
  reason: z.string().min(1),
  condition: z.record(z.string(), z.unknown()).default({}),
  resumeAt: z.number().int().nonnegative().optional(),
});

export const TaskCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('retry_allocation') }),
  z.object({ type: z.literal('move'), phase: TaskPhaseSchema, resolution: TaskResolutionSchema.optional() }),
  z.object({ type: z.literal('mark_ready') }),
  z.object({
    type: z.literal('start'),
    executor: TaskExecutorSelectionSchema,
    scheduleAt: z.number().int().nonnegative().optional(),
  }),
  z.object({ type: z.literal('request_review') }),
  z.object({ type: z.literal('signoff'), resultId: z.string().min(1) }),
  z.object({ type: z.literal('close'), resolution: TaskResolutionSchema }),
  z.object({ type: z.literal('reopen'), phase: z.enum(['backlog', 'ready', 'active', 'review']) }),
  z.object({ type: z.literal('add_wait'), wait: TaskWaitInputSchema }),
  z.object({ type: z.literal('resolve_wait'), waitId: z.string(), resolution: z.unknown().optional() }),
  z.object({ type: z.literal('revise_contract'), contract: TaskContractInputSchema }),
]);

export const TaskChangeSourceSchema = z.enum(['board', 'mobile', 'api', 'runtime', 'undo']);

export const TaskPhaseChangeSchema = z.object({
  id: z.string(), taskId: z.string(), fromPhase: TaskPhaseSchema, toPhase: TaskPhaseSchema,
  fromResolution: TaskResolutionSchema.optional(), toResolution: TaskResolutionSchema.optional(),
  actor: ActorRefSchema, source: TaskChangeSourceSchema, operationId: z.string().optional(),
  runId: z.string().optional(), taskVersion: z.number().int().positive(), createdAt: z.number(),
});
export type TaskPhaseChange = z.infer<typeof TaskPhaseChangeSchema>;
export type TaskChangeSource = z.infer<typeof TaskChangeSourceSchema>;

export const TaskCommandRequestSchema = z.object({
  source: TaskChangeSourceSchema.optional(),
  idempotencyKey: z.string().trim().min(1).max(200),
  expectedVersion: z.number().int().positive(),
  command: TaskCommandSchema,
}).strict();

export const TaskRetryRequestSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(200),
  expectedRunId: z.string().min(1),
}).strict();

export const TaskRetryResultSchema = z.object({
  status: z.enum(['queued', 'running', 'waiting', 'verifying', 'succeeded', 'failed', 'cancelled',
    'waiting_connection', 'not_found', 'changed', 'blocked', 'not_retryable']),
  taskId: z.string().optional(),
  requestId: z.string().optional(),
  runId: z.string().optional(),
  connectionConversationId: z.string().optional(),
  connectionPhase: z.enum(['needs_connection', 'ready', 'review_scope', 'queued']).optional(),
  reason: z.enum(['check_failed', 'other_wait', 'read_scope_unverified', 'account_unavailable']).optional(),
});
export type TaskRetryResult = z.infer<typeof TaskRetryResultSchema>;

export const TaskDependencyUpdateRequestSchema = z.object({
  dependsOnTaskIds: z.array(z.string().trim().min(1)),
  expectedVersion: z.number().int().positive(),
}).strict();

export const TaskBoardPositionRequestSchema = z.object({
  expectedVersion: z.number().int().positive(),
  beforeTaskId: z.string().trim().min(1).nullable().optional(),
}).strict();

export const TaskPresentationStageSchema = z.enum([
  'backlog',
  'ready',
  'in_progress',
  'needs_user',
  'review',
  'completed',
  'ended',
]);
export type TaskPresentationStage = z.infer<typeof TaskPresentationStageSchema>;

export const TaskPresentationSchema = z.object({
  status: z.enum(['allocating', 'captured', 'ready', 'active', 'queued', 'running', 'verifying',
    'waiting', 'blocked', 'failed', 'cancelled', 'needsUser', 'review', 'completed', 'ended', 'paused']),
  reason: z.string().optional(),
  primaryAction: z.discriminatedUnion('type', [
    z.object({ type: z.literal('view_results') }),
    z.object({ type: z.literal('resume'), waitId: z.string() }),
    z.object({ type: z.literal('resolve_wait'), waitId: z.string() }),
    z.object({ type: z.literal('inspect_run'), runId: z.string() }),
    z.object({ type: z.literal('review') }),
    z.object({ type: z.literal('signoff'), resultId: z.string() }),
    z.object({ type: z.literal('retry_allocation') }),
    z.object({ type: z.literal('mark_ready') }),
    z.object({ type: z.literal('start') }),
    z.object({ type: z.literal('retry_run'), runId: z.string() }),
  ]).optional(),
});

export type TaskPresentation = z.infer<typeof TaskPresentationSchema>;

export function taskPresentationStage(status: TaskPresentation['status']): TaskPresentationStage {
  switch (status) {
    case 'captured':
      return 'backlog';
    case 'ready':
      return 'ready';
    case 'allocating':
    case 'active':
    case 'queued':
    case 'running':
    case 'verifying':
    case 'waiting':
      return 'in_progress';
    case 'needsUser':
    case 'blocked':
    case 'failed':
    case 'cancelled':
    case 'paused':
      return 'needs_user';
    case 'review':
      return 'review';
    case 'completed':
      return 'completed';
    case 'ended':
      return 'ended';
  }
}
export const TaskAcceptanceTargetSchema = z.object({ id: z.string(), runId: z.string().optional(), canSignOff: z.boolean() });
export type TaskAcceptanceTarget = z.infer<typeof TaskAcceptanceTargetSchema>;

export const TaskResultVersionSchema = z.object({
  id: z.string(),
  runId: z.string(),
  version: z.number().int().positive(),
  contractVersion: z.number().int().positive(),
  assignmentEpoch: z.number().int().nonnegative(),
  instructionSequence: z.number().int().nonnegative(),
  outcomeId: z.string().optional(),
  finalizedAt: z.number().int().nonnegative().optional(),
});
export type TaskResultVersion = z.infer<typeof TaskResultVersionSchema>;

export const TaskListResponseSchema = z.object({
  ok: z.literal(true),
  items: z.array(z.object({
    task: TaskSchema,
    allocation: TaskAllocationSchema.optional(),
    operationalState: TaskOperationalStateSchema,
    attention: z.array(TaskAttentionItemSchema),
    presentation: TaskPresentationSchema,
  })),
});

export const TaskCreateResponseSchema = z.object({
  ok: z.literal(true),
  task: TaskSchema,
  allocation: TaskAllocationSchema.optional(),
  operationalState: TaskOperationalStateSchema,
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
  phaseChanges: z.array(TaskPhaseChangeSchema).default([]),
  ok: z.literal(true),
  task: TaskSchema,
  allocation: TaskAllocationSchema.optional(),
  operationalState: TaskOperationalStateSchema,
  presentation: TaskPresentationSchema,
  acceptanceTarget: TaskAcceptanceTargetSchema.optional(),
  attention: z.array(TaskAttentionItemSchema),
  waits: z.array(TaskWaitSchema),
  runs: z.array(TaskRunSchema),
  receipts: z.array(TaskRunReceiptSchema),
  deliverables: z.array(DeliverableSchema).optional(),
  criterionReviews: z.array(TaskCriterionReviewSchema),
  acceptanceChecks: z.array(z.object({ id: z.string(), criterion: z.string() })).default([]),
  results: z.array(TaskResultVersionSchema).default([]),
  criterionReviewHistory: z.array(TaskCriterionReviewSchema.extend({ resultId: z.string().optional() })).optional(),
  context: z.array(TaskContextEdgeSchema),
  conversation: TaskConversationStateSchema,
  sessions: z.array(TaskSessionLinkSchema),
  authorityGrants: z.array(TaskAuthorityGrantSchema),
  dependencies: z.array(TaskDependencySummarySchema),
  dependents: z.array(TaskDependencySummarySchema),
  parentTask: TaskDependencySummarySchema.optional(),
  children: z.array(TaskDependencySummarySchema).optional(),
  oneShotFollowUps: z.array(OneShotFollowUpDtoSchema).optional(),
  allowedCommands: z.array(z.string()),
});

export const TaskRunReceiptListResponseSchema = z.object({
  ok: z.literal(true),
  items: z.array(TaskRunReceiptSchema),
});

export type TaskPriority = z.infer<typeof TaskPrioritySchema>;
export type TaskAcceptancePolicy = z.infer<typeof TaskAcceptancePolicySchema>;
export type TaskExecutionMode = z.infer<typeof TaskExecutionModeSchema>;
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
export type TaskAuthorityGrant = z.infer<typeof TaskAuthorityGrantSchema>;
export type TaskDependencySummary = z.infer<typeof TaskDependencySummarySchema>;
export type TaskEvidence = z.infer<typeof TaskEvidenceSchema>;
export type TaskJudgment = z.infer<typeof TaskJudgmentSchema>;
export type TaskRunReceipt = z.infer<typeof TaskRunReceiptSchema>;
export function taskRunResultKind(receipt: Pick<TaskRunReceipt, 'status' | 'verification' | 'failure'>) {
  if (receipt.status === 'cancelled') return 'cancelled';
  if (receipt.status === 'failed' && receipt.failure?.code !== 'acceptance_incomplete'
    && receipt.failure?.phase !== 'verification') return 'execution_failed';
  return receipt.verification.status === 'failed' ? 'verification_failed'
    : receipt.verification.status === 'unverified' ? 'verification_unverified' : 'passed';
}
export type TaskCriterionReview = z.infer<typeof TaskCriterionReviewSchema>;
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
export type TaskDependencyUpdateRequest = z.infer<typeof TaskDependencyUpdateRequestSchema>;
export type TaskBoardPositionRequest = z.infer<typeof TaskBoardPositionRequestSchema>;
export type TaskListResponse = z.infer<typeof TaskListResponseSchema>;
export type TaskCreateResponse = z.infer<typeof TaskCreateResponseSchema>;
export type TaskConversationState = z.infer<typeof TaskConversationStateSchema>;
export type TaskSessionLink = z.infer<typeof TaskSessionLinkSchema>;
export type TaskHandoffRequest = z.infer<typeof TaskHandoffRequestSchema>;
export type TaskHandoffResponse = z.infer<typeof TaskHandoffResponseSchema>;
export type TaskDetailResponse = z.infer<typeof TaskDetailResponseSchema>;
export type TaskRunReceiptListResponse = z.infer<typeof TaskRunReceiptListResponseSchema>;

export function parseTaskRunReceipt(value: unknown): TaskRunReceipt {
  return TaskRunReceiptSchema.parse(value);
}

/** Criteria count as verified only when their passing check cites verified evidence. */
export function verifiedTaskCriteria(receipt: Pick<TaskRunReceipt, 'verification' | 'evidence'> | undefined): Set<string> {
  return verifiedCheckKeys(receipt, check => check.criterion);
}

export function verifiedTaskCheckIds(receipt: Pick<TaskRunReceipt, 'verification' | 'evidence'> | undefined): Set<string> {
  return verifiedCheckKeys(receipt, check => check.checkId);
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
    firstPassAccepted: z.number().optional(),
    firstPassAcceptanceRate: z.number().optional(),
    avgReviewLatencyMs: z.number().nullable().optional(),
    totalCostMicrousd: z.number().optional(),
    avgCostMicrousdPerDelivery: z.number().nullable().optional(),
    totalTokens: z.number().optional(),
    unknownCostDeliveries: z.number().optional(),
  }),
});
export type TaskValueMetrics = z.infer<typeof TaskValueMetricsSchema>;

function verifiedCheckKeys(receipt: Pick<TaskRunReceipt, 'verification' | 'evidence'> | undefined,
  key: (check: TaskRunReceipt['verification']['checks'][number]) => string | undefined): Set<string> {
  const evidence = new Map<string, boolean>();
  for (const item of receipt?.evidence ?? []) {
    evidence.set(item.title, !evidence.has(item.title) && item.strength === 'verified');
  }
  const checks = new Map<string, boolean>();
  for (const check of receipt?.verification.checks ?? []) {
    const id = key(check);
    if (!id) continue;
    checks.set(id, !checks.has(id) && check.status === 'passed'
      && check.evidenceTitles.some(title => evidence.get(title) === true));
  }
  return new Set([...checks].filter(([, passed]) => passed).map(([criterion]) => criterion));
}
