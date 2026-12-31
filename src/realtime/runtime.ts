import { verifyDeviceConnectionProof } from '../gateway/security/device-request-proof.js';
import { isTunnelUpgrade, resolveP2pUpgradePeerId } from '../gateway/security/tunnel-ingress.js';
import { TUNNEL_BROWSER_PREFIX, verifyTunnelBrowserUpgrade } from '../gateway/security/tunnel-browser.js';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';

import { compactRunEvent } from './compact-run-event.js';

import { isDesktopClientKind, isMobileClientKind, parseRequiredClientMetadataFromHeaders } from '@xopcai/gateway-contract';
import {
  BACKGROUND_KEEPALIVE_CAPABILITY,
  BACKGROUND_TOOLS_CAPABILITY,
  BROWSER_MANAGED_LIVE_CAPABILITY,
  BROWSER_PREVIEW_CAPABILITY,
  REALTIME_BACKGROUND_HEARTBEAT_TIMEOUT_MS,
  REALTIME_CAPABILITIES,
  REALTIME_CATALOG_HASH_CAPABILITY,
  REALTIME_CHAT_COMMANDS_CAPABILITY,
  REALTIME_DIRECT_AUTH_CAPABILITY,
  REALTIME_HEARTBEAT_INTERVAL_MS,
  REALTIME_HEARTBEAT_TIMEOUT_MS,
  REALTIME_HELLO_TIMEOUT_MS,
  ENDPOINT_V3_CAPABILITY,
  MOBILE_MCP_SETUP_CARD_CAPABILITY,
  REALTIME_MAX_CLIENT_FRAME_BYTES,
  REALTIME_PROTOCOL_VERSION,
  parseClientRealtimeMessage,
  parseClientRealtimeJsonFrame,
  type ClientRealtimeMessage,
  type RealtimeClientKind,
  type RealtimeCommandName,
  type RealtimeSubscription,
  type ServerRealtimeMessage,
} from '@xopcai/realtime-protocol';
import type { RawData, WebSocket } from 'ws';

import { EndpointContextError } from '../endpoint-tools/context-store.js';
import type { EndpointToolRuntime } from '../endpoint-tools/runtime.js';
import { EndpointToolPolicyError } from '../endpoint-tools/policy.js';
import type { EndpointTransport } from '../endpoint-tools/registry.js';
import type { ClientEndpointMessage, EndpointDesktopExecutionAuthority } from '@xopcai/endpoint-tools-protocol';
import { assertDesktopExecutionHello } from '../endpoint-tools/desktop-execution.js';
import { getDesktopExecutionGrant } from '../storage/sqlite/desktop-execution-repository.js';
import { assertDesktopObservationHello } from '../endpoint-tools/desktop-observation.js';
import { signDesktopGatewayFrame, type DesktopFrameBinding } from '../endpoint-tools/desktop-frame.js';
import { DesktopDeviceFrameVerifier } from '../endpoint-tools/desktop-device-frame.js';
import {
  authenticateDeviceAccessToken,
  getDevice,
  getDesktopStateObservation,
  isDeviceAccessSessionActive,
} from '../storage/sqlite/device-access-repository.js';
import { getP2pLinkService } from '../p2p-link/p2p-link-service.js';
import { getEndpointPrincipal } from '../storage/sqlite/endpoint-principal-repository.js';
import { getOrCreateGatewayIdentity, signGatewayPayload } from '../storage/sqlite/gateway-identity-repository.js';
import { createLogger } from '../utils/logger.js';
import { createPreauthConnectionBudget } from '../gateway/security/preauth-connection-budget.js';
import { isLoopbackHost } from '../infra/network-host.js';
import { isLoopbackClientIp } from '../gateway/security/loopback.js';
import { hasGatewayScope, type GatewayScope } from '../infra/gateway-scopes.js';
import type { BrowserPreviewRuntime } from './browser-preview.js';
import type { ManagedBrowserLiveRuntime, ManagedWebRtcViewerPeer } from '../browser/managed-live-runtime.js';
import { RealtimeBroker, type RealtimeEvent, type RealtimeSubscriptionHandle } from './broker.js';
import { RealtimeTicketStore, type RealtimeTicketClaim } from './tickets.js';
import { ToolOutputHub, type ToolOutputTarget } from './tool-output-hub.js';
import { RealtimeSocketWriter } from './writer.js';

const log = createLogger('Realtime');
const { WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');
const REALTIME_WS_PATH = '/api/realtime/v1/ws';
const MAX_MESSAGE_CLOCK_SKEW_MS = 60_000;
const MAX_SUBSCRIPTIONS = 100;
const MAX_CONNECTIONS = 100;

function isDirectLoopbackUpgradeRequest(request: IncomingMessage): boolean {
  if (!isLoopbackClientIp(request.socket.remoteAddress)) return false;
  if (
    request.headers['x-forwarded-for']
    || request.headers['x-real-ip']
    || request.headers['forwarded']
    || request.headers['cf-connecting-ip']
  ) {
    return false;
  }
  const host = typeof request.headers.host === 'string' ? request.headers.host.trim() : '';
  if (!host) return true;
  try {
    return isLoopbackHost(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

function serverMessage<T extends ServerRealtimeMessage['kind']>(
  kind: T,
  payload: Extract<ServerRealtimeMessage, { kind: T }>['payload'],
): Extract<ServerRealtimeMessage, { kind: T }> {
  return {
    protocolVersion: REALTIME_PROTOCOL_VERSION,
    messageId: crypto.randomUUID(),
    kind,
    sentAt: Date.now(),
    payload,
  } as Extract<ServerRealtimeMessage, { kind: T }>;
}

function parseToolOutputTopic(topic: string): ToolOutputTarget | null {
  if (!topic.startsWith('tool-output:')) return null;
  const rest = topic.slice('tool-output:'.length);
  const sep = rest.indexOf(':');
  if (sep <= 0 || sep >= rest.length - 1) return null;
  const runId = rest.slice(0, sep);
  const toolCallId = rest.slice(sep + 1);
  if (!runId || !toolCallId) return null;
  return { runId, toolCallId };
}

function isAuthorizedTopic(topic: string, scopes: readonly GatewayScope[]): boolean {
  if (topic === 'resources:notes' || topic === 'resources:projects') return hasGatewayScope(scopes, 'workspace.read');
  if (topic === 'resources:tasks') return hasGatewayScope(scopes, 'tasks.read');
  if (topic === 'resources:automations') return hasGatewayScope(scopes, 'automations.read');
  if (topic === 'resources:local_apps') return hasGatewayScope(scopes, 'gateway.admin');
  if (topic === 'gateway') return hasGatewayScope(scopes, 'gateway.status');
  if (topic === 'logs') return hasGatewayScope(scopes, 'gateway.admin');
  if (topic === 'sessions' || topic.startsWith('session:')) {
    return hasGatewayScope(scopes, 'sessions.read');
  }
  if (topic.startsWith('tool-output:')) {
    return parseToolOutputTopic(topic) !== null
      && (hasGatewayScope(scopes, 'agents.run') || hasGatewayScope(scopes, 'sessions.read'));
  }
  if (topic.startsWith('run:')) return hasGatewayScope(scopes, 'agents.run');
  if (topic.startsWith('side-chat:')) return hasGatewayScope(scopes, 'agents.run');

  return false;
}

export interface RealtimeDirectAuthContext {
  token: string;
  request: IncomingMessage;
  clientId: string;
  clientKind: RealtimeClientKind;
}

export type RealtimeDirectAuthHandler = (
  ctx: RealtimeDirectAuthContext,
) => RealtimeTicketClaim | undefined;

export interface RealtimeCommandContext {
  connectionId: string;
  principalId: string;
  executionPrincipalId: string;
  deviceId?: string;
  endpointId?: string;
  clientKind: RealtimeClientKind;
  scopes: readonly GatewayScope[];
}

export interface RealtimeCommandAckResult {
  ok: boolean;
  code?: string;
  message?: string;
  result?: unknown;
}

export type RealtimeCommandHandler = (
  ctx: RealtimeCommandContext,
  input: { commandId: string; command: RealtimeCommandName; payload: Record<string, unknown> },
) => Promise<RealtimeCommandAckResult>;

export interface RealtimeRuntimeExtensions {
  directAuth?: RealtimeDirectAuthHandler;
  commandHandler?: RealtimeCommandHandler;
}

function extractBearerToken(headerValue: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return undefined;
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : undefined;
}

function isCommandAuthorized(command: RealtimeCommandName, scopes: readonly GatewayScope[]): boolean {
  switch (command) {
    case 'chat.send':
      return hasGatewayScope(scopes, 'sessions.write') && hasGatewayScope(scopes, 'agents.run');
    case 'chat.abort':
      return hasGatewayScope(scopes, 'agents.run');
    case 'session.read':
      return hasGatewayScope(scopes, 'sessions.write') || hasGatewayScope(scopes, 'sessions.read');
  }
}

export class RealtimeRuntime {
  private readonly setupAuthorities = new Map<string, { connectionId: string; principalId: string; connected: () => boolean }>();
  private readonly endpointCatalogCache = new Map<string, {
    principalId: string;
    hash: string;
    message: Extract<ClientEndpointMessage, { type: 'provider.catalog.replace' }>;
  }>();
  private directAuthHandler?: RealtimeDirectAuthHandler;
  private commandHandler?: RealtimeCommandHandler;

  setExtensions(extensions: RealtimeRuntimeExtensions): void {
    if (extensions.directAuth !== undefined) this.directAuthHandler = extensions.directAuth;
    if (extensions.commandHandler !== undefined) this.commandHandler = extensions.commandHandler;
  }

  /** Configuration writes require a live endpoint authenticated with Gateway administrator scope. */
  canConfigureEndpoint(endpointId: string): boolean {
    const grant = this.setupAuthorities.get(endpointId);
    return Boolean(!this.closed && grant && grant.connected() && this.isPrincipalActive(grant.principalId)
      && this.endpointTools?.registry.isCurrentConnection(endpointId, grant.connectionId));
  }

  readonly toolOutputHub = new ToolOutputHub();
  readonly broker = new RealtimeBroker(undefined, (error, topic) => {
    log.warn({ err: error, topic }, 'Realtime subscriber failed');
  }, this.toolOutputHub);
  readonly tickets = new RealtimeTicketStore();

  private readonly preauthBudget = createPreauthConnectionBudget();
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: REALTIME_MAX_CLIENT_FRAME_BYTES,
    perMessageDeflate: true,
  });
  private readonly topicCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly socketsByPrincipal = new Map<string, Set<WebSocket>>();
  private closed = false;
  private previewSweep?: ReturnType<typeof setInterval>;

  constructor(
    private readonly endpointTools?: EndpointToolRuntime,
    private readonly isPrincipalActive: (id: string) => boolean = () => true,
    private readonly browserPreviews?: BrowserPreviewRuntime,
    private readonly managedBrowserLive?: ManagedBrowserLiveRuntime,
    extensions?: RealtimeRuntimeExtensions,
  ) {
    this.directAuthHandler = extensions?.directAuth;
    this.commandHandler = extensions?.commandHandler;
    if (browserPreviews) this.previewSweep = setInterval(() => {
      browserPreviews?.sweep();
    }, 1000).unref();
    this.wss.on('connection', (socket, request) => this.handleConnection(socket, request));
    this.wss.on('error', (err) => log.error({ err }, 'Realtime WebSocket server failed'));
  }

  private authenticateDirectUpgrade(
    request: IncomingMessage,
    clientId: string,
    clientKind: RealtimeClientKind,
    connectionProof?: string,
  ): RealtimeTicketClaim | undefined {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) return undefined;
    const tunnelIngress = isTunnelUpgrade(request);
    const parsedUrl = new URL(request.url ?? REALTIME_WS_PATH, 'http://localhost');
    const pathAndQuery = parsedUrl.pathname + parsedUrl.search;
    const headerMeta = parseRequiredClientMetadataFromHeaders((name) => {
      const value = request.headers[name.toLowerCase()];
      return Array.isArray(value) ? value[0] : value;
    });

    if (token.startsWith('xopc_at_')) {
      const identity = authenticateDeviceAccessToken(token);
      if (!identity) return undefined;
      if (tunnelIngress && identity.scopes.includes('gateway.admin')) return undefined;
      const proofHeader = typeof request.headers['x-xopc-proof'] === 'string'
        ? request.headers['x-xopc-proof']
        : connectionProof;
      if (!verifyDeviceConnectionProof(identity.deviceId, token, pathAndQuery, proofHeader, tunnelIngress)) {
        return undefined;
      }
      const peerId = resolveP2pUpgradePeerId(request);
      const boundPeer = isMobileClientKind(clientKind) && peerId
        && getP2pLinkService().isDevicePeer(identity.deviceId, peerId)
        ? peerId
        : undefined;
      return {
        clientId,
        clientKind,
        ...(headerMeta ? {
          clientVersion: headerMeta.version,
          ...(headerMeta.build ? { clientBuild: headerMeta.build } : {}),
          clientPlatform: headerMeta.platform,
        } : {}),
        principalId: `device:${identity.deviceId}`,
        principalKind: 'device',
        executionPrincipalId: `device:${identity.deviceId}`,
        deviceId: identity.deviceId,
        accessSessionId: identity.accessSessionId,
        ...(boundPeer ? { p2pPeerId: boundPeer } : {}),
        scopes: identity.scopes,
        expiresAt: Date.now() + 60_000,
      };
    }

    if (tunnelIngress) return undefined;
    return this.directAuthHandler?.({ token, request, clientId, clientKind });
  }

  handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): boolean {
    const pathname = new URL(req.url ?? '/', 'http://gateway.local').pathname;
    if (pathname !== REALTIME_WS_PATH) return false;
    if (this.closed) {
      socket.destroy();
      return true;
    }
    if (this.wss.clients.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return true;
    }
    const clientIp = req.socket.remoteAddress;
    if (!this.preauthBudget.acquire(clientIp)) {
      socket.destroy();
      return true;
    }
    try {
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
    } catch (error) {
      this.preauthBudget.release(clientIp);
      throw error;
    }
    return true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.previewSweep);
    this.toolOutputHub.close();
    for (const client of this.wss.clients) client.close(1001, 'Gateway stopping');
    for (const timer of this.topicCleanupTimers.values()) clearTimeout(timer);
    this.topicCleanupTimers.clear();
    this.wss.close();
    this.socketsByPrincipal.clear();
    this.setupAuthorities.clear();
  }

  disconnectPrincipal(principalId: string): void {
    this.tickets.revokePrincipal(principalId);
    for (const socket of this.socketsByPrincipal.get(principalId) ?? []) {
      socket.terminate();
    }
  }

  completeTopic(topic: string, ttlMs = 5 * 60_000): void {
    const isRunTopic = topic.startsWith('run:') || topic.startsWith('voice-run:');
    const runId = isRunTopic ? topic.slice(topic.indexOf(':') + 1) : undefined;
    if (runId) {
      this.toolOutputHub.finishRun(runId);
    }
    const existing = this.topicCleanupTimers.get(topic);
    if (existing) clearTimeout(existing);
    this.topicCleanupTimers.set(topic, setTimeout(() => {
      this.topicCleanupTimers.delete(topic);
      this.broker.removeTopic(topic);
    }, ttlMs));
  }

  private handleConnection(socket: WebSocket, request: IncomingMessage): void {
    const clientIp = request.socket.remoteAddress;
    const writer = new RealtimeSocketWriter(socket);
    const subscriptions = new Map<string, RealtimeSubscriptionHandle>();
    const toolOutputSequences = new Map<string, number>();
    let authenticated = false;
    let lastSeenAt = Date.now();
    let backgroundKeepaliveNegotiated = false;
    let canReportEnvironment = false;
    let connectionAvailability: 'foreground' | 'background' = 'foreground';
    let connectionId: string | undefined;
    let endpointId: string | undefined;
    let principalId: string | undefined;
    let executionPrincipalId: string | undefined;
    let clientKind: RealtimeClientKind = 'web';
    let deviceId: string | undefined;
    let grantedScopes: readonly GatewayScope[] = [];
    let pendingCatalogHash: string | undefined;
    let commandMessages = 0;
    let commandWindowAt = Date.now();
    let previewPeer: Parameters<BrowserPreviewRuntime['receive']>[0] | undefined;
    let managedViewerFactory: ((clientId?: string) => ManagedWebRtcViewerPeer) | undefined;
    let unregisterPreview: (() => void) | undefined;
    let previewMessages = 0;
    let previewWindowAt = Date.now();
    let desktopBinding: DesktopFrameBinding | undefined;
    let desktopDeviceFrames: { verifier: DesktopDeviceFrameVerifier; authorizationRevision: number } | undefined;
    let executionAuthority: EndpointDesktopExecutionAuthority | undefined;
    const executionActive = () => {
      if (!executionAuthority) return true;
      const grant = getDesktopExecutionGrant(executionAuthority.deviceId);
      return grant?.active && grant.revision === executionAuthority.authorizationRevision && grant.grant?.grantId === executionAuthority.grantId;
    };
    let desktopSequence = 0;
    let desktopReady = false;
    const pendingDesktopFrames: ServerRealtimeMessage[] = [];
    const scopedFrame = (message: ServerRealtimeMessage): ServerRealtimeMessage => desktopBinding
      ? signDesktopGatewayFrame(message, desktopBinding, ++desktopSequence, signGatewayPayload) as unknown as ServerRealtimeMessage : message;
    let budgetHeld = true;

    const releaseBudget = () => {
      if (!budgetHeld) return;
      budgetHeld = false;
      this.preauthBudget.release(clientIp);
    };
    const guardConnection = (phase: string, action: () => void) => {
      try {
        action();
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        log.error({ err, errorMessage, phase, connectionId, endpointId, principalId },
          `Realtime connection failed: ${errorMessage}`);
        socket.terminate();
      }
    };
    socket.on('error', (err) => {
      log.warn({ err, connectionId, endpointId }, `Realtime socket failed: ${err.message}`);
      socket.terminate();
    });

    const helloTimer = setTimeout(() => socket.close(4408, 'Realtime hello timeout'), REALTIME_HELLO_TIMEOUT_MS);
    const heartbeatTimer = setInterval(() => guardConnection('heartbeat', () => {
      if (!executionActive() || principalId && !this.isPrincipalActive(principalId)) { socket.terminate(); return; }
      const availability = (endpointId && this.endpointTools?.registry.get(endpointId)?.availability) ?? connectionAvailability;
      const heartbeatTimeoutMs = backgroundKeepaliveNegotiated && availability === 'background'
        ? REALTIME_BACKGROUND_HEARTBEAT_TIMEOUT_MS
        : REALTIME_HEARTBEAT_TIMEOUT_MS;
      if (Date.now() - lastSeenAt > heartbeatTimeoutMs) {
        socket.close(4408, 'Realtime heartbeat timeout');
      }
    }), REALTIME_HEARTBEAT_INTERVAL_MS);

    const sendError = (code: string, message: string) => {
      writer.enqueue(serverMessage('realtime.error', { code, message }), 'critical');
    };

    const canReceive = (event: RealtimeEvent): boolean => {
      const audience = this.broker.getAudience(event);
      return !audience || (audience.principalId === executionPrincipalId && hasGatewayScope(grantedScopes, audience.scope));
    };

    const subscribe = (requested: RealtimeSubscription[]): boolean => {
      const authorized = requested.filter((item) => {
        if (!desktopBinding && isAuthorizedTopic(item.topic, grantedScopes)) return true;
        sendError('FORBIDDEN_TOPIC', `Topic is not available: ${item.topic}`);
        return false;
      });
      const topics = new Set([...subscriptions.keys(), ...authorized.map((item) => item.topic)]);
      if (topics.size > MAX_SUBSCRIPTIONS) {
        sendError('TOO_MANY_SUBSCRIPTIONS', `At most ${MAX_SUBSCRIPTIONS} topics may be subscribed`);
        return false;
      }
      for (const item of authorized) {
        const toolTarget = parseToolOutputTopic(item.topic);
        if (toolTarget) {
          subscriptions.get(item.topic)?.unsubscribe();
          writer.dropQueuedTopic(item.topic);
          const requestedAfterSeq =
            typeof item.afterSeq === 'number' && Number.isFinite(item.afterSeq)
              ? Math.max(0, Math.trunc(item.afterSeq))
              : 0;
          const cursor = toolOutputSequences.get(item.topic) ?? requestedAfterSeq;
          toolOutputSequences.set(item.topic, cursor);
          writer.enqueue(serverMessage('realtime.subscribed', {
            topic: item.topic,
            cursor,
          }), 'critical');
          const stopHub = this.toolOutputHub.subscribe(toolTarget, (frame) => {
            const seq = (toolOutputSequences.get(item.topic) ?? cursor) + 1;
            toolOutputSequences.set(item.topic, seq);
            writer.enqueue(serverMessage('realtime.event', {
              topic: item.topic,
              seq,
              event: 'tool_output_frame',
              data: frame,
            }));
          });
          subscriptions.set(item.topic, {
            initial: [],
            cursor,
            unsubscribe: stopHub,
          });
          continue;
        }
        if (item.topic.startsWith('run:') && item.afterSeq !== undefined && !this.broker.hasTopic(item.topic)) {
          writer.enqueue(serverMessage('realtime.gap', {
            topic: item.topic,
            requestedSeq: item.afterSeq,
            earliestSeq: 1,
            recoverable: false,
          }), 'critical');
          continue;
        }
        subscriptions.get(item.topic)?.unsubscribe();
        writer.dropQueuedTopic(item.topic);
        const handle = this.broker.subscribe(item.topic, item.afterSeq, (event) => {
          if (!canReceive(event)) return;
          const output = item.view === 'compact' ? compactRunEvent(event) : event;
          if (output) writer.enqueue(output);
        });
        writer.enqueue(serverMessage('realtime.subscribed', {
          topic: item.topic,
          cursor: handle.cursor,
        }), 'critical');
        const leadingGap = handle.initial[0]?.kind === 'realtime.gap' ? handle.initial[0] : undefined;
        if (leadingGap) {
          writer.enqueue(leadingGap, 'critical');
        }
        const replayEvents = leadingGap ? handle.initial.slice(1) : handle.initial;
        const cancelReplay = replayEvents.length > 0
          ? writer.enqueueReplay((function* () {
            for (const message of replayEvents) {
              // Reactions are recovered by the authenticated history snapshot without replaying their entrance.
              if (message.kind === 'realtime.event' && (message.payload.event === 'session.agent-reaction' || !canReceive(message))) continue;
              const output = item.view === 'compact' ? compactRunEvent(message) : message;
              if (output) yield output;
            }
          })())
          : () => {};
        subscriptions.set(item.topic, {
          ...handle,
          unsubscribe: () => { cancelReplay(); handle.unsubscribe(); },
        });
      }
      return true;
    };

    socket.on('message', (data, isBinary) => guardConnection('message', () => {
      if (isBinary) {
        socket.close(4400, 'Binary realtime frames are not supported');
        return;
      }
      let message: ClientRealtimeMessage;
      try {
        message = parseClientRealtimeMessage(parseClientRealtimeJsonFrame(this.rawDataToText(data)));
        if (Math.abs(Date.now() - message.sentAt) > MAX_MESSAGE_CLOCK_SKEW_MS) {
          throw new Error('Realtime message timestamp is outside the allowed window');
        }
      } catch (error) {
        log.warn({ err: error }, 'Realtime client sent an invalid frame');
        socket.close(4400, 'Invalid realtime protocol frame');
        return;
      }
      lastSeenAt = Date.now();

      if (!authenticated) {
        if (message.kind !== 'realtime.hello') {
          socket.close(4401, 'First realtime message must be hello');
          return;
        }
        const tunnelIngress = isTunnelUpgrade(request);
        let claim: RealtimeTicketClaim | undefined;
        let authMode: 'ticket' | 'direct' = 'ticket';
        if (message.payload.ticket) {
          // Browser WebSocket cannot set upgrade headers; verify the same proof in hello.
          const pendingClaim = this.tickets.peek(message.payload.ticket);
          const tunnelBrowser = pendingClaim?.principalId.startsWith(TUNNEL_BROWSER_PREFIX);
          if (!pendingClaim || (tunnelBrowser && !verifyTunnelBrowserUpgrade(request, pendingClaim.principalId))
            || (tunnelIngress && !tunnelBrowser && (!pendingClaim.deviceId || pendingClaim.scopes.includes('gateway.admin')))
            || (pendingClaim.deviceId && !verifyDeviceConnectionProof(pendingClaim.deviceId, message.payload.ticket,
              new URL(request.url!, 'http://localhost').pathname + new URL(request.url!, 'http://localhost').search,
              typeof request.headers['x-xopc-proof'] === 'string' ? request.headers['x-xopc-proof'] : message.payload.connectionProof, tunnelIngress))) {
            socket.close(4401, 'Realtime authentication failed');
            return;
          }
          claim = this.tickets.consume(
            message.payload.ticket,
            message.payload.clientId,
            message.payload.clientKind,
          );
        } else {
          if (!message.payload.capabilities?.includes(REALTIME_DIRECT_AUTH_CAPABILITY)) {
            socket.close(4401, 'Realtime ticket or direct-auth capability required');
            return;
          }
          authMode = 'direct';
          claim = this.authenticateDirectUpgrade(
            request,
            message.payload.clientId,
            message.payload.clientKind,
            message.payload.connectionProof,
          );
        }
        if (!claim || !this.isPrincipalActive(claim.principalId)) {
          socket.close(4401, 'Realtime authentication failed');
          return;
        }
        authenticated = true;
        principalId = claim.principalId;
        executionPrincipalId = claim.executionPrincipalId ?? principalId;
        clientKind = claim.clientKind;
        deviceId = claim.deviceId;
        grantedScopes = claim.scopes;
        const principalSockets = this.socketsByPrincipal.get(principalId) ?? new Set<WebSocket>();
        principalSockets.add(socket);
        this.socketsByPrincipal.set(principalId, principalSockets);
        connectionId = crypto.randomUUID();
        const endpointPrincipalId = message.payload.endpoint?.kind === 'desktop' ? message.payload.endpoint.principalId : undefined;
        const device = claim.deviceId ? getDevice(claim.deviceId)
          : endpointPrincipalId && /^[0-9a-f-]{36}$/.test(endpointPrincipalId) ? getDevice(endpointPrincipalId) : undefined;
        if (device?.platform === 'desktop') {
          try {
            if (claim.deviceId !== device.id || !isDesktopClientKind(claim.clientKind) || !message.payload.endpoint) throw new Error('DESKTOP_OBSERVATION_DENIED');
            if (message.payload.endpoint.execution) {
              if (!claim.scopes.includes('desktop.execute')) throw new Error('DESKTOP_EXECUTION_DENIED');
              executionAuthority = assertDesktopExecutionHello(device, message.payload.endpoint, getEndpointPrincipal(device.id)?.publicKey,
                getOrCreateGatewayIdentity().id, claim.clientId, message.payload.capabilities ?? []);
            } else assertDesktopObservationHello(device, message.payload.endpoint, getEndpointPrincipal(device.id)?.publicKey);
            desktopBinding = { gatewayId: getOrCreateGatewayIdentity().id, deviceId: device.id, clientId: claim.clientId,
              connectionInstanceId: message.payload.endpoint.connectionInstanceId };
            const frames = message.payload.endpoint.deviceFrames;
            if (frames) {
              if (!message.payload.capabilities?.includes('desktop.device-frames.v1')
                || (executionAuthority?.authorizationRevision ?? getDesktopStateObservation(device.id)?.revision) !== frames.authorizationRevision) throw new Error('DESKTOP_DEVICE_FRAME_INVALID');
              desktopDeviceFrames = { authorizationRevision: frames.authorizationRevision,
                verifier: new DesktopDeviceFrameVerifier({ ...desktopBinding, authorizationRevision: frames.authorizationRevision },
                  crypto.createPublicKey({ key: device.publicKeyJwk, format: 'jwk' }).export({ type: 'spki', format: 'pem' }).toString()) };
            }
          } catch { socket.close(4401, 'Desktop observation is not authorized'); return; }
        }
        if (message.payload.endpoint?.execution && !executionAuthority || message.payload.endpoint?.deviceFrames && !desktopDeviceFrames) {
          socket.close(4401, 'Device frame proof requires an independently authenticated desktop'); return;
        }
        let endpointReady: { endpointId: string; turnToken: string } | undefined;
        if (message.payload.endpoint) {
          if (!message.payload.capabilities?.includes(ENDPOINT_V3_CAPABILITY)) {
            sendError('CLIENT_UPDATE_REQUIRED', 'Device Endpoint protocol v3 is required');
            socket.close(4400, 'CLIENT_UPDATE_REQUIRED'); return;
          }
          const endpointKindMatches = (message.payload.clientKind === 'web' && message.payload.endpoint.kind === 'web')
            || (isDesktopClientKind(message.payload.clientKind) && message.payload.endpoint.kind === 'desktop')
            || (isMobileClientKind(message.payload.clientKind) && message.payload.endpoint.kind === 'mobile')
            || (message.payload.clientKind === 'browser_extension'
              && message.payload.endpoint.kind === 'browser')
            || (message.payload.clientKind === 'bridge'
              && (message.payload.endpoint.kind === 'bridge'
                || (message.payload.endpoint.kind === 'sandbox'
                  && (!device || (device.platform === 'bridge' && device.id === message.payload.endpoint.principalId)))));
          if (!this.endpointTools || !endpointKindMatches) {
            socket.close(4401, 'Realtime endpoint identity is invalid');
            return;
          }
          const transport: EndpointTransport = {
            get readyState() {
              return socket.readyState;
            },
            send: (data) => {
              const frame = serverMessage('endpoint.message', JSON.parse(data));
              if (desktopBinding && !desktopReady) {
                if (pendingDesktopFrames.length >= 32) { socket.close(4413, 'Desktop startup message limit'); return; }
                pendingDesktopFrames.push(frame); return;
              }
              writer.enqueue(scopedFrame(frame), 'critical');
            },
            close: (code, reason) => socket.close(code, reason),
          };
          try {
            const registration = this.endpointTools.connect(
              message.payload.endpoint,
              connectionId,
              transport,
              executionAuthority,
              isMobileClientKind(claim.clientKind) && Boolean(device && device.id === message.payload.endpoint.principalId)
                && hasGatewayScope(claim.scopes, 'sessions.write')
                && message.payload.capabilities.includes(MOBILE_MCP_SETUP_CARD_CAPABILITY),
              isMobileClientKind(claim.clientKind)
                && message.payload.capabilities.includes(BACKGROUND_TOOLS_CAPABILITY),
              isDirectLoopbackUpgradeRequest(request),
            );
            endpointId = message.payload.endpoint.endpointId;
            canReportEnvironment = hasGatewayScope(claim.scopes, 'device.self')
              && (claim.principalKind === 'owner' || (claim.principalKind === 'device'
                && claim.deviceId === message.payload.endpoint.principalId));
            this.setupAuthorities.delete(endpointId);
            if (hasGatewayScope(claim.scopes, 'gateway.admin')) this.setupAuthorities.set(endpointId, { connectionId, principalId: claim.principalId, connected: () => socket.readyState === 1 });
            endpointReady = { endpointId, turnToken: registration.turnToken };
          } catch (error) {
            if (error instanceof EndpointToolPolicyError) {
              log.warn({ err: error, principalId: message.payload.endpoint.principalId }, 'Realtime endpoint contract is incompatible');
              socket.close(4409, 'GATEWAY_PROTOCOL_INCOMPATIBLE');
              return;
            }
            log.warn({ err: error, principalId: message.payload.endpoint.principalId }, 'Realtime endpoint authentication failed');
            socket.close(4401, 'Realtime endpoint authentication failed');
            return;
          }
        }
        clearTimeout(helloTimer);
        releaseBudget();
        const negotiatedCapabilities = message.payload.capabilities
          ? [...new Set(message.payload.capabilities.filter(capability =>
            (REALTIME_CAPABILITIES as readonly string[]).includes(capability)))]
          : undefined;
        backgroundKeepaliveNegotiated = Boolean(negotiatedCapabilities?.includes(BACKGROUND_KEEPALIVE_CAPABILITY));
        connectionAvailability = message.payload.endpoint?.availability ?? 'foreground';
        if (message.payload.environment && canReportEnvironment && endpointId && connectionId && this.endpointTools && !desktopDeviceFrames) {
          try {
            this.endpointTools.contexts.applyEnvironment(endpointId, connectionId, message.payload.environment, message.sentAt);
          } catch (error) {
            if (!(error instanceof EndpointContextError)) throw error;
          }
        }
        let catalogRequired: boolean | undefined;
        let cachedCatalogToReplay: Extract<ClientEndpointMessage, { type: 'provider.catalog.replace' }> | undefined;
        if (negotiatedCapabilities?.includes(REALTIME_CATALOG_HASH_CAPABILITY) && message.payload.providerCatalogHash && endpointId && principalId) {
          pendingCatalogHash = message.payload.providerCatalogHash;
          const cached = this.endpointCatalogCache.get(endpointId);
          if (cached && cached.principalId === principalId && cached.hash === message.payload.providerCatalogHash) {
            catalogRequired = false;
            cachedCatalogToReplay = cached.message;
          } else {
            catalogRequired = true;
          }
        }
        writer.enqueue(scopedFrame(serverMessage('realtime.ready', {
          connectionId,
          heartbeatIntervalMs: REALTIME_HEARTBEAT_INTERVAL_MS,
          heartbeatTimeoutMs: REALTIME_HEARTBEAT_TIMEOUT_MS,
          serverTime: Date.now(),
          authMode,
          ...(catalogRequired !== undefined ? { catalogRequired } : {}),
          ...(backgroundKeepaliveNegotiated ? { backgroundHeartbeatTimeoutMs: REALTIME_BACKGROUND_HEARTBEAT_TIMEOUT_MS } : {}),
          ...(message.payload.capabilities ? { negotiatedCapabilities } : {}),
          ...(endpointReady ? { endpoint: endpointReady } : {}),
        })), 'critical');
        if (cachedCatalogToReplay && endpointId && connectionId && this.endpointTools && !desktopDeviceFrames) {
          try {
            this.endpointTools.handleMessage(endpointId, connectionId, {
              ...cachedCatalogToReplay,
              sentAt: Date.now(),
            });
          } catch (error) {
            log.warn({ err: error, endpointId, connectionId }, 'Cached provider catalog replay failed');
            this.endpointCatalogCache.delete(endpointId);
          }
        }
        const previewCapable = Boolean(
          negotiatedCapabilities?.includes(BROWSER_PREVIEW_CAPABILITY)
          || negotiatedCapabilities?.includes(BROWSER_MANAGED_LIVE_CAPABILITY),
        );
        if ((this.browserPreviews || this.managedBrowserLive) && previewCapable && !desktopBinding) {
          const previewSource = claim.clientKind === 'browser_extension' && device?.platform === 'chrome'
            && endpointId && this.endpointTools?.registry.get(endpointId)?.principalId === device.id ? endpointId : undefined;
          const mobilePlatformAllowed = device?.platform === 'android'
            || device?.platform === 'ios'
            || device?.platform === 'harmonyos';
          // The Web UI can register its local tools on the same owner-authenticated socket.
          const previewViewer = ((!device && (claim.clientKind === 'web' || isDesktopClientKind(claim.clientKind)))
            || isMobileClientKind(claim.clientKind) && mobilePlatformAllowed
              && (!endpointId || this.endpointTools?.registry.get(endpointId)?.principalId === device.id))
            && hasGatewayScope(claim.scopes, 'sessions.read') && hasGatewayScope(claim.scopes, 'agents.run');
          if (previewSource || previewViewer) {
            const activeConnection = connectionId;
            const viewerName = device?.displayName || (isMobileClientKind(claim.clientKind) ? 'Mobile' : 'xopc');
            const isPeerActive = () => {
              const current = device && getDevice(device.id);
              return socket.readyState === 1 && this.isPrincipalActive(claim.principalId)
                && (!device || Boolean(current && current.revokedAt === undefined
                  && (!claim.accessSessionId || isDeviceAccessSessionActive(device.id, claim.accessSessionId))));
            };
            const sendPreview = (payload: Parameters<NonNullable<typeof previewPeer>['send']>[0]) => {
              if (socket.readyState === 1) writer.enqueue(serverMessage('browser.preview', payload), 'critical');
            };
            previewPeer = {
              principalId: claim.principalId,
              ...(previewSource ? { source: { endpointId: previewSource,
                isCurrent: () => Boolean(this.endpointTools?.registry.isCurrentConnection(previewSource, activeConnection)) } } : {}),
              ...(previewViewer ? { viewer: viewerName } : {}),
              isActive: isPeerActive,
              send: sendPreview,
            };
            if (previewViewer) {
              managedViewerFactory = (clientId?: string): ManagedWebRtcViewerPeer => ({
                peerId: activeConnection,
                actor: {
                  actorKey: `${claim.principalId}:${clientId || claim.clientId}`,
                  principalId: claim.principalId,
                  deviceId: claim.deviceId,
                  deviceName: viewerName,
                },
                isActive: isPeerActive,
                send: sendPreview,
              });
            }
            if (this.browserPreviews) {
              unregisterPreview = this.browserPreviews.register(previewPeer);
            }
          }
        }
        desktopReady = true;
        for (const frame of pendingDesktopFrames.splice(0)) writer.enqueue(scopedFrame(frame), 'critical');
        subscribe(message.payload.subscriptions);
        log.info(
          {
            connectionId,
            principalId,
            clientId: claim.clientId,
            clientKind: claim.clientKind,
            ...(claim.clientVersion ? { clientVersion: claim.clientVersion } : {}),
            ...(claim.clientBuild ? { clientBuild: claim.clientBuild } : {}),
            ...(claim.clientPlatform ? { clientPlatform: claim.clientPlatform } : {}),
          },
          'Realtime client connected',
        );
        return;
      }

      if (message.kind === 'realtime.hello') {
        socket.close(4400, 'Realtime hello may only be sent once');
      } else if (message.kind === 'realtime.subscribe') {
        subscribe(message.payload.subscriptions);
      } else if (message.kind === 'realtime.unsubscribe') {
        for (const topic of message.payload.topics) {
          subscriptions.get(topic)?.unsubscribe();
          writer.dropQueuedTopic(topic);
          subscriptions.delete(topic);
          toolOutputSequences.delete(topic);
        }
      } else if (!executionActive()) {
        socket.close(4401, 'Desktop execution authorization expired');
      } else if (message.kind === 'realtime.ping') {
        if (message.payload.availability) {
          connectionAvailability = message.payload.availability;
          if (endpointId && connectionId) {
            this.endpointTools?.registry.heartbeat(
              endpointId, connectionId, message.payload.availability, Date.now(), message.payload.contextAvailability,
            );
          }
        }
        let environmentSequence: number | undefined;
        if (message.payload.environment && message.payload.availability && canReportEnvironment
          && endpointId && connectionId && this.endpointTools && !desktopDeviceFrames && principalId && this.isPrincipalActive(principalId)) {
          try {
            environmentSequence = this.endpointTools.contexts.applyEnvironment(
              endpointId, connectionId, message.payload.environment, message.sentAt,
            );
          } catch (error) {
            // Invalid settings must not break transport liveness or be acknowledged.
            if (!(error instanceof EndpointContextError)) throw error;
          }
        }
        writer.enqueue(serverMessage('realtime.pong', { environmentSequence }), 'critical');
      } else if (message.kind === 'realtime.command') {
        if (Date.now() - commandWindowAt >= 1000) { commandWindowAt = Date.now(); commandMessages = 0; }
        if (++commandMessages > 30) {
          writer.enqueue(serverMessage('realtime.command.ack', {
            commandId: message.payload.commandId,
            ok: false,
            code: 'RATE_LIMITED',
            message: 'Realtime command rate limit exceeded',
          }), 'critical');
          return;
        }
        if (!isCommandAuthorized(message.payload.command, grantedScopes)) {
          writer.enqueue(serverMessage('realtime.command.ack', {
            commandId: message.payload.commandId,
            ok: false,
            code: 'FORBIDDEN',
            message: `Missing scope for command ${message.payload.command}`,
          }), 'critical');
          return;
        }
        if (!this.commandHandler || !connectionId || !principalId || !executionPrincipalId) {
          writer.enqueue(serverMessage('realtime.command.ack', {
            commandId: message.payload.commandId,
            ok: false,
            code: 'COMMAND_UNSUPPORTED',
            message: 'Realtime command handler is not available',
          }), 'critical');
          return;
        }
        const ctx: RealtimeCommandContext = {
          connectionId,
          principalId,
          executionPrincipalId,
          ...(deviceId ? { deviceId } : {}),
          ...(endpointId ? { endpointId } : {}),
          clientKind,
          scopes: grantedScopes,
        };
        const commandInput = message.payload;
        void this.commandHandler(ctx, commandInput).then((ack) => {
          if (socket.readyState !== 1) return;
          writer.enqueue(serverMessage('realtime.command.ack', {
            commandId: commandInput.commandId,
            ok: ack.ok,
            ...(ack.code ? { code: ack.code } : {}),
            ...(ack.message ? { message: ack.message } : {}),
            ...(ack.result !== undefined ? { result: ack.result } : {}),
          }), 'critical');
        }).catch((error: unknown) => {
          if (socket.readyState !== 1) return;
          const errorMessage = error instanceof Error ? error.message : String(error);
          writer.enqueue(serverMessage('realtime.command.ack', {
            commandId: commandInput.commandId,
            ok: false,
            code: 'COMMAND_FAILED',
            message: errorMessage.slice(0, 500),
          }), 'critical');
        });
      } else if (message.kind === 'browser.preview') {
        if (Date.now() - previewWindowAt >= 1000) { previewWindowAt = Date.now(); previewMessages = 0; }
        if (++previewMessages > 100) { socket.close(4408, 'Browser preview signaling rate exceeded'); return; }
        const payload = message.payload;
        if (payload.type === 'view' && managedViewerFactory && this.managedBrowserLive) {
          const preferManaged = payload.mode === 'managed'
            || (!payload.mode && this.managedBrowserLive.available(payload.conversationId));
          if (preferManaged) {
            void this.managedBrowserLive.openWebRtcViewer(
              payload.conversationId,
              payload.requestId,
              managedViewerFactory(payload.clientId),
            );
            return;
          }
        }
        if (payload.type !== 'view' && connectionId && this.managedBrowserLive?.hasWebRtcRequest(payload.requestId)) {
          if (payload.type === 'signal') {
            void this.managedBrowserLive.handleWebRtcSignal(payload.requestId, connectionId, payload.signal);
          } else if (payload.type === 'renew') {
            this.managedBrowserLive.renewWebRtcViewer(payload.requestId, connectionId);
          } else if (payload.type === 'quality') {
            this.managedBrowserLive.setWebRtcQuality(payload.requestId, connectionId, payload.quality);
          } else if (payload.type === 'close') {
            this.managedBrowserLive.closeWebRtcViewer(payload.requestId, connectionId);
          }
          return;
        }
        if (!previewPeer || !this.browserPreviews) {
          if (payload.type === 'view') writer.enqueue(scopedFrame(serverMessage('browser.preview', {
            type: 'closed', requestId: payload.requestId, reason: 'unavailable',
          })), 'critical');
          return;
        }
        this.browserPreviews.receive(previewPeer, payload);
      } else if (!endpointId || !connectionId || !this.endpointTools) {
        sendError('ENDPOINT_NOT_REGISTERED', 'Endpoint messages require an endpoint identity');
      } else {
        try {
          if (desktopDeviceFrames) {
            const device = desktopBinding && getDevice(desktopBinding.deviceId);
            if (message.kind !== 'desktop.endpoint.message' || !device || device.revokedAt !== undefined
              || !executionActive() || (executionAuthority?.authorizationRevision ?? getDesktopStateObservation(device.id)?.revision) !== desktopDeviceFrames.authorizationRevision) throw new Error('DESKTOP_DEVICE_FRAME_INVALID');
            const verified = desktopDeviceFrames.verifier.verify(JSON.stringify(message.payload));
            this.endpointTools.handleMessage(endpointId, connectionId, verified);
          } else {
            if (message.kind !== 'endpoint.message') throw new Error('DESKTOP_DEVICE_FRAME_NOT_NEGOTIATED');
            this.endpointTools.handleMessage(endpointId, connectionId, message.payload);
            if (
              message.payload.type === 'provider.catalog.replace'
              && pendingCatalogHash
              && principalId
              && this.endpointTools.providers.isLiveForConnection(endpointId, connectionId, message.payload.payload.revision)
            ) {
              if (!this.endpointCatalogCache.has(endpointId) && this.endpointCatalogCache.size >= 512) {
                const oldestKey = this.endpointCatalogCache.keys().next().value;
                if (oldestKey !== undefined) this.endpointCatalogCache.delete(oldestKey);
              }
              this.endpointCatalogCache.set(endpointId, {
                principalId,
                hash: pendingCatalogHash,
                message: message.payload,
              });
            }
          }
        } catch (error) {
          log.warn({ err: error, endpointId, connectionId }, 'Realtime endpoint message failed');
          socket.close(4400, 'Invalid endpoint message');
        }
      }
    }));

    socket.on('close', (code, reasonBuffer) => {
      clearTimeout(helloTimer);
      clearInterval(heartbeatTimer);
      releaseBudget();
      writer.close();
      unregisterPreview?.();
      if (connectionId) this.managedBrowserLive?.closeWebRtcPeer(connectionId);
      for (const handle of subscriptions.values()) handle.unsubscribe();
      subscriptions.clear();
      toolOutputSequences.clear();
      if (endpointId && this.setupAuthorities.get(endpointId)?.connectionId === connectionId) this.setupAuthorities.delete(endpointId);
      guardConnection('endpoint_remove', () => {
        if (endpointId && connectionId) this.endpointTools?.remove(endpointId, connectionId);
      });
      if (principalId) {
        const principalSockets = this.socketsByPrincipal.get(principalId);
        principalSockets?.delete(socket);
        if (principalSockets?.size === 0) this.socketsByPrincipal.delete(principalId);
      }
      if (connectionId) {
        const reason = reasonBuffer.toString();
        log.info(
          { connectionId, code, ...(reason ? { reason } : {}) },
          `Realtime client disconnected (${code}${reason ? `: ${reason}` : ''})`,
        );
      }
    });
  }

  private rawDataToText(data: RawData): string {
    if (typeof data === 'string') return data;
    if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
    if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
    return data.toString('utf8');
  }
}
