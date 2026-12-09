// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { startPreviewDocument } from './preview-document';

afterEach(() => {
  document.body.innerHTML = '';
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLCanvasElement.prototype, 'captureStream');
});

it('rejects a document outside the authorized origin before connecting a port', async () => {
  const connect = vi.fn();
  vi.stubGlobal('chrome', { runtime: { connect } });
  await expect(startPreviewDocument('req-1', 'https://other.invalid', 10_000)).resolves.toBe(false);
  expect(connect).not.toHaveBeenCalled();
});

it('still sends an SDP answer when a queued ICE candidate fails addIceCandidate', async () => {
  let onPortMessage: ((msg: unknown) => void) | undefined;
  const postMessage = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal('chrome', {
    runtime: {
      connect: vi.fn(() => ({
        postMessage,
        disconnect,
        onDisconnect: { addListener: vi.fn() },
        onMessage: { addListener: (fn: (msg: unknown) => void) => { onPortMessage = fn; } },
      })),
    },
  });
  const track = { kind: 'video', contentHint: '', addEventListener: vi.fn(), stop: vi.fn() };
  const captureStream = vi.fn(() => ({
    getVideoTracks: () => [track],
    getTracks: () => [track],
  }));
  Object.defineProperty(HTMLCanvasElement.prototype, 'captureStream', { configurable: true, value: captureStream });
  const setStreams = vi.fn();
  const replaceTrack = vi.fn().mockResolvedValue(undefined);
  const peerStub = {
    signalingState: 'stable',
    remoteDescription: null as RTCSessionDescriptionInit | null,
    localDescription: null as RTCSessionDescriptionInit | null,
    onicecandidate: null as ((event: unknown) => void) | null,
    setRemoteDescription: vi.fn(async (desc: RTCSessionDescriptionInit) => { peerStub.remoteDescription = desc; }),
    addIceCandidate: vi.fn().mockRejectedValue(new Error('Invalid candidate')),
    getTransceivers: () => [{ direction: 'recvonly', sender: { replaceTrack, setStreams } }],
    getSenders: () => [{ track, getParameters: () => ({ encodings: [{}] }), setParameters: vi.fn().mockResolvedValue(undefined) }],
    createAnswer: vi.fn().mockResolvedValue({ type: 'answer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n' }),
    setLocalDescription: vi.fn(async (desc: RTCSessionDescriptionInit) => { peerStub.localDescription = desc; }),
    close: vi.fn(),
  };
  vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return peerStub; }));

  history.replaceState(null, '', '/#/login');
  document.body.innerHTML = '<main><input type="password"></main>';
  await expect(startPreviewDocument('req-ok', location.origin, 10_000)).resolves.toBe(true);
  expect(postMessage).toHaveBeenCalledWith({ type: 'ready' });
  expect(disconnect).not.toHaveBeenCalled();
  expect(captureStream).toHaveBeenCalledWith(0);

  onPortMessage?.({ type: 'accepted', requestId: 'req-ok' });
  onPortMessage?.({ type: 'signal', requestId: 'req-ok', signal: { type: 'candidate', candidate: 'bad' } });
  onPortMessage?.({
    type: 'signal',
    requestId: 'req-ok',
    signal: { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n' },
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(peerStub.createAnswer).toHaveBeenCalledOnce();
  expect(setStreams).toHaveBeenCalledOnce();
  expect(postMessage).toHaveBeenCalledWith({
    type: 'signal',
    requestId: 'req-ok',
    signal: { type: 'answer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n' },
  });
  onPortMessage?.({ type: 'stop' });
});
