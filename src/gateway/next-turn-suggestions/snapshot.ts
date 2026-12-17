import { createHash } from 'node:crypto';

import { PROACTIVE_MESSAGE_TYPE, TASK_RESULT_DELIVERY_TYPE } from '@xopcai/gateway-contract';

import { mediaGenerationPhase } from '../../media/generation-changes.js';
import { getSessionMetadata, getCurrentTranscriptId } from '../../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { getSessionInputState } from '../../storage/sqlite/session-input-repository.js';
import { getActiveConnectionWait } from '../../storage/sqlite/connection-wait-repository.js';
import { getActiveClarification } from '../../storage/sqlite/clarification-wait-repository.js';
import { buildSessionContextForLlm, buildSessionDisplayMessages, isTranscriptCustomMessageEntry, type TranscriptStoredRow } from '../../session/session-context-for-llm.js';
import { getVideoDraft } from '../../video-generation/drafts.js';

type MediaJob = { id: string; state: Parameters<typeof mediaGenerationPhase>[0] };
type SuggestionMedia = {
  id: string;
  kind: 'music' | 'video' | 'image';
  phase: ReturnType<typeof mediaGenerationPhase> | 'draft';
  title?: string;
  version?: number;
  draftRevision?: number;
  errorCode?: string;
};

export type SuggestionSnapshot = {
  conversationId: string; transcriptId: string; sourceRunId: string; inputRevision: number;
  transcriptCursor: number; agentId: string; messages: Array<{ role: 'user' | 'assistant'; text: string }>;
  media: SuggestionMedia[];
};

function readSuggestionMedia(conversationId: string, transcriptId: string): SuggestionMedia[] {
  const db = getSqliteDatabase();
  const music = db.prepare(`SELECT id, state, title, version_number, error_code FROM music_generation_jobs
    WHERE conversation_id = ? AND transcript_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 3`)
    .all(conversationId, transcriptId) as Array<MediaJob & { title: string; version_number: number; error_code: string | null }>;
  const images = db.prepare(`SELECT id, state, title, version_number, error_code FROM image_generation_jobs
    WHERE conversation_id = ? AND transcript_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 3`)
    .all(conversationId, transcriptId) as Array<MediaJob & { title: string; version_number: number; error_code: string | null }>;
  const videos = db.prepare(`SELECT id, state FROM video_generation_jobs
    WHERE conversation_id = ? AND transcript_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 3`)
    .all(conversationId, transcriptId) as MediaJob[];
  const media: SuggestionMedia[] = [
    ...music.map((job): SuggestionMedia => ({
      id: job.id,
      kind: 'music',
      phase: mediaGenerationPhase(job.state),
      title: job.title,
      version: job.version_number,
      ...(job.error_code && mediaGenerationPhase(job.state) === 'failed' ? { errorCode: job.error_code } : {}),
    })),
    ...images.map((job): SuggestionMedia => ({
      id: job.id,
      kind: 'image',
      phase: mediaGenerationPhase(job.state),
      title: job.title,
      version: job.version_number,
      ...(job.error_code && mediaGenerationPhase(job.state) === 'failed' ? { errorCode: job.error_code } : {}),
    })),
    ...videos.map((job): SuggestionMedia => ({ id: job.id, kind: 'video', phase: mediaGenerationPhase(job.state) })),
  ];
  const draft = getVideoDraft(conversationId, transcriptId);
  if (draft && !db.prepare('SELECT 1 FROM video_generation_jobs WHERE conversation_id = ? AND id = ?').get(conversationId, draft.id)) {
    media.push({ id: draft.id, kind: 'video', phase: 'draft', draftRevision: draft.revision });
  }
  return media;
}

/** Reads only this conversation; shared memory and tool results never enter the predictor. */
export function readSuggestionSnapshot(conversationId: string, onSkip?: (reason: string) => void): SuggestionSnapshot | null {
  const skip = (reason: string) => { onSkip?.(reason); return null; };
  const metadata = getSessionMetadata(conversationId);
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!metadata || !transcriptId || metadata.sessionType !== 'chat') return skip('not_chat');
  const db = getSqliteDatabase();
  if (getActiveConnectionWait(conversationId) || getActiveClarification(conversationId)) return skip('waiting');
  const state = getSessionInputState(conversationId);
  if (state.activeRunId || state.inputs.some(input => ['queued', 'running', 'injecting'].includes(input.status))
    || (state.preparation && state.preparation.state !== 'ready')) return skip('busy');
  if (db.prepare(`SELECT 1 FROM session_inputs WHERE conversation_id = ? AND status IN ('queued','running','injecting') LIMIT 1`).get(conversationId)) return skip('queued');
  const last = db.prepare(`SELECT run_id, status, expected_transcript_id, origin_json FROM session_inputs
    WHERE conversation_id = ? AND run_id IS NOT NULL ORDER BY updated_at_ms DESC, rowid DESC LIMIT 1`)
    .get(conversationId) as { run_id: string; status: string; expected_transcript_id: string | null; origin_json: string } | undefined;
  if (!last || last.status !== 'completed' || (last.expected_transcript_id && last.expected_transcript_id !== transcriptId)) return skip('not_completed');
  const origin = JSON.parse(last.origin_json) as { type: string; channel?: string };
  if (origin.type !== 'endpoint' && !(origin.type === 'channel' && origin.channel === 'webchat')) return skip('origin');
  // Anchor each pair on a user row. A tool loop can produce arbitrarily many assistant rows.
  const users = db.prepare(`SELECT seq, payload_json FROM transcript_entries
    WHERE transcript_id = ? AND entry_kind = 'message' AND role = 'user' ORDER BY seq DESC LIMIT 3`)
    .all(transcriptId) as Array<{ seq: number; payload_json: string }>;
  if (!users.length) return skip('missing_user');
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
      if (index === 0) return skip('missing_reply');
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
      // Preserve final conclusions and questions at the end of long replies.
      return text ? [{ role: message.role, text: text.length > 1600 ? text.slice(0, 800) + '…' + text.slice(-799) : text }] : [];
    });
    if (pair.length !== 2 || pair[0].role !== 'user' || pair[1].role !== 'assistant') {
      if (index === 0) return skip('missing_text');
      continue;
    }
    if (index > 0 && JSON.stringify([...pair, ...messages]).length > 6000) break;
    messages.unshift(...pair);
    if (index === 0) transcriptCursor = answer.seq;
  }
  return { conversationId, transcriptId, sourceRunId: last.run_id, inputRevision: state.revision,
    transcriptCursor, agentId: metadata.agentId, messages, media: readSuggestionMedia(conversationId, transcriptId) };
}

export function suggestionSnapshotKey(snapshot: SuggestionSnapshot, locale: string, modelRef: string | undefined): string {
  return createHash('sha256').update(JSON.stringify({ ...snapshot, locale, modelRef, version: 5 })).digest('hex');
}
