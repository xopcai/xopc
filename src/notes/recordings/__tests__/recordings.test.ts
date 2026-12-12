import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  upsertNoteRecord,
} from '../../../storage/sqlite/index.js';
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
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
    vi.restoreAllMocks();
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
});
