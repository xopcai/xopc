import { randomUUID } from 'node:crypto';
import type { NoteRecording, NoteRecordingSegment, NoteRecordingSource, NoteRecordingStatus } from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';

interface RecordingRow {
  id: string;
  note_id: string;
  clip_index: number;
  status: string;
  audio_attachment_id: string | null;
  mime_type: string | null;
  duration_ms: number;
  transcript_text: string;
  language: string | null;
  source: string;
  recorded_at: number;
  finished_at: number | null;
  created_at: number;
  updated_at: number;
}

interface SegmentRow {
  recording_id: string;
  sequence: number;
  started_at_ms: number;
  ended_at_ms: number;
  text: string;
  speaker_label: string | null;
}

function buildAudioUrl(noteId: string, recordingId: string, audioAttachmentId: string | null): string | undefined {
  if (!audioAttachmentId) return undefined;
  return `/api/notes/${encodeURIComponent(noteId)}/recordings/${encodeURIComponent(recordingId)}/audio`;
}

function mapSegment(row: SegmentRow): NoteRecordingSegment {
  return {
    sequence: row.sequence,
    startedAtMs: row.started_at_ms,
    endedAtMs: row.ended_at_ms,
    text: row.text,
    ...(row.speaker_label ? { speakerLabel: row.speaker_label } : {}),
  };
}

function mapRecording(row: RecordingRow, segments: NoteRecordingSegment[]): NoteRecording {
  return {
    id: row.id,
    noteId: row.note_id,
    clipIndex: row.clip_index,
    status: row.status as NoteRecordingStatus,
    ...(row.audio_attachment_id ? { audioAttachmentId: row.audio_attachment_id } : {}),
    ...(buildAudioUrl(row.note_id, row.id, row.audio_attachment_id)
      ? { audioUrl: buildAudioUrl(row.note_id, row.id, row.audio_attachment_id) }
      : {}),
    ...(row.mime_type ? { mimeType: row.mime_type } : {}),
    durationMs: row.duration_ms ?? 0,
    transcriptText: row.transcript_text ?? '',
    ...(row.language ? { language: row.language } : {}),
    source: (row.source as NoteRecordingSource) || 'web',
    recordedAt: row.recorded_at,
    ...(row.finished_at != null ? { finishedAt: row.finished_at } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    segments,
  };
}

function loadSegmentsByRecordingIds(recordingIds: string[]): Map<string, NoteRecordingSegment[]> {
  const result = new Map<string, NoteRecordingSegment[]>();
  if (!recordingIds.length) return result;
  const db = getSqliteDatabase();
  const placeholders = recordingIds.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT recording_id, sequence, started_at_ms, ended_at_ms, text, speaker_label
       FROM note_recording_segments
       WHERE recording_id IN (${placeholders})
       ORDER BY recording_id ASC, sequence ASC`,
    )
    .all(...recordingIds) as unknown as SegmentRow[];
  for (const row of rows) {
    const list = result.get(row.recording_id) ?? [];
    list.push(mapSegment(row));
    result.set(row.recording_id, list);
  }
  return result;
}

export function listNoteRecordings(noteId: string): NoteRecording[] {
  const db = getSqliteDatabase();
  const rows = db
    .prepare(
      `SELECT id, note_id, clip_index, status, audio_attachment_id, mime_type, duration_ms,
              transcript_text, language, source, recorded_at, finished_at, created_at, updated_at
       FROM note_recordings
       WHERE note_id = ?
       ORDER BY clip_index ASC`,
    )
    .all(noteId) as unknown as RecordingRow[];
  if (!rows.length) return [];
  const segMap = loadSegmentsByRecordingIds(rows.map((r) => r.id));
  return rows.map((row) => mapRecording(row, segMap.get(row.id) ?? []));
}

export function getNoteRecording(recordingId: string, noteId?: string): NoteRecording | null {
  const db = getSqliteDatabase();
  const row = (noteId
    ? db
        .prepare(
          `SELECT id, note_id, clip_index, status, audio_attachment_id, mime_type, duration_ms,
                  transcript_text, language, source, recorded_at, finished_at, created_at, updated_at
           FROM note_recordings
           WHERE id = ? AND note_id = ?`,
        )
        .get(recordingId, noteId)
    : db
        .prepare(
          `SELECT id, note_id, clip_index, status, audio_attachment_id, mime_type, duration_ms,
                  transcript_text, language, source, recorded_at, finished_at, created_at, updated_at
           FROM note_recordings
           WHERE id = ?`,
        )
        .get(recordingId)) as unknown as RecordingRow | undefined;
  if (!row) return null;
  const segMap = loadSegmentsByRecordingIds([row.id]);
  return mapRecording(row, segMap.get(row.id) ?? []);
}

export function createNoteRecording(input: {
  noteId: string;
  source?: NoteRecordingSource;
  language?: string;
  recordedAt?: number;
}): NoteRecording {
  const now = Date.now();
  const id = `rec_${randomUUID()}`;
  const recordedAt = input.recordedAt ?? now;
  const source: NoteRecordingSource = input.source ?? 'web';
  return runSqliteWriteTransaction((db) => {
    const nextRow = db
      .prepare(`SELECT COALESCE(MAX(clip_index), 0) + 1 AS next_clip FROM note_recordings WHERE note_id = ?`)
      .get(input.noteId) as { next_clip: number };
    const clipIndex = nextRow.next_clip;
    db.prepare(
      `INSERT INTO note_recordings (
        id, note_id, clip_index, status, audio_attachment_id, mime_type, duration_ms,
        transcript_text, language, source, recorded_at, finished_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'recording', NULL, NULL, 0, '', ?, ?, ?, NULL, ?, ?)`,
    ).run(id, input.noteId, clipIndex, input.language ?? null, source, recordedAt, now, now);
    return {
      id,
      noteId: input.noteId,
      clipIndex,
      status: 'recording',
      durationMs: 0,
      transcriptText: '',
      ...(input.language ? { language: input.language } : {}),
      source,
      recordedAt,
      createdAt: now,
      updatedAt: now,
      segments: [],
    };
  });
}

export function appendNoteRecordingSegment(input: {
  recordingId: string;
  sequence?: number;
  startedAtMs: number;
  endedAtMs: number;
  text: string;
  speakerLabel?: string;
  language?: string;
}): NoteRecordingSegment | null {
  const clean = input.text.trim();
  if (!clean) return null;
  const now = Date.now();
  return runSqliteWriteTransaction((db) => {
    const rec = db
      .prepare(`SELECT id, duration_ms, language FROM note_recordings WHERE id = ? AND status = 'recording'`)
      .get(input.recordingId) as { id: string; duration_ms: number; language: string | null } | undefined;
    if (!rec) return null;

    const seqRow = db
      .prepare(`SELECT COALESCE(MAX(sequence), -1) + 1 AS next_seq FROM note_recording_segments WHERE recording_id = ?`)
      .get(input.recordingId) as { next_seq: number };
    const sequence = input.sequence !== undefined && input.sequence >= seqRow.next_seq ? input.sequence : seqRow.next_seq;
    const startedAtMs = Math.max(0, Math.round(input.startedAtMs));
    const endedAtMs = Math.max(startedAtMs, Math.round(input.endedAtMs));

    db.prepare(
      `INSERT INTO note_recording_segments (recording_id, sequence, started_at_ms, ended_at_ms, text, speaker_label)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(recording_id, sequence) DO UPDATE SET
         started_at_ms = excluded.started_at_ms,
         ended_at_ms = excluded.ended_at_ms,
         text = excluded.text,
         speaker_label = excluded.speaker_label`,
    ).run(input.recordingId, sequence, startedAtMs, endedAtMs, clean, input.speakerLabel?.trim() || null);

    const allTexts = (db
      .prepare(`SELECT text FROM note_recording_segments WHERE recording_id = ? ORDER BY sequence ASC`)
      .all(input.recordingId) as Array<{ text: string }>)
      .map((r) => r.text.trim())
      .filter(Boolean)
      .join('\n');

    const nextDurationMs = Math.max(rec.duration_ms ?? 0, endedAtMs);
    const nextLanguage = input.language ?? rec.language;

    db.prepare(
      `UPDATE note_recordings
       SET transcript_text = ?, duration_ms = ?, language = ?, updated_at = ?
       WHERE id = ?`,
    ).run(allTexts, nextDurationMs, nextLanguage ?? null, now, input.recordingId);

    return {
      sequence,
      startedAtMs,
      endedAtMs,
      text: clean,
      ...(input.speakerLabel?.trim() ? { speakerLabel: input.speakerLabel.trim() } : {}),
    };
  });
}

export function finalizeNoteRecording(input: {
  recordingId: string;
  noteId: string;
  status?: NoteRecordingStatus;
  audioAttachmentId?: string;
  mimeType?: string;
  durationMs?: number;
  transcriptText?: string;
  language?: string;
  segments?: NoteRecordingSegment[];
}): NoteRecording | null {
  const now = Date.now();
  return runSqliteWriteTransaction((db) => {
    const existing = db
      .prepare(
        `SELECT id, note_id, clip_index, status, audio_attachment_id, mime_type, duration_ms,
                transcript_text, language, source, recorded_at, finished_at, created_at, updated_at
         FROM note_recordings
         WHERE id = ? AND note_id = ?`,
      )
      .get(input.recordingId, input.noteId) as unknown as RecordingRow | undefined;
    if (!existing) return null;

    if (input.segments && input.segments.length > 0) {
      db.prepare(`DELETE FROM note_recording_segments WHERE recording_id = ?`).run(input.recordingId);
      const insertStmt = db.prepare(
        `INSERT INTO note_recording_segments (recording_id, sequence, started_at_ms, ended_at_ms, text, speaker_label)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(recording_id, sequence) DO UPDATE SET
           started_at_ms = excluded.started_at_ms,
           ended_at_ms = excluded.ended_at_ms,
           text = excluded.text,
           speaker_label = excluded.speaker_label`,
      );
      const usedSequences = new Set<number>();
      let nextSeq = 0;
      input.segments.forEach((seg) => {
        const clean = seg.text.trim();
        if (!clean) return;
        const start = Math.max(0, Math.round(seg.startedAtMs));
        const end = Math.max(start, Math.round(seg.endedAtMs));
        let seq = typeof seg.sequence === 'number' && Number.isInteger(seg.sequence) && seg.sequence >= 0
          ? seg.sequence
          : nextSeq;
        while (usedSequences.has(seq)) seq += 1;
        usedSequences.add(seq);
        nextSeq = Math.max(nextSeq, seq + 1);
        insertStmt.run(input.recordingId, seq, start, end, clean, seg.speakerLabel?.trim() || null);
      });
    }

    const segmentRows = db
      .prepare(
        `SELECT recording_id, sequence, started_at_ms, ended_at_ms, text, speaker_label
         FROM note_recording_segments
         WHERE recording_id = ?
         ORDER BY sequence ASC`,
      )
      .all(input.recordingId) as unknown as SegmentRow[];

    const segments = segmentRows.map(mapSegment);
    const derivedFromSegments = segments.map((s) => s.text.trim()).filter(Boolean).join('\n');
    const transcriptText =
      (input.transcriptText !== undefined && input.transcriptText.trim())
      || derivedFromSegments
      || existing.transcript_text
      || '';

    const maxSegEnd = segments.reduce((max, s) => Math.max(max, s.endedAtMs), 0);
    const durationMs = Math.max(
      existing.duration_ms ?? 0,
      input.durationMs ?? 0,
      maxSegEnd,
    );
    const status: NoteRecordingStatus = input.status ?? 'ready';
    const audioAttachmentId = input.audioAttachmentId ?? existing.audio_attachment_id;
    const mimeType = input.mimeType ?? existing.mime_type;
    const language = input.language ?? existing.language;
    const finishedAt = existing.finished_at ?? now;

    db.prepare(
      `UPDATE note_recordings
       SET status = ?, audio_attachment_id = ?, mime_type = ?, duration_ms = ?,
           transcript_text = ?, language = ?, finished_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      status,
      audioAttachmentId ?? null,
      mimeType ?? null,
      durationMs,
      transcriptText,
      language ?? null,
      finishedAt,
      now,
      input.recordingId,
    );

    return mapRecording(
      {
        ...existing,
        status,
        audio_attachment_id: audioAttachmentId ?? null,
        mime_type: mimeType ?? null,
        duration_ms: durationMs,
        transcript_text: transcriptText,
        language: language ?? null,
        finished_at: finishedAt,
        updated_at: now,
      },
      segments,
    );
  });
}

export function deleteNoteRecordingRecord(recordingId: string, noteId: string): { deleted: boolean; audioAttachmentId?: string } {
  return runSqliteWriteTransaction((db) => {
    const row = db
      .prepare(`SELECT audio_attachment_id FROM note_recordings WHERE id = ? AND note_id = ?`)
      .get(recordingId, noteId) as { audio_attachment_id: string | null } | undefined;
    if (!row) return { deleted: false };
    db.prepare(`DELETE FROM note_recordings WHERE id = ? AND note_id = ?`).run(recordingId, noteId);
    return {
      deleted: true,
      ...(row.audio_attachment_id ? { audioAttachmentId: row.audio_attachment_id } : {}),
    };
  });
}
