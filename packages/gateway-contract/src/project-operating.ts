import { z } from 'zod';

import {
  TaskAttentionItemSchema,
  TaskPrioritySchema,
  TaskRunReceiptSchema,
  TaskStatusSchema,
} from './tasks.js';

export const ProjectSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  description: z.string().optional(),
  brief: z.string().optional(),
  updatedAt: z.number(),
});

export const ProjectTaskCardSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: TaskStatusSchema,
  priority: TaskPrioritySchema,
  dueAt: z.number().optional(),
  delegateAgentId: z.string().optional(),
  nextCheckAt: z.number().int().nonnegative().optional(),
  attention: z.array(TaskAttentionItemSchema).default([]),
  allowedCommands: z.array(z.string()),
  updatedAt: z.number(),
});

export const ProjectOperatingSummarySchema = z.object({
  health: z.enum(['healthy', 'attention', 'idle', 'empty']),
  summary: z.string(),
  recommendedAction: z.string().optional(),
  counts: z.object({
    queued: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    waitingUser: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }),
  updatedAt: z.number().int().nonnegative(),
});

export const ProjectOperatingViewSchema = z.object({
  project: ProjectSummarySchema,
  tasks: z.array(ProjectTaskCardSchema),
  blockers: z.array(z.object({
    id: z.string(),
    taskId: z.string(),
    kind: z.string(),
    title: z.string(),
    detail: z.string().optional(),
    href: z.string().optional(),
    updatedAt: z.number().optional(),
  })),
  recentResults: z.array(z.object({
    taskId: z.string(),
    taskTitle: z.string(),
    receipt: TaskRunReceiptSchema,
  })),
  digest: z.object({
    health: z.enum(['healthy', 'attention', 'idle', 'empty']),
    summary: z.string(),
    recommendedAction: z.string().optional(),
  }),
});

export type ProjectOperatingView = z.infer<typeof ProjectOperatingViewSchema>;
export type ProjectOperatingSummary = z.infer<typeof ProjectOperatingSummarySchema>;
export type ProjectTaskCard = z.infer<typeof ProjectTaskCardSchema>;
