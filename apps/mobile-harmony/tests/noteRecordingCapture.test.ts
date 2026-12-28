import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  let readResolvers: ((buf: ArrayBuffer) => void)[] = [];
  const capturer = {
    getBufferSizeSync: vi.fn(() => 640),
    read: vi.fn(() => new Promise<ArrayBuffer>((resolve) => { readResolvers.push(resolve); })),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {
      for (const resolve of readResolvers) resolve(new ArrayBuffer(0));
      readResolvers = [];
    }),
    release: vi.fn(async () => {}),
    on: vi.fn(),
    off: vi.fn(),
  };
  return {
    capturer,
    pushPcm(bytes: Uint8Array) {
      const resolve = readResolvers.shift();
      if (resolve) resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    },
    clearResolvers() { readResolvers = []; },
    requestPermissionsFromUser: vi.fn(async () => ({ authResults: [0] })),
  };
});

vi.mock('@kit.AbilityKit', () => ({
  abilityAccessCtrl: {
    createAtManager: () => ({ requestPermissionsFromUser: mocks.requestPermissionsFromUser }),
  },
  wantAgent: {
    OperationType: { START_ABILITY: 1 },
    WantAgentFlags: { UPDATE_PRESENT_FLAG: 1 },
    getWantAgent: vi.fn(async () => ({})),
  },
}));
vi.mock('@kit.AudioKit', () => ({
  audio: {
    AudioChannel: { CHANNEL_1: 1 },
    AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 1 },
    AudioEncodingType: { ENCODING_TYPE_RAW: 0 },
    SourceType: { SOURCE_TYPE_MIC: 1 },
    createAudioCapturer: vi.fn(async () => mocks.capturer),
  },
}));
vi.mock('@kit.AVSessionKit', () => ({
  avSession: {
    PlaybackState: { PLAYBACK_STATE_PLAY: 2, PLAYBACK_STATE_STOP: 1 },
    createAVSession: vi.fn(async () => ({
      on: vi.fn(),
      setAVMetadata: vi.fn(async () => {}),
      setAVPlaybackState: vi.fn(async () => {}),
      activate: vi.fn(async () => {}),
      deactivate: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
    })),
  },
}));
vi.mock('@kit.BackgroundTasksKit', () => ({
  backgroundTaskManager: {
    startBackgroundRunning: vi.fn(async () => {}),
    stopBackgroundRunning: vi.fn(async () => {}),
  },
}));
vi.mock('@kit.PerformanceAnalysisKit', () => ({
  hilog: { warn: vi.fn(), info: vi.fn() },
}));
vi.mock('@kit.ArkTS', () => ({
  util: { generateRandomUUID: () => 'test-uuid' },
}));
vi.mock('@kit.CoreFileKit', () => ({
  fileIo: {
    OpenMode: { CREATE: 1, READ_WRITE: 2, TRUNC: 4, READ_ONLY: 8 },
    mkdir: vi.fn(async () => {}),
    listFile: vi.fn(async () => []),
    stat: vi.fn(async () => ({ isFile: () => true, mtime: Math.floor(Date.now() / 1000) })),
    open: vi.fn(),
    write: vi.fn(async () => 0),
    close: vi.fn(async () => {}),
    unlink: vi.fn(async () => {}),
  },
}));
vi.mock('../entry/src/main/ets/service/noteRecordingAacNative.ets', () => ({
  noteAacNativeBridge: {
    isAvailable: () => false,
    open: () => 0,
    feed: () => false,
    finish: async () => false,
    abort: () => {},
  },
}));
vi.mock('../entry/src/main/ets/repository/noteRecordingRepository.ets', () => ({
  XopcNoteRecordingRepository: class {},
}));
vi.mock('../entry/src/main/ets/service/noteRecordingLiveStream.ets', () => ({
  XopcNoteRecordingLiveStream: class {},
}));

import { XopcNoteRecordingCapture } from '../entry/src/main/ets/service/noteRecordingCapture.ets';

describe('XopcNoteRecordingCapture', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clearResolvers();
    mocks.requestPermissionsFromUser.mockResolvedValue({ authResults: [0] });
  });

  it('records audio, streams live PCM, finishes clip via /finish, and allows retrying finish on transient failure', async () => {
    const repo = {
      start: vi.fn().mockResolvedValue({
        id: 'rec-2',
        noteId: 'note-1',
        clipIndex: 2,
        status: 'recording',
        durationMs: 0,
        transcriptText: '',
        source: 'mobile',
        recordedAt: 1000,
        createdAt: 1000,
        updatedAt: 1000,
        segments: [],
      }),
      finish: vi.fn()
        .mockRejectedValueOnce(new Error('NETWORK_OFFLINE'))
        .mockResolvedValueOnce({
          id: 'rec-2',
          noteId: 'note-1',
          clipIndex: 2,
          status: 'ready',
          durationMs: 100,
          transcriptText: 'captured phrase',
          source: 'mobile',
          recordedAt: 1000,
          finishedAt: 1100,
          createdAt: 1000,
          updatedAt: 1100,
          segments: [{ sequence: 0, startedAtMs: 0, endedAtMs: 100, text: 'captured phrase' }],
        }),
      remove: vi.fn().mockResolvedValue(true),
    };
    const liveMock = {
      start: vi.fn(async () => {}),
      sendAudio: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      commitAndClose: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      getSegments: vi.fn(() => [{ sequence: 0, startedAtMs: 0, endedAtMs: 100, text: 'captured phrase' }]),
      getCombinedTranscript: vi.fn(() => 'captured phrase'),
    };

    const capture = new XopcNoteRecordingCapture(repo as never, (callbacks) => {
      callbacks.onAvailability(true);
      callbacks.onTranscript('captured phrase', [{ sequence: 0, startedAtMs: 0, endedAtMs: 100, text: 'captured phrase' }], '');
      return liveMock as never;
    });

    await capture.start({} as never, 'note-1', 'en');
    expect(capture.phase).toBe('recording');
    expect(capture.clipIndex).toBe(2);
    expect(capture.isRecordingNote('note-1')).toBe(true);

    // Feed 100ms of PCM (3200 bytes)
    mocks.pushPcm(new Uint8Array(3200));
    await Promise.resolve();
    expect(liveMock.sendAudio).toHaveBeenCalledTimes(1);

    capture.togglePause();
    expect(capture.phase).toBe('paused');
    expect(liveMock.pause).toHaveBeenCalledTimes(1);
    capture.togglePause();
    expect(capture.phase).toBe('recording');
    expect(liveMock.resume).toHaveBeenCalledTimes(1);

    // First stop fails finish -> stays in error with retained audio for retry
    const failed = await capture.stop();
    expect(failed).toBeUndefined();
    expect(capture.phase).toBe('error');
    expect(capture.error).toBe('NETWORK_OFFLINE');
    expect(capture.isRecordingNote('note-1')).toBe(true);

    // Retry finish succeeds -> returns to idle with completionRevision incremented
    const retried = await capture.retryFinish();
    expect(retried?.status).toBe('ready');
    expect(capture.phase).toBe('idle');
    expect(capture.lastFinishedRecording?.id).toBe('rec-2');
    expect(capture.completionRevision).toBe(1);
    expect(repo.finish).toHaveBeenLastCalledWith('note-1', 'rec-2', expect.objectContaining({
      durationMs: 100,
      transcriptText: 'captured phrase',
      language: 'en',
      fileName: 'clip-2.wav',
    }));
  });

  it('deletes the unfinished recording on cancel and resets to idle', async () => {
    const repo = {
      start: vi.fn().mockResolvedValue({
        id: 'rec-3',
        noteId: 'note-1',
        clipIndex: 1,
        status: 'recording',
        durationMs: 0,
        transcriptText: '',
        source: 'mobile',
        recordedAt: 1000,
        createdAt: 1000,
        updatedAt: 1000,
        segments: [],
      }),
      finish: vi.fn(),
      remove: vi.fn().mockResolvedValue(true),
    };
    const liveMock = {
      start: vi.fn(async () => {}),
      sendAudio: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      commitAndClose: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      getSegments: vi.fn(() => []),
      getCombinedTranscript: vi.fn(() => ''),
    };
    const capture = new XopcNoteRecordingCapture(repo as never, () => liveMock as never);
    await capture.start({} as never, 'note-1');
    await capture.cancel();
    expect(capture.phase).toBe('idle');
    expect(capture.noteId).toBe('');
    expect(repo.remove).toHaveBeenCalledWith('note-1', 'rec-3');
    expect(liveMock.close).toHaveBeenCalled();
  });
});
