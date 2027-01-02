import { z } from 'zod';

export const AutomationIdeaCategorySchema = z.enum([
  'daily',
  'project',
  'review',
  'tracking',
  'learning',
  'personal',
]);

export const AutomationIdeaSourceSchema = z.enum([
  'personalized',
  'autonomy_promotion',
  'store',
  'builtin',
]);

export const AutomationIdeaActivationModeSchema = z.enum([
  'quick_create',
  'chat_setup',
  'connect_capability',
]);

export const AutomationIdeaIconSchema = z.enum([
  'sun',
  'clock',
  'list',
  'book',
  'folder',
  'bell',
  'sparkles',
  'radar',
  'shield',
  'calendar',
  'mail',
  'code',
]);

export const AutomationIdeaDraftSchema = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).optional(),
  cron: z.string().trim().min(1).max(120),
  tz: z.string().trim().max(100).optional(),
  cadenceLabel: z.string().trim().min(1).max(80),
  instruction: z.string().trim().min(1).max(4_000),
  projectId: z.string().trim().min(1).max(128).optional(),
});

export const AutomationIdeaRequiredCapabilitySchema = z.object({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(80),
  connected: z.boolean(),
  setupHref: z.string().trim().min(1).max(240).optional(),
});

export const AutomationIdeaSchema = z.object({
  id: z.string().trim().min(1).max(160),
  intentKey: z.string().trim().min(1).max(120),
  source: AutomationIdeaSourceSchema,
  category: AutomationIdeaCategorySchema,
  icon: AutomationIdeaIconSchema,
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(320),
  cadenceLabel: z.string().trim().min(1).max(80),
  reason: z.string().trim().min(1).max(200).optional(),
  prompt: z.string().trim().min(1).max(4_000),
  activationMode: AutomationIdeaActivationModeSchema,
  draft: AutomationIdeaDraftSchema.optional(),
  requiredCapabilities: z.array(AutomationIdeaRequiredCapabilitySchema).default([]),
  projectId: z.string().trim().min(1).max(128).optional(),
  projectName: z.string().trim().min(1).max(160).optional(),
  graduated: z.boolean().default(false),
  score: z.number().default(0),
});

export const AutomationIdeaCategoryOptionSchema = z.object({
  id: AutomationIdeaCategorySchema,
  label: z.string().trim().min(1).max(80),
  count: z.number().int().nonnegative(),
});

export const AutomationIdeasResponseSchema = z.object({
  scope: z.object({
    kind: z.enum(['workspace', 'project']),
    projectId: z.string().trim().min(1).max(128).optional(),
    projectName: z.string().trim().min(1).max(160).optional(),
  }),
  catalogSource: z.enum(['store', 'cache', 'builtin']),
  featured: z.array(AutomationIdeaSchema),
  catalog: z.array(AutomationIdeaSchema),
  categories: z.array(AutomationIdeaCategoryOptionSchema),
  personalizedCount: z.number().int().nonnegative(),
  generatedAt: z.number().int().nonnegative(),
});

export const AutomationIdeaFeedbackRequestSchema = z.object({
  ideaId: z.string().trim().min(1).max(160),
  intentKey: z.string().trim().min(1).max(120).optional(),
  action: z.enum(['dismiss', 'snooze', 'accept']),
}).strict();

export const AutomationIdeaActivateRequestSchema = z.object({
  ideaId: z.string().trim().min(1).max(160),
  intentKey: z.string().trim().min(1).max(120).optional(),
  draft: z.object({
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(500).optional(),
    cron: z.string().trim().min(1).max(120),
    tz: z.string().trim().max(100).optional(),
    instruction: z.string().trim().min(1).max(4_000),
    projectId: z.string().trim().min(1).max(128).optional(),
  }).strict(),
}).strict();

export type AutomationIdeaCategory = z.infer<typeof AutomationIdeaCategorySchema>;
export type AutomationIdeaSource = z.infer<typeof AutomationIdeaSourceSchema>;
export type AutomationIdeaActivationMode = z.infer<typeof AutomationIdeaActivationModeSchema>;
export type AutomationIdeaIcon = z.infer<typeof AutomationIdeaIconSchema>;
export type AutomationIdeaDraft = z.infer<typeof AutomationIdeaDraftSchema>;
export type AutomationIdeaRequiredCapability = z.infer<typeof AutomationIdeaRequiredCapabilitySchema>;
export type AutomationIdea = z.infer<typeof AutomationIdeaSchema>;
export type AutomationIdeaCategoryOption = z.infer<typeof AutomationIdeaCategoryOptionSchema>;
export type AutomationIdeasResponse = z.infer<typeof AutomationIdeasResponseSchema>;
export type AutomationIdeaFeedbackRequest = z.infer<typeof AutomationIdeaFeedbackRequestSchema>;
export type AutomationIdeaActivateRequest = z.infer<typeof AutomationIdeaActivateRequestSchema>;
