import { z } from 'zod';

import {
  SpaceCollectionNameSchema,
  SpaceRecordSourceOriginSchema,
} from './space-records.js';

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
  // Blueprints from earlier installations may contain retired declarations.
  // Accept these keys on import without registering or propagating them.
  feeds: z.array(z.record(z.string(), z.json())).max(10).default([]).overwrite(() => []),
  recipes: z.array(z.record(z.string(), z.json())).max(10).default([]).overwrite(() => []),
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

export const SpacePromoteBrowserTabSchema = z.strictObject({
  url: z.string().url().max(2000),
  title: z.string().trim().min(1).max(300),
  excerpt: z.string().trim().max(4000).optional(),
});

export const SpacePromoteRequestSchema = z.strictObject({
  sourceKind: z.enum([
    'browser_tabs',
    'ui_surface',
    'conversation',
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
      kind: z.literal('conversation'),
      conversationId: z.string().min(1),
      messageIds: z.array(z.string().min(1)).max(30).optional(),
      summary: z.string().trim().max(4000).optional(),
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

export type SpaceMemorySliceKey = z.infer<typeof SpaceMemorySliceKeySchema>;
export type SpaceMemorySliceResponse = z.infer<typeof SpaceMemorySliceResponseSchema>;
export type SpaceBlueprintUiFile = z.infer<typeof SpaceBlueprintUiFileSchema>;
export type SpaceBlueprintExport = z.infer<typeof SpaceBlueprintExportSchema>;
export type SpaceBlueprintImportRequest = z.infer<typeof SpaceBlueprintImportRequestSchema>;
export type SpaceBlueprintImportResponse = z.infer<typeof SpaceBlueprintImportResponseSchema>;
export type SpacePromoteRequest = z.infer<typeof SpacePromoteRequestSchema>;
export type SpacePromoteResponse = z.infer<typeof SpacePromoteResponseSchema>;
export type SpaceCaptureRequest = z.infer<typeof SpaceCaptureRequestSchema>;
export type SpaceCaptureResponse = z.infer<typeof SpaceCaptureResponseSchema>;
