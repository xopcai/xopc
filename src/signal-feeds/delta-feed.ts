import { createHash } from 'node:crypto';

import type { AutomationEventEnvelope } from '../automations/domain/types.js';
import type { KnowledgeSourceItem } from '../knowledge/types.js';
import { getKnowledgeSourceItem } from '../storage/sqlite/index.js';
import { extractCanonicalSignalEntity } from './entity-normalizer.js';
import {
  getSignalEntityWatermark,
  recordSignalEntityWatermark,
} from './inbound-hook-repository.js';

export const DEFAULT_BOOTSTRAP_LOOKBACK_MS = 24 * 3_600_000;
export const MAX_BOOTSTRAP_LOOKBACK_MS = 72 * 3_600_000;
export const DEFAULT_MAX_BOOTSTRAP_EMIT = 5;
export const DEFAULT_STALE_DELTA_MAX_AGE_MS = 72 * 3_600_000;

export interface DeltaFeedPullResult {
  items: Array<{
    externalId: string;
    occurredAtMs: number;
    contentHash: string;
    payload: Record<string, unknown>;
  }>;
  nextCursor?: string;
}

/**
 * Extension point for future non-Composio pull adapters (CLI connectors, MCP snapshots,
 * local watchers) to publish incremental deltas through the same canonical EntityKey pipeline.
 */
export interface DeltaFeedAdapter {
  readonly id: string;
  readonly sourceFamily: string;
  readonly pollIntervalMs: number;
  pullChanges(cursor?: string): Promise<DeltaFeedPullResult>;
}

export interface ConnectorDeltaBatchInput {
  ownerId: string;
  jobMode: 'bootstrap' | 'incremental';
  connectorId: string;
  connectionId: string;
  accountId: string;
  sourceInstanceId: string;
  toolkit: string;
  collectionScope: string;
  streamKind: 'activity' | 'inventory';
  changedSourceItemIds: readonly string[];
  ingestEvent: (event: Omit<AutomationEventEnvelope, 'schemaVersion' | 'ingestedAtMs' | 'rootEventId' | 'chainDepth'>) => unknown;
  now?: number;
  bootstrapLookbackMs?: number;
  maxBootstrapEmit?: number;
  staleItemMaxAgeMs?: number;
  /** Optional item reader override for unit tests. */
  loadSourceItem?: (id: string) => KnowledgeSourceItem | undefined;
}

export interface ConnectorDeltaRelaySummary {
  evaluated: number;
  emitted: number;
  suppressedBootstrap: number;
  suppressedNoise: number;
  suppressedWatermark: number;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function readStr(value: unknown, maxLen = 400): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function parseIsoMs(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseItemValue(item: KnowledgeSourceItem): Record<string, unknown> {
  if (!item.normalizedText) return {};
  try {
    return asRecord(JSON.parse(item.normalizedText) as unknown);
  } catch {
    return {};
  }
}

function extractActor(value: Record<string, unknown>): string | undefined {
  const candidates = [value.sender, value.from, value.author, value.creator, value.organizer];
  for (const candidate of candidates) {
    const direct = readStr(candidate, 160);
    if (direct) return direct;
    const obj = asRecord(candidate);
    const nested = readStr(obj.login, 160)
      ?? readStr(obj.name, 160)
      ?? readStr(obj.displayName, 160)
      ?? readStr(obj.email, 160);
    if (nested) return nested;
  }
  return undefined;
}

function buildCanonicalEntityPayload(
  toolkit: string,
  item: KnowledgeSourceItem,
  value: Record<string, unknown>,
): Record<string, unknown> {
  if (toolkit === 'github') {
    const repo = readStr(value.repository, 200) ?? readStr(item.metadata.subjectKey, 200);
    const num = typeof value.number === 'number' || typeof value.number === 'string'
      ? value.number
      : undefined;
    const isPr = value.isPullRequest === true;
    return {
      ...(repo ? { repositoryFullName: repo } : {}),
      ...(num !== undefined && isPr ? { prNumber: num } : {}),
      ...(num !== undefined && !isPr ? { issueNumber: num } : {}),
    };
  }
  if (toolkit === 'linear') {
    const identifier = readStr(value.identifier, 120) ?? readStr(item.externalId, 120);
    return {
      ...(identifier ? { issueIdentifier: identifier } : {}),
    };
  }
  if (toolkit === 'gmail') {
    const threadId = readStr(value.threadId, 200) ?? readStr(item.externalId, 200);
    return {
      ...(threadId ? { threadId } : {}),
    };
  }
  if (toolkit === 'googlecalendar') {
    const meetingId = readStr(value.id, 200) ?? readStr(item.externalId, 200);
    return {
      ...(meetingId ? { meetingId } : {}),
    };
  }
  return value;
}

function extractDeltaTitleAndSummary(
  toolkit: string,
  collectionScope: string,
  value: Record<string, unknown>,
): { title: string; summary: string; externalUrl?: string; urgent?: boolean } {
  const title = readStr(value.title, 200)
    ?? readStr(value.subject, 200)
    ?? readStr(value.summary, 200)
    ?? `${toolkit} update (${collectionScope})`;
  const summary = readStr(value.snippet, 800)
    ?? readStr(value.body, 800)
    ?? readStr(value.description, 800)
    ?? readStr(value.content, 800)
    ?? title;
  const externalUrl = readStr(value.url ?? value.webViewLink ?? value.htmlLink, 500);
  const urgent = (toolkit === 'github' && collectionScope === 'review-requested')
    || (toolkit === 'googlecalendar' && Boolean(value.start));
  return {
    title,
    summary,
    ...(externalUrl ? { externalUrl } : {}),
    ...(urgent ? { urgent: true } : {}),
  };
}

/**
 * Projects incremental connector sync diffs (`changedSourceItemIds`) into SignalFold events
 * with 0-token bootstrap floodgating, noise filtering, and Push/Pull canonical watermark dedup.
 */
export function relayConnectorDeltaBatch(input: ConnectorDeltaBatchInput): ConnectorDeltaRelaySummary {
  const summary: ConnectorDeltaRelaySummary = {
    evaluated: 0,
    emitted: 0,
    suppressedBootstrap: 0,
    suppressedNoise: 0,
    suppressedWatermark: 0,
  };

  // Never trigger proactive alerts from full-catalog inventory streams or user's own sent mail.
  if (input.streamKind === 'inventory') return summary;
  const toolkit = input.toolkit.trim().toLowerCase();
  const scope = input.collectionScope.trim().toLowerCase();
  if (toolkit === 'gmail' && scope === 'sent-messages') return summary;
  if (input.changedSourceItemIds.length === 0) return summary;

  const now = input.now ?? Date.now();
  const loadItem = input.loadSourceItem ?? getKnowledgeSourceItem;
  const bootstrapLookbackMs = Math.max(
    0,
    Math.min(input.bootstrapLookbackMs ?? DEFAULT_BOOTSTRAP_LOOKBACK_MS, MAX_BOOTSTRAP_LOOKBACK_MS),
  );
  const maxBootstrapEmit = Math.max(0, input.maxBootstrapEmit ?? DEFAULT_MAX_BOOTSTRAP_EMIT);
  const staleMaxAgeMs = Math.max(60_000, input.staleItemMaxAgeMs ?? DEFAULT_STALE_DELTA_MAX_AGE_MS);

  interface PreparedCandidate {
    item: KnowledgeSourceItem;
    value: Record<string, unknown>;
    effectiveAt: number;
  }

  const eligible: PreparedCandidate[] = [];
  for (const sourceItemId of input.changedSourceItemIds) {
    summary.evaluated += 1;
    const item = loadItem(sourceItemId);
    if (!item) {
      summary.suppressedNoise += 1;
      continue;
    }
    if (
      item.deletedAt
      || item.sensitivity === 'secret'
      || item.sensitivity === 'regulated'
      || item.metadata.automated === true
      || item.metadata.declined === true
      || item.metadata.isSent === true
    ) {
      summary.suppressedNoise += 1;
      continue;
    }

    const effectiveAt = parseIsoMs(item.sourceUpdatedAt) ?? parseIsoMs(item.occurredAt) ?? now;
    if (input.jobMode === 'bootstrap') {
      if (bootstrapLookbackMs === 0 || effectiveAt < now - bootstrapLookbackMs) {
        summary.suppressedBootstrap += 1;
        continue;
      }
    } else if (effectiveAt < now - staleMaxAgeMs) {
      summary.suppressedNoise += 1;
      continue;
    }

    eligible.push({ item, value: parseItemValue(item), effectiveAt });
  }

  // Newest items first so bootstrap cap keeps the freshest actionable updates.
  eligible.sort((left, right) => right.effectiveAt - left.effectiveAt);
  const bounded = input.jobMode === 'bootstrap'
    ? eligible.slice(0, maxBootstrapEmit)
    : eligible;
  if (input.jobMode === 'bootstrap' && eligible.length > bounded.length) {
    summary.suppressedBootstrap += eligible.length - bounded.length;
  }

  for (const { item, value, effectiveAt } of bounded) {
    const entityPayload = buildCanonicalEntityPayload(toolkit, item, value);
    const entity = extractCanonicalSignalEntity({
      sourceFamily: toolkit,
      payload: entityPayload,
      fallbackId: item.externalId,
    });
    const { title, summary: textSummary, externalUrl, urgent } = extractDeltaTitleAndSummary(toolkit, scope, value);
    const actor = extractActor(value);
    const contentHash = item.contentHash
      || createHash('sha256').update(JSON.stringify({ entityKey: entity.entityKey, title, summary: textSummary })).digest('hex');

    // Push-Pull dedup: skip when Push (or an earlier Pull) already processed this exact content
    // or a fresher push event for the same canonical entity.
    const watermark = getSignalEntityWatermark(input.ownerId, entity.entityKey);
    if (
      watermark
      && (
        watermark.lastContentHash === contentHash
        || (watermark.lastChannel === 'push' && watermark.lastEventAt >= effectiveAt)
      )
    ) {
      summary.suppressedWatermark += 1;
      continue;
    }

    const eventId = `delta-feed:${toolkit}:${item.id}:${contentHash.slice(0, 12)}`;
    input.ingestEvent({
      id: eventId,
      type: `connector.delta.${scope}`,
      source: `composio:${toolkit}`,
      subject: { kind: entity.entityKind, id: entity.entityId },
      occurredAtMs: effectiveAt,
      correlationId: entity.entityKey,
      dedupeKey: `${toolkit}:${entity.entityKey}:${contentHash.slice(0, 16)}`,
      trust: 'connector',
      payload: {
        feedChannel: 'pull',
        toolkit,
        connectorId: input.connectorId,
        connectionId: input.connectionId,
        accountId: input.accountId,
        sourceInstanceId: input.sourceInstanceId,
        sourceItemId: item.id,
        collectionScope: scope,
        entityKey: entity.entityKey,
        entityKind: entity.entityKind,
        entityId: entity.entityId,
        ...entityPayload,
        title,
        summary: textSummary,
        ...(actor ? { actor } : {}),
        ...(externalUrl ? { externalUrl } : {}),
        ...(urgent ? { urgent: true } : {}),
      },
    });

    recordSignalEntityWatermark({
      ownerId: input.ownerId,
      entityKey: entity.entityKey,
      channel: 'pull',
      contentHash,
      eventAt: effectiveAt,
      now,
    });
    summary.emitted += 1;
  }

  return summary;
}
