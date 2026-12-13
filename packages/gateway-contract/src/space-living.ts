import { z } from 'zod';

import {
  SpaceCollectionNameSchema,
  SpaceRecordSourceOriginSchema,
} from './space-records.js';

export const SPACE_FEED_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export const SPACE_RECIPE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

export const SpaceFeedIdSchema = z.string().regex(SPACE_FEED_ID_PATTERN);
export const SpaceRecipeIdSchema = z.string().regex(SPACE_RECIPE_ID_PATTERN);

export const SpaceFeedSourceKindSchema = z.enum([
  'connector_ingestion',
  'web_watch',
  'local_signal',
  'quick_capture',
]);

export const SpaceFeedStatusSchema = z.enum(['idle', 'ok', 'error', 'paused']);

export const SpaceFeedDeclarationSchema = z.strictObject({
  id: SpaceFeedIdSchema,
  title: z.string().trim().min(1).max(80),
  sourceKind: SpaceFeedSourceKindSchema,
  targetCollection: SpaceCollectionNameSchema,
  connectorToolkit: z.string().trim().min(1).max(64).optional(),
  matchHint: z.string().trim().max(400).optional(),
  extractionPrompt: z.string().trim().max(1200).optional(),
  defaultUrl: z.string().url().max(2000).optional(),
  defaultIntervalMinutes: z.number().int().min(15).max(1440).optional(),
  defaultMode: z.enum(['inbox', 'auto']).default('inbox'),
  dedupeFields: z.array(z.string().min(1).max(64)).max(8).optional(),
  maxItemsPerDay: z.number().int().min(1).max(200).default(30),
});

export const SpaceFeedBindingSchema = z.strictObject({
  id: z.string().min(1),
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  feedId: SpaceFeedIdSchema,
  title: z.string().min(1),
  sourceKind: SpaceFeedSourceKindSchema,
  targetCollection: SpaceCollectionNameSchema,
  config: z.record(z.string(), z.json()).default({}),
  connectorAccountId: z.string().min(1).nullable().optional(),
  webWatchId: z.string().min(1).nullable().optional(),
  proactiveSubscriptionId: z.string().min(1).nullable().optional(),
  enabled: z.boolean(),
  autoAccept: z.boolean(),
  grantRevision: z.string().nullable().optional(),
  lastSyncedAtMs: z.number().int().nonnegative().nullable().optional(),
  lastStatus: SpaceFeedStatusSchema,
  lastError: z.string().nullable().optional(),
  itemsIngestedToday: z.number().int().nonnegative().default(0),
  createdAtMs: z.number().int().nonnegative(),
  updatedAtMs: z.number().int().nonnegative(),
});

export const SpaceFeedPatchSchema = z.strictObject({
  enabled: z.boolean().optional(),
  autoAccept: z.boolean().optional(),
  connectorAccountId: z.string().trim().min(1).max(200).nullable().optional(),
  url: z.string().url().max(2000).optional(),
  condition: z.string().trim().min(1).max(400).optional(),
  intervalMinutes: z.number().int().min(15).max(1440).optional(),
  matchHint: z.string().trim().max(400).optional(),
  maxItemsPerDay: z.number().int().min(1).max(200).optional(),
});

export const SpaceFeedListResponseSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  feeds: z.array(SpaceFeedBindingSchema),
  declaredOnly: z.array(SpaceFeedDeclarationSchema).default([]),
});

export const SpaceFeedSyncResponseSchema = z.strictObject({
  feed: SpaceFeedBindingSchema,
  ingestedCount: z.number().int().nonnegative(),
  pendingCount: z.number().int().nonnegative(),
  deduplicatedCount: z.number().int().nonnegative(),
  skippedReason: z.string().optional(),
});

export const SpaceRecipeKindSchema = z.enum([
  'web_research_sync',
  'records_analysis',
  'decision_pack_draft',
  'media_briefing',
  'browser_read_recipe',
]);

export const SpaceRecipeDeclarationSchema = z.strictObject({
  id: SpaceRecipeIdSchema,
  title: z.string().trim().min(1).max(80),
  kind: SpaceRecipeKindSchema,
  description: z.string().trim().max(400).optional(),
  targetCollection: SpaceCollectionNameSchema.optional(),
  triggers: z.array(z.enum(['manual', 'schedule', 'feed_threshold'])).min(1).max(3).default(['manual']),
  allowedWriteActions: z.array(z.string().trim().min(1).max(160)).max(12).default([]),
  maxCostMicroUsd: z.number().int().positive().max(5_000_000).default(200_000),
});

export const SpaceDecisionPackStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'executed',
  'partial',
  'expired',
]);

export const SpaceDecisionPackSchema = z.strictObject({
  id: z.string().min(1),
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  recipeRunId: z.string().nullable().optional(),
  title: z.string().min(1).max(160),
  summary: z.string().min(1).max(1200),
  evidence: z.array(z.record(z.string(), z.json())).default([]),
  proposedActions: z.array(z.record(z.string(), z.json())).default([]),
  digest: z.string().min(1),
  status: SpaceDecisionPackStatusSchema,
  reviewerPrincipalId: z.string().nullable().optional(),
  expiresAtMs: z.number().int().nonnegative(),
  createdAtMs: z.number().int().nonnegative(),
  resolvedAtMs: z.number().int().nonnegative().nullable().optional(),
});

export const SpaceRecipeBindingSchema = z.strictObject({
  id: z.string().min(1),
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  recipeId: SpaceRecipeIdSchema,
  title: z.string().min(1),
  recipeKind: SpaceRecipeKindSchema,
  config: z.record(z.string(), z.json()).default({}),
  enabled: z.boolean(),
  grantRevision: z.string().nullable().optional(),
  maxCostMicroUsd: z.number().int().positive(),
  expiresAtMs: z.number().int().nonnegative().nullable().optional(),
  createdAtMs: z.number().int().nonnegative(),
  updatedAtMs: z.number().int().nonnegative(),
});

export const SpaceRecipePatchSchema = z.strictObject({
  enabled: z.boolean().optional(),
  maxCostMicroUsd: z.number().int().positive().max(5_000_000).optional(),
  expiresAtMs: z.number().int().nonnegative().nullable().optional(),
  targetCollection: SpaceCollectionNameSchema.optional(),
  url: z.string().url().max(2000).optional(),
  allowedWriteActions: z.array(z.string().trim().min(1).max(160)).max(12).optional(),
});

export const SpaceRecipeListResponseSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  recipes: z.array(SpaceRecipeBindingSchema),
  declaredOnly: z.array(SpaceRecipeDeclarationSchema).default([]),
});

export const SpaceRecipeRunRequestSchema = z.strictObject({
  input: z.record(z.string(), z.json()).default({}),
  triggerKind: z.enum(['manual', 'schedule', 'feed_threshold', 'agent']).default('manual'),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export const SpaceRecipeRunStatusSchema = z.enum([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
]);

export const SpaceRecipeRunSnapshotSchema = z.strictObject({
  runId: z.string().min(1),
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  recipeId: SpaceRecipeIdSchema,
  triggerKind: z.enum(['manual', 'schedule', 'feed_threshold', 'agent']),
  status: SpaceRecipeRunStatusSchema,
  input: z.record(z.string(), z.json()).default({}),
  summary: z.string().nullable().optional(),
  affectedRecordsCount: z.number().int().nonnegative().default(0),
  decisionPackId: z.string().nullable().optional(),
  reservedMicroUsd: z.number().int().nonnegative().default(0),
  errorCode: z.string().nullable().optional(),
  startedAtMs: z.number().int().nonnegative(),
  finishedAtMs: z.number().int().nonnegative().nullable().optional(),
});

export const SpaceDecisionPackListResponseSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  packs: z.array(SpaceDecisionPackSchema),
  pendingCount: z.number().int().nonnegative(),
});

export const SpaceDecisionPackReviewRequestSchema = z.strictObject({
  decision: z.enum(['approve', 'reject']),
  digest: z.string().min(1),
  note: z.string().trim().max(400).optional(),
});

export const SpaceDecisionPackReviewResponseSchema = z.strictObject({
  pack: SpaceDecisionPackSchema,
  deduplicated: z.boolean(),
  pendingCount: z.number().int().nonnegative(),
});

export const SpaceMemorySliceKeySchema = z.enum([
  'profile.locale_city',
  'preferences.diet',
  'preferences.schedule',
  'finance.currency',
  'interests.topics',
]);

export const SpaceMemorySliceResponseSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  grantedSlices: z.array(SpaceMemorySliceKeySchema),
  slices: z.record(z.string(), z.json()),
});

export const SpaceBlueprintUiFileSchema = z.strictObject({
  path: z.enum(['ui/index.html', 'ui/styles.css', 'ui/app.js']),
  content: z.string().max(200_000),
});

export const SpaceBlueprintExportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  format: z.literal('xopc-space-blueprint'),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(''),
  icon: z.string().trim().max(16).optional(),
  collections: z.array(z.record(z.string(), z.json())).max(20).default([]),
  feeds: z.array(SpaceFeedDeclarationSchema).max(10).default([]),
  recipes: z.array(SpaceRecipeDeclarationSchema).max(10).default([]),
  uiFiles: z.array(SpaceBlueprintUiFileSchema).min(1).max(3),
  sampleRecords: z.record(
    SpaceCollectionNameSchema,
    z.array(z.record(z.string(), z.json())).max(10),
  ).default({}),
  exportedAtMs: z.number().int().nonnegative(),
});

export const SpaceBlueprintImportRequestSchema = z.strictObject({
  blueprint: SpaceBlueprintExportSchema,
  name: z.string().trim().min(1).max(60).optional(),
  seedSampleRecords: z.boolean().default(true),
  autoPinDesktop: z.boolean().default(true),
});

export const SpaceBlueprintImportResponseSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  name: z.string().min(1),
  seededSampleCount: z.number().int().nonnegative(),
  registeredFeedCount: z.number().int().nonnegative(),
  registeredRecipeCount: z.number().int().nonnegative(),
  openRoute: z.string().min(1),
});

export const SpaceShareModeSchema = z.enum(['readonly_live', 'scoped_contribute']);

export const SpaceShareCreateRequestSchema = z.strictObject({
  mode: SpaceShareModeSchema,
  title: z.string().trim().min(1).max(80).optional(),
  allowedCollections: z.array(SpaceCollectionNameSchema).min(1).max(10),
  fieldRedactions: z.record(SpaceCollectionNameSchema, z.array(z.string().min(1).max(64)).max(20)).default({}),
  contributeMode: z.enum(['pending', 'direct']).default('pending'),
  expiresInHours: z.number().int().min(1).max(24 * 90).optional(),
});

export const SpaceShareRecordSchema = z.strictObject({
  id: z.string().min(1),
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  mode: SpaceShareModeSchema,
  title: z.string().min(1),
  allowedCollections: z.array(SpaceCollectionNameSchema),
  fieldRedactions: z.record(SpaceCollectionNameSchema, z.array(z.string())),
  contributeMode: z.enum(['pending', 'direct']),
  expiresAtMs: z.number().int().nonnegative().nullable().optional(),
  revokedAtMs: z.number().int().nonnegative().nullable().optional(),
  createdAtMs: z.number().int().nonnegative(),
  updatedAtMs: z.number().int().nonnegative(),
});

export const SpaceShareCreateResponseSchema = z.strictObject({
  share: SpaceShareRecordSchema,
  token: z.string().min(16),
  publicApiPath: z.string().startsWith('/api/public/space-shares/'),
});

export const SpaceShareListResponseSchema = z.strictObject({
  appId: z.string().min(1),
  shares: z.array(SpaceShareRecordSchema),
});

export const SpacePublicShareViewResponseSchema = z.strictObject({
  shareId: z.string().min(1),
  title: z.string().min(1),
  mode: SpaceShareModeSchema,
  contributeMode: z.enum(['pending', 'direct']),
  collections: z.array(z.strictObject({
    name: SpaceCollectionNameSchema,
    records: z.array(z.strictObject({
      recordId: z.string().min(1),
      data: z.record(z.string(), z.json()),
      updatedAtMs: z.number().int().nonnegative(),
    })),
  })),
  expiresAtMs: z.number().int().nonnegative().nullable().optional(),
});

export const SpacePublicShareContributeRequestSchema = z.strictObject({
  collection: SpaceCollectionNameSchema,
  guestName: z.string().trim().min(1).max(60),
  data: z.record(z.string(), z.json()),
});

export const SpacePublicShareContributeResponseSchema = z.strictObject({
  recordId: z.string().min(1),
  collection: SpaceCollectionNameSchema,
  reviewState: z.enum(['accepted', 'pending']),
});

export const SpacePromoteBrowserTabSchema = z.strictObject({
  url: z.string().url().max(2000),
  title: z.string().trim().min(1).max(300),
  excerpt: z.string().trim().max(4000).optional(),
});

export const SpacePromoteRequestSchema = z.strictObject({
  sourceKind: z.enum([
    'browser_tabs',
    'ui_surface',
    'workbook',
    'conversation',
    'home_suggestion',
  ]),
  title: z.string().trim().min(1).max(60).optional(),
  userGoal: z.string().trim().max(2000).optional(),
  payload: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('browser_tabs'),
      tabs: z.array(SpacePromoteBrowserTabSchema).min(1).max(20),
    }),
    z.strictObject({
      kind: z.literal('ui_surface'),
      conversationId: z.string().min(1),
      surfaceId: z.string().min(1),
      title: z.string().trim().min(1).max(120).optional(),
      dataModel: z.record(z.string(), z.json()).optional(),
      fallbackMarkdown: z.string().max(8000).optional(),
    }),
    z.strictObject({
      kind: z.literal('workbook'),
      spaceItemId: z.string().min(1),
    }),
    z.strictObject({
      kind: z.literal('conversation'),
      conversationId: z.string().min(1),
      messageIds: z.array(z.string().min(1)).max(30).optional(),
      summary: z.string().trim().max(4000).optional(),
    }),
    z.strictObject({
      kind: z.literal('home_suggestion'),
      suggestionId: z.string().min(1),
      idea: z.string().trim().min(1).max(2000),
    }),
  ]),
  autoPinDesktop: z.boolean().default(true),
  preferStoreMatch: z.boolean().default(true),
});

export const SpacePromoteResponseSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  name: z.string().min(1),
  mode: z.enum(['store_installed', 'generated_scaffold']),
  seededRecordCount: z.number().int().nonnegative(),
  configuredFeedCount: z.number().int().nonnegative(),
  openRoute: z.string().min(1),
  jobId: z.string().min(1).optional(),
});

export const SpaceCaptureRequestSchema = z.strictObject({
  appId: z.string().trim().min(1).optional(),
  extensionId: z.string().trim().min(1).optional(),
  collection: SpaceCollectionNameSchema.optional(),
  channel: z.enum(['chrome_extension', 'im_channel', 'mobile_share', 'web_quick']).default('chrome_extension'),
  title: z.string().trim().min(1).max(300).optional(),
  text: z.string().trim().max(8000).optional(),
  url: z.string().url().max(2000).optional(),
  data: z.record(z.string(), z.json()).optional(),
  reviewState: z.enum(['accepted', 'pending']).default('pending'),
  dedupeKey: z.string().trim().min(1).max(160).optional(),
  sourceOrigin: SpaceRecordSourceOriginSchema.optional(),
});

export const SpaceCaptureResponseSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  collection: SpaceCollectionNameSchema,
  recordId: z.string().min(1),
  reviewState: z.enum(['accepted', 'pending', 'dismissed']),
  deduplicated: z.boolean(),
  pendingInboxCount: z.number().int().nonnegative(),
});

export type SpaceFeedSourceKind = z.infer<typeof SpaceFeedSourceKindSchema>;
export type SpaceFeedStatus = z.infer<typeof SpaceFeedStatusSchema>;
export type SpaceFeedDeclaration = z.infer<typeof SpaceFeedDeclarationSchema>;
export type SpaceFeedBinding = z.infer<typeof SpaceFeedBindingSchema>;
export type SpaceFeedPatch = z.infer<typeof SpaceFeedPatchSchema>;
export type SpaceFeedListResponse = z.infer<typeof SpaceFeedListResponseSchema>;
export type SpaceFeedSyncResponse = z.infer<typeof SpaceFeedSyncResponseSchema>;
export type SpaceRecipeKind = z.infer<typeof SpaceRecipeKindSchema>;
export type SpaceRecipeDeclaration = z.infer<typeof SpaceRecipeDeclarationSchema>;
export type SpaceRecipeBinding = z.infer<typeof SpaceRecipeBindingSchema>;
export type SpaceRecipePatch = z.infer<typeof SpaceRecipePatchSchema>;
export type SpaceRecipeListResponse = z.infer<typeof SpaceRecipeListResponseSchema>;
export type SpaceRecipeRunRequest = z.infer<typeof SpaceRecipeRunRequestSchema>;
export type SpaceRecipeRunStatus = z.infer<typeof SpaceRecipeRunStatusSchema>;
export type SpaceRecipeRunSnapshot = z.infer<typeof SpaceRecipeRunSnapshotSchema>;
export type SpaceDecisionPackStatus = z.infer<typeof SpaceDecisionPackStatusSchema>;
export type SpaceDecisionPack = z.infer<typeof SpaceDecisionPackSchema>;
export type SpaceDecisionPackListResponse = z.infer<typeof SpaceDecisionPackListResponseSchema>;
export type SpaceDecisionPackReviewRequest = z.infer<typeof SpaceDecisionPackReviewRequestSchema>;
export type SpaceDecisionPackReviewResponse = z.infer<typeof SpaceDecisionPackReviewResponseSchema>;
export type SpaceMemorySliceKey = z.infer<typeof SpaceMemorySliceKeySchema>;
export type SpaceMemorySliceResponse = z.infer<typeof SpaceMemorySliceResponseSchema>;
export type SpaceBlueprintUiFile = z.infer<typeof SpaceBlueprintUiFileSchema>;
export type SpaceBlueprintExport = z.infer<typeof SpaceBlueprintExportSchema>;
export type SpaceBlueprintImportRequest = z.infer<typeof SpaceBlueprintImportRequestSchema>;
export type SpaceBlueprintImportResponse = z.infer<typeof SpaceBlueprintImportResponseSchema>;
export type SpaceShareMode = z.infer<typeof SpaceShareModeSchema>;
export type SpaceShareCreateRequest = z.infer<typeof SpaceShareCreateRequestSchema>;
export type SpaceShareRecord = z.infer<typeof SpaceShareRecordSchema>;
export type SpaceShareCreateResponse = z.infer<typeof SpaceShareCreateResponseSchema>;
export type SpaceShareListResponse = z.infer<typeof SpaceShareListResponseSchema>;
export type SpacePublicShareViewResponse = z.infer<typeof SpacePublicShareViewResponseSchema>;
export type SpacePublicShareContributeRequest = z.infer<typeof SpacePublicShareContributeRequestSchema>;
export type SpacePublicShareContributeResponse = z.infer<typeof SpacePublicShareContributeResponseSchema>;
export type SpacePromoteRequest = z.infer<typeof SpacePromoteRequestSchema>;
export type SpacePromoteResponse = z.infer<typeof SpacePromoteResponseSchema>;
export type SpaceCaptureRequest = z.infer<typeof SpaceCaptureRequestSchema>;
export type SpaceCaptureResponse = z.infer<typeof SpaceCaptureResponseSchema>;
