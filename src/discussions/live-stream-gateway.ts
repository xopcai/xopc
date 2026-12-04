import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';
import type { WebSocket } from 'ws';

import type { Config } from '../config/schema.js';
import type { StreamingSttEvent, StreamingSttOpenRequest, StreamingSttSession } from '../media-understanding/types.js';
import { withModelUsageOrigin } from '../providers/model-usage.js';
import { createLogger } from '../utils/logger.js';
import { resolveStreamingStt } from '../voice/realtime/runtime.js';
import { isTunnelUpgrade } from '../gateway/security/tunnel-ingress.js';
import { TUNNEL_BROWSER_PREFIX, verifyTunnelBrowserUpgrade } from '../gateway/security/tunnel-browser.js';

import { buildHotwordsPrompt, readDiscussionVocabulary } from './vocabulary.js';
import { getDiscussionCapture, insertConfirmedStreamSegment } from './repository.js';
import { maybeGenerateRollingChapter } from './rolling-chapters.js';

const log = createLogger('DiscussionLiveStream');
const { WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');

export const DISCUSSION_LIVE_WS_PATH = '/api/discussions/live/v1/ws';
export const DISCUSSION_LIVE_WS_PROTOCOL = 'xopc-discussion-live-v1';

const TICKET_TTL_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 20_000;
const MAX_GATEWAY_RING_BYTES = 16_000 * 2 * 15; // 15s of 16kHz PCM16 per track
const MAX_UPSTREAM_FAILURES_IN_WINDOW = 2;
const UPSTREAM_FAILURE_WINDOW_MS = 30_000;

type TrackId = 'mix' | 'mic' | 'system';

const TRACK_BY_BYTE: Record<number, TrackId> = {
  0: 'mix',
  1: 'mic',
  2: 'system',
};

interface StreamClaim {
  discussionId: string;
  noteId: string;
  origin: string;
  principal: string;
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
  speakerLabel?: string;
}

export interface DiscussionLiveStreamGatewayDeps {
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

export class DiscussionLiveStreamGateway {
  private readonly tickets = new Map<string, StreamClaim>();
  private readonly connections = new Map<WebSocket, StreamClaim>();
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    perMessageDeflate: false,
    handleProtocols: (protocols) => (protocols.has(DISCUSSION_LIVE_WS_PROTOCOL) ? DISCUSSION_LIVE_WS_PROTOCOL : false),
  });

  constructor(private readonly deps: DiscussionLiveStreamGatewayDeps) {}

  getCapabilities(): { streaming: boolean; dualTrack: boolean; sampleRate: number } {
    const streaming = Boolean(this.deps.openStream || resolveStreamingStt(this.deps.getConfig()));
    return { streaming, dualTrack: streaming, sampleRate: 16_000 };
  }

  issue(input: {
    discussionId: string;
    noteId: string;
    origin: string;
    principal: string;
    language?: string;
  }): { ticket: string; wsPath: string; capabilities: { streaming: boolean; dualTrack: boolean; sampleRate: number } } {
    const now = Date.now();
    for (const [key, claim] of this.tickets) {
      if (claim.expiresAt < now) this.tickets.delete(key);
    }
    const ticket = randomBytes(32).toString('base64url');
    this.tickets.set(sha256(ticket), {
      discussionId: input.discussionId,
      noteId: input.noteId,
      origin: input.origin,
      principal: input.principal,
      ...(input.language ? { language: input.language } : {}),
      expiresAt: now + TICKET_TTL_MS,
    });
    return {
      ticket,
      wsPath: DISCUSSION_LIVE_WS_PATH,
      capabilities: this.getCapabilities(),
    };
  }

  handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): boolean {
    const parsed = new URL(req.url ?? '/', 'http://gateway.local');
    if (parsed.pathname !== DISCUSSION_LIVE_WS_PATH) return false;
    const protocols = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((v) => v.trim());
    const ticket = protocols.find((v) => /^[\w-]{43}$/.test(v)) ?? parsed.searchParams.get('ticket') ?? '';
    const key = sha256(ticket);
    const claim = this.tickets.get(key);
    this.tickets.delete(key);

    const originAllowed = !req.headers.origin || req.headers.origin === claim?.origin;
    const active = !claim || (this.deps.principalActive ? this.deps.principalActive(claim.principal) : true);
    const tunnelBrowser = claim?.principal.startsWith(TUNNEL_BROWSER_PREFIX);
    const ingressAllowed = tunnelBrowser ? verifyTunnelBrowserUpgrade(req, claim!.principal) : !isTunnelUpgrade(req);
    if (!protocols.includes(DISCUSSION_LIVE_WS_PROTOCOL) || !claim || claim.expiresAt < Date.now() || !originAllowed || !active || !ingressAllowed || this.wss.clients.size >= 16) {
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
    let paused = false;
    let lastSeenAt = Date.now();
    let languageHint = claim.language;
    let nextSequenceHint: number | undefined;
    let degraded = false;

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
              ? (zh ? '远端参会人' : 'Remote')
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
          degraded = true;
          sendJson({ type: 'degrade.suggest', reason: 'streaming_stt_unavailable', retryStreamingAfterMs: 60_000 });
          return;
        }
        const vocab = readDiscussionVocabulary();
        const prompt = buildHotwordsPrompt();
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
            state.confirmedAudioMs = endedAtMs;
            trimRing(state, endedAtMs);
            if (!clean) return;
            const persisted = insertConfirmedStreamSegment({
              discussionId: claim.discussionId,
              sequence: nextSequenceHint,
              text: clean,
              startedAtMs: state.utteranceStartMs,
              endedAtMs,
              provider: resolved?.route.provider ?? 'streaming',
              language: event.language ?? languageHint,
              speakerLabel: state.speakerLabel,
              track: state.track,
            });
            if (persisted) {
              nextSequenceHint = persisted.segment.sequence + 1;
              sendJson({
                type: 'transcript.final',
                sequence: persisted.segment.sequence,
                transcriptRevision: persisted.transcriptRevision,
                track: state.track,
                ...(persisted.segment.speakerLabel ? { speakerLabel: persisted.segment.speakerLabel } : {}),
                startedAtMs: persisted.segment.startedAtMs,
                endedAtMs: persisted.segment.endedAtMs,
                text: clean,
              });
              this.deps.emit?.('discussion.segment.updated', {
                discussionId: claim.discussionId,
                noteId: claim.noteId,
                transcriptRevision: persisted.transcriptRevision,
                segment: persisted.segment,
              });
              void maybeGenerateRollingChapter({
                discussionId: claim.discussionId,
                config: this.deps.getConfig(),
                languageHint: event.language ?? languageHint,
                signal: controller.signal,
              }).then((chapter) => {
                if (!chapter || disposed) return;
                sendJson({ type: 'chapter.rolling', chapter });
                this.deps.emit?.('discussion.chapter.rolling', {
                  discussionId: claim.discussionId,
                  noteId: claim.noteId,
                  chapter,
                });
              }).catch(() => undefined);
            }
            return;
          }
          if (event.type === 'error') {
            log.warn(
              { err: event.error, discussionId: claim.discussionId, track: state.track },
              'Upstream streaming STT error; attempting transparent reconnect or degrade',
            );
            state.session = undefined;
            const now = Date.now();
            state.failureTimestamps = state.failureTimestamps.filter((ts) => now - ts <= UPSTREAM_FAILURE_WINDOW_MS);
            state.failureTimestamps.push(now);
            if (state.failureTimestamps.length >= MAX_UPSTREAM_FAILURES_IN_WINDOW) {
              degraded = true;
              sendJson({
                type: 'degrade.suggest',
                reason: 'upstream_stt_jitter',
                retryStreamingAfterMs: 30_000,
              });
            } else {
              void openTrackUpstream(state).catch(() => undefined);
            }
          }
        };

        const openReq: StreamingSttOpenRequest = {
          apiKey: resolved?.apiKey,
          baseUrl: resolved?.baseUrl,
          headers: resolved?.headers,
          model: resolved?.model ?? 'streaming-mock',
          ...(languageHint ? { language: languageHint } : {}),
          ...(prompt ? { prompt } : {}),
          ...(vocab.hotwords.length > 0 ? { phraseHints: vocab.hotwords.slice(0, 50) } : {}),
          inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
          turnDetection: { mode: 'server_vad', silenceDurationMs: 700 },
          timeoutMs: 15_000,
          signal: controller.signal,
          onEvent,
        };

        const session = await withModelUsageOrigin('interactive', () =>
          this.deps.openStream ? this.deps.openStream(openReq) : resolved!.plugin.openAudioStream(openReq),
        );
        if (disposed) {
          session.abort('Client closed');
          return;
        }
        state.session = session;
        // Replay buffered unconfirmed audio after an upstream reconnect so no words are lost.
        for (const frame of state.ring) {
          if (frame.audioOffsetMs >= state.confirmedAudioMs) {
            try { session.appendAudio(frame.pcm); } catch { break; }
          }
        }
      })().catch((err) => {
        log.warn({ err, discussionId: claim.discussionId, track: state.track }, 'Failed to open upstream streaming STT');
        state.session = undefined;
        degraded = true;
        sendJson({ type: 'degrade.suggest', reason: 'upstream_connect_failed', retryStreamingAfterMs: 30_000 });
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
        if (paused || degraded) return;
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
            log.warn({ err, discussionId: claim.discussionId, track: state.track }, 'Upstream streaming backpressure; triggering reconnect');
            try { state.session.abort('Backpressure'); } catch { /* ignore */ }
            state.session = undefined;
            void openTrackUpstream(state);
          }
        } else if (!state.opening) {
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
        const capture = getDiscussionCapture(claim.discussionId);
        if (!capture || !['recording', 'stopping'].includes(capture.status)) {
          ws.close(4409, 'Discussion is not recording');
          return;
        }
        if (typeof message.language === 'string' && message.language !== 'auto') {
          languageHint = message.language;
        }
        if (typeof message.nextSequence === 'number' && Number.isInteger(message.nextSequence) && message.nextSequence >= 0) {
          nextSequenceHint = message.nextSequence;
        }
        const requestedTracks = Array.isArray(message.tracks)
          ? (message.tracks.filter((t): t is TrackId => t === 'mix' || t === 'mic' || t === 'system'))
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
