import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  SpaceCollectionNameSchema,
  SpaceCollectionSchema,
  SpaceRecordIdSchema,
  SpaceRecordMutationSchema,
  SpaceRecordReviewInputSchema,
  SpaceRecordSourceOriginSchema,
  SpaceRecordUpsertInputSchema,
  type SpaceCollection,
  type SpaceRecord,
  type SpaceRecordActor,
  type SpaceRecordConflict,
  type SpaceRecordMutation,
  type SpaceRecordReviewInput,
  type SpaceRecordReviewState,
  type SpaceRecordSourceOrigin,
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
  review_state?: string | null;
  source_origin_json?: string | null;
  feed_dedupe_key?: string | null;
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
export const MAX_RECORDS_PER_APP = 5000;
export const MAX_TOTAL_RECORD_BYTES_PER_APP = 20 * 1024 * 1024;

const RECORD_SELECT_COLUMNS =
  'extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms, review_state, source_origin_json, feed_dedupe_key';

function parseSourceOrigin(raw: string | null | undefined): SpaceRecordSourceOrigin | null {
  if (!raw) return null;
  try {
    const parsed = SpaceRecordSourceOriginSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function normalizeReviewState(raw: string | null | undefined): SpaceRecordReviewState {
  if (raw === 'pending' || raw === 'dismissed' || raw === 'accepted') return raw;
  return 'accepted';
}

function rowToRecord(row: RecordRow): SpaceRecord {
  const reviewState = normalizeReviewState(row.review_state);
  const sourceOrigin = parseSourceOrigin(row.source_origin_json);
  return {
    extensionId: row.extension_id,
    collection: row.collection,
    recordId: row.record_id,
    data: JSON.parse(row.data_json) as Record<string, unknown> as SpaceRecord['data'],
    version: row.version,
    updatedAtMs: row.updated_at_ms,
    updatedBy: row.updated_by as SpaceRecordActor,
    deletedAtMs: row.deleted_at_ms,
    ...(reviewState !== 'accepted' ? { reviewState } : { reviewState: 'accepted' }),
    ...(sourceOrigin ? { sourceOrigin } : {}),
    ...(row.feed_dedupe_key ? { feedDedupeKey: row.feed_dedupe_key } : {}),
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

export class SpaceRecordQuotaExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpaceRecordQuotaExceededError';
  }
}

export interface SpaceRecordQuotaLimits {
  maxRecordsPerApp?: number;
  maxTotalBytesPerApp?: number;
}

export class SpaceRecordsStore {
  private readonly maxRecordsPerApp: number;
  private readonly maxTotalBytesPerApp: number;

  constructor(limits?: SpaceRecordQuotaLimits) {
    this.maxRecordsPerApp = limits?.maxRecordsPerApp ?? MAX_RECORDS_PER_APP;
    this.maxTotalBytesPerApp = limits?.maxTotalBytesPerApp ?? MAX_TOTAL_RECORD_BYTES_PER_APP;
  }

  list(
    extensionId: string,
    collection: string,
    options?: {
      sinceMs?: number;
      includeDeleted?: boolean;
      reviewState?: SpaceRecordReviewState | 'all';
      limit?: number;
      offset?: number;
    },
  ): SpaceRecordsListResponse {
    const safeCollection = SpaceCollectionNameSchema.parse(collection);
    const limit = Math.min(MAX_RECORDS_PER_QUERY, Math.max(1, options?.limit ?? 200));
    const offset = Math.max(0, Math.floor(options?.offset ?? 0));
    const sinceMs = options?.sinceMs;
    const includeDeleted = Boolean(options?.includeDeleted || sinceMs !== undefined);
    const reviewFilter: SpaceRecordReviewState | 'all' =
      options?.reviewState ?? (sinceMs !== undefined ? 'all' : 'accepted');
    const db = getSqliteDatabase();

    const whereClauses = ['extension_id = ?', 'collection = ?'];
    const params: Array<string | number> = [extensionId, safeCollection];
    let orderBy = 'updated_at_ms DESC, record_id ASC';

    if (sinceMs !== undefined && Number.isFinite(sinceMs)) {
      whereClauses.push('updated_at_ms >= ?');
      params.push(Math.max(0, Math.floor(sinceMs)));
      orderBy = 'updated_at_ms ASC, record_id ASC';
    } else if (!includeDeleted) {
      whereClauses.push('deleted_at_ms IS NULL');
    }

    if (reviewFilter !== 'all') {
      whereClauses.push('review_state = ?');
      params.push(reviewFilter);
    }

    const whereSql = whereClauses.join(' AND ');
    const totalRow = db.prepare(`
      SELECT COUNT(*) AS total
      FROM local_app_records
      WHERE ${whereSql}
    `).get(...params) as { total: number };
    const rows = db.prepare(`
      SELECT ${RECORD_SELECT_COLUMNS}
      FROM local_app_records
      WHERE ${whereSql}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as RecordRow[];

    const pendingInboxCount = this.countPendingInbox(extensionId, safeCollection);
    const total = Number(totalRow?.total ?? 0);
    const records = rows.map(rowToRecord);
    const cursorMs = records.reduce((max, item) => Math.max(max, item.updatedAtMs), Date.now());
    const hasMore = offset + records.length < total;
    return {
      collection: safeCollection,
      records,
      cursorMs,
      total,
      pendingInboxCount,
      hasMore,
      nextOffset: hasMore ? offset + records.length : null,
    };
  }

  countPendingInbox(extensionId: string, collection?: string): number {
    const db = getSqliteDatabase();
    if (collection) {
      const safeCollection = SpaceCollectionNameSchema.parse(collection);
      const row = db.prepare(`
        SELECT COUNT(*) AS cnt
        FROM local_app_records
        WHERE extension_id = ? AND collection = ? AND deleted_at_ms IS NULL AND review_state = 'pending'
      `).get(extensionId, safeCollection) as { cnt: number };
      return Number(row?.cnt ?? 0);
    }
    const row = db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM local_app_records
      WHERE extension_id = ? AND deleted_at_ms IS NULL AND review_state = 'pending'
    `).get(extensionId) as { cnt: number };
    return Number(row?.cnt ?? 0);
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
      SELECT ${RECORD_SELECT_COLUMNS}
      FROM local_app_records
      WHERE extension_id = ? AND collection = ? AND record_id = ?
    `).get(extensionId, safeCollection, safeRecordId) as RecordRow | undefined;
    return row ? rowToRecord(row) : null;
  }

  findByFeedDedupeKey(extensionId: string, collection: string, feedDedupeKey: string): SpaceRecord | null {
    const safeCollection = SpaceCollectionNameSchema.parse(collection);
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT ${RECORD_SELECT_COLUMNS}
      FROM local_app_records
      WHERE extension_id = ? AND collection = ? AND feed_dedupe_key = ?
    `).get(extensionId, safeCollection, feedDedupeKey) as RecordRow | undefined;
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

      if (input.feedDedupeKey) {
        const deduped = this.findByFeedDedupeKey(extensionId, safeCollection, input.feedDedupeKey);
        if (deduped) {
          return { record: deduped, deduplicated: true };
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
      const nextReviewState: SpaceRecordReviewState = input.reviewState ?? existing?.reviewState ?? 'accepted';
      const sourceOriginJson = input.sourceOrigin
        ? JSON.stringify(input.sourceOrigin)
        : existing?.sourceOrigin
          ? JSON.stringify(existing.sourceOrigin)
          : null;
      const feedDedupeKey = input.feedDedupeKey ?? existing?.feedDedupeKey ?? null;
      const nextBytes = Buffer.byteLength(dataJson, 'utf8');
      const stats = db.prepare(`
        SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH(CAST(data_json AS BLOB))), 0) AS totalBytes
        FROM local_app_records
        WHERE extension_id = ? AND deleted_at_ms IS NULL
      `).get(extensionId) as { count: number; totalBytes: number };
      const existingIsActive = Boolean(existing && existing.deletedAtMs === null);
      const existingBytes = existingIsActive ? Buffer.byteLength(JSON.stringify(existing!.data), 'utf8') : 0;
      const nextActiveCount = Number(stats?.count ?? 0) + (existingIsActive ? 0 : 1);
      const nextTotalBytes = Number(stats?.totalBytes ?? 0) - existingBytes + nextBytes;
      if (nextActiveCount > this.maxRecordsPerApp) {
        throw new SpaceRecordQuotaExceededError(
          `App record quota exceeded (max ${this.maxRecordsPerApp} active records)`,
        );
      }
      if (nextTotalBytes > this.maxTotalBytesPerApp) {
        throw new SpaceRecordQuotaExceededError(
          `App storage quota exceeded (max ${Math.round(this.maxTotalBytesPerApp / (1024 * 1024))} MB)`,
        );
      }
      db.prepare(`
        INSERT INTO local_app_records (
          extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms,
          review_state, source_origin_json, feed_dedupe_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
        ON CONFLICT(extension_id, collection, record_id) DO UPDATE SET
          data_json = excluded.data_json,
          version = excluded.version,
          updated_at_ms = excluded.updated_at_ms,
          updated_by = excluded.updated_by,
          deleted_at_ms = NULL,
          review_state = excluded.review_state,
          source_origin_json = COALESCE(excluded.source_origin_json, local_app_records.source_origin_json),
          feed_dedupe_key = COALESCE(excluded.feed_dedupe_key, local_app_records.feed_dedupe_key)
      `).run(
        extensionId,
        safeCollection,
        recordId,
        dataJson,
        nextVersion,
        now,
        updatedBy,
        nextReviewState,
        sourceOriginJson,
        feedDedupeKey,
      );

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

  review(
    extensionId: string,
    collection: string,
    recordId: string,
    rawInput: SpaceRecordReviewInput,
    collectionSchema?: SpaceCollection,
  ): { record: SpaceRecord; deduplicated: boolean; pendingInboxCount: number } {
    const safeCollection = SpaceCollectionNameSchema.parse(collection);
    const safeRecordId = SpaceRecordIdSchema.parse(recordId);
    const input = SpaceRecordReviewInputSchema.parse(rawInput);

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
          if (existing) {
            return {
              record: existing,
              deduplicated: true,
              pendingInboxCount: this.countPendingInbox(extensionId, safeCollection),
            };
          }
        }
      }

      const existing = this.get(extensionId, safeCollection, safeRecordId);
      if (!existing || existing.deletedAtMs !== null) {
        throw new Error(`Record '${safeRecordId}' not found in collection '${safeCollection}'`);
      }
      if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
        throw new SpaceRecordVersionConflictError(existing);
      }

      const nextData = input.patchData
        ? ({ ...existing.data, ...input.patchData } as SpaceRecord['data'])
        : existing.data;
      validateRecordData(nextData, collectionSchema);

      const nextReviewState: SpaceRecordReviewState = input.decision === 'accept' ? 'accepted' : 'dismissed';
      const now = Date.now();
      const nextVersion = existing.version + 1;
      db.prepare(`
        UPDATE local_app_records
        SET data_json = ?, version = ?, updated_at_ms = ?, updated_by = 'user', review_state = ?
        WHERE extension_id = ? AND collection = ? AND record_id = ?
      `).run(
        JSON.stringify(nextData),
        nextVersion,
        now,
        nextReviewState,
        extensionId,
        safeCollection,
        safeRecordId,
      );

      if (input.clientMutationId) {
        db.prepare(`
          INSERT OR IGNORE INTO local_app_record_mutations (
            extension_id, client_mutation_id, collection, record_id, applied_version, created_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(extensionId, input.clientMutationId, safeCollection, safeRecordId, nextVersion, now);
      }

      const saved = this.get(extensionId, safeCollection, safeRecordId)!;
      return {
        record: saved,
        deduplicated: false,
        pendingInboxCount: this.countPendingInbox(extensionId, safeCollection),
      };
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

  seedRecords(
    extensionId: string,
    seedByCollection: Record<string, Array<Record<string, unknown>>>,
    collectionsByName?: Map<string, SpaceCollection>,
  ): { insertedCount: number; insertedByCollection: Map<string, SpaceRecord[]> } {
    const insertedByCollection = new Map<string, SpaceRecord[]>();
    let insertedCount = 0;

    runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      for (const [rawCollection, rows] of Object.entries(seedByCollection)) {
        const parsedCollection = SpaceCollectionNameSchema.safeParse(rawCollection);
        if (!parsedCollection.success || !Array.isArray(rows) || rows.length === 0) continue;
        const collection = parsedCollection.data;

        // Skip seeding if this collection already contains any live records.
        const existingCount = (db.prepare(`
          SELECT COUNT(*) AS cnt
          FROM local_app_records
          WHERE extension_id = ? AND collection = ? AND deleted_at_ms IS NULL
        `).get(extensionId, collection) as { cnt: number }).cnt;
        if (existingCount > 0) continue;

        const schema = collectionsByName?.get(collection);
        const inserted: SpaceRecord[] = [];
        const limited = rows.slice(0, 6);
        for (let idx = 0; idx < limited.length; idx += 1) {
          const item = limited[idx];
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          const recordId = `seed-${collection}-${idx + 1}`;
          try {
            const outcome = this.upsert(
              extensionId,
              collection,
              {
                recordId,
                data: item as SpaceRecord['data'],
              },
              'agent',
              schema,
            );
            inserted.push(outcome.record);
            insertedCount += 1;
          } catch {
            // Skip malformed starter rows rather than blocking app publication.
          }
        }
        if (inserted.length > 0) {
          insertedByCollection.set(collection, inserted);
        }
      }
    });

    return { insertedCount, insertedByCollection };
  }

  countSeedRecords(extensionId: string): number {
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM local_app_records
      WHERE extension_id = ?
        AND record_id LIKE 'seed-%'
        AND deleted_at_ms IS NULL
    `).get(extensionId) as { cnt: number } | undefined;
    return row?.cnt ?? 0;
  }

  clearSeedRecords(extensionId: string): { clearedCount: number; clearedByCollection: Map<string, SpaceRecord[]> } {
    const clearedByCollection = new Map<string, SpaceRecord[]>();
    let clearedCount = 0;

    runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      const rows = db.prepare(`
        SELECT extension_id, collection, record_id, data_json, version, updated_at_ms, updated_by, deleted_at_ms
        FROM local_app_records
        WHERE extension_id = ?
          AND record_id LIKE 'seed-%'
          AND deleted_at_ms IS NULL
      `).all(extensionId) as RecordRow[];

      const now = Date.now();
      for (const row of rows) {
        const nextVersion = row.version + 1;
        db.prepare(`
          UPDATE local_app_records
          SET version = ?, updated_at_ms = ?, updated_by = 'user', deleted_at_ms = ?
          WHERE extension_id = ? AND collection = ? AND record_id = ?
        `).run(nextVersion, now, now, extensionId, row.collection, row.record_id);

        const updated = this.get(extensionId, row.collection, row.record_id);
        if (updated) {
          const list = clearedByCollection.get(row.collection) ?? [];
          list.push(updated);
          clearedByCollection.set(row.collection, list);
          clearedCount += 1;
        }
      }
    });

    return { clearedCount, clearedByCollection };
  }
}
