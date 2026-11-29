import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import type { PersonalOneShotDestination, PersonalOneShotTerminalReason } from '@xopcai/gateway-contract';

import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';

export interface AttentionThread {
  id: string;
  owner_id: string;
  agent_id: string;
  conversation_id: string;
  subject: string;
  summary: string;
  kind: 'outcome' | 'discussion' | 'interest';
  status: 'candidate' | 'active' | 'paused' | 'completed' | 'expired';
  authority: 'user_explicit' | 'inferred';
  task_id: string | null;
  project_id: string | null;
  next_check_at: number | null;
  pause_until: number | null;
  expires_at: number;
  last_meaningful_at: number;
  revision: number;
  created_at: number;
  updated_at: number;
  follow_up_mode: 'recurring' | 'one_shot';
  wait_id: string | null;
  destination: PersonalOneShotDestination | null;
  check_at: number | null;
  valid_until: number | null;
  timezone: string | null;
  contract_key: string | null;
  session_input_id: string | null;
  last_checked_at: number | null;
  last_check_error: string | null;
  terminal_reason: PersonalOneShotTerminalReason | null;
}

export interface AttentionSource {
  entryId: string;
  transcriptId: string;
  conversationId: string;
  excerpt: string;
  processingPolicy: string | null;
  version: string;
}

export interface Wakeup {
  id: string;
  thread_id: string;
  trigger_kind: string;
  source_event_id: string | null;
  thread_revision: number;
  lease_token: string | null;
  attempts: number;
  expires_at: number;
}

export interface Outreach {
  id: string;
  wakeup_id: string;
  thread_id: string;
  conversation_id: string;
  origin_transcript_id: string;
  thread_revision: number;
  context_revision: number;
  policy_revision: number;
  decision: string;
  reason: string;
  state: string;
  text: string | null;
  provenance_json: string;
  valid_until: number;
  message_entry_id: string | null;
  notified_at: number | null;
  created_at: number;
  published_at: number | null;
  destination: PersonalOneShotDestination;
  acknowledged_at: number | null;
}

export function userText(payload: { content?: unknown }): string {
  if (typeof payload.content === 'string') return payload.content;
  return Array.isArray(payload.content)
    ? payload.content.map((part) => (part?.type === 'text' ? part.text : '')).join('\n')
    : '';
}

export function sourceFingerprint(sources: AttentionSource[]): string {
  return createHash('sha256').update(JSON.stringify(sources)).digest('hex');
}

export function getAttention(
  id: string,
  ownerId?: string,
  db: DatabaseSync = getSqliteDatabase(),
): AttentionThread | undefined {
  const row = db.prepare('SELECT * FROM personal_attention_threads WHERE id = ?').get(id) as unknown as AttentionThread | undefined;
  return row && (!ownerId || row.owner_id === ownerId) ? row : undefined;
}

export function listAttention(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): AttentionThread[] {
  return db.prepare(
    'SELECT * FROM personal_attention_threads WHERE conversation_id = ? ORDER BY updated_at DESC LIMIT 30',
  ).all(conversationId) as unknown as AttentionThread[];
}

export function getAttentionSources(
  threadId: string,
  entryIds?: string[],
  db: DatabaseSync = getSqliteDatabase(),
): AttentionSource[] {
  if (entryIds && (!entryIds.length || entryIds.length > 12)) return [];
  return (db.prepare(
    `SELECT s.entry_id, s.transcript_id, s.conversation_id, t.payload_json, e.processing_policy
     FROM personal_attention_sources s JOIN transcript_entries t ON t.entry_id = s.entry_id
     JOIN context_evidence e ON e.evidence_id = s.evidence_id
     JOIN sessions c ON c.conversation_id = s.conversation_id
     WHERE s.thread_id = ? AND c.active_transcript_id = s.transcript_id AND t.role = 'user'
       AND COALESCE(json_extract(t.payload_json, '$.metadata.hiddenFromClient'), 0) = 0
       ${entryIds ? `AND s.entry_id IN (${entryIds.map(() => '?').join(',')})` : ''} ORDER BY t.seq DESC LIMIT 12`,
  ).all(threadId, ...(entryIds ?? [])) as Array<{
    entry_id: string;
    transcript_id: string;
    conversation_id: string;
    payload_json: string;
    processing_policy: string | null;
  }>).map((row) => ({
    entryId: row.entry_id,
    transcriptId: row.transcript_id,
    conversationId: row.conversation_id,
    excerpt: userText(JSON.parse(row.payload_json)).slice(0, 600),
    processingPolicy: row.processing_policy,
    version: createHash('sha256').update(row.payload_json).digest('hex'),
  }));
}

export function hasPendingPersonalTaskReply(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      `SELECT 1
       FROM task_result_deliveries
       WHERE conversation_id = ?
         AND reply_status IN ('pending', 'generating', 'ready')
         AND reply_attempts < 8
       LIMIT 1`,
    ).get(conversationId),
  );
}
