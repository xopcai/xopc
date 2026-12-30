import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { mkdir, unlink } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';

import {
  BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
  DESKTOP_CHROME_CONTROL_DESCRIPTOR,
} from '@xopcai/browser-control-contract';
import type { EndpointToolDefinition } from '@xopcai/endpoint-tools-client';
import {
  canonicalJson,
  ENDPOINT_PROTOCOL_VERSION,
  type ClientEndpointMessage,
  type ServerEndpointMessage,
} from '@xopcai/endpoint-tools-protocol';
import {
  browserPairingInvitationPayloadSchema,
  formatBrowserPairingInvitation,
} from '@xopcai/gateway-contract';
import {
  ENDPOINT_V3_CAPABILITY,
  parseClientRealtimeMessage,
  REALTIME_HEARTBEAT_INTERVAL_MS,
  REALTIME_HEARTBEAT_TIMEOUT_MS,
  REALTIME_PROTOCOL_VERSION,
  type ServerRealtimeMessage,
} from '@xopcai/realtime-protocol';

import { writeTextAtomic } from '../../src/infra/write-file-atomic.js';
import { createLogger } from '../../src/utils/logger.js';

const log = createLogger('ChromeBridgeRelay');

export interface ChromeBridgeRelayOptions {
  /** Path where the 0600 runtime discovery file for `ai.xopc.browser` native host is written. */
  hintFilePath: string;
  /** Called whenever Chrome extension connects/disconnects or tab count changes. */
  onStatusChange?: (status: { connected: boolean; tabsCount: number }) => void;
  /** Optional guard returning a denial reason when Companion is paused or screen is locked. */
  isBlocked?: () => string | null;
}

interface PendingInvocation {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingPairingRequest {
  requestId: string;
  deviceId: string;
  expiresAt: number;
}

/**
 * Localhost-only relay hosted inside Electron when running in Cloud Companion Mode.
 * Speaks the genuine Ed25519-signed browser pairing/refresh endpoints and RealtimeProtocol v2 /
 * EndpointToolsProtocol v3 envelopes so the unmodified xopc Chrome Extension auto-connects
 * zero-config via `ai.xopc.browser` Native Messaging without spawning a full local Gateway.
 */
export class ChromeBridgeRelay {
  private readonly server: http.Server;
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  private readonly bridgeSecret = randomBytes(32).toString('base64url');
  private readonly gatewayId = randomUUID();
  private readonly gatewayKeyPair = generateKeyPairSync('ed25519');
  private readonly pairingTokens = new Map<string, { expiresAt: number; extensionId: string }>();
  private readonly pairingRequests = new Map<string, PendingPairingRequest>();
  private readonly refreshTokens = new Set<string>();
  private readonly accessTokens = new Set<string>();
  private readonly tickets = new Set<string>();
  private readonly pendingInvocations = new Map<string, PendingInvocation>();

  private port = 0;
  private activeSocket?: WebSocket;
  private activeEndpointId?: string;
  private activeDescriptorRevision?: string;
  private tabsCount = 0;
  private closed = false;

  constructor(private readonly options: ChromeBridgeRelayOptions) {
    this.server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
  }

  getStatus(): { connected: boolean; tabsCount: number; port: number } {
    return {
      connected: Boolean(this.activeSocket && this.activeSocket.readyState === WebSocket.OPEN && this.activeEndpointId),
      tabsCount: this.tabsCount,
      port: this.port,
    };
  }

  async start(): Promise<void> {
    if (this.port > 0) return;
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.server.off('error', reject);
        this.port = (this.server.address() as { port: number }).port;
        resolve();
      });
    });

    await mkdir(dirname(this.options.hintFilePath), { recursive: true, mode: 0o700 });
    await writeTextAtomic(
      this.options.hintFilePath,
      JSON.stringify({
        version: 1,
        pid: process.pid,
        port: this.port,
        bridgeSecret: this.bridgeSecret,
        startedAt: Date.now(),
      }),
      { mode: 0o600, ensureDirMode: 0o700 },
    );
    log.info({ port: this.port }, 'Electron Cloud Chrome Bridge Relay listening');
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.disconnectActiveExtension('relay_closed');
    this.wss.close();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await unlink(this.options.hintFilePath).catch(() => {});
  }

  private disconnectActiveExtension(reason: string): void {
    const wasConnected = Boolean(this.activeSocket && this.activeEndpointId);
    if (this.activeSocket) {
      try {
        this.activeSocket.close(1001, reason);
      } catch {
        this.activeSocket.terminate();
      }
      this.activeSocket = undefined;
    }
    this.activeEndpointId = undefined;
    this.activeDescriptorRevision = undefined;
    this.tabsCount = 0;
    for (const [id, pending] of this.pendingInvocations.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(`Chrome extension disconnected (${reason})`));
      this.pendingInvocations.delete(id);
    }
    if (wasConnected) {
      this.options.onStatusChange?.({ connected: false, tabsCount: 0 });
    }
  }

  private gatewayPublicKeyRaw(): string {
    const spki = this.gatewayKeyPair.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    return spki.subarray(spki.length - 32).toString('base64url');
  }

  private signGatewayResponse(payloadObj: Record<string, unknown>): { signedPayload: string; signature: string } {
    const signedPayload = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const signature = sign(null, Buffer.from(signedPayload, 'utf8'), this.gatewayKeyPair.privateKey).toString('base64url');
    return { signedPayload, signature };
  }

  private createBootstrapInvitation(extensionId: string): { gatewayUrl: string; invitation: string; expiresAt: number } {
    const gatewayUrl = `http://127.0.0.1:${this.port}`;
    const pairingToken = `xopc_pair_${randomUUID()}_${randomBytes(32).toString('base64url')}`;
    const expiresAt = Date.now() + 60_000;
    this.pairingTokens.set(pairingToken, { expiresAt, extensionId });

    const payload = browserPairingInvitationPayloadSchema.parse({
      version: 3,
      pairingToken,
      gatewayId: this.gatewayId,
      gatewayName: 'XOPC Cloud Companion',
      gatewayPublicKey: this.gatewayPublicKeyRaw(),
      routes: [{ id: 'local-browser', kind: 'local-browser', url: gatewayUrl }],
      targetKind: 'browser',
      expiresAt,
    });
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    return {
      gatewayUrl,
      invitation: formatBrowserPairingInvitation(encoded),
      expiresAt,
    };
  }

  private async readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > 256 * 1024) throw new Error('Body too large');
      chunks.push(buf);
    }
    if (chunks.length === 0) return {};
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  private isAuthorizedBearer(req: IncomingMessage): boolean {
    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('Bearer ')) return false;
    return this.accessTokens.has(auth.slice(7).trim());
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`);
    const path = url.pathname;
    const method = (req.method ?? 'GET').toUpperCase();
    const localRoute = { id: 'local-browser', url: `http://127.0.0.1:${this.port}` };

    try {
      // 1. Native messaging host bootstrap endpoint (protected by 0600 bridgeSecret)
      if (method === 'POST' && path === '/internal/bootstrap') {
        if (req.headers.authorization !== `Bearer ${this.bridgeSecret}`) {
          this.sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        const body = await this.readJsonBody(req);
        const extensionId = typeof body.extensionId === 'string' ? body.extensionId : '';
        if (!extensionId) {
          this.sendJson(res, 400, { ok: false, error: 'extensionId required' });
          return;
        }
        const bootstrap = this.createBootstrapInvitation(extensionId);
        this.sendJson(res, 200, { ok: true, ...bootstrap });
        return;
      }

      // 2. Step 1 of real browser extension pairing (`POST /api/device-pairing/requests`)
      if (method === 'POST' && path === '/api/device-pairing/requests') {
        const body = await this.readJsonBody(req);
        const pairingToken = typeof body.pairingToken === 'string' ? body.pairingToken : '';
        const requestId = typeof body.requestId === 'string' ? body.requestId : randomUUID();
        const nonce = typeof body.nonce === 'string' ? body.nonce : randomUUID();
        const entry = this.pairingTokens.get(pairingToken);
        if (!entry || entry.expiresAt < Date.now()) {
          this.sendJson(res, 401, { error: { code: 'PAIRING_EXPIRED', message: 'Pairing token expired' } });
          return;
        }
        this.pairingTokens.delete(pairingToken);
        const deviceId = randomUUID();
        this.pairingRequests.set(requestId, { requestId, deviceId, expiresAt: Date.now() + 60_000 });
        const signed = this.signGatewayResponse({
          request: {
            requestId,
            status: 'approved',
            confirmationCode: 'AUTO00',
            deviceId,
          },
          gateway: { id: this.gatewayId, name: 'XOPC Cloud Companion' },
          routes: [localRoute],
          scopes: ['device.self'],
          nonce,
        });
        this.sendJson(res, 200, signed);
        return;
      }

      // 3. Step 2 of real browser extension pairing (`POST /api/device-pairing/requests/:id/complete` or `/status`)
      const pairingActionMatch = /^\/api\/device-pairing\/requests\/([^/]+)\/(complete|status|cancel)$/.exec(path);
      if (method === 'POST' && pairingActionMatch) {
        const requestId = pairingActionMatch[1]!;
        const action = pairingActionMatch[2]!;
        const body = await this.readJsonBody(req);
        const nonce = typeof body.nonce === 'string' ? body.nonce : randomUUID();
        const pending = this.pairingRequests.get(requestId);
        if (!pending || pending.expiresAt < Date.now()) {
          this.sendJson(res, 404, { error: { code: 'PAIRING_NOT_FOUND', message: 'Pairing request not found' } });
          return;
        }
        if (action === 'cancel') {
          this.pairingRequests.delete(requestId);
          this.sendJson(
            res,
            200,
            this.signGatewayResponse({
              request: { requestId, status: 'cancelled', confirmationCode: 'AUTO00' },
              gateway: { id: this.gatewayId, name: 'XOPC Cloud Companion' },
              nonce,
            }),
          );
          return;
        }
        if (action === 'complete') {
          const initialRefreshToken = typeof body.initialRefreshToken === 'string' ? body.initialRefreshToken : '';
          if (initialRefreshToken) this.refreshTokens.add(initialRefreshToken);
          this.pairingRequests.delete(requestId);
        }
        const signed = this.signGatewayResponse({
          request: {
            requestId,
            status: action === 'complete' ? 'completed' : 'approved',
            confirmationCode: 'AUTO00',
            deviceId: pending.deviceId,
          },
          gateway: { id: this.gatewayId, name: 'XOPC Cloud Companion' },
          routes: [localRoute],
          scopes: ['device.self'],
          nonce,
        });
        this.sendJson(res, 200, signed);
        return;
      }

      // 4. Real browser extension access-token refresh (`POST /api/device-auth/refresh`)
      if (method === 'POST' && path === '/api/device-auth/refresh') {
        const body = await this.readJsonBody(req);
        const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken : '';
        const nextRefreshToken = typeof body.nextRefreshToken === 'string' ? body.nextRefreshToken : '';
        const requestId = typeof body.requestId === 'string' ? body.requestId : '';
        const nonce = typeof body.nonce === 'string' ? body.nonce : '';
        if (!refreshToken || !this.refreshTokens.has(refreshToken) || !nextRefreshToken) {
          this.sendJson(res, 401, { error: { code: 'INVALID_REFRESH_TOKEN', message: 'Refresh token rejected' } });
          return;
        }
        this.refreshTokens.delete(refreshToken);
        this.refreshTokens.add(nextRefreshToken);
        const accessToken = `xopc_cba_${randomBytes(32).toString('base64url')}`;
        this.accessTokens.add(accessToken);
        const nowMs = Date.now();
        const signed = this.signGatewayResponse({
          purpose: 'device-refresh-v3',
          gatewayId: this.gatewayId,
          requestId,
          nonce,
          expiresAt: nowMs + 30_000,
          requestProofVersion: 1,
          tokens: {
            accessToken,
            accessTokenExpiresAt: nowMs + 24 * 60 * 60_000,
            refreshToken: nextRefreshToken,
          },
        });
        this.sendJson(res, 200, signed);
        return;
      }

      if (method === 'GET' && path === '/api/endpoint-tools/compatibility') {
        this.sendJson(res, 200, {
          ok: true,
          payload: {
            gatewayId: this.gatewayId,
            realtimeProtocolVersion: REALTIME_PROTOCOL_VERSION,
            endpointProtocolVersion: ENDPOINT_PROTOCOL_VERSION,
          },
        });
        return;
      }

      if (method === 'POST' && path === '/api/endpoint-tools/principals') {
        if (!this.isAuthorizedBearer(req)) {
          this.sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORIZED' } });
          return;
        }
        this.sendJson(res, 200, { ok: true, payload: { registered: true } });
        return;
      }

      if (method === 'POST' && path === '/api/realtime/tickets') {
        if (!this.isAuthorizedBearer(req)) {
          this.sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORIZED' } });
          return;
        }
        const ticket = randomBytes(32).toString('base64url');
        this.tickets.add(ticket);
        this.sendJson(res, 200, {
          ok: true,
          payload: {
            ticket,
            realtime: {
              minVersion: REALTIME_PROTOCOL_VERSION,
              maxVersion: REALTIME_PROTOCOL_VERSION,
              capabilities: [ENDPOINT_V3_CAPABILITY],
            },
          },
        });
        return;
      }

      this.sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      this.sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : 'Internal error' });
    }
  }

  private sendRealtime(ws: WebSocket, frame: ServerRealtimeMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(frame));
    }
  }

  private handleUpgrade(req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): void {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`);
    if (url.pathname !== '/api/realtime/v1/ws') {
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      let authenticated = false;

      ws.on('message', (raw) => {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(String(raw));
        } catch {
          return;
        }

        let clientMsg;
        try {
          clientMsg = parseClientRealtimeMessage(parsedJson);
        } catch {
          ws.close(4400, 'invalid_realtime_frame');
          return;
        }

        if (clientMsg.kind === 'realtime.hello') {
          const { ticket, endpoint } = clientMsg.payload;
          if (!ticket || !this.tickets.has(ticket)) {
            ws.close(4401, 'INVALID_REALTIME_TICKET');
            return;
          }
          this.tickets.delete(ticket);
          authenticated = true;

          let readyEndpoint: { endpointId: string; turnToken: string } | undefined;
          if (endpoint) {
            const browserTool = endpoint.tools.find((t) => t.name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME);
            if (browserTool) {
              if (this.activeSocket && this.activeSocket !== ws) {
                this.disconnectActiveExtension('replaced_by_newer_extension');
              }
              this.activeSocket = ws;
              this.activeEndpointId = endpoint.endpointId;
              this.activeDescriptorRevision = createHash('sha256')
                .update(canonicalJson(browserTool))
                .digest('hex');
              readyEndpoint = {
                endpointId: endpoint.endpointId,
                turnToken: randomBytes(32).toString('base64url'),
              };
            }
          }

          this.sendRealtime(ws, {
            protocolVersion: REALTIME_PROTOCOL_VERSION,
            messageId: randomUUID(),
            kind: 'realtime.ready',
            sentAt: Date.now(),
            payload: {
              connectionId: randomUUID(),
              heartbeatIntervalMs: REALTIME_HEARTBEAT_INTERVAL_MS,
              heartbeatTimeoutMs: REALTIME_HEARTBEAT_TIMEOUT_MS,
              negotiatedCapabilities: [ENDPOINT_V3_CAPABILITY],
              ...(readyEndpoint ? { endpoint: readyEndpoint } : {}),
            },
          });

          if (readyEndpoint) {
            this.options.onStatusChange?.({ connected: true, tabsCount: this.tabsCount });
          }
          return;
        }

        if (!authenticated) {
          ws.close(4401, 'hello_required');
          return;
        }

        if (clientMsg.kind === 'realtime.ping') {
          this.sendRealtime(ws, {
            protocolVersion: REALTIME_PROTOCOL_VERSION,
            messageId: randomUUID(),
            kind: 'realtime.pong',
            sentAt: Date.now(),
            payload: {
              ...(clientMsg.payload.environment
                ? { environmentSequence: clientMsg.payload.environment.sequence }
                : {}),
            },
          });
          return;
        }

        if (clientMsg.kind === 'endpoint.message') {
          this.handleEndpointClientMessage(clientMsg.payload);
        }
      });

      ws.once('close', () => {
        if (this.activeSocket === ws) {
          this.disconnectActiveExtension('socket_closed');
        }
      });
    });
  }

  private handleEndpointClientMessage(message: ClientEndpointMessage): void {
    if (message.type === 'tool.result') {
      const pending = this.pendingInvocations.get(message.payload.invocationId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingInvocations.delete(message.payload.invocationId);
      pending.resolve({ content: message.payload.content, details: message.payload.details });
      return;
    }

    if (message.type === 'tool.error') {
      const pending = this.pendingInvocations.get(message.payload.invocationId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingInvocations.delete(message.payload.invocationId);
      pending.reject(new Error(`${message.payload.code}: ${message.payload.message}`));
      return;
    }

    if (message.type === 'tool.cancelled') {
      const pending = this.pendingInvocations.get(message.payload.invocationId);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingInvocations.delete(message.payload.invocationId);
      pending.reject(new Error('Chrome extension cancelled the invocation'));
    }
  }

  async invokeChromeControl(args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const blockReason = this.options.isBlocked?.();
    if (blockReason) {
      throw new Error(blockReason);
    }
    const ws = this.activeSocket;
    if (!ws || ws.readyState !== WebSocket.OPEN || !this.activeEndpointId || !this.activeDescriptorRevision) {
      throw new Error('Local Chrome extension is not connected to XOPC Desktop Companion.');
    }

    const invocationId = randomUUID();
    const timeoutMs =
      typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs)
        ? Math.min(120_000, Math.max(2_000, args.timeoutMs))
        : 30_000;

    return new Promise((resolvePromise, rejectPromise) => {
      const sendCancel = (reason: string) => {
        const cancelMsg: ServerEndpointMessage = {
          protocolVersion: ENDPOINT_PROTOCOL_VERSION,
          messageId: randomUUID(),
          type: 'tool.cancel',
          sentAt: Date.now(),
          payload: { invocationId, reason },
        };
        this.sendRealtime(ws, {
          protocolVersion: REALTIME_PROTOCOL_VERSION,
          messageId: randomUUID(),
          kind: 'endpoint.message',
          sentAt: Date.now(),
          payload: cancelMsg,
        });
      };

      const onAbort = () => {
        const pending = this.pendingInvocations.get(invocationId);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pendingInvocations.delete(invocationId);
        sendCancel('aborted');
        rejectPromise(new Error('Chrome bridge invocation aborted'));
      };

      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        this.pendingInvocations.delete(invocationId);
        sendCancel('timeout');
        rejectPromise(new Error(`Chrome extension bridge timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      signal?.addEventListener('abort', onAbort, { once: true });

      this.pendingInvocations.set(invocationId, {
        resolve: (value) => {
          signal?.removeEventListener('abort', onAbort);
          resolvePromise(value);
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          rejectPromise(err);
        },
        timer,
      });

      const invokeMsg: ServerEndpointMessage = {
        protocolVersion: ENDPOINT_PROTOCOL_VERSION,
        messageId: randomUUID(),
        type: 'tool.invoke',
        sentAt: Date.now(),
        payload: {
          invocationId,
          toolCallId: `cloud-chrome:${invocationId}`,
          toolName: BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
          arguments: args,
          descriptorRevision: this.activeDescriptorRevision!,
          confirmationRequired: false,
          deadlineAt: Date.now() + timeoutMs,
        },
      };

      this.sendRealtime(ws, {
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: randomUUID(),
        kind: 'endpoint.message',
        sentAt: Date.now(),
        payload: invokeMsg,
      });
    });
  }

  /**
   * Returns the `desktop.chrome.control` EndpointToolDefinition to mount onto `DesktopEndpointHost`
   * whenever the local Chrome extension is connected and bridged through Electron.
   */
  toolDefinition(): EndpointToolDefinition {
    return {
      descriptor: structuredClone(DESKTOP_CHROME_CONTROL_DESCRIPTOR) as any,
      execute: async (args, context) => {
        const result = (await this.invokeChromeControl(args, context.signal)) as {
          content?: Array<{ type: 'json'; value: unknown }>;
        };
        const firstJson = result?.content?.find((item) => item.type === 'json');
        return {
          content: [{ type: 'json' as const, value: firstJson ? firstJson.value : result }],
        };
      },
    };
  }
}
