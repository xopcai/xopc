import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  getSqliteDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { SpaceBlueprintService } from '../blueprint-service.js';
import { SpaceFeedStore } from '../feed-store.js';
import { SpacesLayoutStore } from '../layout-store.js';
import { SpaceRecipeStore } from '../recipe-store.js';
import { SpaceRecordsStore } from '../records-store.js';
import { SpaceShareService } from '../share-service.js';
import type { LocalApp } from '../types.js';

function seedApp(tempDir: string, id: string, extensionId: string, name: string): LocalApp {
  const workspaceRoot = join(tempDir, extensionId);
  mkdirSync(join(workspaceRoot, 'ui'), { recursive: true });
  writeFileSync(
    join(workspaceRoot, 'xopc.extension.json'),
    JSON.stringify({
      id: extensionId,
      name,
      version: '1.0.0',
      ui: {
        main: 'ui/index.html',
        permissions: ['theme', 'storage'],
        collections: [
          {
            name: 'itinerary',
            title: '行程清单',
            fields: [
              { key: 'title', type: 'string', label: '项目', required: true },
              { key: 'amount', type: 'number', label: '花费' },
              { key: 'done', type: 'boolean', default: false },
            ],
          },
          {
            name: 'private_notes',
            title: '私密备忘',
            fields: [{ key: 'body', type: 'string', required: true }],
          },
        ],
        feeds: [
          {
            id: 'flight-watch',
            title: '机票盯盘',
            sourceKind: 'web_watch',
            targetCollection: 'itinerary',
            defaultUrl: 'https://flights.example.com/tyo?secret_token=private123',
            defaultMode: 'inbox',
          },
        ],
        recipes: [
          {
            id: 'analyze-trip',
            title: '预算统计',
            kind: 'records_analysis',
            targetCollection: 'itinerary',
          },
        ],
      },
    }),
    'utf8',
  );
  writeFileSync(
    join(workspaceRoot, 'ui', 'index.html'),
    '<!doctype html><html><body><main><h1>Trip</h1></main><script type="module" src="./app.js"></script></body></html>',
    'utf8',
  );
  writeFileSync(join(workspaceRoot, 'ui', 'styles.css'), 'body { margin: 0; }', 'utf8');
  writeFileSync(join(workspaceRoot, 'ui', 'app.js'), 'console.log("ready");', 'utf8');

  const db = getSqliteDatabase();
  const now = Date.now();
  const projectId = `proj-${id}`;
  db.prepare(`
    INSERT INTO projects (project_id, name, slug, status, workspace_root, created_at, updated_at)
    VALUES (?, ?, ?, 'active', ?, ?, ?)
  `).run(projectId, name, projectId, workspaceRoot, now, now);
  db.prepare(`
    INSERT INTO local_apps (
      app_id, extension_id, project_id, name, idea, status, workspace_root, preview_token,
      draft_version, active_version, created_at, updated_at, installed_at, installation_state, enabled
    ) VALUES (?, ?, ?, ?, 'trip idea', 'installed', ?, ?, 1, 1, ?, ?, ?, 'installed', 1)
  `).run(id, extensionId, projectId, name, workspaceRoot, `tok-${id}`, now, now, now);

  return {
    id,
    extensionId,
    projectId,
    name,
    idea: 'trip idea',
    status: 'installed',
    workspaceRoot,
    draftVersion: 1,
    activeVersion: 1,
    installationState: 'installed',
    enabled: true,
    createdAt: now,
    updatedAt: now,
    installedAt: now,
  };
}

describe('Living Spaces M3: sanitized blueprint Remix and lightweight shares', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-living-m3-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
  });

  afterEach(() => {
    resetXopcDatabaseSingletonForTest();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('exports strictly sanitized blueprints (zero user records/secrets), blocks unsafe imports, and imports with feeds/recipes disabled', async () => {
    const records = new SpaceRecordsStore();
    const layout = new SpacesLayoutStore();
    const feeds = new SpaceFeedStore();
    const recipes = new SpaceRecipeStore();
    const apps: LocalApp[] = [];

    const sourceApp = seedApp(tempDir, 'app-src', 'local-trip-src', '我的东京行程');
    apps.push(sourceApp);

    // Insert real sensitive user data and bind a real connector account ID.
    records.upsert(
      sourceApp.extensionId,
      'itinerary',
      { data: { title: '绝密机票确认号 PNR-998877', amount: 8888, done: true } },
      'user',
    );
    feeds.patch(
      sourceApp.id,
      sourceApp.extensionId,
      'flight-watch',
      { enabled: true, autoAccept: true, connectorAccountId: 'acct-secret-gmail-001' },
      feeds.listByApp(sourceApp.id, sourceApp.extensionId, sourceApp.workspaceRoot).declaredOnly[0],
    );

    const blueprints = new SpaceBlueprintService({
      localApps: {
        create: ({ name }) => {
          const nextId = `app-imp-${apps.length + 1}`;
          const nextExt = `local-imp-${apps.length + 1}`;
          const created = seedApp(tempDir, nextId, nextExt, name);
          apps.push(created);
          return created;
        },
        install: async () => {},
        records,
        layout,
        feeds,
        recipes,
      },
    });

    const exported = blueprints.exportBlueprint(sourceApp);
    const serialized = JSON.stringify(exported);
    expect(serialized).not.toContain('PNR-998877');
    expect(serialized).not.toContain('8888');
    expect(serialized).not.toContain('acct-secret-gmail-001');
    expect(serialized).not.toContain('secret_token=private123');
    expect(exported.feeds[0]?.defaultUrl).toBe('https://flights.example.com/tyo');
    expect(exported.sampleRecords.itinerary).toHaveLength(1);

    // Reject malicious blueprint containing inline script.
    await expect(
      blueprints.importBlueprint({
        blueprint: {
          ...exported,
          uiFiles: [{ path: 'ui/index.html', content: '<html><body><script>alert(1)</script></body></html>' }],
        },
        seedSampleRecords: true,
        autoPinDesktop: false,
      }),
    ).rejects.toThrow(/Inline <script>/i);

    // Valid import seeds synthetic sample records and keeps imported feeds/recipes strictly disabled!
    const imported = await blueprints.importBlueprint({
      blueprint: exported,
      name: '我的大阪 Remix',
      seedSampleRecords: true,
      autoPinDesktop: true,
    });
    expect(imported.seededSampleCount).toBe(2);
    expect(imported.registeredFeedCount).toBe(1);
    expect(imported.registeredRecipeCount).toBe(1);

    const impFeeds = feeds.listByApp(imported.appId, imported.extensionId).feeds;
    expect(impFeeds[0]?.enabled).toBe(false);
    expect(impFeeds[0]?.autoAccept).toBe(false);
    const impRecipes = recipes.listByApp(imported.appId, imported.extensionId).recipes;
    expect(impRecipes[0]?.enabled).toBe(false);
  });

  it('enforces field redactions on readonly shares, stages guest contributions in pending inbox, and honors revocation', () => {
    const records = new SpaceRecordsStore();
    const app = seedApp(tempDir, 'app-share', 'local-share-1', '家庭出行清单');
    records.upsert(app.extensionId, 'itinerary', { data: { title: '预订酒店', amount: 4200, done: true } }, 'user');
    records.upsert(app.extensionId, 'private_notes', { data: { body: '私人密码备忘' } }, 'user');

    const shares = new SpaceShareService({
      records,
      getAppById: (id) => (id === app.id ? app : null),
    });

    // 1. Readonly live share with 'amount' field redacted and 'private_notes' excluded.
    const readonlyShare = shares.createShare(app, {
      mode: 'readonly_live',
      allowedCollections: ['itinerary'],
      fieldRedactions: { itinerary: ['amount'] },
      contributeMode: 'pending',
    });
    const publicView = shares.readPublicShare(readonlyShare.token);
    expect(publicView.collections).toHaveLength(1);
    expect(publicView.collections[0]?.name).toBe('itinerary');
    expect(publicView.collections[0]?.records[0]?.data.title).toBe('预订酒店');
    expect(publicView.collections[0]?.records[0]?.data.amount).toBeUndefined();

    // Readonly link rejects guest writes.
    expect(() =>
      shares.submitGuestContribution(readonlyShare.token, {
        collection: 'itinerary',
        guestName: 'Alice',
        data: { title: '带充电宝' },
      }),
    ).toThrow(/read-only/i);

    // 2. Scoped contribute share stages guest submission into pending inbox with guestName attribution.
    const contribShare = shares.createShare(app, {
      mode: 'scoped_contribute',
      allowedCollections: ['itinerary'],
      fieldRedactions: {},
      contributeMode: 'pending',
    });

    // Unallowed collection is blocked.
    expect(() =>
      shares.submitGuestContribution(contribShare.token, {
        collection: 'private_notes',
        guestName: 'Bob',
        data: { body: 'sneaky' },
      }),
    ).toThrow(/not open/i);

    const submitted = shares.submitGuestContribution(contribShare.token, {
      collection: 'itinerary',
      guestName: '伴侣小王',
      data: { title: '记得带转换插头', done: false },
    });
    expect(submitted.reviewState).toBe('pending');
    expect(records.countPendingInbox(app.extensionId, 'itinerary')).toBe(1);
    const pendingRow = records.list(app.extensionId, 'itinerary', { reviewState: 'pending' }).records[0]!;
    expect(pendingRow.sourceOrigin?.sourceKind).toBe('guest_share');
    expect(pendingRow.sourceOrigin?.guestName).toBe('伴侣小王');

    // 3. Revoking share immediately invalidates token access.
    expect(shares.revokeShare(app.id, readonlyShare.share.id).revoked).toBe(true);
    expect(() => shares.readPublicShare(readonlyShare.token)).toThrow(/revoked/i);
  });
});
