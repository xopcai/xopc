import { stat } from 'node:fs/promises';
import type { NoteRecording, NoteRecordingSegment, NoteRecordingSource } from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import { syncNoteRecordingsIndex } from '../../storage/sqlite/notes-repository.js';
import { createLogger } from '../../utils/logger.js';
import { isSTTAvailable, mergeSttConfigFromAppConfig } from '../../voice/stt/index.js';
import type { NotesService } from '../service.js';
import {
  appendNoteRecordingSegment,
  createNoteRecording,
  deleteNoteRecordingRecord,
  finalizeNoteRecording,
  getNoteRecording,
  listNoteRecordings,
} from './repository.js';
import { transcribeRecording, transcriptionFailure } from './transcription.js';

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
  const hours = Math.floor(totalSec / 3600);
  const min = Math.floor((totalSec % 3600) / 60);
  const sec = totalSec % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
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
    if (rec.status === 'failed' || rec.transcriptionStatus === 'failed' || rec.transcriptionStatus === 'transcribing') {
      sections.push('(Transcript incomplete. Do not assume it covers the entire recording.)');
    }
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
  private readonly active = new Map<string, AbortController>();
  private readonly failures = new Map<string, NonNullable<NoteRecording['transcriptionError']>>();

  constructor(private readonly deps: NoteRecordingsServiceDeps) {}

  private withTranscriptionState(recording: NoteRecording): NoteRecording {
    if (recording.status === 'recording' || !recording.audioAttachmentId) return recording;
    // Clients use status to enable audio playback independently of transcription.
    const transcriptionStatus = this.active.has(recording.id) ? 'transcribing'
      : recording.status === 'failed' || !recording.transcriptText.trim() ? 'failed' : 'ready';
    const transcriptionError = transcriptionStatus === 'failed' && this.failures.get(recording.id);
    return {
      ...recording, status: 'ready', transcriptionStatus,
      ...(transcriptionError ? { transcriptionError } : {}),
    };
  }

  close(): void {
    for (const controller of this.active.values()) controller.abort();
    this.active.clear();
    this.failures.clear();
  }

  async list(noteId: string): Promise<NoteRecording[]> {
    const note = await this.deps.notesService.getNote(noteId);
    if (!note) throw new NoteRecordingError('not_found', 'Note not found');
    return listNoteRecordings(noteId).map(recording => this.withTranscriptionState(recording));
  }

  get(recordingId: string, noteId?: string): NoteRecording | null {
    const recording = getNoteRecording(recordingId, noteId);
    return recording && this.withTranscriptionState(recording);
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
    liveInterrupted?: boolean;
    audio?: { buffer?: Buffer; filePath?: string; mimeType: string; fileName?: string };
  }): Promise<NoteRecording> {
    const existing = getNoteRecording(input.recordingId, input.noteId);
    if (!existing) throw new NoteRecordingError('not_found', 'Recording not found');

    const audioBuffer = input.audio?.buffer && input.audio.buffer.length > 0 ? input.audio.buffer : undefined;
    const audioFilePath = !audioBuffer && input.audio?.filePath && (await stat(input.audio.filePath)).size > 0
      ? input.audio.filePath
      : undefined;
    const audioPayload: Buffer | { filePath: string } | undefined = audioBuffer ?? (audioFilePath ? { filePath: audioFilePath } : undefined);

    if (!audioPayload && !input.transcriptText?.trim() && !input.segments?.length && existing.status !== 'recording') {
      return this.withTranscriptionState(existing);
    }
    const previousAttachmentId = existing.audioAttachmentId;
    let newlyAddedAttachmentId: string | undefined;
    let audioAttachmentId = existing.audioAttachmentId;
    let mimeType = input.audio?.mimeType || existing.mimeType;

    if (input.audio && audioPayload) {
      const ext = extensionForMime(input.audio.mimeType || 'audio/webm');
      const fileName = input.audio.fileName?.trim() || `note-recording-${existing.clipIndex}.${ext}`;
      const added = await this.deps.notesService.addAttachment(input.noteId, {
        buffer: audioPayload,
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

    const transcriptText = input.transcriptText?.trim() || latest.transcriptText.trim();
    const replacementSegments = input.segments?.length && (latest.status !== 'recording' || input.segments.length >= latest.segments.length)
      ? input.segments : undefined;
    const language = input.language || latest.language;
    const hasTranscript = transcriptText || replacementSegments?.some(segment => segment.text.trim()) || latest.segments.length;
    const needsTranscription = !!newlyAddedAttachmentId && (!hasTranscript || input.liveInterrupted);

    let updated: NoteRecording | null;
    try {
      updated = finalizeNoteRecording({
        recordingId: input.recordingId,
        noteId: input.noteId,
        // A restart must leave an incomplete clip retryable, never stuck in progress.
        status: needsTranscription ? 'failed' : 'ready',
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

    this.cancelTranscription(updated.id);
    if (previousAttachmentId && newlyAddedAttachmentId && previousAttachmentId !== newlyAddedAttachmentId) {
      await this.deps.notesService.removeAttachment(input.noteId, previousAttachmentId).catch(() => undefined);
    }

    syncNoteRecordingsIndex(input.noteId);
    if (needsTranscription) return this.retryTranscription(updated.noteId, updated.id);
    this.deps.emit?.('note.updated', { noteId: input.noteId, recordingId: updated.id });
    return this.withTranscriptionState(updated);
  }

  private cancelTranscription(recordingId: string): void {
    this.active.get(recordingId)?.abort();
    this.active.delete(recordingId);
    this.failures.delete(recordingId);
  }

  retryTranscription(noteId: string, recordingId: string): NoteRecording {
    const recording = getNoteRecording(recordingId, noteId);
    if (!recording) throw new NoteRecordingError('not_found', 'Recording not found');
    if (recording.status === 'recording' || !recording.audioAttachmentId) {
      throw new NoteRecordingError('conflict', 'A saved recording is required');
    }
    if (this.active.has(recordingId) || (recording.status === 'ready' && recording.transcriptText.trim())) {
      return this.withTranscriptionState(recording);
    }

    const controller = new AbortController();
    this.active.set(recordingId, controller);
    this.failures.delete(recordingId);
    void this.runTranscription(recording, controller.signal).catch(err => {
      if (!controller.signal.aborted) log.error({ err, recordingId, noteId }, 'Failed to save recording transcript');
    }).finally(() => {
      if (this.active.get(recordingId) !== controller) return;
      this.active.delete(recordingId);
      this.deps.emit?.('note.updated', { noteId, recordingId });
    });
    this.deps.emit?.('note.updated', { noteId, recordingId });
    return this.withTranscriptionState(recording);
  }

  private async runTranscription(recording: NoteRecording, signal: AbortSignal): Promise<void> {
    const { noteId, id: recordingId } = recording;
    const segments: NoteRecordingSegment[] = [];
    let language = recording.language;
    let failure: NoteRecording['transcriptionError'];
    try {
      const cfg = this.deps.getConfig();
      const config = mergeSttConfigFromAppConfig(cfg?.tools?.media?.audio, cfg?.tools?.media);
      if (!isSTTAvailable(config)) {
        failure = 'configuration';
      } else {
        const audio = await this.getAudioPath(noteId, recordingId);
        language = await transcribeRecording(recording, audio, config, signal, segment => segments.push(segment));
        if (!segments.length) failure = 'no_speech';
      }
    } catch (err) {
      if (signal.aborted) return;
      failure = err instanceof NoteRecordingError || (err as NodeJS.ErrnoException)?.code === 'ENOENT'
        ? 'missing_audio' : transcriptionFailure(err);
      log.warn({ err, noteId, recordingId, failure, completed: segments.length }, 'Recording transcription failed, audio retained');
    }
    if (signal.aborted) return;
    const latest = getNoteRecording(recordingId, noteId);
    if (!latest || latest.audioAttachmentId !== recording.audioAttachmentId || latest.updatedAt !== recording.updatedAt) return;
    if (failure) {
      if (this.failures.size >= 256) this.failures.delete(this.failures.keys().next().value!);
      this.failures.set(recordingId, failure);
    }
    finalizeNoteRecording({
      noteId, recordingId, language, status: failure ? 'failed' : 'ready',
      // Keep the original live text if a replacement pass failed on a different timeline.
      segments: failure && !recording.segments.every(previous => segments.includes(previous))
        ? recording.segments : segments,
    });
    syncNoteRecordingsIndex(noteId);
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
    this.cancelTranscription(recordingId);
    if (res.audioAttachmentId) {
      await this.deps.notesService.removeAttachment(noteId, res.audioAttachmentId).catch(() => undefined);
    }
    syncNoteRecordingsIndex(noteId);
    this.deps.emit?.('note.updated', { noteId, recordingId });
    return { deleted: true };
  }
}
