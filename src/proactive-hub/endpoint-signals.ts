import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { AutomationEvent } from '../automations/domain/types.js';
import { DurableState } from '../storage/sqlite/durable-state.js';

const IDLE_COOLDOWN_MS = 30 * 60_000;
const MIN_IDLE_SECONDS = 180;
const BOOKMARK_RETENTION_MS = 30 * 86_400_000;
const MAX_SEEN_BOOKMARKS = 500;

export const EndpointSignalReportSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('desktop_idle_window'),
    idleSeconds: z.number().int().min(1).max(86_400),
    deviceId: z.string().trim().min(1).max(120).optional(),
    activeProjectId: z.string().trim().min(1).max(200).optional(),
  }).strict(),
  z.object({
    kind: z.literal('browser_saved_item'),
    url: z.string().trim().url().max(2_000),
    title: z.string().trim().min(1).max(240),
    excerpt: z.string().trim().max(1_200).optional(),
    projectId: z.string().trim().min(1).max(200).optional(),
  }).strict(),
]);
export type EndpointSignalReport = z.infer<typeof EndpointSignalReportSchema>;

export interface EndpointContextSignalProducerDeps {
  ingestEvent: (event: AutomationEvent) => void;
  now?: () => number;
}

/**
 * Bounded signal producer for Desktop idle windows (`endpoint.desktop.idle_window`)
 * and Browser saved items (`endpoint.browser.saved_item`), completing the runtime loop
 * for the system default desktop/browser proactive subscriptions.
 */
export class EndpointContextSignalProducer {
  constructor(private readonly deps: EndpointContextSignalProducerDeps) {}

  private idleCooldownStore(ownerId: string): DurableState<number> {
    return new DurableState<number>('proactive.endpoint-idle-cooldown', ownerId);
  }

  private seenBookmarksStore(ownerId: string): DurableState<number> {
    return new DurableState<number>('proactive.endpoint-browser-bookmarks', ownerId);
  }

  report(rawInput: EndpointSignalReport, ownerId = 'default'): { emitted: boolean; reason?: string } {
    const input = EndpointSignalReportSchema.parse(rawInput);
    const now = this.deps.now?.() ?? Date.now();
    const idleCooldown = this.idleCooldownStore(ownerId);
    const seenBookmarks = this.seenBookmarksStore(ownerId);

    if (input.kind === 'desktop_idle_window') {
      if (input.idleSeconds < MIN_IDLE_SECONDS) {
        return { emitted: false, reason: 'below_idle_threshold' };
      }
      const key = input.deviceId ?? 'default-desktop';
      const lastEmittedAt = idleCooldown.get(key) ?? 0;
      if (now - lastEmittedAt < IDLE_COOLDOWN_MS) {
        return { emitted: false, reason: 'cooldown_active' };
      }
      idleCooldown.set(key, now);
      this.deps.ingestEvent({
        id: `endpoint:desktop:idle:${key}:${Math.floor(now / IDLE_COOLDOWN_MS)}`,
        type: 'endpoint.desktop.idle_window',
        source: 'endpoint:desktop',
        schemaVersion: 1,
        subject: { kind: 'device', id: key },
        occurredAtMs: now,
        dedupeKey: `desktop-idle:${key}:${Math.floor(now / IDLE_COOLDOWN_MS)}`,
        trust: 'system',
        payload: {
          deviceId: key,
          idleSeconds: input.idleSeconds,
          ...(input.activeProjectId ? { projectId: input.activeProjectId } : {}),
          summary: `Desktop idle for ${Math.round(input.idleSeconds / 60)}m; suitable for quiet background preparation.`,
        },
      });
      return { emitted: true };
    }

    const parsedUrl = new URL(input.url);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return { emitted: false, reason: 'unsupported_url_protocol' };
    }
    const urlHash = createHash('sha256').update(input.url).digest('hex').slice(0, 20);
    const seenAt = seenBookmarks.get(urlHash);
    if (seenAt !== undefined && now - seenAt < BOOKMARK_RETENTION_MS) {
      return { emitted: false, reason: 'duplicate_bookmark' };
    }
    seenBookmarks.set(urlHash, now);
    const entries = [...seenBookmarks.entries()];
    for (const [k, ts] of entries) {
      if (typeof ts !== 'number' || now - ts >= BOOKMARK_RETENTION_MS) {
        seenBookmarks.delete(k);
      }
    }
    if (entries.length > MAX_SEEN_BOOKMARKS) {
      const sorted = entries
        .filter(([, ts]) => typeof ts === 'number' && now - ts < BOOKMARK_RETENTION_MS)
        .sort((a, b) => a[1] - b[1]);
      for (const [k] of sorted.slice(0, Math.max(0, sorted.length - MAX_SEEN_BOOKMARKS))) {
        seenBookmarks.delete(k);
      }
    }
    this.deps.ingestEvent({
      id: `endpoint:browser:saved:${urlHash}`,
      type: 'endpoint.browser.saved_item',
      source: 'endpoint:browser',
      schemaVersion: 1,
      subject: { kind: 'bookmark', id: urlHash },
      occurredAtMs: now,
      dedupeKey: `browser-saved:${urlHash}`,
      trust: 'user',
      payload: {
        url: input.url,
        title: input.title,
        summary: input.excerpt?.trim() || `Saved browser resource: ${input.title}`,
        ...(input.projectId ? { projectId: input.projectId } : {}),
      },
    });
    return { emitted: true };
  }
}
