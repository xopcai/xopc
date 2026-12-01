import { z } from 'zod';

import {
  SpaceCollectionNameSchema,
  SpaceRecordIdSchema,
  SpaceRecordSchema,
  SpaceRecordsListResponseSchema,
} from '@xopcai/gateway-contract';

import {
  CapabilityError,
  defineAtomicCapability,
  defineReadCapability,
  type CapabilityDispatcher,
} from '../../capabilities/runtime/dispatcher.js';
import { readCollectionsFromWorkspace, SpaceRecordsStore } from '../records-store.js';
import type { LocalAppService } from '../service.js';

const RecordsListInputSchema = z.strictObject({
  appId: z.string().min(1).optional(),
  extensionId: z.string().min(1).optional(),
  collection: SpaceCollectionNameSchema,
  sinceMs: z.number().int().nonnegative().optional(),
  includeDeleted: z.boolean().optional(),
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
      ? service.get(input.appId)
      : null;
  if (!app) {
    throw new CapabilityError('NOT_FOUND', 'Space (local app) not found');
  }
  return app;
}

export function registerLocalAppRecordCapabilities(
  dispatcher: CapabilityDispatcher,
  getLocalApps: () => LocalAppService,
  onRecordChanged?: (event: { extensionId: string; appId: string; collection: string; recordId: string; version: number }) => void,
): void {
  const store = new SpaceRecordsStore();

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
      const collections = readCollectionsFromWorkspace(app.workspaceRoot);
      const schema = collections.find((c) => c.name === input.collection);
      const actor = context.surface === 'agent' ? 'agent' : 'user';
      const outcome = store.upsert(
        app.extensionId,
        input.collection,
        {
          recordId: input.recordId,
          data: input.data,
          expectedVersion: input.expectedVersion,
          clientMutationId: input.clientMutationId,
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
        });
      }
      return outcome;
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
        });
      }
      return outcome;
    },
  }));
}
