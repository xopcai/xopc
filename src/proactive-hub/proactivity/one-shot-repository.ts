import type { DatabaseSync } from 'node:sqlite';
import type { OneShotDestination, OneShotTerminalReason } from '@xopcai/gateway-contract';

import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import type { AttentionThread, Outreach } from './attention-repository.js';

export interface SettleOneShotSqlOptions {
  status: 'completed' | 'expired';
  terminalReason: OneShotTerminalReason;
  now: number;
  lastCheckedAt?: number;
  clearLastCheckError?: boolean;
  outreachMode?: 'cancelled' | 'stale' | 'none';
  wakeupAction?: { kind: 'cancel_all' } | { kind: 'single'; wakeupId: string; status: 'cancelled' | 'done' } | { kind: 'none' };
  nextRevision?: number;
}

export function hasCoveringOneShotRecord(
  ownerId: string,
  taskId: string,
  waitId: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      `SELECT 1 FROM proactive_attention_threads
       WHERE owner_id = ? AND follow_up_mode = 'one_shot' AND task_id = ? AND wait_id = ?
         AND (status = 'active' OR terminal_reason IN ('delivered', 'stopped', 'expired', 'resolved_before_check', 'task_closed'))
       LIMIT 1`,
    ).get(ownerId, taskId, waitId),
  );
}

export function findLatestOutreachForThread(
  threadId: string,
  db: DatabaseSync = getSqliteDatabase(),
): Outreach | undefined {
  return db.prepare(
    'SELECT * FROM proactive_outreach WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1',
  ).get(threadId) as unknown as Outreach | undefined;
}

export function findProjectNameById(
  projectId: string,
  db: DatabaseSync = getSqliteDatabase(),
): string | undefined {
  const row = db.prepare('SELECT name FROM projects WHERE project_id = ? LIMIT 1').get(projectId) as
    | { name?: string }
    | undefined;
  return row?.name?.trim() || undefined;
}

export function findOneShotThreadByIdAndOwner(
  followUpId: string,
  ownerId: string,
  db: DatabaseSync = getSqliteDatabase(),
): AttentionThread | undefined {
  return db.prepare(
    "SELECT * FROM proactive_attention_threads WHERE id = ? AND owner_id = ? AND follow_up_mode = 'one_shot'",
  ).get(followUpId, ownerId) as unknown as AttentionThread | undefined;
}

export function listTaskOneShotThreadIds(
  ownerId: string,
  taskId: string,
  db: DatabaseSync = getSqliteDatabase(),
): string[] {
  const rows = db.prepare(
    `SELECT id FROM proactive_attention_threads
     WHERE owner_id = ? AND task_id = ? AND follow_up_mode = 'one_shot'
     ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC, updated_at DESC
     LIMIT 5`,
  ).all(ownerId, taskId) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

export function listUnreadWorkbenchOutreachRows(
  ownerId: string,
  db: DatabaseSync = getSqliteDatabase(),
): Array<{
  follow_up_id: string;
  outreach_id: string;
  task_id: string;
  wait_id: string;
  subject: string;
  text: string | null;
  published_at: number;
}> {
  return db.prepare(
    `SELECT
       t.id AS follow_up_id,
       o.id AS outreach_id,
       t.task_id AS task_id,
       t.wait_id AS wait_id,
       t.subject AS subject,
       o.text AS text,
       o.published_at AS published_at
     FROM proactive_outreach o
     JOIN proactive_attention_threads t ON t.id = o.thread_id
     WHERE t.owner_id = ?
       AND t.follow_up_mode = 'one_shot'
       AND o.destination = 'workbench'
       AND o.state = 'published'
       AND o.acknowledged_at IS NULL
       AND o.published_at IS NOT NULL
     ORDER BY o.published_at DESC
     LIMIT 20`,
  ).all(ownerId) as Array<{
    follow_up_id: string;
    outreach_id: string;
    task_id: string;
    wait_id: string;
    subject: string;
    text: string | null;
    published_at: number;
  }>;
}

export function findWorkbenchOutreachForAck(
  outreachId: string,
  ownerId: string,
  db: DatabaseSync = getSqliteDatabase(),
): {
  outreach_id: string;
  acknowledged_at: number | null;
  follow_up_id: string;
  task_id: string;
} | undefined {
  return db.prepare(
    `SELECT o.id AS outreach_id, o.acknowledged_at, t.id AS follow_up_id, t.task_id
     FROM proactive_outreach o
     JOIN proactive_attention_threads t ON t.id = o.thread_id
     WHERE o.id = ?
       AND t.owner_id = ?
       AND t.follow_up_mode = 'one_shot'
       AND o.destination = 'workbench'
       AND o.state = 'published'`,
  ).get(outreachId, ownerId) as {
    outreach_id: string;
    acknowledged_at: number | null;
    follow_up_id: string;
    task_id: string;
  } | undefined;
}

export function markWorkbenchOutreachAcknowledged(
  outreachId: string,
  now: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare('UPDATE proactive_outreach SET acknowledged_at = ? WHERE id = ?').run(now, outreachId);
}

export function findOneShotThreadIdBySessionInput(
  ownerId: string,
  sessionInputId: string,
  db: DatabaseSync = getSqliteDatabase(),
): string | undefined {
  const row = db.prepare(
    "SELECT id FROM proactive_attention_threads WHERE owner_id = ? AND follow_up_mode = 'one_shot' AND session_input_id = ? LIMIT 1",
  ).get(ownerId, sessionInputId) as { id: string } | undefined;
  return row?.id;
}

export function findOneShotThreadIdBySourceEntry(
  entryId: string,
  ownerId: string,
  db: DatabaseSync = getSqliteDatabase(),
): string | undefined {
  const row = db.prepare(
    `SELECT t.id
     FROM proactive_attention_sources s
     JOIN proactive_attention_threads t ON t.id = s.thread_id
     WHERE s.entry_id = ? AND t.owner_id = ? AND t.follow_up_mode = 'one_shot'
     LIMIT 1`,
  ).get(entryId, ownerId) as { id: string } | undefined;
  return row?.id;
}

export function findUserTranscriptEntryPayload(
  entryId: string,
  transcriptId: string | null,
  db: DatabaseSync = getSqliteDatabase(),
): { payload_json: string; created_at: number } | undefined {
  return db.prepare(
    `SELECT payload_json, created_at
     FROM transcript_entries
     WHERE entry_id = ? AND transcript_id = ? AND role = 'user'
       AND COALESCE(json_extract(payload_json, '$.metadata.hiddenFromClient'), 0) = 0`,
  ).get(entryId, transcriptId) as { payload_json: string; created_at: number } | undefined;
}

export function findActiveOneShotThreadIdByContractKey(
  ownerId: string,
  contractKey: string,
  db: DatabaseSync = getSqliteDatabase(),
): string | undefined {
  const row = db.prepare(
    `SELECT id FROM proactive_attention_threads
     WHERE owner_id = ? AND follow_up_mode = 'one_shot' AND status = 'active' AND contract_key = ?
     LIMIT 1`,
  ).get(ownerId, contractKey) as { id: string } | undefined;
  return row?.id;
}

export function insertAttentionSourceIgnore(
  input: {
    threadId: string;
    evidenceId: string;
    entryId: string;
    transcriptId: string | null;
    conversationId: string;
  },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'INSERT OR IGNORE INTO proactive_attention_sources(thread_id,evidence_id,entry_id,transcript_id,conversation_id) VALUES (?,?,?,?,?)',
  ).run(input.threadId, input.evidenceId, input.entryId, input.transcriptId, input.conversationId);
}

export function touchAttentionThreadMeaningfulAt(
  threadId: string,
  observedAt: number,
  now: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    'UPDATE proactive_attention_threads SET last_meaningful_at = ?, updated_at = ? WHERE id = ?',
  ).run(observedAt, now, threadId);
}

export function findActiveOneShotThreadForWait(
  ownerId: string,
  taskId: string,
  waitId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { id: string; revision: number } | undefined {
  return db.prepare(
    `SELECT id, revision FROM proactive_attention_threads
     WHERE owner_id = ? AND follow_up_mode = 'one_shot' AND status = 'active' AND task_id = ? AND wait_id = ?
     LIMIT 1`,
  ).get(ownerId, taskId, waitId) as { id: string; revision: number } | undefined;
}

export function insertOneShotThread(
  input: {
    id: string;
    ownerId: string;
    agentId: string;
    conversationId: string;
    subject: string;
    summary: string;
    taskId: string;
    projectId: string | null;
    checkAt: number;
    validUntil: number;
    observedAt: number;
    now: number;
    waitId: string;
    destination: OneShotDestination;
    timezone: string;
    contractKey: string;
    sessionInputId: string | null;
  },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `INSERT INTO proactive_attention_threads(
       id, owner_id, agent_id, conversation_id, subject, summary, kind, status, authority,
       task_id, project_id, next_check_at, expires_at, last_meaningful_at, created_at, updated_at,
       follow_up_mode, wait_id, destination, check_at, valid_until, timezone, contract_key, session_input_id
     ) VALUES (?,?,?,?,?,?,'outcome','active','user_explicit',?,?,?,?,?,?,?,'one_shot',?,?,?,?,?,?,?)`,
  ).run(
    input.id,
    input.ownerId,
    input.agentId,
    input.conversationId,
    input.subject,
    input.summary,
    input.taskId,
    input.projectId,
    input.checkAt,
    input.validUntil,
    input.observedAt,
    input.now,
    input.now,
    input.waitId,
    input.destination,
    input.checkAt,
    input.validUntil,
    input.timezone,
    input.contractKey,
    input.sessionInputId,
  );
}

export function insertPendingOneShotWakeup(
  input: {
    id: string;
    threadId: string;
    dedupeKey: string;
    notBefore: number;
    expiresAt: number;
    createdAt: number;
  },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `INSERT INTO proactive_wakeups(
       id, thread_id, dedupe_key, trigger_kind, source_event_id, thread_revision, not_before, expires_at, status, created_at
     ) VALUES (?, ?, ?, 'one_shot_check', NULL, 1, ?, ?, 'pending', ?)`,
  ).run(input.id, input.threadId, input.dedupeKey, input.notBefore, input.expiresAt, input.createdAt);
}

export function findStrategyOperationByDedupeKey(
  ownerId: string,
  dedupeKey: string,
  db: DatabaseSync = getSqliteDatabase(),
): { thread_id: string; input_json: string } | undefined {
  return db.prepare(
    'SELECT thread_id, input_json FROM proactive_strategy_versions WHERE owner_id = ? AND dedupe_key = ?',
  ).get(ownerId, dedupeKey) as { thread_id: string; input_json: string } | undefined;
}

export function insertStopStrategyVersion(
  input: {
    id: string;
    ownerId: string;
    threadId: string;
    revision: number;
    beforeJson: string;
    afterJson: string;
    inputJson: string;
    sourceEntryId: string | null;
    dedupeKey: string;
    createdAt: number;
  },
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `INSERT INTO proactive_strategy_versions(
       id, owner_id, thread_id, revision, kind, before_json, after_json, input_json, source_entry_id, feedback_id, dedupe_key, created_at
     ) VALUES (?, ?, ?, ?, 'stop', ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    input.id,
    input.ownerId,
    input.threadId,
    input.revision,
    input.beforeJson,
    input.afterJson,
    input.inputJson,
    input.sourceEntryId,
    input.dedupeKey,
    input.createdAt,
  );
}

export function persistSettledOneShotThread(
  db: DatabaseSync,
  threadId: string,
  opts: SettleOneShotSqlOptions,
): void {
  const revisionSql = opts.nextRevision !== undefined ? '?' : 'revision + 1';
  const checkedSql = opts.lastCheckedAt !== undefined ? 'last_checked_at = ?,' : '';
  const clearErrSql = opts.clearLastCheckError ? 'last_check_error = NULL,' : '';

  const params: Array<string | number> = [opts.status, opts.terminalReason];
  if (opts.lastCheckedAt !== undefined) params.push(opts.lastCheckedAt);
  if (opts.nextRevision !== undefined) params.push(opts.nextRevision);
  params.push(opts.now, threadId);

  db.prepare(
    `UPDATE proactive_attention_threads
     SET status = ?,
         terminal_reason = ?,
         ${checkedSql}
         ${clearErrSql}
         next_check_at = NULL,
         revision = ${revisionSql},
         updated_at = ?
     WHERE id = ?`,
  ).run(...params);

  const wakeupAction = opts.wakeupAction ?? { kind: 'cancel_all' };
  if (wakeupAction.kind === 'cancel_all') {
    db.prepare(
      "UPDATE proactive_wakeups SET status = 'cancelled', lease_token = NULL, lease_until = 0 WHERE thread_id = ? AND status IN ('pending', 'evaluating')",
    ).run(threadId);
  } else if (wakeupAction.kind === 'single') {
    db.prepare(
      'UPDATE proactive_wakeups SET status = ?, lease_token = NULL, lease_until = 0 WHERE id = ?',
    ).run(wakeupAction.status, wakeupAction.wakeupId);
  }

  const outreachMode = opts.outreachMode ?? 'cancelled';
  if (outreachMode !== 'none') {
    db.prepare(
      "UPDATE proactive_outreach SET state = ?, text = NULL WHERE thread_id = ? AND state = 'ready'",
    ).run(outreachMode, threadId);
  }
}

export function listOverdueActiveOneShotThreads(
  db: DatabaseSync,
  now: number,
): AttentionThread[] {
  return db.prepare(
    `SELECT * FROM proactive_attention_threads
     WHERE follow_up_mode = 'one_shot' AND status = 'active' AND valid_until <= ?`,
  ).all(now) as unknown as AttentionThread[];
}

export function listActiveOneShotThreadsForTask(
  db: DatabaseSync,
  taskId: string,
): AttentionThread[] {
  return db.prepare(
    "SELECT * FROM proactive_attention_threads WHERE follow_up_mode = 'one_shot' AND status = 'active' AND task_id = ?",
  ).all(taskId) as unknown as AttentionThread[];
}

export function listDueOneShotWakeups(
  db: DatabaseSync,
  now: number,
): Array<{ wakeup_id: string; thread_id: string; thread_revision: number }> {
  return db.prepare(
    `SELECT w.id AS wakeup_id, w.thread_id, w.thread_revision
     FROM proactive_wakeups w
     JOIN proactive_attention_threads t ON t.id = w.thread_id
     WHERE t.follow_up_mode = 'one_shot'
       AND w.status IN ('pending', 'evaluating')
       AND w.lease_until <= ?
       AND w.next_attempt_at <= ?
       AND w.not_before <= ?
       AND w.expires_at > ?
     ORDER BY w.not_before ASC
     LIMIT 50`,
  ).all(now, now, now, now) as Array<{ wakeup_id: string; thread_id: string; thread_revision: number }>;
}

export function findAttentionThreadById(
  db: DatabaseSync,
  threadId: string,
): AttentionThread | undefined {
  return db.prepare(
    'SELECT * FROM proactive_attention_threads WHERE id = ?',
  ).get(threadId) as unknown as AttentionThread | undefined;
}

export function cancelOneShotWakeup(db: DatabaseSync, wakeupId: string): void {
  db.prepare(
    "UPDATE proactive_wakeups SET status = 'cancelled', lease_token = NULL, lease_until = 0 WHERE id = ?",
  ).run(wakeupId);
}

export function findOutreachIdByWakeupId(
  db: DatabaseSync,
  wakeupId: string,
): string | undefined {
  const row = db.prepare('SELECT id FROM proactive_outreach WHERE wakeup_id = ? LIMIT 1').get(wakeupId) as
    | { id: string }
    | undefined;
  return row?.id;
}

export function insertReadyOneShotOutreach(
  db: DatabaseSync,
  input: {
    outreachId: string;
    wakeupId: string;
    threadId: string;
    conversationId: string;
    originTranscriptId: string;
    threadRevision: number;
    contextRevision: number;
    policyRevision: number;
    reason: string;
    text: string;
    provenanceJson: string;
    validUntil: number;
    now: number;
    destination: OneShotDestination;
  },
): void {
  db.prepare(
    `INSERT INTO proactive_outreach(
       id, wakeup_id, thread_id, conversation_id, origin_transcript_id, thread_revision,
       context_revision, policy_revision, decision, reason, state, text, provenance_json,
       valid_until, created_at, destination
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'contact', ?, 'ready', ?, ?, ?, ?, ?)`,
  ).run(
    input.outreachId,
    input.wakeupId,
    input.threadId,
    input.conversationId,
    input.originTranscriptId,
    input.threadRevision,
    input.contextRevision,
    input.policyRevision,
    input.reason,
    input.text,
    input.provenanceJson,
    input.validUntil,
    input.now,
    input.destination,
  );
}

export function markOneShotWakeupEvaluated(
  db: DatabaseSync,
  threadId: string,
  wakeupId: string,
  now: number,
): void {
  db.prepare(
    `UPDATE proactive_attention_threads
     SET last_checked_at = ?, last_check_error = NULL, next_check_at = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(now, now, threadId);
  db.prepare(
    "UPDATE proactive_wakeups SET status = 'done', lease_token = NULL, lease_until = 0 WHERE id = ?",
  ).run(wakeupId);
}

export function listPublishableOneShotOutreach(
  db: DatabaseSync = getSqliteDatabase(),
): Outreach[] {
  return db.prepare(
    `SELECT o.*
     FROM proactive_outreach o
     JOIN proactive_attention_threads t ON t.id = o.thread_id
     WHERE t.follow_up_mode = 'one_shot'
       AND (o.state = 'ready' OR (o.state = 'published' AND o.notified_at IS NULL))
     ORDER BY o.created_at ASC
     LIMIT 30`,
  ).all() as unknown as Outreach[];
}

export function findOutreachById(
  db: DatabaseSync,
  outreachId: string,
): Outreach | undefined {
  return db.prepare('SELECT * FROM proactive_outreach WHERE id = ?').get(outreachId) as unknown as Outreach | undefined;
}

export function clearOneShotOutreachWithState(
  db: DatabaseSync,
  outreachId: string,
  state: 'cancelled' | 'stale',
): void {
  db.prepare('UPDATE proactive_outreach SET state = ?, text = NULL WHERE id = ?').run(state, outreachId);
}

export function markOneShotOutreachPublished(
  db: DatabaseSync,
  outreachId: string,
  messageEntryId: string | null,
  now: number,
): void {
  db.prepare(
    `UPDATE proactive_outreach
     SET state = 'published', message_entry_id = ?, published_at = ?
     WHERE id = ?`,
  ).run(messageEntryId, now, outreachId);
}

export function markOneShotOutreachNotified(
  outreachId: string,
  now: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare('UPDATE proactive_outreach SET notified_at = ? WHERE id = ?').run(now, outreachId);
}
