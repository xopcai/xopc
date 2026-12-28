import WebSocket from 'ws';

import { createLogger } from '../../src/utils/logger.js';
import { getElectronClientHeaders } from '../client-metadata.js';
import type { DesktopGatewayTarget } from '../gateway/desktop-transport.js';

const log = createLogger('CloudStandbyClient');

export const CLOUD_CELL_HIBERNATED_CLOSE_CODE = 4100;

export type CloudCompanionUnattendedMode = 'locked_block' | 'locked_projects_only';

export interface CloudStandbyProjectSummary {
  id: string;
  label: string;
  tier: 'read_only' | 'code_edit' | 'dev_exec';
  gitBranch?: string;
  summary?: string;
  allowCodingAgent?: boolean;
}

export interface CloudStandbyPayload {
  deviceId: string;
  principalId?: string;
  displayName: string;
  platform: string;
  paused: boolean;
  screenLocked: boolean;
  unattendedMode: CloudCompanionUnattendedMode;
  activeToolLabel?: string | null;
  chromeConnected: boolean;
  chromeTabsCount: number;
  projects: CloudStandbyProjectSummary[];
  capabilities: string[];
  codingAgents: string[];
}

export interface CloudStandbyClientOptions {
  getTarget: () => DesktopGatewayTarget | undefined;
  getAuthToken?: () => Promise<string | undefined>;
  onAuthRejected?: () => Promise<void>;
  getPayload: () => Promise<CloudStandbyPayload>;
  onCellAwake: (info: { cellEndpointId?: string; cellGeneration: number }) => void;
  onCellHibernated: () => void;
  onRemotePausedChanged?: (paused: boolean) => void;
  onStateChange?: (connected: boolean, cellLifecycle?: string) => void;
}

/**
 * Lightweight zero-Cell-wake standby WebSocket client pointing at `xopc-cloud-edge`
 * (`WSS /api/cloud/companion/ws`). Keeps the desktop device visible to mobile/web clients
 * while the tenant's Fly.io Cell hibernates at $0 idle compute, and triggers immediate
 * passive Cell attachment the moment `cell.awake` arrives.
 */
export class CloudStandbyClient {
  private ws?: WebSocket;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private pongTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private suspended = false;
  private connected = false;
  private retryDelayMs = 1_500;
  private lastCellLifecycle: string = 'wakeable';

  constructor(private readonly options: CloudStandbyClientOptions) {}

  isConnected(): boolean {
    return this.connected;
  }

  getCellLifecycle(): string {
    return this.lastCellLifecycle;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  async publishUpdate(): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      const payload = await this.options.getPayload();
      if (this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'companion.update', ...payload }));
      }
    } catch (err) {
      log.warn({ err }, 'Failed to publish companion standby update');
    }
  }

  setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    if (suspended) {
      clearTimeout(this.retryTimer);
      clearTimeout(this.pongTimer);
    }
  }

  forceReconnect(reason = 'system_resume'): void {
    if (this.stopped) return;
    this.suspended = false;
    this.retryDelayMs = 1_500;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    const current = this.ws;
    this.ws = undefined;
    this.connected = false;
    if (current) {
      try {
        current.terminate();
      } catch {
        /* ignore */
      }
    }
    log.debug({ reason }, 'Forcing CloudStandbyClient reconnect');
    this.options.onStateChange?.(false, this.lastCellLifecycle);
    this.connect();
  }

  close(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.connected = false;
    if (this.ws) {
      try {
        this.ws.close(1000, 'companion_closed');
      } catch {
        this.ws.terminate();
      }
      this.ws = undefined;
    }
  }

  private scheduleReconnect(delayMs?: number): void {
    if (this.stopped || this.suspended) return;
    clearTimeout(this.retryTimer);
    const wait = delayMs ?? this.retryDelayMs;
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, 30_000);
    this.retryTimer = setTimeout(() => {
      if (!this.stopped && !this.suspended) this.connect();
    }, wait);
    this.retryTimer.unref?.();
  }

  private connect(): void {
    if (this.stopped || this.ws) return;
    const target = this.options.getTarget();
    if (!target?.isCloud) return;

    void (async () => {
      const resolvedToken = (await this.options.getAuthToken?.().catch(() => undefined)) || target.token;
      if (this.stopped || this.ws) return;
      const wsUrl = `${target.origin.replace(/^http/i, 'ws')}/api/cloud/companion/ws`;
      const ws = new WebSocket(wsUrl, {
        headers: {
          ...getElectronClientHeaders(),
          Authorization: `Bearer ${resolvedToken}`,
        },
        handshakeTimeout: 12_000,
      });
      this.attachSocket(ws, target);
    })();
  }

  private attachSocket(ws: WebSocket, target: DesktopGatewayTarget): void {
    this.ws = ws;

    ws.once('open', () => {
      if (this.stopped || this.ws !== ws) {
        ws.close();
        return;
      }
      this.connected = true;
      this.retryDelayMs = 1_500;
      this.options.onStateChange?.(true, this.lastCellLifecycle);

      void this.options.getPayload().then((payload) => {
        if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'companion.hello', ...payload }));
        }
      }).catch((err) => {
        log.warn({ err }, 'Failed to send companion.hello');
      });

      clearInterval(this.pingTimer);
      clearTimeout(this.pongTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'companion.ping', ts: Date.now() }));
          clearTimeout(this.pongTimer);
          this.pongTimer = setTimeout(() => {
            if (this.ws === ws) {
              log.warn('CloudStandbyClient pong watchdog timed out; terminating zombie socket');
              try {
                ws.terminate();
              } catch {
                /* ignore */
              }
            }
          }, 10_000);
          this.pongTimer.unref?.();
        }
      }, 25_000);
      this.pingTimer.unref?.();
    });

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = typeof msg.type === 'string' ? msg.type : '';
      clearTimeout(this.pongTimer);
      if (type === 'companion.pong') {
        return;
      }
      if (type === 'companion.ack') {
        const lifecycle = typeof msg.cellLifecycle === 'string' ? msg.cellLifecycle : 'wakeable';
        this.lastCellLifecycle = lifecycle;
        this.options.onStateChange?.(true, lifecycle);
        if (lifecycle === 'online') {
          this.options.onCellAwake({
            cellEndpointId: typeof msg.cellEndpointId === 'string' ? msg.cellEndpointId : undefined,
            cellGeneration: typeof msg.cellGeneration === 'number' ? msg.cellGeneration : 0,
          });
        }
      } else if (type === 'cell.awake') {
        this.lastCellLifecycle = 'online';
        this.options.onStateChange?.(true, 'online');
        this.options.onCellAwake({
          cellEndpointId: typeof msg.cellEndpointId === 'string' ? msg.cellEndpointId : undefined,
          cellGeneration: typeof msg.cellGeneration === 'number' ? msg.cellGeneration : 0,
        });
      } else if (type === 'cell.hibernated') {
        this.lastCellLifecycle = 'wakeable';
        this.options.onStateChange?.(true, 'wakeable');
        this.options.onCellHibernated();
      } else if (type === 'companion.set_paused' && typeof msg.paused === 'boolean') {
        this.options.onRemotePausedChanged?.(msg.paused);
      }
    });

    ws.on('unexpected-response', (_req, res) => {
      if (this.ws === ws) this.ws = undefined;
      this.connected = false;
      clearInterval(this.pingTimer);
      clearTimeout(this.pongTimer);
      this.options.onStateChange?.(false, this.lastCellLifecycle);
      if (res.statusCode === 401) {
        void Promise.resolve(this.options.onAuthRejected?.())
          .then(() => target.onCloudUnauthorized?.())
          .catch(() => {})
          .finally(() => {
            this.scheduleReconnect(2_000);
          });
      } else {
        this.scheduleReconnect();
      }
    });

    const handleClose = () => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.connected = false;
      clearInterval(this.pingTimer);
      clearTimeout(this.pongTimer);
      this.options.onStateChange?.(false, this.lastCellLifecycle);
      this.scheduleReconnect();
    };

    ws.once('close', handleClose);
    ws.once('error', () => {
      /* close fires right after error */
    });
  }
}
