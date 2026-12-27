/**
 * Browser / Electron WebRTC (`webrtc-opus`) media client for Voice Protocol v4.
 * Pairs with `xopc-link-daemon`'s pure-Rust `str0m` WebRTC endpoint and enforces
 * a 2.5s ICE connection race timeout with automatic fallback to WebSocket media.
 */

export const WEBRTC_CONNECT_TIMEOUT_MS = 2_500;

export interface WebRtcSignalMessage {
  kind: 'offer' | 'answer' | 'candidate';
  sdp?: string;
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

export interface WebRtcVoiceMediaOptions {
  iceServers: RTCIceServer[];
  stream: MediaStream;
  sendSignal: (signal: WebRtcSignalMessage) => void;
  onRemoteTrack?: (stream: MediaStream) => void;
  onFallback: (reason: string) => void;
}

function preferOpusDtxFec(sdp: string): string {
  return sdp.replace(/a=fmtp:(\d+) ([^\r\n]*)/g, (line, pt: string, params: string) => {
    if (!sdp.includes(`a=rtpmap:${pt} opus/48000`)) return line;
    const parts = new Set(params.split(';').map((p) => p.trim()).filter(Boolean));
    parts.add('minptime=10');
    parts.add('useinbandfec=1');
    parts.add('usedtx=1');
    return `a=fmtp:${pt} ${[...parts].join(';')}`;
  });
}

export class WebRtcVoiceMediaClient {
  private readonly pc: RTCPeerConnection;
  private connectTimer: number | undefined;
  private connected = false;
  private closed = false;

  constructor(private readonly options: WebRtcVoiceMediaOptions) {
    this.pc = new RTCPeerConnection({ iceServers: options.iceServers });
    for (const track of options.stream.getAudioTracks()) {
      this.pc.addTrack(track, options.stream);
    }

    this.pc.onicecandidate = (ev) => {
      if (this.closed || !ev.candidate?.candidate) return;
      this.options.sendSignal({
        kind: 'candidate',
        candidate: ev.candidate.candidate,
        sdpMid: ev.candidate.sdpMid,
        sdpMLineIndex: ev.candidate.sdpMLineIndex,
      });
    };

    this.pc.ontrack = (ev) => {
      if (this.closed) return;
      const remoteStream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.options.onRemoteTrack?.(remoteStream);
    };

    this.pc.oniceconnectionstatechange = () => {
      if (this.closed) return;
      const state = this.pc.iceConnectionState;
      if (state === 'connected' || state === 'completed') {
        this.connected = true;
        this.clearTimer();
      } else if (state === 'failed' || state === 'disconnected') {
        this.triggerFallback(`ice_${state}`);
      }
    };
  }

  async startOffer(): Promise<void> {
    if (this.closed) return;
    this.connectTimer = window.setTimeout(() => {
      if (!this.connected && !this.closed) {
        this.triggerFallback('ice_connect_timeout');
      }
    }, WEBRTC_CONNECT_TIMEOUT_MS);

    try {
      const offer = await this.pc.createOffer({ offerToReceiveAudio: true });
      const tunedSdp = offer.sdp ? preferOpusDtxFec(offer.sdp) : offer.sdp;
      await this.pc.setLocalDescription({ type: 'offer', sdp: tunedSdp });
      if (!this.closed && tunedSdp) {
        this.options.sendSignal({ kind: 'offer', sdp: tunedSdp });
      }
    } catch {
      this.triggerFallback('offer_creation_failed');
    }
  }

  async handleRemoteSignal(signal: WebRtcSignalMessage): Promise<void> {
    if (this.closed) return;
    try {
      if (signal.kind === 'answer' && signal.sdp) {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      } else if (signal.kind === 'candidate' && signal.candidate) {
        await this.pc.addIceCandidate({
          candidate: signal.candidate,
          sdpMid: signal.sdpMid ?? undefined,
          sdpMLineIndex: signal.sdpMLineIndex ?? undefined,
        });
      }
    } catch {
      this.triggerFallback('remote_signal_failed');
    }
  }

  get isConnected(): boolean {
    return this.connected && !this.closed;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer();
    try {
      this.pc.close();
    } catch {
      // ignore
    }
  }

  private clearTimer(): void {
    if (this.connectTimer !== undefined) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = undefined;
    }
  }

  private triggerFallback(reason: string): void {
    if (this.closed) return;
    this.close();
    this.options.onFallback(reason);
  }
}
