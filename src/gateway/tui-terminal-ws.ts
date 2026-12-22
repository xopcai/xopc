import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';

import type { RawData, WebSocket } from 'ws';

import { commandRegistry } from '../agent/commands/command-registry.js';
import { getTuiJob, resizeTuiJob, writeTuiJob } from '../agent/commands/tui-jobs.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('Gateway:TuiTerminalWs');
const { WebSocketServer } = createRequire(import.meta.url)('ws') as typeof import('ws');

export const TUI_TERMINAL_WS_PATH = '/api/tui/terminal/ws';
const TICKET_TTL_MS = 30_000;
const MAX_PENDING_TICKETS = 64;
const MAX_CONNECTIONS = 32;
const MAX_CLIENT_FRAME_BYTES = 128 * 1024;

interface TerminalTicket {
  conversationId: string;
  jobId: string;
  principalId: string;
  expiresAt: number;
}

export interface TuiTerminalWsGatewayOptions {
  isPrincipalActive?: (principalId: string) => boolean;
}

type ClientTerminalFrame =
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'detach' };

function parseClientFrame(raw: RawData): ClientTerminalFrame | null {
  try {
    const text = typeof raw === 'string'
      ? raw
      : Buffer.isBuffer(raw)
        ? raw.toString('utf8')
        : Array.isArray(raw)
          ? Buffer.concat(raw).toString('utf8')
          : Buffer.from(raw).toString('utf8');
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.type === 'detach') return { type: 'detach' };
    if (parsed.type === 'input' && typeof parsed.data === 'string' && parsed.data.length <= 65_536) {
      return { type: 'input', data: parsed.data };
    }
    if (
      parsed.type === 'resize'
      && typeof parsed.cols === 'number'
      && typeof parsed.rows === 'number'
      && Number.isSafeInteger(parsed.cols)
      && Number.isSafeInteger(parsed.rows)
      && parsed.cols >= 2 && parsed.cols <= 1000
      && parsed.rows >= 2 && parsed.rows <= 1000
    ) {
      return { type: 'resize', cols: parsed.cols, rows: parsed.rows };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Bidirectional WebSocket PTY bridge for TUI `/terminal <job-id>` attachment.
 * Uses short-lived one-time tickets minted over authenticated REST so bearer
 * credentials never appear in WebSocket URLs.
 */
export class TuiTerminalWsGateway {
  private readonly tickets = new Map<string, TerminalTicket>();
  private readonly socketsByPrincipal = new Map<string, Set<WebSocket>>();
  private readonly isPrincipalActive: (principalId: string) => boolean;
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_CLIENT_FRAME_BYTES,
  });
  private closed = false;

  constructor(options?: TuiTerminalWsGatewayOptions) {
    this.isPrincipalActive = options?.isPrincipalActive ?? (() => true);
    this.wss.on('error', (err) => log.error({ err }, 'TUI terminal WebSocket server error'));
  }

  private pruneExpiredTickets(now = Date.now()): void {
    for (const [token, ticket] of this.tickets) {
      if (ticket.expiresAt <= now) this.tickets.delete(token);
    }
  }

  issueTicket(input: {
    conversationId: string;
    jobId: string;
    principalId: string;
  }): { ticket: string; expiresAt: number; wsPath: string } {
    if (this.closed) throw new Error('Gateway is stopping.');
    const job = getTuiJob(input.conversationId, input.jobId);
    if (!job.tty || job.status !== 'running') {
      throw new Error('Attach requires a running job created with tty:true.');
    }
    const now = Date.now();
    this.pruneExpiredTickets(now);
    if (this.tickets.size >= MAX_PENDING_TICKETS) {
      throw new Error('Too many pending terminal tickets.');
    }
    const ticket = crypto.randomBytes(24).toString('hex');
    const expiresAt = now + TICKET_TTL_MS;
    this.tickets.set(ticket, {
      conversationId: input.conversationId,
      jobId: input.jobId,
      principalId: input.principalId,
      expiresAt,
    });
    return { ticket, expiresAt, wsPath: TUI_TERMINAL_WS_PATH };
  }

  handleUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): boolean {
    const url = new URL(req.url ?? '/', 'http://gateway.local');
    if (url.pathname !== TUI_TERMINAL_WS_PATH) return false;
    if (this.closed || this.wss.clients.size >= MAX_CONNECTIONS) {
      socket.destroy();
      return true;
    }
    const token = url.searchParams.get('ticket')?.trim() ?? '';
    const now = Date.now();
    this.pruneExpiredTickets(now);
    const claim = token ? this.tickets.get(token) : undefined;
    if (claim) this.tickets.delete(token);
    if (!claim || claim.expiresAt <= now || !this.isPrincipalActive(claim.principalId)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return true;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.attachSocket(ws, claim);
    });
    return true;
  }

  private attachSocket(ws: WebSocket, claim: TerminalTicket): void {
    const send = (payload: Record<string, unknown>) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    const principalSockets = this.socketsByPrincipal.get(claim.principalId) ?? new Set<WebSocket>();
    principalSockets.add(ws);
    this.socketsByPrincipal.set(claim.principalId, principalSockets);

    let unsubscribe: (() => void) | null = null;
    const cleanup = () => {
      unsubscribe?.();
      unsubscribe = null;
      const set = this.socketsByPrincipal.get(claim.principalId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) this.socketsByPrincipal.delete(claim.principalId);
      }
    };
    ws.once('close', cleanup);
    ws.once('error', cleanup);

    let snapshot;
    try {
      snapshot = getTuiJob(claim.conversationId, claim.jobId);
    } catch (error) {
      send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
      ws.close(4404, 'Job not found');
      return;
    }

    if (!snapshot.tty) {
      send({ type: 'error', message: 'Attach requires a running job created with tty:true.' });
      ws.close(4409, 'Not a TTY job');
      return;
    }

    const offset = snapshot.outputLength ?? snapshot.aggregatedOutput.length;
    send({
      type: 'snapshot',
      data: snapshot.aggregatedOutput,
      offset,
      cols: snapshot.cols ?? 100,
      rows: snapshot.rows ?? 30,
      status: snapshot.status,
    });

    if (snapshot.status !== 'running') {
      send({ type: 'exit', status: snapshot.status, exitCode: snapshot.exitCode });
      ws.close(1000, 'Job already exited');
      return;
    }

    unsubscribe = commandRegistry().subscribeJob(claim.conversationId, claim.jobId, (event) => {
      if (event.type === 'output') {
        send({ type: 'output', data: event.data, offset: event.offset });
      } else {
        send({ type: 'exit', status: event.status, exitCode: event.exitCode });
        ws.close(1000, 'Job exited');
      }
    });

    if (!unsubscribe) {
      const latest = getTuiJob(claim.conversationId, claim.jobId);
      send({ type: 'exit', status: latest.status, exitCode: latest.exitCode });
      ws.close(1000, 'Job exited');
      return;
    }

    ws.on('message', (raw) => {
      if (!this.isPrincipalActive(claim.principalId)) {
        ws.close(4401, 'Session revoked');
        return;
      }
      const frame = parseClientFrame(raw);
      if (!frame) return;
      if (frame.type === 'detach') {
        ws.close(1000, 'Detached');
        return;
      }
      try {
        if (frame.type === 'input') {
          writeTuiJob(claim.conversationId, claim.jobId, frame.data);
        } else if (frame.type === 'resize') {
          resizeTuiJob(claim.conversationId, claim.jobId, frame.cols, frame.rows);
        }
      } catch (error) {
        send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
        ws.close(4409, 'Terminal write failed');
      }
    });
  }

  disconnectPrincipal(principalId: string): void {
    for (const [token, ticket] of this.tickets) {
      if (ticket.principalId === principalId) this.tickets.delete(token);
    }
    for (const socket of this.socketsByPrincipal.get(principalId) ?? []) {
      socket.terminate();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.tickets.clear();
    for (const client of this.wss.clients) client.close(1001, 'Gateway stopping');
    this.wss.close();
    this.socketsByPrincipal.clear();
  }
}
