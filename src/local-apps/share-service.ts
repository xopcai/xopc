import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
  SpacePublicShareContributeRequestSchema,
  SpaceShareCreateRequestSchema,
  type SpacePublicShareContributeRequest,
  type SpacePublicShareContributeResponse,
  type SpacePublicShareViewResponse,
  type SpaceRecord,
  type SpaceShareCreateRequest,
  type SpaceShareCreateResponse,
  type SpaceShareListResponse,
  type SpaceShareRecord,
} from '@xopcai/gateway-contract';

import { CapabilityError } from '../capabilities/runtime/errors.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/index.js';
import { readCollectionsFromWorkspace, type SpaceRecordsStore } from './records-store.js';
import type { LocalApp } from './types.js';

type ShareRow = {
  id: string;
  app_id: string;
  extension_id: string;
  token_hash: string;
  mode: SpaceShareRecord['mode'];
  title: string;
  allowed_collections_json: string;
  field_redactions_json: string;
  contribute_mode: SpaceShareRecord['contributeMode'];
  expires_at_ms: number | null;
  revoked_at_ms: number | null;
  created_at_ms: number;
  updated_at_ms: number;
};

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function parseRedactions(raw: string): Record<string, string[]> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) out[k] = v.filter((item): item is string => typeof item === 'string');
    }
    return out;
  } catch {
    return {};
  }
}

function rowToShare(row: ShareRow): SpaceShareRecord {
  return {
    id: row.id,
    appId: row.app_id,
    extensionId: row.extension_id,
    mode: row.mode,
    title: row.title,
    allowedCollections: parseStringArray(row.allowed_collections_json),
    fieldRedactions: parseRedactions(row.field_redactions_json),
    contributeMode: row.contribute_mode,
    expiresAtMs: row.expires_at_ms,
    revokedAtMs: row.revoked_at_ms,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function redactRecordData(
  data: Record<string, unknown>,
  redactedFields: readonly string[],
): Record<string, unknown> {
  if (!redactedFields.length) return { ...data };
  const hidden = new Set(redactedFields);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!hidden.has(key)) out[key] = value;
  }
  return out;
}

export interface SpaceShareServiceDeps {
  records: SpaceRecordsStore;
  getAppById: (appId: string) => LocalApp | null;
  emit?: (event: string, payload: unknown) => void;
}

export class SpaceShareService {
  constructor(private readonly deps: SpaceShareServiceDeps) {}

  createShare(
    app: Pick<LocalApp, 'id' | 'extensionId' | 'name'>,
    rawInput: SpaceShareCreateRequest,
  ): SpaceShareCreateResponse {
    const input = SpaceShareCreateRequestSchema.parse(rawInput);
    const id = `sh_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const token = randomBytes(24).toString('base64url');
    const tokenHash = hashToken(token);
    const now = Date.now();
    const expiresAtMs = input.expiresInHours ? now + input.expiresInHours * 3_600_000 : null;
    const title = (input.title ?? `${app.name} 分享`).slice(0, 80);

    const share = runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      db.prepare(`
        INSERT INTO local_app_shares (
          id, app_id, extension_id, token_hash, mode, title,
          allowed_collections_json, field_redactions_json, contribute_mode,
          expires_at_ms, revoked_at_ms, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `).run(
        id,
        app.id,
        app.extensionId,
        tokenHash,
        input.mode,
        title,
        JSON.stringify(input.allowedCollections),
        JSON.stringify(input.fieldRedactions),
        input.contributeMode,
        expiresAtMs,
        now,
        now,
      );
      const row = db.prepare(`SELECT * FROM local_app_shares WHERE id = ?`).get(id) as ShareRow;
      return rowToShare(row);
    });

    return {
      share,
      token,
      publicApiPath: `/api/public/space-shares/${encodeURIComponent(token)}`,
    };
  }

  listShares(appId: string): SpaceShareListResponse {
    const db = getSqliteDatabase();
    const rows = db.prepare(`
      SELECT *
      FROM local_app_shares
      WHERE app_id = ?
      ORDER BY created_at_ms DESC
    `).all(appId) as ShareRow[];
    return {
      appId,
      shares: rows.map(rowToShare),
    };
  }

  revokeShare(appId: string, shareId: string): { revoked: boolean } {
    return runSqliteWriteTransaction(() => {
      const db = getSqliteDatabase();
      const now = Date.now();
      const result = db.prepare(`
        UPDATE local_app_shares
        SET revoked_at_ms = ?, updated_at_ms = ?
        WHERE app_id = ? AND id = ? AND revoked_at_ms IS NULL
      `).run(now, now, appId, shareId);
      return { revoked: Number(result.changes ?? 0) > 0 };
    });
  }

  private resolveActiveShareByToken(token: string): ShareRow {
    if (!token || token.length < 16) {
      throw new CapabilityError('NOT_FOUND', 'Share link not found');
    }
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT *
      FROM local_app_shares
      WHERE token_hash = ?
    `).get(hashToken(token)) as ShareRow | undefined;

    if (!row || row.revoked_at_ms !== null) {
      throw new CapabilityError('NOT_FOUND', 'Share link is invalid or has been revoked');
    }
    if (row.expires_at_ms !== null && row.expires_at_ms <= Date.now()) {
      throw new CapabilityError('FORBIDDEN', 'Share link has expired');
    }
    return row;
  }

  readPublicShare(token: string): SpacePublicShareViewResponse {
    const row = this.resolveActiveShareByToken(token);
    const share = rowToShare(row);

    const collections = share.allowedCollections.map((name) => {
      const listed = this.deps.records.list(share.extensionId, name, {
        reviewState: 'accepted',
        limit: 200,
      });
      const redactions = share.fieldRedactions[name] ?? [];
      return {
        name,
        records: listed.records.map((rec) => ({
          recordId: rec.recordId,
          data: redactRecordData(rec.data, redactions) as SpaceRecord['data'],
          updatedAtMs: rec.updatedAtMs,
        })),
      };
    });

    return {
      shareId: share.id,
      title: share.title,
      mode: share.mode,
      contributeMode: share.contributeMode,
      collections,
      expiresAtMs: share.expiresAtMs,
    };
  }

  submitGuestContribution(
    token: string,
    rawInput: SpacePublicShareContributeRequest,
  ): SpacePublicShareContributeResponse {
    const row = this.resolveActiveShareByToken(token);
    const share = rowToShare(row);

    if (share.mode !== 'scoped_contribute') {
      throw new CapabilityError('FORBIDDEN', 'This share link is read-only');
    }

    const input = SpacePublicShareContributeRequestSchema.parse(rawInput);
    if (!share.allowedCollections.includes(input.collection)) {
      throw new CapabilityError('FORBIDDEN', `Collection '${input.collection}' is not open for contributions`);
    }

    const app = this.deps.getAppById(share.appId);
    const schema = app?.workspaceRoot
      ? readCollectionsFromWorkspace(app.workspaceRoot).find((c) => c.name === input.collection)
      : undefined;

    // Guest contributions ALWAYS create a new record ID (never overwrite or delete owner records).
    const reviewState = share.contributeMode === 'direct' ? 'accepted' : 'pending';
    const now = Date.now();
    const outcome = this.deps.records.upsert(
      share.extensionId,
      input.collection,
      {
        data: input.data as SpaceRecord['data'],
        reviewState,
        sourceOrigin: {
          sourceKind: 'guest_share',
          externalId: share.id,
          guestName: input.guestName,
          title: `Shared by ${input.guestName}`,
          capturedAtMs: now,
        },
      },
      'user',
      schema,
    );

    const pendingInboxCount = this.deps.records.countPendingInbox(share.extensionId, input.collection);
    this.deps.emit?.('local_app.records.delta', {
      appId: share.appId,
      extensionId: share.extensionId,
      collection: input.collection,
      recordId: outcome.record.recordId,
      version: outcome.record.version,
      reviewState,
      pendingInboxCount,
      record: outcome.record,
    });

    return {
      recordId: outcome.record.recordId,
      collection: input.collection,
      reviewState,
    };
  }
}
