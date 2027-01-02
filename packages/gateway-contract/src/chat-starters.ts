import { z } from 'zod';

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
    'task_context',
    'proactive_inbox',
    'follow_up_matter',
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
  navigateHref: z.string().trim().min(1).max(2_000).optional(),
  contextBinding: z.strictObject({
    projectId: z.string().trim().min(1).max(200).optional(),
    projectName: z.string().trim().min(1).max(200).optional(),
    evidenceCount: z.number().int().nonnegative(),
  }).optional(),
  backgroundAction: z.strictObject({
    kind: z.literal('approve_proactive_item'),
    targetId: z.string().trim().min(1).max(200),
    expectedRevision: z.number().int().positive().optional(),
    label: z.string().trim().min(1).max(60),
  }).optional(),
  feedbackTarget: z.strictObject({
    kind: z.enum(['proactive_item', 'follow_up_matter', 'readiness_idea']),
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
    kind: z.enum(['global', 'project', 'task']),
    projectId: z.string().trim().min(1).max(200).optional(),
    projectName: z.string().trim().min(1).max(200).optional(),
    taskId: z.string().trim().min(1).max(200).optional(),
    taskTitle: z.string().trim().min(1).max(200).optional(),
  }),
  cards: z.array(MobileChatStarterCardSchema).max(5),
  isColdStart: z.boolean(),
  catalogSource: z.enum(['store', 'cache', 'builtin']).optional(),
  personalizedCount: z.number().int().nonnegative().optional(),
  generatedAt: z.number().int().nonnegative(),
});

export type MobileChatStarterCitation = z.infer<typeof MobileChatStarterCitationSchema>;
export type MobileChatStarterCard = z.infer<typeof MobileChatStarterCardSchema>;
export type MobileChatStartersResponse = z.infer<typeof MobileChatStartersResponseSchema>;
