import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const handlers: Record<string, (...args: unknown[]) => void> = {};
  const socket = {
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => { handlers[event] = cb; }),
    off: vi.fn((event: string) => { delete handlers[event]; }),
    connect: vi.fn(async () => true),
    send: vi.fn(async () => true),
    close: vi.fn(async () => true),
  };
  return {
    handlers,
    socket,
    transferAuth: vi.fn(),
    connectionProof: vi.fn(),
  };
});

vi.mock('@kit.CoreFileKit', () => ({
  fileIo: { OpenMode: { READ_ONLY: 0 }, open: vi.fn(), stat: vi.fn(), read: vi.fn(), close: vi.fn() },
}));
vi.mock('@kit.NetworkKit', () => ({
  webSocket: { createWebSocket: () => mocks.socket },
}));
vi.mock('@kit.PerformanceAnalysisKit', () => ({
  hilog: { warn: vi.fn(), info: vi.fn() },
}));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: { transferAuth: mocks.transferAuth },
}));
vi.mock('../entry/src/main/ets/service/requestProof.ets', () => ({
  connectionProof: mocks.connectionProof,
}));
vi.mock('../entry/src/main/ets/service/transport.ets', () => ({
  gatewayWebSocketOrigin: (origin: string) => origin.replace(/^http/, 'ws'),
}));

import { XopcNoteRecordingLiveStream } from '../entry/src/main/ets/service/noteRecordingLiveStream.ets';

describe('XopcNoteRecordingLiveStream', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(mocks.handlers)) delete mocks.handlers[key];
    mocks.transferAuth.mockResolvedValue({ origin: 'https://gw.local', token: 'tok' });
    mocks.connectionProof.mockResolvedValue({ 'X-Xopc-Proof': 'proof-1' });
  });

  it('connects with xopc-note-recording-live-v1 subprotocol, flushes buffered audio, and aggregates interim/final segments', async () => {
    const onTranscript = vi.fn();
    const onAvailability = vi.fn();
    const repo = {
      streamTicket: vi.fn().mockResolvedValue({
        ticket: 'ticket_123',
        wsPath: '/api/notes/recordings/live/v1/ws',
        protocol: 'xopc-note-recording-live-v1',
        capabilities: { streaming: true, dualTrack: false, sampleRate: 16000 },
      }),
    };
    const live = new XopcNoteRecordingLiveStream({ onTranscript, onAvailability }, repo as never);

    // Audio buffered before socket is ready
    live.sendAudio(new Uint8Array([1, 2, 3, 4]), 0);
    await live.start('note-1', 'rec-1', 'zh');

    expect(mocks.socket.connect).toHaveBeenCalledWith(
      'wss://gw.local/api/notes/recordings/live/v1/ws',
      { header: { 'X-Xopc-Proof': 'proof-1', 'Sec-WebSocket-Protocol': 'xopc-note-recording-live-v1, ticket_123' } },
    );

    mocks.handlers.open(undefined, {});
    expect(JSON.parse(mocks.socket.send.mock.calls[0][0] as string)).toEqual({
      type: 'session.start',
      language: 'zh',
      tracks: ['mix'],
      nextSequence: 0,
      resumeFromAudioMs: 0,
    });

    mocks.handlers.message(undefined, JSON.stringify({ type: 'ready', tracks: ['mix'] }));
    expect(onAvailability).toHaveBeenCalledWith(true);
    // Buffered binary frame flushed immediately on ready
    const flushedFrame = mocks.socket.send.mock.calls[1][0] as ArrayBuffer;
    expect(flushedFrame.byteLength).toBe(14);

    mocks.handlers.message(undefined, JSON.stringify({ type: 'transcript.interim', text: 'hello' }));
    expect(onTranscript).toHaveBeenLastCalledWith('hello', [], 'hello');

    mocks.handlers.message(undefined, JSON.stringify({
      type: 'transcript.final',
      segment: { sequence: 0, startedAtMs: 0, endedAtMs: 1200, text: 'hello world' },
    }));
    expect(onTranscript).toHaveBeenLastCalledWith(
      'hello world',
      [{ sequence: 0, startedAtMs: 0, endedAtMs: 1200, text: 'hello world', speakerLabel: undefined }],
      '',
    );

    live.pause();
    live.resume(1500);
    expect(JSON.parse(mocks.socket.send.mock.calls[2][0] as string)).toEqual({ type: 'stream.pause' });
    expect(JSON.parse(mocks.socket.send.mock.calls[3][0] as string)).toEqual({ type: 'stream.resume', timelineOffsetMs: 1500 });

    const committing = live.commitAndClose();
    expect(JSON.parse(mocks.socket.send.mock.calls[4][0] as string)).toEqual({ type: 'session.commit' });
    mocks.handlers.message(undefined, JSON.stringify({ type: 'session.committed', lastSequence: 0 }));
    await committing;
    expect(mocks.socket.close).toHaveBeenCalled();
  });

  it('stays cleanly disabled when Gateway reports streaming=false', async () => {
    const onTranscript = vi.fn();
    const onAvailability = vi.fn();
    const repo = {
      streamTicket: vi.fn().mockResolvedValue({
        ticket: 'ticket_123',
        wsPath: '/api/notes/recordings/live/v1/ws',
        protocol: 'xopc-note-recording-live-v1',
        capabilities: { streaming: false, dualTrack: false, sampleRate: 16000 },
      }),
    };
    const live = new XopcNoteRecordingLiveStream({ onTranscript, onAvailability }, repo as never);
    await live.start('note-1', 'rec-1');
    expect(mocks.socket.connect).not.toHaveBeenCalled();
    expect(onAvailability).toHaveBeenCalledWith(false);
  });
});
