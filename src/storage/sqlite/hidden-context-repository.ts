import { randomUUID } from 'node:crypto';

import type { HiddenContextItem, HiddenContextSourceKind } from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

export interface InsertHiddenContextInput {
  id?: string;
  conversationId: string;
  transcriptId: string;
  sourceSurfaceId?: string | null;
  sourceKind: HiddenContextSourceKind;
  summaryText: string;
  payload?: Record<string, unknown> | null;
  now?: number;
}

type HiddenContextRow = {
  id: string;
  conversation_id: string;
  transcript_id: string;
  source_surface_id: string | null;
  source_kind: HiddenContextSourceKind;
  summary_text: string;
  payload_json: string | null;
  consumed_by_run_id: string | null;
  created_at_ms: number;
};

function fromRow(row: HiddenContextRow): HiddenContextItem {
  let payload: HiddenContextItem['payload'] = null;
  if (row.payload_json) {
    try {
      const parsed = JSON.parse(row.payload_json) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as HiddenContextItem['payload'];
      }
    } catch {
      payload = null;
    }
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    transcriptId: row.transcript_id,
    sourceSurfaceId: row.source_surface_id,
    sourceKind: row.source_kind,
    summaryText: row.summary_text,
    payload,
    consumedByRunId: row.consumed_by_run_id,
    createdAt: row.created_at_ms,
  };
}

const SELECT_COLUMNS = `
  id, conversation_id, transcript_id, source_surface_id, source_kind,
  summary_text, payload_json, consumed_by_run_id, created_at_ms
`;

export function insertHiddenContext(input: InsertHiddenContextInput): HiddenContextItem {
  const id = input.id?.trim() || `hc_${randomUUID()}`;
  const now = input.now ?? Date.now();
  const summaryText = input.summaryText.trim();
  if (!summaryText) {
    throw new Error('Hidden context summaryText must not be empty');
  }

  runSqliteWriteTransaction((db) => {
    db.prepare(
      `INSERT INTO conversation_hidden_contexts (
        id, conversation_id, transcript_id, source_surface_id, source_kind,
        summary_text, payload_json, consumed_by_run_id, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).run(
      id,
      input.conversationId,
      input.transcriptId,
      input.sourceSurfaceId ?? null,
      input.sourceKind,
      summaryText,
      input.payload ? JSON.stringify(input.payload) : null,
      now,
    );
  });

  const row = getSqliteDatabase()
    .prepare(`SELECT ${SELECT_COLUMNS} FROM conversation_hidden_contexts WHERE id = ?`)
    .get(id) as HiddenContextRow;
  return fromRow(row);
}

export function listPendingHiddenContexts(
  conversationId: string,
  transcriptId: string,
  limit = 20,
): HiddenContextItem[] {
  const rows = getSqliteDatabase()
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM conversation_hidden_contexts
       WHERE conversation_id = ? AND transcript_id = ? AND consumed_by_run_id IS NULL
       ORDER BY created_at_ms ASC
       LIMIT ?`,
    )
    .all(conversationId, transcriptId, Math.max(1, Math.min(limit, 100))) as HiddenContextRow[];
  return rows.map(fromRow);
}

export function listHiddenContextsForTranscript(
  conversationId: string,
  transcriptId: string,
  limit = 100,
): HiddenContextItem[] {
  const rows = getSqliteDatabase()
    .prepare(
      `SELECT ${SELECT_COLUMNS}
       FROM conversation_hidden_contexts
       WHERE conversation_id = ? AND transcript_id = ?
       ORDER BY created_at_ms ASC
       LIMIT ?`,
    )
    .all(conversationId, transcriptId, Math.max(1, Math.min(limit, 500))) as HiddenContextRow[];
  return rows.map(fromRow);
}

export function markHiddenContextsConsumed(ids: readonly string[], runId: string): number {
  const uniqueIds = [...new Set(ids.filter(id => id.trim().length > 0))];
  if (uniqueIds.length === 0) return 0;

  return runSqliteWriteTransaction((db) => {
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const result = db
      .prepare(
        `UPDATE conversation_hidden_contexts
         SET consumed_by_run_id = ?
         WHERE id IN (${placeholders}) AND consumed_by_run_id IS NULL`,
      )
      .run(runId, ...uniqueIds);
    return Number(result.changes);
  });
}

/**
 * Format pending UI interaction hidden contexts into a compact, deterministic block
 * for LLM prompt injection without surfacing raw JSON into visible chat bubbles.
 */
export function formatHiddenContextsForPrompt(items: readonly HiddenContextItem[]): string | null {
  if (items.length === 0) return null;
  const lines = items.map((item) => {
    const surfaceTag = item.sourceSurfaceId ? ` [${item.sourceKind}:${item.sourceSurfaceId}]` : ` [${item.sourceKind}]`;
    return `- ${item.summaryText}${surfaceTag}`;
  });
  return [
    '[UI interaction context — recorded from user actions in interactive panels; do not echo raw tags]',
    ...lines,
  ].join('\n');
}
