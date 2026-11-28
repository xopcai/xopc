import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';
import zlib from 'node:zlib';
import {
  REALTIME_PROTOCOL_VERSION,
  parseServerRealtimeMessage,
  type RealtimeClientKind,
  type RealtimeSubscription,
  type ServerRealtimeMessage,
} from '@xopcai/realtime-protocol';
import type { WebSocket as WsWebSocketType } from 'ws';
import { issueRealtimeTicket } from './ws-client.ts';

const { WebSocket } = createRequire(import.meta.url)('ws') as typeof import('ws');

export interface HttpTransferMeasurement {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly contentEncoding: string | null;
  readonly encodedBody: Uint8Array;
  readonly encodedBodyBytes: number;
  readonly decodedBody: Uint8Array;
  readonly decodedBodyBytes: number;
  readonly wireBytes: number;
}

export async function measureHttpGet(input: {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}): Promise<HttpTransferMeasurement> {
  const timeoutMs = input.timeoutMs ?? 10_000;
  return new Promise<HttpTransferMeasurement>((resolve, reject) => {
    let socketBytesBeforeResponse = 0;
    const req = http.get(
      input.url,
      {
        agent: false,
        headers: {
          'accept-encoding': 'gzip',
          connection: 'close',
          ...(input.headers ?? {}),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
        });
        response.on('end', () => {
          try {
            const encodedBody = Buffer.concat(chunks);
            const rawEncoding = response.headers['content-encoding'];
            const contentEncoding = typeof rawEncoding === 'string'
              ? rawEncoding.split(',')[0]?.trim().toLowerCase() ?? null
              : null;
            const decodedBody = contentEncoding === 'gzip'
              ? zlib.gunzipSync(encodedBody)
              : contentEncoding === 'deflate'
                ? zlib.inflateSync(encodedBody)
                : encodedBody;
            const wireBytes = Math.max(0, response.socket.bytesRead - socketBytesBeforeResponse);
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              contentEncoding,
              encodedBody: new Uint8Array(encodedBody),
              encodedBodyBytes: encodedBody.byteLength,
              decodedBody: new Uint8Array(decodedBody),
              decodedBodyBytes: decodedBody.byteLength,
              wireBytes,
            });
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
        response.on('error', (err) => reject(err));
      },
    );

    req.on('socket', (socket: Socket) => {
      socketBytesBeforeResponse = socket.bytesRead;
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`measureHttpGet timed out after ${timeoutMs}ms for ${input.url}`));
    });
    req.on('error', (err) => reject(err));
  });
}

export interface WebSocketTransferTotals {
  readonly wireBytes: number;
  readonly decodedBytes: number;
  readonly messages: number;
}

export interface MeasuredWsClient {
  readonly totals: () => WebSocketTransferTotals;
  readonly deltaSince: (baseline: WebSocketTransferTotals) => WebSocketTransferTotals;
  readonly negotiatedExtensions: () => string;
  readonly sendJson: (frame: unknown) => void;
  readonly subscribe: (subscriptions: readonly RealtimeSubscription[]) => void;
  readonly unsubscribe: (topics: readonly string[]) => void;
  readonly waitForFrame: (
    predicate: (msg: ServerRealtimeMessage) => boolean,
    timeoutMs?: number,
  ) => Promise<ServerRealtimeMessage>;
  readonly close: () => Promise<void>;
}

export async function openMeasuredWsClient(input: {
  readonly baseUrl: string;
  readonly token: string;
  readonly clientId?: string;
  readonly clientKind?: RealtimeClientKind;
  readonly subscriptions?: readonly RealtimeSubscription[];
  readonly timeoutMs?: number;
}): Promise<MeasuredWsClient> {
  const clientId = input.clientId ?? `e2e-measured-${crypto.randomUUID()}`;
  const clientKind = input.clientKind ?? 'web';
  const timeoutMs = input.timeoutMs ?? 10_000;
  const ticketPayload = await issueRealtimeTicket(input.baseUrl, input.token, { clientId, clientKind });
  const wsUrl = `${input.baseUrl.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://').replace(/\/+$/, '')}/api/realtime/v1/ws`;

  const socket: WsWebSocketType & { _socket?: Socket } = new WebSocket(wsUrl, {
    perMessageDeflate: true,
    ...(ticketPayload.connectionProof ? { headers: { 'x-xopc-proof': ticketPayload.connectionProof } } : {}),
  }) as WsWebSocketType & { _socket?: Socket };

  let underlyingSocket: Socket | undefined;
  let wireBytesAtClose = 0;
  let decodedBytes = 0;
  let messages = 0;
  const queue: ServerRealtimeMessage[] = [];
  const waiters: Array<{
    resolve: (msg: ServerRealtimeMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  let closed = false;

  socket.on('open', () => {
    underlyingSocket = socket._socket;
  });

  socket.on('message', (data) => {
    const byteLength = typeof data === 'string'
      ? Buffer.byteLength(data, 'utf8')
      : Array.isArray(data)
        ? data.reduce((sum, buf) => sum + buf.byteLength, 0)
        : data.byteLength;
    decodedBytes += byteLength;
    messages += 1;

    const text = typeof data === 'string'
      ? data
      : Array.isArray(data)
        ? Buffer.concat(data).toString('utf8')
        : data instanceof ArrayBuffer
          ? Buffer.from(data).toString('utf8')
          : data.toString('utf8');
    const parsed = parseServerRealtimeMessage(JSON.parse(text) as unknown);
    const waiter = waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(parsed);
    } else {
      queue.push(parsed);
    }
  });

  socket.on('close', () => {
    closed = true;
    if (underlyingSocket) {
      wireBytesAtClose = underlyingSocket.bytesRead;
    }
    while (waiters.length > 0) {
      const waiter = waiters.shift()!;
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Measured WebSocket closed'));
    }
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out opening measured WS')), timeoutMs);
    socket.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });

  const sendEnvelope = (kind: string, payload: Record<string, unknown>): void => {
    socket.send(
      JSON.stringify({
        protocolVersion: REALTIME_PROTOCOL_VERSION,
        messageId: crypto.randomUUID(),
        sentAt: Date.now(),
        kind,
        payload,
      }),
    );
  };

  sendEnvelope('realtime.hello', {
    ticket: ticketPayload.ticket,
    clientId,
    clientKind,
    subscriptions: input.subscriptions ? [...input.subscriptions] : [],
    ...(ticketPayload.connectionProof ? { connectionProof: ticketPayload.connectionProof } : {}),
  });

  const nextFrame = (waitMs: number): Promise<ServerRealtimeMessage> => {
    const queued = queue.shift();
    if (queued) return Promise.resolve(queued);
    if (closed) return Promise.reject(new Error('Measured WebSocket closed'));
    return new Promise<ServerRealtimeMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((item) => item.resolve === resolve);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out after ${waitMs}ms waiting for measured WS frame`));
      }, waitMs);
      waiters.push({ resolve, reject, timer });
    });
  };

  const waitForFrame = async (
    predicate: (msg: ServerRealtimeMessage) => boolean,
    waitMs = timeoutMs,
  ): Promise<ServerRealtimeMessage> => {
    const deadline = Date.now() + waitMs;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out after ${waitMs}ms waiting for matching measured WS frame`);
      }
      const frame = await nextFrame(remaining);
      if (predicate(frame)) return frame;
    }
  };

  await waitForFrame((msg) => msg.kind === 'realtime.ready', timeoutMs);

  return {
    totals(): WebSocketTransferTotals {
      const wireBytes = underlyingSocket ? underlyingSocket.bytesRead : wireBytesAtClose;
      return { wireBytes, decodedBytes, messages };
    },
    deltaSince(baseline: WebSocketTransferTotals): WebSocketTransferTotals {
      const current = this.totals();
      return {
        wireBytes: Math.max(0, current.wireBytes - baseline.wireBytes),
        decodedBytes: Math.max(0, current.decodedBytes - baseline.decodedBytes),
        messages: Math.max(0, current.messages - baseline.messages),
      };
    },
    negotiatedExtensions(): string {
      return socket.extensions ?? '';
    },
    sendJson(frame: unknown): void {
      socket.send(typeof frame === 'string' ? frame : JSON.stringify(frame));
    },
    subscribe(subscriptions: readonly RealtimeSubscription[]): void {
      sendEnvelope('realtime.subscribe', { subscriptions: [...subscriptions] });
    },
    unsubscribe(topics: readonly string[]): void {
      sendEnvelope('realtime.unsubscribe', { topics: [...topics] });
    },
    waitForFrame,
    async close(): Promise<void> {
      if (closed) return;
      await new Promise<void>((resolve) => {
        socket.once('close', () => resolve());
        if (socket.readyState === WebSocket.CONNECTING) {
          socket.terminate();
        } else if (socket.readyState === WebSocket.OPEN) {
          socket.close(1000, 'measured done');
        } else {
          resolve();
        }
      });
    },
  };
}
