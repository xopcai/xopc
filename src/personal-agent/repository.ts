import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { TASK_RESULT_DELIVERY_TYPE } from '@xopcai/gateway-contract';
import type { VoiceCallPreferences } from '@xopcai/realtime-protocol/voice';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import type { StoredAgent } from '../agent-catalog/types.js';
import type { Config } from '../config/schema.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { getSessionConfig } from '../storage/sqlite/config-repository.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { getUserProfileSnapshot } from '../user-model/profile.js';

import { personalAgentId } from './identity.js';

export { personalAgentId } from './identity.js';

export type PersonalAgentState = 'provisioning' | 'ready' | 'error';
export type PersonalAppearance = 'loopi' | 'loopi-curious' | 'loopi-care' | 'custom';

export interface PersonalAgentRecord {
  ownerId: string;
  agentId: string;
  conversationId: string;
  transcriptId?: string;
  state: PersonalAgentState;
  displayName: string;
  userCallName: string | null;
  appearance: PersonalAppearance;
  voicePreference: { provider: string; model: string; voice: string } | null;
  voiceCallPreferences: VoiceCallPreferences;
  messageReactionsEnabled?: boolean;
  revision: number;
  errorMessage: string | null;
}

export function personalConversationId(ownerId: string): string {
  const hash = createHash('sha256').update(`personal-conversation:${ownerId}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function resolveMessageReactionsEnabled(preference: boolean | undefined, config: Config | undefined): boolean {
  return preference ?? (config?.experimental?.personalAgentMessageReactions === true);
}

type PersonalSession = { conversation_id: string; agent_id: string; active_transcript_id: string | null; custom_data_json: string | null };

function personalSession(column: 'agent_id' | 'conversation_id', value: string): PersonalSession | null {
  if (!isXopcDatabaseOpen()) return null;
  const row = getSqliteDatabase().prepare(`SELECT conversation_id, agent_id, active_transcript_id, custom_data_json
    FROM sessions WHERE ${column} = ? AND json_extract(custom_data_json, '$.personalAgent') = 1
    ORDER BY created_at LIMIT 1`).get(value) as PersonalSession | undefined;
  return row ?? null;
}

function appearanceFrom(agent: StoredAgent): PersonalAppearance {
  const avatar = agent.profile?.avatar;
  if (avatar === 'xopc:custom') return 'custom';
  if (avatar === 'xopc:loopi:curious' || avatar === 'xopc:loopi:listen' || (!avatar && agent.profile?.emoji === '☁')) return 'loopi-curious';
  if (avatar === 'xopc:loopi:care' || (!avatar && agent.profile?.emoji === '◕')) return 'loopi-care';
  return 'loopi';
}

function toRecord(ownerId: string, agent: StoredAgent, session: PersonalSession | null): PersonalAgentRecord {
  const config = session ? getSessionConfig(session.conversation_id) : null;
  const ready = agent.provisioningState === 'ready' && session && config?.fixedModel;
  return {
    ownerId,
    agentId: agent.id,
    conversationId: session?.conversation_id ?? personalConversationId(ownerId),
    ...(session?.active_transcript_id ? { transcriptId: session.active_transcript_id } : {}),
    state: agent.provisioningState === 'error' ? 'error' : ready ? 'ready' : 'provisioning',
    displayName: agent.profile?.name ?? 'Ada',
    userCallName: getUserProfileSnapshot().callName ?? null,
    appearance: appearanceFrom(agent),
    voicePreference: agent.profile?.voicePreference ?? null,
    voiceCallPreferences: agent.profile?.voiceCallPreferences ?? { openingGreetingEnabled: true },
    messageReactionsEnabled: agent.profile?.messageReactionsEnabled,
    revision: agent.revision,
    errorMessage: agent.provisioningError ?? null,
  };
}

export const DEFAULT_PERSONAL_OWNER_ID = 'local-owner';

export function resolvePersonalOwnerId(explicitOwnerId?: string): string {
  if (typeof explicitOwnerId === 'string' && explicitOwnerId.trim()) {
    return explicitOwnerId.trim();
  }
  if (!isXopcDatabaseOpen()) {
    return DEFAULT_PERSONAL_OWNER_ID;
  }
  const db = getSqliteDatabase();
  const session = db.prepare(`
    SELECT custom_data_json
    FROM sessions
    WHERE json_extract(custom_data_json, '$.personalAgent') = 1
    ORDER BY created_at ASC
    LIMIT 1
  `).get() as { custom_data_json: string | null } | undefined;
  if (session?.custom_data_json) {
    try {
      const parsed = JSON.parse(session.custom_data_json) as { ownerId?: unknown };
      if (typeof parsed.ownerId === 'string' && parsed.ownerId.trim()) {
        return parsed.ownerId.trim();
      }
    } catch {
      // Ignore malformed session custom_data_json and continue fallback lookup.
    }
  }
  const threadOwner = db.prepare(`
    SELECT owner_id FROM personal_attention_threads ORDER BY updated_at DESC LIMIT 1
  `).get() as { owner_id?: string } | undefined;
  if (threadOwner?.owner_id?.trim()) {
    return threadOwner.owner_id.trim();
  }
  return DEFAULT_PERSONAL_OWNER_ID;
}

export function getPersonalAgent(ownerId: string): PersonalAgentRecord | null {
  if (!isXopcDatabaseOpen()) return null;
  const agent = new AgentCatalogRepository().get(personalAgentId(ownerId));
  return agent ? toRecord(ownerId, agent, personalSession('agent_id', agent.id)) : null;
}

export function getPersonalAgentByConversation(conversationId: string): PersonalAgentRecord | null {
  const session = personalSession('conversation_id', conversationId);
  if (!session) return null;
  const agent = new AgentCatalogRepository().get(session.agent_id);
  if (!agent) return null;
  let ownerId = DEFAULT_PERSONAL_OWNER_ID;
  if (session.custom_data_json) {
    try {
      const parsed = JSON.parse(session.custom_data_json) as { ownerId?: unknown };
      if (typeof parsed.ownerId === 'string' && parsed.ownerId.trim()) ownerId = parsed.ownerId.trim();
    } catch { /* ignore invalid custom_data_json */ }
  }
  return agent.id === personalAgentId(ownerId) ? toRecord(ownerId, agent, session) : null;
}

export function isPersonalConversation(conversationId: string): boolean {
  if (!isXopcDatabaseOpen()) return false;
  const session = personalSession('conversation_id', conversationId);
  if (!session) return false;
  let ownerId = DEFAULT_PERSONAL_OWNER_ID;
  if (session.custom_data_json) {
    try {
      const parsed = JSON.parse(session.custom_data_json) as { ownerId?: unknown };
      if (typeof parsed.ownerId === 'string' && parsed.ownerId.trim()) ownerId = parsed.ownerId.trim();
    } catch { /* ignore invalid custom_data_json */ }
  }
  return session.agent_id === personalAgentId(ownerId);
}

export function isPersonalDelegatedTask(taskId: string): boolean {
  if (!isXopcDatabaseOpen()) return false;
  const origin = getSqliteDatabase().prepare('SELECT conversation_id FROM task_origin_links WHERE task_id = ?')
    .get(taskId)?.conversation_id;
  return typeof origin === 'string' && isPersonalConversation(origin);
}

export function getCurrentPersonalTranscriptId(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): string | null {
  return readCurrentTranscriptId(db, conversationId);
}

export function readPersonalConversationRuntimeState(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { revision: number; idle: boolean } {
  const runtime = db.prepare(
    'SELECT revision, active_run_id FROM session_input_runtime WHERE conversation_id = ?',
  ).get(conversationId) as { revision: number; active_run_id: string | null } | undefined;
  const pending = db.prepare(
    `SELECT 1 FROM session_inputs WHERE conversation_id = ?
     AND status IN ('queued','running','injecting') LIMIT 1`,
  ).get(conversationId);
  const preparation = db.prepare(
    'SELECT state FROM session_preparations WHERE conversation_id = ?',
  ).get(conversationId) as { state: string } | undefined;
  return {
    revision: runtime?.revision ?? 0,
    idle: !runtime?.active_run_id && !pending && (!preparation || preparation.state === 'ready'),
  };
}

export function readPersonalUnreadSnapshotRow(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { transcriptId: string; lastSeq: number; unreadCount: number } | null {
  const session = db.prepare(
    `SELECT active_transcript_id AS transcriptId,
      json_extract(custom_data_json, '$.personalRead.transcriptId') AS readTranscriptId,
      json_extract(custom_data_json, '$.personalRead.lastSeq') AS readSeq
     FROM sessions WHERE conversation_id = ?`,
  ).get(conversationId) as
    | { transcriptId: string; readTranscriptId: string | null; readSeq: number | null }
    | undefined;
  if (!session?.transcriptId) return null;
  const readSeq = session.readTranscriptId === session.transcriptId ? session.readSeq ?? 0 : 0;
  const result = db.prepare(
    `SELECT (SELECT COALESCE(MAX(seq), 0) FROM transcript_entries WHERE transcript_id = ?) AS lastSeq,
      COUNT(*) AS unreadCount FROM transcript_entries
      WHERE transcript_id = ? AND seq > ? AND (
        (role = 'assistant' AND COALESCE(json_extract(payload_json, '$.metadata.hiddenFromClient'), 0) != 1
          AND COALESCE(json_extract(payload_json, '$.stopReason'), '') != 'toolUse'
          AND EXISTS (SELECT 1 FROM json_each(payload_json, '$.content')
            WHERE json_extract(value, '$.type') = 'text' AND length(trim(json_extract(value, '$.text'))) > 0))
        OR (json_extract(payload_json, '$.customType') = 'personal_proactive_message')
        OR (json_extract(payload_json, '$.customType') = ?
          AND json_extract(payload_json, '$.details.deliveryId') LIKE 'reply:%')
      )`,
  ).get(session.transcriptId, session.transcriptId, readSeq, TASK_RESULT_DELIVERY_TYPE) as {
    lastSeq: number;
    unreadCount: number;
  };
  return { transcriptId: session.transcriptId, ...result };
}

export function updatePersonalReadCursor(
  conversationId: string,
  transcriptId: string,
  lastSeq: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `UPDATE sessions SET custom_data_json = json_set(COALESCE(custom_data_json, '{}'),
      '$.personalRead', json_object('transcriptId', ?, 'lastSeq', ?))
      WHERE conversation_id = ? AND active_transcript_id = ?
        AND ? <= (SELECT COALESCE(MAX(seq), 0) FROM transcript_entries WHERE transcript_id = ?)
        AND (COALESCE(json_extract(custom_data_json, '$.personalRead.transcriptId'), '') != ?
          OR COALESCE(json_extract(custom_data_json, '$.personalRead.lastSeq'), 0) <= ?)`,
  ).run(transcriptId, lastSeq, conversationId, transcriptId, lastSeq, transcriptId, transcriptId, lastSeq);
}

export function isPersonalAgentOriginTask(
  taskId: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      `SELECT 1 FROM task_origin_links o
       JOIN sessions s ON s.conversation_id = o.conversation_id
       WHERE o.task_id = ? AND json_extract(s.custom_data_json, '$.personalAgent') = 1`,
    ).get(taskId),
  );
}

export function hasPersonalWorkerSession(
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      `SELECT o.task_id FROM task_sessions w
       JOIN task_origin_links o ON o.task_id = w.task_id
       JOIN sessions s ON s.conversation_id = o.conversation_id
       WHERE w.conversation_id = ? AND json_extract(s.custom_data_json, '$.personalAgent') = 1 LIMIT 1`,
    ).get(conversationId),
  );
}

export function findDeliveredPersonalReplyRow(
  deliveryId: string,
  conversationId: string,
  db: DatabaseSync = getSqliteDatabase(),
): { reply_text: string | null; reply_status: string; payload_json: string } | undefined {
  return db.prepare(
    `SELECT reply_text, reply_status, payload_json FROM task_result_deliveries
     WHERE delivery_id = ? AND conversation_id = ?`,
  ).get(deliveryId, conversationId) as
    | { reply_text: string | null; reply_status: string; payload_json: string }
    | undefined;
}

export function hasDelegatedOriginRun(
  conversationId: string,
  runId: string,
  db: DatabaseSync = getSqliteDatabase(),
): boolean {
  return Boolean(
    db.prepare(
      `SELECT 1 FROM task_origin_links o
       JOIN session_inputs i ON i.id = o.request_input_id
       WHERE o.conversation_id = ? AND i.run_id = ? LIMIT 1`,
    ).get(conversationId, runId),
  );
}

export function clearPersonalConversationStateOnReset(
  conversationId: string,
  now: number,
  db: DatabaseSync = getSqliteDatabase(),
): void {
  db.prepare(
    `UPDATE sessions
     SET custom_data_json = json_remove(COALESCE(custom_data_json, '{}'), '$.personalRead')
     WHERE conversation_id = ?`,
  ).run(conversationId);
  db.prepare(
    `UPDATE personal_attention_threads
     SET status = 'expired',
         terminal_reason = CASE WHEN follow_up_mode = 'one_shot' THEN 'conversation_reset' ELSE terminal_reason END,
         next_check_at = NULL,
         revision = revision + 1,
         updated_at = ?
     WHERE conversation_id = ? AND status IN ('candidate', 'active', 'paused')`,
  ).run(now, conversationId);
  db.prepare(
    `UPDATE personal_wakeups
     SET status = 'cancelled', lease_until = 0
     WHERE thread_id IN (SELECT id FROM personal_attention_threads WHERE conversation_id = ?)
       AND status IN ('pending', 'evaluating')`,
  ).run(conversationId);
  db.prepare(
    `UPDATE personal_outreach
     SET state = 'stale', text = NULL
     WHERE conversation_id = ? AND state IN ('decided', 'ready')`,
  ).run(conversationId);
}
