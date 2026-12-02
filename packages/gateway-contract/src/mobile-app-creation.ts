import { z } from 'zod';

import { StoreAppCatalogItemSchema } from './local-app-store.js';

export const MobileAppBuildStageSchema = z.enum([
  'analyzing',
  'blueprint_required',
  'structure',
  'ui',
  'self_check',
  'auto_repair',
  'permission_required',
  'publishing',
  'ready',
  'failed',
]);

export const MobileAppBuildModeSchema = z.enum(['create', 'refine', 'remix']);

export const MobileAppAccentPresetSchema = z.enum(['default', 'emerald', 'clay', 'slate']);

export const MobileAppImageInputSchema = z.strictObject({
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  base64: z.string().min(16).max(6_000_000),
  fileName: z.string().trim().min(1).max(120).optional(),
});

export const MobileAppRecipeInputSchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(80),
  selections: z.record(z.string().min(1).max(64), z.union([z.string().max(120), z.array(z.string().max(120)).max(12), z.boolean()])),
});

export const MobileAppSourceContextSchema = z.strictObject({
  kind: z.enum(['chat', 'note', 'task', 'automation']),
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(4000),
  sourceId: z.string().trim().min(1).max(128).optional(),
});

export const MobileAppCreateRequestSchema = z.strictObject({
  idea: z.string().trim().min(1).max(4000),
  name: z.string().trim().min(1).max(80).optional(),
  icon: z.string().trim().min(1).max(16).optional(),
  recipe: MobileAppRecipeInputSchema.optional(),
  referenceImage: MobileAppImageInputSchema.optional(),
  sourceContext: MobileAppSourceContextSchema.optional(),
  remixFromPackage: z.string().trim().min(1).max(120).optional(),
  skipStoreMatch: z.boolean().optional(),
  requireBlueprint: z.boolean().optional(),
  autoPublish: z.boolean().default(true),
  locale: z.string().trim().min(2).max(24).optional(),
});

export const MobileAppBlueprintFeatureSchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(120),
  enabled: z.boolean(),
  permissionTag: z.string().trim().min(1).max(40).optional(),
});

export const MobileAppBlueprintSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  icon: z.string().trim().min(1).max(16),
  summary: z.string().trim().min(1).max(240),
  features: z.array(MobileAppBlueprintFeatureSchema).min(1).max(8),
  privacyNote: z.string().trim().min(1).max(200),
  requiresExternalPermission: z.boolean(),
  collections: z.array(z.string().trim().min(1).max(64)).max(10).default([]),
});

export const MobileAppBlueprintConfirmRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  icon: z.string().trim().min(1).max(16).optional(),
  enabledFeatureIds: z.array(z.string().trim().min(1).max(64)).max(8),
  extraNote: z.string().trim().max(1000).optional(),
});

export const MobileAppBuildPreviewMetaSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  icon: z.string().trim().min(1).max(16).optional(),
  summary: z.string().trim().max(240).optional(),
  collections: z.array(z.string().trim().min(1).max(64)).max(12).default([]),
});

export const MobileAppBuildJobSchema = z.strictObject({
  jobId: z.string().min(1),
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  conversationId: z.string().min(1).optional(),
  runId: z.string().min(1).optional(),
  mode: MobileAppBuildModeSchema,
  stage: MobileAppBuildStageSchema,
  progress: z.number().min(0).max(1),
  label: z.string().trim().min(1).max(240),
  previewMeta: MobileAppBuildPreviewMetaSchema,
  storeMatch: StoreAppCatalogItemSchema.optional(),
  blueprint: MobileAppBlueprintSchema.optional(),
  pendingPermissions: z.array(z.string()).default([]),
  releaseId: z.string().min(1).optional(),
  previousReleaseId: z.string().min(1).optional(),
  seedRecordCount: z.number().int().nonnegative().optional(),
  suggestedRefinements: z.array(z.string().trim().min(1).max(40)).max(6).default([]),
  repairAttempts: z.number().int().nonnegative().default(0),
  errorSummary: z.string().trim().max(500).nullable().optional(),
  createdAtMs: z.number().int().nonnegative(),
  updatedAtMs: z.number().int().nonnegative(),
});

export const MobileAppCreateResponseSchema = z.strictObject({
  status: z.enum(['store_match', 'blueprint_required', 'started', 'ready']),
  storeMatch: StoreAppCatalogItemSchema.optional(),
  job: MobileAppBuildJobSchema.optional(),
});

export const MobileAppJobsListResponseSchema = z.strictObject({
  jobs: z.array(MobileAppBuildJobSchema),
});

export const SpaceQuickSettingsPatchSchema = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(240).optional(),
  icon: z.string().trim().min(1).max(16).optional(),
  accentPreset: MobileAppAccentPresetSchema.optional(),
});

export const SpaceRollbackRequestSchema = z.strictObject({
  releaseId: z.string().trim().min(1).optional(),
});

export const SpaceClearSeedResponseSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  clearedCount: z.number().int().nonnegative(),
});

export type MobileAppBuildStage = z.infer<typeof MobileAppBuildStageSchema>;
export type MobileAppBuildMode = z.infer<typeof MobileAppBuildModeSchema>;
export type MobileAppAccentPreset = z.infer<typeof MobileAppAccentPresetSchema>;
export type MobileAppImageInput = z.infer<typeof MobileAppImageInputSchema>;
export type MobileAppRecipeInput = z.infer<typeof MobileAppRecipeInputSchema>;
export type MobileAppSourceContext = z.infer<typeof MobileAppSourceContextSchema>;
export type MobileAppCreateRequest = z.infer<typeof MobileAppCreateRequestSchema>;
export type MobileAppBlueprintFeature = z.infer<typeof MobileAppBlueprintFeatureSchema>;
export type MobileAppBlueprint = z.infer<typeof MobileAppBlueprintSchema>;
export type MobileAppBlueprintConfirmRequest = z.infer<typeof MobileAppBlueprintConfirmRequestSchema>;
export type MobileAppBuildPreviewMeta = z.infer<typeof MobileAppBuildPreviewMetaSchema>;
export type MobileAppBuildJob = z.infer<typeof MobileAppBuildJobSchema>;
export type MobileAppCreateResponse = z.infer<typeof MobileAppCreateResponseSchema>;
export type MobileAppJobsListResponse = z.infer<typeof MobileAppJobsListResponseSchema>;
export type SpaceQuickSettingsPatch = z.infer<typeof SpaceQuickSettingsPatchSchema>;
export type SpaceRollbackRequest = z.infer<typeof SpaceRollbackRequestSchema>;
export type SpaceClearSeedResponse = z.infer<typeof SpaceClearSeedResponseSchema>;
