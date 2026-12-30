import { z } from 'zod';

/** Unified 6-state background task lifecycle. */
export const TaskStatusSchema = z.enum([
  'queued',
  'running',
  'waiting_user',
  'completed',
  'failed',
  'cancelled',
]);

export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.has(status);
}

export const TaskWaitKindSchema = z.enum([
  'user_input',
  'approval',
  'external_event',
  'scheduled_time',
  'retry_backoff',
  'paused',
]);

export const TaskWaitStatusSchema = z.enum(['active', 'resolved', 'cancelled']);

export const TaskWaitSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  taskRunId: z.string().optional(),
  kind: TaskWaitKindSchema,
  status: TaskWaitStatusSchema,
  reason: z.string(),
  condition: z.record(z.string(), z.unknown()),
  resumeAt: z.number().int().nonnegative().optional(),
  resolvedBy: z.record(z.string(), z.unknown()).optional(),
  resolution: z.unknown().optional(),
  createdAt: z.number().int().nonnegative(),
  resolvedAt: z.number().int().nonnegative().optional(),
});

export const TaskAttentionKindSchema = z.enum([
  'input_required',
  'approval_required',
  'run_failed',
  'run_decision_required',
  'overdue',
  'stale',
]);

export const TaskAttentionItemSchema = z.object({
  kind: TaskAttentionKindSchema,
  summary: z.string(),
  sourceId: z.string().optional(),
});

export type TaskWaitKind = z.infer<typeof TaskWaitKindSchema>;
export type TaskWaitStatus = z.infer<typeof TaskWaitStatusSchema>;
export type TaskWait = z.infer<typeof TaskWaitSchema>;
export type TaskAttentionKind = z.infer<typeof TaskAttentionKindSchema>;
export type TaskAttentionItem = z.infer<typeof TaskAttentionItemSchema>;
