import { z } from 'zod';

import { LocalAppSourceHashSchema } from './local-apps.js';

export const SPACE_COLLECTION_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export const SPACE_RECORD_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;

export const SpaceCollectionNameSchema = z.string().regex(SPACE_COLLECTION_NAME_PATTERN);
export const SpaceRecordIdSchema = z.string().regex(SPACE_RECORD_ID_PATTERN);
export const SpaceRecordActorSchema = z.enum(['user', 'agent', 'automation']);
export const SpaceRecordReviewStateSchema = z.enum(['accepted', 'pending', 'dismissed']);
export const SpaceRecordSourceKindSchema = z.enum([
  'connector_ingestion',
  'web_watch',
  'local_signal',
  'quick_capture',
  'recipe',
  'promotion',
  'guest_share',
]);

export const SpaceRecordSourceOriginSchema = z.strictObject({
  sourceKind: SpaceRecordSourceKindSchema,
  feedId: z.string().trim().min(1).max(80).optional(),
  recipeId: z.string().trim().min(1).max(80).optional(),
  externalId: z.string().trim().min(1).max(256).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  url: z.string().trim().min(1).max(2000).optional(),
  excerpt: z.string().trim().max(240).optional(),
  confidence: z.number().min(0).max(1).optional(),
  guestName: z.string().trim().min(1).max(80).optional(),
  capturedAtMs: z.number().int().nonnegative(),
});

export const SpaceCollectionFieldSchema = z.strictObject({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
  type: z.enum(['string', 'number', 'boolean', 'date', 'enum', 'json']),
  label: z.string().trim().min(1).max(80).optional(),
  required: z.boolean().optional(),
  values: z.array(z.string().min(1).max(80)).min(1).max(50).optional(),
  default: z.json().optional(),
});

export const SpaceCollectionSchema = z.strictObject({
  name: SpaceCollectionNameSchema,
  title: z.string().trim().min(1).max(80),
  fields: z.array(SpaceCollectionFieldSchema).min(1).max(40),
});

export const SpaceRecordSchema = z.strictObject({
  extensionId: z.string().min(1),
  collection: SpaceCollectionNameSchema,
  recordId: SpaceRecordIdSchema,
  data: z.record(z.string(), z.json()),
  version: z.number().int().positive(),
  updatedAtMs: z.number().int().nonnegative(),
  updatedBy: SpaceRecordActorSchema,
  deletedAtMs: z.number().int().nonnegative().nullable().optional(),
  reviewState: SpaceRecordReviewStateSchema.optional(),
  sourceOrigin: SpaceRecordSourceOriginSchema.nullable().optional(),
  feedDedupeKey: z.string().trim().min(1).max(160).nullable().optional(),
});

export const SpaceRecordsListResponseSchema = z.strictObject({
  collection: SpaceCollectionNameSchema,
  records: z.array(SpaceRecordSchema),
  cursorMs: z.number().int().nonnegative(),
  total: z.number().int().nonnegative().optional(),
  pendingInboxCount: z.number().int().nonnegative().optional(),
  hasMore: z.boolean().optional(),
  nextOffset: z.number().int().nonnegative().nullable().optional(),
});

export const SpaceRecordUpsertInputSchema = z.strictObject({
  recordId: SpaceRecordIdSchema.optional(),
  data: z.record(z.string(), z.json()),
  expectedVersion: z.number().int().nonnegative().optional(),
  clientMutationId: z.string().trim().min(1).max(128).optional(),
  reviewState: SpaceRecordReviewStateSchema.optional(),
  sourceOrigin: SpaceRecordSourceOriginSchema.optional(),
  feedDedupeKey: z.string().trim().min(1).max(160).optional(),
});

export const SpaceRecordReviewInputSchema = z.strictObject({
  decision: z.enum(['accept', 'dismiss']),
  patchData: z.record(z.string(), z.json()).optional(),
  expectedVersion: z.number().int().nonnegative().optional(),
  clientMutationId: z.string().trim().min(1).max(128).optional(),
});

export const SpaceRecordReviewResponseSchema = z.strictObject({
  record: SpaceRecordSchema,
  deduplicated: z.boolean(),
  pendingInboxCount: z.number().int().nonnegative(),
  autonomyPromotion: z.strictObject({
    proposalId: z.string().min(1),
    feedId: z.string().min(1),
    title: z.string().min(1),
    summary: z.string().min(1),
    consecutiveApprovals: z.number().int().positive(),
  }).optional(),
});

export const SpaceRecordMutationSchema = z.discriminatedUnion('op', [
  z.strictObject({
    clientMutationId: z.string().trim().min(1).max(128),
    op: z.literal('upsert'),
    collection: SpaceCollectionNameSchema,
    recordId: SpaceRecordIdSchema,
    data: z.record(z.string(), z.json()),
    expectedVersion: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    clientMutationId: z.string().trim().min(1).max(128),
    op: z.literal('delete'),
    collection: SpaceCollectionNameSchema,
    recordId: SpaceRecordIdSchema,
    expectedVersion: z.number().int().nonnegative().optional(),
  }),
]);

export const SpaceRecordsSyncRequestSchema = z.strictObject({
  mutations: z.array(SpaceRecordMutationSchema).max(200),
});

export const SpaceRecordConflictSchema = z.strictObject({
  clientMutationId: z.string().min(1),
  collection: SpaceCollectionNameSchema,
  recordId: SpaceRecordIdSchema,
  reason: z.literal('version_conflict'),
  serverRecord: SpaceRecordSchema,
  clientData: z.record(z.string(), z.json()).optional(),
  clientOp: z.enum(['upsert', 'delete']),
});

export const SpaceRecordsSyncResponseSchema = z.strictObject({
  applied: z.array(z.strictObject({
    clientMutationId: z.string().min(1),
    record: SpaceRecordSchema,
    deduplicated: z.boolean(),
  })),
  conflicts: z.array(SpaceRecordConflictSchema),
  cursorMs: z.number().int().nonnegative(),
});

export const LocalAppBundleFileSchema = z.strictObject({
  path: z.string().min(1).max(512),
  mimeType: z.string().min(1).max(120),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().nonnegative(),
  encoding: z.enum(['utf8', 'base64']),
  content: z.string(),
});

export const LocalAppBundleManifestSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  releaseId: z.string().min(1),
  version: z.number().int().positive(),
  sourceHash: LocalAppSourceHashSchema,
  entrypoint: z.string().min(1),
  permissions: z.array(z.string()),
  collections: z.array(SpaceCollectionSchema).default([]),
  etag: z.string().min(1),
  files: z.array(LocalAppBundleFileSchema).min(1),
});

export const SpaceMobileRefineRequestSchema = z.strictObject({
  instruction: z.string().trim().min(1).max(4000),
  viewport: z.enum(['mobile', 'desktop']).default('mobile'),
  activePath: z.string().max(500).optional(),
  recentError: z.string().max(1000).optional(),
  annotatedImage: z.strictObject({
    mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    base64: z.string().min(16).max(6_000_000),
  }).optional(),
  selectionHint: z.string().trim().max(400).optional(),
  autoPublishIfSamePermissions: z.boolean().optional(),
});

export const SpaceMobileRefineResponseSchema = z.strictObject({
  appId: z.string().min(1),
  conversationId: z.string().min(1),
  runId: z.string().min(1).optional(),
  jobId: z.string().min(1).optional(),
  accepted: z.literal(true),
});

export type SpaceCollectionField = z.infer<typeof SpaceCollectionFieldSchema>;
export type SpaceCollection = z.infer<typeof SpaceCollectionSchema>;
export type SpaceRecordActor = z.infer<typeof SpaceRecordActorSchema>;
export type SpaceRecordReviewState = z.infer<typeof SpaceRecordReviewStateSchema>;
export type SpaceRecordSourceKind = z.infer<typeof SpaceRecordSourceKindSchema>;
export type SpaceRecordSourceOrigin = z.infer<typeof SpaceRecordSourceOriginSchema>;
export type SpaceRecord = z.infer<typeof SpaceRecordSchema>;
export type SpaceRecordsListResponse = z.infer<typeof SpaceRecordsListResponseSchema>;
export type SpaceRecordUpsertInput = z.infer<typeof SpaceRecordUpsertInputSchema>;
export type SpaceRecordReviewInput = z.infer<typeof SpaceRecordReviewInputSchema>;
export type SpaceRecordReviewResponse = z.infer<typeof SpaceRecordReviewResponseSchema>;
export type SpaceRecordMutation = z.infer<typeof SpaceRecordMutationSchema>;
export type SpaceRecordsSyncRequest = z.infer<typeof SpaceRecordsSyncRequestSchema>;
export type SpaceRecordConflict = z.infer<typeof SpaceRecordConflictSchema>;
export type SpaceRecordsSyncResponse = z.infer<typeof SpaceRecordsSyncResponseSchema>;
export type LocalAppBundleFile = z.infer<typeof LocalAppBundleFileSchema>;
export type LocalAppBundleManifest = z.infer<typeof LocalAppBundleManifestSchema>;
export type SpaceMobileRefineRequest = z.infer<typeof SpaceMobileRefineRequestSchema>;
export type SpaceMobileRefineResponse = z.infer<typeof SpaceMobileRefineResponseSchema>;
