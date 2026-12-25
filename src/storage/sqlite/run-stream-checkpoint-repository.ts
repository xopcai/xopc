import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

export interface RunStreamCheckpoint {
  runId: string;
  conversationId: string;
  transcriptId?: string;
  lastSeq: number;
  snapshot: Record<string, unknown>;
  updatedAtMs: number;
}

type CheckpointRow = {
  run_id: string;
  conversation_id: string;
  transcript_id: string | null;
  last_seq: number;
  snapshot_json: string;
  updated_at_ms: number;
};

function mapCheckpoint(row: CheckpointRow): RunStreamCheckpoint {
  return {
    runId: row.run_id,
    conversationId: row.conversation_id,
    transcriptId: row.transcript_id ?? undefined,
    lastSeq: row.last_seq,
    snapshot: JSON.parse(row.snapshot_json) as Record<string, unknown>,
    updatedAtMs: row.updated_at_ms,
  };
}

export function upsertRunStreamCheckpoint(input: {
  runId: string;
  conversationId: string;
  transcriptId?: string;
  lastSeq: number;
  snapshot: Record<string, unknown>;
  now?: number;
}): void {
  const now = input.now ?? Date.now();
  runSqliteWriteTransaction((db) => {
    db.prepare(`INSERT INTO run_stream_checkpoints(
        run_id, conversation_id, transcript_id, last_seq, snapshot_json, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET
        last_seq = excluded.last_seq,
        snapshot_json = excluded.snapshot_json,
        updated_at_ms = excluded.updated_at_ms`)
      .run(
        input.runId,
        input.conversationId,
        input.transcriptId ?? null,
        input.lastSeq,
        JSON.stringify(input.snapshot),
        now,
      );
  });
}

export function getRunStreamCheckpoint(runId: string): RunStreamCheckpoint | undefined {
  const row = getSqliteDatabase()
    .prepare('SELECT * FROM run_stream_checkpoints WHERE run_id = ?')
    .get(runId) as CheckpointRow | undefined;
  return row ? mapCheckpoint(row) : undefined;
}

export function getLatestRunStreamCheckpointForConversation(conversationId: string): RunStreamCheckpoint | undefined {
  const row = getSqliteDatabase()
    .prepare('SELECT * FROM run_stream_checkpoints WHERE conversation_id = ? ORDER BY updated_at_ms DESC LIMIT 1')
    .get(conversationId) as CheckpointRow | undefined;
  return row ? mapCheckpoint(row) : undefined;
}

export function deleteRunStreamCheckpoint(runId: string): void {
  runSqliteWriteTransaction((db) => {
    db.prepare('DELETE FROM run_stream_checkpoints WHERE run_id = ?').run(runId);
  });
}

export function pruneRunStreamCheckpoints(olderThanMs: number): number {
  return runSqliteWriteTransaction((db) => {
    const res = db.prepare('DELETE FROM run_stream_checkpoints WHERE updated_at_ms < ?').run(olderThanMs);
    return Number(res.changes);
  });
}
