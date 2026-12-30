import { withModelUsageOrigin } from '../../providers/model-usage.js';
import { verifyDeviceConnectionProof } from '../../gateway/security/device-request-proof.js';
import { isTunnelUpgrade } from '../../gateway/security/tunnel-ingress.js';
import { TUNNEL_BROWSER_PREFIX, verifyTunnelBrowserUpgrade } from '../../gateway/security/tunnel-browser.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import net, { type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import {
  HIGGS_REALTIME_REF,
  VOICE_DEFAULT_RESUME_GRACE_MS,
  VOICE_QUIC_MEDIA_ALPN,
  VOICE_REALTIME_HEARTBEAT_INTERVAL_MS,
  VOICE_REALTIME_MAX_BINARY_FRAME_BYTES,
  VOICE_REALTIME_PROTOCOL_V4,
  VOICE_REALTIME_START_TIMEOUT_MS,
  VOICE_REALTIME_V4_PROXY_WS_PATH,
  VOICE_REALTIME_V4_WS_PATH,
  decodeVoiceV4Frame,
  encodeVoiceV4Frame,
  isVoiceV4Frame,
  parseVoiceClientJsonFrame,
  parseVoiceClientMessageV4,
  type CreateVoicePreflightRequestV4,
  type CreateVoiceSessionRequestV4,
  type CreateVoiceSessionResponseV4,
  type NegotiatedMediaV4,
  type VoiceClientMessageV4,
  type VoiceMediaTransport,
} from '@xopcai/realtime-protocol/voice';
import type { RawData, WebSocket } from 'ws';

import { VoiceConfigSchema, type Config } from '../../config/schema.js';
import { getMediaUnderstandingProvider } from '../../media-understanding/registry.js';
import type { MediaUnderstandingProvider } from '../../media-understanding/types.js';
import { createPreauthConnectionBudget } from '../../gateway/security/preauth-connection-budget.js';
import { createLogger } from '../../utils/logger.js';
import { getAssistantByConversation } from '../../assistant/repository.js';
import { onUserContextChange } from '../../user-context/changes.js';
import { mergeSttConfigFromAppConfig } from '../stt/config.js';
import { resolveSTTProviderChain, resolveSTTProviderConfig } from '../stt/factory.js';
import {
  buildVoiceCallSummaryPublication,
  summarizeVoiceTaskTitle,
  type VoiceCallSummaryApproval,
  type VoiceCallSummaryArtifact,
  type VoiceCallSummaryTask,
} from './chat-publication.js';
import { buildVoiceResumeHistory, voiceConversationInstructions, type VoiceConversationContext } from './conversation-context.js';
import type { VoiceEngine, VoiceEventSink } from './engine.js';
import { resolveOmniRoute, selectedNaturalModel, type OmniRoute } from './omniRoute.js';
import { applyVoiceOutputGain } from './pcm-output-gain.js';
import { VoiceSessionPool } from './sessionPool.js';
import { voiceTelemetry } from './telemetry.js';
import type { ResolvedStreamingStt, VoiceTicketClaim, VoiceRealtimeRuntimeOptions } from './runtime.types.js';

export type { VoiceTicketClaim, VoiceRealtimeRuntimeOptions } from './runtime.types.js';

const { WebSocket: WebSocketState, WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');
const log = createLogger('Voice:Realtime');
const TICKET_TTL_MS = 60_000;
const MAX_OUTSTANDING_TICKETS = 200;
const MAX_CONNECTIONS = 50;
const MAX_CONNECTIONS_PER_PRINCIPAL = 2;
const MAX_CLOCK_SKEW_MS = 60_000;

export type VoiceSessionCreationErrorCode =
  | 'VOICE_DISABLED'
  | 'SESSION_NOT_FOUND'
  | 'SESSION_CONFLICT'
  | 'SESSION_LIMIT'
  | 'PROVIDER_UNAVAILABLE';

export class VoiceSessionCreationError extends Error {
  constructor(
    readonly code: VoiceSessionCreationErrorCode,
    message: string,
    readonly status: 404 | 409 | 429 | 503,
  ) {
    super(message);
    this.name = 'VoiceSessionCreationError';
  }
}

function ticketKey(ticket: string): string {
  return crypto.createHash('sha256').update(ticket).digest('hex');
}

function isStreamingProvider(
  provider: MediaUnderstandingProvider | undefined,
): provider is ResolvedStreamingStt['plugin'] {
  return Boolean(provider?.streamingAudio && provider.openAudioStream);
}

export function resolveStreamingStt(config: Config, language?: string): ResolvedStreamingStt | undefined {
  const normalizedLang = language === 'auto' ? undefined : language;
  const sttConfig = mergeSttConfigFromAppConfig(config.tools?.media?.audio, config.tools?.media);
  const configured = config.voice?.realtime?.stt;
  const selected = configured?.provider === 'alibaba' ? resolveSTTProviderConfig(configured.provider, sttConfig) : undefined;
  const chain = configured
    ? configured.provider === 'xopc-cloud' ? [{ id: configured.provider, model: configured.model }]
      : selected ? [{ ...selected, model: configured.model }] : []
    : resolveSTTProviderChain(sttConfig);
  for (const entry of chain) {
    const plugin = getMediaUnderstandingProvider(entry.id);
    if (!isStreamingProvider(plugin)) continue;
    const model = configured?.model ?? (plugin.id === 'xopc-cloud' ? entry.model : undefined) ?? plugin.streamingAudio.defaultModel;
    if (!plugin.streamingAudio.models.includes(model)) continue;
    return {
      plugin,
      model,
      ...(entry.apiKey ? { apiKey: entry.apiKey } : {}),
      ...(entry.baseUrl ? { baseUrl: entry.baseUrl } : {}),
      ...(entry.headers ? { headers: entry.headers } : {}),
      ...(normalizedLang ?? entry.language ? { language: normalizedLang ?? entry.language } : {}),
      ...(entry.prompt ? { prompt: entry.prompt } : {}),
      ...(configured?.speechNoiseThreshold !== undefined ? { speechNoiseThreshold: configured.speechNoiseThreshold } : {}),
      route: { provider: plugin.id, model, managed: plugin.id === 'xopc-cloud' },
    };
  }
  return undefined;
}

function rawText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return data.toString('utf8');
}

interface ActiveVoiceSession {
  principalId: string;
  socket: WebSocket | undefined;
  ticketKey: string;
  protocolVersion: 4;
  engine?: VoiceEngine;
  shutdown: (reason?: string, notify?: boolean) => Promise<void>;
  refreshContext?: () => Promise<void>;
  reattachSocket?: (nextSocket: WebSocket, nextEpoch: number, missedEvents: Array<{ seq: number; serialized: string }>, resumeInfo: { activeResponseId?: string; playedDurationMs?: number }) => void;
}

interface MediaIpcBridge {
  socketPath: string;
  server: net.Server;
  client?: Socket;
  onUplinkAudio?: (bytes: Uint8Array) => void;
  getEpoch?: () => number;
}

export class VoiceRealtimeRuntime {
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    perMessageDeflate: false,
  });
  private readonly tickets = new Map<string, VoiceTicketClaim>();
  private readonly preauthBudget = createPreauthConnectionBudget();
  private readonly socketsByPrincipal = new Map<string, Set<WebSocket>>();
  private readonly conversationReservations = new Map<string, string>();
  private readonly activeSessions = new Map<string, ActiveVoiceSession>();
  private readonly sessionPool = new VoiceSessionPool<ActiveVoiceSession>();
  private readonly mediaIpcBridges = new Map<string, MediaIpcBridge>();
  private closed = false;

  constructor(private readonly options: VoiceRealtimeRuntimeOptions) {
    this.wss.on('connection', (socket, request) => this.handleConnection(socket, request));
    this.wss.on('error', (err) => log.error({ err }, 'Voice WebSocket server failed'));
  }

  getSupportedMediaTransports(): VoiceMediaTransport[] {
    return this.options.voiceMediaDaemon?.isAvailable() === true
      ? ['quic-opus', 'webrtc-opus', 'websocket-pcm']
      : ['websocket-pcm'];
  }

  private async prepareSession(
    request: CreateVoiceSessionRequestV4 | CreateVoicePreflightRequestV4,
    now = Date.now(),
    options: { requireConversation?: boolean } = {},
  ) {
    const config = structuredClone(this.options.getConfig());
    this.pruneTickets(now);
    const testVoice = request.testHiggsVoice;
    const personal = request.conversationId ? getAssistantByConversation(request.conversationId) : null;
    const preferences = personal?.voiceCallPreferences;
    let omni: OmniRoute | undefined;
    let model: string | undefined;
    if (request.purpose === 'conversation') {
      model = testVoice || request.naturalBackend === 'higgs' ? HIGGS_REALTIME_REF : selectedNaturalModel(config, preferences);
      try {
        omni = await resolveOmniRoute(config, model, testVoice ?? preferences?.higgsVoice, personal?.displayName);
        if (testVoice) {
          omni = { ...omni, tools: false,
            instructions: `This standalone voice preview has no tools and cannot perform actions.\n\n${omni.instructions}` };
        }
      } catch {
        throw new VoiceSessionCreationError('PROVIDER_UNAVAILABLE', 'Realtime voice is unavailable. Check its model, endpoint and credentials.', 503);
      }
    }
    if (!config.voice?.realtime?.enabled && !(omni && model === HIGGS_REALTIME_REF)) {
      throw new VoiceSessionCreationError('VOICE_DISABLED', 'Realtime voice is disabled', 503);
    }
    if (omni && !testVoice && (!this.options.recordOmniTranscript || !this.options.getConversationContext)) {
      throw new VoiceSessionCreationError('PROVIDER_UNAVAILABLE', 'Realtime voice storage is unavailable', 503);
    }
    const checkConversation = request.purpose === 'conversation' && !testVoice
      && (options.requireConversation !== false || Boolean(request.conversationId));
    const conversationSessionId = checkConversation && request.conversationId
      ? await this.options.getSessionIdentity?.(request.conversationId)
      : undefined;
    if (checkConversation && !conversationSessionId) throw new VoiceSessionCreationError('SESSION_NOT_FOUND', 'Conversation session was not found', 404);
    const effectiveLanguage = request.language && request.language !== 'auto'
      ? request.language
      : config.voice?.languageMode === 'manual' && (config.voice.language === 'zh' || config.voice.language === 'en')
        ? config.voice.language
        : undefined;
    const stt = omni ? undefined : resolveStreamingStt(config, effectiveLanguage);
    if (!omni && !stt) {
      throw new VoiceSessionCreationError(
        'PROVIDER_UNAVAILABLE',
        'No configured streaming speech-to-text provider is available',
        503,
      );
    }
    const inputMode = omni ? ('hybrid_eou' as const) : ('server_vad' as const);
    if (stt && !stt.plugin.streamingAudio.turnDetection.includes('server_vad')) {
      throw new VoiceSessionCreationError(
        'PROVIDER_UNAVAILABLE',
        'Streaming speech-to-text provider does not support server_vad',
        503,
      );
    }
    if (checkConversation) {
      if (!request.conversationId || !await this.options.sessionExists(request.conversationId)) {
        throw new VoiceSessionCreationError('SESSION_NOT_FOUND', 'Conversation session was not found', 404);
      }
      if (this.options.sessionBusy(request.conversationId) && !this.options.agentBroker.restore) {
        throw new VoiceSessionCreationError('SESSION_CONFLICT', 'Conversation session already has an active response', 409);
      }
      if (this.conversationReservations.has(request.conversationId)) {
        throw new VoiceSessionCreationError('SESSION_CONFLICT', 'Conversation session already has a voice connection', 409);
      }
    }
    if (this.tickets.size >= MAX_OUTSTANDING_TICKETS) {
      throw new VoiceSessionCreationError('SESSION_LIMIT', 'Too many outstanding realtime voice tickets', 429);
    }

    return { request, config, omni, conversationSessionId, stt, inputMode };
  }

  async preflight(request: CreateVoicePreflightRequestV4): Promise<void> {
    await this.prepareSession(request, Date.now(), { requireConversation: false });
  }

  async createSession(
    request: CreateVoiceSessionRequestV4,
    principalId: string,
    now = Date.now(),
  ): Promise<CreateVoiceSessionResponseV4> {
    const { request: resolvedRequest, config, omni, conversationSessionId, stt, inputMode } = await this.prepareSession(request, now, { requireConversation: true });
    request = resolvedRequest as CreateVoiceSessionRequestV4;
    const sessionId = crypto.randomUUID();
    const ticket = crypto.randomBytes(32).toString('base64url');
    const connectionEpoch = crypto.randomInt(1, 0x8000);
    const realtime = config.voice?.realtime ?? VoiceConfigSchema.parse({})!.realtime;
    const maxSessionMs = request.testHiggsVoice ? 60_000 : request.purpose === 'conversation'
      ? Math.min(realtime.maxConversationMs, omni?.maxSessionSeconds ? omni.maxSessionSeconds * 1000 : Number.MAX_SAFE_INTEGER)
      : realtime.maxDictationMs;

    const clientCapabilities = request.clientCapabilities;
    const bargeInEnabled = omni?.route.provider === 'boson' || realtime.bargeIn;
    const hardwareAec = clientCapabilities?.hardwareAec === true;
    const bargeInConfig = {
      enabled: bargeInEnabled,
      mode: (hardwareAec || omni?.route.provider === 'boson') ? ('acoustic_instant' as const) : ('transcript_guarded' as const),
      localFadeMs: clientCapabilities?.localBargeInFade === false ? 0 : 15,
    };
    const resumeToken = crypto.randomBytes(32).toString('base64url');
    const resumeGraceMs = VOICE_DEFAULT_RESUME_GRACE_MS;

    const DEFAULT_OPUS_CONFIG = {
      sampleRate: 24_000 as const,
      channels: 1 as const,
      uplinkBitrateBps: 24_000,
      downlinkBitrateBps: 32_000,
      dtx: true,
      inbandFec: true,
    };
    const daemonReady = this.options.voiceMediaDaemon?.isAvailable() === true;
    const requestedTransports = request.mediaPreferences;
    let negotiatedTransport: 'quic-opus' | 'webrtc-opus' | 'websocket-opus' | 'websocket-pcm' = 'websocket-pcm';
    let mediaToken: string | undefined;
    let negotiatedMediaV4: NegotiatedMediaV4 = {
      transport: 'websocket-pcm',
      codec: 'pcm_s16le',
      frameDurationMs: 20,
    };

    if (daemonReady && request.purpose === 'conversation') {
      for (const pref of requestedTransports) {
        if (pref === 'quic-opus') {
          const token = crypto.randomBytes(32).toString('base64url');
          const ipcSocketPath = await this.createMediaIpcBridge(sessionId);
          const opened = await this.options.voiceMediaDaemon!.openSession({
            sessionId,
            mediaToken: token,
            mode: 'quic_opus',
            ...(ipcSocketPath ? { ipcSocketPath } : {}),
            connectionEpoch,
            opusConfig: DEFAULT_OPUS_CONFIG,
          });
          if (opened) {
            negotiatedTransport = 'quic-opus';
            mediaToken = token;
            negotiatedMediaV4 = {
              transport: 'quic-opus',
              codec: 'opus',
              frameDurationMs: 20,
              opus: DEFAULT_OPUS_CONFIG,
              quicMedia: {
                alpn: VOICE_QUIC_MEDIA_ALPN,
                mediaToken: token,
                maxDatagramBytes: 1_200,
              },
            };
            break;
          }
          this.closeMediaIpcBridge(sessionId);
        } else if (pref === 'webrtc-opus') {
          const token = crypto.randomBytes(32).toString('base64url');
          const ipcSocketPath = await this.createMediaIpcBridge(sessionId);
          const opened = await this.options.voiceMediaDaemon!.openSession({
            sessionId,
            mediaToken: token,
            mode: 'webrtc_opus',
            ...(ipcSocketPath ? { ipcSocketPath } : {}),
            connectionEpoch,
            opusConfig: DEFAULT_OPUS_CONFIG,
          });
          if (opened) {
            negotiatedTransport = 'webrtc-opus';
            mediaToken = token;
            negotiatedMediaV4 = {
              transport: 'webrtc-opus',
              codec: 'opus',
              frameDurationMs: 20,
              opus: DEFAULT_OPUS_CONFIG,
              webrtc: {
                iceServers: [],
                offerRequired: true,
              },
            };
            break;
          }
          this.closeMediaIpcBridge(sessionId);
        }
      }
    }

    const claim: VoiceTicketClaim = {
      conversationSessionId,
      sessionId,
      protocolVersion: VOICE_REALTIME_PROTOCOL_V4,
      connectionEpoch,
      resumeToken,
      resumeGraceMs,
      negotiatedTransport,
      negotiatedMediaV4,
      mediaToken,
      bargeInConfig,
      clientCapabilities,
      principalId,
      request,
      inputMode,
      idleTimeoutMs: realtime.idleTimeoutMs,
      maxSessionMs,
      silenceDurationMs: realtime.silenceDurationMs,
      stt,
      omni,
      config,
      createdAt: now,
      expiresAt: now + TICKET_TTL_MS,
    };
    this.tickets.set(ticketKey(ticket), claim);
    if (request.purpose === 'conversation' && request.conversationId) {
      this.conversationReservations.set(request.conversationId, sessionId);
    }

    const route = omni ? { engine: 'omni' as const, omni: omni.route } : { engine: 'dictation' as const, stt: stt!.route };

    return {
      sessionId,
      ticket,
      ticketExpiresAt: new Date(claim.expiresAt).toISOString(),
      resumeToken,
      resumeGraceMs,
      websocketPath: VOICE_REALTIME_V4_WS_PATH,
      protocolVersion: VOICE_REALTIME_PROTOCOL_V4,
      connectionEpoch,
      purpose: request.purpose,
      inputMode,
      bargeIn: bargeInConfig,
      inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
      media: negotiatedMediaV4,
      limits: {
        maxBinaryFrameBytes: VOICE_REALTIME_MAX_BINARY_FRAME_BYTES,
        maxSessionMs,
        idleTimeoutMs: claim.idleTimeoutMs,
      },
      route,
    };
  }

  handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): boolean {
    const url = new URL(req.url ?? '/', 'http://gateway.local');
    const pathAndQuery = `${url.pathname}${url.search}`;
    const isV4Path = url.pathname === VOICE_REALTIME_V4_WS_PATH || pathAndQuery === VOICE_REALTIME_V4_PROXY_WS_PATH;
    if (!isV4Path) return false;
    if (this.closed || this.wss.clients.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return true;
    }
    const clientIp = req.socket.remoteAddress;
    if (!this.preauthBudget.acquire(clientIp)) {
      socket.destroy();
      return true;
    }
    try {
      this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
    } catch (error) {
      this.preauthBudget.release(clientIp);
      throw error;
    }
    return true;
  }

  hasConversation(conversationId: string): boolean {
    this.pruneTickets(Date.now());
    return this.conversationReservations.has(conversationId);
  }

  canPublishReply(conversationId: string): boolean {
    const sessionId = this.conversationReservations.get(conversationId);
    const session = sessionId ? this.activeSessions.get(sessionId) : undefined;
    return session?.engine?.isConversationIdle?.() === true;
  }

  refreshConversation(conversationId: string): void {
    const id = this.conversationReservations.get(conversationId);
    if (id) void this.activeSessions.get(id)?.refreshContext?.();
  }

  async offerReply(input: { conversationId: string; deliveryId: string; text: string; taskRunId?: string }): Promise<boolean> {
    const sessionId = this.conversationReservations.get(input.conversationId);
    const session = sessionId ? this.activeSessions.get(sessionId) : undefined;
    return session?.engine?.offerReply?.(input) ?? false;
  }

  async cancelSession(sessionId: string, ticket: string, principalId: string): Promise<boolean> {
    const key = ticketKey(ticket);
    const claim = this.tickets.get(key);
    if (claim && claim.sessionId === sessionId && claim.principalId === principalId) {
      this.tickets.delete(key);
      this.cleanupTicket(claim);
      return true;
    }
    const active = this.activeSessions.get(sessionId);
    if (!active || active.principalId !== principalId || active.ticketKey !== key) return false;
    await active.shutdown('cancelled', false);
    return true;
  }

  disconnectPrincipal(principalId: string): void {
    for (const [key, claim] of this.tickets) {
      if (claim.principalId === principalId) {
        this.tickets.delete(key);
        this.cleanupTicket(claim);
      }
    }
    this.sessionPool.evictPrincipal(principalId, 'principal_disconnected');
    for (const socket of this.socketsByPrincipal.get(principalId) ?? []) socket.terminate();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.sessionPool.clear('gateway_stopping');
    for (const client of this.wss.clients) client.close(1001, 'Gateway stopping');
    for (const claim of this.tickets.values()) {
      this.cleanupTicket(claim);
    }
    for (const sessionId of [...this.mediaIpcBridges.keys()]) {
      this.closeMediaIpcBridge(sessionId);
    }
    this.tickets.clear();
    this.activeSessions.clear();
    this.wss.close();
    this.socketsByPrincipal.clear();
    this.conversationReservations.clear();
  }

  private async createMediaIpcBridge(sessionId: string): Promise<string | undefined> {
    if (process.platform === 'win32') return undefined;
    const socketPath = path.join(os.tmpdir(), `xopc-vm-${sessionId.replace(/-/g, '').slice(0, 16)}.sock`);
    try { fs.unlinkSync(socketPath); } catch { /* ignore */ }
    const bridge: MediaIpcBridge = {
      socketPath,
      server: net.createServer((client) => {
        if (bridge.client && bridge.client !== client) {
          try { bridge.client.destroy(); } catch { /* ignore */ }
        }
        bridge.client = client;
        let rxBuf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
        client.on('data', (chunk: Buffer) => {
          rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : chunk;
          while (rxBuf.length >= 4) {
            const frameLen = rxBuf.readUInt32BE(0);
            if (frameLen === 0 || frameLen > VOICE_REALTIME_MAX_BINARY_FRAME_BYTES) {
              client.destroy();
              return;
            }
            if (rxBuf.length < 4 + frameLen) break;
            const frameSlice = rxBuf.subarray(4, 4 + frameLen);
            rxBuf = rxBuf.subarray(4 + frameLen);
            try {
              const bytes = new Uint8Array(frameSlice.buffer, frameSlice.byteOffset, frameSlice.byteLength);
              if (!isVoiceV4Frame(bytes)) continue;
              const frame = decodeVoiceV4Frame(bytes, 'uplink');
              const expectedEpoch = bridge.getEpoch?.();
              if (expectedEpoch && frame.connectionEpoch !== expectedEpoch) continue;
              if (frame.codec === 'pcm_s16le' && frame.payload.byteLength > 0 && frame.payload.byteLength % 2 === 0) {
                bridge.onUplinkAudio?.(frame.payload);
              }
            } catch {
              // Drop malformed IPC frame without tearing down the call.
            }
          }
        });
        const detach = () => {
          if (bridge.client === client) bridge.client = undefined;
        };
        client.on('close', detach);
        client.on('error', detach);
      }),
    };
    try {
      await new Promise<void>((resolve, reject) => {
        bridge.server.once('error', reject);
        bridge.server.listen(socketPath, () => {
          bridge.server.off('error', reject);
          resolve();
        });
      });
      fs.chmodSync(socketPath, 0o600);
      bridge.server.on('error', (err) => log.debug({ err, sessionId }, 'Voice media IPC server error'));
      this.mediaIpcBridges.set(sessionId, bridge);
      return socketPath;
    } catch (err) {
      log.warn({ err, sessionId }, 'Failed to bind voice media IPC socket');
      try { bridge.server.close(); } catch { /* ignore */ }
      try { fs.unlinkSync(socketPath); } catch { /* ignore */ }
      return undefined;
    }
  }

  private closeMediaIpcBridge(sessionId: string): void {
    const bridge = this.mediaIpcBridges.get(sessionId);
    if (!bridge) return;
    this.mediaIpcBridges.delete(sessionId);
    bridge.onUplinkAudio = undefined;
    bridge.getEpoch = undefined;
    try { bridge.client?.destroy(); } catch { /* ignore */ }
    bridge.client = undefined;
    try { bridge.server.close(); } catch { /* ignore */ }
    try { fs.unlinkSync(bridge.socketPath); } catch { /* ignore */ }
  }

  private cleanupTicket(claim: VoiceTicketClaim): void {
    this.releaseConversationReservation(claim);
    this.closeMediaIpcBridge(claim.sessionId);
    if (claim.negotiatedTransport === 'quic-opus' || claim.negotiatedTransport === 'webrtc-opus') {
      void this.options.voiceMediaDaemon?.closeSession(claim.sessionId);
    }
  }

  private releaseConversationReservation(claim: VoiceTicketClaim): void {
    const conversationId = claim.request.conversationId;
    if (conversationId && this.conversationReservations.get(conversationId) === claim.sessionId) {
      this.conversationReservations.delete(conversationId);
    }
  }

  private consumeTicket(ticket: string, sessionId: string, now = Date.now()): VoiceTicketClaim | undefined {
    const key = ticketKey(ticket);
    const claim = this.tickets.get(key);
    this.tickets.delete(key);
    if (!claim) return undefined;
    if (claim.expiresAt < now || claim.sessionId !== sessionId) {
      this.cleanupTicket(claim);
      return undefined;
    }
    return claim;
  }

  private pruneTickets(now: number): void {
    for (const [key, claim] of this.tickets) {
      if (claim.expiresAt < now) {
        this.tickets.delete(key);
        this.cleanupTicket(claim);
      }
    }
  }

  private canAttachPrincipalSocket(principalId: string, replacingSocket?: WebSocket): boolean {
    const set = this.socketsByPrincipal.get(principalId);
    if (!set) return true;
    const effectiveSize = replacingSocket && set.has(replacingSocket) ? set.size - 1 : set.size;
    return effectiveSize < MAX_CONNECTIONS_PER_PRINCIPAL;
  }

  private attachPrincipalSocket(principalId: string, socket: WebSocket, replacingSocket?: WebSocket): boolean {
    const set = this.socketsByPrincipal.get(principalId) ?? new Set<WebSocket>();
    const replacing = Boolean(replacingSocket && replacingSocket !== socket && set.has(replacingSocket));
    const effectiveSize = replacing ? set.size - 1 : set.size;
    if (effectiveSize >= MAX_CONNECTIONS_PER_PRINCIPAL) return false;
    if (replacing && replacingSocket) {
      set.delete(replacingSocket);
    }
    set.add(socket);
    this.socketsByPrincipal.set(principalId, set);
    return true;
  }

  private detachPrincipalSocket(principalId: string, socket: WebSocket): void {
    const set = this.socketsByPrincipal.get(principalId);
    set?.delete(socket);
    if (set?.size === 0) this.socketsByPrincipal.delete(principalId);
  }

  private handleConnection(initialSocket: WebSocket, request: IncomingMessage): void {
    const clientIp = request.socket.remoteAddress;

    let currentSocket: WebSocket | undefined = initialSocket;
    let claim: VoiceTicketClaim | undefined;
    let currentEpoch = 0;
    let engine: VoiceEngine | undefined;
    let ready = false;
    let seq = 0;
    let audioSeq = 0;
    let outputMediaTimestampMs = 0;
    let nextStreamId = 1;
    let contextRevision = 1;
    const responseStreamIds = new Map<string, number>();
    const pendingApprovals = new Map<string, { allowVoiceConfirm: boolean; kind: 'approval' | 'input' }>();
    const summaryTasks = new Map<string, VoiceCallSummaryTask>();
    const summaryApprovals = new Map<string, VoiceCallSummaryApproval>();
    const summaryArtifacts = new Map<string, VoiceCallSummaryArtifact>();
    let summaryAttachmentsCount = 0;
    const inputSequences = new Map<string, number>();
    let closed = false;
    let explicitStop = false;
    let lastActivityAt = Date.now();
    const abortController = new AbortController();
    const seenMessageIds = new Set<string>();
    let context: VoiceConversationContext | undefined;
    let contextRefresh: Promise<void> | undefined;
    let contextRefreshPending = false;
    let contextRefreshTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribeMemory: (() => void) | undefined;
    let unsubscribeSession: (() => void) | undefined;
    let inputMutationTail: Promise<void> = Promise.resolve();
    const clientMetrics = new Set<string>();

    const getOrAssignStreamId = (responseId: string): number => {
      const existing = responseStreamIds.get(responseId);
      if (existing !== undefined) return existing;
      if (responseStreamIds.size >= 512) {
        const oldest = responseStreamIds.keys().next().value;
        if (oldest !== undefined) responseStreamIds.delete(oldest);
      }
      const assigned = nextStreamId++;
      if (nextStreamId > 0xffffffff) nextStreamId = 1;
      responseStreamIds.set(responseId, assigned);
      return assigned;
    };

    const send: VoiceEventSink = (type, payload) => {
      if (!claim || closed) return;

      let enrichedPayload: unknown = payload;
      if (type === 'response.created' && payload && typeof payload === 'object' && 'responseId' in payload) {
        const responseId = (payload as { responseId: string }).responseId;
        enrichedPayload = { ...payload, streamId: getOrAssignStreamId(responseId) };
      } else if (type === 'response.audio.started' && payload && typeof payload === 'object' && 'responseId' in payload) {
        const responseId = (payload as { responseId: string }).responseId;
        enrichedPayload = { ...payload, streamId: getOrAssignStreamId(responseId), codec: 'pcm_s16le' };
      } else if (type === 'task.created' && payload && typeof payload === 'object' && 'taskId' in payload) {
        const { taskId } = payload as { taskId: string };
        if (!summaryTasks.has(taskId)) summaryTasks.set(taskId, { taskId, status: 'running', tools: [] });
      } else if (type === 'task.activity' && payload && typeof payload === 'object' && 'taskId' in payload) {
        const { taskId, toolName } = payload as { taskId: string; toolName?: string };
        const existing = summaryTasks.get(taskId) ?? { taskId, status: 'running', tools: [] };
        if (toolName && !existing.tools?.includes(toolName)) {
          existing.tools = [...(existing.tools ?? []), toolName].slice(0, 8);
        }
        summaryTasks.set(taskId, existing);
      } else if (type === 'task.done' && payload && typeof payload === 'object' && 'taskId' in payload) {
        const { taskId, status } = payload as { taskId: string; status: VoiceCallSummaryTask['status'] };
        const existing = summaryTasks.get(taskId) ?? { taskId, status, tools: [] };
        existing.status = status;
        summaryTasks.set(taskId, existing);
      } else if (type === 'approval.requested' && payload && typeof payload === 'object' && 'requestId' in payload) {
        const p = payload as { requestId: string; title?: string; allowVoiceConfirm: boolean; kind: 'approval' | 'input'; riskLevel?: 'low' | 'medium' | 'high' };
        pendingApprovals.set(p.requestId, { allowVoiceConfirm: p.allowVoiceConfirm, kind: p.kind });
        summaryApprovals.set(p.requestId, {
          requestId: p.requestId,
          title: p.title?.trim() || p.requestId,
          decision: 'pending',
          ...(p.riskLevel ? { riskLevel: p.riskLevel } : {}),
        });
      } else if (type === 'approval.resolved' && payload && typeof payload === 'object' && 'requestId' in payload) {
        const p = payload as { requestId: string; status: 'approved' | 'rejected' | 'expired' };
        const existing = summaryApprovals.get(p.requestId);
        if (existing) existing.decision = p.status;
      } else if (type === 'agent.artifact' && payload && typeof payload === 'object' && 'artifactId' in payload) {
        const p = payload as { artifactId: string; kind: string; title: string };
        summaryArtifacts.set(p.artifactId, { artifactId: p.artifactId, kind: p.kind, title: p.title });
      }

      const eventSeq = ++seq;
      const serialized = JSON.stringify({
        protocolVersion: VOICE_REALTIME_PROTOCOL_V4,
        eventId: crypto.randomUUID(),
        seq: eventSeq,
        type,
        sentAt: Date.now(),
        sessionId: claim.sessionId,
        payload: enrichedPayload,
      });

      this.sessionPool.recordEvent(claim.sessionId, eventSeq, serialized);
      if (currentSocket && currentSocket.readyState === WebSocketState.OPEN) {
        currentSocket.send(serialized);
      }
    };

    const sendAudio = (responseId: string, bytes: Uint8Array) => {
      if (!claim || closed) return;
      const ipcBridge = (claim.negotiatedTransport === 'quic-opus' || claim.negotiatedTransport === 'webrtc-opus')
        ? this.mediaIpcBridges.get(claim.sessionId)
        : undefined;
      const ipcClient = ipcBridge?.client && !ipcBridge.client.destroyed && ipcBridge.client.writable
        ? ipcBridge.client
        : undefined;
      if (!ipcClient && (!currentSocket || currentSocket.readyState !== WebSocketState.OPEN)) return;
      if (!ipcClient && currentSocket && currentSocket.bufferedAmount > 1024 * 1024) {
        throw new Error('Voice client audio backpressure limit exceeded');
      }
      if (ipcClient && ipcClient.writableLength > 1024 * 1024) {
        throw new Error('Voice IPC audio backpressure limit exceeded');
      }
      const amplified = applyVoiceOutputGain(bytes);
      const streamId = getOrAssignStreamId(responseId);
      for (let offset = 0; offset < amplified.byteLength; offset += 960) {
        const audio = amplified.subarray(offset, offset + 960);
        if (audio.byteLength !== 960) throw new Error('Realtime output must align to 20 ms PCM frames');
        const frame = encodeVoiceV4Frame({
          kind: 'downlink',
          codec: 'pcm_s16le',
          connectionEpoch: currentEpoch,
          durationMs: 20,
          streamId,
          seq: ++audioSeq,
          timestampMs: outputMediaTimestampMs,
          payload: audio,
        });
        outputMediaTimestampMs += 20;
        if (ipcClient) {
          const header = Buffer.allocUnsafe(4);
          header.writeUInt32BE(frame.byteLength, 0);
          ipcClient.write(Buffer.concat([header, frame]));
        } else if (currentSocket && currentSocket.readyState === WebSocketState.OPEN) {
          currentSocket.send(frame, { binary: true });
        }
      }
    };

    let shutdownCompletion: Promise<void> | undefined;
    const shutdown = (reason = 'closed', notify = false): Promise<void> => {
      if (shutdownCompletion) return shutdownCompletion;
      if (closed) return Promise.resolve();
      closed = true;
      explicitStop = true;
      shutdownCompletion = (async () => {
        unsubscribeMemory?.();
        unsubscribeSession?.();
        clearTimeout(startTimer);
        clearTimeout(contextRefreshTimer);
        clearInterval(lifecycleTimer);
        if (claim) {
          this.sessionPool.delete(claim.sessionId);
          this.closeMediaIpcBridge(claim.sessionId);
          voiceTelemetry.recordCallDurationMs(Math.max(0, Date.now() - claim.createdAt));
          if (claim.negotiatedTransport === 'quic-opus' || claim.negotiatedTransport === 'webrtc-opus') {
            void this.options.voiceMediaDaemon?.closeSession(claim.sessionId);
          }
        }
        try { await engine?.close(); }
        catch (err) { log.error({ err, sessionId: claim?.sessionId }, 'Voice cleanup failed'); }
        finally { abortController.abort(reason); }
        if (
          claim &&
          claim.request.purpose === 'conversation' &&
          claim.request.conversationId &&
          claim.conversationSessionId &&
          !claim.request.testHiggsVoice &&
          this.options.publishConversationContent
        ) {
          const requestedLang = claim.request.language?.trim().toLowerCase();
          const configuredLang = this.options.getConfig().voice?.language;
          const summaryLanguage: 'zh' | 'en' | undefined = requestedLang?.startsWith('en')
            ? 'en'
            : requestedLang?.startsWith('zh')
              ? 'zh'
              : configuredLang === 'en' || configuredLang === 'zh'
                ? configuredLang
                : undefined;
          const summaryPublication = buildVoiceCallSummaryPublication({
            callId: claim.sessionId,
            durationMs: Math.max(0, Date.now() - claim.createdAt),
            ...(summaryLanguage ? { language: summaryLanguage } : {}),
            tasks: [...summaryTasks.values()],
            approvals: [...summaryApprovals.values()],
            artifacts: [...summaryArtifacts.values()],
            attachmentsCount: summaryAttachmentsCount,
          });
          if (summaryPublication) {
            try {
              await this.options.publishConversationContent(
                claim.request.conversationId,
                claim.conversationSessionId,
                summaryPublication,
              );
            } catch (err) {
              log.warn({ err, sessionId: claim.sessionId }, 'Post-call voice summary publication failed');
            }
          }
        }
        if (notify && currentSocket && currentSocket.readyState === WebSocketState.OPEN && claim) {
          const serialized = JSON.stringify({
            protocolVersion: claim.protocolVersion,
            eventId: crypto.randomUUID(),
            seq: ++seq,
            type: 'session.closed',
            sentAt: Date.now(),
            sessionId: claim.sessionId,
            payload: { reason },
          });
          currentSocket.send(serialized);
        }
        if (claim && currentSocket) {
          if (this.options.isPrincipalActive?.(claim.principalId) === false) currentSocket.terminate();
          this.detachPrincipalSocket(claim.principalId, currentSocket);
        }
        if (claim && this.activeSessions.get(claim.sessionId)) {
          this.activeSessions.delete(claim.sessionId);
        }
        if (claim) this.releaseConversationReservation(claim);
        this.preauthBudget.release(clientIp);
        if (currentSocket && currentSocket.readyState === WebSocketState.OPEN) {
          currentSocket.close(1000, reason.slice(0, 120));
        }
        currentSocket = undefined;
      })();
      return shutdownCompletion;
    };

    const startTimer = setTimeout(() => {
      initialSocket.close(4401, 'Voice session start timeout');
    }, VOICE_REALTIME_START_TIMEOUT_MS);

    const invalidateContext = () => {
      if (closed) return;
      explicitStop = true;
      send('session.error', { code: 'CONTEXT_CHANGED', message: 'Conversation context changed. Reconnect to use the updated information.', recoverable: false });
      void shutdown('context_changed', true);
    };

    const checkMemoryContext = (): boolean => {
      if (closed) return false;
      if (context?.memory?.isCurrent() !== false) return true;
      invalidateContext();
      return false;
    };

    const refreshContext = (reason: 'memory' | 'persona' | 'shared_chat' = 'shared_chat'): Promise<void> => {
      if (contextRefresh) { contextRefreshPending = true; return contextRefresh; }
      if (!ready || closed || !claim?.omni || !claim.request.conversationId || !engine?.updateContext) return Promise.resolve();
      const current = claim;
      contextRefresh = (async () => {
        try {
          if (await this.options.getSessionIdentity?.(current.request.conversationId!) !== current.conversationSessionId) { invalidateContext(); return; }
          if (!checkMemoryContext()) return;
          const next = await this.options.getConversationContext!(
            current.request.conversationId!,
            current.conversationSessionId!,
            current.omni!.instructions,
            current.omni!.tools === true,
            engine?.ownedTaskRunIds?.(),
          );
          if (!checkMemoryContext()) return;
          if (next.isCurrent?.() === false || next.memory?.isCurrent() === false || (context?.user && !next.user)) { invalidateContext(); return; }
          if (next.sharedChat !== context?.sharedChat || context?.isCurrent?.() === false) {
            const now = new Date(current.createdAt);
            if (!engine!.updateContext!(voiceConversationInstructions(current.omni!.instructions, { ...next, history: [], now }), next.sharedChat ?? '')) return;
            unsubscribeMemory?.();
            context = next;
            unsubscribeMemory = next.memory?.subscribe(checkMemoryContext);
            contextRevision += 1;
            send('session.context_updated', { reason, revision: contextRevision });
          }
        } catch (err) {
          log.warn({ err, conversationId: current.request.conversationId }, 'Voice shared context refresh failed');
          invalidateContext();
        }
      })().finally(() => {
        contextRefresh = undefined;
        if (contextRefreshPending) { contextRefreshPending = false; void refreshContext(reason); }
      });
      return contextRefresh;
    };

    const scheduleContextRefresh = (reason: 'memory' | 'persona' | 'shared_chat') => {
      if (closed || !ready) return;
      clearTimeout(contextRefreshTimer);
      contextRefreshTimer = setTimeout(() => {
        contextRefreshTimer = undefined;
        void refreshContext(reason);
      }, 250);
    };

    const lifecycleTimer = setInterval(() => {
      if (!claim) return;
      if (this.options.isPrincipalActive?.(claim.principalId) === false) {
        void shutdown('principal_inactive', false);
        return;
      }
      if (!checkMemoryContext()) return;
      if (context?.isCurrent && !context.isCurrent()) {
        if (ready && engine?.updateContext) void refreshContext('persona');
        else invalidateContext();
        return;
      }
      const now = Date.now();
      if (now - lastActivityAt > claim.idleTimeoutMs) void shutdown('idle_timeout', true);
      else if (now - claim.createdAt > claim.maxSessionMs) void shutdown('session_limit', true);
    }, 1_000);

    const handleControlMessage = (
      socket: WebSocket,
      message: VoiceClientMessageV4,
    ) => {
      if (message.type === 'session.ping') {
        send('session.pong', {});
      } else if (message.type === 'session.stop') {
        explicitStop = true;
        void shutdown(message.payload.reason, true);
      } else if (message.type === 'session.metric') {
        const { responseId, metric, durationMs } = message.payload;
        const key = `${responseId}:${metric}`;
        if (!clientMetrics.has(key) && clientMetrics.size < 512) {
          clientMetrics.add(key);
          voiceTelemetry.recordClientMetric(metric, durationMs);
          log.info({ sessionId: claim?.sessionId, responseId, metric, durationMs, source: 'client' }, 'Voice client timing sample');
        }
      } else if (message.type === 'session.metrics_batch') {
        for (const sample of message.payload.samples) {
          voiceTelemetry.recordClientMetric(sample.name, sample.valueMs, sample.count);
        }
      } else if (message.type === 'barge_in.local') {
        const { responseId, playedDurationMs, detectedAtMs } = message.payload;
        const bargeInLatencyMs = Math.max(0, Date.now() - detectedAtMs);
        voiceTelemetry.recordTiming('barge_in_ms', bargeInLatencyMs);
        if (!engine?.localBargeIn?.(responseId, playedDurationMs)) {
          engine?.cancel(responseId, 'barge_in');
        }
      } else if (message.type === 'approval.decision') {
        const { requestId, decision, source, spokenUtteranceId } = message.payload;
        const meta = pendingApprovals.get(requestId);
        if (!meta) {
          send('session.error', {
            code: 'APPROVAL_NOT_FOUND',
            message: 'No matching pending approval belongs to this voice session.',
            recoverable: true,
          });
          return;
        }
        if (source === 'voice' && !meta.allowVoiceConfirm) {
          send('session.error', {
            code: 'VOICE_CONFIRM_NOT_ALLOWED',
            message: 'This action requires explicit on-screen confirmation.',
            recoverable: true,
          });
          return;
        }
        if (!this.options.resolveApproval || !claim) {
          send('session.error', { code: 'APPROVAL_UNAVAILABLE', message: 'Approval resolution is unavailable', recoverable: true });
          return;
        }
        const principalId = claim.principalId;
        const conversationId = claim.request.conversationId;
        void Promise.resolve(this.options.resolveApproval({
          requestId,
          decision,
          source,
          principalId,
          ...(conversationId ? { conversationId } : {}),
          spokenUtteranceId,
        })).then((result) => {
          if (closed) return;
          if (result.ok) {
            pendingApprovals.delete(requestId);
            send('approval.resolved', {
              requestId,
              status: result.status === 'rejected' ? 'rejected' : result.status === 'expired' ? 'expired' : 'approved',
            });
          } else {
            send('session.error', {
              code: 'APPROVAL_FAILED',
              message: result.message ?? 'Could not submit approval decision',
              recoverable: true,
            });
          }
        }).catch(() => {
          if (!closed) {
            send('session.error', { code: 'APPROVAL_FAILED', message: 'Could not submit approval decision', recoverable: true });
          }
        });
      } else if (message.type === 'input.multimodal_attachment') {
        if (!engine?.submitMultimodalAttachment?.(message.payload)) {
          send('session.error', { code: 'MULTIMODAL_UNAVAILABLE', message: 'Cannot inject attachment right now', recoverable: true });
        } else {
          summaryAttachmentsCount += 1;
        }
      } else if (message.type === 'media.transport.fallback') {
        log.info({ sessionId: claim?.sessionId, from: message.payload.from, to: message.payload.to, reason: message.payload.reason }, 'Voice client fell back media transport');
        if (claim && (claim.negotiatedTransport === 'quic-opus' || claim.negotiatedTransport === 'webrtc-opus')) {
          this.closeMediaIpcBridge(claim.sessionId);
          void this.options.voiceMediaDaemon?.closeSession(claim.sessionId);
          claim.negotiatedTransport = 'websocket-pcm';
          claim.negotiatedMediaV4 = { transport: 'websocket-pcm', codec: 'pcm_s16le', frameDurationMs: 20 };
        }
      } else if (message.type === 'media.webrtc.signal') {
        if (!claim || !this.options.voiceMediaDaemon?.isAvailable()) {
          send('session.error', { code: 'WEBRTC_UNAVAILABLE', message: 'WebRTC media daemon is unavailable; fall back to WebSocket', recoverable: true });
          return;
        }
        const sessionId = claim.sessionId;
        void this.options.voiceMediaDaemon.sendWebRtcSignal(sessionId, message.payload).then((replySignal) => {
          if (closed || !replySignal) return;
          send('media.webrtc.signal', replySignal);
        }).catch((err) => {
          log.warn({ err, sessionId }, 'WebRTC signaling through xopc-link-daemon failed');
          if (!closed) {
            send('session.error', { code: 'WEBRTC_SIGNAL_FAILED', message: 'WebRTC signaling failed; fall back to WebSocket', recoverable: true });
          }
        });
      } else if (message.type === 'response.stop_playback') {
        if (!engine?.cancel(message.payload.responseId, 'client_cancelled')) {
          send('session.error', { code: 'NO_ACTIVE_RESPONSE', message: 'No matching response is active', recoverable: true });
        }
      } else if (message.type === 'task.cancel') {
        void engine?.cancelTask(message.payload.taskId).then((cancelled) => {
          if (!cancelled) send('session.error', { code: 'NO_ACTIVE_TASK', message: 'No matching task is active', recoverable: true });
        }).catch((error) => {
          log.warn({ err: error, sessionId: claim?.sessionId, taskId: message.payload.taskId }, 'Voice task cancellation failed');
          send('session.error', { code: 'TASK_CANCEL_FAILED', message: 'Could not cancel the task', recoverable: true });
        });
      } else if (message.type === 'response.audio.played') {
        try { engine?.acknowledge(message.payload.responseId, message.payload.playedDurationMs); }
        catch { socket.close(4400, 'Invalid playback acknowledgement'); }
      } else if (message.type === 'input.mute') {
        if (!ready || !engine || claim?.request.purpose !== 'conversation') return;
        const muted = message.payload.muted;
        inputMutationTail = inputMutationTail.then(async () => {
          if (closed || !ready || !engine) return;
          await engine.setInputMuted(muted);
        }).catch((error) => {
          log.warn({ err: error, sessionId: claim?.sessionId }, 'Voice input reset failed');
          send('session.error', { code: 'PROVIDER_ERROR', message: 'Could not resume microphone input', recoverable: false });
          void shutdown('provider_error', true);
        });
      } else if (message.type === 'input.commit') {
        if (!ready || !engine || claim?.request.purpose !== 'dictation') {
          send('session.error', { code: 'INVALID_STATE', message: 'Input cannot be committed', recoverable: true });
          return;
        }
        ready = false;
        void engine.commit().catch(async (error) => {
          log.warn({ err: error, sessionId: claim?.sessionId }, 'Voice input commit failed');
          send('session.error', { code: 'PROVIDER_ERROR', message: 'Voice input commit failed', recoverable: false });
          await shutdown('provider_error', true);
        });
      } else {
        send('session.error', { code: 'INVALID_STATE', message: 'Voice session is already started', recoverable: true });
      }
    };

    const handleBinaryMessage = (socket: WebSocket, data: RawData) => {
      if (!claim) {
        socket.close(4401, 'Voice session is not ready');
        return;
      }
      const bytes = data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : Array.isArray(data)
          ? Buffer.concat(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

      if (!isVoiceV4Frame(bytes)) {
        send('session.error', { code: 'INVALID_AUDIO', message: 'Expected XOP4 audio frame', recoverable: false });
        void shutdown('invalid_audio', true);
        return;
      }
      let frame;
      try { frame = decodeVoiceV4Frame(bytes, 'uplink'); }
      catch {
        send('session.error', { code: 'INVALID_AUDIO', message: 'Invalid XOP4 audio frame', recoverable: false });
        void shutdown('invalid_audio', true);
        return;
      }
      if (frame.connectionEpoch !== currentEpoch || frame.codec !== 'pcm_s16le' || frame.payload.byteLength !== 640) {
        send('session.error', { code: 'INVALID_AUDIO', message: 'Invalid XOP4 PCM audio frame', recoverable: false });
        void shutdown('invalid_audio', true);
        return;
      }
      const audioBytes = frame.payload;
      const utteranceKey = `s:${frame.streamId}`;
      const audioSeqNum = frame.seq;

      const previous = inputSequences.get(utteranceKey) ?? 0;
      if (audioSeqNum <= previous) return;
      if (audioSeqNum !== previous + 1) {
        send('session.error', { code: 'INVALID_AUDIO', message: 'Invalid audio sequence', recoverable: false });
        void shutdown('invalid_audio', true);
        return;
      }
      if (inputSequences.has(utteranceKey)) {
        inputSequences.delete(utteranceKey);
      } else if (inputSequences.size >= 256) {
        const oldest = inputSequences.keys().next().value;
        if (oldest !== undefined) inputSequences.delete(oldest);
      }
      inputSequences.set(utteranceKey, audioSeqNum);
      if (!ready || !engine) {
        socket.close(4401, 'Voice session is not ready');
        return;
      }
      try {
        engine.appendAudio(audioBytes);
      } catch (error) {
        log.warn({ err: error, sessionId: claim.sessionId }, 'Realtime voice engine rejected audio');
        send('session.error', { code: 'AUDIO_BACKPRESSURE', message: 'Audio stream cannot keep up', recoverable: false });
        void shutdown('audio_backpressure', true);
      }
    };

    const bindActiveSocketListeners = (socket: WebSocket) => {
      socket.on('message', (data, isBinary) => withModelUsageOrigin('interactive', () => {
        if (socket !== currentSocket) return;
        lastActivityAt = Date.now();
        if (isBinary) {
          handleBinaryMessage(socket, data);
          return;
        }
        let message: VoiceClientMessageV4;
        try {
          const parsed = parseVoiceClientJsonFrame(rawText(data));
          message = parseVoiceClientMessageV4(parsed);
          if (Math.abs(Date.now() - message.sentAt) > MAX_CLOCK_SKEW_MS) throw new Error('Clock skew');
          if (seenMessageIds.has(message.messageId)) return;
          if (seenMessageIds.size >= 256) seenMessageIds.clear();
          seenMessageIds.add(message.messageId);
        } catch (error) {
          log.debug({ err: error }, 'Voice client sent an invalid control frame');
          socket.close(4400, 'Invalid voice protocol frame');
          return;
        }
        handleControlMessage(socket, message);
      }));

      socket.once('close', () => {
        if (socket !== currentSocket) return;
        if (claim) this.detachPrincipalSocket(claim.principalId, socket);
        currentSocket = undefined;
        // For live v4 conversation sessions, detach into 30s resumable pool on unexpected disconnect.
        if (
          !closed &&
          !explicitStop &&
          ready &&
          claim?.request.purpose === 'conversation' &&
          this.sessionPool.detach(claim.sessionId)
        ) {
          log.info({ sessionId: claim.sessionId, resumeGraceMs: claim.resumeGraceMs }, 'Voice v4 session detached into resume pool');
          return;
        }
        void shutdown('disconnected', false);
      });

      socket.once('error', (err) => log.debug({ err }, 'Voice client socket failed'));
    };

    const authenticate = async (
      message: Extract<VoiceClientMessageV4, { type: 'session.start' }>,
    ) => {
      const pendingClaim = this.tickets.get(ticketKey(message.payload.ticket));
      const validProof = pendingClaim?.principalId.startsWith(TUNNEL_BROWSER_PREFIX)
        ? verifyTunnelBrowserUpgrade(request, pendingClaim.principalId)
        : pendingClaim && verifyDeviceConnectionProof(
            pendingClaim.principalId,
            message.payload.ticket,
            new URL(request.url!, 'http://localhost').pathname + new URL(request.url!, 'http://localhost').search,
            typeof request.headers['x-xopc-proof'] === 'string' ? request.headers['x-xopc-proof'] : undefined,
            isTunnelUpgrade(request),
          );
      if (!validProof) {
        initialSocket.close(4401, 'Invalid voice session proof');
        return;
      }
      const consumed = this.consumeTicket(message.payload.ticket, message.payload.sessionId);
      if (!consumed || this.options.isPrincipalActive?.(consumed.principalId) === false) {
        if (consumed) this.cleanupTicket(consumed);
        initialSocket.close(4401, 'Invalid voice session ticket');
        return;
      }
      if (!this.attachPrincipalSocket(consumed.principalId, initialSocket)) {
        this.cleanupTicket(consumed);
        initialSocket.close(4429, 'Voice session concurrency limit');
        return;
      }
      claim = consumed;
      currentEpoch = consumed.connectionEpoch;
      if ('clientCapabilities' in message.payload && message.payload.clientCapabilities) {
        consumed.clientCapabilities = message.payload.clientCapabilities;
        consumed.bargeInConfig = {
          enabled: consumed.bargeInConfig.enabled,
          mode: (message.payload.clientCapabilities.hardwareAec || consumed.omni?.route.provider === 'boson')
            ? 'acoustic_instant'
            : 'transcript_guarded',
          localFadeMs: message.payload.clientCapabilities.localBargeInFade === false ? 0 : 15,
        };
      }

      const activeEntry: ActiveVoiceSession = {
        principalId: consumed.principalId,
        socket: initialSocket,
        ticketKey: ticketKey(message.payload.ticket),
        protocolVersion: consumed.protocolVersion,
        shutdown,
        refreshContext: () => refreshContext('shared_chat'),
        reattachSocket: (nextSocket, nextEpoch, missedEvents, resumeInfo) => {
          if (closed) return;
          if (currentSocket && currentSocket !== nextSocket) {
            this.detachPrincipalSocket(consumed.principalId, currentSocket);
            try { currentSocket.close(1000, 'Session resumed on new socket'); } catch { /* ignore */ }
          }
          currentSocket = nextSocket;
          activeEntry.socket = nextSocket;
          currentEpoch = nextEpoch;
          audioSeq = 0;
          lastActivityAt = Date.now();
          bindActiveSocketListeners(nextSocket);
          engine?.reattach?.({ send, sendAudio });
          if (resumeInfo.activeResponseId && resumeInfo.playedDurationMs !== undefined) {
            try { engine?.acknowledge(resumeInfo.activeResponseId, resumeInfo.playedDurationMs); } catch { /* ignore */ }
          }
          for (const missed of missedEvents) {
            if (nextSocket.readyState === WebSocketState.OPEN) {
              nextSocket.send(missed.serialized);
            }
          }
          if (consumed.negotiatedTransport === 'quic-opus' || consumed.negotiatedTransport === 'webrtc-opus') {
            void this.options.voiceMediaDaemon?.updateEpoch(consumed.sessionId, nextEpoch);
          }
          send('session.resumed', {
            connectionEpoch: nextEpoch,
            replayedEventCount: missedEvents.length,
            ...(engine?.activeResponseId?.() ? { activeResponseId: engine.activeResponseId() } : {}),
            bargeIn: consumed.bargeInConfig,
            media: consumed.negotiatedMediaV4 ?? { transport: consumed.negotiatedTransport, codec: 'pcm_s16le', frameDurationMs: 20 },
          });
        },
      };
      this.activeSessions.set(consumed.sessionId, activeEntry);
      clearTimeout(startTimer);

      let setupStage: 'context' | 'engine' = 'context';
      try {
        const conversationId = consumed.request.conversationId;
        const omni = consumed.omni;
        let engineOmni = omni;
        const restoreInstructions = omni && conversationId ? async () => {
          const snapshot = await this.options.getConversationContext!(conversationId, consumed.conversationSessionId!, omni.instructions, omni.tools === true);
          if (closed) throw new Error('Voice session closed while restoring context');
          context = snapshot;
          if (snapshot.memory) unsubscribeMemory = snapshot.memory.subscribe(checkMemoryContext);
          if (!checkMemoryContext() || snapshot.isCurrent?.() === false) {
            invalidateContext();
            throw new Error('Conversation context changed while dialing');
          }
          const instructions = voiceConversationInstructions(omni.instructions, { ...snapshot, history: [], actions: omni.tools === true, now: new Date(consumed.createdAt) });
          log.info({ conversationId, sessionId: consumed.sessionId, contextChars: instructions.length,
            identityChars: snapshot.identity.length, historyTurns: snapshot.history.length }, 'Voice conversation context prepared');
          return instructions;
        } : undefined;
        if (restoreInstructions) {
          unsubscribeSession = onUserContextChange((change) => {
            if ((change.kind === 'session-reset' || change.kind === 'history-forgotten') && change.id === conversationId) {
              invalidateContext();
              return;
            }
            if (change.kind === 'session' || change.kind === 'policy') {
              scheduleContextRefresh('memory');
            }
          });
        }
        setupStage = 'engine';
        if (engineOmni) {
          const { createOmniVoiceEngine } = await import('./omniEngine.js');
          if (closed) return;
          engine = createOmniVoiceEngine({
            callId: consumed.sessionId,
            route: engineOmni,
            silenceDurationMs: consumed.silenceDurationMs,
            restoreInstructions,
            restoreHistory: () => {
              const history = buildVoiceResumeHistory(context?.history ?? []);
              log.info({ conversationId, sessionId: consumed.sessionId, historyChars: history.length }, 'Voice conversation history restored');
              return history;
            },
            bargeIn: consumed.bargeInConfig.enabled,
            bargeInMode: consumed.bargeInConfig.mode,
            semanticTurnEvaluator: this.options.semanticTurnEvaluator,
            send,
            sendAudio,
            ...(conversationId && consumed.conversationSessionId && engineOmni.tools ? {
              agent: {
                broker: this.options.agentBroker,
                ...(this.options.fastPath ? { fastPath: this.options.fastPath } : {}),
                conversationId,
                transcriptId: consumed.conversationSessionId,
                taskCreated: ({ taskId, title }) => {
                  const normalizedTitle = summarizeVoiceTaskTitle(title);
                  const existing = summaryTasks.get(taskId);
                  if (existing) {
                    if (normalizedTitle && !existing.title) existing.title = normalizedTitle;
                  } else {
                    summaryTasks.set(taskId, {
                      taskId,
                      ...(normalizedTitle ? { title: normalizedTitle } : {}),
                      status: 'running',
                      tools: [],
                    });
                  }
                },
                publish: publication => this.options.publishConversationContent?.(conversationId, consumed.conversationSessionId!, publication)
                  ?? Promise.reject(new Error('Chat publication is unavailable')),
              },
            } : {}),
            onUserInput: conversationId ? () => this.options.onConversationInput?.(conversationId) : undefined,
            record: async (entry) => {
              if (conversationId) await this.options.recordOmniTranscript!(conversationId, consumed.sessionId, entry, consumed.conversationSessionId!);
            },
            onClose: shutdown,
          });
        } else {
          const { createDictationVoiceEngine } = await import('./dictationEngine.js');
          if (closed) return;
          engine = createDictationVoiceEngine({
            claim: consumed,
            signal: abortController.signal,
            send,
            onClose: shutdown,
          });
        }
        await engine.start();
        if (closed) return;
        if (context?.isCurrent?.() === false || context?.memory?.isCurrent() === false) {
          invalidateContext();
          return;
        }
        activeEntry.engine = engine;
        ready = true;
        const mediaBridge = this.mediaIpcBridges.get(consumed.sessionId);
        if (mediaBridge) {
          mediaBridge.getEpoch = () => currentEpoch;
          mediaBridge.onUplinkAudio = (audioBytes) => {
            if (closed || !ready || !engine) return;
            lastActivityAt = Date.now();
            try {
              engine.appendAudio(audioBytes);
            } catch (error) {
              log.warn({ err: error, sessionId: consumed.sessionId }, 'Realtime voice engine rejected IPC audio');
              send('session.error', { code: 'AUDIO_BACKPRESSURE', message: 'Audio stream cannot keep up', recoverable: false });
              void shutdown('audio_backpressure', true);
            }
          };
        }
        if (consumed.request.purpose === 'conversation') {
          this.sessionPool.register({
            sessionId: consumed.sessionId,
            principalId: consumed.principalId,
            conversationId,
            resumeToken: consumed.resumeToken,
            resumeGraceMs: consumed.resumeGraceMs,
            connectionEpoch: currentEpoch,
            session: activeEntry,
            onExpire: (reason) => shutdown(reason, false),
          });
        }
        log.info({
          sessionId: consumed.sessionId,
          protocolVersion: consumed.protocolVersion,
          bargeInMode: consumed.bargeInConfig.mode,
          purpose: consumed.request.purpose,
          provider: consumed.omni?.route.provider ?? consumed.stt?.route.provider,
          model: consumed.omni?.route.model ?? consumed.stt?.route.model,
          latencyMs: Date.now() - consumed.createdAt,
        }, 'Realtime voice session ready');

        send('session.ready', {
          purpose: consumed.request.purpose,
          connectionEpoch: currentEpoch,
          resumeGraceMs: consumed.resumeGraceMs,
          inputMode: consumed.inputMode,
          bargeIn: consumed.bargeInConfig,
          inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
          media: consumed.negotiatedMediaV4,
          route: consumed.omni ? { engine: 'omni', omni: consumed.omni.route } : { engine: 'dictation', stt: consumed.stt!.route },
          heartbeatIntervalMs: VOICE_REALTIME_HEARTBEAT_INTERVAL_MS,
        });
        engine.restoreTasks?.();
      } catch (error) {
        if (closed) return;
        log.warn({ err: error, sessionId: consumed.sessionId, provider: consumed.omni?.route.provider ?? consumed.stt?.route.provider }, 'Realtime voice setup failed');
        send('session.error', { code: 'PROVIDER_UNAVAILABLE', message: setupStage === 'context' ? 'Conversation context could not be restored. Check voice and agent instructions.' : 'Voice engine is unavailable', recoverable: false });
        await shutdown('provider_unavailable', true);
      }
    };

    const handleResume = (message: Extract<VoiceClientMessageV4, { type: 'session.resume' }>) => {
      const existing = this.sessionPool.get(message.payload.sessionId);
      if (!existing || this.options.isPrincipalActive?.(existing.principalId) === false) {
        voiceTelemetry.recordResume(false);
        initialSocket.close(4401, 'Voice session cannot be resumed');
        return;
      }
      if (existing.principalId.startsWith(TUNNEL_BROWSER_PREFIX) && !verifyTunnelBrowserUpgrade(request, existing.principalId)) {
        voiceTelemetry.recordResume(false);
        initialSocket.close(4401, 'Invalid voice resume proof');
        return;
      }
      if (!this.sessionPool.verifyResume({
        sessionId: message.payload.sessionId,
        resumeToken: message.payload.resumeToken,
      })) {
        voiceTelemetry.recordResume(false);
        initialSocket.close(4401, 'Invalid voice resume token');
        return;
      }
      const replacingSocket = existing.session.socket;
      if (!this.canAttachPrincipalSocket(existing.principalId, replacingSocket)) {
        voiceTelemetry.recordResume(false);
        initialSocket.close(4429, 'Voice session concurrency limit');
        return;
      }
      const resumed = this.sessionPool.resume({
        sessionId: message.payload.sessionId,
        resumeToken: message.payload.resumeToken,
        lastServerSeq: message.payload.lastServerSeq,
      });
      if (!resumed) {
        voiceTelemetry.recordResume(false);
        initialSocket.close(4401, 'Invalid voice resume token');
        return;
      }
      if (!this.attachPrincipalSocket(resumed.entry.principalId, initialSocket, replacingSocket)) {
        this.sessionPool.detach(resumed.entry.sessionId);
        voiceTelemetry.recordResume(false);
        initialSocket.close(4429, 'Voice session concurrency limit');
        return;
      }
      // Clean up the bootstrap timers for this transient connection handler — ownership moves to the resumed session!
      clearTimeout(startTimer);
      clearInterval(lifecycleTimer);
      this.preauthBudget.release(clientIp);
      voiceTelemetry.recordResume(true, resumed.detachedDurationMs);
      log.info({
        sessionId: resumed.entry.sessionId,
        connectionEpoch: resumed.entry.connectionEpoch,
        replayedEventCount: resumed.missedEvents.length,
        detachedDurationMs: resumed.detachedDurationMs,
      }, 'Realtime voice v4 session resumed');

      // Detach our temporary bootstrap message/close listeners before handing socket to existing session.
      initialSocket.removeAllListeners('message');
      initialSocket.removeAllListeners('close');
      initialSocket.removeAllListeners('error');
      resumed.entry.session.reattachSocket?.(initialSocket, resumed.entry.connectionEpoch, resumed.missedEvents, {
        activeResponseId: message.payload.activeResponseId,
        playedDurationMs: message.payload.playedDurationMs,
      });
    };

    // Bootstrap listener waiting for `session.start` or `session.resume` (v4).
    const onInitialMessage = (data: RawData, isBinary: boolean) => withModelUsageOrigin('interactive', () => {
      lastActivityAt = Date.now();
      if (isBinary) {
        initialSocket.close(4401, 'Voice session is not ready');
        return;
      }
      let message: VoiceClientMessageV4;
      try {
        const parsed = parseVoiceClientJsonFrame(rawText(data));
        message = parseVoiceClientMessageV4(parsed);
        if (Math.abs(Date.now() - message.sentAt) > MAX_CLOCK_SKEW_MS) throw new Error('Clock skew');
        seenMessageIds.add(message.messageId);
      } catch (error) {
        log.debug({ err: error }, 'Voice client sent an invalid initial control frame');
        initialSocket.close(4400, 'Invalid voice protocol frame');
        return;
      }

      if (message.type === 'session.resume') {
        handleResume(message);
        return;
      }
      if (message.type !== 'session.start') {
        initialSocket.close(4401, 'First voice message must be session.start');
        return;
      }
      initialSocket.off('message', onInitialMessage);
      initialSocket.removeAllListeners('close');
      bindActiveSocketListeners(initialSocket);
      void authenticate(message);
    });

    initialSocket.on('message', onInitialMessage);
    initialSocket.once('close', () => {
      if (!claim) {
        clearTimeout(startTimer);
        clearInterval(lifecycleTimer);
        this.preauthBudget.release(clientIp);
      }
    });
    initialSocket.once('error', (err) => log.debug({ err }, 'Voice client socket failed'));
  }
}
