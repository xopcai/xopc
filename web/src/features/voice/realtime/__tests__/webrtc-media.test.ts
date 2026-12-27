// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WEBRTC_CONNECT_TIMEOUT_MS, WebRtcVoiceMediaClient } from '../webrtc-media';

describe('WebRtcVoiceMediaClient', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('negotiates Opus DTX/FEC offer and falls back automatically when ICE times out after 2.5s', async () => {
    vi.useFakeTimers();
    const sendSignal = vi.fn();
    const onFallback = vi.fn();
    let createdPc!: FakeRTCPeerConnection;

    class FakeRTCPeerConnection {
      iceConnectionState: RTCIceConnectionState = 'new';
      onicecandidate: ((ev: { candidate: RTCIceCandidate | null }) => void) | null = null;
      ontrack: ((ev: RTCTrackEvent) => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;
      addTrack = vi.fn();
      createOffer = vi.fn(async () => ({
        type: 'offer' as const,
        sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10\r\n',
      }));
      setLocalDescription = vi.fn(async () => {});
      setRemoteDescription = vi.fn(async () => {});
      addIceCandidate = vi.fn(async () => {});
      close = vi.fn();
      constructor() {
        createdPc = this;
      }
    }
    vi.stubGlobal('RTCPeerConnection', FakeRTCPeerConnection);

    const fakeStream = { getAudioTracks: () => [{ kind: 'audio' }] } as unknown as MediaStream;
    const client = new WebRtcVoiceMediaClient({
      iceServers: [],
      stream: fakeStream,
      sendSignal,
      onFallback,
    });

    await client.startOffer();
    expect(sendSignal).toHaveBeenCalledOnce();
    const sentOffer = sendSignal.mock.calls[0][0];
    expect(sentOffer.kind).toBe('offer');
    expect(sentOffer.sdp).toContain('useinbandfec=1');
    expect(sentOffer.sdp).toContain('usedtx=1');

    // Remote answer applied cleanly
    await client.handleRemoteSignal({ kind: 'answer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' });
    expect(createdPc.setRemoteDescription).toHaveBeenCalledOnce();

    // If ICE never connects within 2.5s, automatically falls back to WebSocket
    await vi.advanceTimersByTimeAsync(WEBRTC_CONNECT_TIMEOUT_MS);
    expect(onFallback).toHaveBeenCalledWith('ice_connect_timeout');
    expect(createdPc.close).toHaveBeenCalledOnce();
  });
});
