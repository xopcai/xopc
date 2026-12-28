import {
  parseTurnOutcome,
  PROACTIVE_MESSAGE_TYPE,
  TASK_RESULT_DELIVERY_TYPE,
} from '@xopcai/gateway-contract';

import { getSessionMetadata, getCurrentTranscriptId } from '../../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { getSessionInputState } from '../../storage/sqlite/session-input-repository.js';
import { getActiveConnectionWait } from '../../storage/sqlite/connection-wait-repository.js';
import { getActiveClarification } from '../../storage/sqlite/clarification-wait-repository.js';
import { buildSessionContextForLlm, buildSessionDisplayMessages, isTranscriptCustomMessageEntry, type TranscriptStoredRow } from '../../session/session-context-for-llm.js';

export type SuggestionTurnOutcome = {
  status: 'succeeded' | 'partial' | 'failed';
  changedFileCount?: number;
  passedCheckCount?: number;
  failedChecks?: string[];
};

export type SuggestionSnapshot = {
  conversationId: string;
  transcriptId: string;
  sourceRunId: string;
  inputRevision: number;
  transcriptCursor: number;
  agentId: string;
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
  latestTurnOutcome?: SuggestionTurnOutcome;
};

function readLatestTurnOutcome(
  transcriptId: string,
  afterSeq: number,
  sourceRunId: string,
): SuggestionTurnOutcome | undefined {
  const db = getSqliteDatabase();
  const rows = db.prepare(`SELECT payload_json FROM transcript_entries
    WHERE transcript_id = ? AND seq > ? AND (role IS NULL OR role = 'custom')
      AND json_extract(payload_json, '$.customType') = 'turn_outcome'
    ORDER BY seq DESC LIMIT 4`).all(transcriptId, afterSeq) as Array<{ payload_json: string }>;
  if (!rows.length) return undefined;

  let matched: ReturnType<typeof parseTurnOutcome> = null;
  for (const row of rows) {
    try {
      const parsedRow = JSON.parse(row.payload_json) as { data?: unknown };
      const outcome = parseTurnOutcome(parsedRow.data);
      if (!outcome) continue;
      if (outcome.runId === sourceRunId) {
        matched = outcome;
        break;
      }

    } catch {
      continue;
    }
  }
  if (!matched) return undefined;

  const changedFileCount = matched.changeSet?.files.length ?? 0;
  const passedCheckCount = matched.evidence.filter(e => e.status === 'passed').length;
  const failedChecks = matched.evidence
    .filter(e => e.status === 'failed')
    .map(e => e.label.replace(/[\r\n]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 3);

  if (matched.status === 'succeeded' && changedFileCount === 0 && passedCheckCount === 0 && failedChecks.length === 0) {
    return undefined;
  }

  return {
    status: matched.status,
    ...(changedFileCount > 0 ? { changedFileCount } : {}),
    ...(passedCheckCount > 0 ? { passedCheckCount } : {}),
    ...(failedChecks.length > 0 ? { failedChecks } : {}),
  };
}

export function readSuggestionSnapshot(
  conversationId: string,
): SuggestionSnapshot | null {
  const metadata = getSessionMetadata(conversationId);
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!metadata || !transcriptId || metadata.sessionType !== 'chat') return null;
  const db = getSqliteDatabase();
  if (getActiveConnectionWait(conversationId) || getActiveClarification(conversationId)) return null;
  const state = getSessionInputState(conversationId);
  if (state.activeRunId || state.inputs.some(input => ['queued', 'running', 'injecting'].includes(input.status))
    || (state.preparation && state.preparation.state !== 'ready')) return null;
  if (db.prepare(`SELECT 1 FROM session_inputs WHERE conversation_id = ? AND status IN ('queued','running','injecting') LIMIT 1`).get(conversationId)) return null;
  const last = db.prepare(`SELECT run_id, status, expected_transcript_id, origin_json, updated_at_ms FROM session_inputs
    WHERE conversation_id = ? AND run_id IS NOT NULL ORDER BY updated_at_ms DESC, rowid DESC LIMIT 1`)
    .get(conversationId) as { run_id: string; status: string; expected_transcript_id: string | null; origin_json: string; updated_at_ms: number } | undefined;
  if (!last || last.status !== 'completed' || (last.expected_transcript_id && last.expected_transcript_id !== transcriptId)) return null;
  const origin = JSON.parse(last.origin_json) as { type: string; channel?: string };
  if (origin.type !== 'endpoint' && !(origin.type === 'channel' && origin.channel === 'webchat')) return null;
  // Anchor each pair on a user row. A tool loop can produce arbitrarily many assistant rows.
  const users = db.prepare(`SELECT seq, payload_json FROM transcript_entries
    WHERE transcript_id = ? AND entry_kind = 'message' AND role = 'user' ORDER BY seq DESC LIMIT 3`)
    .all(transcriptId) as Array<{ seq: number; payload_json: string }>;
  if (!users.length) return null;
  const reply = db.prepare(`SELECT seq, payload_json FROM transcript_entries
    WHERE transcript_id = ? AND seq > ? AND seq < ? AND entry_kind = 'message' AND (
      (role = 'assistant' AND coalesce(json_extract(payload_json, '$.stopReason'), '') NOT IN ('toolUse','aborted','error')
        AND ((json_type(payload_json, '$.content') = 'text' AND trim(json_extract(payload_json, '$.content')) <> '')
          OR (json_type(payload_json, '$.content') = 'array' AND EXISTS (
            SELECT 1 FROM json_each(payload_json, '$.content') WHERE type = 'object' AND json_extract(value, '$.type') = 'text'
            AND trim(json_extract(value, '$.text')) <> '')
          AND NOT EXISTS (SELECT 1 FROM json_each(payload_json, '$.content')
            WHERE type = 'object' AND json_extract(value, '$.type') = 'toolCall'))))
      OR (role IS NULL OR role = 'custom') AND json_extract(payload_json, '$.customType') IN (?, ?)
    ) ORDER BY seq DESC LIMIT 1`);
  let transcriptCursor = 0;
  const messages: SuggestionSnapshot['messages'] = [];
  for (const [index, user] of users.entries()) {
    const answer = reply.get(transcriptId, user.seq, users[index - 1]?.seq ?? Number.MAX_SAFE_INTEGER,
      TASK_RESULT_DELIVERY_TYPE, PROACTIVE_MESSAGE_TYPE) as { seq: number; payload_json: string } | undefined;
    if (!answer) {
      if (index === 0) return null;
      continue;
    }
    const rows = [user, answer].flatMap<TranscriptStoredRow>(row => {
      const stored = JSON.parse(row.payload_json) as TranscriptStoredRow;
      return isTranscriptCustomMessageEntry(stored) ? buildSessionDisplayMessages([stored]) : [stored];
    });
    const pair = buildSessionContextForLlm(rows).flatMap<SuggestionSnapshot['messages'][number]>(message => {
      if (message.role !== 'user' && message.role !== 'assistant') return [];
      const text = (typeof message.content === 'string' ? message.content : message.content
        .flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')).trim();
      if (!text) return [];
      if (index === 0 && message.role === 'assistant') {
        // Preserve more of the tail on the latest reply so next-step recommendations and open questions stay intact.
        return [{ role: message.role, text: text.length > 1600 ? text.slice(0, 500) + '…' + text.slice(-1099) : text }];
      }
      // Preserve final conclusions and questions at the end of long replies.
      return [{ role: message.role, text: text.length > 1600 ? text.slice(0, 800) + '…' + text.slice(-799) : text }];
    });
    if (pair.length !== 2 || pair[0].role !== 'user' || pair[1].role !== 'assistant') {
      if (index === 0) return null;
      continue;
    }
    if (index > 0 && JSON.stringify([...pair, ...messages]).length > 6000) break;
    messages.unshift(...pair);
    if (index === 0) transcriptCursor = answer.seq;
  }

  const latestTurnOutcome = readLatestTurnOutcome(transcriptId, users[0]!.seq, last.run_id);

  return { conversationId, transcriptId, sourceRunId: last.run_id, inputRevision: state.revision,
    transcriptCursor, agentId: metadata.agentId, messages, latestTurnOutcome };
}
