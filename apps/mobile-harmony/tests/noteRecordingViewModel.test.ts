import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
});
vi.mock('../entry/src/main/ets/repository/noteRecordingRepository.ets', () => ({
  XopcNoteRecordingRepository: class {},
}));

import {
  buildPostRecordingSuggestions,
  XopcNoteRecordingViewModel,
} from '../entry/src/main/ets/viewmodel/noteRecordingViewModel.ets';
import type { XopcNoteRecording } from '../entry/src/main/ets/model/noteRecording.ets';

function makeClip(overrides: Partial<XopcNoteRecording>): XopcNoteRecording {
  return {
    id: 'rec-1',
    noteId: 'note-1',
    clipIndex: 1,
    status: 'ready',
    durationMs: 3000,
    transcriptText: 'First clip transcript',
    source: 'mobile',
    recordedAt: 1000,
    createdAt: 1000,
    updatedAt: 1000,
    segments: [],
    ...overrides,
  };
}

describe('XopcNoteRecordingViewModel', () => {
  beforeEach(() => vi.clearAllMocks());

  it('loads and sorts multi-clip recordings, surfaces calm post-recording suggestions on finish, and deletes cleanly', async () => {
    const repo = {
      list: vi.fn().mockResolvedValue([
        makeClip({ id: 'rec-2', clipIndex: 2, durationMs: 5000 }),
        makeClip({ id: 'rec-1', clipIndex: 1, durationMs: 3000 }),
      ]),
      remove: vi.fn().mockResolvedValue(true),
    };
    const vm = new XopcNoteRecordingViewModel(repo as never);

    await vm.load('note-1');
    expect(vm.recordings.map((item) => item.clipIndex)).toEqual([1, 2]);
    expect(vm.totalDurationMs).toBe(8000);
    expect(vm.hasTranscript).toBe(true);
    expect(vm.postRecordingClip).toBeUndefined();

    // Appending a 3rd clip triggers calm post-recording suggestion strip
    const clip3 = makeClip({ id: 'rec-3', clipIndex: 3, durationMs: 2500 });
    vm.onRecordingFinished(clip3);
    expect(vm.recordings.map((item) => item.clipIndex)).toEqual([1, 2, 3]);
    expect(vm.postRecordingClip?.id).toBe('rec-3');

    vm.dismissSuggestions();
    expect(vm.postRecordingClip).toBeUndefined();

    // Deleting a clip removes it from the list
    const deleted = await vm.deleteRecording('rec-2');
    expect(deleted).toBe(true);
    expect(repo.remove).toHaveBeenCalledWith('note-1', 'rec-2');
    expect(vm.recordings.map((item) => item.id)).toEqual(['rec-1', 'rec-3']);
  });

  it('ignores stale list responses when switching notes quickly', async () => {
    const resolvers: ((clips: XopcNoteRecording[]) => void)[] = [];
    const repo = {
      list: vi.fn(() => new Promise<XopcNoteRecording[]>((resolve) => resolvers.push(resolve))),
      remove: vi.fn(),
    };
    const vm = new XopcNoteRecordingViewModel(repo as never);

    const first = vm.load('note-1');
    const second = vm.load('note-2');
    resolvers[1]([makeClip({ id: 'rec-b', noteId: 'note-2', clipIndex: 1 })]);
    await second;
    resolvers[0]([makeClip({ id: 'rec-a', noteId: 'note-1', clipIndex: 1 })]);
    await first;

    expect(vm.noteId).toBe('note-2');
    expect(vm.recordings.map((item) => item.id)).toEqual(['rec-b']);
  });

  it('builds localized post-recording AI chat suggestions', () => {
    const zh = buildPostRecordingSuggestions(true);
    const en = buildPostRecordingSuggestions(false);
    expect(zh.map((item) => item.id)).toEqual(['summarize', 'extract_tasks', 'merge_note', 'ask_ai']);
    expect(en.map((item) => item.id)).toEqual(['summarize', 'extract_tasks', 'merge_note', 'ask_ai']);
    expect(zh[0].prompt).toContain('录音');
    expect(en[0].prompt).toContain('recording');
    expect(zh[3].prompt).toBe('');
    expect(en[3].prompt).toBe('');
  });
});
