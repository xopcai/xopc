import { withModelUsageOrigin } from '../../providers/model-usage.js';
import { verifyDeviceConnectionProof } from '../../gateway/security/device-request-proof.js';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';

import {
  HIGGS_REALTIME_REF,
  VOICE_REALTIME_HEARTBEAT_INTERVAL_MS,
  VOICE_REALTIME_MAX_BINARY_FRAME_BYTES,
  VOICE_REALTIME_PROXY_WS_PATH,
  VOICE_REALTIME_PROTOCOL_VERSION,
  VOICE_REALTIME_START_TIMEOUT_MS,
  VOICE_REALTIME_WS_PATH,
  parseVoiceClientJsonFrame,
  parseVoiceClientMessage,
  encodeVoiceAudioFrame,
  decodeVoiceUplinkAudioFrame,
  type CreateVoiceSessionRequest,
  type CreateVoiceSessionResponse,
  type VoiceClientMessage,
} from '@xopcai/realtime-protocol/voice';
import type { RawData, WebSocket } from 'ws';

import { VoiceConfigSchema, type Config } from '../../config/schema.js';
import { getMediaUnderstandingProvider } from '../../media-understanding/registry.js';
import type {
  MediaUnderstandingProvider,
} from '../../media-understanding/types.js';
import { createPreauthConnectionBudget } from '../../gateway/security/preauth-connection-budget.js';
import { createLogger } from '../../utils/logger.js';
import { getPersonalAgentByConversation } from '../../personal-agent/repository.js';
import { onUserContextChange } from '../../user-context/changes.js';
import { mergeSttConfigFromAppConfig } from '../stt/config.js';
import { resolveSTTProviderChain, resolveSTTProviderConfig } from '../stt/factory.js';
import { getModelCatalogStore } from '../../providers/model-catalog-store.js';
import { mergeTtsConfigFromAppConfig } from '../tts/merge-config.js';
import { resolveSpeechProviderChain, type ResolvedSpeechProvider } from '../tts/factory.js';
import type { TTSConfig } from '../tts/types.js';
import { ALIBABA_REALTIME_TTS_MODEL } from '../tts/providers/alibaba-speech.js';
import { claimOpeningGreeting, finishOpeningGreeting, openingGreetingText, type OpeningGreetingIdentity, type OpeningGreetingResult } from './opening-greeting.js';
import { buildVoiceResumeHistory, voiceConversationInstructions, type VoiceConversationContext } from './conversation-context.js';
import type { VoiceEngine, VoiceEventSink } from './engine.js';
import { resolveOmniRoute, selectedNaturalModel, type OmniRoute } from './omniRoute.js';
import { applyVoiceOutputGain } from './pcm-output-gain.js';
import { PcmPlaybackEcho } from './pcmPlaybackEcho.js';
import type { ResolvedStreamingStt, ResolvedStreamingTts, VoiceTicketClaim, VoiceRealtimeRuntimeOptions } from './runtime.types.js';

export type { VoiceTicketClaim, VoiceRealtimeRuntimeOptions } from './runtime.types.js';

const { WebSocket: WebSocketState, WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');
const log = createLogger('Voice:Realtime');
const TICKET_TTL_MS = 60_000;
const MAX_OUTSTANDING_TICKETS = 200;
const MAX_CONNECTIONS = 50;
const MAX_CONNECTIONS_PER_PRINCIPAL = 2;
const MAX_CLOCK_SKEW_MS = 60_000;
const SILENT_UPLINK_FRAME = new Uint8Array(640);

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
      ...(language ?? entry.language ? { language: language ?? entry.language } : {}),
      ...(entry.prompt ? { prompt: entry.prompt } : {}),
      route: { provider: plugin.id, model, managed: plugin.id === 'xopc-cloud' },
    };
  }
  return undefined;
}

export function resolveStreamingTts(config: Config): ResolvedStreamingTts | undefined {
  let effective = mergeTtsConfigFromAppConfig(config.messages?.tts);
  const selection = config.voice?.realtime?.tts;
  if (selection) {
    const slice = effective.providers?.[selection.provider] ?? {};
    const input = config.tools?.media?.audio?.providers?.[selection.provider];
    const apiKey = input?.apiKey || (selection.provider === 'alibaba' ? process.env.DASHSCOPE_API_KEY : undefined) || slice.apiKey;
    effective = {
      ...effective,
      enabled: true,
      provider: selection.provider,
      managedAuto: false,
      fallback: { enabled: false, order: [] },
      providers: {
        [selection.provider]: {
          // Explicit conversation setup reuses the input credential on the server only.
          ...(apiKey ? { apiKey } : {}),
          ...(slice.baseUrl ? { baseUrl: slice.baseUrl } : {}),
          ...(selection.model ? { model: selection.model } : {}),
          ...(selection.voice ? { voice: selection.voice } : selection.provider === 'alibaba' ? { voice: 'Cherry' } : {}),
        },
      },
    };
  }
  if (!effective.enabled) return undefined;
  let chain: ResolvedSpeechProvider[];
  try {
    chain = resolveSpeechProviderChain(effective);
  } catch {
    return undefined;
  }
  for (const provider of chain) {
    if (typeof provider.plugin.synthesizeStream !== 'function') continue;
    let model: string | undefined;
    if (provider.plugin.id === 'alibaba') {
      model = ALIBABA_REALTIME_TTS_MODEL;
    } else if (provider.plugin.id === 'xopc-cloud') {
      const candidate = typeof provider.providerConfig.model === 'string'
        ? provider.providerConfig.model
        : undefined;
      const catalogModel = getModelCatalogStore().getSource('xopc-cloud')?.models.find(
        (entry) => entry.id === candidate,
      );
      if (catalogModel?.availability !== 'available' || !catalogModel.voice?.modes.includes('speech.stream')) continue;
      model = candidate;
    } else {
      continue;
    }
    if (!model) continue;
    const rawSlice = effective.providers?.[provider.plugin.id] ?? {};
    const frozen: TTSConfig = {
      ...effective,
      enabled: true,
      provider: provider.plugin.id,
      managedAuto: false,
      trigger: 'always',
      fallback: { enabled: false, order: [] },
      summarization: { enabled: false },
      modelOverrides: { enabled: false },
      providers: { [provider.plugin.id]: { ...rawSlice, model } },
    };
    return {
      provider,
      config: frozen,
      route: { provider: provider.plugin.id, model, managed: provider.plugin.id === 'xopc-cloud' },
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

export class VoiceRealtimeRuntime {
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: VOICE_REALTIME_MAX_BINARY_FRAME_BYTES,
    perMessageDeflate: false,
  });
  private readonly tickets = new Map<string, VoiceTicketClaim>();
  private readonly preauthBudget = createPreauthConnectionBudget();
  private readonly socketsByPrincipal = new Map<string, Set<WebSocket>>();
  private readonly conversationReservations = new Map<string, string>();
  private readonly activeSessions = new Map<string, {
    principalId: string;
    socket: WebSocket;
    ticketKey: string;
    engine?: VoiceEngine;
    shutdown: () => Promise<void>;
    refreshContext?: () => Promise<void>;
  }>();
  private closed = false;

  constructor(private readonly options: VoiceRealtimeRuntimeOptions) {
    this.wss.on('connection', (socket, request) => this.handleConnection(socket, request));
    this.wss.on('error', (err) => log.error({ err }, 'Voice WebSocket server failed'));
  }

  private async prepareSession(request: CreateVoiceSessionRequest, now = Date.now()) {
    const config = structuredClone(this.options.getConfig());
    this.pruneTickets(now);
    const testVoice = request.testHiggsVoice;
    const personal = request.conversationId ? getPersonalAgentByConversation(request.conversationId) : null;
    const preferences = personal?.voiceCallPreferences;
    const preferred = preferences?.enginePreference ?? (config.voice?.realtime?.defaultEngine === 'omni' ? 'natural'
      : config.voice?.realtime?.defaultEngine === 'agent' ? 'assistant' : 'auto');
    const automatic = request.purpose === 'conversation' && request.mode === undefined && preferred === 'auto';
    const wantsNatural = request.purpose === 'conversation' && (automatic || (request.mode ?? preferred) === 'natural');
    const model = wantsNatural
      ? testVoice || request.naturalBackend === 'higgs' ? HIGGS_REALTIME_REF : selectedNaturalModel(config, preferences)
      : undefined;
    let omni: OmniRoute | undefined;
    if (wantsNatural) {
      try {
        omni = await resolveOmniRoute(config, model, testVoice ?? preferences?.higgsVoice);
        // Automatic calls must retain the same action capability as the fallback Agent.
        if (automatic && !omni.tools) omni = undefined;
        if (testVoice && omni) omni = { ...omni, tools: false,
          instructions: `This standalone voice preview has no tools and cannot perform actions.\n\n${omni.instructions}` };
      } catch {
        if (!automatic) throw new VoiceSessionCreationError('PROVIDER_UNAVAILABLE', 'Natural conversation is unavailable. Check its model, endpoint and credentials.', 503);
      }
    }
    if (request.purpose === 'conversation') request = { ...request, mode: omni ? 'natural' : 'assistant' };
    if (!config.voice?.realtime?.enabled && !(omni && model === HIGGS_REALTIME_REF)) {
      throw new VoiceSessionCreationError('VOICE_DISABLED', 'Realtime voice is disabled', 503);
    }
    if (omni && !testVoice && (!this.options.recordOmniTranscript || !this.options.getConversationContext)) {
      throw new VoiceSessionCreationError('PROVIDER_UNAVAILABLE', 'Natural conversation storage is unavailable', 503);
    }
    const conversationSessionId = request.purpose === 'conversation' && request.conversationId ? await this.options.getSessionIdentity?.(request.conversationId) : undefined;
    if (request.purpose === 'conversation' && !testVoice && !conversationSessionId) throw new VoiceSessionCreationError('SESSION_NOT_FOUND', 'Conversation session was not found', 404);
    const stt = omni ? undefined : resolveStreamingStt(config, request.language);
    if (!omni && !stt) {
      throw new VoiceSessionCreationError(
        'PROVIDER_UNAVAILABLE',
        'No configured streaming speech-to-text provider is available',
        503,
      );
    }
    const inputMode = 'server_vad' as const;
    if (stt && !stt.plugin.streamingAudio.turnDetection.includes(inputMode)) {
      throw new VoiceSessionCreationError(
        'PROVIDER_UNAVAILABLE',
        `Streaming speech-to-text provider does not support ${inputMode}`,
        503,
      );
    }
    const baseTts = request.mode === 'assistant' ? resolveStreamingTts(config) : undefined;
    const personalVoice = personal?.voicePreference;
    const tts = baseTts && personalVoice && baseTts.route.provider === personalVoice.provider
      && baseTts.route.model === personalVoice.model ? {
      ...baseTts,
      config: {
        ...baseTts.config,
        providers: {
          ...baseTts.config.providers,
          [baseTts.route.provider]: {
            ...baseTts.config.providers?.[baseTts.route.provider],
            voice: personalVoice.voice,
          },
        },
      },
    } : baseTts;
    if (request.purpose === 'conversation' && !testVoice) {
      if (!request.conversationId || !await this.options.sessionExists(request.conversationId)) {
        throw new VoiceSessionCreationError('SESSION_NOT_FOUND', 'Conversation session was not found', 404);
      }
      if (request.mode === 'natural' && this.options.sessionBusy(request.conversationId) && !this.options.agentBroker.restore) {
        throw new VoiceSessionCreationError('SESSION_CONFLICT', 'Conversation session already has an active response', 409);
      }
      if (this.conversationReservations.has(request.conversationId)) {
        throw new VoiceSessionCreationError('SESSION_CONFLICT', 'Conversation session already has a voice connection', 409);
      }
      if (!omni && !tts) {
        throw new VoiceSessionCreationError(
          'PROVIDER_UNAVAILABLE',
          'No configured PCM streaming text-to-speech provider is available',
          503,
        );
      }
    }
    if (this.tickets.size >= MAX_OUTSTANDING_TICKETS) {
      throw new VoiceSessionCreationError('SESSION_LIMIT', 'Too many outstanding realtime voice tickets', 429);
    }

    return { request, config, omni, conversationSessionId, stt, tts, inputMode, personal };
  }

  async preflight(request: CreateVoiceSessionRequest): Promise<void> {
    await this.prepareSession(request);
  }

  async createSession(
    request: CreateVoiceSessionRequest,
    principalId: string,
    now = Date.now(),
  ): Promise<CreateVoiceSessionResponse> {
    const { request: resolvedRequest, config, omni, conversationSessionId, stt, tts, inputMode, personal } = await this.prepareSession(request, now);
    request = resolvedRequest;
    const openingGreeting = request.openingGreeting && request.openingGreeting.initiation === 'user'
      && request.purpose === 'conversation' && request.mode === 'assistant' && personal?.state === 'ready'
      && personal.voiceCallPreferences.openingGreetingEnabled
      ? { responseId: `greeting_${crypto.randomUUID()}`, text: openingGreetingText(personal.userCallName, request.language ?? 'zh') } : undefined;
    const sessionId = crypto.randomUUID();
    const ticket = crypto.randomBytes(32).toString('base64url');
    const connectionEpoch = crypto.randomInt(1, 0x1_0000_0000);
    const realtime = config.voice?.realtime ?? VoiceConfigSchema.parse({})!.realtime;
    const maxSessionMs = request.testHiggsVoice ? 60_000 : request.purpose === 'conversation'
      ? Math.min(realtime.maxConversationMs, omni?.maxSessionSeconds ? omni.maxSessionSeconds * 1000 : Number.MAX_SAFE_INTEGER)
      : realtime.maxDictationMs;
    const claim: VoiceTicketClaim = {
      conversationSessionId,
      openingGreeting,
      sessionId,
      connectionEpoch,
      principalId,
      ...(request.purpose === 'conversation' && request.mode ? { mode: request.mode } : {}),
      request,
      inputMode,
      idleTimeoutMs: realtime.idleTimeoutMs,
      maxSessionMs,
      silenceDurationMs: realtime.silenceDurationMs,
      stt,
      omni,
      ...(tts ? { tts } : {}),
      config,
      createdAt: now,
      expiresAt: now + TICKET_TTL_MS,
    };
    this.tickets.set(ticketKey(ticket), claim);
    if (request.purpose === 'conversation' && request.conversationId) {
      this.conversationReservations.set(request.conversationId, sessionId);
    }
    return {
      ...(request.openingGreeting ? { openingGreeting: { accepted: Boolean(openingGreeting),
        ...(openingGreeting ? { greetingResponseId: openingGreeting.responseId } : {}) } } : {}),
      sessionId,
      ticket,
      ticketExpiresAt: new Date(claim.expiresAt).toISOString(),
      websocketPath: VOICE_REALTIME_WS_PATH,
      protocolVersion: VOICE_REALTIME_PROTOCOL_VERSION,
      connectionEpoch,
      purpose: request.purpose,
      ...(request.purpose === 'conversation' && request.mode ? { mode: request.mode } : {}),
      inputMode,
      bargeIn: omni?.route.provider === 'boson' || realtime.bargeIn,
      inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
      media: { transport: 'websocket-pcm', codec: 'pcm_s16le', frameDurationMs: 20 },
      limits: {
        maxBinaryFrameBytes: VOICE_REALTIME_MAX_BINARY_FRAME_BYTES,
        maxSessionMs,
        idleTimeoutMs: claim.idleTimeoutMs,
      },
      route: omni ? { engine: 'omni', omni: omni.route } : tts ? { engine: 'agent', stt: stt!.route, tts: tts.route } : { engine: 'dictation', stt: stt!.route },
    };
  }

  handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): boolean {
    const url = new URL(req.url ?? '/', 'http://gateway.local');
    const pathAndQuery = `${url.pathname}${url.search}`;
    if (url.pathname !== VOICE_REALTIME_WS_PATH && pathAndQuery !== VOICE_REALTIME_PROXY_WS_PATH) return false;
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

  canOfferTaskUpdate(conversationId: string): boolean {
    const sessionId = this.conversationReservations.get(conversationId);
    const session = sessionId ? this.activeSessions.get(sessionId) : undefined;
    return session?.engine?.canOfferTaskUpdate?.() === true;
  }

  async offerReply(input: { conversationId: string; deliveryId: string; text: string }): Promise<boolean> {
    const sessionId = this.conversationReservations.get(input.conversationId);
    const session = sessionId ? this.activeSessions.get(sessionId) : undefined;
    return session?.engine?.offerReply?.(input) ?? false;
  }

  async offerTaskUpdate(input: { conversationId: string; clientMessageId: string; content: string }): Promise<boolean> {
    const sessionId = this.conversationReservations.get(input.conversationId);
    const session = sessionId ? this.activeSessions.get(sessionId) : undefined;
    if (!session?.engine?.canOfferTaskUpdate?.()) return false;
    return session.engine.offerTaskUpdate?.(input) ?? false;
  }

  async cancelSession(sessionId: string, ticket: string, principalId: string): Promise<boolean> {
    const key = ticketKey(ticket);
    const claim = this.tickets.get(key);
    if (claim && claim.sessionId === sessionId && claim.principalId === principalId) {
      this.tickets.delete(key);
      this.releaseConversationReservation(claim);
      return true;
    }
    const active = this.activeSessions.get(sessionId);
    if (!active || active.principalId !== principalId || active.ticketKey !== key) return false;
    await active.shutdown();
    return true;
  }

  disconnectPrincipal(principalId: string): void {
    for (const [key, claim] of this.tickets) if (claim.principalId === principalId) { this.tickets.delete(key); this.releaseConversationReservation(claim); }
    for (const socket of this.socketsByPrincipal.get(principalId) ?? []) socket.terminate();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const client of this.wss.clients) client.close(1001, 'Gateway stopping');
    this.tickets.clear();
    this.activeSessions.clear();
    this.wss.close();
    this.socketsByPrincipal.clear();
    this.conversationReservations.clear();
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
      this.releaseConversationReservation(claim);
      return undefined;
    }
    return claim;
  }

  private pruneTickets(now: number): void {
    for (const [key, claim] of this.tickets) {
      if (claim.expiresAt < now) {
        this.tickets.delete(key);
        this.releaseConversationReservation(claim);
      }
    }
  }

  private handleConnection(socket: WebSocket, request: IncomingMessage): void {
    const clientIp = request.socket.remoteAddress;
    let claim: VoiceTicketClaim | undefined;
    let engine: VoiceEngine | undefined;
    let playbackEcho: PcmPlaybackEcho | undefined;
    let ready = false;
    let seq = 0;
    let audioSeq = 0;
    let outputMediaTimestampMs = 0;
    const inputSequences = new Map<string, number>();
    let closed = false;
    let lastActivityAt = Date.now();
    const abortController = new AbortController();
    const seenMessageIds = new Set<string>();
    let context: VoiceConversationContext | undefined;
    let contextRefresh: Promise<void> | undefined;
    let contextRefreshPending = false;
    let unsubscribeMemory: (() => void) | undefined;
    let unsubscribeSession: (() => void) | undefined;
    let openingTimer: ReturnType<typeof setTimeout> | undefined;
    let outputReady = false;
    let pendingGreeting: OpeningGreetingIdentity | undefined;
    const finishGreeting = (identity: OpeningGreetingIdentity, result: OpeningGreetingResult, reason?: string) => {
      try { finishOpeningGreeting(identity, result, reason); }
      catch (err) { log.warn({ err, ...identity, phase: 'opening_greeting_audit' }, 'Opening greeting audit failed'); }
    };
    let inputMutationTail: Promise<void> = Promise.resolve();

    const send: VoiceEventSink = (type, payload) => {
      if (!claim || socket.readyState !== WebSocketState.OPEN) return;
      const event = {
        protocolVersion: VOICE_REALTIME_PROTOCOL_VERSION,
        eventId: crypto.randomUUID(),
        seq: ++seq,
        type,
        sentAt: Date.now(),
        sessionId: claim.sessionId,
        payload,
      };
      socket.send(JSON.stringify(event));
    };

    const detachPrincipal = () => {
      if (!claim) return;
      if (this.options.isPrincipalActive?.(claim.principalId) === false) { socket.terminate(); return; }
      const sockets = this.socketsByPrincipal.get(claim.principalId);
      sockets?.delete(socket);
      if (sockets?.size === 0) this.socketsByPrincipal.delete(claim.principalId);
    };
    let shutdownCompletion: Promise<void> | undefined;
    const shutdown = (reason: string, notify: boolean): Promise<void> => {
      if (shutdownCompletion) return shutdownCompletion;
      if (closed) return Promise.resolve();
      closed = true;
      clearTimeout(openingTimer);
      if (pendingGreeting) { finishGreeting(pendingGreeting, 'skipped', 'session_closed'); pendingGreeting = undefined; }
      shutdownCompletion = (async () => {
        unsubscribeMemory?.(); unsubscribeSession?.();
        clearTimeout(startTimer);
        clearInterval(lifecycleTimer);
        try { await engine?.close(); }
        catch (err) { log.error({ err, sessionId: claim?.sessionId }, 'Voice cleanup failed'); }
        finally { abortController.abort(reason); }
        if (notify) send('session.closed', { reason });
        detachPrincipal();
        // Retain cancellation ownership until transcript/audio cleanup releases the reservation.
        if (claim && this.activeSessions.get(claim.sessionId)?.socket === socket) {
          this.activeSessions.delete(claim.sessionId);
        }
        if (claim) this.releaseConversationReservation(claim);
        this.preauthBudget.release(clientIp);
        if (socket.readyState === WebSocketState.OPEN) socket.close(1000, reason.slice(0, 120));
      })();
      return shutdownCompletion;
    };

    const startTimer = setTimeout(() => socket.close(4401, 'Voice session start timeout'), VOICE_REALTIME_START_TIMEOUT_MS);
    const lifecycleTimer = setInterval(() => {
      if (!claim) return;
      if (this.options.isPrincipalActive?.(claim.principalId) === false) { socket.terminate(); return; }
      if (!checkMemoryContext()) return;
      if (context?.isCurrent && !context.isCurrent()) {
        if (ready && engine?.updateContext) void refreshContext();
        else invalidateContext();
        return;
      }
      const now = Date.now();
      if (now - lastActivityAt > claim.idleTimeoutMs) void shutdown('idle_timeout', true);
      else if (now - claim.createdAt > claim.maxSessionMs) void shutdown('session_limit', true);
    }, 1_000);

    const invalidateContext = () => {
      if (closed) return;
      send('session.error', { code: 'CONTEXT_CHANGED', message: 'Conversation context changed. Reconnect to use the updated information.', recoverable: false });
      void shutdown('context_changed', true);
    };

    // Configuration reloads and session writes can leave the injected memory unchanged.
    const checkMemoryContext = (): boolean => {
      if (closed) return false;
      if (context?.memory?.isCurrent() !== false) return true;
      invalidateContext();
      return false;
    };

    const refreshContext = (): Promise<void> => {
      if (contextRefresh) { contextRefreshPending = true; return contextRefresh; }
      if (!ready || closed || !claim?.omni || !claim.request.conversationId || !engine?.updateContext) return Promise.resolve();
      const current = claim;
      contextRefresh = (async () => {
        try {
          if (await this.options.getSessionIdentity?.(current.request.conversationId!) !== current.conversationSessionId) { invalidateContext(); return; }
          if (!checkMemoryContext()) return;
          const next = await this.options.getConversationContext!(current.request.conversationId!, current.conversationSessionId!, current.omni!.instructions, current.omni!.tools === true);
          if (!checkMemoryContext()) return;
          if (next.isCurrent?.() === false || next.memory?.isCurrent() === false || (context?.user && !next.user)) { invalidateContext(); return; }
          if (next.sharedChat !== context?.sharedChat || context?.isCurrent?.() === false) {
            if (!engine!.updateContext!(voiceConversationInstructions(current.omni!.instructions, { ...next, history: [] }), next.sharedChat ?? '')) return;
            unsubscribeMemory?.();
            context = next;
            unsubscribeMemory = next.memory?.subscribe(checkMemoryContext);
          }
        } catch (err) {
          log.warn({ err, conversationId: current.request.conversationId }, 'Voice shared context refresh failed');
          invalidateContext();
        }
      })().finally(() => {
        contextRefresh = undefined;
        if (contextRefreshPending) { contextRefreshPending = false; void refreshContext(); }
      });
      return contextRefresh;
    };

    const authenticate = async (message: Extract<VoiceClientMessage, { type: 'session.start' }>) => {
      const pendingClaim = this.tickets.get(ticketKey(message.payload.ticket));
      if (pendingClaim && !verifyDeviceConnectionProof(pendingClaim.principalId, message.payload.ticket,
        new URL(request.url!, 'http://localhost').pathname + new URL(request.url!, 'http://localhost').search, typeof request.headers['x-xopc-proof'] === 'string' ? request.headers['x-xopc-proof'] : undefined)) {
        socket.close(4401, 'Invalid voice session proof');
        return;
      }
      const consumed = this.consumeTicket(message.payload.ticket, message.payload.sessionId);
      if (!consumed || this.options.isPrincipalActive?.(consumed.principalId) === false) {
        if (consumed) this.releaseConversationReservation(consumed);
        socket.close(4401, 'Invalid voice session ticket');
        return;
      }
      const principalSockets = this.socketsByPrincipal.get(consumed.principalId) ?? new Set<WebSocket>();
      if (principalSockets.size >= MAX_CONNECTIONS_PER_PRINCIPAL) {
        this.releaseConversationReservation(consumed);
        socket.close(4429, 'Voice session concurrency limit');
        return;
      }
      claim = consumed;
      this.activeSessions.set(consumed.sessionId, {
        principalId: consumed.principalId,
        socket,
        ticketKey: ticketKey(message.payload.ticket),
        shutdown: () => shutdown('cancelled', false),
      });
      principalSockets.add(socket);
      this.socketsByPrincipal.set(consumed.principalId, principalSockets);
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
          const instructions = voiceConversationInstructions(omni.instructions, { ...snapshot, history: [], actions: omni.tools === true });
          log.info({ conversationId, sessionId: consumed.sessionId, contextChars: instructions.length,
            identityChars: snapshot.identity.length, historyTurns: snapshot.history.length }, 'Voice conversation context prepared');
          return instructions;
        } : undefined;
        if (restoreInstructions) {
          unsubscribeSession = onUserContextChange((change) => {
            if ((change.kind === 'session-reset' || change.kind === 'history-forgotten') && change.id === conversationId) invalidateContext();
          });
          if (omni && omni.route.provider !== 'boson') {
            engineOmni = { ...omni, instructions: await restoreInstructions() };
          }
        }
        setupStage = 'engine';
        if (consumed.request.purpose === 'conversation' && (!engineOmni || engineOmni.route.provider === 'boson')) {
          playbackEcho = new PcmPlaybackEcho();
        }
        const sendAudio = (responseId: string, bytes: Uint8Array) => {
          if (socket.bufferedAmount > 1024 * 1024) throw new Error('Voice client audio backpressure limit exceeded');
          if (closed || socket.readyState !== WebSocketState.OPEN) return;
          const amplified = applyVoiceOutputGain(bytes);
          for (let offset = 0; offset < amplified.byteLength; offset += 960) {
            const audio = amplified.subarray(offset, offset + 960);
            if (audio.byteLength !== 960) throw new Error('Realtime output must align to 20 ms PCM frames');
            playbackEcho?.remember(audio, performance.now());
            socket.send(encodeVoiceAudioFrame({ connectionEpoch: consumed.connectionEpoch, responseId, seq: ++audioSeq,
              mediaTimestampMs: outputMediaTimestampMs, durationMs: 20, audio }), { binary: true });
            outputMediaTimestampMs += 20;
          }
        };
        if (engineOmni) {
          const { createOmniVoiceEngine } = await import('./omniEngine.js');
          if (closed) return;
          engine = createOmniVoiceEngine({
            callId: consumed.sessionId,
            route: engineOmni, silenceDurationMs: consumed.silenceDurationMs,
            restoreInstructions: engineOmni.route.provider === 'boson' ? restoreInstructions : undefined,
            restoreHistory: () => {
              const history = buildVoiceResumeHistory(context?.history ?? []);
              log.info({ conversationId, sessionId: consumed.sessionId, historyChars: history.length }, 'Voice conversation history restored');
              return history;
            },
            bargeIn: consumed.config.voice?.realtime?.bargeIn ?? true, send, sendAudio,
            ...(conversationId && consumed.conversationSessionId && engineOmni.tools ? {
              agent: { broker: this.options.agentBroker, conversationId, transcriptId: consumed.conversationSessionId,
                publish: publication => this.options.publishConversationContent?.(conversationId, consumed.conversationSessionId!, publication)
                  ?? Promise.reject(new Error('Chat publication is unavailable')) },
            } : {}),
            onUserInput: conversationId ? () => this.options.onConversationInput?.(conversationId) : undefined,
            record: async (entry) => {
              if (conversationId) await this.options.recordOmniTranscript!(conversationId, consumed.sessionId, entry, consumed.conversationSessionId!);
            },
            onClose: shutdown,
          });
        } else {
          const { createAgentVoiceEngine } = await import('./agentEngine.js');
          if (closed) return;
          engine = createAgentVoiceEngine({
            claim: consumed, runtime: this.options, signal: abortController.signal, send, sendAudio, onClose: shutdown,
          });
        }
        if (consumed.openingGreeting) engine.prepareOpeningGreeting?.(consumed.openingGreeting);
        await engine.start();
        if (closed) return;
        if (context?.isCurrent?.() === false || context?.memory?.isCurrent() === false) {
          invalidateContext();
          return;
        }
        const active = this.activeSessions.get(consumed.sessionId);
        if (active?.socket === socket) active.engine = engine;
        ready = true;
        log.info({
          sessionId: consumed.sessionId,
          purpose: consumed.request.purpose,
          provider: consumed.omni?.route.provider ?? consumed.stt?.route.provider,
          model: consumed.omni?.route.model ?? consumed.stt?.route.model,
          latencyMs: Date.now() - consumed.createdAt,
        }, 'Realtime voice session ready');
        send('session.ready', {
          purpose: consumed.request.purpose,
          ...(consumed.mode ? { mode: consumed.mode } : {}),
          connectionEpoch: consumed.connectionEpoch,
          inputMode: consumed.inputMode,
          inputFormat: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
          media: { transport: 'websocket-pcm', codec: 'pcm_s16le', frameDurationMs: 20 },
          route: consumed.omni ? { engine: 'omni', omni: consumed.omni.route } : consumed.tts ? { engine: 'agent', stt: consumed.stt!.route, tts: consumed.tts.route } : { engine: 'dictation', stt: consumed.stt!.route },
          heartbeatIntervalMs: VOICE_REALTIME_HEARTBEAT_INTERVAL_MS,
        });
        const readySession = this.activeSessions.get(consumed.sessionId);
        if (readySession) readySession.refreshContext = refreshContext;
        engine.restoreTasks?.();
      } catch (error) {
        if (closed) return;
        log.warn({ err: error, sessionId: consumed.sessionId, provider: consumed.omni?.route.provider ?? consumed.stt?.route.provider }, 'Realtime voice setup failed');
        send('session.error', { code: 'PROVIDER_UNAVAILABLE', message: setupStage === 'context' ? 'Conversation context could not be restored. Check voice and agent instructions.' : 'Voice engine is unavailable', recoverable: false });
        await shutdown('provider_unavailable', true);
      }
    };

    const clientMetrics = new Set<string>();
    socket.on('message', (data, isBinary) => withModelUsageOrigin('interactive', () => {
      lastActivityAt = Date.now();
      if (isBinary) {
        if (!claim) {
          socket.close(4401, 'Voice session is not ready');
          return;
        }
        const bytes = data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : Array.isArray(data)
            ? Buffer.concat(data)
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        let frame;
        try { frame = decodeVoiceUplinkAudioFrame(bytes); }
        catch {
          send('session.error', { code: 'INVALID_AUDIO', message: 'Invalid PCM audio frame', recoverable: false });
          void shutdown('invalid_audio', true);
          return;
        }
        if (frame.connectionEpoch !== claim.connectionEpoch || frame.audio.byteLength !== 640) {
          send('session.error', { code: 'INVALID_AUDIO', message: 'Invalid PCM audio frame', recoverable: false });
          void shutdown('invalid_audio', true);
          return;
        }
        const previous = inputSequences.get(frame.utteranceId) ?? 0;
        if (frame.audioSeq <= previous) return;
        if (frame.audioSeq !== previous + 1 || (!inputSequences.has(frame.utteranceId) && inputSequences.size >= 256)) {
          send('session.error', { code: 'INVALID_AUDIO', message: 'Invalid audio sequence', recoverable: false });
          void shutdown('invalid_audio', true);
          return;
        }
        inputSequences.set(frame.utteranceId, frame.audioSeq);
        if (!ready || !engine) {
          socket.close(4401, 'Voice session is not ready');
          return;
        }
        try {
          engine.appendAudio(playbackEcho?.matches(frame.audio, performance.now()) ? SILENT_UPLINK_FRAME : frame.audio);
        } catch (error) {
          log.warn({ err: error, sessionId: claim.sessionId }, 'Realtime voice engine rejected audio');
          send('session.error', { code: 'AUDIO_BACKPRESSURE', message: 'Audio stream cannot keep up', recoverable: false });
          void shutdown('audio_backpressure', true);
        }
        return;
      }

      let message: VoiceClientMessage;
      try {
        message = parseVoiceClientMessage(parseVoiceClientJsonFrame(rawText(data)));
        if (Math.abs(Date.now() - message.sentAt) > MAX_CLOCK_SKEW_MS) throw new Error('Clock skew');
        if (seenMessageIds.has(message.messageId)) return;
        if (seenMessageIds.size >= 256) seenMessageIds.clear();
        seenMessageIds.add(message.messageId);
      } catch (error) {
        log.debug({ err: error }, 'Voice client sent an invalid control frame');
        socket.close(4400, 'Invalid voice protocol frame');
        return;
      }

      if (!claim) {
        if (message.type !== 'session.start') {
          socket.close(4401, 'First voice message must be session.start');
          return;
        }
        void authenticate(message);
        return;
      }
      if (message.type === 'session.ping') {
        send('session.pong', {});
      } else if (message.type === 'session.output_ready') {
        if (!ready || !claim.request.openingGreeting || message.payload.connectionEpoch !== claim.connectionEpoch) {
          socket.close(4400, 'Invalid output readiness'); return;
        }
        if (outputReady) return;
        outputReady = true;
        const greeting = claim.openingGreeting;
        if (!greeting || !engine?.offerOpeningGreeting) return;
        const identity = { principalId: claim.principalId, conversationId: claim.request.conversationId!,
          logicalCallId: claim.request.openingGreeting.logicalCallId, responseId: greeting.responseId };
        try {
          if (!claimOpeningGreeting(identity)) return;
        } catch (err) { log.warn({ err, sessionId: claim.sessionId }, 'Opening greeting claim failed'); return; }
        // Cold cloud synthesis can take longer than two seconds. Keep a bounded
        // startup window without cancelling the greeting before its first audio.
        const deadlineAt = Date.now() + 10_000;
        pendingGreeting = identity;
        openingTimer = setTimeout(() => {
          openingTimer = undefined;
          pendingGreeting = undefined;
          if (closed) { finishGreeting(identity, 'skipped', 'session_closed'); return; }
          void engine!.offerOpeningGreeting!({ ...greeting, deadlineAt }).then(result => {
            finishGreeting(identity, result);
            log.info({ ...identity, sessionId: claim?.sessionId, phase: 'opening_greeting', result }, 'Opening greeting finished');
          }).catch(err => {
            finishGreeting(identity, 'failed');
            log.warn({ err, ...identity, phase: 'opening_greeting' }, 'Opening greeting failed');
          });
        }, 0);
      } else if (message.type === 'session.stop') {
        void shutdown(message.payload.reason, true);
      } else if (message.type === 'session.metric') {
        const { responseId, metric, durationMs } = message.payload;
        const key = `${responseId}:${metric}`;
        if (!clientMetrics.has(key) && clientMetrics.size < 512) {
          clientMetrics.add(key);
          log.info({ sessionId: claim.sessionId, responseId, metric, durationMs, source: 'client', mode: claim.mode }, 'Voice client timing sample');
        }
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
        if (!ready || !engine || claim.request.purpose !== 'conversation') return;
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
        if (!ready || !engine || claim.request.purpose !== 'dictation') {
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
    }));

    socket.once('close', () => void shutdown('disconnected', false));
    socket.once('error', (err) => log.debug({ err }, 'Voice client socket failed'));
  }
}
