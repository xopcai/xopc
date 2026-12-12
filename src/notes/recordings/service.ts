import type { NoteRecording, NoteRecordingSegment, NoteRecordingSource } from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import { syncNoteRecordingsIndex } from '../../storage/sqlite/notes-repository.js';
import { createLogger } from '../../utils/logger.js';
import { isSTTAvailable, mergeSttConfigFromAppConfig, transcribe } from '../../voice/stt/index.js';
import type { NotesService } from '../service.js';
import {
  appendNoteRecordingSegment,
  createNoteRecording,
  deleteNoteRecordingRecord,
  finalizeNoteRecording,
  getNoteRecording,
  listNoteRecordings,
} from './repository.js';

const log = createLogger('NoteRecordings');

export class NoteRecordingError extends Error {
  constructor(
    public readonly code: 'not_found' | 'bad_request' | 'conflict',
    message: string,
  ) {
    super(message);
    this.name = 'NoteRecordingError';
  }
}

export interface NoteRecordingsServiceDeps {
  notesService: NotesService;
  getConfig: () => Config;
  emit?: (type: string, payload: unknown) => void;
}

function extensionForMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('ogg')) return 'ogg';
  return 'webm';
}

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function formatRecordingsForAgentContext(recordings: NoteRecording[]): string {
  if (!recordings.length) return '';
  const sections: string[] = [
    '## Voice Recordings (attached source material)',
    'This note has attached voice recordings. Reference exact moments using `[录音<clipIndex> · MM:SS]` (e.g. `[录音1 · 00:34]`) so the user can click to jump playback directly to that moment.',
  ];

  for (const rec of recordings) {
    const duration = formatClock(rec.durationMs);
    sections.push('', `### 录音 ${rec.clipIndex} (${duration}, id: ${rec.id})`);
    if (rec.segments.length > 0) {
      for (const seg of rec.segments) {
        const speaker = seg.speakerLabel ? `${seg.speakerLabel}: ` : '';
        sections.push(`[录音${rec.clipIndex} · ${formatClock(seg.startedAtMs)}] ${speaker}${seg.text}`);
      }
    } else if (rec.transcriptText.trim()) {
      sections.push(rec.transcriptText.trim());
    } else {
      sections.push('(No transcript text available for this clip yet)');
    }
  }

  return sections.join('\n');
}

export class NoteRecordingsService {
  constructor(private readonly deps: NoteRecordingsServiceDeps) {}

  async list(noteId: string): Promise<NoteRecording[]> {
    const note = await this.deps.notesService.getNote(noteId);
    if (!note) throw new NoteRecordingError('not_found', 'Note not found');
    return listNoteRecordings(noteId);
  }

  get(recordingId: string, noteId?: string): NoteRecording | null {
    return getNoteRecording(recordingId, noteId);
  }

  async start(input: {
    noteId: string;
    source?: NoteRecordingSource;
    language?: string;
    recordedAt?: number;
  }): Promise<NoteRecording> {
    const note = await this.deps.notesService.getNote(input.noteId);
    if (!note) throw new NoteRecordingError('not_found', 'Note not found');
    const recording = createNoteRecording(input);
    this.deps.emit?.('note.updated', { noteId: input.noteId, recordingId: recording.id });
    return recording;
  }

  appendLiveSegment(input: {
    recordingId: string;
    noteId: string;
    sequence?: number;
    startedAtMs: number;
    endedAtMs: number;
    text: string;
    speakerLabel?: string;
    language?: string;
  }): NoteRecordingSegment | null {
    const seg = appendNoteRecordingSegment(input);
    if (seg) {
      syncNoteRecordingsIndex(input.noteId);
    }
    return seg;
  }

  async finish(input: {
    noteId: string;
    recordingId: string;
    durationMs?: number;
    transcriptText?: string;
    language?: string;
    segments?: NoteRecordingSegment[];
    audio?: { buffer: Buffer; mimeType: string; fileName?: string };
  }): Promise<NoteRecording> {
    const existing = getNoteRecording(input.recordingId, input.noteId);
    if (!existing) throw new NoteRecordingError('not_found', 'Recording not found');

    const previousAttachmentId = existing.audioAttachmentId;
    let newlyAddedAttachmentId: string | undefined;
    let audioAttachmentId = existing.audioAttachmentId;
    let mimeType = input.audio?.mimeType || existing.mimeType;

    if (input.audio && input.audio.buffer.length > 0) {
      const ext = extensionForMime(input.audio.mimeType || 'audio/webm');
      const fileName = input.audio.fileName?.trim() || `note-recording-${existing.clipIndex}.${ext}`;
      const added = await this.deps.notesService.addAttachment(input.noteId, {
        buffer: input.audio.buffer,
        name: fileName,
        mimeType: input.audio.mimeType || 'audio/webm',
        duration: input.durationMs ? Math.max(1, Math.round(input.durationMs / 1000)) : undefined,
        retainWithoutReference: true,
      });
      if (added) {
        newlyAddedAttachmentId = added.id;
        audioAttachmentId = added.id;
        mimeType = added.mimeType;
      }
    }

    // Re-read fresh recording state after async upload so concurrent live-stream segments are preserved.
    const latest = getNoteRecording(input.recordingId, input.noteId);
    if (!latest) {
      if (newlyAddedAttachmentId) {
        await this.deps.notesService.removeAttachment(input.noteId, newlyAddedAttachmentId).catch(() => undefined);
      }
      throw new NoteRecordingError('not_found', 'Recording not found');
    }

    let transcriptText = input.transcriptText?.trim() || latest.transcriptText.trim();
    let replacementSegments: NoteRecordingSegment[] | undefined =
      input.segments && input.segments.length > 0 ? input.segments : undefined;
    let language = input.language || latest.language;

    // If realtime streaming produced no text (e.g., offline mobile recording or streaming unavailable),
    // do a clean, direct one-shot STT pass when an audio file was uploaded.
    if (
      !transcriptText
      && !replacementSegments
      && latest.segments.length === 0
      && input.audio
      && input.audio.buffer.length > 0
    ) {
      const cfg = this.deps.getConfig();
      const sttConfig = mergeSttConfigFromAppConfig(cfg?.tools?.media?.audio, cfg?.tools?.media);
      if (isSTTAvailable(sttConfig)) {
        try {
          const sttResult = await transcribe(input.audio.buffer, sttConfig, {
            mime: mimeType || 'audio/webm',
            fileName: input.audio.fileName || `recording.${extensionForMime(mimeType || 'audio/webm')}`,
            ...(language ? { language } : {}),
          });
          const text = sttResult.text?.trim() ?? '';
          if (text) {
            transcriptText = text;
            const totalMs = Math.max(1_000, input.durationMs ?? latest.durationMs ?? 0);
            replacementSegments = [
              {
                sequence: 0,
                startedAtMs: 0,
                endedAtMs: totalMs,
                text,
              },
            ];
            if (sttResult.language) language = sttResult.language;
          }
        } catch (err) {
          log.warn(
            { err, noteId: input.noteId, recordingId: input.recordingId },
            'Fallback one-shot transcription failed; keeping audio recording ready',
          );
        }
      }
    }

    let updated: NoteRecording | null;
    try {
      updated = finalizeNoteRecording({
        recordingId: input.recordingId,
        noteId: input.noteId,
        status: 'ready',
        audioAttachmentId,
        mimeType,
        durationMs: input.durationMs,
        transcriptText: transcriptText || undefined,
        language,
        ...(replacementSegments ? { segments: replacementSegments } : {}),
      });
    } catch (err) {
      if (newlyAddedAttachmentId) {
        await this.deps.notesService.removeAttachment(input.noteId, newlyAddedAttachmentId).catch(() => undefined);
      }
      throw err;
    }

    if (!updated) {
      if (newlyAddedAttachmentId) {
        await this.deps.notesService.removeAttachment(input.noteId, newlyAddedAttachmentId).catch(() => undefined);
      }
      throw new NoteRecordingError('not_found', 'Recording not found');
    }

    if (previousAttachmentId && newlyAddedAttachmentId && previousAttachmentId !== newlyAddedAttachmentId) {
      await this.deps.notesService.removeAttachment(input.noteId, previousAttachmentId).catch(() => undefined);
    }

    syncNoteRecordingsIndex(input.noteId);
    this.deps.emit?.('note.updated', { noteId: input.noteId, recordingId: updated.id });
    return updated;
  }

  async getAudioPath(noteId: string, recordingId: string): Promise<{ filePath: string; mimeType: string; fileName: string }> {
    const rec = getNoteRecording(recordingId, noteId);
    if (!rec || !rec.audioAttachmentId) {
      throw new NoteRecordingError('not_found', 'Recording audio not found');
    }
    const located = await this.deps.notesService.getAttachmentPath(noteId, rec.audioAttachmentId);
    if (!located) {
      throw new NoteRecordingError('not_found', 'Recording audio file missing');
    }
    return located;
  }

  async delete(noteId: string, recordingId: string): Promise<{ deleted: true }> {
    const res = deleteNoteRecordingRecord(recordingId, noteId);
    if (!res.deleted) throw new NoteRecordingError('not_found', 'Recording not found');
    if (res.audioAttachmentId) {
      await this.deps.notesService.removeAttachment(noteId, res.audioAttachmentId).catch(() => undefined);
    }
    syncNoteRecordingsIndex(noteId);
    this.deps.emit?.('note.updated', { noteId, recordingId });
    return { deleted: true };
  }
}
