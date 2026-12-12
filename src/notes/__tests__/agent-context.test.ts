import { beforeEach, expect, it, vi } from 'vitest';
import type { NoteRecording } from '@xopcai/gateway-contract';
import type { Note } from '../types.js';

const mocks = vi.hoisted(() => ({ records: new Map<string, { payload: unknown; noteUpdatedAt: number; contextVersion: string }>(), transcribe: vi.fn() }));
vi.mock('../../storage/sqlite/index.js', () => ({
  getNoteAgentContextRecord: (id: string) => mocks.records.get(id),
  upsertNoteAgentContextRecord: (record: { noteId: string; payload: unknown; noteUpdatedAt: number; contextVersion: string }) => mocks.records.set(record.noteId, record),
}));
vi.mock('../../voice/stt/index.js', () => ({ isSTTAvailable: () => true, mergeSttConfigFromAppConfig: () => ({}), transcribe: mocks.transcribe }));
vi.mock('../../agent/image/understanding/runtime.js', () => ({ describeImagesWithFallback: vi.fn() }));
vi.mock('../../agent/image/tool-model-config.js', () => ({ resolveImageModelConfigForTool: () => undefined }));

import { buildNoteAgentContextArtifact } from '../agent-context.js';

const note = {
  id: 'note',
  title: 'Architecture Thoughts',
  markdown: 'My own observations',
  kind: 'thought',
  status: 'inbox',
  remoteVersion: 3,
  createdAt: 1,
  updatedAt: 2,
  tags: [],
  attachments: [{ id: 'audio-1', type: 'audio', fileName: 'note-recording-1.webm', mimeType: 'audio/webm', size: 100 }],
} as unknown as Note;

const sampleRecordings = (): NoteRecording[] => [
  {
    id: 'rec-1',
    noteId: 'note',
    clipIndex: 1,
    status: 'ready',
    audioAttachmentId: 'audio-1',
    durationMs: 65_000,
    transcriptText: 'First clip thought',
    source: 'web',
    recordedAt: 10,
    createdAt: 10,
    updatedAt: 20,
    segments: [
      { sequence: 0, startedAtMs: 8_000, endedAtMs: 20_000, text: 'First clip thought', speakerLabel: '我' },
    ],
  },
  {
    id: 'rec-2',
    noteId: 'note',
    clipIndex: 2,
    status: 'ready',
    durationMs: 30_000,
    transcriptText: 'Second appended clip',
    source: 'web',
    recordedAt: 50,
    createdAt: 50,
    updatedAt: 60,
    segments: [
      { sequence: 0, startedAtMs: 5_000, endedAtMs: 18_000, text: 'Second appended clip' },
    ],
  },
];

const notesService = { getAttachmentPath: vi.fn(), updateNote: vi.fn() };
beforeEach(() => { mocks.records.clear(); vi.clearAllMocks(); });

it('provides multi-clip timestamped recording context without transcribing audio attachments again', async () => {
  const result = await buildNoteAgentContextArtifact({ note, notesService, recordings: sampleRecordings() });
  expect(result.text).toContain('My own observations');
  expect(result.text).toContain('### 录音 1');
  expect(result.text).toContain('[录音1 · 00:08] 我: First clip thought');
  expect(result.text).toContain('### 录音 2');
  expect(result.text).toContain('[录音2 · 00:05] Second appended clip');
  expect(notesService.getAttachmentPath).not.toHaveBeenCalled();
  expect(mocks.transcribe).not.toHaveBeenCalled();
});

it('invalidates the context cache when a new recording clip is appended', async () => {
  const initial = sampleRecordings();
  const first = await buildNoteAgentContextArtifact({ note, notesService, recordings: [initial[0]!] });
  const second = await buildNoteAgentContextArtifact({ note, notesService, recordings: initial });
  expect(second.contextVersion).not.toBe(first.contextVersion);
  expect(second.text).toContain('Second appended clip');
});

it('retains normal note context versions for notes without recordings', async () => {
  const result = await buildNoteAgentContextArtifact({ note: { ...note, attachments: [] }, notesService });
  expect(result.contextVersion).toBe('2');
  expect(result.text).not.toContain('Voice Recordings');
});
