import { z } from 'zod';

export const EXPERIENCE_PRESETS = ['focused', 'standard', 'full'] as const;
export type ExperiencePreset = (typeof EXPERIENCE_PRESETS)[number];

export const DISCLOSURE_MODULE_IDS = [
  'tasks',
  'projects',
  'calendar',
  'automations',
  'space',
  'apps',
  'capabilities',
] as const;
export type DisclosureModuleId = (typeof DISCLOSURE_MODULE_IDS)[number];

export const DEEP_UNDERSTANDING_INVITE_STATUSES = [
  'pending',
  'snoozed',
  'dismissed',
  'completed',
] as const;
export type DeepUnderstandingInviteStatus = (typeof DEEP_UNDERSTANDING_INVITE_STATUSES)[number];

export const DISCLOSURE_SOURCES = ['auto', 'manual'] as const;
export type DisclosureSource = (typeof DISCLOSURE_SOURCES)[number];

export const ExperiencePresetSchema = z.enum(EXPERIENCE_PRESETS);
export const DisclosureModuleIdSchema = z.enum(DISCLOSURE_MODULE_IDS);
export const DeepUnderstandingInviteStatusSchema = z.enum(DEEP_UNDERSTANDING_INVITE_STATUSES);
export const DisclosureSourceSchema = z.enum(DISCLOSURE_SOURCES);

export const ModuleDisclosureEntrySchema = z.object({
  unlocked: z.boolean(),
  pinnedInNav: z.boolean(),
  unlockedAt: z.number().int().nonnegative().optional(),
  source: DisclosureSourceSchema.optional(),
  seenSpotlight: z.boolean().default(false),
});
export type ModuleDisclosureEntry = z.infer<typeof ModuleDisclosureEntrySchema>;

export const DeepUnderstandingInviteSchema = z.object({
  status: DeepUnderstandingInviteStatusSchema,
  snoozedUntil: z.number().int().nonnegative().optional(),
});
export type DeepUnderstandingInvite = z.infer<typeof DeepUnderstandingInviteSchema>;

export const WorkspaceDisclosureModulesSchema = z.object({
  tasks: ModuleDisclosureEntrySchema,
  projects: ModuleDisclosureEntrySchema,
  calendar: ModuleDisclosureEntrySchema,
  automations: ModuleDisclosureEntrySchema,
  space: ModuleDisclosureEntrySchema,
  apps: ModuleDisclosureEntrySchema,
  capabilities: ModuleDisclosureEntrySchema,
});
export type WorkspaceDisclosureModules = z.infer<typeof WorkspaceDisclosureModulesSchema>;

export const WorkspaceDisclosureStateSchema = z.object({
  version: z.literal(1),
  preset: ExperiencePresetSchema,
  firstSeenAt: z.number().int().nonnegative(),
  completedTurns: z.number().int().nonnegative(),
  activeDays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(14),
  deepUnderstandingInvite: DeepUnderstandingInviteSchema,
  modules: WorkspaceDisclosureModulesSchema,
});
export type WorkspaceDisclosureState = z.infer<typeof WorkspaceDisclosureStateSchema>;

export const ModuleDisclosurePatchSchema = z.object({
  unlocked: z.boolean().optional(),
  pinnedInNav: z.boolean().optional(),
  seenSpotlight: z.boolean().optional(),
  source: DisclosureSourceSchema.optional(),
});

export const WorkspaceDisclosurePatchSchema = z.object({
  preset: ExperiencePresetSchema.optional(),
  deepUnderstandingInvite: z.object({
    status: DeepUnderstandingInviteStatusSchema,
    snoozedUntil: z.number().int().nonnegative().nullable().optional(),
  }).optional(),
  modules: z.partialRecord(DisclosureModuleIdSchema, ModuleDisclosurePatchSchema).optional(),
  reset: z.boolean().optional(),
});
export type WorkspaceDisclosurePatch = z.infer<typeof WorkspaceDisclosurePatchSchema>;

export const WorkspaceDisclosureUnlockRequestSchema = z.object({
  module: DisclosureModuleIdSchema,
  pinInNav: z.boolean().optional(),
  source: DisclosureSourceSchema.optional(),
});
export type WorkspaceDisclosureUnlockRequest = z.infer<typeof WorkspaceDisclosureUnlockRequestSchema>;

export const WorkspaceDisclosureActivityRequestSchema = z.object({
  completedTurn: z.boolean().optional(),
  dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type WorkspaceDisclosureActivityRequest = z.infer<typeof WorkspaceDisclosureActivityRequestSchema>;
