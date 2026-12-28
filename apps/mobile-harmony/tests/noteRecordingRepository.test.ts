import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NOTE_RECORDING_LIVE_WS_PATH,
  NOTE_RECORDING_LIVE_WS_PROTOCOL,
  NoteRecordingSchema,
  NoteRecordingStreamTicketResponseSchema,
} from '../../../packages/gateway-contract/src/note-recordings';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  transferAuth: vi.fn(),
  connectionRevision: vi.fn(() => 1),
  assertConnection: vi.fn(),
  signedHttpRequest: vi.fn(),
  destroy: vi.fn(),
}));

vi.mock('@kit.CoreFileKit', () => ({
  fileIo: {
    OpenMode: { READ_ONLY: 0 },
    open: vi.fn(),
    stat: vi.fn(),
    read: vi.fn(),
    close: vi.fn(),
  },
}));
vi.mock('@kit.NetworkKit', () => ({
  http: {
    RequestMethod: { GET: 'GET', POST: 'POST' },
    HttpDataType: { STRING: 0, ARRAY_BUFFER: 2 },
    createHttp: () => ({ destroy: mocks.destroy }),
  },
}));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: {
    request: mocks.request,
    transferAuth: mocks.transferAuth,
    connectionRevision: mocks.connectionRevision,
    assertConnection: mocks.assertConnection,
  },
}));
vi.mock('../entry/src/main/ets/service/requestProof.ets', () => ({
  signedHttpRequest: mocks.signedHttpRequest,
}));

import { XopcNoteRecordingRepository } from '../entry/src/main/ets/repository/noteRecordingRepository.ets';

const SAMPLE_RECORDING = NoteRecordingSchema.parse({
  id: 'rec-1',
  noteId: 'note-1',
  clipIndex: 1,
  status: 'ready',
  audioAttachmentId: 'att-1',
  audioUrl: '/api/notes/note-1/recordings/rec-1/audio',
  mimeType: 'audio/wav',
  durationMs: 4200,
  transcriptText: 'Hello world',
  language: 'en',
  source: 'mobile',
  recordedAt: 1700000000000,
  finishedAt: 1700000004200,
  createdAt: 1700000000000,
  updatedAt: 1700000004200,
  segments: [{ sequence: 0, startedAtMs: 0, endedAtMs: 4200, text: 'Hello world' }],
});

describe('XopcNoteRecordingRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.connectionRevision.mockReturnValue(1);
    mocks.transferAuth.mockResolvedValue({ origin: 'https://gw.local', token: 'xopc_at_1' });
  });

  it('lists, starts, requests stream-ticket, finishes via JSON, and deletes via /api/notes/:noteId/recordings', async () => {
    const repo = new XopcNoteRecordingRepository();

    mocks.request.mockResolvedValueOnce(JSON.stringify({ noteId: 'note/1', recordings: [SAMPLE_RECORDING] }));
    const list = await repo.list('note/1');
    expect(mocks.request).toHaveBeenLastCalledWith('/api/notes/note%2F1/recordings');
    expect(list).toHaveLength(1);

    mocks.request.mockResolvedValueOnce(JSON.stringify({ ...SAMPLE_RECORDING, status: 'recording' }));
    const created = await repo.start('note-1', 'zh', 1700000000000);
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/notes/note-1/recordings',
      'POST',
      JSON.stringify({ source: 'mobile', language: 'zh', recordedAt: 1700000000000 }),
    );
    expect(created.clipIndex).toBe(1);

    const ticket = NoteRecordingStreamTicketResponseSchema.parse({
      ticket: 't1',
      wsPath: NOTE_RECORDING_LIVE_WS_PATH,
      protocol: NOTE_RECORDING_LIVE_WS_PROTOCOL,
      capabilities: { streaming: true, dualTrack: false, sampleRate: 16000 },
    });
    mocks.request.mockResolvedValueOnce(JSON.stringify(ticket));
    const issued = await repo.streamTicket('note-1', 'rec-1', 'zh');
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/notes/note-1/recordings/rec-1/stream-ticket',
      'POST',
      JSON.stringify({ language: 'zh' }),
    );
    expect(issued.protocol).toBe(NOTE_RECORDING_LIVE_WS_PROTOCOL);

    mocks.request.mockResolvedValueOnce(JSON.stringify(SAMPLE_RECORDING));
    const finished = await repo.finish('note-1', 'rec-1', {
      durationMs: 4200,
      transcriptText: 'Hello world',
      language: 'en',
      segments: SAMPLE_RECORDING.segments,
    });
    expect(mocks.request).toHaveBeenLastCalledWith(
      '/api/notes/note-1/recordings/rec-1/finish',
      'POST',
      JSON.stringify({
        durationMs: 4200,
        transcriptText: 'Hello world',
        language: 'en',
        segments: SAMPLE_RECORDING.segments,
      }),
    );
    expect(finished.status).toBe('ready');

    mocks.request.mockResolvedValueOnce(JSON.stringify({ deleted: true }));
    expect(await repo.remove('note-1', 'rec-1')).toBe(true);
    expect(mocks.request).toHaveBeenLastCalledWith('/api/notes/note-1/recordings/rec-1', 'DELETE');
  });

  it('uploads WAV via multipart /finish and downloads clip audio via /audio', async () => {
    const repo = new XopcNoteRecordingRepository();
    const wav = new Uint8Array([82, 73, 70, 70]);

    mocks.signedHttpRequest.mockResolvedValueOnce({
      responseCode: 200,
      result: JSON.stringify(SAMPLE_RECORDING),
    });
    const finished = await repo.finish('note-1', 'rec-1', {
      durationMs: 4200,
      transcriptText: 'Hello world',
      language: 'en',
      segments: SAMPLE_RECORDING.segments,
      wav,
      fileName: 'clip-1.wav',
      mimeType: 'audio/wav',
    });
    expect(finished.id).toBe('rec-1');
    const [reqObj, url, options] = mocks.signedHttpRequest.mock.calls[0];
    expect(reqObj).toBeDefined();
    expect(url).toBe('https://gw.local/api/notes/note-1/recordings/rec-1/finish');
    expect(options.method).toBe('POST');
    expect(options.multiFormDataList.map((part: { name: string }) => part.name)).toEqual([
      'file',
      'durationMs',
      'transcriptText',
      'language',
      'segmentsJson',
    ]);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);

    const audioBytes = new Uint8Array([1, 2, 3, 4]).buffer;
    mocks.signedHttpRequest.mockResolvedValueOnce({ responseCode: 206, result: audioBytes });
    const downloaded = await repo.audio('note-1', 'rec-1');
    expect(downloaded.byteLength).toBe(4);
    expect(mocks.signedHttpRequest.mock.calls[1][1]).toBe('https://gw.local/api/notes/note-1/recordings/rec-1/audio');
    expect(mocks.destroy).toHaveBeenCalledTimes(2);
  });
});
