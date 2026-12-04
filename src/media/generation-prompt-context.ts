import { parseImageJobArtifacts } from '../image-generation/repository.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { getCurrentTranscriptId } from '../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { getVideoDraft } from '../video-generation/drafts.js';

interface MusicStatusRow {
  id: string;
  title: string;
  mode: string;
  version_number: number;
  state: string;
  duration_ms: number | null;
  error_code: string | null;
  error: string | null;
}

interface VideoStatusRow {
  id: string;
  state: string;
  duration: number;
  ratio: string;
  resolution: string;
  error: string | null;
}

interface ImageStatusRow {
  id: string;
  title: string;
  version_number: number;
  state: string;
  artifacts_json: string;
  error_code: string | null;
  error: string | null;
}

function compactText(raw: string | null | undefined, maxChars = 140): string | undefined {
  const cleaned = raw?.replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned;
}

function formatErrorSuffix(errorCode: string | null | undefined, error: string | null | undefined): string {
  const parts: string[] = [];
  if (errorCode) parts.push(`errorCode=${errorCode}`);
  const summary = compactText(error);
  if (summary) parts.push(`error=${JSON.stringify(summary)}`);
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/**
 * Builds a concise dynamic system-prompt snippet summarizing recent media generation
 * jobs and any pending video draft in the current transcript.
 *
 * Injected after the prompt cache boundary on each turn so the Agent always sees
 * authoritative terminal outcomes (completed / failed / submission_unknown) without
 * polluting transcript history or triggering extra LLM turns.
 */
export function buildMediaGenerationContextPrompt(conversationId: string): string {
  if (!conversationId || !isXopcDatabaseOpen()) return '';
  const transcriptId = getCurrentTranscriptId(conversationId);
  if (!transcriptId) return '';

  const lines: string[] = [];
  try {
    const db = getSqliteDatabase();

    const musicRows = db.prepare(`SELECT id, title, mode, version_number, state, duration_ms, error_code, error
      FROM music_generation_jobs
      WHERE conversation_id = ? AND transcript_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 4`)
      .all(conversationId, transcriptId) as unknown as MusicStatusRow[];
    for (const row of musicRows) {
      const duration = row.state === 'completed' && typeof row.duration_ms === 'number' && row.duration_ms > 0
        ? ` (${Math.round(row.duration_ms / 1000)}s)`
        : '';
      const err = row.state === 'failed' || row.state === 'submission_unknown'
        ? formatErrorSuffix(row.error_code, row.error)
        : '';
      lines.push(`- [music] v${row.version_number} ${JSON.stringify(row.title)} (id=${row.id}, mode=${row.mode}) — ${row.state}${duration}${err}`);
    }

    const imageRows = db.prepare(`SELECT id, title, version_number, state, artifacts_json, error_code, error
      FROM image_generation_jobs
      WHERE conversation_id = ? AND transcript_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 4`)
      .all(conversationId, transcriptId) as unknown as ImageStatusRow[];
    for (const row of imageRows) {
      const count = row.state === 'completed' ? parseImageJobArtifacts(row.artifacts_json).length : 0;
      const countLabel = count > 0 ? ` (${count} image${count > 1 ? 's' : ''})` : '';
      const err = row.state === 'failed' ? formatErrorSuffix(row.error_code, row.error) : '';
      lines.push(`- [image] v${row.version_number} ${JSON.stringify(row.title)} (id=${row.id}) — ${row.state}${countLabel}${err}`);
    }

    const videoRows = db.prepare(`SELECT id, state, duration, ratio, resolution, error
      FROM video_generation_jobs
      WHERE conversation_id = ? AND transcript_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT 4`)
      .all(conversationId, transcriptId) as unknown as VideoStatusRow[];
    const submittedVideoIds = new Set(videoRows.map(row => row.id));
    for (const row of videoRows) {
      const err = row.state === 'failed' || row.state === 'submission_unknown'
        ? formatErrorSuffix(undefined, row.error)
        : '';
      const durationLabel = row.duration === -1 ? 'auto' : `${row.duration}s`;
      lines.push(`- [video] (id=${row.id}, ${durationLabel} ${row.ratio} ${row.resolution}) — ${row.state}${err}`);
    }

    const draft = getVideoDraft(conversationId, transcriptId);
    if (draft && !submittedVideoIds.has(draft.id)) {
      const exists = db.prepare('SELECT 1 FROM video_generation_jobs WHERE conversation_id = ? AND id = ?')
        .get(conversationId, draft.id);
      if (!exists) {
        const durationLabel = draft.duration === -1 ? 'auto' : `${draft.duration}s`;
        const summary = compactText(draft.summary, 90);
        lines.push(
          `- [video draft] (id=${draft.id}, rev=${draft.revision}, ${durationLabel} ${draft.ratio} ${draft.resolution}`
          + `${summary ? `, scene=${JSON.stringify(summary)}` : ''}) — awaiting user confirmation`,
        );
      }
    }
  } catch {
    return '';
  }

  if (lines.length === 0) return '';
  return [
    '## Recent Media Generation Status (This Conversation)',
    'Authoritative live status from the host (supersedes earlier `queued` tool receipts; never claim a failed or pending job succeeded):',
    ...lines,
  ].join('\n');
}
