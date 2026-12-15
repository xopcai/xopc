import { z } from 'zod';

import {
  TaskBudgetSpecSchema,
  TaskContractInputSchema,
  TaskForbiddenActionSchema,
  TaskPermissionScopeSchema,
  TaskRiskTierSchema,
  TaskRunReceiptSchema,
  TaskSchema,
} from './tasks.js';

export const TaskOutboxCategorySchema = z.enum([
  'message',
  'email',
  'external_doc',
  'browser_action',
  'other',
]);

export const TaskOutboxStatusSchema = z.enum([
  'pending',
  'approved',
  'executing',
  'executed',
  'failed',
  'discarded',
]);

export const TaskOutboxItemSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  taskRunId: z.string().min(1),
  conversationId: z.string().min(1).optional(),
  category: TaskOutboxCategorySchema,
  toolName: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
  targetSummary: z.string().min(1),
  draftPreview: z.string(),
  rationale: z.string(),
  idempotencyKey: z.string().min(1),
  status: TaskOutboxStatusSchema,
  editedArgs: z.record(z.string(), z.unknown()).optional(),
  decisionNote: z.string().optional(),
  executionResult: z.unknown().optional(),
  errorMessage: z.string().optional(),
  createdAt: z.number().int().nonnegative(),
  decidedAt: z.number().int().nonnegative().optional(),
  executedAt: z.number().int().nonnegative().optional(),
});

export const TaskOutboxListResponseSchema = z.object({
  ok: z.literal(true),
  items: z.array(TaskOutboxItemSchema),
  pendingCount: z.number().int().nonnegative(),
});

export const TaskOutboxApproveRequestSchema = z.object({
  editedArgs: z.record(z.string(), z.unknown()).optional(),
  decisionNote: z.string().trim().max(1000).optional(),
}).strict();

export const TaskOutboxDiscardRequestSchema = z.object({
  decisionNote: z.string().trim().max(1000).optional(),
}).strict();

export const TaskOutboxBatchDecideRequestSchema = z.object({
  ids: z.array(z.string().trim().min(1)).min(1).max(50),
  decision: z.enum(['approve', 'discard']),
  decisionNote: z.string().trim().max(1000).optional(),
}).strict();

export const TaskOutboxDecisionResultSchema = z.object({
  id: z.string().min(1),
  ok: z.boolean(),
  item: TaskOutboxItemSchema.optional(),
  reason: z.string().optional(),
  error: z.string().optional(),
});

export const TaskOvernightDraftRequestSchema = z.object({
  objective: z.string().trim().min(1).max(8000),
  templateId: z.enum(['research_brief', 'weekly_digest', 'competitor_scan', 'data_synthesis', 'code_audit']).optional(),
  dueAt: z.number().int().nonnegative().optional(),
  riskTier: TaskRiskTierSchema.optional(),
  budget: TaskBudgetSpecSchema.optional(),
  scope: TaskPermissionScopeSchema.optional(),
  forbidden: z.array(TaskForbiddenActionSchema).max(20).optional(),
  constraints: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  expectedOutputs: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
  sourceContext: z.string().trim().max(8000).optional(),
  locale: z.enum(['en', 'zh']).optional(),
}).strict();

export const TaskOvernightStartRequestSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(500),
  body: z.string().trim().max(50_000).optional(),
  projectId: z.string().trim().min(1).optional(),
  dueAt: z.number().int().nonnegative().optional(),
  delegateAgentId: z.string().trim().min(1).optional(),
  originConversationId: z.string().trim().min(1).optional(),
  locale: z.enum(['en', 'zh']).optional(),
  contract: TaskContractInputSchema,
}).strict();

export const TaskDeliveryPackUsageSchema = z.object({
  calls: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  estimatedCostMicrousd: z.number().int().nonnegative(),
  knownCostUsd: z.string(),
  unknownCostCalls: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  costCompleteness: z.enum(['complete', 'partial', 'unknown']),
});

export const TaskDeliveryPackSchema = z.object({
  task: TaskSchema,
  latestReceipt: TaskRunReceiptSchema.optional(),
  usage: TaskDeliveryPackUsageSchema,
  outboxItems: z.array(TaskOutboxItemSchema),
  pendingOutboxCount: z.number().int().nonnegative(),
  liveBudget: z.object({
    spentTokens: z.number().int().nonnegative(),
    spentCostMicrousd: z.number().int().nonnegative(),
    unknownCostCalls: z.number().int().nonnegative(),
    elapsedMs: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    maxPercent: z.number().int().min(0).max(100),
    handoffRequested: z.boolean(),
    costAvailable: z.boolean(),
  }).optional(),
});

export type TaskOutboxCategory = z.infer<typeof TaskOutboxCategorySchema>;
export type TaskOutboxStatus = z.infer<typeof TaskOutboxStatusSchema>;
export type TaskOutboxItem = z.infer<typeof TaskOutboxItemSchema>;
export type TaskOutboxListResponse = z.infer<typeof TaskOutboxListResponseSchema>;
export type TaskOutboxApproveRequest = z.infer<typeof TaskOutboxApproveRequestSchema>;
export type TaskOutboxDiscardRequest = z.infer<typeof TaskOutboxDiscardRequestSchema>;
export type TaskOutboxBatchDecideRequest = z.infer<typeof TaskOutboxBatchDecideRequestSchema>;
export type TaskOutboxDecisionResult = z.infer<typeof TaskOutboxDecisionResultSchema>;
export type TaskOvernightDraftRequest = z.infer<typeof TaskOvernightDraftRequestSchema>;
export type TaskOvernightStartRequest = z.infer<typeof TaskOvernightStartRequestSchema>;
export type TaskDeliveryPack = z.infer<typeof TaskDeliveryPackSchema>;
