import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import {
  REALTIME_PROTOCOL_VERSION,
  parseServerRealtimeMessage,
  type ClientRealtimeMessage,
  type RealtimeCapability,
  type RealtimeClientKind,
  type RealtimeSubscription,
  type ServerRealtimeMessage,
} from '@xopcai/realtime-protocol';
import {
  RealtimeClient,
  RealtimeConnectionError,
  type RealtimeClientOptions,
  type RealtimeTicket,
  type RealtimeWebSocket,
} from '../../../packages/realtime-client/src/index.ts';
import type { WebSocket as WsWebSocketType } from 'ws';

const { WebSocket } = createRequire(import.meta.url)('ws') as typeof import('ws');

export interface IssueTicketInput {
  readonly clientId?: string;
  readonly clientKind?: RealtimeClientKind;
  readonly protocolVersion?: number;
}

export async function issueRealtimeTicket(
  baseUrl: string,
  token: string,
  input: IssueTicketInput = {},
  signal?: AbortSignal,
): Promise<RealtimeTicket> {
  const kind = input.clientKind ?? 'web';
  const platform = kind === 'ios' || kind === 'android' || kind === 'web'
    ? kind
    : kind === 'harmony'
      ? 'harmonyos'
      : kind === 'browser_extension'
        ? 'chrome'
        : 'darwin';
  const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/realtime/tickets`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Xopc-Client-Kind': kind,
      'X-Xopc-Client-Version': '1.0.0',
      'X-Xopc-Client-Platform': platform,
    },
    body: JSON.stringify({
      clientId: input.clientId ?? `e2e-client-${crypto.randomUUID()}`,
      protocolVersion: input.protocolVersion ?? REALTIME_PROTOCOL_VERSION,
    }),
    signal,
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    const nonRetryable = response.status === 401 || response.status === 403 || response.status === 426;
    throw new RealtimeConnectionError(
      `Ticket request failed with HTTP ${response.status}: ${bodyText}`,
      !nonRetryable,
    );
  }

  const json = (await response.json()) as {
    ok: boolean;
    payload?: RealtimeTicket;
    error?: { code?: string; message?: string };
  };
  if (!json.ok || !json.payload) {
    throw new RealtimeConnectionError(
      `Ticket response missing payload: ${json.error?.message ?? 'unknown error'}`,
      false,
    );
  }
  return json.payload;
}

export interface ConnectRawWsOptions {
  readonly clientId?: string;
  readonly clientKind?: RealtimeClientKind;
  readonly capabilities?: readonly RealtimeCapability[];
  readonly subscriptions?: readonly RealtimeSubscription[];
  readonly perMessageDeflate?: boolean;
  readonly connectTimeoutMs?: number;
  readonly ticket?: string;
  readonly connectionProof?: string;
}

export interface TestWsClient {
  next(timeoutMs?: number): Promise<ServerRealtimeMessage>;
  waitForEvent<T = unknown>(
    predicate: (msg: ServerRealtimeMessage) => boolean,
    timeoutMs?: number,
  ): Promise<ServerRealtimeMessage & { data?: T }>;
  subscribe(subscriptions: readonly RealtimeSubscription[]): void;
  unsubscribe(topics: readonly string[]): void;
  ping(availability?: 'foreground' | 'background'): void;
  frames(): readonly ServerRealtimeMessage[];
  negotiatedExtensions(): string;
  close(code?: number, reason?: string): Promise<{ code: number; reason: string }>;
}

function toWsBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://').replace(/\/+$/, '');
}

function makeClientEnvelope(
  kind: ClientRealtimeMessage['kind'],
  payload: Record<string, unknown>,
): string {
  return JSON.stringify({
    protocolVersion: REALTIME_PROTOCOL_VERSION,
    messageId: crypto.randomUUID(),
    sentAt: Date.now(),
    kind,
    payload,
  });
}

export async function connectRawWs(
  baseUrl: string,
  token: string,
  opts: ConnectRawWsOptions = {},
): Promise<TestWsClient> {
  const clientId = opts.clientId ?? `e2e-raw-${crypto.randomUUID()}`;
  const clientKind = opts.clientKind ?? 'web';
  const ticketPayload = opts.ticket
    ? { ticket: opts.ticket, connectionProof: opts.connectionProof }
    : await issueRealtimeTicket(baseUrl, token, { clientId, clientKind });

  const wsUrl = `${toWsBaseUrl(baseUrl)}/api/realtime/v1/ws`;
  const socket: WsWebSocketType = new WebSocket(wsUrl, {
    perMessageDeflate: opts.perMessageDeflate ?? true,
    ...(ticketPayload.connectionProof ? { headers: { 'x-xopc-proof': ticketPayload.connectionProof } } : {}),
  });

  const receivedFrames: ServerRealtimeMessage[] = [];
  const queue: ServerRealtimeMessage[] = [];
  const waiters: Array<{
    resolve: (msg: ServerRealtimeMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  let closeInfo: { code: number; reason: string } | null = null;
  const closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

  const rejectWaiters = (err: Error): void => {
    while (waiters.length > 0) {
      const w = waiters.shift()!;
      clearTimeout(w.timer);
      w.reject(err);
    }
  };

  socket.on('message', (data) => {
    const rawText = typeof data === 'string'
      ? data
      : Array.isArray(data)
        ? Buffer.concat(data).toString('utf8')
        : data instanceof ArrayBuffer
          ? Buffer.from(data).toString('utf8')
          : data.toString('utf8');
    const parsed = parseServerRealtimeMessage(JSON.parse(rawText) as unknown);
    receivedFrames.push(parsed);
    const waiter = waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(parsed);
    } else {
      queue.push(parsed);
    }
  });

  socket.on('close', (code, reasonBuf) => {
    const info = { code, reason: reasonBuf.toString('utf8') };
    closeInfo = info;
    rejectWaiters(new Error(`WebSocket closed (${info.code}: ${info.reason})`));
    while (closeWaiters.length > 0) {
      closeWaiters.shift()!(info);
    }
  });

  socket.on('error', (err) => {
    rejectWaiters(err instanceof Error ? err : new Error(String(err)));
  });

  const timeoutMs = opts.connectTimeoutMs ?? 5_000;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out opening WS connection to ${wsUrl}`));
    }, timeoutMs);
    socket.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });

  socket.send(
    makeClientEnvelope('realtime.hello', {
      ticket: ticketPayload.ticket,
      clientId,
      clientKind,
      subscriptions: opts.subscriptions ?? [],
      ...(opts.capabilities ? { capabilities: [...opts.capabilities] } : {}),
      ...(ticketPayload.connectionProof ? { connectionProof: ticketPayload.connectionProof } : {}),
    }),
  );

  const client: TestWsClient = {
    next(waitTimeoutMs = 5_000): Promise<ServerRealtimeMessage> {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      if (closeInfo) {
        return Promise.reject(new Error(`WebSocket already closed (${closeInfo.code}: ${closeInfo.reason})`));
      }
      return new Promise<ServerRealtimeMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((item) => item.resolve === resolve);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`Timed out after ${waitTimeoutMs}ms waiting for realtime frame`));
        }, waitTimeoutMs);
        waiters.push({ resolve, reject, timer });
      });
    },

    async waitForEvent<T = unknown>(
      predicate: (msg: ServerRealtimeMessage) => boolean,
      waitTimeoutMs = 5_000,
    ): Promise<ServerRealtimeMessage & { data?: T }> {
      const deadline = Date.now() + waitTimeoutMs;
      while (true) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`Timed out after ${waitTimeoutMs}ms waiting for matching realtime event`);
        }
        const frame = await client.next(remaining);
        if (predicate(frame)) {
          if (frame.kind === 'realtime.event') {
            return Object.assign({}, frame, { data: frame.payload.data as T });
          }
          return frame as ServerRealtimeMessage & { data?: T };
        }
      }
    },

    subscribe(subscriptions: readonly RealtimeSubscription[]): void {
      socket.send(makeClientEnvelope('realtime.subscribe', { subscriptions: [...subscriptions] }));
    },

    unsubscribe(topics: readonly string[]): void {
      socket.send(makeClientEnvelope('realtime.unsubscribe', { topics: [...topics] }));
    },

    ping(availability?: 'foreground' | 'background'): void {
      socket.send(makeClientEnvelope('realtime.ping', availability ? { availability } : {}));
    },

    frames(): readonly ServerRealtimeMessage[] {
      return receivedFrames;
    },

    negotiatedExtensions(): string {
      return socket.extensions ?? '';
    },

    close(code = 1000, reason = 'test done'): Promise<{ code: number; reason: string }> {
      if (closeInfo) return Promise.resolve(closeInfo);
      if (socket.readyState === WebSocket.CLOSED) {
        return Promise.resolve({ code: 1006, reason: '' });
      }
      return new Promise<{ code: number; reason: string }>((resolve) => {
        closeWaiters.push(resolve);
        if (socket.readyState === WebSocket.CONNECTING) {
          socket.terminate();
        } else if (socket.readyState === WebSocket.OPEN) {
          socket.close(code, reason);
        }
      });
    },
  };

  await client.waitForEvent((msg) => msg.kind === 'realtime.ready', timeoutMs);
  return client;
}

export interface CreateRealtimeClientAdapterOptions extends Omit<
  RealtimeClientOptions,
  'getWebSocketUrl' | 'issueTicket' | 'createWebSocket' | 'clientId' | 'clientKind'
> {
  readonly clientId?: string;
  readonly clientKind?: RealtimeClientKind;
  readonly perMessageDeflate?: boolean;
}

export function wrapNodeWebSocketForRealtime(
  url: string,
  perMessageDeflate = true,
): RealtimeWebSocket {
  const socket: WsWebSocketType = new WebSocket(url, { perMessageDeflate });
  const wrapper: RealtimeWebSocket = {
    get readyState(): number {
      return socket.readyState;
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(data: string): void {
      socket.send(data);
    },
    close(code?: number, reason?: string): void {
      if (socket.readyState === WebSocket.CONNECTING) {
        socket.terminate();
        return;
      }
      if (socket.readyState === WebSocket.OPEN) {
        if (code !== undefined) {
          socket.close(code, reason);
        } else {
          socket.close();
        }
      }
    },
  };

  socket.on('open', (event) => {
    wrapper.onopen?.(event);
  });
  socket.on('message', (data) => {
    const text = typeof data === 'string'
      ? data
      : Array.isArray(data)
        ? Buffer.concat(data).toString('utf8')
        : data instanceof ArrayBuffer
          ? Buffer.from(data).toString('utf8')
          : data.toString('utf8');
    wrapper.onmessage?.({ data: text });
  });
  socket.on('error', (err) => {
    wrapper.onerror?.(err);
  });
  socket.on('close', (code, reason) => {
    wrapper.onclose?.({ code, reason: reason.toString('utf8') });
  });

  return wrapper;
}

export function createRealtimeClientAdapter(
  baseUrl: string,
  token: string,
  opts: CreateRealtimeClientAdapterOptions = {},
): RealtimeClient {
  const clientId = opts.clientId ?? `e2e-rc-${crypto.randomUUID()}`;
  const clientKind = opts.clientKind ?? 'web';
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  const wsUrl = `${toWsBaseUrl(normalizedBaseUrl)}/api/realtime/v1/ws`;

  return new RealtimeClient({
    ...opts,
    clientId,
    clientKind,
    getWebSocketUrl: () => wsUrl,
    issueTicket: (signal) => issueRealtimeTicket(normalizedBaseUrl, token, { clientId, clientKind }, signal),
    createWebSocket: (url) => wrapNodeWebSocketForRealtime(url, opts.perMessageDeflate ?? true),
    checkHost: opts.checkHost ?? (async (signal) => {
      const response = await fetch(`${normalizedBaseUrl}/api/health`, { signal });
      return response.ok;
    }),
  });
}
