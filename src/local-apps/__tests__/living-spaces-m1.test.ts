import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  getSqliteDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { SpaceFeedIngestionService } from '../feed-ingestion-service.js';
import { SpaceFeedStore } from '../feed-store.js';
import { SpacesLayoutStore } from '../layout-store.js';
import { SpacePromotionService } from '../promotion-service.js';
import { SpaceRecordsStore } from '../records-store.js';
import { evaluateSpaceGlances } from '../surfacing-evaluator.js';
import type { LocalApp } from '../types.js';

function seedLocalAppRow(app: { id: string; extensionId: string; projectId: string; name: string; workspaceRoot: string }): LocalApp {
  const db = getSqliteDatabase();
  const now = Date.now();
  db.prepare(`
    INSERT INTO projects (project_id, name, slug, status, workspace_root, created_at, updated_at)
    VALUES (?, ?, ?, 'active', ?, ?, ?)
  `).run(app.projectId, app.name, app.projectId, app.workspaceRoot, now, now);
  db.prepare(`
    INSERT INTO local_apps (
      app_id, extension_id, project_id, name, idea, status, workspace_root, preview_token,
      draft_version, active_version, created_at, updated_at, installed_at, installation_state, enabled
    ) VALUES (?, ?, ?, ?, 'test idea', 'installed', ?, ?, 1, 1, ?, ?, ?, 'installed', 1)
  `).run(app.id, app.extensionId, app.projectId, app.name, app.workspaceRoot, `tok-${app.id}`, now, now, now);
  return {
    id: app.id,
    extensionId: app.extensionId,
    projectId: app.projectId,
    name: app.name,
    idea: 'test idea',
    status: 'installed',
    workspaceRoot: app.workspaceRoot,
    draftVersion: 1,
    activeVersion: 1,
    installationState: 'installed',
    enabled: true,
    createdAt: now,
    updatedAt: now,
    installedAt: now,
  };
}

describe('Living Spaces M1: inbox records, feeds, promotion, and surfacing glances', () => {
  let tempDir: string;
  let workspaceRoot: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-living-m1-'));
    workspaceRoot = join(tempDir, 'travel-app');
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(
      join(workspaceRoot, 'xopc.extension.json'),
      JSON.stringify({
        id: 'local-travel-1',
        name: '东京 5 日自由行',
        version: '1.0.0',
        ui: {
          main: 'ui/index.html',
          permissions: ['theme', 'storage'],
          collections: [
            {
              name: 'watches',
              title: '机票价格追踪',
              fields: [
                { key: 'title', type: 'string', required: true },
                { key: 'url', type: 'string' },
                { key: 'note', type: 'string' },
                { key: 'date', type: 'date' },
              ],
            },
          ],
          feeds: [
            {
              id: 'flight-watch',
              title: '机票价格盯盘',
              sourceKind: 'web_watch',
              targetCollection: 'watches',
              defaultUrl: 'https://example.com/flights/tyo',
              defaultIntervalMinutes: 60,
              defaultMode: 'inbox',
              maxItemsPerDay: 5,
            },
          ],
        },
      }),
      'utf8',
    );
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
  });

  afterEach(() => {
    resetXopcDatabaseSingletonForTest();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('ingests feed items into pending inbox with dedupe/quota and triggers graduated autonomy after 3 accepts', () => {
    const app = seedLocalAppRow({
      id: 'app-travel-1',
      extensionId: 'local-travel-1',
      projectId: 'proj-travel-1',
      name: '东京 5 日自由行',
      workspaceRoot,
    });
    const records = new SpaceRecordsStore();
    const feeds = new SpaceFeedStore();
    const events: Array<{ event: string; payload: unknown }> = [];
    const ingestion = new SpaceFeedIngestionService({
      feeds,
      records,
      emit: (event, payload) => events.push({ event, payload }),
    });

    const listedFeeds = feeds.listByApp(app.id, app.extensionId, workspaceRoot);
    expect(listedFeeds.declaredOnly).toHaveLength(1);

    feeds.patch(app.id, app.extensionId, 'flight-watch', { enabled: true, maxItemsPerDay: 4 }, listedFeeds.declaredOnly[0]);

    const batch = ingestion.ingestBatch({
      app,
      feedId: 'flight-watch',
      items: [
        { data: { title: 'ANA 降价至 ¥2180', url: 'https://example.com/1' }, sourceOrigin: { externalId: 'e1', title: 'ANA' } },
        { data: { title: 'ANA 降价至 ¥2180', url: 'https://example.com/1' }, sourceOrigin: { externalId: 'e1', title: 'ANA' } }, // duplicate
        { data: { title: 'JAL 降价至 ¥2350', url: 'https://example.com/2' }, sourceOrigin: { externalId: 'e2', title: 'JAL' } },
        { data: { title: 'ZIPAIR ¥1690', url: 'https://example.com/3' }, sourceOrigin: { externalId: 'e3', title: 'ZIPAIR' } },
        { data: { title: '国航 ¥2400', url: 'https://example.com/4' }, sourceOrigin: { externalId: 'e4', title: 'CA' } },
        { data: { title: '超出每日配额', url: 'https://example.com/5' }, sourceOrigin: { externalId: 'e5', title: 'OVER' } },
      ],
    });

    expect(batch.ingestedCount).toBe(4);
    expect(batch.deduplicatedCount).toBe(1);
    expect(batch.pendingCount).toBe(4);
    expect(batch.skippedReason).toBe('daily_quota_reached');

    // Default list only returns accepted records, while reporting pendingInboxCount.
    const defaultList = records.list(app.extensionId, 'watches');
    expect(defaultList.records).toHaveLength(0);
    expect(defaultList.pendingInboxCount).toBe(4);

    const pendingList = records.list(app.extensionId, 'watches', { reviewState: 'pending' });
    expect(pendingList.records).toHaveLength(4);
    expect(pendingList.records[0]?.sourceOrigin?.feedId).toBe('flight-watch');

    // Accepting 3 consecutive items triggers graduated-autonomy auto-accept promotion proposal.
    const r1 = ingestion.reviewInboxRecord({
      app,
      collection: 'watches',
      recordId: pendingList.records[0]!.recordId,
      input: { decision: 'accept', clientMutationId: 'mut-1' },
      locale: 'zh',
    });
    expect(r1.autonomyPromotion).toBeUndefined();
    expect(r1.pendingInboxCount).toBe(3);

    // Idempotent replay of clientMutationId does not double-count streak.
    const r1Replay = ingestion.reviewInboxRecord({
      app,
      collection: 'watches',
      recordId: pendingList.records[0]!.recordId,
      input: { decision: 'accept', clientMutationId: 'mut-1' },
      locale: 'zh',
    });
    expect(r1Replay.deduplicated).toBe(true);

    const r2 = ingestion.reviewInboxRecord({
      app,
      collection: 'watches',
      recordId: pendingList.records[1]!.recordId,
      input: { decision: 'accept' },
      locale: 'zh',
    });
    expect(r2.autonomyPromotion).toBeUndefined();

    const r3 = ingestion.reviewInboxRecord({
      app,
      collection: 'watches',
      recordId: pendingList.records[2]!.recordId,
      input: { decision: 'accept', patchData: { note: '已核对含税价' } },
      locale: 'zh',
    });
    expect(r3.record.reviewState).toBe('accepted');
    expect(r3.record.data.note).toBe('已核对含税价');
    expect(r3.autonomyPromotion).toBeDefined();
    expect(r3.autonomyPromotion?.feedId).toBe('flight-watch');
    expect(r3.autonomyPromotion?.consecutiveApprovals).toBe(3);
    expect(events.some((e) => e.event === 'local_app.feed.status')).toBe(true);
  });

  it('syncs a web_watch feed end-to-end: baseline first, then detects change into pending inbox', async () => {
    const app = seedLocalAppRow({
      id: 'app-watch-1',
      extensionId: 'local-travel-1',
      projectId: 'proj-watch-1',
      name: '东京 5 日自由行',
      workspaceRoot,
    });
    const records = new SpaceRecordsStore();
    const feeds = new SpaceFeedStore();
    let pageBody = '<html><title>Tokyo Flights</title><body><p>Current price: 3200 CNY</p></body></html>';
    const ingestion = new SpaceFeedIngestionService({
      feeds,
      records,
      fetchWebWatchPage: async () => ({ text: pageBody, contentType: 'text/html' }),
    });

    const decl = feeds.listByApp(app.id, app.extensionId, workspaceRoot).declaredOnly[0]!;
    feeds.patch(app.id, app.extensionId, 'flight-watch', { enabled: true }, decl);

    const first = await ingestion.syncFeedNow({ app, feedId: 'flight-watch', bypassCooldown: true });
    expect(first.ingestedCount).toBe(0);
    expect(first.skippedReason).toBe('baseline_recorded');

    pageBody = '<html><title>Tokyo Flights</title><body><p>Flash Sale price: 1980 CNY</p></body></html>';
    const second = await ingestion.syncFeedNow({ app, feedId: 'flight-watch', bypassCooldown: true });
    expect(second.ingestedCount).toBe(1);
    expect(second.pendingCount).toBe(1);

    const pending = records.list(app.extensionId, 'watches', { reviewState: 'pending' });
    expect(pending.records).toHaveLength(1);
    expect(pending.records[0]?.sourceOrigin?.url).toBe('https://example.com/flights/tyo');
  });

  it('promotes browser tabs into a seeded Space, supports deduplicated quick capture, and evaluates glances', async () => {
    const records = new SpaceRecordsStore();
    const layout = new SpacesLayoutStore();
    const feeds = new SpaceFeedStore();
    const createdApps: LocalApp[] = [];

    const promoService = new SpacePromotionService({
      localApps: {
        list: () => createdApps,
        get: (id) => createdApps.find((a) => a.id === id) ?? null,
        findByExtensionId: (extId) => createdApps.find((a) => a.extensionId === extId) ?? null,
        create: ({ name }) => {
          const id = `app-promo-${createdApps.length + 1}`;
          const extId = `local-promo-${createdApps.length + 1}`;
          const root = join(tempDir, extId);
          mkdirSync(root, { recursive: true });
          writeFileSync(
            join(root, 'xopc.extension.json'),
            JSON.stringify({ id: extId, name, version: '0.1.0', ui: { main: 'ui/index.html', permissions: ['theme', 'storage'] } }),
            'utf8',
          );
          const seeded = seedLocalAppRow({ id, extensionId: extId, projectId: `proj-${id}`, name, workspaceRoot: root });
          createdApps.push(seeded);
          return seeded;
        },
        install: async () => {},
        records,
        layout,
        feeds,
      },
    });

    const promoted = await promoService.promote({
      sourceKind: 'browser_tabs',
      title: '京都赏枫攻略',
      payload: {
        kind: 'browser_tabs',
        tabs: [
          { url: 'https://example.com/kyoto-1', title: '岚山小火车预约', excerpt: '提前 30 天抢票' },
          { url: 'https://example.com/kyoto-2', title: '清水寺夜枫时间', excerpt: '11月中旬开放' },
        ],
      },
      autoPinDesktop: true,
      preferStoreMatch: false,
    });

    expect(promoted.seededRecordCount).toBe(2);
    expect(promoted.configuredFeedCount).toBe(2);
    expect(layout.getLayout().desktopPins).toContain(promoted.extensionId);

    const captured1 = promoService.capture({
      appId: promoted.appId,
      channel: 'chrome_extension',
      title: '伏见稻荷美食',
      url: 'https://example.com/kyoto-food',
      text: '千本鸟居周边推荐',
      reviewState: 'pending',
    });
    expect(captured1.deduplicated).toBe(false);
    expect(captured1.pendingInboxCount).toBe(1);

    const capturedDup = promoService.capture({
      appId: promoted.appId,
      channel: 'chrome_extension',
      title: '伏见稻荷美食',
      url: 'https://example.com/kyoto-food',
      reviewState: 'pending',
    });
    expect(capturedDup.deduplicated).toBe(true);

    const glances = evaluateSpaceGlances({
      apps: createdApps,
      layoutStore: layout,
      recordsStore: records,
    });
    expect(glances.glances).toHaveLength(1);
    expect(glances.glances[0]?.pendingInboxCount).toBe(1);
    expect(glances.glances[0]?.reasonBadge).toBe('1 条待确认');
    expect(glances.glances[0]?.previewItems).toHaveLength(2);
    expect(glances.recommendedMobileDynamicAppId).toBe(promoted.appId);
  });
});
