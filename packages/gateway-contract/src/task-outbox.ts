import { z } from 'zod';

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

export const TaskOutboxDecisionResultSchema = z.object({
  id: z.string().min(1),
  ok: z.boolean(),
  item: TaskOutboxItemSchema.optional(),
  reason: z.string().optional(),
  error: z.string().optional(),
});

export const TaskExternalActionSchema = TaskOutboxItemSchema.pick({
  id: true,
  targetSummary: true,
  draftPreview: true,
  status: true,
  errorMessage: true,
});

export const TaskExternalActionsResponseSchema = z.object({
  ok: z.literal(true),
  items: z.array(TaskExternalActionSchema),
});

export const TaskExternalActionDecisionSchema = z.object({
  decision: z.enum(['approve', 'discard']),
}).strict();

export type TaskOutboxCategory = z.infer<typeof TaskOutboxCategorySchema>;
export type TaskOutboxStatus = z.infer<typeof TaskOutboxStatusSchema>;
export type TaskOutboxItem = z.infer<typeof TaskOutboxItemSchema>;
export type TaskOutboxDecisionResult = z.infer<typeof TaskOutboxDecisionResultSchema>;
export type TaskExternalAction = z.infer<typeof TaskExternalActionSchema>;
