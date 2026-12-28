import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';
import type { WebSocket } from 'ws';
import {
  NOTE_RECORDING_LIVE_WS_PATH,
  NOTE_RECORDING_LIVE_WS_PROTOCOL,
  type NoteRecordingStreamTicketResponse,
} from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import type { StreamingSttEvent, StreamingSttOpenRequest, StreamingSttSession } from '../../media-understanding/types.js';
import { withModelUsageOrigin } from '../../providers/model-usage.js';
import { createLogger } from '../../utils/logger.js';
import { resolveStreamingStt } from '../../voice/realtime/runtime.js';
import { isTunnelUpgrade, resolveP2pUpgradePeerId } from '../../gateway/security/tunnel-ingress.js';
import { TUNNEL_BROWSER_PREFIX, verifyTunnelBrowserUpgrade } from '../../gateway/security/tunnel-browser.js';
import { appendNoteRecordingSegment, getNoteRecording } from './repository.js';
import { syncNoteRecordingsIndex } from '../../storage/sqlite/notes-repository.js';

const log = createLogger('NoteRecordingLiveStream');
const { WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');

const TICKET_TTL_MS = 30_000;
const MAX_ACTIVE_TICKETS = 256;
const HEARTBEAT_TIMEOUT_MS = 20_000;
const MAX_GATEWAY_RING_BYTES = 16_000 * 2 * 15; // 15s of 16kHz PCM16 per track
const MAX_UPSTREAM_FAILURES_IN_WINDOW = 4;
const UPSTREAM_FAILURE_WINDOW_MS = 60_000;
const UPSTREAM_RECONNECT_BASE_DELAY_MS = 350;

type TrackId = 'mix' | 'mic' | 'system';

const TRACK_BY_BYTE: Record<number, TrackId> = {
  0: 'mix',
  1: 'mic',
  2: 'system',
};

interface StreamClaim {
  recordingId: string;
  noteId: string;
  origin: string;
  principal: string;
  principalKind?: 'owner' | 'device' | 'trusted-proxy';
  p2pPeerId?: string;
  language?: string;
  expiresAt: number;
}

interface BufferedAudioFrame {
  audioOffsetMs: number;
  pcm: Buffer;
}

interface TrackState {
  track: TrackId;
  session?: StreamingSttSession;
  opening?: Promise<void>;
  ring: BufferedAudioFrame[];
  ringBytes: number;
  utteranceStartMs: number;
  lastAudioMs: number;
  confirmedAudioMs: number;
  failureTimestamps: number[];
  reconnectTimer?: ReturnType<typeof setTimeout>;
  speakerLabel?: string;
}

export interface NoteRecordingLiveStreamDeps {
  getConfig: () => Config;
  principalActive?: (principal: string) => boolean;
  emit?: (type: string, payload: unknown) => void;
  openStream?: (request: StreamingSttOpenRequest) => Promise<StreamingSttSession>;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Binary frame layout:
 *  [0]     uint8   track (0=mix, 1=mic, 2=system)
 *  [1]     uint8   codec (1=pcm_s16le)
 *  [2..9]  f64 LE  audioOffsetMs
 *  [10..]  bytes   PCM16 16kHz mono payload
 */
export function parseLiveAudioBinaryFrame(data: Buffer): {
  track: TrackId;
  codec: number;
  audioOffsetMs: number;
  payload: Buffer;
} | null {
  if (data.length <= 10) return null;
  const track = TRACK_BY_BYTE[data[0]!];
  if (!track) return null;
  const codec = data[1]!;
  const audioOffsetMs = data.readDoubleLE(2);
  if (!Number.isFinite(audioOffsetMs) || audioOffsetMs < 0) return null;
  return { track, codec, audioOffsetMs, payload: data.subarray(10) };
}

export class NoteRecordingLiveStreamGateway {
  private readonly tickets = new Map<string, StreamClaim>();
  private readonly connections = new Map<WebSocket, StreamClaim>();
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    perMessageDeflate: false,
    handleProtocols: (protocols) =>
      (protocols.has(NOTE_RECORDING_LIVE_WS_PROTOCOL) ? NOTE_RECORDING_LIVE_WS_PROTOCOL : false),
  });

  constructor(private readonly deps: NoteRecordingLiveStreamDeps) {}

  getCapabilities(): { streaming: boolean; dualTrack: boolean; sampleRate: number } {
    const streaming = Boolean(this.deps.openStream || resolveStreamingStt(this.deps.getConfig()));
    return { streaming, dualTrack: streaming, sampleRate: 16_000 };
  }

  issue(input: {
    recordingId: string;
    noteId: string;
    origin: string;
    principal: string;
    principalKind?: 'owner' | 'device' | 'trusted-proxy';
    p2pPeerId?: string;
    language?: string;
  }): NoteRecordingStreamTicketResponse {
    const now = Date.now();
    for (const [key, claim] of this.tickets) {
      if (claim.expiresAt < now) this.tickets.delete(key);
    }
    while (this.tickets.size >= MAX_ACTIVE_TICKETS) {
      const oldestKey = this.tickets.keys().next().value;
      if (!oldestKey) break;
      this.tickets.delete(oldestKey);
    }
    const ticket = randomBytes(32).toString('base64url');
    this.tickets.set(sha256(ticket), {
      recordingId: input.recordingId,
      noteId: input.noteId,
      origin: input.origin,
      principal: input.principal,
      ...(input.principalKind ? { principalKind: input.principalKind } : {}),
      ...(input.p2pPeerId ? { p2pPeerId: input.p2pPeerId } : {}),
      ...(input.language ? { language: input.language } : {}),
      expiresAt: now + TICKET_TTL_MS,
    });
    return {
      ticket,
      wsPath: NOTE_RECORDING_LIVE_WS_PATH,
      protocol: NOTE_RECORDING_LIVE_WS_PROTOCOL,
      capabilities: this.getCapabilities(),
    };
  }

  handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): boolean {
    const parsed = new URL(req.url ?? '/', 'http://gateway.local');
    if (parsed.pathname !== NOTE_RECORDING_LIVE_WS_PATH) return false;
    const protocols = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((v) => v.trim());
    const ticket = protocols.find((v) => /^[\w-]{43}$/.test(v)) ?? '';
    const key = sha256(ticket);
    const claim = this.tickets.get(key);
    this.tickets.delete(key);

    const originAllowed = !req.headers.origin || req.headers.origin === claim?.origin;
    const active = !claim || (this.deps.principalActive ? this.deps.principalActive(claim.principal) : true);
    const tunnelBrowser = claim?.principal.startsWith(TUNNEL_BROWSER_PREFIX);
    const isPairedDevice = claim?.principalKind === 'device';
    const upgradeP2pPeerId = resolveP2pUpgradePeerId(req);
    const p2pPeerAllowed = !upgradeP2pPeerId || !claim?.p2pPeerId || upgradeP2pPeerId === claim.p2pPeerId;
    const ingressAllowed = tunnelBrowser
      ? verifyTunnelBrowserUpgrade(req, claim!.principal)
      : isPairedDevice
        ? p2pPeerAllowed
        : !isTunnelUpgrade(req);
    if (
      !protocols.includes(NOTE_RECORDING_LIVE_WS_PROTOCOL)
      || !claim
      || claim.expiresAt < Date.now()
      || !originAllowed
      || !active
      || !ingressAllowed
      || this.wss.clients.size >= 16
    ) {
      socket.destroy();
      return true;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      void this.handleConnection(ws, claim);
    });
    return true;
  }

  disconnectPrincipal(principal: string): void {
    for (const [ws, claim] of this.connections) {
      if (claim.principal === principal) ws.close(4401, 'Session revoked');
    }
  }

  close(): void {
    this.tickets.clear();
    for (const ws of this.connections.keys()) {
      try { ws.close(1001, 'Gateway shutting down'); } catch { /* ignore */ }
    }
    this.connections.clear();
    this.wss.close();
  }

  private async handleConnection(ws: WebSocket, claim: StreamClaim): Promise<void> {
    this.connections.set(ws, claim);
    const controller = new AbortController();
    const tracks = new Map<TrackId, TrackState>();
    let disposed = false;
    let sessionStarted = false;
    let paused = false;
    let lastSeenAt = Date.now();
    let languageHint = claim.language;
    let nextSequenceHint: number | undefined;
    let degraded = false;

    const abortAllTrackSessions = (reason: string) => {
      for (const st of tracks.values()) {
        if (st.reconnectTimer) {
          clearTimeout(st.reconnectTimer);
          st.reconnectTimer = undefined;
        }
        if (st.session) {
          try { st.session.abort(reason); } catch { /* ignore */ }
          st.session = undefined;
        }
      }
    };

    const enterDegraded = (reason: string) => {
      if (degraded) return;
      degraded = true;
      abortAllTrackSessions(reason);
      sendJson({ type: 'degraded', reason });
    };

    const sendJson = (payload: unknown) => {
      if (!disposed && ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    const getTrackState = (track: TrackId, zh: boolean): TrackState => {
      let state = tracks.get(track);
      if (!state) {
        state = {
          track,
          ring: [],
          ringBytes: 0,
          utteranceStartMs: 0,
          lastAudioMs: 0,
          confirmedAudioMs: 0,
          failureTimestamps: [],
          speakerLabel: track === 'mic'
            ? (zh ? '我' : 'Me')
            : track === 'system'
              ? (zh ? '对方' : 'Remote')
              : undefined,
        };
        tracks.set(track, state);
      }
      return state;
    };

    const trimRing = (state: TrackState, upToMs: number) => {
      while (state.ring.length > 0 && state.ring[0]!.audioOffsetMs < upToMs) {
        const removed = state.ring.shift()!;
        state.ringBytes -= removed.pcm.length;
      }
      while (state.ringBytes > MAX_GATEWAY_RING_BYTES && state.ring.length > 1) {
        const removed = state.ring.shift()!;
        state.ringBytes -= removed.pcm.length;
      }
    };

    const openTrackUpstream = async (state: TrackState): Promise<void> => {
      if (disposed || degraded || state.session || state.opening) return state.opening;
      const run = (async () => {
        const config = this.deps.getConfig();
        const resolved = this.deps.openStream ? undefined : resolveStreamingStt(config, languageHint);
        if (!this.deps.openStream && !resolved) {
          enterDegraded('streaming_stt_unavailable');
          return;
        }
        const onEvent = (event: StreamingSttEvent) => {
          if (disposed) return;
          if (event.type === 'speech_started') {
            state.utteranceStartMs = Math.max(state.confirmedAudioMs, state.lastAudioMs - 400);
            return;
          }
          if (event.type === 'transcript_delta') {
            sendJson({
              type: 'transcript.interim',
              utteranceId: event.utteranceId,
              track: state.track,
              ...(state.speakerLabel ? { speakerLabel: state.speakerLabel } : {}),
              startedAtMs: state.utteranceStartMs,
              text: event.text,
            });
            return;
          }
          if (event.type === 'transcript_final') {
            const endedAtMs = Math.max(state.utteranceStartMs + 200, state.lastAudioMs);
            const clean = event.text.trim();
            const startedAtMs = state.utteranceStartMs;
            state.confirmedAudioMs = endedAtMs;
            state.utteranceStartMs = endedAtMs;
            trimRing(state, endedAtMs);
            if (!clean) return;
            const segment = appendNoteRecordingSegment({
              recordingId: claim.recordingId,
              sequence: nextSequenceHint,
              startedAtMs,
              endedAtMs,
              text: clean,
              speakerLabel: state.speakerLabel,
              language: event.language ?? languageHint,
            });
            if (segment) {
              nextSequenceHint = segment.sequence + 1;
              syncNoteRecordingsIndex(claim.noteId);
              sendJson({
                type: 'transcript.final',
                segment,
              });
              this.deps.emit?.('note.recording.segment', {
                noteId: claim.noteId,
                recordingId: claim.recordingId,
                segment,
              });
            }
            return;
          }
          if (event.type === 'error') {
            log.warn(
              { err: event.error, recordingId: claim.recordingId, track: state.track },
              'Upstream streaming STT error; attempting transparent reconnect',
            );
            const failedSession = state.session;
            state.session = undefined;
            try { failedSession?.abort('Upstream STT error'); } catch { /* ignore */ }
            const now = Date.now();
            state.failureTimestamps = state.failureTimestamps.filter((ts) => now - ts <= UPSTREAM_FAILURE_WINDOW_MS);
            state.failureTimestamps.push(now);
            if (state.failureTimestamps.length >= MAX_UPSTREAM_FAILURES_IN_WINDOW) {
              enterDegraded('upstream_stt_jitter');
            } else if (!state.reconnectTimer && !disposed && !degraded) {
              const delayMs = UPSTREAM_RECONNECT_BASE_DELAY_MS * state.failureTimestamps.length;
              state.reconnectTimer = setTimeout(() => {
                state.reconnectTimer = undefined;
                if (disposed || degraded) return;
                void openTrackUpstream(state).catch(() => undefined);
              }, delayMs);
              state.reconnectTimer.unref?.();
            }
          }
        };

        const openReq: StreamingSttOpenRequest = {
          apiKey: resolved?.apiKey,
          baseUrl: resolved?.baseUrl,
          headers: resolved?.headers,
          model: resolved?.model ?? 'streaming-mock',
          ...(languageHint ? { language: languageHint } : {}),
          inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
          turnDetection: { mode: 'server_vad', silenceDurationMs: 700 },
          timeoutMs: 15_000,
          signal: controller.signal,
          onEvent,
        };

        const session = await withModelUsageOrigin('interactive', () =>
          this.deps.openStream ? this.deps.openStream(openReq) : resolved!.plugin.openAudioStream(openReq),
        );
        if (disposed || degraded) {
          session.abort(disposed ? 'Client closed' : 'Stream degraded');
          return;
        }
        state.session = session;
        for (const frame of state.ring) {
          if (frame.audioOffsetMs >= state.confirmedAudioMs) {
            try { session.appendAudio(frame.pcm); } catch { break; }
          }
        }
      })().catch((err) => {
        log.warn({ err, recordingId: claim.recordingId, track: state.track }, 'Failed to open upstream streaming STT');
        state.session = undefined;
        enterDegraded('upstream_connect_failed');
      }).finally(() => {
        state.opening = undefined;
      });
      state.opening = run;
      return run;
    };

    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      clearInterval(heartbeatTimer);
      this.connections.delete(ws);
      controller.abort('WebSocket closed');
      for (const state of tracks.values()) {
        if (state.reconnectTimer) {
          clearTimeout(state.reconnectTimer);
          state.reconnectTimer = undefined;
        }
        try { state.session?.abort('Client disconnected'); } catch { /* ignore */ }
      }
      tracks.clear();
    };

    const heartbeatTimer = setInterval(() => {
      if (disposed) return;
      const principalOk = this.deps.principalActive ? this.deps.principalActive(claim.principal) : true;
      if (!principalOk || Date.now() - lastSeenAt > HEARTBEAT_TIMEOUT_MS) {
        ws.close(4401, 'Live stream heartbeat timed out');
        return;
      }
      if (ws.readyState === ws.OPEN) ws.ping();
    }, 5_000);
    heartbeatTimer.unref();

    ws.on('pong', () => { lastSeenAt = Date.now(); });
    ws.on('error', () => { ws.terminate(); });
    ws.once('close', cleanup);

    ws.on('message', (raw, isBinary) => {
      if (disposed) return;
      lastSeenAt = Date.now();

      if (isBinary) {
        if (!sessionStarted || paused || degraded) return;
        const buf = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
        const frame = parseLiveAudioBinaryFrame(buf);
        if (!frame || frame.codec !== 1) return;
        const zh = languageHint !== 'en';
        const state = getTrackState(frame.track, zh);
        const frameDurationMs = (frame.payload.length / 2 / 16_000) * 1_000;
        state.lastAudioMs = Math.max(state.lastAudioMs, frame.audioOffsetMs + frameDurationMs);
        state.ring.push({ audioOffsetMs: frame.audioOffsetMs, pcm: Buffer.from(frame.payload) });
        state.ringBytes += frame.payload.length;
        trimRing(state, state.confirmedAudioMs);

        if (state.session) {
          try {
            state.session.appendAudio(frame.payload);
          } catch (err) {
            log.warn({ err, recordingId: claim.recordingId, track: state.track }, 'Upstream streaming backpressure; reconnecting');
            try { state.session.abort('Backpressure'); } catch { /* ignore */ }
            state.session = undefined;
            void openTrackUpstream(state);
          }
        } else if (!state.opening && !state.reconnectTimer) {
          void openTrackUpstream(state);
        }
        return;
      }

      let message: Record<string, unknown>;
      try {
        message = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = message.type;
      if (type === 'ping') {
        const confirmedAudioMs = Math.max(0, ...[...tracks.values()].map((t) => t.confirmedAudioMs));
        sendJson({ type: 'pong', ts: message.ts ?? Date.now(), confirmedAudioMs });
        return;
      }
      if (type === 'session.start') {
        const rec = getNoteRecording(claim.recordingId, claim.noteId);
        if (!rec || rec.status !== 'recording') {
          ws.close(4409, 'Recording is not active');
          return;
        }
        sessionStarted = true;
        if (typeof message.language === 'string' && message.language !== 'auto') {
          languageHint = message.language;
        }
        if (typeof message.nextSequence === 'number' && Number.isInteger(message.nextSequence) && message.nextSequence >= 0) {
          nextSequenceHint = message.nextSequence;
        }
        const requestedTracks = Array.isArray(message.tracks)
          ? message.tracks.filter((t): t is TrackId => t === 'mix' || t === 'mic' || t === 'system')
          : (['mix'] as TrackId[]);
        const activeTracks = requestedTracks.length > 0 ? requestedTracks : (['mix'] as TrackId[]);
        const zh = languageHint !== 'en';
        const resumeMs = typeof message.resumeFromAudioMs === 'number' && Number.isFinite(message.resumeFromAudioMs)
          ? Math.max(0, message.resumeFromAudioMs)
          : 0;
        void Promise.all(activeTracks.map((t) => {
          const st = getTrackState(t, zh);
          st.confirmedAudioMs = Math.max(st.confirmedAudioMs, resumeMs);
          st.utteranceStartMs = st.confirmedAudioMs;
          st.lastAudioMs = st.confirmedAudioMs;
          return openTrackUpstream(st);
        })).then(() => {
          if (!disposed && !degraded) {
            sendJson({ type: 'ready', tracks: activeTracks });
          }
        });
        return;
      }
      if (type === 'stream.pause') {
        paused = true;
        return;
      }
      if (type === 'stream.resume') {
        paused = false;
        const offsetMs = typeof message.timelineOffsetMs === 'number' && Number.isFinite(message.timelineOffsetMs)
          ? Math.max(0, message.timelineOffsetMs)
          : undefined;
        if (offsetMs !== undefined) {
          for (const st of tracks.values()) {
            st.lastAudioMs = Math.max(st.lastAudioMs, offsetMs);
            st.utteranceStartMs = Math.max(st.utteranceStartMs, offsetMs);
          }
        }
        return;
      }
      if (type === 'session.commit') {
        void Promise.all([...tracks.values()].map(async (st) => {
          if (st.reconnectTimer) {
            clearTimeout(st.reconnectTimer);
            st.reconnectTimer = undefined;
          }
          if (st.opening) {
            await st.opening.catch(() => undefined);
          }
          if (!st.session) return;
          try { await st.session.commit(); } catch { /* ignore */ }
        })).finally(() => {
          const lastSeq = nextSequenceHint !== undefined ? nextSequenceHint - 1 : -1;
          sendJson({ type: 'session.committed', lastSequence: lastSeq });
          ws.close(1000, 'Committed');
        });
      }
    });
  }
}
