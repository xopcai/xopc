import { z } from 'zod';

import {
  SpaceCollectionNameSchema,
  SpaceCollectionSchema,
  SpaceRecordIdSchema,
  SpaceRecordReviewInputSchema,
  SpaceRecordReviewResponseSchema,
  SpaceRecordReviewStateSchema,
  SpaceRecordSchema,
  SpaceRecordSourceOriginSchema,
  SpaceRecordsListResponseSchema,
  type SpaceRecord,
} from '@xopcai/gateway-contract';

import {
  CapabilityError,
  defineAtomicCapability,
  defineReadCapability,
  type CapabilityDispatcher,
} from '../../capabilities/runtime/dispatcher.js';
import {
  readCollectionsFromWorkspace,
  SpaceRecordQuotaExceededError,
  SpaceRecordsStore,
  SpaceRecordVersionConflictError,
} from '../records-store.js';
import type { LocalAppService } from '../service.js';

const RecordsCollectionsInputSchema = z.strictObject({
  appId: z.string().min(1).optional(),
  extensionId: z.string().min(1).optional(),
});

const RecordsCollectionsOutputSchema = z.strictObject({
  appId: z.string().min(1),
  extensionId: z.string().min(1),
  collections: z.array(SpaceCollectionSchema),
  storedCollections: z.array(SpaceCollectionNameSchema),
  collectionNames: z.array(SpaceCollectionNameSchema),
});

const RecordsListInputSchema = z.strictObject({
  appId: z.string().min(1).optional(),
  extensionId: z.string().min(1).optional(),
  collection: SpaceCollectionNameSchema,
  sinceMs: z.number().int().nonnegative().optional(),
  includeDeleted: z.boolean().optional(),
  reviewState: z.union([SpaceRecordReviewStateSchema, z.literal('all')]).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().nonnegative().optional(),
});

const RecordsUpsertInputSchema = z.strictObject({
  appId: z.string().min(1).optional(),
  extensionId: z.string().min(1).optional(),
  collection: SpaceCollectionNameSchema,
  recordId: SpaceRecordIdSchema.optional(),
  data: z.record(z.string(), z.json()),
  expectedVersion: z.number().int().nonnegative().optional(),
  clientMutationId: z.string().trim().min(1).max(128).optional(),
  reviewState: SpaceRecordReviewStateSchema.optional(),
  sourceOrigin: SpaceRecordSourceOriginSchema.optional(),
  feedDedupeKey: z.string().trim().min(1).max(160).optional(),
});

const RecordsReviewInputSchema = z.strictObject({
  appId: z.string().min(1).optional(),
  extensionId: z.string().min(1).optional(),
  collection: SpaceCollectionNameSchema,
  recordId: SpaceRecordIdSchema,
  decision: SpaceRecordReviewInputSchema.shape.decision,
  patchData: SpaceRecordReviewInputSchema.shape.patchData,
  expectedVersion: SpaceRecordReviewInputSchema.shape.expectedVersion,
  clientMutationId: SpaceRecordReviewInputSchema.shape.clientMutationId,
});

const RecordsDeleteInputSchema = z.strictObject({
  appId: z.string().min(1).optional(),
  extensionId: z.string().min(1).optional(),
  collection: SpaceCollectionNameSchema,
  recordId: SpaceRecordIdSchema,
  expectedVersion: z.number().int().nonnegative().optional(),
  clientMutationId: z.string().trim().min(1).max(128).optional(),
});

const RecordsUpsertOutputSchema = z.strictObject({
  record: SpaceRecordSchema,
  deduplicated: z.boolean(),
});

const RecordsDeleteOutputSchema = z.strictObject({
  record: SpaceRecordSchema.nullable(),
  deduplicated: z.boolean(),
});

function resolveTargetApp(
  getLocalApps: () => LocalAppService,
  input: { appId?: string; extensionId?: string },
  contextExtensionId?: string,
) {
  const service = getLocalApps();
  const targetExt = contextExtensionId ?? input.extensionId;
  const app = targetExt
    ? service.findByExtensionId(targetExt)
    : input.appId
      ? (service.get(input.appId) ?? service.findByExtensionId(input.appId))
      : null;
  if (!app) {
    throw new CapabilityError('NOT_FOUND', 'Space (local app) not found');
  }
  return app;
}

function rethrowRecordError(error: unknown): never {
  if (error instanceof SpaceRecordVersionConflictError) {
    throw new CapabilityError('REVISION_CONFLICT', error.message);
  }
  if (error instanceof SpaceRecordQuotaExceededError) {
    throw new CapabilityError('INVALID_INPUT', error.message);
  }
  throw error;
}

export function registerLocalAppRecordCapabilities(
  dispatcher: CapabilityDispatcher,
  getLocalApps: () => LocalAppService,
  onRecordChanged?: (event: {
    extensionId: string;
    appId: string;
    collection: string;
    recordId: string;
    version: number;
    record: SpaceRecord;
  }) => void,
): void {
  const store = new SpaceRecordsStore();

  dispatcher.register(defineReadCapability({
    id: 'xopc.local_apps.records_collections',
    majorVersion: 1,
    effect: 'read',
    description: 'List declared collection schemas and stored collection names for a Space (local app).',
    surfaces: ['agent', 'extension', 'http'],
    scopes: ['workspace.read'],
    input: RecordsCollectionsInputSchema,
    output: RecordsCollectionsOutputSchema,
    execute(input, context) {
      const app = resolveTargetApp(getLocalApps, input, context.localApp?.extensionId);
      const collections = app.workspaceRoot ? readCollectionsFromWorkspace(app.workspaceRoot) : [];
      const storedCollections = store.listCollectionNames(app.extensionId);
      const collectionNames = Array.from(
        new Set([...collections.map((c) => c.name), ...storedCollections]),
      ).sort((a, b) => a.localeCompare(b));
      return {
        appId: app.id,
        extensionId: app.extensionId,
        collections,
        storedCollections,
        collectionNames,
      };
    },
  }));

  dispatcher.register(defineReadCapability({
    id: 'xopc.local_apps.records_list',
    majorVersion: 1,
    effect: 'read',
    description: 'List structured records stored in a Space collection.',
    surfaces: ['agent', 'extension', 'http'],
    scopes: ['workspace.read'],
    input: RecordsListInputSchema,
    output: SpaceRecordsListResponseSchema,
    execute(input, context) {
      const app = resolveTargetApp(getLocalApps, input, context.localApp?.extensionId);
      return store.list(app.extensionId, input.collection, {
        sinceMs: input.sinceMs,
        includeDeleted: input.includeDeleted,
        reviewState: input.reviewState,
        limit: input.limit,
        offset: input.offset,
      });
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.local_apps.records_upsert',
    majorVersion: 1,
    description: 'Create or update a structured record in a Space collection.',
    effect: 'local-write',
    surfaces: ['agent', 'extension', 'http'],
    scopes: ['workspace.write'],
    input: RecordsUpsertInputSchema,
    output: RecordsUpsertOutputSchema,
    execute(input, context) {
      const app = resolveTargetApp(getLocalApps, input, context.localApp?.extensionId);
      const collections = app.workspaceRoot ? readCollectionsFromWorkspace(app.workspaceRoot) : [];
      const schema = collections.find((c) => c.name === input.collection);
      const actor = context.surface === 'agent' ? 'agent' : 'user';
      try {
        const outcome = store.upsert(
          app.extensionId,
          input.collection,
          {
            recordId: input.recordId,
            data: input.data,
            expectedVersion: input.expectedVersion,
            clientMutationId: input.clientMutationId,
            reviewState: input.reviewState,
            sourceOrigin: input.sourceOrigin,
            feedDedupeKey: input.feedDedupeKey,
          },
          actor,
          schema,
        );
        if (!outcome.deduplicated) {
          onRecordChanged?.({
            extensionId: app.extensionId,
            appId: app.id,
            collection: outcome.record.collection,
            recordId: outcome.record.recordId,
            version: outcome.record.version,
            record: outcome.record,
          });
        }
        return outcome;
      } catch (error) {
        rethrowRecordError(error);
      }
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.local_apps.records_delete',
    majorVersion: 1,
    description: 'Soft-delete a structured record in a Space collection.',
    effect: 'local-write',
    surfaces: ['agent', 'extension', 'http'],
    scopes: ['workspace.write'],
    input: RecordsDeleteInputSchema,
    output: RecordsDeleteOutputSchema,
    execute(input, context) {
      const app = resolveTargetApp(getLocalApps, input, context.localApp?.extensionId);
      const actor = context.surface === 'agent' ? 'agent' : 'user';
      try {
        const outcome = store.delete(
          app.extensionId,
          input.collection,
          input.recordId,
          actor,
          {
            expectedVersion: input.expectedVersion,
            clientMutationId: input.clientMutationId,
          },
        );
        if (!outcome.deduplicated && outcome.record) {
          onRecordChanged?.({
            extensionId: app.extensionId,
            appId: app.id,
            collection: outcome.record.collection,
            recordId: outcome.record.recordId,
            version: outcome.record.version,
            record: outcome.record,
          });
        }
        return outcome;
      } catch (error) {
        rethrowRecordError(error);
      }
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.local_apps.records_review',
    majorVersion: 1,
    description: 'Accept or dismiss a pending inbox record in a Space collection.',
    effect: 'local-write',
    surfaces: ['agent', 'extension', 'http'],
    scopes: ['workspace.write'],
    input: RecordsReviewInputSchema,
    output: SpaceRecordReviewResponseSchema,
    execute(input, context) {
      const app = resolveTargetApp(getLocalApps, input, context.localApp?.extensionId);
      try {
        const schema = readCollectionsFromWorkspace(app.workspaceRoot).find((item) => item.name === input.collection);
        const outcome = getLocalApps().records.review(
          app.extensionId,
          input.collection,
          input.recordId,
          {
            decision: input.decision,
            patchData: input.patchData,
            expectedVersion: input.expectedVersion,
            clientMutationId: input.clientMutationId,
          },
          schema,
        );
        if (!outcome.deduplicated) {
          onRecordChanged?.({
            appId: app.id,
            extensionId: app.extensionId,
            collection: outcome.record.collection,
            recordId: outcome.record.recordId,
            version: outcome.record.version,
            record: outcome.record,
          });
        }
        return outcome;
      } catch (error) {
        rethrowRecordError(error);
      }
    },
  }));
}
