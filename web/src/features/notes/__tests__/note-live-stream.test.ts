// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { PcmFrameCapture } from '@xopcai/composer-core/pcm-wav-recorder';
import { NoteRecordingLiveStreamClient } from '../recordings/live-stream-client';

vi.mock('@xopcai/composer-core/pcm-wav-recorder', () => ({
  PcmFrameCapture: { start: vi.fn() },
}));
vi.mock('../recordings/note-recordings-api', () => ({
  issueNoteRecordingStreamTicket: async () => ({
    capabilities: { streaming: true }, wsPath: '/api/notes/recordings/live/v1/ws', ticket: 'test',
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('sends initial frames while the gateway connects and stops sending after degradation', async () => {
  const send = vi.fn();
  const close = vi.fn();
  let socket!: EventTarget;
  vi.stubGlobal('WebSocket', class extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    send = send;
    close = close;
    constructor() {
      super();
      socket = this;
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
  });
  const stop = vi.fn().mockResolvedValue(undefined);
  vi.mocked(PcmFrameCapture.start).mockResolvedValue({ sampleRate: 16000, stop } as unknown as PcmFrameCapture);
  const available = vi.fn();
  const client = new NoteRecordingLiveStreamClient({
    noteId: 'note', recordingId: 'clip', stream: {} as MediaStream, onStreamingAvailable: available,
  });
  expect(await client.start()).toBe(true);
  const { onSamples } = vi.mocked(PcmFrameCapture.start).mock.calls[0][1];
  onSamples(new Float32Array(1600));
  expect(send.mock.calls[1][0].byteLength).toBe(3210);
  expect(available).not.toHaveBeenCalled();
  socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'ready' }) }));
  expect(available).toHaveBeenLastCalledWith(true);
  socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'degraded' }) }));
  expect(available).toHaveBeenLastCalledWith(false);
  expect(stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  onSamples(new Float32Array(1600));
  expect(send).toHaveBeenCalledTimes(2);
  await client.stop();
});
