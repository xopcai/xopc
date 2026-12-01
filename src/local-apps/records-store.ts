import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  SpaceCollectionNameSchema,
  SpaceCollectionSchema,
  SpaceRecordIdSchema,
  SpaceRecordMutationSchema,
  SpaceRecordUpsertInputSchema,
  type SpaceCollection,
  type SpaceRecord,
  type SpaceRecordActor,
  type SpaceRecordConflict,
  type SpaceRecordMutation,
  type SpaceRecordsListResponse,
  type SpaceRecordsSyncResponse,
  type SpaceRecordUpsertInput,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/index.js';

type RecordRow = {
  extension_id: string;
  collection: string;
  record_id: string;
  data_json: string;
  version: number;
  updated_at_ms: number;
  updated_by: string;
  deleted_at_ms: number | null;
};

type MutationRow = {
  extension_id: string;
  client_mutation_id: string;
  collection: string;
  record_id: string;
  applied_version: number;
  created_at_ms: number;
};

const MAX_RECORDS_PER_QUERY = 500;
const MAX_RECORD_JSON_BYTES = 64 * 1024;

function rowToRecord(row: RecordRow): SpaceRecord {
  return {
    extensionId: row.extension_id,
    collection: row.collection,
    recordId: row.record_id,
    data: JSON.parse(row.data_json) as Record<string, unknown> as SpaceRecord['data'],
    version: row.version,
    updatedAtMs: row.updated_at_ms,
    updatedBy: row.updated_by as SpaceRecordActor,
    deletedAtMs: row.deleted_at_ms,
  };
}

export function readCollectionsFromManifestJson(manifestJson: string): SpaceCollection[] {
  try {
    const parsed = JSON.parse(manifestJson) as { ui?: { collections?: unknown } };
    if (!Array.isArray(parsed.ui?.collections)) return [];
    const result: SpaceCollection[] = [];
    for (const item of parsed.ui.collections) {
      const checked = SpaceCollectionSchema.safeParse(item);
      if (checked.success) result.push(checked.data);
    }
    return result;
  } catch {
    return [];
  }
}

export function readCollectionsFromWorkspace(workspaceRoot: string): SpaceCollection[] {
  const manifestPath = join(workspaceRoot, 'xopc.extension.json');
  if (!existsSync(manifestPath)) return [];
  try {
    return readCollectionsFromManifestJson(readFileSync(manifestPath, 'utf8'));
  } catch {
    return [];
  }
}

function validateRecordData(
  data: Record<string, unknown>,
  collectionSchema?: SpaceCollection,
): void {
  const serialized = JSON.stringify(data);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_RECORD_JSON_BYTES) {
    throw new Error(`Record payload exceeds ${MAX_RECORD_JSON_BYTES} bytes`);
  }
  if (!collectionSchema) return;
  for (const field of collectionSchema.fields) {
    const value = data[field.key];
    if (value === undefined || value === null) {
      if (field.required) throw new Error(`Field '${field.key}' is required in collection '${collectionSchema.name}'`);
      continue;
    }
    switch (field.type) {
      case 'string':
      case 'date':
        if (typeof value !== 'string') throw new Error(`Field '${field.key}' must be a string`);
        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Field '${field.key}' must be a finite number`);
        break;
      case 'boolean':
        if (typeof value !== 'boolean') throw new Error(`Field '${field.key}' must be a boolean`);
        break;
      case 'enum':
        if (typeof value !== 'string' || (field.values && !field.values.includes(value))) {
          throw new Error(`Field '${field.key}' must be one of: ${(field.values ?? []).join(', ')}`);
        }
        break;
      case 'json':
        break;
    }
  }
}

export class SpaceRecordVersionConflictError extends Error {
  readonly serverRecord: SpaceRecord;

  constructor(serverRecord: SpaceRecord) {
    super(`Record '${serverRecord.recordId}' version conflict (server v${serverRecord.version})`);
    this.name = 'SpaceRecordVersionConflictError';
    this.serverRecord = serverRecord;
  }
}

export class SpaceRecordsStore {
  list(
    extensionId: string,
    collection: string,
    options?: { sinceMs?: number; includeDeleted?: boolean; limit?: number },
  ): SpaceRecordsListResponse {
    const safeCollection = SpaceCollectionNameSchema.parse(collection);
    const limit = Math.min(MAX_RECORDS_PER_QUERY, Math.max(1, options?.limit ?? 200));
    const sinceMs = options?.sinceMs;
    const includeDeleted = Boolean(options?.includeDeleted || sinceMs !== undefined);
    const db = getSqliteDatabase();

    let rows: RecordRow[];
    if (sinceMs !== undefined && Number.isFinite(sinceMs)) {
      rows = db.prepare(`
        SELECT extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms
        FROM local_app_records
        WHERE extension_id = ? AND collection = ? AND updated_at_ms >= ?
        ORDER BY updated_at_ms ASC, record_id ASC
        LIMIT ?
      `).all(extensionId, safeCollection, Math.max(0, Math.floor(sinceMs)), limit) as RecordRow[];
    } else if (includeDeleted) {
      rows = db.prepare(`
        SELECT extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms
        FROM local_app_records
        WHERE extension_id = ? AND collection = ?
        ORDER BY updated_at_ms DESC, record_id ASC
        LIMIT ?
      `).all(extensionId, safeCollection, limit) as RecordRow[];
    } else {
      rows = db.prepare(`
        SELECT extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms
        FROM local_app_records
        WHERE extension_id = ? AND collection = ? AND deleted_at_ms IS NULL
        ORDER BY updated_at_ms DESC, record_id ASC
        LIMIT ?
      `).all(extensionId, safeCollection, limit) as RecordRow[];
    }

    const records = rows.map(rowToRecord);
    const cursorMs = records.reduce((max, item) => Math.max(max, item.updatedAtMs), Date.now());
    return { collection: safeCollection, records, cursorMs };
  }

  listCollectionNames(extensionId: string): string[] {
    const db = getSqliteDatabase();
    const rows = db.prepare(`
      SELECT DISTINCT collection
      FROM local_app_records
      WHERE extension_id = ?
      ORDER BY collection ASC
    `).all(extensionId) as Array<{ collection: string }>;
    return rows.map((row) => row.collection);
  }

  get(extensionId: string, collection: string, recordId: string): SpaceRecord | null {
    const safeCollection = SpaceCollectionNameSchema.parse(collection);
    const safeRecordId = SpaceRecordIdSchema.parse(recordId);
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms
      FROM local_app_records
      WHERE extension_id = ? AND collection = ? AND record_id = ?
    `).get(extensionId, safeCollection, safeRecordId) as RecordRow | undefined;
    return row ? rowToRecord(row) : null;
  }

  upsert(
    extensionId: string,
    collection: string,
    rawInput: SpaceRecordUpsertInput,
    updatedBy: SpaceRecordActor,
    collectionSchema?: SpaceCollection,
  ): { record: SpaceRecord; deduplicated: boolean } {
    const safeCollection = SpaceCollectionNameSchema.parse(collection);
    const input = SpaceRecordUpsertInputSchema.parse(rawInput);
    const recordId = input.recordId ?? `rec_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    validateRecordData(input.data, collectionSchema);

    return runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      if (input.clientMutationId) {
        const seen = db.prepare(`
          SELECT extension_id, client_mutation_id, collection, record_id, applied_version, created_at_ms
          FROM local_app_record_mutations
          WHERE extension_id = ? AND client_mutation_id = ?
        `).get(extensionId, input.clientMutationId) as MutationRow | undefined;
        if (seen) {
          const existing = this.get(extensionId, seen.collection, seen.record_id);
          if (existing) return { record: existing, deduplicated: true };
        }
      }

      const existing = this.get(extensionId, safeCollection, recordId);
      if (
        existing &&
        input.expectedVersion !== undefined &&
        input.expectedVersion !== existing.version
      ) {
        throw new SpaceRecordVersionConflictError(existing);
      }

      const now = Date.now();
      const nextVersion = existing ? existing.version + 1 : 1;
      const dataJson = JSON.stringify(input.data);
      db.prepare(`
        INSERT INTO local_app_records (
          extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(extension_id, collection, record_id) DO UPDATE SET
          data_json = excluded.data_json,
          version = excluded.version,
          updated_at_ms = excluded.updated_at_ms,
          updated_by = excluded.updated_by,
          deleted_at_ms = NULL
      `).run(extensionId, safeCollection, recordId, dataJson, nextVersion, now, updatedBy);

      if (input.clientMutationId) {
        db.prepare(`
          INSERT OR IGNORE INTO local_app_record_mutations (
            extension_id, client_mutation_id, collection, record_id, applied_version, created_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(extensionId, input.clientMutationId, safeCollection, recordId, nextVersion, now);
      }

      const saved = this.get(extensionId, safeCollection, recordId)!;
      return { record: saved, deduplicated: false };
    });
  }

  delete(
    extensionId: string,
    collection: string,
    recordId: string,
    updatedBy: SpaceRecordActor,
    options?: { expectedVersion?: number; clientMutationId?: string },
  ): { record: SpaceRecord | null; deduplicated: boolean } {
    const safeCollection = SpaceCollectionNameSchema.parse(collection);
    const safeRecordId = SpaceRecordIdSchema.parse(recordId);

    return runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      if (options?.clientMutationId) {
        const seen = db.prepare(`
          SELECT extension_id, client_mutation_id, collection, record_id, applied_version, created_at_ms
          FROM local_app_record_mutations
          WHERE extension_id = ? AND client_mutation_id = ?
        `).get(extensionId, options.clientMutationId) as MutationRow | undefined;
        if (seen) {
          return { record: this.get(extensionId, seen.collection, seen.record_id), deduplicated: true };
        }
      }

      const existing = this.get(extensionId, safeCollection, safeRecordId);
      if (!existing) return { record: null, deduplicated: false };
      if (
        options?.expectedVersion !== undefined &&
        options.expectedVersion !== existing.version
      ) {
        throw new SpaceRecordVersionConflictError(existing);
      }

      const now = Date.now();
      const nextVersion = existing.version + 1;
      db.prepare(`
        UPDATE local_app_records
        SET version = ?, updated_at_ms = ?, updated_by = ?, deleted_at_ms = ?
        WHERE extension_id = ? AND collection = ? AND record_id = ?
      `).run(nextVersion, now, updatedBy, now, extensionId, safeCollection, safeRecordId);

      if (options?.clientMutationId) {
        db.prepare(`
          INSERT OR IGNORE INTO local_app_record_mutations (
            extension_id, client_mutation_id, collection, record_id, applied_version, created_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(extensionId, options.clientMutationId, safeCollection, safeRecordId, nextVersion, now);
      }

      return { record: this.get(extensionId, safeCollection, safeRecordId), deduplicated: false };
    });
  }

  syncMutations(
    extensionId: string,
    rawMutations: SpaceRecordMutation[],
    updatedBy: SpaceRecordActor,
    collectionsByName?: Map<string, SpaceCollection>,
  ): SpaceRecordsSyncResponse {
    const applied: SpaceRecordsSyncResponse['applied'] = [];
    const conflicts: SpaceRecordConflict[] = [];

    runSqliteWriteTransaction(() => {
      for (const raw of rawMutations) {
        const mutation = SpaceRecordMutationSchema.parse(raw);
        try {
          if (mutation.op === 'upsert') {
            const outcome = this.upsert(
              extensionId,
              mutation.collection,
              {
                recordId: mutation.recordId,
                data: mutation.data,
                expectedVersion: mutation.expectedVersion,
                clientMutationId: mutation.clientMutationId,
              },
              updatedBy,
              collectionsByName?.get(mutation.collection),
            );
            applied.push({
              clientMutationId: mutation.clientMutationId,
              record: outcome.record,
              deduplicated: outcome.deduplicated,
            });
          } else {
            const outcome = this.delete(
              extensionId,
              mutation.collection,
              mutation.recordId,
              updatedBy,
              {
                expectedVersion: mutation.expectedVersion,
                clientMutationId: mutation.clientMutationId,
              },
            );
            if (outcome.record) {
              applied.push({
                clientMutationId: mutation.clientMutationId,
                record: outcome.record,
                deduplicated: outcome.deduplicated,
              });
            }
          }
        } catch (error) {
          if (error instanceof SpaceRecordVersionConflictError) {
            conflicts.push({
              clientMutationId: mutation.clientMutationId,
              collection: mutation.collection,
              recordId: mutation.recordId,
              reason: 'version_conflict',
              serverRecord: error.serverRecord,
              clientData: mutation.op === 'upsert' ? mutation.data : undefined,
              clientOp: mutation.op,
            });
          } else {
            throw error;
          }
        }
      }
    });

    const cursorMs = applied.reduce((max, item) => Math.max(max, item.record.updatedAtMs), Date.now());
    return { applied, conflicts, cursorMs };
  }
}
