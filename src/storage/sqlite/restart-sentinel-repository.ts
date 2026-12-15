import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

export type RestartSentinelReason = 'graceful_restart' | 'update' | 'crash';
export type RestartSentinelStatus = 'pending' | 'resumed' | 'paused_for_review' | 'skipped' | 'expired';

export interface RestartSentinelRecord {
  conversationId: string;
  runId: string;
  inputId?: string;
  transcriptId?: string;
  bootId: string;
  reason: RestartSentinelReason;
  status: RestartSentinelStatus;
  detail?: Record<string, unknown>;
  createdAtMs: number;
  expiresAtMs: number;
  updatedAtMs: number;
}

type SentinelRow = {
  conversation_id: string;
  run_id: string;
  input_id: string | null;
  transcript_id: string | null;
  boot_id: string;
  reason: RestartSentinelReason;
  status: RestartSentinelStatus;
  detail_json: string | null;
  created_at_ms: number;
  expires_at_ms: number;
  updated_at_ms: number;
};

function mapSentinel(row: SentinelRow): RestartSentinelRecord {
  return {
    conversationId: row.conversation_id,
    runId: row.run_id,
    inputId: row.input_id ?? undefined,
    transcriptId: row.transcript_id ?? undefined,
    bootId: row.boot_id,
    reason: row.reason,
    status: row.status,
    detail: row.detail_json ? JSON.parse(row.detail_json) as Record<string, unknown> : undefined,
    createdAtMs: row.created_at_ms,
    expiresAtMs: row.expires_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

export const DEFAULT_RESTART_SENTINEL_TTL_MS = 30 * 60_000;

export function upsertRestartSentinel(input: {
  conversationId: string;
  runId: string;
  inputId?: string;
  transcriptId?: string;
  bootId: string;
  reason: RestartSentinelReason;
  detail?: Record<string, unknown>;
  ttlMs?: number;
  now?: number;
}): RestartSentinelRecord {
  const now = input.now ?? Date.now();
  const expiresAtMs = now + Math.max(1_000, input.ttlMs ?? DEFAULT_RESTART_SENTINEL_TTL_MS);
  return runSqliteWriteTransaction((db) => {
    db.prepare(`INSERT INTO restart_sentinels(
        conversation_id, run_id, input_id, transcript_id, boot_id, reason, status, detail_json,
        created_at_ms, expires_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        run_id = excluded.run_id,
        input_id = excluded.input_id,
        transcript_id = excluded.transcript_id,
        boot_id = excluded.boot_id,
        reason = excluded.reason,
        status = 'pending',
        detail_json = excluded.detail_json,
        created_at_ms = excluded.created_at_ms,
        expires_at_ms = excluded.expires_at_ms,
        updated_at_ms = excluded.updated_at_ms`)
      .run(
        input.conversationId,
        input.runId,
        input.inputId ?? null,
        input.transcriptId ?? null,
        input.bootId,
        input.reason,
        input.detail ? JSON.stringify(input.detail) : null,
        now,
        expiresAtMs,
        now,
      );
    return mapSentinel(
      db.prepare('SELECT * FROM restart_sentinels WHERE conversation_id = ?').get(input.conversationId) as SentinelRow,
    );
  });
}

export function getRestartSentinel(conversationId: string): RestartSentinelRecord | undefined {
  const row = getSqliteDatabase()
    .prepare('SELECT * FROM restart_sentinels WHERE conversation_id = ?')
    .get(conversationId) as SentinelRow | undefined;
  return row ? mapSentinel(row) : undefined;
}

export function listPendingRestartSentinels(): RestartSentinelRecord[] {
  const rows = getSqliteDatabase()
    .prepare(`SELECT * FROM restart_sentinels WHERE status = 'pending' ORDER BY created_at_ms ASC`)
    .all() as SentinelRow[];
  return rows.map(mapSentinel);
}

export function updateRestartSentinelStatus(
  conversationId: string,
  status: RestartSentinelStatus,
  detail?: Record<string, unknown>,
  now = Date.now(),
): boolean {
  return runSqliteWriteTransaction((db) => {
    const existing = db.prepare('SELECT detail_json FROM restart_sentinels WHERE conversation_id = ?')
      .get(conversationId) as { detail_json: string | null } | undefined;
    if (!existing) return false;
    const mergedDetail = detail
      ? { ...(existing.detail_json ? JSON.parse(existing.detail_json) as Record<string, unknown> : {}), ...detail }
      : (existing.detail_json ? JSON.parse(existing.detail_json) as Record<string, unknown> : undefined);
    const result = db.prepare(`UPDATE restart_sentinels SET status = ?, detail_json = ?, updated_at_ms = ?
      WHERE conversation_id = ?`)
      .run(status, mergedDetail ? JSON.stringify(mergedDetail) : null, now, conversationId);
    return Number(result.changes) > 0;
  });
}

export function deleteRestartSentinel(conversationId: string): boolean {
  return runSqliteWriteTransaction((db) => {
    const result = db.prepare('DELETE FROM restart_sentinels WHERE conversation_id = ?').run(conversationId);
    return Number(result.changes) > 0;
  });
}
