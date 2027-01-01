import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return {
    openFile: vi.fn(async () => ({ fd: 7 })),
    write: vi.fn(async (_fd: number, buf: ArrayBuffer) => buf.byteLength),
    close: vi.fn(async () => {}),
    unlink: vi.fn(async () => {}),
    playerOpen: vi.fn(async () => {}),
    playerToggle: vi.fn(async () => {}),
    playerStop: vi.fn(async () => {}),
    playerSeek: vi.fn(),
    playerPlay: vi.fn(async () => {}),
    playerState: 'playing',
  };
});

vi.mock('@kit.ArkTS', () => ({ util: { generateRandomUUID: () => 'uuid-1' } }));
vi.mock('@kit.CoreFileKit', () => ({
  fileIo: {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2 },
    open: mocks.openFile,
    write: mocks.write,
    close: mocks.close,
    unlink: mocks.unlink,
  },
}));
vi.mock('../entry/src/main/ets/repository/noteRecordingRepository.ets', () => ({
  XopcNoteRecordingRepository: class {},
}));
vi.mock('../entry/src/main/ets/service/chatMediaPlayback.ets', () => ({
  XopcChatMediaPlayback: class {
    get state() { return mocks.playerState; }
    set state(v: string) { mocks.playerState = v; }
    position = 0;
    duration = 4.2;
    open = mocks.playerOpen;
    toggle = mocks.playerToggle;
    stop = mocks.playerStop;
    seek = mocks.playerSeek;
    play = mocks.playerPlay;
  },
}));

import { XopcNoteRecordingPlayback } from '../entry/src/main/ets/service/noteRecordingPlayback.ets';

describe('XopcNoteRecordingPlayback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.playerState = 'playing';
  });

  it('downloads clip audio once, toggles on repeat tap, and cleans up cache file on stop', async () => {
    const repo = { audio: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4]).buffer) };
    const playback = new XopcNoteRecordingPlayback(repo as never);
    const clip = {
      id: 'rec-1',
      noteId: 'note-1',
      clipIndex: 1,
      status: 'ready' as const,
      mimeType: 'audio/wav',
      durationMs: 4200,
      transcriptText: '',
      source: 'mobile' as const,
      recordedAt: 1,
      createdAt: 1,
      updatedAt: 1,
      segments: [],
    };
    const context = { cacheDir: '/cache' } as never;

    await playback.togglePlay(context, clip);
    expect(repo.audio).toHaveBeenCalledExactlyOnceWith('note-1', 'rec-1');
    expect(mocks.playerOpen).toHaveBeenCalledWith('/cache/note-clip-uuid-1.wav', 4, true);
    expect(playback.isActive('rec-1')).toBe(true);
    expect(playback.isPlaying('rec-1')).toBe(true);

    // Second tap toggles without re-downloading
    await playback.togglePlay(context, clip);
    expect(repo.audio).toHaveBeenCalledTimes(1);
    expect(mocks.playerToggle).toHaveBeenCalledTimes(1);

    await playback.stop();
    expect(mocks.playerStop).toHaveBeenCalled();
    expect(mocks.unlink).toHaveBeenCalledWith('/cache/note-clip-uuid-1.wav');
    expect(playback.isActive('rec-1')).toBe(false);
  });

  it('seeks to requested timestamp via seekAndPlay both on fresh load and active clip', async () => {
    const repo = { audio: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4]).buffer) };
    const playback = new XopcNoteRecordingPlayback(repo as never);
    const clip = {
      id: 'rec-2',
      noteId: 'note-1',
      clipIndex: 1,
      status: 'ready' as const,
      mimeType: 'audio/wav',
      durationMs: 120000,
      transcriptText: '',
      source: 'mobile' as const,
      recordedAt: 1,
      createdAt: 1,
      updatedAt: 1,
      segments: [],
    };
    const context = { cacheDir: '/cache' } as never;

    await playback.seekAndPlay(context, clip, 84);
    expect(mocks.playerOpen).toHaveBeenCalledWith('/cache/note-clip-uuid-1.wav', 4, true, undefined, { initialPosition: 84 });

    // Second seek on already-loaded clip seeks in-place without re-downloading
    await playback.seekAndPlay(context, clip, 30);
    expect(repo.audio).toHaveBeenCalledTimes(1);
    expect(mocks.playerSeek).toHaveBeenCalledWith(30);

    // Seek while AVPlayer is still preparing queues the new offset without re-downloading
    mocks.playerState = 'initialized';
    await playback.seekAndPlay(context, clip, 55);
    expect(repo.audio).toHaveBeenCalledTimes(1);
    expect(mocks.playerSeek).toHaveBeenCalledWith(55);
    expect(mocks.playerPlay).not.toHaveBeenCalled();

    // Seek after an error state reloads the clip cleanly instead of silently dropping
    mocks.playerState = 'error';
    await playback.seekAndPlay(context, clip, 12);
    expect(repo.audio).toHaveBeenCalledTimes(2);
    expect(mocks.playerOpen).toHaveBeenLastCalledWith('/cache/note-clip-uuid-1.wav', 4, true, undefined, { initialPosition: 12 });
  });
});
