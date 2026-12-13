import { createHash } from 'node:crypto';

import type {
  SpaceCollection,
  SpaceFeedBinding,
  SpaceFeedSyncResponse,
  SpaceRecord,
  SpaceRecordReviewInput,
  SpaceRecordReviewResponse,
  SpaceRecordSourceOrigin,
} from '@xopcai/gateway-contract';

import type { Config } from '../config/schema.js';
import {
  recordProactiveApprovalForAutonomy,
  recordProactiveRejectionForAutonomy,
} from '../proactive-hub/graduated-autonomy.js';
import {
  createOrReuseWebWatch,
  getWebWatch,
  WebWatchSignalProducer,
  type WebWatchFetchResult,
} from '../proactive-hub/web-watch.js';
import type { WebsiteBlocklistConfig } from '../agent/tools/url-safety.js';
import { createLogger } from '../utils/logger.js';
import { readDeclaredFeedsFromWorkspace, SpaceFeedStore } from './feed-store.js';
import { readCollectionsFromWorkspace, SpaceRecordsStore } from './records-store.js';
import type { LocalApp } from './types.js';

const log = createLogger('LocalApps:FeedIngestion');
const DEFAULT_MAX_ITEMS_PER_DAY = 30;
const MIN_MANUAL_SYNC_COOLDOWN_MS = 15_000;

export interface SpaceFeedCandidateItem {
  data: Record<string, unknown>;
  sourceOrigin: Omit<SpaceRecordSourceOrigin, 'sourceKind' | 'feedId' | 'capturedAtMs'> & {
    capturedAtMs?: number;
  };
  dedupeKey?: string;
}

export interface SpaceFeedIngestionDeps {
  feeds: SpaceFeedStore;
  records: SpaceRecordsStore;
  emit?: (event: string, payload: unknown) => void;
  getConfig?: () => Config;
  fetchWebWatchPage?: (url: string, blocklist: WebsiteBlocklistConfig | undefined) => Promise<WebWatchFetchResult>;
}

function buildFeedDedupeKey(
  feed: SpaceFeedBinding,
  candidate: SpaceFeedCandidateItem,
): string {
  if (candidate.dedupeKey?.trim()) {
    return `${feed.feedId}:${candidate.dedupeKey.trim().slice(0, 120)}`;
  }
  const dedupeFields = Array.isArray(feed.config.dedupeFields)
    ? (feed.config.dedupeFields.filter((item): item is string => typeof item === 'string'))
    : [];
  const fingerprintPayload = candidate.sourceOrigin.externalId
    ? { externalId: candidate.sourceOrigin.externalId }
    : dedupeFields.length > 0
      ? Object.fromEntries(dedupeFields.map((key) => [key, candidate.data[key] ?? null]))
      : { url: candidate.sourceOrigin.url ?? null, title: candidate.sourceOrigin.title ?? null, data: candidate.data };

  const hash = createHash('sha256')
    .update(JSON.stringify(fingerprintPayload))
    .digest('hex')
    .slice(0, 32);
  return `${feed.feedId}:${hash}`;
}

function maxItemsForFeed(feed: SpaceFeedBinding): number {
  const configured = Number(feed.config.maxItemsPerDay);
  if (Number.isFinite(configured) && configured >= 1 && configured <= 200) {
    return Math.floor(configured);
  }
  return DEFAULT_MAX_ITEMS_PER_DAY;
}

function resolveCollectionSchema(
  workspaceRoot: string | undefined,
  collectionName: string,
): SpaceCollection | undefined {
  if (!workspaceRoot) return undefined;
  return readCollectionsFromWorkspace(workspaceRoot).find((c) => c.name === collectionName);
}

export class SpaceFeedIngestionService {
  constructor(private readonly deps: SpaceFeedIngestionDeps) {}

  ingestBatch(params: {
    app: Pick<LocalApp, 'id' | 'extensionId' | 'workspaceRoot'>;
    feedId: string;
    items: SpaceFeedCandidateItem[];
    bypassEnabledCheck?: boolean;
  }): SpaceFeedSyncResponse {
    const feed = this.deps.feeds.get(params.app.extensionId, params.feedId);
    if (!feed) {
      throw new Error(`Feed '${params.feedId}' not found for app '${params.app.id}'`);
    }
    if (!params.bypassEnabledCheck && !feed.enabled) {
      return {
        feed,
        ingestedCount: 0,
        pendingCount: this.deps.records.countPendingInbox(params.app.extensionId, feed.targetCollection),
        deduplicatedCount: 0,
        skippedReason: 'feed_disabled',
      };
    }

    const dailyLimit = maxItemsForFeed(feed);
    let remainingBudget = Math.max(0, dailyLimit - feed.itemsIngestedToday);
    const schema = resolveCollectionSchema(params.app.workspaceRoot, feed.targetCollection);

    let ingestedCount = 0;
    let deduplicatedCount = 0;
    let quotaHit = false;
    const changedRecords: SpaceRecord[] = [];

    for (const candidate of params.items) {
      if (remainingBudget <= 0) {
        quotaHit = true;
        break;
      }
      const dedupeKey = buildFeedDedupeKey(feed, candidate);
      const sourceOrigin: SpaceRecordSourceOrigin = {
        sourceKind: feed.sourceKind,
        feedId: feed.feedId,
        ...(candidate.sourceOrigin.externalId ? { externalId: candidate.sourceOrigin.externalId } : {}),
        ...(candidate.sourceOrigin.title ? { title: candidate.sourceOrigin.title.slice(0, 200) } : {}),
        ...(candidate.sourceOrigin.url ? { url: candidate.sourceOrigin.url.slice(0, 2000) } : {}),
        ...(candidate.sourceOrigin.excerpt ? { excerpt: candidate.sourceOrigin.excerpt.slice(0, 240) } : {}),
        ...(candidate.sourceOrigin.confidence !== undefined ? { confidence: candidate.sourceOrigin.confidence } : {}),
        capturedAtMs: candidate.sourceOrigin.capturedAtMs ?? Date.now(),
      };
      const reviewState = feed.autoAccept ? 'accepted' : 'pending';

      try {
        const outcome = this.deps.records.upsert(
          params.app.extensionId,
          feed.targetCollection,
          {
            data: candidate.data as SpaceRecord['data'],
            reviewState,
            sourceOrigin,
            feedDedupeKey: dedupeKey,
          },
          'automation',
          schema,
        );
        if (outcome.deduplicated) {
          deduplicatedCount += 1;
        } else {
          ingestedCount += 1;
          remainingBudget -= 1;
          changedRecords.push(outcome.record);
        }
      } catch (error) {
        log.warn(
          { err: error, appId: params.app.id, feedId: feed.feedId, collection: feed.targetCollection },
          `Skipped invalid feed item during ingestion: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const updatedFeed =
      this.deps.feeds.recordSyncOutcome(params.app.extensionId, feed.feedId, {
        status: 'ok',
        ingestedDelta: ingestedCount,
        error: null,
      }) ?? feed;

    const pendingCount = this.deps.records.countPendingInbox(params.app.extensionId, feed.targetCollection);

    for (const record of changedRecords) {
      this.deps.emit?.('local_app.records.delta', {
        appId: params.app.id,
        extensionId: params.app.extensionId,
        collection: record.collection,
        recordId: record.recordId,
        version: record.version,
        reviewState: record.reviewState ?? 'accepted',
        pendingInboxCount: pendingCount,
        record,
      });
    }

    this.deps.emit?.('local_app.feed.status', {
      appId: params.app.id,
      extensionId: params.app.extensionId,
      feedId: updatedFeed.feedId,
      status: updatedFeed.lastStatus,
      lastSyncedAtMs: updatedFeed.lastSyncedAtMs,
      newPendingCount: updatedFeed.autoAccept ? 0 : ingestedCount,
      pendingInboxCount: pendingCount,
    });

    return {
      feed: updatedFeed,
      ingestedCount,
      pendingCount,
      deduplicatedCount,
      ...(quotaHit ? { skippedReason: 'daily_quota_reached' } : {}),
    };
  }

  async syncFeedNow(params: {
    app: Pick<LocalApp, 'id' | 'extensionId' | 'workspaceRoot' | 'name'>;
    feedId: string;
    ownerId?: string;
    bypassCooldown?: boolean;
  }): Promise<SpaceFeedSyncResponse> {
    let feed = this.deps.feeds.get(params.app.extensionId, params.feedId);
    if (!feed && params.app.workspaceRoot) {
      const decl = readDeclaredFeedsFromWorkspace(params.app.workspaceRoot).find((item) => item.id === params.feedId);
      if (decl) {
        feed = this.deps.feeds.ensureFromDeclaration(params.app.id, params.app.extensionId, decl);
      }
    }
    if (!feed) {
      throw new Error(`Feed '${params.feedId}' not found for app '${params.app.id}'`);
    }
    if (!feed.enabled) {
      return {
        feed,
        ingestedCount: 0,
        pendingCount: this.deps.records.countPendingInbox(params.app.extensionId, feed.targetCollection),
        deduplicatedCount: 0,
        skippedReason: 'feed_disabled',
      };
    }

    const now = Date.now();
    if (!params.bypassCooldown && feed.lastSyncedAtMs && now - feed.lastSyncedAtMs < MIN_MANUAL_SYNC_COOLDOWN_MS) {
      return {
        feed,
        ingestedCount: 0,
        pendingCount: this.deps.records.countPendingInbox(params.app.extensionId, feed.targetCollection),
        deduplicatedCount: 0,
        skippedReason: 'cooldown_active',
      };
    }

    if (feed.sourceKind === 'web_watch') {
      const url = typeof feed.config.url === 'string' ? feed.config.url.trim() : '';
      if (!url) {
        const paused = this.deps.feeds.recordSyncOutcome(params.app.extensionId, feed.feedId, {
          status: 'error',
          error: 'Web watch feed requires a configured target URL',
        }) ?? feed;
        return {
          feed: paused,
          ingestedCount: 0,
          pendingCount: this.deps.records.countPendingInbox(params.app.extensionId, feed.targetCollection),
          deduplicatedCount: 0,
          skippedReason: 'missing_url',
        };
      }

      const ownerId = params.ownerId ?? 'local-owner';
      let webWatchId = feed.webWatchId ?? undefined;
      if (!webWatchId || !getWebWatch(ownerId, webWatchId)) {
        const created = createOrReuseWebWatch({
          ownerId,
          url,
          title: `${params.app.name} · ${feed.title}`,
          condition: typeof feed.config.condition === 'string' && feed.config.condition.trim()
            ? feed.config.condition.trim()
            : 'Detect meaningful content or price changes',
          intervalMs:
            typeof feed.config.intervalMinutes === 'number'
              ? Math.max(15, feed.config.intervalMinutes) * 60_000
              : 6 * 60 * 60_000,
          deliveryMode: 'triage',
          blocklist: this.deps.getConfig?.()?.tools?.web?.blocklist,
        });
        webWatchId = created.watch.id;
        feed = this.deps.feeds.patch(params.app.id, params.app.extensionId, feed.feedId, {}, undefined, {
          webWatchId,
          proactiveSubscriptionId: created.watch.subscriptionId,
        });
      }

      try {
        let capturedDeltaSummary: string | undefined;
        const producer = new WebWatchSignalProducer({
          ownerId,
          getConfig: () => (this.deps.getConfig?.() ?? ({} as Config)),
          ingestEvent: (event) => {
            const payload = event.payload as Record<string, unknown> | undefined;
            if (typeof payload?.summary === 'string' && payload.summary.trim()) {
              capturedDeltaSummary = payload.summary.trim();
            } else if (typeof payload?.deltaSummary === 'string' && payload.deltaSummary.trim()) {
              capturedDeltaSummary = payload.deltaSummary.trim();
            }
          },
          ...(this.deps.fetchWebWatchPage ? { fetchPage: this.deps.fetchWebWatchPage } : {}),
        });
        const checkOutcome = await producer.checkOne(webWatchId, ownerId);
        const watch = getWebWatch(ownerId, webWatchId);
        if (checkOutcome === 'error') {
          const errored = this.deps.feeds.recordSyncOutcome(params.app.extensionId, feed.feedId, {
            status: 'error',
            error: watch?.lastError ?? 'Web watch check failed',
          }) ?? feed;
          return {
            feed: errored,
            ingestedCount: 0,
            pendingCount: this.deps.records.countPendingInbox(params.app.extensionId, feed.targetCollection),
            deduplicatedCount: 0,
            skippedReason: 'web_watch_error',
          };
        }

        if (checkOutcome === 'changed' && watch) {
          const summaryText = capturedDeltaSummary || `Updated content detected on ${watch.title || watch.url}`;
          const schema = resolveCollectionSchema(params.app.workspaceRoot, feed.targetCollection);
          const candidateData = mapSignalToCollectionData(
            {
              title: watch.title || feed.title,
              url: watch.url,
              summary: summaryText,
              date: new Date(now).toISOString().slice(0, 10),
            },
            schema,
          );
          return this.ingestBatch({
            app: params.app,
            feedId: feed.feedId,
            items: [
              {
                data: candidateData,
                dedupeKey: `${webWatchId}:${watch.baselineHash ?? now}`,
                sourceOrigin: {
                  externalId: webWatchId,
                  title: watch.title || feed.title,
                  url: watch.url,
                  excerpt: summaryText.slice(0, 240),
                  confidence: 0.9,
                  capturedAtMs: now,
                },
              },
            ],
          });
        }

        const updated = this.deps.feeds.recordSyncOutcome(params.app.extensionId, feed.feedId, {
          status: 'ok',
          ingestedDelta: 0,
          error: null,
        }) ?? feed;
        return {
          feed: updated,
          ingestedCount: 0,
          pendingCount: this.deps.records.countPendingInbox(params.app.extensionId, feed.targetCollection),
          deduplicatedCount: 0,
          skippedReason: checkOutcome === 'baseline' ? 'baseline_recorded' : 'no_change',
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const errored = this.deps.feeds.recordSyncOutcome(params.app.extensionId, feed.feedId, {
          status: 'error',
          error: message,
        }) ?? feed;
        return {
          feed: errored,
          ingestedCount: 0,
          pendingCount: this.deps.records.countPendingInbox(params.app.extensionId, feed.targetCollection),
          deduplicatedCount: 0,
          skippedReason: 'sync_error',
        };
      }
    }

    // For event-driven connector / local / quick_capture feeds, refresh heartbeat timestamp cleanly.
    const updated = this.deps.feeds.recordSyncOutcome(params.app.extensionId, feed.feedId, {
      status: 'ok',
      ingestedDelta: 0,
      error: null,
    }) ?? feed;
    return {
      feed: updated,
      ingestedCount: 0,
      pendingCount: this.deps.records.countPendingInbox(params.app.extensionId, feed.targetCollection),
      deduplicatedCount: 0,
    };
  }

  reviewInboxRecord(params: {
    app: Pick<LocalApp, 'id' | 'extensionId' | 'workspaceRoot'>;
    collection: string;
    recordId: string;
    input: SpaceRecordReviewInput;
    ownerId?: string;
    locale?: 'zh' | 'en';
  }): SpaceRecordReviewResponse {
    const schema = resolveCollectionSchema(params.app.workspaceRoot, params.collection);
    const outcome = this.deps.records.review(
      params.app.extensionId,
      params.collection,
      params.recordId,
      params.input,
      schema,
    );

    let autonomyPromotion: SpaceRecordReviewResponse['autonomyPromotion'];
    const feedId = outcome.record.sourceOrigin?.feedId;
    if (!outcome.deduplicated && feedId) {
      const feed = this.deps.feeds.get(params.app.extensionId, feedId);
      const ownerId = params.ownerId ?? 'local-owner';
      if (feed && !feed.autoAccept) {
        if (params.input.decision === 'accept') {
          const { proposal } = recordProactiveApprovalForAutonomy({
            ownerId,
            kind: 'space_feed',
            projectId: `${params.app.id}:${feed.feedId}`,
            title: feed.title,
            risk: 'external_read',
            locale: params.locale,
          });
          if (proposal && proposal.status === 'pending') {
            autonomyPromotion = {
              proposalId: proposal.id,
              feedId: feed.feedId,
              title: proposal.title,
              summary: proposal.summary,
              consecutiveApprovals: proposal.consecutiveApprovals,
            };
          }
        } else {
          recordProactiveRejectionForAutonomy({
            ownerId,
            kind: 'space_feed',
            projectId: `${params.app.id}:${feed.feedId}`,
            title: feed.title,
          });
        }
      }
    }

    if (!outcome.deduplicated) {
      this.deps.emit?.('local_app.records.delta', {
        appId: params.app.id,
        extensionId: params.app.extensionId,
        collection: outcome.record.collection,
        recordId: outcome.record.recordId,
        version: outcome.record.version,
        reviewState: outcome.record.reviewState ?? 'accepted',
        pendingInboxCount: outcome.pendingInboxCount,
        record: outcome.record,
      });
    }

    return {
      record: outcome.record,
      deduplicated: outcome.deduplicated,
      pendingInboxCount: outcome.pendingInboxCount,
      ...(autonomyPromotion ? { autonomyPromotion } : {}),
    };
  }
}

export function mapSignalToCollectionData(
  signal: { title?: string; url?: string; summary?: string; date?: string; extra?: Record<string, unknown> },
  schema?: SpaceCollection,
): Record<string, unknown> {
  if (!schema) {
    return {
      ...(signal.title ? { title: signal.title } : {}),
      ...(signal.url ? { url: signal.url } : {}),
      ...(signal.summary ? { note: signal.summary } : {}),
      ...(signal.date ? { date: signal.date } : {}),
      ...(signal.extra ?? {}),
    };
  }

  const out: Record<string, unknown> = {};
  for (const field of schema.fields) {
    if (signal.extra && signal.extra[field.key] !== undefined) {
      out[field.key] = signal.extra[field.key];
      continue;
    }
    const lower = field.key.toLowerCase();
    if (field.type === 'string') {
      if ((lower.includes('title') || lower.includes('name') || lower.includes('merchant') || lower.includes('item')) && signal.title) {
        out[field.key] = signal.title;
      } else if ((lower.includes('url') || lower.includes('link') || lower.includes('source')) && signal.url) {
        out[field.key] = signal.url;
      } else if ((lower.includes('note') || lower.includes('summary') || lower.includes('excerpt') || lower.includes('body')) && signal.summary) {
        out[field.key] = signal.summary;
      } else if (field.default !== undefined) {
        out[field.key] = field.default;
      } else if (field.required) {
        out[field.key] = signal.title || signal.summary || signal.url || 'Untitled';
      }
    } else if (field.type === 'date') {
      if (signal.date) {
        out[field.key] = signal.date;
      } else if (field.required) {
        out[field.key] = new Date().toISOString().slice(0, 10);
      }
    } else if (field.type === 'boolean') {
      out[field.key] = typeof field.default === 'boolean' ? field.default : false;
    } else if (field.type === 'number') {
      if (typeof field.default === 'number') out[field.key] = field.default;
      else if (field.required) out[field.key] = 0;
    } else if (field.type === 'enum') {
      if (typeof field.default === 'string') out[field.key] = field.default;
      else if (field.required && field.values?.[0]) out[field.key] = field.values[0];
    }
  }
  return out;
}
