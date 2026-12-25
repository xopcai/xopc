import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  upsertNoteRecord,
} from '../../../storage/sqlite/index.js';
import * as stt from '../../../voice/stt/index.js';
import type { Note } from '../../types.js';
import type { NotesService } from '../../service.js';
import {
  formatRecordingsForAgentContext,
  NoteRecordingsService,
} from '../service.js';

describe('NoteRecordingsService (multi-clip AI-Native recordings)', () => {
  let stateDir: string;
  let storedNote: Note;
  let removedAttachments: string[];
  let emitted: Array<{ type: string; payload: unknown }>;
  let service: NoteRecordingsService;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-note-recordings-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });

    storedNote = {
      id: 'note-1',
      title: 'Architecture Notes',
      kind: 'thought',
      status: 'inbox',
      markdown: '- initial thought',
      createdAt: 1_000,
      updatedAt: 1_000,
      capturedVia: { channel: 'web' },
    };
    upsertNoteRecord(storedNote);

    removedAttachments = [];
    emitted = [];

    const mockNotesService = {
      getNote: async (id: string) => (id === storedNote.id ? storedNote : null),
      addAttachment: async (_noteId: string, file: { name: string; mimeType: string }) => ({
        id: `att-${file.name}`,
        type: 'audio' as const,
        mimeType: file.mimeType,
        fileName: file.name,
        size: 16,
        relativePath: file.name,
      }),
      removeAttachment: async (_noteId: string, attachmentId: string) => {
        removedAttachments.push(attachmentId);
        return true;
      },
      getAttachmentPath: async (_noteId: string, attachmentId: string) => ({
        filePath: join(stateDir, attachmentId),
        mimeType: 'audio/webm',
        fileName: `${attachmentId}.webm`,
      }),
    } as unknown as NotesService;

    service = new NoteRecordingsService({
      notesService: mockNotesService,
      getConfig: () => ({} as never),
      emit: (type, payload) => emitted.push({ type, payload }),
    });
  });

  afterEach(() => {
    service.close();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('keeps saved audio playable and reports disabled recognition', async () => {
    const clip = await service.start({ noteId: 'note-1' });
    const result = await service.finish({
      noteId: clip.noteId, recordingId: clip.id, durationMs: 9_000,
      audio: { buffer: Buffer.from('audio'), mimeType: 'audio/webm' },
    });
    expect(result.audioAttachmentId).toBeTruthy();
    await vi.waitFor(() => expect(service.get(clip.id)).toMatchObject({
      status: 'ready', transcriptionStatus: 'failed', transcriptionError: 'configuration',
    }));
    expect(() => service.retryTranscription('wrong-note', clip.id)).toThrow('Recording not found');
  });

  it('resumes after the last successful chunk and never replaces the saved audio', async () => {
    vi.spyOn(stt, 'isSTTAvailable').mockReturnValue(true);
    vi.spyOn(stt, 'resolveSTTProviderChain').mockReturnValue([]);
    const result = (text: string) => ({ text, provider: 'test', attempts: [], attemptedProviders: [] });
    const transcribe = vi.spyOn(stt, 'transcribe')
      .mockResolvedValueOnce(result('first'))
      .mockRejectedValueOnce(new stt.STTTranscriptionError('unauthorized', 'provider_error'))
      .mockResolvedValueOnce(result('second'))
      .mockResolvedValueOnce(result('tail'));
    const clip = await service.start({ noteId: 'note-1', language: 'zh' });
    const buffer = Buffer.alloc(44 + 151 * 32000, 48);
    buffer.write('RIFF', 0);
    buffer.writeUInt32LE(buffer.length - 8, 4);
    buffer.write('WAVEfmt ', 8);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(16000, 24);
    buffer.writeUInt32LE(32000, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36);
    buffer.writeUInt32LE(buffer.length - 44, 40);
    writeFileSync(join(stateDir, 'att-note-recording-1.wav'), buffer);
    const saved = await service.finish({
      noteId: clip.noteId, recordingId: clip.id,
      audio: { buffer, mimeType: 'audio/wav' },
    });
    expect(saved.transcriptionStatus).toBe('transcribing');
    await vi.waitFor(() => expect(service.get(clip.id)).toMatchObject({
      status: 'ready', transcriptionStatus: 'failed', transcriptionError: 'configuration', transcriptText: 'first',
    }));
    expect(transcribe).toHaveBeenCalledTimes(2);
    for (let n = 0; n < 2; n++) {
      expect(service.retryTranscription(clip.noteId, clip.id).transcriptionStatus).toBe('transcribing');
    }
    await vi.waitFor(() => expect(service.get(clip.id)?.transcriptionStatus).toBe('ready'));
    const [finished] = await service.list(clip.noteId);
    expect(finished?.audioAttachmentId).toBe(saved.audioAttachmentId);
    expect(finished?.transcriptionError).toBeUndefined();
    expect(finished?.transcriptText).toBe('first\nsecond\ntail');
    expect(finished?.segments.map(s => [s.startedAtMs, s.endedAtMs])).toEqual([
      [0, 75_000], [75_000, 150_000], [150_000, 151_000],
    ]);
    expect(transcribe.mock.calls.map(call => call[2]?.fileName)).toEqual([
      'recording-0.wav', 'recording-1.wav', 'recording-1.wav', 'recording-2.wav',
    ]);
    expect(removedAttachments).toEqual([]);
  });

  it('retries a transient provider failure without a second upload', async () => {
    vi.spyOn(stt, 'isSTTAvailable').mockReturnValue(true);
    vi.spyOn(stt, 'resolveSTTProviderChain').mockReturnValue([]);
    const transcribe = vi.spyOn(stt, 'transcribe')
      .mockRejectedValueOnce(new stt.STTTranscriptionError('STT provider unavailable', 'provider_error'))
      .mockResolvedValueOnce({ text: 'recovered', provider: 'test', attempts: [], attemptedProviders: [] });
    const clip = await service.start({ noteId: 'note-1' });
    const buffer = Buffer.from('audio');
    writeFileSync(join(stateDir, 'att-note-recording-1.webm'), buffer);
    await service.finish({ noteId: clip.noteId, recordingId: clip.id, durationMs: 9000,
      audio: { buffer, mimeType: 'audio/webm' } });
    await vi.waitFor(() => expect(service.get(clip.id)?.transcriptText).toBe('recovered'), { timeout: 3000 });
    expect(transcribe).toHaveBeenCalledTimes(2);
  });

  it('does not mark an interrupted live transcript complete when the fallback fails', async () => {
    const clip = await service.start({ noteId: 'note-1' });
    service.appendLiveSegment({
      noteId: clip.noteId, recordingId: clip.id, startedAtMs: 200, endedAtMs: 800, text: 'live',
    });
    await service.finish({
      noteId: clip.noteId, recordingId: clip.id, durationMs: 10_000, liveInterrupted: true,
      audio: { buffer: Buffer.from('audio'), mimeType: 'audio/webm' },
    });
    await vi.waitFor(() => expect(service.get(clip.id)).toMatchObject({
      status: 'ready', transcriptionStatus: 'failed', transcriptText: 'live',
    }));
  });

  it('supports repeatedly appending multiple recording clips onto the same note', async () => {
    const clip1 = await service.start({ noteId: 'note-1', source: 'web', recordedAt: 2_000 });
    expect(clip1.clipIndex).toBe(1);
    expect(clip1.status).toBe('recording');

    const seg1 = service.appendLiveSegment({
      recordingId: clip1.id,
      noteId: 'note-1',
      startedAtMs: 5_000,
      endedAtMs: 12_000,
      text: 'Morning kickoff thought',
    });
    expect(seg1?.sequence).toBe(0);

    const finished1 = await service.finish({
      noteId: 'note-1',
      recordingId: clip1.id,
      durationMs: 15_000,
      audio: { buffer: Buffer.from('webm-clip-1'), mimeType: 'audio/webm' },
    });
    expect(finished1.status).toBe('ready');
    expect(finished1.clipIndex).toBe(1);
    expect(finished1.audioUrl).toBe(`/api/notes/note-1/recordings/${clip1.id}/audio`);
    expect(finished1.transcriptText).toBe('Morning kickoff thought');

    const clip2 = await service.start({ noteId: 'note-1', source: 'mobile', recordedAt: 5_000 });
    expect(clip2.clipIndex).toBe(2);

    const finished2 = await service.finish({
      noteId: 'note-1',
      recordingId: clip2.id,
      durationMs: 22_000,
      transcriptText: 'Afternoon follow-up reflection',
      segments: [{ sequence: 0, startedAtMs: 2_000, endedAtMs: 10_000, text: 'Afternoon follow-up reflection' }],
      audio: { buffer: Buffer.from('m4a-clip-2'), mimeType: 'audio/mp4' },
    });
    expect(finished2.clipIndex).toBe(2);
    expect(finished2.status).toBe('ready');

    const list = await service.list('note-1');
    expect(list.map((r) => r.clipIndex)).toEqual([1, 2]);

    const context = formatRecordingsForAgentContext(list);
    expect(context).toContain('### 录音 1');
    expect(context).toContain('[录音1 · 00:05] Morning kickoff thought');
    expect(context).toContain('### 录音 2');
    expect(context).toContain('[录音2 · 00:02] Afternoon follow-up reflection');

    await service.delete('note-1', clip1.id);
    expect(removedAttachments).toEqual(['att-note-recording-1.webm']);
    const remaining = await service.list('note-1');
    expect(remaining.map((r) => r.clipIndex)).toEqual([2]);
  });

  it('accepts disk-backed audio file paths when finishing a recording', async () => {
    const clip = await service.start({ noteId: 'note-1', source: 'web' });
    const tempAudioPath = join(stateDir, 'spooled-meeting.webm');
    writeFileSync(tempAudioPath, Buffer.from('spooled-audio-bytes'));

    const finished = await service.finish({
      noteId: 'note-1',
      recordingId: clip.id,
      durationMs: 3_600_000,
      transcriptText: 'Meeting discussion',
      audio: { filePath: tempAudioPath, mimeType: 'audio/webm', fileName: 'meeting.webm' },
    });

    expect(finished.status).toBe('ready');
    expect(finished.audioAttachmentId).toBe('att-meeting.webm');
    expect(finished.transcriptText).toBe('Meeting discussion');
  });
});
