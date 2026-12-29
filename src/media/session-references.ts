import { rmSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';

import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  TASK_RESULT_DELIVERY_TYPE,
  TurnOutcomeDeliverableSchema,
  parseTaskResultDelivery,
  parseTurnOutcome,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase, isXopcDatabaseOpen, runSqliteWriteTransaction } from '../storage/sqlite/index.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { isAvailableDeliverable } from '../tasks/task-deliverables.js';
import { BROWSER_SCREENSHOT_FILE_PREFIX, deleteS3MediaObject, isS3MediaStorageEnabled } from './blob-storage.js';
import { resolveMediaBufferPath } from './store.js';
import { tryParseMediaUri } from './uri.js';

function collectFromValue(value: unknown, out: Set<string>, seen: WeakSet<object>): void {
  if (!value) return;
  if (typeof value === 'string') {
    if (value.startsWith('media://')) out.add(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return;
    seen.add(value);
    for (const item of value) collectFromValue(item, out, seen);
    return;
  }
  if (typeof value !== 'object') return;

  if (seen.has(value)) return;
  seen.add(value);
  const record = value as Record<string, unknown>;
  for (const nested of Object.values(record)) {
    collectFromValue(nested, out, seen);
  }
}

export function collectMediaUrisFromValues(values: readonly unknown[]): Set<string> {
  const out = new Set<string>();
  const seen = new WeakSet<object>();
  for (const value of values) collectFromValue(value, out, seen);
  return out;
}

export function collectMediaUrisFromMessages(messages: readonly AgentMessage[]): Set<string> {
  return collectMediaUrisFromValues(messages);
}

export function messagesReferenceMediaUri(messages: readonly AgentMessage[], uri: string): boolean {
  return collectMediaUrisFromMessages(messages).has(uri.trim());
}

/** Published task results are display rows, so they are absent from provider history. */
export function taskResultReferencesMediaUri(conversationId: string, uri: string): boolean {
  const escaped = JSON.stringify(uri.trim()).replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
  const rows = getSqliteDatabase().prepare(`SELECT e.payload_json FROM transcript_entries e
    JOIN transcripts t ON t.transcript_id = e.transcript_id
    JOIN sessions s ON s.conversation_id = t.conversation_id
    WHERE s.conversation_id = ? AND e.payload_json LIKE ? ESCAPE '\\'`)
    .all(conversationId, `%${escaped}%`) as Array<{ payload_json: string }>;
  return rows.some(row => {
    const value = JSON.parse(row.payload_json) as { customType?: string; details?: unknown };
    if (value.customType !== TASK_RESULT_DELIVERY_TYPE) return false;
    const delivery = parseTaskResultDelivery(value.details);
    return delivery?.conversationId === conversationId && delivery.outcome.deliverables.some(item =>
      item.availability === 'available' && item.uri === uri.trim());
  });
}

/** External/fallback turn outcomes persist deliverables in `customType: 'turn_outcome'` rows. */
export function turnOutcomeReferencesMediaUri(conversationId: string, uri: string): boolean {
  const normalized = uri.trim();
  if (!normalized || !isXopcDatabaseOpen()) return false;
  const escaped = JSON.stringify(normalized).replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
  const rows = getSqliteDatabase().prepare(`SELECT e.payload_json FROM transcript_entries e
    JOIN transcripts t ON t.transcript_id = e.transcript_id
    JOIN sessions s ON s.conversation_id = t.conversation_id
    WHERE s.conversation_id = ? AND e.payload_json LIKE ? ESCAPE '\\'`)
    .all(conversationId, `%${escaped}%`) as Array<{ payload_json: string }>;
  return rows.some((row) => {
    try {
      const value = JSON.parse(row.payload_json) as { type?: string; customType?: string; data?: unknown };
      if (value.type !== 'custom' || value.customType !== 'turn_outcome') return false;
      const outcome = parseTurnOutcome(value.data);
      return Boolean(outcome?.deliverables.some((item) => item.availability === 'available' && item.uri === normalized));
    } catch {
      return false;
    }
  });
}

export function taskOutcomeReferencesMediaUri(taskId: string, uri: string): boolean {
  const rows = getSqliteDatabase().prepare(`SELECT item.value AS artifact FROM task_runs run
    JOIN task_run_outcomes outcome ON outcome.task_run_id = run.run_id
    JOIN json_each(outcome.outcome_json, '$.deliverables') item
    WHERE run.task_id = ? AND json_extract(item.value, '$.uri') = ?`).iterate(taskId, uri.trim()) as Iterable<{ artifact: string }>;
  const now = Date.now();
  for (const { artifact } of rows) {
    const parsed = TurnOutcomeDeliverableSchema.safeParse(JSON.parse(artifact));
    if (parsed.success && isAvailableDeliverable(parsed.data, now)) return true;
  }
  return false;
}

const IMAGE_ARTIFACT_ID_RE = /^image-([a-f0-9]{64})-\d+\.[a-z0-9]+$/i;
const MAX_TRACKED_SCREENSHOT_CONVERSATIONS = 200;
const MAX_TRACKED_SCREENSHOTS_PER_CONVERSATION = 32;
const recentBrowserScreenshotsByConversation = new Map<string, Map<string, string | null>>();

function currentTranscriptIdOrNull(conversationId: string): string | null {
  if (!isXopcDatabaseOpen()) return null;
  try {
    return readCurrentTranscriptId(getSqliteDatabase(), conversationId) ?? null;
  } catch {
    return null;
  }
}

/**
 * Record a conversation-scoped saved browser screenshot URI so same-turn `send_media`
 * and `/api/media/read` requests can authorize it before the transcript row is flushed.
 * Bound to the active `transcriptId` when SQLite is open so session resets/deletes
 * immediately invalidate prior entries.
 */
export function recordConversationBrowserScreenshotUri(conversationId: string, uri: string): void {
  const conv = conversationId.trim();
  const normalized = uri.trim();
  if (!conv || !normalized) return;
  const parsed = tryParseMediaUri(normalized);
  if (parsed?.bucket !== 'outbound' || !parsed.id.startsWith(BROWSER_SCREENSHOT_FILE_PREFIX)) return;

  const transcriptId = currentTranscriptIdOrNull(conv);
  let map = recentBrowserScreenshotsByConversation.get(conv);
  if (map) {
    recentBrowserScreenshotsByConversation.delete(conv);
  } else {
    map = new Map<string, string | null>();
  }
  map.delete(normalized);
  map.set(normalized, transcriptId);
  while (map.size > MAX_TRACKED_SCREENSHOTS_PER_CONVERSATION) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  recentBrowserScreenshotsByConversation.set(conv, map);
  while (recentBrowserScreenshotsByConversation.size > MAX_TRACKED_SCREENSHOT_CONVERSATIONS) {
    const oldestConv = recentBrowserScreenshotsByConversation.keys().next().value;
    if (oldestConv === undefined) break;
    recentBrowserScreenshotsByConversation.delete(oldestConv);
  }
}

export function clearConversationBrowserScreenshotUris(conversationId?: string): void {
  if (conversationId) {
    recentBrowserScreenshotsByConversation.delete(conversationId.trim());
  } else {
    recentBrowserScreenshotsByConversation.clear();
  }
}

export function browserScreenshotReferencesMediaUri(conversationId: string, uri: string): boolean {
  const conv = conversationId.trim();
  const normalized = uri.trim();
  if (!conv || !normalized) return false;
  const parsed = tryParseMediaUri(normalized);
  if (parsed?.bucket !== 'outbound' || !parsed.id.startsWith(BROWSER_SCREENSHOT_FILE_PREFIX)) return false;

  const tracked = recentBrowserScreenshotsByConversation.get(conv);
  if (tracked?.has(normalized)) {
    const recordedTranscriptId = tracked.get(normalized) ?? null;
    if (!isXopcDatabaseOpen() || recordedTranscriptId === null) {
      return true;
    }
    const activeTranscriptId = currentTranscriptIdOrNull(conv);
    if (activeTranscriptId && activeTranscriptId === recordedTranscriptId) {
      return true;
    }
    tracked.delete(normalized);
  }
  if (!isXopcDatabaseOpen()) return false;
  const escaped = JSON.stringify(normalized).replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
  const row = getSqliteDatabase().prepare(
    `SELECT 1 AS referenced FROM transcript_entries e
     JOIN transcripts t ON t.transcript_id = e.transcript_id
     JOIN sessions s ON s.conversation_id = t.conversation_id AND s.active_transcript_id = t.transcript_id
     WHERE s.conversation_id = ? AND e.payload_json LIKE ? ESCAPE '\\'
     LIMIT 1`,
  ).get(conv, `%${escaped}%`) as { referenced?: number } | undefined;
  return row?.referenced === 1;
}

export function imageGenerationReferencesMediaUri(conversationId: string, uri: string): boolean {
  const normalized = uri.trim();
  const parsed = tryParseMediaUri(normalized);
  if (parsed?.bucket !== 'outbound') return false;
  const jobId = IMAGE_ARTIFACT_ID_RE.exec(parsed.id)?.[1];
  if (!jobId || !isXopcDatabaseOpen()) return false;
  const row = getSqliteDatabase().prepare(
    `SELECT artifacts_json FROM image_generation_jobs
     WHERE conversation_id = ? AND id = ? AND state = 'completed'`,
  ).get(conversationId, jobId) as { artifacts_json?: string } | undefined;
  if (!row?.artifacts_json) return false;
  try {
    const artifacts = JSON.parse(row.artifacts_json) as Array<{ mediaUri?: unknown }>;
    return Array.isArray(artifacts) && artifacts.some((item) => item?.mediaUri === normalized);
  } catch {
    return false;
  }
}

/**
 * A media object remains live while any non-deleted session references it,
 * including archived transcripts retained by a reset of that session key.
 */
export function isMediaUriReferencedByLiveSession(uri: string): boolean {
  const normalized = uri.trim();
  const media = tryParseMediaUri(normalized);
  if (media?.bucket === 'outbound') {
    const db = getSqliteDatabase();
    if (db.prepare('SELECT 1 FROM space_versions WHERE media_id = ? LIMIT 1').get(media.id)) return true;
    const musicId = /^music-([a-f0-9-]+)\.mp3$/i.exec(media.id)?.[1];
    const videoId = /^wan-([a-f0-9-]+)\.mp4$/i.exec(media.id)?.[1];
    const imageId = IMAGE_ARTIFACT_ID_RE.exec(media.id)?.[1];
    if (musicId && db.prepare("SELECT 1 FROM music_generation_jobs WHERE id = ? AND state = 'completed'").get(musicId)) return true;
    if (videoId && db.prepare("SELECT 1 FROM video_generation_jobs WHERE id = ? AND state = 'completed'").get(videoId)) return true;
    if (imageId && db.prepare("SELECT 1 FROM image_generation_jobs WHERE id = ? AND state = 'completed'").get(imageId)) return true;
  }
  if (!normalized) return false;
  const escaped = JSON.stringify(normalized)
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_');
  const row = getSqliteDatabase()
    .prepare(
      `SELECT 1 AS referenced
       FROM transcript_entries e
       JOIN transcripts t ON t.transcript_id = e.transcript_id
       JOIN sessions s ON s.conversation_id = t.conversation_id
       WHERE e.payload_json LIKE ? ESCAPE '\\'
       UNION ALL
       SELECT 1 AS referenced FROM task_result_deliveries d
       JOIN sessions s ON s.conversation_id = d.conversation_id
       WHERE d.status IN ('pending', 'delivered', 'stale') AND d.payload_json LIKE ? ESCAPE '\\'
       UNION ALL
       SELECT 1 AS referenced FROM task_run_outcomes o
       WHERE o.outcome_json LIKE ? ESCAPE '\\'
       LIMIT 1`,
    )
    .get(`%${escaped}%`, `%${escaped}%`, `%${escaped}%`) as { referenced?: number } | undefined;
  return row?.referenced === 1;
}

export async function deleteMediaUris(uris: Iterable<string>, options?: { strict?: boolean }): Promise<void> {
  for (const uri of new Set(uris)) {
    const parsed = tryParseMediaUri(uri);
    if (!parsed) continue;
    try {
      let shouldDeleteRemote = false;
      runSqliteWriteTransaction(() => {
        if (!isMediaUriReferencedByLiveSession(uri)) {
          rmSync(resolveMediaBufferPath(parsed.id, parsed.bucket), { force: true });
          shouldDeleteRemote = true;
        }
      });
      if (shouldDeleteRemote && isS3MediaStorageEnabled()) {
        await deleteS3MediaObject({ bucket: parsed.bucket, id: parsed.id });
      }
    } catch (error) {
      if (options?.strict) throw error;
    }
  }
}

export async function deleteMediaForDeletedConversation(conversationId: string): Promise<void> {
  clearConversationBrowserScreenshotUris(conversationId);
  // Deletion archives transcript rows, so cleanup can read them after the HTTP response.
  await setImmediate();
  if (!isXopcDatabaseOpen()) return;
  const rows = getSqliteDatabase().prepare(
    `SELECT e.payload_json FROM transcripts t
     JOIN transcript_entries e ON e.transcript_id = t.transcript_id
     WHERE t.conversation_id = ? AND t.archive_reason IN ('delete', 'reset', 'stale')
       AND instr(e.payload_json, 'media://') > 0`,
  ).all(conversationId) as Array<{ payload_json: string }>;
  const uris = collectMediaUrisFromValues(rows.map((row) => JSON.parse(row.payload_json)));
  for (const uri of uris) {
    await setImmediate();
    if (!isXopcDatabaseOpen()) return;
    await deleteMediaUris([uri]);
  }
}

export async function deleteMediaUrisNoLongerReferenced(params: {
  removed: readonly AgentMessage[];
  remaining: readonly AgentMessage[];
}): Promise<void> {
  const removedUris = collectMediaUrisFromMessages(params.removed);
  if (removedUris.size === 0) return;

  const remainingUris = collectMediaUrisFromMessages(params.remaining);
  for (const uri of remainingUris) removedUris.delete(uri);
  await deleteMediaUris(removedUris);
}
