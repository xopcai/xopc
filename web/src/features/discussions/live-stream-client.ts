import { PcmFrameCapture, resamplePcm } from '@xopcai/composer-core/pcm-wav-recorder';

import { apiUrl } from '@/lib/url';

import {
  issueDiscussionLiveStreamTicket,
  type DiscussionRollingChapter,
} from './discussion-api';

export type LiveNetworkTier = 'tier1_streaming' | 'tier2_degraded' | 'tier3_offline' | 'recovering';
export type LiveAudioTrackId = 'mix' | 'mic' | 'system';

export interface LiveInterimUtterance {
  utteranceId: string;
  track: LiveAudioTrackId;
  speakerLabel?: string;
  startedAtMs: number;
  text: string;
}

export interface LiveConfirmedSegmentEvent {
  sequence: number;
  transcriptRevision: number;
  track: LiveAudioTrackId;
  speakerLabel?: string;
  startedAtMs: number;
  endedAtMs: number;
  text: string;
}

const WS_PROTOCOL = 'xopc-discussion-live-v1';
const TARGET_SAMPLE_RATE = 16_000;
const MAX_RING_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 10_000;
const DEGRADE_WINDOW_MS = 30_000;
const DEGRADE_DROP_THRESHOLD = 2;
const UPGRADE_PROBE_DELAY_MS = 30_000;
const TRACK_BYTE: Record<LiveAudioTrackId, number> = { mix: 0, mic: 1, system: 2 };

export function encodeLiveAudioBinaryFrame(
  track: LiveAudioTrackId,
  audioOffsetMs: number,
  pcm16: Int16Array,
): ArrayBuffer {
  const buffer = new ArrayBuffer(10 + pcm16.byteLength);
  const view = new DataView(buffer);
  view.setUint8(0, TRACK_BYTE[track]);
  view.setUint8(1, 1); // pcm_s16le
  view.setFloat64(2, audioOffsetMs, true);
  new Uint8Array(buffer, 10).set(new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength));
  return buffer;
}

function float32ToPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

function toWebSocketUrl(path: string): string {
  const resolved = new URL(apiUrl(path), window.location.origin);
  resolved.protocol = resolved.protocol === 'https:' ? 'wss:' : 'ws:';
  return resolved.toString();
}

interface RingEntry {
  track: LiveAudioTrackId;
  audioOffsetMs: number;
  frame: ArrayBuffer;
}

export interface DiscussionLiveStreamClientOptions {
  discussionId: string;
  stream: MediaStream;
  micStream?: MediaStream;
  systemStream?: MediaStream;
  language?: string;
  initialSequence?: number;
  timelineOffsetMs?: number;
  onTierChange?: (tier: LiveNetworkTier) => void;
  onInterim?: (utterance: LiveInterimUtterance) => void;
  onFinal?: (segment: LiveConfirmedSegmentEvent) => void;
  onRollingChapter?: (chapter: DiscussionRollingChapter) => void;
  onAudioLevel?: (level: number) => void;
}

/**
 * Bidirectional WebSocket live transcription client with:
 * - 30s local PCM ring buffer for lossless fast-catchup replay across transient drops
 * - Dual-track ("mic" vs "system") streaming when meeting_mix is active
 * - 3-tier adaptive weak-network state machine (Tier 1 WS -> Tier 2 Batch fallback -> Tier 3 Offline)
 */
export class DiscussionLiveStreamClient {
  private ws: WebSocket | null = null;
  private captures: PcmFrameCapture[] = [];
  private ring: RingEntry[] = [];
  private tier: LiveNetworkTier = 'tier2_degraded';
  private stopped = false;
  private paused = false;
  private ready = false;
  private audioOffsetMs: number;
  private confirmedAudioMs: number;
  private nextSequence: number;
  private dropTimestamps: number[] = [];
  private heartbeatTimer: number | null = null;
  private upgradeTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private lastPongAt = Date.now();
  private lastRttMs = 0;
  private readonly tracks: LiveAudioTrackId[];

  constructor(private readonly options: DiscussionLiveStreamClientOptions) {
    this.audioOffsetMs = Math.max(0, options.timelineOffsetMs ?? 0);
    this.confirmedAudioMs = this.audioOffsetMs;
    this.nextSequence = Math.max(0, options.initialSequence ?? 0);
    this.tracks = options.micStream && options.systemStream ? ['mic', 'system'] : ['mix'];
  }

  get currentTier(): LiveNetworkTier {
    return this.tier;
  }

  get isStreamingActive(): boolean {
    return this.tier === 'tier1_streaming' && this.ready && this.ws?.readyState === WebSocket.OPEN;
  }

  get lastConfirmedSequence(): number {
    return this.nextSequence - 1;
  }

  async start(): Promise<LiveNetworkTier> {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnline);
      window.addEventListener('offline', this.handleOffline);
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setTier('tier3_offline');
      return this.tier;
    }
    await this.connectStreaming();
    return this.tier;
  }

  pause(): void {
    this.paused = true;
    for (const capture of this.captures) capture.pause();
    this.sendJson({ type: 'stream.pause' });
  }

  resume(timelineOffsetMs?: number): void {
    this.paused = false;
    if (timelineOffsetMs !== undefined) {
      this.audioOffsetMs = Math.max(this.audioOffsetMs, timelineOffsetMs);
    }
    for (const capture of this.captures) capture.resume();
    this.sendJson({ type: 'stream.resume', timelineOffsetMs: this.audioOffsetMs });
  }

  async commitAndStop(): Promise<number> {
    if (this.stopped) return this.lastConfirmedSequence;
    this.stopped = true;
    this.clearTimers();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline);
      window.removeEventListener('offline', this.handleOffline);
    }
    for (const capture of this.captures) {
      try { capture.cancel(); } catch { /* ignore */ }
    }
    this.captures = [];

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const ws = this.ws;
      await new Promise<void>((resolve) => {
        const timeout = window.setTimeout(() => {
          try { ws.close(1000, 'Commit timeout'); } catch { /* ignore */ }
          resolve();
        }, 1_500);
        const onClose = () => {
          window.clearTimeout(timeout);
          resolve();
        };
        ws.addEventListener('close', onClose, { once: true });
        try {
          ws.send(JSON.stringify({ type: 'session.commit', finalAudioMs: this.audioOffsetMs }));
        } catch {
          window.clearTimeout(timeout);
          resolve();
        }
      });
    }
    this.ws = null;
    this.ring = [];
    return this.lastConfirmedSequence;
  }

  cancel(): void {
    this.stopped = true;
    this.clearTimers();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline);
      window.removeEventListener('offline', this.handleOffline);
    }
    for (const capture of this.captures) {
      try { capture.cancel(); } catch { /* ignore */ }
    }
    this.captures = [];
    if (this.ws) {
      try { this.ws.close(1000, 'Cancelled'); } catch { /* ignore */ }
      this.ws = null;
    }
    this.ring = [];
  }

  private setTier(next: LiveNetworkTier): void {
    if (this.tier === next) return;
    this.tier = next;
    this.options.onTierChange?.(next);
  }

  private clearTimers(): void {
    if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
    if (this.upgradeTimer !== null) window.clearTimeout(this.upgradeTimer);
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.heartbeatTimer = null;
    this.upgradeTimer = null;
    this.reconnectTimer = null;
  }

  private handleOffline = () => {
    if (this.stopped) return;
    this.ready = false;
    if (this.ws) {
      try { this.ws.close(4000, 'Offline'); } catch { /* ignore */ }
      this.ws = null;
    }
    this.setTier('tier3_offline');
  };

  private handleOnline = () => {
    if (this.stopped) return;
    this.setTier('recovering');
    this.dropTimestamps = [];
    void this.connectStreaming();
  };

  private sendJson(payload: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private async ensureCapturesStarted(): Promise<void> {
    if (this.captures.length > 0 || this.stopped) return;
    const attach = async (stream: MediaStream, track: LiveAudioTrackId) => {
      let trackSamples = 0;
      const startOffsetMs = this.audioOffsetMs;
      const capture = await PcmFrameCapture.start(stream, {
        onSamples: (rawSamples) => {
          if (this.stopped || this.paused || rawSamples.length === 0) return;
          const resampled = resamplePcm(rawSamples, capture.sampleRate, TARGET_SAMPLE_RATE);
          const offsetMs = startOffsetMs + Math.round((trackSamples / TARGET_SAMPLE_RATE) * 1_000);
          trackSamples += resampled.length;
          this.audioOffsetMs = Math.max(this.audioOffsetMs, offsetMs + Math.round((resampled.length / TARGET_SAMPLE_RATE) * 1_000));
          const pcm16 = float32ToPcm16(resampled);
          const frame = encodeLiveAudioBinaryFrame(track, offsetMs, pcm16);
          this.pushRing({ track, audioOffsetMs: offsetMs, frame });
          if (this.ready && this.ws && this.ws.readyState === WebSocket.OPEN) {
            if (this.ws.bufferedAmount > 256 * 1024) {
              this.recordDropAndMaybeDegrade('client_backpressure');
              return;
            }
            this.ws.send(frame);
          }
        },
      });
      if (this.stopped) {
        capture.cancel();
        return;
      }
      this.captures.push(capture);
    };

    if (this.options.micStream && this.options.systemStream) {
      await Promise.all([
        attach(this.options.micStream, 'mic'),
        attach(this.options.systemStream, 'system'),
      ]);
    } else {
      await attach(this.options.stream, 'mix');
    }
  }

  private pushRing(entry: RingEntry): void {
    this.ring.push(entry);
    const cutoff = Math.max(this.confirmedAudioMs, this.audioOffsetMs - MAX_RING_MS);
    while (this.ring.length > 0 && this.ring[0].audioOffsetMs < cutoff) {
      this.ring.shift();
    }
  }

  private replayRing(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    for (const entry of this.ring) {
      if (entry.audioOffsetMs >= this.confirmedAudioMs) {
        if (this.ws.bufferedAmount > 256 * 1024) break;
        this.ws.send(entry.frame);
      }
    }
  }

  private recordDropAndMaybeDegrade(reason: string): void {
    if (this.stopped) return;
    this.ready = false;
    if (this.ws) {
      try { this.ws.close(4001, reason); } catch { /* ignore */ }
      this.ws = null;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setTier('tier3_offline');
      return;
    }
    const now = Date.now();
    this.dropTimestamps = this.dropTimestamps.filter((ts) => now - ts <= DEGRADE_WINDOW_MS);
    this.dropTimestamps.push(now);
    if (this.dropTimestamps.length >= DEGRADE_DROP_THRESHOLD) {
      this.setTier('tier2_degraded');
      this.scheduleUpgradeProbe(UPGRADE_PROBE_DELAY_MS);
    } else {
      this.setTier('recovering');
      if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = window.setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.stopped) void this.connectStreaming();
      }, 1_500);
    }
  }

  private scheduleUpgradeProbe(delayMs: number): void {
    if (this.upgradeTimer !== null) window.clearTimeout(this.upgradeTimer);
    this.upgradeTimer = window.setTimeout(() => {
      this.upgradeTimer = null;
      if (this.stopped || this.tier === 'tier3_offline') return;
      this.dropTimestamps = [];
      void this.connectStreaming();
    }, delayMs);
  }

  private async connectStreaming(): Promise<void> {
    if (this.stopped || typeof WebSocket === 'undefined') {
      this.setTier('tier2_degraded');
      return;
    }
    let ticketResp;
    try {
      ticketResp = await issueDiscussionLiveStreamTicket(this.options.discussionId, this.options.language);
    } catch {
      this.setTier(navigator.onLine ? 'tier2_degraded' : 'tier3_offline');
      this.scheduleUpgradeProbe(UPGRADE_PROBE_DELAY_MS);
      return;
    }
    if (this.stopped) return;
    if (!ticketResp.capabilities.streaming) {
      this.setTier('tier2_degraded');
      return;
    }
    try {
      await this.ensureCapturesStarted();
    } catch {
      this.setTier('tier2_degraded');
      return;
    }
    if (this.stopped) return;

    const ws = new WebSocket(toWebSocketUrl(ticketResp.wsPath), [WS_PROTOCOL, ticketResp.ticket]);
    this.ws = ws;
    this.lastPongAt = Date.now();

    ws.onopen = () => {
      if (this.stopped || this.ws !== ws) return;
      ws.send(JSON.stringify({
        type: 'session.start',
        discussionId: this.options.discussionId,
        resumeFromAudioMs: this.confirmedAudioMs,
        nextSequence: this.nextSequence,
        codec: 'pcm_s16le',
        sampleRate: TARGET_SAMPLE_RATE,
        tracks: this.tracks,
        ...(this.options.language ? { language: this.options.language } : {}),
      }));
      if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = window.setInterval(() => {
        if (this.stopped || this.ws !== ws) return;
        if (Date.now() - this.lastPongAt > HEARTBEAT_TIMEOUT_MS) {
          this.recordDropAndMaybeDegrade('heartbeat_timeout');
          return;
        }
        this.sendJson({ type: 'ping', ts: Date.now(), clientAudioMs: this.audioOffsetMs });
      }, HEARTBEAT_INTERVAL_MS);
    };

    ws.onmessage = (event) => {
      if (this.stopped || this.ws !== ws || typeof event.data !== 'string') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = msg.type;
      if (type === 'ready') {
        this.ready = true;
        this.setTier('tier1_streaming');
        this.replayRing();
        return;
      }
      if (type === 'pong') {
        this.lastPongAt = Date.now();
        if (typeof msg.ts === 'number') {
          this.lastRttMs = Math.max(0, Date.now() - msg.ts);
          if (this.lastRttMs > 1_800) {
            this.recordDropAndMaybeDegrade('high_rtt');
            return;
          }
        }
        if (typeof msg.confirmedAudioMs === 'number' && Number.isFinite(msg.confirmedAudioMs)) {
          this.confirmedAudioMs = Math.max(this.confirmedAudioMs, msg.confirmedAudioMs);
        }
        return;
      }
      if (type === 'transcript.interim') {
        this.options.onInterim?.({
          utteranceId: String(msg.utteranceId ?? ''),
          track: (msg.track as LiveAudioTrackId) ?? 'mix',
          ...(typeof msg.speakerLabel === 'string' ? { speakerLabel: msg.speakerLabel } : {}),
          startedAtMs: Number(msg.startedAtMs ?? 0),
          text: String(msg.text ?? ''),
        });
        return;
      }
      if (type === 'transcript.final') {
        const seq = Number(msg.sequence ?? this.nextSequence);
        const endedAtMs = Number(msg.endedAtMs ?? this.audioOffsetMs);
        this.nextSequence = Math.max(this.nextSequence, seq + 1);
        this.confirmedAudioMs = Math.max(this.confirmedAudioMs, endedAtMs);
        this.options.onFinal?.({
          sequence: seq,
          transcriptRevision: Number(msg.transcriptRevision ?? 0),
          track: (msg.track as LiveAudioTrackId) ?? 'mix',
          ...(typeof msg.speakerLabel === 'string' ? { speakerLabel: msg.speakerLabel } : {}),
          startedAtMs: Number(msg.startedAtMs ?? 0),
          endedAtMs,
          text: String(msg.text ?? ''),
        });
        return;
      }
      if (type === 'chapter.rolling' && msg.chapter && typeof msg.chapter === 'object') {
        this.options.onRollingChapter?.(msg.chapter as DiscussionRollingChapter);
        return;
      }
      if (type === 'degrade.suggest') {
        this.ready = false;
        this.setTier('tier2_degraded');
        const retryAfter = typeof msg.retryStreamingAfterMs === 'number' ? msg.retryStreamingAfterMs : UPGRADE_PROBE_DELAY_MS;
        this.scheduleUpgradeProbe(retryAfter);
      }
    };

    ws.onerror = () => {
      if (this.ws === ws && !this.stopped) {
        this.recordDropAndMaybeDegrade('ws_error');
      }
    };

    ws.onclose = () => {
      if (this.ws === ws && !this.stopped && this.tier === 'tier1_streaming') {
        this.recordDropAndMaybeDegrade('ws_closed');
      }
    };
  }
}
