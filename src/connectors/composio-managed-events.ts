import { createHash } from 'node:crypto';

import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { DurableState } from '../storage/sqlite/durable-state.js';

import type { Config } from '../config/schema.js';
import {
  claimConnectorWebhookDelivery,
  completeConnectorWebhookDelivery,
  releaseConnectorWebhookDelivery,
} from '../storage/sqlite/index.js';
import { resolveAssistantOwnerId } from '../assistant/repository.js';
import {
  extractCanonicalSignalEntity,
  recordSignalEntityWatermark,
} from '../signal-feeds/index.js';
import { createLogger } from '../utils/logger.js';
import { resolveComposioConnectorId } from './composio.js';
import { ManagedComposioClient } from './composio-managed-client.js';
import { ensureComposioBackend, listComposioBackends } from './composio-backends.js';
import {
  appendComposioTriggerEvent,
  applyComposioConnectionLifecycleEvent,
  normalizeComposioTriggerPayload,
} from './composio-triggers.js';

const log = createLogger('Connectors:ComposioManagedEvents');

type ManagedEvent = {
  sequence: number;
  id: string;
  type: string;
  toolkit?: string;
  connectionId?: string;
  payload: unknown;
  createdAt: string;
};

type ManagedEventClient = {
  events(after?: number, limit?: number): Promise<{ items: ManagedEvent[]; nextCursor: number }>;
};

function hasInstalledComposioToolkit(config: Config): boolean {
  return Object.values(config.connectors?.instances ?? {}).some((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const runtime = (value as Record<string, unknown>).runtime;
    return Boolean(runtime && typeof runtime === 'object' && !Array.isArray(runtime)
      && (runtime as Record<string, unknown>).type === 'composio'
      && (runtime as Record<string, unknown>).role === 'toolkit');
  });
}

const managedEventCursorState = new DurableState<number>('composio.managed-events-cursor');

export class ManagedComposioEventPoller {
  private timer?: ReturnType<typeof setInterval>;
  private cursor: number;
  private syncing?: Promise<void>;

  constructor(private readonly input: {
    getConfig: () => Config;
    ingestEvent: (event: { id: string; type: string; source: string; payload: Record<string, unknown>; dedupeKey: string; trust: 'connector' }) => unknown;
    requestLearning: (toolkit: string) => void;
    setLearningPaused: (connectionId: string, paused: boolean) => void;
    client?: ManagedEventClient;
    hasByok?: () => Promise<boolean>;
    intervalMs?: number;
  }) {
    this.cursor = isXopcDatabaseOpen() ? (managedEventCursorState.get('default') ?? 0) : 0;
  }

  start(): void {
    if (this.timer) return;
    void this.sync().catch(() => {});
    this.timer = setInterval(() => { void this.sync().catch(() => {}); }, this.input.intervalMs ?? 15_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  sync(): Promise<void> {
    this.syncing ??= this.runSync().finally(() => { this.syncing = undefined; });
    return this.syncing;
  }

  private async runSync(): Promise<void> {
    const config = this.input.getConfig();
    const hasByok = this.input.hasByok ?? (async () => {
      await ensureComposioBackend();
      return !listComposioBackends().some(backend => backend.mode === 'managed');
    });
    if (!hasInstalledComposioToolkit(config) || await hasByok()) return;
    const client = this.input.client ?? new ManagedComposioClient();
    try {
      for (let page = 0; page < 20; page += 1) {
        const response = await client.events(this.cursor, 100);
        for (const event of response.items) await this.process(config, event);
        const next = Math.max(this.cursor, response.nextCursor);
        if (next === this.cursor || response.items.length === 0) break;
        this.cursor = next;
        if (isXopcDatabaseOpen()) {
          try {
            managedEventCursorState.set('default', this.cursor);
          } catch {
            // Best-effort persistence.
          }
        }
        if (response.items.length < 100) break;
      }
    } catch (error) {
      log.debug({ err: error, phase: 'event_poll' }, 'Managed Composio event poll skipped');
      throw error;
    }
  }

  private async process(config: Config, event: ManagedEvent): Promise<void> {
    const payload = event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
      ? { ...event.payload as Record<string, unknown>, id: event.id }
      : { id: event.id, type: event.type, data: event.payload };
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const claim = claimConnectorWebhookDelivery({ id: event.id, provider: 'composio', payloadHash: hash });
    if (claim !== 'claimed') return;
    try {
      const normalized = normalizeComposioTriggerPayload(payload, event.id);
      const inactiveConnectionId = applyComposioConnectionLifecycleEvent(payload);
      if (inactiveConnectionId) this.input.setLearningPaused(inactiveConnectionId, true);
      await appendComposioTriggerEvent(config, payload);
      const toolkit = normalized.toolkit ?? event.toolkit;
      if (toolkit) this.input.requestLearning(toolkit);
      const canonicalEntity = toolkit
        ? extractCanonicalSignalEntity({
            sourceFamily: toolkit,
            payload: normalized.data,
            fallbackId: event.id,
          })
        : undefined;
      this.input.ingestEvent({
        id: `connector:composio:${event.id}`,
        type: `connector.${normalized.trigger ?? normalized.type}`,
        source: toolkit ? `composio:${toolkit}` : 'composio',
        dedupeKey: event.id,
        trust: 'connector',
        payload: {
          ...normalized.data,
          ...(canonicalEntity && canonicalEntity.entityKind !== 'event'
            ? {
                feedChannel: 'push',
                entityKey: canonicalEntity.entityKey,
                entityKind: canonicalEntity.entityKind,
                entityId: canonicalEntity.entityId,
              }
            : {}),
          connectorId: toolkit ? resolveComposioConnectorId(config, toolkit) : 'composio',
          webhookId: event.id,
        },
      });
      if (canonicalEntity && canonicalEntity.entityKind !== 'event' && isXopcDatabaseOpen()) {
        try {
          const eventAt = Date.parse(event.createdAt);
          recordSignalEntityWatermark({
            ownerId: resolveAssistantOwnerId(),
            entityKey: canonicalEntity.entityKey,
            channel: 'push',
            contentHash: hash,
            eventAt: Number.isFinite(eventAt) ? eventAt : Date.now(),
          });
        } catch {
          // Best-effort watermark update.
        }
      }
      completeConnectorWebhookDelivery(event.id);
    } catch (error) {
      releaseConnectorWebhookDelivery(event.id, error);
      throw error;
    }
  }
}
