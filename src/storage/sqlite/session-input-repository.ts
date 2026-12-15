import { readSessionInputControl } from './session-input-control-repository.js';
import { readCurrentTranscriptId } from './session-instance-repository.js';
import { extractFtsContent } from './row-mappers.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';
import { getGatewayBootId } from '../../infra/gateway-boot-id.js';
import { turnOriginSchema, type TurnOrigin } from '@xopcai/endpoint-tools-protocol';
import type { SessionPreparationView } from '@xopcai/gateway-contract';

import type { AgentSourceContext, SourceContextRefSummary } from '../../agent/source-context/types.js';
import type { TranscriptStoredRow } from '../../session/session-context-for-llm.js';

export type SessionInputDelivery = 'next' | 'steer';
export type SessionInputStatus =
  | 'queued' | 'running' | 'injecting'
  | 'completed' | 'cancelled' | 'failed' | 'interrupted' | 'suspended';

export type SessionInputPayload =
  | { waitId: string; objectiveRevision: number; resolution: 'continued' | 'skipped'; connectionAction?: never; connectionBarrier?: never }
  | { waitId: string; objectiveRevision: number; resolution: 'answered' | 'agent_decide' | 'cancelled'; connectionAction?: never; connectionBarrier?: never }
  | { waitId: string; objectiveRevision: number; connectionAction: 'continue' | 'cancel'; resolution?: never; connectionBarrier?: never }
  | { waitId: string; objectiveRevision: number; connectionBarrier: true; connectionAction?: never; resolution?: never };

export type SessionInputRestartContinuation = {
  restartContinuation: true;
  previousRunId: string;
  reason: 'graceful_restart' | 'update' | 'crash' | 'user_recovery';
  recoveryNote?: string;
};

export type SessionInput = {
  id: string;
  conversationId: string;
  clientMessageId: string;
  expectedTranscriptId?: string;
  interruptRequested?: boolean;
  requestedDelivery: SessionInputDelivery;
  effectiveDelivery: SessionInputDelivery;
  status: SessionInputStatus;
  content: string;
  taskRunId?: string;
  kind: 'message' | 'connection_resume' | 'clarification_resume' | 'secret_resume';
  payload?: SessionInputPayload;
  restartContinuation?: SessionInputRestartContinuation;
  attachments?: unknown[];
  contextRefs?: SourceContextRefSummary[];
  contextSnapshots?: AgentSourceContext[];
  thinking?: string;
  origin: TurnOrigin;
  position: number;
  targetRunId?: string;
  runId?: string;
  version: number;
  error?: string;
  createdAtMs: number;
  updatedAtMs: number;
};

export type SessionInputState = {
  control: ReturnType<typeof readSessionInputControl>;
  preparation?: SessionPreparationView;
  conversationId: string;
  revision: number;
  activeRunId?: string;
  activeInputId?: string;
  inputs: SessionInput[];
};

type InputRow = {
  id: string; conversation_id: string; client_message_id: string; expected_transcript_id: string | null;
  interrupt_requested: number; requested_delivery: SessionInputDelivery; effective_delivery: SessionInputDelivery;
  task_run_id: string | null;
  kind: SessionInput['kind']; payload_json: string | null;
  status: SessionInputStatus; content: string; attachments_json: string | null;
  context_refs_json: string | null; context_snapshots_json: string | null;
  thinking: string | null; origin_json: string; position: number; target_run_id: string | null;
  run_id: string | null; version: number; error: string | null;
  created_at_ms: number; updated_at_ms: number;
};

function mapInput(row: InputRow): SessionInput {
  const rawPayload = row.payload_json ? JSON.parse(row.payload_json) as Record<string, unknown> : undefined;
  const isRestartContinuation = rawPayload?.restartContinuation === true;
  return {
    id: row.id, conversationId: row.conversation_id, clientMessageId: row.client_message_id,
    expectedTranscriptId: row.expected_transcript_id ?? undefined,
    interruptRequested: row.interrupt_requested === 1,
    requestedDelivery: row.requested_delivery, effectiveDelivery: row.effective_delivery,
    status: row.status, content: row.content, kind: row.kind,
    taskRunId: row.task_run_id ?? undefined,
    payload: rawPayload && !isRestartContinuation ? rawPayload as SessionInputPayload : undefined,
    restartContinuation: isRestartContinuation ? rawPayload as SessionInputRestartContinuation : undefined,
    attachments: row.attachments_json ? JSON.parse(row.attachments_json) as unknown[] : undefined,
    contextRefs: row.context_refs_json ? JSON.parse(row.context_refs_json) as SourceContextRefSummary[] : undefined,
    contextSnapshots: row.context_snapshots_json ? JSON.parse(row.context_snapshots_json) as AgentSourceContext[] : undefined,
    thinking: row.thinking ?? undefined, position: row.position,
    origin: turnOriginSchema.parse(JSON.parse(row.origin_json)),
    targetRunId: row.target_run_id ?? undefined, runId: row.run_id ?? undefined,
    version: row.version, error: row.error ?? undefined,
    createdAtMs: row.created_at_ms, updatedAtMs: row.updated_at_ms,
  };
}

const SELECT_INPUTS = `SELECT interrupt_requested, id, conversation_id, client_message_id, expected_transcript_id, requested_delivery,
  effective_delivery, status, content, attachments_json, context_refs_json, context_snapshots_json,
  thinking, origin_json, position, kind, payload_json, task_run_id,
  target_run_id, run_id, version, error, created_at_ms, updated_at_ms
  FROM session_inputs`;

function ensureRuntime(db: ReturnType<typeof getSqliteDatabase>, conversationId: string): void {
  db.prepare(`INSERT INTO session_input_runtime(conversation_id, revision, updated_at_ms)
    VALUES (?, 0, ?) ON CONFLICT(conversation_id) DO NOTHING`).run(conversationId, Date.now());
}

export function bumpSessionInputRevision(db: ReturnType<typeof getSqliteDatabase>, conversationId: string): number {
  ensureRuntime(db, conversationId);
  db.prepare(`UPDATE session_input_runtime SET revision = revision + 1, updated_at_ms = ?
    WHERE conversation_id = ?`).run(Date.now(), conversationId);
  return (db.prepare(`SELECT revision FROM session_input_runtime WHERE conversation_id = ?`)
    .get(conversationId) as { revision: number }).revision;
}

export function getSessionInputState(conversationId: string): SessionInputState {
  const db = getSqliteDatabase();
  const preparation = db.prepare(`SELECT operation_id AS operationId, revision, state, last_error AS lastError,
    json_extract(creation_json, '$.execution.mode') AS executionMode FROM session_preparations WHERE conversation_id=?`)
    .get(conversationId) as SessionPreparationView | undefined;
  const runtime = db.prepare(`SELECT revision, active_run_id, active_input_id
    FROM session_input_runtime WHERE conversation_id = ?`).get(conversationId) as
      { revision: number; active_run_id: string | null; active_input_id: string | null } | undefined;
  const rows = db.prepare(`${SELECT_INPUTS} WHERE conversation_id = ? AND status IN
    ('queued','running','injecting','interrupted') ORDER BY position, created_at_ms, id`)
    .all(conversationId) as InputRow[];
  return {
    conversationId,
    control: readSessionInputControl(conversationId),
    ...(preparation ? { preparation } : {}),
    revision: runtime?.revision ?? 0,
    activeRunId: runtime?.active_run_id ?? undefined,
    activeInputId: runtime?.active_input_id ?? undefined,
    inputs: rows.filter(row => row.kind === 'message').map((row) => {
      const { contextSnapshots: _contextSnapshots, ...input } = mapInput(row);
      return input;
    }),
  };
}

/** Durable active webchat runs claimed by the session-input coordinator. */
export function listActiveSessionInputRuns(): Array<{ conversationId: string; runId: string }> {
  const rows = getSqliteDatabase().prepare(`SELECT conversation_id, active_run_id
    FROM session_input_runtime WHERE active_run_id IS NOT NULL`).all() as Array<{
      conversation_id: string;
      active_run_id: string;
    }>;
  return rows.map((row) => ({ conversationId: row.conversation_id, runId: row.active_run_id }));
}

export function listTaskUpdateRunIds(conversationId: string): Set<string> {
  const rows = getSqliteDatabase().prepare(`SELECT run_id FROM session_inputs
    WHERE conversation_id = ? AND run_id IS NOT NULL
      AND json_extract(origin_json, '$.type') = 'system'
      AND json_extract(origin_json, '$.source') = 'task_update'`)
    .all(conversationId) as Array<{ run_id: string }>;
  return new Set(rows.map((row) => row.run_id));
}

export type TaskUpdateTrigger = {
  entryId: string;
  taskId: string;
  taskTitle: string;
  kind: 'progress' | 'question' | 'result' | 'failure';
};

/** Safe, user-facing provenance for task update turns; worker text stays on the board. */
export function listTaskUpdateTriggers(conversationId: string): Map<string, TaskUpdateTrigger> {
  const rows = getSqliteDatabase().prepare(`SELECT input.run_id, entry.entry_id, entry.task_id,
      task.title AS task_title, entry.kind
    FROM session_inputs input
    JOIN task_collaboration_entries entry ON entry.entry_id =
      substr(input.client_message_id, length('task-main-update:') + 1, 36)
    JOIN tasks task ON task.task_id = entry.task_id
    WHERE input.conversation_id = ? AND input.run_id IS NOT NULL
      AND input.client_message_id LIKE 'task-main-update:%'
      AND json_extract(input.origin_json, '$.type') = 'system'
      AND json_extract(input.origin_json, '$.source') = 'task_update'
      AND entry.kind IN ('progress', 'question', 'result', 'failure')`)
    .all(conversationId) as Array<{
      run_id: string; entry_id: string; task_id: string; task_title: string;
      kind: TaskUpdateTrigger['kind'];
    }>;
  return new Map(rows.map((row) => [row.run_id, {
    entryId: row.entry_id, taskId: row.task_id, taskTitle: row.task_title, kind: row.kind,
  }]));
}

/** Durable active runs with the claimed input metadata needed by runtime policy surfaces. */
export function listActiveSessionInputExecutions(): Array<{
  conversationId: string;
  runId: string;
  origin: TurnOrigin;
  taskRunId?: string;
  startedAt: number;
}> {
  const rows = getSqliteDatabase().prepare(`SELECT runtime.conversation_id, runtime.active_run_id,
      input.origin_json, input.task_run_id, input.updated_at_ms
    FROM session_input_runtime runtime
    LEFT JOIN session_inputs input ON input.id = runtime.active_input_id
    WHERE runtime.active_run_id IS NOT NULL`).all() as Array<{
      conversation_id: string;
      active_run_id: string;
      origin_json: string | null;
      task_run_id: string | null;
      updated_at_ms: number | null;
    }>;
  return rows.map((row) => ({
    conversationId: row.conversation_id,
    runId: row.active_run_id,
    origin: row.origin_json
      ? turnOriginSchema.parse(JSON.parse(row.origin_json))
      : { type: 'system', source: 'internal' },
    ...(row.task_run_id ? { taskRunId: row.task_run_id } : {}),
    startedAt: row.updated_at_ms ?? Date.now(),
  }));
}

export function findSessionInputByRunId(conversationId: string, runId: string): SessionInput | undefined {
  const row = getSqliteDatabase().prepare(`${SELECT_INPUTS} WHERE conversation_id = ? AND run_id = ? ORDER BY created_at_ms LIMIT 1`)
    .get(conversationId, runId) as InputRow | undefined;
  return row ? mapInput(row) : undefined;
}

export function findSessionInput(conversationId: string, clientMessageId: string): SessionInput | undefined {
  const row = getSqliteDatabase().prepare(`${SELECT_INPUTS} WHERE conversation_id = ? AND client_message_id = ?`)
    .get(conversationId, clientMessageId) as InputRow | undefined;
  return row ? mapInput(row) : undefined;
}

/** True when a run already persisted a visible non-NO_REPLY assistant message in the active transcript. */
export function hasVisibleAssistantReplyForRun(conversationId: string, runId: string): boolean {
  const rows = getSqliteDatabase().prepare(`SELECT message.payload_json
    FROM sessions session
    JOIN transcript_entries message ON message.transcript_id = session.active_transcript_id
      AND message.role = 'assistant'
      AND json_extract(message.payload_json, '$.turnId') = ?
    WHERE session.conversation_id = ?
      AND COALESCE(json_extract(message.payload_json, '$.metadata.hiddenFromClient'), 0) != 1
    LIMIT 8`).all(runId, conversationId) as Array<{ payload_json: string }>;
  return rows.some((row) => {
    try {
      const text = extractFtsContent(JSON.parse(row.payload_json) as TranscriptStoredRow).trim();
      return Boolean(text && text !== 'NO_REPLY');
    } catch {
      return false;
    }
  });
}

export function getSessionInputById(conversationId: string, id: string): SessionInput | undefined {
  const row = getSqliteDatabase().prepare(`${SELECT_INPUTS} WHERE conversation_id = ? AND id = ?`)
    .get(conversationId, id) as InputRow | undefined;
  return row ? mapInput(row) : undefined;
}

export class SessionInstanceChangedError extends Error {
  constructor() { super('Session instance changed'); }
}

export function insertSessionInput(input: {
  id: string; conversationId: string; clientMessageId: string; expectedTranscriptId?: string;
  interruptRequested?: boolean;
  requestedDelivery: SessionInputDelivery; effectiveDelivery: SessionInputDelivery;
  status: 'queued' | 'injecting'; content: string; attachments?: unknown[];
  taskRunId?: string;
  kind?: SessionInput['kind']; payload?: SessionInput['payload'];
  contextRefs?: SourceContextRefSummary[]; contextSnapshots?: AgentSourceContext[];
  thinking?: string; origin: TurnOrigin; targetRunId?: string;
}): SessionInput {
  return runSqliteWriteTransaction((db) => {
    const existing = db.prepare(`${SELECT_INPUTS} WHERE conversation_id = ? AND client_message_id = ?`)
      .get(input.conversationId, input.clientMessageId) as InputRow | undefined;
    if (existing) return mapInput(existing);
    if (input.expectedTranscriptId && readCurrentTranscriptId(db, input.conversationId) !== input.expectedTranscriptId) throw new SessionInstanceChangedError();
    const now = Date.now();
    const max = db.prepare(`SELECT COALESCE(MAX(position), 0) AS value FROM session_inputs
      WHERE conversation_id = ? AND status IN ('queued','running','injecting','interrupted')`)
      .get(input.conversationId) as { value: number };
    db.prepare(`INSERT INTO session_inputs(id, conversation_id, client_message_id, expected_transcript_id,
      requested_delivery, effective_delivery, status, content, attachments_json,
      context_refs_json, context_snapshots_json, thinking, origin_json, position,
      target_run_id, version, created_at_ms, updated_at_ms, kind, payload_json, task_run_id, interrupt_requested)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`)
      .run(input.id, input.conversationId, input.clientMessageId, input.expectedTranscriptId ?? null, input.requestedDelivery,
        input.effectiveDelivery, input.status, input.content,
        input.attachments ? JSON.stringify(input.attachments) : null,
        input.contextRefs ? JSON.stringify(input.contextRefs) : null,
        input.contextSnapshots ? JSON.stringify(input.contextSnapshots) : null,
        input.thinking ?? null, JSON.stringify(input.origin), max.value + 1,
        input.targetRunId ?? null, now, now, input.kind ?? 'message', input.payload ? JSON.stringify(input.payload) : null, input.taskRunId ?? null, input.interruptRequested ? 1 : 0);
    bumpSessionInputRevision(db, input.conversationId);
    return mapInput(db.prepare(`${SELECT_INPUTS} WHERE id = ?`).get(input.id) as InputRow);
  });
}

// Keep an unconfirmed steer available for manual retry. It belongs to the completed
// turn and must not prevent independent follow-ups from starting.
export const INTERRUPTED_INPUT_BLOCKER_SQL = `blocker.kind = 'message' AND blocker.status = 'interrupted'
  AND NOT (
    blocker.effective_delivery = 'steer' AND blocker.task_run_id IS NULL AND blocker.payload_json IS NULL
    AND EXISTS (
      SELECT 1 FROM session_inputs target
      WHERE target.conversation_id = blocker.conversation_id
        AND target.run_id = blocker.target_run_id AND target.status = 'completed'
    )
  )`;

export function claimNextSessionInput(
  conversationId: string, runId: string, expectedInputId?: string, prioritizeExpected = false,
): SessionInput | undefined {
  return runSqliteWriteTransaction((db) => {
    const preparation = db.prepare('SELECT state FROM session_preparations WHERE conversation_id=?').get(conversationId) as { state: string } | undefined;
    if (preparation && preparation.state !== 'ready') return undefined;
    if (db.prepare('SELECT 1 FROM session_tombstones WHERE conversation_id=?').get(conversationId)) return undefined;
    ensureRuntime(db, conversationId);
    const runtime = db.prepare(`SELECT active_run_id FROM session_input_runtime WHERE conversation_id = ?`)
      .get(conversationId) as { active_run_id: string | null };
    if (runtime.active_run_id) return undefined;
    const control = db.prepare('SELECT paused, stop_run_id, permitted_input_id FROM session_input_control WHERE conversation_id = ?')
      .get(conversationId) as { paused: number; stop_run_id: string | null; permitted_input_id: string | null } | undefined;
    if (control?.stop_run_id || (control?.paused && !control.permitted_input_id)) return undefined;
    const changed = db.prepare(`UPDATE session_inputs SET status = 'interrupted', error = 'Session changed before delivery',
      version = version + 1, updated_at_ms = ? WHERE conversation_id = ? AND status = 'queued'
      AND expected_transcript_id IS NOT NULL AND expected_transcript_id IS NOT ?`)
      .run(Date.now(), conversationId, readCurrentTranscriptId(db, conversationId)).changes;
    if (changed) bumpSessionInputRevision(db, conversationId);
    const permittedId = control?.paused ? control.permitted_input_id : null;
    const row = db.prepare(`${SELECT_INPUTS} WHERE conversation_id = ? AND effective_delivery = 'next'
      AND status = 'queued' AND (? IS NULL OR id = ?)
      AND (kind != 'message' OR ? IS NOT NULL
        OR json_extract(payload_json, '$.connectionAction') IN ('continue', 'cancel')
        OR NOT EXISTS (
        SELECT 1 FROM session_inputs blocker
        WHERE blocker.conversation_id = session_inputs.conversation_id
          AND ${INTERRUPTED_INPUT_BLOCKER_SQL}
          AND (
            blocker.position < session_inputs.position
            OR (blocker.position = session_inputs.position AND blocker.created_at_ms < session_inputs.created_at_ms)
            OR (blocker.position = session_inputs.position AND blocker.created_at_ms = session_inputs.created_at_ms AND blocker.id < session_inputs.id)
          )
      ))
      AND (kind != 'connection_resume' OR NOT EXISTS (
        SELECT 1 FROM session_inputs barrier WHERE barrier.conversation_id = session_inputs.conversation_id
        AND barrier.status = 'interrupted' AND barrier.kind = 'message'
        AND json_extract(barrier.payload_json, '$.connectionBarrier') = 1
        AND json_extract(barrier.payload_json, '$.waitId') = json_extract(session_inputs.payload_json, '$.waitId')
        AND json_extract(barrier.payload_json, '$.objectiveRevision') = json_extract(session_inputs.payload_json, '$.objectiveRevision')
      )) ORDER BY CASE WHEN id = ? THEN 0 WHEN kind = 'connection_resume' THEN 2 ELSE 1 END,
      interrupt_requested DESC, position, created_at_ms, id LIMIT 1`).get(conversationId,
        permittedId, permittedId, permittedId,
        prioritizeExpected ? expectedInputId ?? null : null) as InputRow | undefined;
    if (!row) {
      if (control?.permitted_input_id) db.prepare('UPDATE session_input_control SET permitted_input_id = NULL WHERE conversation_id = ?').run(conversationId);
      return undefined;
    }
    if (expectedInputId && row.id !== expectedInputId) return undefined;
    const now = Date.now();
    if (row.kind === 'message' && !JSON.parse(row.payload_json ?? '{}').connectionAction) {
      // Rebind at delivery: preparation can precede another message's goal revision.
      db.prepare(`UPDATE session_inputs SET payload_json = COALESCE((
        SELECT json_object('waitId', wait.id, 'objectiveRevision', json_extract(wait.data_json, '$.objectiveRevision'), 'connectionBarrier', json('true'))
        FROM session_connection_waits wait WHERE wait.conversation_id = session_inputs.conversation_id
        AND wait.transcript_id = ? AND wait.status IN ('open','queued')
        AND (session_inputs.payload_json IS NULL OR wait.id = json_extract(session_inputs.payload_json, '$.waitId'))
        AND session_inputs.id != json_extract(wait.data_json, '$.originInputId') LIMIT 1
      ), payload_json) WHERE id = ?`).run(readCurrentTranscriptId(db, conversationId), row.id);
    }
    db.prepare(`UPDATE session_inputs SET status = 'running', run_id = ?, version = version + 1,
      updated_at_ms = ? WHERE id = ?`).run(runId, now, row.id);
    db.prepare(`UPDATE session_input_runtime SET active_run_id = ?, active_input_id = ?, owner_boot_id = ?,
      revision = revision + 1, updated_at_ms = ? WHERE conversation_id = ?`)
      .run(runId, row.id, getGatewayBootId(), now, conversationId);
    db.prepare('UPDATE session_input_control SET permitted_input_id = NULL WHERE conversation_id = ?').run(conversationId);
    const claimed = mapInput(db.prepare(`${SELECT_INPUTS} WHERE id = ?`).get(row.id) as InputRow);
    // Coalesce only contiguous, compatible conversational text. Original inputs remain durable.
    const hasMaterial = (value: InputRow) => Boolean((value.attachments_json && JSON.parse(value.attachments_json).length)
      || (value.context_snapshots_json && JSON.parse(value.context_snapshots_json).length));
    if (!control?.paused && row.interrupt_requested && !claimed.payload?.connectionAction && !hasMaterial(row)) {
      const pending = db.prepare(`${SELECT_INPUTS} WHERE conversation_id = ? AND status = 'queued'
        ORDER BY interrupt_requested DESC, position, created_at_ms, id LIMIT 10`).all(conversationId) as InputRow[];
      for (const next of pending) {
        if (!next.interrupt_requested || next.kind !== 'message' || JSON.parse(next.payload_json ?? '{}').connectionAction || hasMaterial(next)
          || next.thinking !== row.thinking || next.expected_transcript_id !== row.expected_transcript_id
          || next.origin_json !== row.origin_json || next.created_at_ms - row.created_at_ms > 500
          || claimed.content.length + next.content.length > 64_000) break;
        const nextPayload = JSON.parse(next.payload_json ?? '{}') as SessionInputPayload | undefined;
        if (claimed.payload?.connectionBarrier && nextPayload?.waitId && nextPayload.waitId !== claimed.payload.waitId) break;
        db.prepare(`UPDATE session_inputs SET status = 'injecting', effective_delivery = 'steer', target_run_id = ?,
          payload_json = ?, version = version + 1, updated_at_ms = ? WHERE id = ?`).run(runId,
            claimed.payload?.connectionBarrier ? JSON.stringify(claimed.payload) : next.payload_json, now, next.id);
        claimed.content += `\n\n${next.content}`;
      }
    }
    return claimed;
  });
}

export function finishSessionInputRun(conversationId: string, runId: string, status: 'completed' | 'failed' | 'cancelled' | 'suspended' | 'interrupted', error?: string): boolean {
  return runSqliteWriteTransaction((db) => {
    const runtime = db.prepare(`SELECT active_input_id, active_run_id FROM session_input_runtime WHERE conversation_id = ?`)
      .get(conversationId) as { active_input_id: string | null; active_run_id: string | null } | undefined;
    if (!runtime || runtime.active_run_id !== runId) return false;
    const now = Date.now();
    if (runtime.active_input_id) db.prepare(`UPDATE session_inputs SET status = ?, error = ?,
      version = version + 1, updated_at_ms = ? WHERE id = ?`)
      .run(status, error ?? null, now, runtime.active_input_id);
    db.prepare(`UPDATE session_inputs SET
      status = CASE WHEN ? AND json_extract(origin_json, '$.type') != 'endpoint' AND task_run_id IS NULL THEN 'completed' ELSE 'interrupted' END,
      error = CASE WHEN ? AND json_extract(origin_json, '$.type') != 'endpoint' AND task_run_id IS NULL THEN NULL ELSE 'Current reply ended before steer delivery was confirmed' END,
      version = version + 1,
      updated_at_ms = ? WHERE conversation_id = ? AND target_run_id = ?
        AND (status = 'injecting' OR (status = 'queued' AND effective_delivery = 'steer' AND task_run_id IS NOT NULL))`)
      .run(Number(status === 'completed'), Number(status === 'completed'), now, conversationId, runId);
    db.prepare(`UPDATE session_input_runtime SET active_run_id = NULL, active_input_id = NULL, owner_boot_id = NULL,
      revision = revision + 1, updated_at_ms = ?
      WHERE conversation_id = ?`).run(now, conversationId);
    db.prepare('UPDATE session_input_control SET stop_run_id = NULL WHERE conversation_id = ? AND stop_run_id = ?').run(conversationId, runId);
    return true;
  });
}

export function setSessionInputStatus(id: string, status: SessionInputStatus, patch?: { effectiveDelivery?: SessionInputDelivery; targetRunId?: string | null; error?: string | null }): boolean {
  return runSqliteWriteTransaction((db) => {
    const row = db.prepare(`${SELECT_INPUTS} WHERE id = ?`).get(id) as InputRow | undefined;
    if (!row) return false;
    db.prepare(`UPDATE session_inputs SET status = ?, effective_delivery = ?, target_run_id = ?,
      error = ?, version = version + 1, updated_at_ms = ? WHERE id = ?`)
      .run(status, patch?.effectiveDelivery ?? row.effective_delivery,
        patch?.targetRunId !== undefined ? patch.targetRunId : row.target_run_id,
        patch?.error !== undefined ? patch.error : row.error, Date.now(), id);
    bumpSessionInputRevision(db, row.conversation_id);
    return true;
  });
}

export function mutateQueuedSessionInput(input: {
  conversationId: string;
  id: string;
  version: number;
  content?: string;
  attachments?: unknown[];
  contextRefs?: SourceContextRefSummary[];
  contextSnapshots?: AgentSourceContext[];
  thinking?: string;
  position?: number;
}): boolean {
  return runSqliteWriteTransaction((db) => {
    const row = db.prepare(`${SELECT_INPUTS} WHERE id = ? AND conversation_id = ?`).get(input.id, input.conversationId) as InputRow | undefined;
    if (!row || row.kind !== 'message' || row.status !== 'queued' || row.version !== input.version
      || (row.task_run_id && row.effective_delivery === 'steer')
      || row.expected_transcript_id && row.expected_transcript_id !== readCurrentTranscriptId(db, input.conversationId)) return false;
    const now = Date.now();
    if (input.position !== undefined) {
      const rows = db.prepare(`${SELECT_INPUTS} WHERE conversation_id = ? AND status = 'queued' ORDER BY position, created_at_ms, id`)
        .all(input.conversationId) as InputRow[];
      const ordered = rows.filter((item) => item.id !== input.id);
      ordered.splice(Math.max(0, Math.min(input.position, ordered.length)), 0, row);
      const stmt = db.prepare(`UPDATE session_inputs SET position = ?, version = version + 1, updated_at_ms = ? WHERE id = ?`);
      ordered.forEach((item, index) => stmt.run(index + 1, now, item.id));
    } else {
      const clearControl = Boolean(row.payload_json && JSON.parse(row.payload_json).connectionAction
        && (input.content !== undefined && input.content !== row.content
          || input.attachments?.length || input.contextSnapshots?.length));
      db.prepare(`UPDATE session_inputs SET content = ?, attachments_json = ?, context_refs_json = ?,
        context_snapshots_json = ?, thinking = ?, payload_json = ?, version = version + 1,
        updated_at_ms = ? WHERE id = ?`).run(input.content ?? row.content,
          input.attachments ? JSON.stringify(input.attachments) : row.attachments_json,
          input.contextRefs ? JSON.stringify(input.contextRefs) : row.context_refs_json,
          input.contextSnapshots ? JSON.stringify(input.contextSnapshots) : row.context_snapshots_json,
          input.thinking ?? row.thinking, clearControl ? null : row.payload_json, now, input.id);
    }
    bumpSessionInputRevision(db, input.conversationId);
    return true;
  });
}

export function cancelQueuedSessionInput(conversationId: string, id: string, version: number): boolean {
  return runSqliteWriteTransaction((db) => {
    const result = db.prepare(`UPDATE session_inputs SET status = 'cancelled', version = version + 1,
      updated_at_ms = ? WHERE id = ? AND conversation_id = ? AND version = ? AND kind = 'message' AND status IN ('queued','interrupted')`)
      .run(Date.now(), id, conversationId, version);
    if (Number(result.changes) === 0) return false;
    db.prepare('UPDATE session_input_control SET permitted_input_id = NULL, version = version + 1 WHERE conversation_id = ? AND permitted_input_id = ?').run(conversationId, id);
    const hasRemainingInterrupted = db.prepare(`SELECT 1 FROM session_inputs
      WHERE conversation_id = ? AND kind = 'message' AND status = 'interrupted' LIMIT 1`).get(conversationId);
    if (!hasRemainingInterrupted) {
      db.prepare(`UPDATE session_input_control SET paused = 0, review_required = 0, version = version + 1
        WHERE conversation_id = ? AND review_required = 1`).run(conversationId);
    }
    bumpSessionInputRevision(db, conversationId);
    return true;
  });
}

const CRASH_SENTINEL_WINDOW_MS = 15 * 60_000;

export function recoverSessionInputState(now = Date.now()): string[] {
  return runSqliteWriteTransaction((db) => {
    const keys = db.prepare(`SELECT DISTINCT conversation_id FROM session_inputs WHERE status IN ('queued','running','injecting')`)
      .all() as Array<{ conversation_id: string }>;
    // Rebind interrupted current inputs to their active connection barrier.
    db.prepare(`UPDATE session_inputs SET payload_json = (
      SELECT json_object('waitId', wait.id, 'objectiveRevision', json_extract(wait.data_json, '$.objectiveRevision'), 'connectionBarrier', json('true'))
      FROM session_connection_waits wait JOIN sessions session ON session.active_transcript_id = wait.transcript_id
      WHERE wait.conversation_id = session_inputs.conversation_id AND wait.status IN ('open','queued')
      AND (session_inputs.payload_json IS NULL OR wait.id = json_extract(session_inputs.payload_json, '$.waitId'))
      AND (session_inputs.expected_transcript_id IS NULL OR session_inputs.expected_transcript_id = wait.transcript_id)
      AND session_inputs.id != json_extract(wait.data_json, '$.originInputId')
      AND (json_extract(session_inputs.payload_json, '$.connectionBarrier') = 1
        OR session_inputs.created_at_ms >= json_extract(wait.data_json, '$.createdAt')) LIMIT 1
    ) WHERE kind = 'message' AND status IN ('running','injecting')
      AND (payload_json IS NULL OR json_extract(payload_json, '$.connectionBarrier') = 1)`).run();
    // Synthesize crash sentinels for recently active ordinary runs that did not
    // go through graceful shutdown (e.g. OOM / SIGKILL / supervisor respawn) so restart recovery
    // evaluates them through the exact same L1/L2/L3 safety gate.
    const recentCrashed = db.prepare(`SELECT input.id, input.conversation_id, input.run_id,
        session.active_transcript_id AS transcript_id, runtime.owner_boot_id
      FROM session_inputs input
      JOIN sessions session ON session.conversation_id = input.conversation_id
      LEFT JOIN session_input_runtime runtime ON runtime.conversation_id = input.conversation_id
      WHERE input.kind = 'message'
        AND input.status = 'running'
        AND input.task_run_id IS NULL
        AND input.run_id IS NOT NULL
        AND (input.payload_json IS NULL OR json_extract(input.payload_json, '$.restartContinuation') = 1)
        AND MAX(
          input.updated_at_ms,
          COALESCE(runtime.updated_at_ms, 0),
          COALESCE((SELECT MAX(cp.updated_at_ms) FROM run_stream_checkpoints cp WHERE cp.run_id = input.run_id), 0),
          COALESCE((SELECT MAX(j.updated_at_ms) FROM tool_execution_journal j WHERE j.run_id = input.run_id), 0)
        ) >= ?
        AND NOT EXISTS (
          SELECT 1 FROM restart_sentinels sentinel
          WHERE sentinel.conversation_id = input.conversation_id AND sentinel.status = 'pending'
        )
        AND NOT EXISTS (
          SELECT 1 FROM session_connection_waits wait
          WHERE wait.conversation_id = input.conversation_id AND wait.status IN ('open','queued')
        )`).all(now - CRASH_SENTINEL_WINDOW_MS) as Array<{
      id: string;
      conversation_id: string;
      run_id: string;
      transcript_id: string;
      owner_boot_id: string | null;
    }>;
    for (const crashed of recentCrashed) {
      db.prepare(`INSERT INTO restart_sentinels(
          conversation_id, run_id, input_id, transcript_id, boot_id, reason, status,
          created_at_ms, expires_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, 'crash', 'pending', ?, ?, ?)
        ON CONFLICT(conversation_id) DO UPDATE SET
          run_id = excluded.run_id,
          input_id = excluded.input_id,
          transcript_id = excluded.transcript_id,
          boot_id = excluded.boot_id,
          reason = 'crash',
          status = 'pending',
          detail_json = NULL,
          created_at_ms = excluded.created_at_ms,
          expires_at_ms = excluded.expires_at_ms,
          updated_at_ms = excluded.updated_at_ms`)
        .run(
          crashed.conversation_id,
          crashed.run_id,
          crashed.id,
          crashed.transcript_id,
          crashed.owner_boot_id ?? 'unknown',
          now,
          now + CRASH_SENTINEL_WINDOW_MS,
          now,
        );
    }
    db.prepare(`UPDATE session_inputs SET status = 'interrupted', error = 'Gateway restarted during delivery',
      version = version + 1, updated_at_ms = ? WHERE status IN ('running','injecting')
        OR (status = 'queued' AND effective_delivery = 'steer' AND task_run_id IS NOT NULL)`).run(now);
    // Controls have no model execution or external write; replay their durable, versioned intent.
    db.prepare(`UPDATE session_inputs SET status = 'queued', error = NULL, version = version + 1,
      updated_at_ms = ? WHERE status = 'interrupted' AND kind = 'message'
      AND error = 'Gateway restarted during delivery'
      AND json_extract(payload_json, '$.connectionAction') IN ('continue','cancel')`).run(now);
    db.prepare(`UPDATE session_inputs SET status = 'queued', error = NULL, version = version + 1,
      updated_at_ms = ? WHERE status = 'interrupted' AND kind = 'clarification_resume'
      AND error = 'Gateway restarted during delivery' AND EXISTS (
        SELECT 1 FROM session_clarification_waits wait JOIN sessions session ON session.active_transcript_id = wait.transcript_id
        WHERE wait.conversation_id = session_inputs.conversation_id AND wait.status = 'queued'
        AND wait.id = json_extract(session_inputs.payload_json, '$.waitId')
        AND session_inputs.id = json_extract(wait.data_json, '$.resumeInputId')
        AND json_type(wait.data_json, '$.deviceInteraction') = 'object')`).run(now);
    db.prepare(`UPDATE session_inputs SET status = 'queued', error = NULL, version = version + 1,
      updated_at_ms = ? WHERE status = 'interrupted' AND kind = 'secret_resume'
      AND error = 'Gateway restarted during delivery' AND EXISTS (
        SELECT 1 FROM session_secret_requests req JOIN sessions session ON session.active_transcript_id = req.transcript_id
        WHERE req.conversation_id = session_inputs.conversation_id AND req.status IN ('saved', 'declined')
        AND req.id = json_extract(session_inputs.payload_json, '$.waitId'))`).run(now);
    db.prepare(`UPDATE session_input_runtime SET active_run_id = NULL, active_input_id = NULL, owner_boot_id = NULL,
      revision = revision + 1, updated_at_ms = ?`).run(now);
    db.prepare('UPDATE session_input_control SET stop_run_id = NULL').run();
    // Pause conversations where an interrupted head-of-line message blocks later queued messages
    // so the UI surfaces explicit review state rather than skipping ahead out of order.
    const blockedConvs = db.prepare(`SELECT DISTINCT blocker.conversation_id
      FROM session_inputs blocker
      JOIN sessions session ON session.conversation_id = blocker.conversation_id
      WHERE ${INTERRUPTED_INPUT_BLOCKER_SQL}
        AND EXISTS (
          SELECT 1 FROM session_inputs later
          WHERE later.conversation_id = blocker.conversation_id
            AND later.kind = 'message' AND later.status = 'queued'
            AND (
              later.position > blocker.position
              OR (later.position = blocker.position AND later.created_at_ms > blocker.created_at_ms)
              OR (later.position = blocker.position AND later.created_at_ms = blocker.created_at_ms AND later.id > blocker.id)
            )
        )`).all() as Array<{ conversation_id: string }>;
    for (const { conversation_id: blockedId } of blockedConvs) {
      db.prepare(`INSERT INTO session_input_control(conversation_id, paused, review_required, version)
        VALUES (?, 1, 1, 1)
        ON CONFLICT(conversation_id) DO UPDATE SET
          paused = 1, review_required = 1, version = version + 1`).run(blockedId);
    }
    return keys.map((row) => row.conversation_id);
  });
}
