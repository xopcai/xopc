import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  SpaceFeedDeclarationSchema,
  SpaceFeedIdSchema,
  SpaceFeedPatchSchema,
  type SpaceFeedBinding,
  type SpaceFeedDeclaration,
  type SpaceFeedListResponse,
  type SpaceFeedPatch,
  type SpaceFeedStatus,
} from '@xopcai/gateway-contract';

import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/index.js';

type FeedRow = {
  id: string;
  app_id: string;
  extension_id: string;
  feed_id: string;
  title: string;
  source_kind: SpaceFeedBinding['sourceKind'];
  target_collection: string;
  config_json: string;
  connector_account_id: string | null;
  web_watch_id: string | null;
  proactive_subscription_id: string | null;
  enabled: number;
  auto_accept: number;
  grant_revision: string | null;
  cursor_json: string | null;
  last_synced_at_ms: number | null;
  last_status: SpaceFeedStatus;
  last_error: string | null;
  items_ingested_today: number;
  day_bucket: string | null;
  created_at_ms: number;
  updated_at_ms: number;
};

function todayBucket(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function rowToBinding(row: FeedRow, nowMs = Date.now()): SpaceFeedBinding {
  const bucket = todayBucket(nowMs);
  const itemsToday = row.day_bucket === bucket ? Number(row.items_ingested_today ?? 0) : 0;
  return {
    id: row.id,
    appId: row.app_id,
    extensionId: row.extension_id,
    feedId: row.feed_id,
    title: row.title,
    sourceKind: row.source_kind,
    targetCollection: row.target_collection,
    config: parseJsonObject(row.config_json) as SpaceFeedBinding['config'],
    connectorAccountId: row.connector_account_id,
    webWatchId: row.web_watch_id,
    proactiveSubscriptionId: row.proactive_subscription_id,
    enabled: row.enabled === 1,
    autoAccept: row.auto_accept === 1,
    grantRevision: row.grant_revision,
    lastSyncedAtMs: row.last_synced_at_ms,
    lastStatus: row.last_status,
    lastError: row.last_error,
    itemsIngestedToday: itemsToday,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

export function readDeclaredFeedsFromManifestJson(manifestJson: string): SpaceFeedDeclaration[] {
  try {
    const parsed = JSON.parse(manifestJson) as { ui?: { feeds?: unknown } };
    if (!Array.isArray(parsed.ui?.feeds)) return [];
    const result: SpaceFeedDeclaration[] = [];
    for (const item of parsed.ui.feeds) {
      const checked = SpaceFeedDeclarationSchema.safeParse(item);
      if (checked.success) result.push(checked.data);
    }
    return result;
  } catch {
    return [];
  }
}

export function readDeclaredFeedsFromWorkspace(workspaceRoot: string): SpaceFeedDeclaration[] {
  const manifestPath = join(workspaceRoot, 'xopc.extension.json');
  if (!existsSync(manifestPath)) return [];
  try {
    return readDeclaredFeedsFromManifestJson(readFileSync(manifestPath, 'utf8'));
  } catch {
    return [];
  }
}

export class SpaceFeedStore {
  listByApp(appId: string, extensionId: string, workspaceRoot?: string): SpaceFeedListResponse {
    const db = getSqliteDatabase();
    const rows = db.prepare(`
      SELECT *
      FROM local_app_feeds
      WHERE app_id = ? OR extension_id = ?
      ORDER BY created_at_ms ASC, feed_id ASC
    `).all(appId, extensionId) as FeedRow[];

    const nowMs = Date.now();
    const feeds = rows.map((row) => rowToBinding(row, nowMs));
    const boundIds = new Set(feeds.map((item) => item.feedId));
    const declared = workspaceRoot ? readDeclaredFeedsFromWorkspace(workspaceRoot) : [];
    const declaredOnly = declared.filter((item) => !boundIds.has(item.id));
    return { appId, extensionId, feeds, declaredOnly };
  }

  get(extensionId: string, feedId: string): SpaceFeedBinding | null {
    const safeFeedId = SpaceFeedIdSchema.parse(feedId);
    const db = getSqliteDatabase();
    const row = db.prepare(`
      SELECT *
      FROM local_app_feeds
      WHERE extension_id = ? AND feed_id = ?
    `).get(extensionId, safeFeedId) as FeedRow | undefined;
    return row ? rowToBinding(row) : null;
  }

  listEnabledBySourceKind(sourceKind: SpaceFeedBinding['sourceKind']): SpaceFeedBinding[] {
    const db = getSqliteDatabase();
    const rows = db.prepare(`
      SELECT *
      FROM local_app_feeds
      WHERE source_kind = ? AND enabled = 1
      ORDER BY updated_at_ms DESC
    `).all(sourceKind) as FeedRow[];
    const nowMs = Date.now();
    return rows.map((row) => rowToBinding(row, nowMs));
  }

  ensureFromDeclaration(
    appId: string,
    extensionId: string,
    declaration: SpaceFeedDeclaration,
    options?: { enabled?: boolean; autoAccept?: boolean; configOverride?: Record<string, unknown> },
  ): SpaceFeedBinding {
    const safeDecl = SpaceFeedDeclarationSchema.parse(declaration);
    return runSqliteWriteTransaction(() => {
      const existing = this.get(extensionId, safeDecl.id);
      if (existing) return existing;

      const db = getSqliteDatabase();
      const now = Date.now();
      const id = `feed_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const config = {
        ...(safeDecl.connectorToolkit ? { connectorToolkit: safeDecl.connectorToolkit } : {}),
        ...(safeDecl.matchHint ? { matchHint: safeDecl.matchHint } : {}),
        ...(safeDecl.extractionPrompt ? { extractionPrompt: safeDecl.extractionPrompt } : {}),
        ...(safeDecl.defaultUrl ? { url: safeDecl.defaultUrl } : {}),
        ...(safeDecl.defaultIntervalMinutes ? { intervalMinutes: safeDecl.defaultIntervalMinutes } : {}),
        ...(safeDecl.dedupeFields ? { dedupeFields: safeDecl.dedupeFields } : {}),
        maxItemsPerDay: safeDecl.maxItemsPerDay,
        ...(options?.configOverride ?? {}),
      };
      const enabled = options?.enabled ? 1 : 0;
      const autoAccept = (options?.autoAccept ?? safeDecl.defaultMode === 'auto') ? 1 : 0;

      db.prepare(`
        INSERT INTO local_app_feeds (
          id, app_id, extension_id, feed_id, title, source_kind, target_collection,
          config_json, enabled, auto_accept, last_status, items_ingested_today, day_bucket,
          created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', 0, ?, ?, ?)
      `).run(
        id,
        appId,
        extensionId,
        safeDecl.id,
        safeDecl.title,
        safeDecl.sourceKind,
        safeDecl.targetCollection,
        JSON.stringify(config),
        enabled,
        autoAccept,
        todayBucket(now),
        now,
        now,
      );

      return this.get(extensionId, safeDecl.id)!;
    });
  }

  patch(
    appId: string,
    extensionId: string,
    feedId: string,
    rawPatch: SpaceFeedPatch,
    declarationFallback?: SpaceFeedDeclaration,
    extra?: { webWatchId?: string | null; proactiveSubscriptionId?: string | null; grantRevision?: string | null },
  ): SpaceFeedBinding {
    const safeFeedId = SpaceFeedIdSchema.parse(feedId);
    const patch = SpaceFeedPatchSchema.parse(rawPatch);

    return runSqliteWriteTransaction(() => {
      let current = this.get(extensionId, safeFeedId);
      if (!current) {
        if (!declarationFallback) {
          throw new Error(`Feed '${safeFeedId}' is not declared or configured for app '${appId}'`);
        }
        current = this.ensureFromDeclaration(appId, extensionId, declarationFallback);
      }

      const nextConfig: Record<string, unknown> = { ...current.config };
      if (patch.url !== undefined) nextConfig.url = patch.url;
      if (patch.condition !== undefined) nextConfig.condition = patch.condition;
      if (patch.intervalMinutes !== undefined) nextConfig.intervalMinutes = patch.intervalMinutes;
      if (patch.matchHint !== undefined) nextConfig.matchHint = patch.matchHint;
      if (patch.maxItemsPerDay !== undefined) nextConfig.maxItemsPerDay = patch.maxItemsPerDay;

      const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : (current.enabled ? 1 : 0);
      const nextAutoAccept = patch.autoAccept !== undefined ? (patch.autoAccept ? 1 : 0) : (current.autoAccept ? 1 : 0);
      const nextConnectorAccountId =
        patch.connectorAccountId !== undefined ? patch.connectorAccountId : (current.connectorAccountId ?? null);
      const nextWebWatchId = extra?.webWatchId !== undefined ? extra.webWatchId : (current.webWatchId ?? null);
      const nextSubId =
        extra?.proactiveSubscriptionId !== undefined
          ? extra.proactiveSubscriptionId
          : (current.proactiveSubscriptionId ?? null);
      const nextGrantRev =
        extra?.grantRevision !== undefined ? extra.grantRevision : (current.grantRevision ?? null);
      const nextStatus: SpaceFeedStatus =
        patch.enabled === false ? 'paused' : current.lastStatus === 'paused' && patch.enabled === true ? 'idle' : current.lastStatus;
      const now = Date.now();

      const db = getSqliteDatabase();
      db.prepare(`
        UPDATE local_app_feeds
        SET config_json = ?,
            connector_account_id = ?,
            web_watch_id = ?,
            proactive_subscription_id = ?,
            enabled = ?,
            auto_accept = ?,
            grant_revision = ?,
            last_status = ?,
            updated_at_ms = ?
        WHERE extension_id = ? AND feed_id = ?
      `).run(
        JSON.stringify(nextConfig),
        nextConnectorAccountId,
        nextWebWatchId,
        nextSubId,
        nextEnabled,
        nextAutoAccept,
        nextGrantRev,
        nextStatus,
        now,
        extensionId,
        safeFeedId,
      );

      return this.get(extensionId, safeFeedId)!;
    });
  }

  recordSyncOutcome(
    extensionId: string,
    feedId: string,
    outcome: {
      status: SpaceFeedStatus;
      ingestedDelta?: number;
      error?: string | null;
      cursor?: Record<string, unknown>;
      nowMs?: number;
    },
  ): SpaceFeedBinding | null {
    const safeFeedId = SpaceFeedIdSchema.parse(feedId);
    const now = outcome.nowMs ?? Date.now();
    const bucket = todayBucket(now);

    return runSqliteWriteTransaction(() => {
      const current = this.get(extensionId, safeFeedId);
      if (!current) return null;

      const delta = Math.max(0, Math.floor(outcome.ingestedDelta ?? 0));
      const nextToday = current.itemsIngestedToday + delta;
      const db = getSqliteDatabase();
      db.prepare(`
        UPDATE local_app_feeds
        SET last_synced_at_ms = ?,
            last_status = ?,
            last_error = ?,
            cursor_json = COALESCE(?, cursor_json),
            items_ingested_today = ?,
            day_bucket = ?,
            updated_at_ms = ?
        WHERE extension_id = ? AND feed_id = ?
      `).run(
        now,
        outcome.status,
        outcome.error ?? null,
        outcome.cursor ? JSON.stringify(outcome.cursor) : null,
        nextToday,
        bucket,
        now,
        extensionId,
        safeFeedId,
      );

      return this.get(extensionId, safeFeedId);
    });
  }
}
