import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import { SpaceBlueprintService } from '../../../../local-apps/blueprint-service.js';
import { SpaceFeedIngestionService } from '../../../../local-apps/feed-ingestion-service.js';
import { SpaceFeedStore } from '../../../../local-apps/feed-store.js';
import { SpacesLayoutStore } from '../../../../local-apps/layout-store.js';
import { MobileAppBuildCoordinator } from '../../../../local-apps/mobile-build-coordinator.js';
import { SpacePromotionService } from '../../../../local-apps/promotion-service.js';
import { SpaceRecipeExecutor } from '../../../../local-apps/recipe-executor.js';
import { SpaceRecipeStore } from '../../../../local-apps/recipe-store.js';
import { SpaceRecordsStore } from '../../../../local-apps/records-store.js';
import type { LocalAppService } from '../../../../local-apps/service.js';
import { SpaceShareService } from '../../../../local-apps/share-service.js';
import { evaluateSpaceGlances } from '../../../../local-apps/surfacing-evaluator.js';
import type { LocalApp } from '../../../../local-apps/types.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../../../../storage/sqlite/index.js';
import { createConversation } from '../../../../storage/sqlite/conversation-repository.js';
import { getSessionInputState } from '../../../../storage/sqlite/session-input-repository.js';
import { buckets } from '../../../rate-limit/index.js';
import type { GatewayService } from '../../../service.js';
import { SessionInputCoordinator } from '../../../service/session-input-coordinator.js';
import { createHonoApp } from '../../app.js';

afterEach(() => {
  closeXopcDatabase();
  buckets.resetAllForTests();
});

describe('local-app-spaces mobile creation routes (authenticated running Gateway)', () => {
  it('routes mobile-jobs, mobile-create, quick-settings, clear seed, and rollback through lazy bundles with auth', async () => {
    openXopcDatabase({ path: ':memory:' });
    const auth = { mode: 'token' as const, token: 'local-app-mobile-test-token' };

    const sampleApp = {
      id: 'app-1',
      extensionId: 'local-coffee-1234abcd',
      projectId: 'proj-1',
      name: '咖啡因追踪器',
      idea: '每天喝咖啡记杯数',
      status: 'installed',
      workspaceRoot: '/tmp/app-1',
      draftVersion: 1,
      activeVersion: 1,
      activeReleaseId: 'rel-1',
      installationState: 'installed',
      enabled: true,
      createdAt: 1,
      updatedAt: 2,
      icon: '☕️',
      accentPreset: 'clay',
      draftPreviewUrl: '/api/local-apps/preview/tok/draft/ui/index.html',
    };

    const sampleJob = {
      jobId: 'job-1',
      appId: 'app-1',
      extensionId: 'local-coffee-1234abcd',
      mode: 'create',
      stage: 'structure',
      progress: 0.32,
      label: '正在设计数据结构与页面布局…',
      previewMeta: { name: '咖啡因追踪器', icon: '☕️', collections: [] },
      pendingPermissions: [],
      suggestedRefinements: [],
      repairAttempts: 0,
      createdAtMs: 1,
      updatedAtMs: 2,
    };

    const service = {
      currentConfig: ConfigSchema.parse({ gateway: { auth } }),
      getResolvedAuth: () => auth,
      getEffectiveListenPort: () => 18790,
      emit: vi.fn(),
      localApps: {
        get: vi.fn((id: string) => (id === 'app-1' ? sampleApp : null)),
        findByExtensionId: vi.fn(() => null),
        updateQuickSettings: vi.fn(() => ({ ...sampleApp, name: '咖啡日志', accentPreset: 'emerald' })),
        clearSeedRecords: vi.fn(() => ({ appId: 'app-1', extensionId: sampleApp.extensionId, clearedCount: 3 })),
        rollbackToPrevious: vi.fn(async () => ({ ...sampleApp, activeReleaseId: 'rel-0' })),
      },
      mobileAppBuilds: {
        listActiveJobs: vi.fn(() => [sampleJob]),
        startMobileCreate: vi.fn(async () => ({ status: 'started', job: sampleJob })),
        confirmBlueprint: vi.fn(async () => sampleJob),
        confirmPermissionAndPublish: vi.fn(async () => ({ ...sampleJob, stage: 'ready', progress: 1 })),
        cancelJob: vi.fn(() => ({ cancelled: true, deletedDraft: true })),
        startMobileRefine: vi.fn(async () => ({
          appId: 'app-1',
          conversationId: 'conv-1',
          runId: 'run-1',
          job: sampleJob,
        })),
      },
    } as unknown as GatewayService;

    const app = createHonoApp({ service });
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Gateway address');
    const base = `http://127.0.0.1:${address.port}`;
    const headers = {
      Authorization: `Bearer ${auth.token}`,
      'Content-Type': 'application/json',
    };

    try {
      // Unauthenticated request is rejected
      expect((await fetch(`${base}/api/local-apps/mobile-jobs`)).status).toBe(401);

      // GET /api/local-apps/mobile-jobs
      const jobsRes = await fetch(`${base}/api/local-apps/mobile-jobs`, { headers });
      expect(jobsRes.status).toBe(200);
      expect(((await jobsRes.json()) as { jobs: unknown[] }).jobs).toHaveLength(1);

      // POST /api/local-apps/mobile-create
      const createRes = await fetch(`${base}/api/local-apps/mobile-create`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ idea: '每天喝咖啡记杯数', skipStoreMatch: true }),
      });
      expect(createRes.status).toBe(202);
      expect(((await createRes.json()) as { status: string }).status).toBe('started');

      // POST /api/local-apps/app-1/blueprint/confirm
      const bpRes = await fetch(`${base}/api/local-apps/app-1/blueprint/confirm`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ enabledFeatureIds: ['quick_entry'] }),
      });
      expect(bpRes.status).toBe(202);

      // POST /api/local-apps/app-1/mobile-publish
      const pubRes = await fetch(`${base}/api/local-apps/app-1/mobile-publish`, {
        method: 'POST',
        headers,
        body: '{}',
      });
      expect(pubRes.status).toBe(200);
      expect(((await pubRes.json()) as { job: { stage: string } }).job.stage).toBe('ready');

      // PATCH /api/local-apps/app-1/quick-settings
      const quickRes = await fetch(`${base}/api/local-apps/app-1/quick-settings`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ name: '咖啡日志', accentPreset: 'emerald' }),
      });
      expect(quickRes.status).toBe(200);
      expect(((await quickRes.json()) as { app: { name: string } }).app.name).toBe('咖啡日志');

      // DELETE /api/local-apps/app-1/records/seed
      const seedRes = await fetch(`${base}/api/local-apps/app-1/records/seed`, {
        method: 'DELETE',
        headers,
      });
      expect(seedRes.status).toBe(200);
      expect(((await seedRes.json()) as { clearedCount: number }).clearedCount).toBe(3);

      // POST /api/local-apps/app-1/rollback
      const rollbackRes = await fetch(`${base}/api/local-apps/app-1/rollback`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ releaseId: 'rel-0' }),
      });
      expect(rollbackRes.status).toBe(200);
      expect(((await rollbackRes.json()) as { app: { activeReleaseId: string } }).app.activeReleaseId).toBe('rel-0');

      // DELETE /api/local-apps/app-1/mobile-job
      const cancelRes = await fetch(`${base}/api/local-apps/app-1/mobile-job`, {
        method: 'DELETE',
        headers,
      });
      expect(cancelRes.status).toBe(200);
      expect(((await cancelRes.json()) as { cancelled: boolean }).cancelled).toBe(true);
    } finally {
      await new Promise<void>((done, reject) => server.close((error) => (error ? reject(error) : done())));
    }
  });

  it('queues POST /api/local-apps/:appId/mobile-refine through real SessionInputCoordinator and SQLite without 500', async () => {
    openXopcDatabase({ path: ':memory:' });
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'xopc-mobile-refine-it-'));
    const auth = { mode: 'token' as const, token: 'local-app-mobile-refine-token' };
    const conversation = createConversation({ agentId: 'coder', sourceChannel: 'webchat', name: '出行打包清单' }, workspaceRoot);

    const sampleApp = {
      id: 'app-1',
      extensionId: 'local-packing-1234abcd',
      projectId: 'proj-1',
      name: '出行打包清单',
      description: '出行打包清单',
      idea: '出行打包清单',
      status: 'installed',
      workspaceRoot,
      draftVersion: 1,
      activeVersion: 1,
      activeReleaseId: 'rel-1',
      installationState: 'installed',
      enabled: true,
      createdAt: 1,
      updatedAt: 2,
    };

    const localApps = {
      get: vi.fn((id: string) => (id === 'app-1' ? sampleApp : null)),
      findByExtensionId: vi.fn((extId: string) => (extId === sampleApp.extensionId ? sampleApp : null)),
      markCustomizedIfStore: vi.fn(),
      resolveDevelopmentConversation: vi.fn(() => conversation.key),
    } as unknown as LocalAppService;

    const executeStarted = vi.fn(async () => ({ status: 'success', summary: 'ok' }));
    const inputs = new SessionInputCoordinator({
      sessionExists: async (id) => id === conversation.key,
      execute: executeStarted,
      prepareAttachments: async (_id, attachments) => attachments,
      prepareContexts: async () => [],
      steer: async () => false,
      emit: vi.fn(),
    });

    const emit = vi.fn();
    const mobileAppBuilds = new MobileAppBuildCoordinator({
      localApps,
      submitSessionInput: (input) => inputs.submit(input),
      emit,
    });

    const service = {
      currentConfig: ConfigSchema.parse({ gateway: { auth } }),
      getResolvedAuth: () => auth,
      getEffectiveListenPort: () => 18790,
      emit,
      localApps,
      mobileAppBuilds,
      submitSessionInput: (input: Parameters<SessionInputCoordinator['submit']>[0]) => inputs.submit(input),
    } as unknown as GatewayService;

    const app = createHonoApp({ service });
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Gateway address');
    const base = `http://127.0.0.1:${address.port}`;

    try {
      const refineRes = await fetch(`${base}/api/local-apps/app-1/mobile-refine`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ instruction: '精简卡片布局' }),
      });

      expect(refineRes.status).toBe(202);
      const body = (await refineRes.json()) as { appId: string; conversationId: string; jobId: string; accepted: boolean };
      expect(body.appId).toBe('app-1');
      expect(body.conversationId).toBe(conversation.key);
      expect(body.jobId).toBeTruthy();
      expect(body.accepted).toBe(true);

      // Verify persisted session_inputs row passes strict TurnOrigin schema readback.
      const state = getSessionInputState(conversation.key);
      expect(state.conversationId).toBe(conversation.key);
      expect(executeStarted).toHaveBeenCalledTimes(1);
      expect(executeStarted.mock.calls[0]?.[0]).toMatchObject({
        conversationId: conversation.key,
        origin: { type: 'system', source: 'internal' },
      });
    } finally {
      await new Promise<void>((done, reject) => server.close((error) => (error ? reject(error) : done())));
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('routes Living Spaces M1 endpoints (promote, capture, inbox review, feeds, glances) through authenticated lazy bundles', async () => {
    openXopcDatabase({ path: ':memory:' });
    const auth = { mode: 'token' as const, token: 'living-spaces-m1-token' };
    const tempDir = mkdtempSync(join(tmpdir(), 'xopc-living-http-'));
    const records = new SpaceRecordsStore();
    const layout = new SpacesLayoutStore();
    const feeds = new SpaceFeedStore();
    const recipes = new SpaceRecipeStore();
    const emit = vi.fn();
    const apps: LocalApp[] = [];

    const createAppRow = (input: { name: string; idea: string; description?: string }): LocalApp => {
      const db = getSqliteDatabase();
      const now = Date.now();
      const id = `app-live-${apps.length + 1}`;
      const extensionId = `local-live-${apps.length + 1}`;
      const projectId = `proj-live-${apps.length + 1}`;
      const root = join(tempDir, extensionId);
      mkdirSync(join(root, 'ui'), { recursive: true });
      writeFileSync(
        join(root, 'xopc.extension.json'),
        JSON.stringify({ id: extensionId, name: input.name, version: '0.1.0', ui: { main: 'ui/index.html', permissions: ['theme', 'storage'] } }),
        'utf8',
      );
      writeFileSync(
        join(root, 'ui', 'index.html'),
        '<!doctype html><html><body><main>Space</main><script type="module" src="./app.js"></script></body></html>',
        'utf8',
      );
      writeFileSync(join(root, 'ui', 'app.js'), 'export {};', 'utf8');
      db.prepare(`
        INSERT INTO projects (project_id, name, slug, status, workspace_root, created_at, updated_at)
        VALUES (?, ?, ?, 'active', ?, ?, ?)
      `).run(projectId, input.name, projectId, root, now, now);
      db.prepare(`
        INSERT INTO local_apps (
          app_id, extension_id, project_id, name, idea, status, workspace_root, preview_token,
          draft_version, active_version, created_at, updated_at, installed_at, installation_state, enabled
        ) VALUES (?, ?, ?, ?, ?, 'installed', ?, ?, 1, 1, ?, ?, ?, 'installed', 1)
      `).run(id, extensionId, projectId, input.name, input.idea, root, `tok-${id}`, now, now, now);
      const created: LocalApp = {
        id,
        extensionId,
        projectId,
        name: input.name,
        idea: input.idea,
        status: 'installed',
        workspaceRoot: root,
        draftVersion: 1,
        activeVersion: 1,
        installationState: 'installed',
        enabled: true,
        createdAt: now,
        updatedAt: now,
        installedAt: now,
      };
      apps.push(created);
      return created;
    };

    const feedIngestion = new SpaceFeedIngestionService({ feeds, records, emit });
    const recipeExecutor = new SpaceRecipeExecutor({ recipes, records, emit });
    const blueprints = new SpaceBlueprintService({
      localApps: {
        create: createAppRow,
        install: async () => {},
        records,
        layout,
        feeds,
        recipes,
      },
      emit,
    });
    const shares = new SpaceShareService({
      records,
      getAppById: (id) => apps.find((a) => a.id === id) ?? null,
      emit,
    });
    const promotion = new SpacePromotionService({
      localApps: {
        list: () => apps,
        get: (id) => apps.find((a) => a.id === id) ?? null,
        findByExtensionId: (extId) => apps.find((a) => a.extensionId === extId) ?? null,
        create: createAppRow,
        install: async () => {},
        records,
        layout,
        feeds,
      },
      emit,
    });

    const service = {
      currentConfig: ConfigSchema.parse({ gateway: { auth } }),
      getResolvedAuth: () => auth,
      getEffectiveListenPort: () => 18790,
      emit,
      localApps: {
        list: () => apps,
        get: (id: string) => apps.find((a) => a.id === id) ?? null,
        findByExtensionId: (extId: string) => apps.find((a) => a.extensionId === extId) ?? null,
        records,
        layout,
        feeds,
        feedIngestion,
        recipes,
        recipeExecutor,
        blueprints,
        shares,
        promotion,
        getGlances: () => evaluateSpaceGlances({ apps, layoutStore: layout, recordsStore: records }),
      },
    } as unknown as GatewayService;

    const app = createHonoApp({ service });
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Gateway address');
    const base = `http://127.0.0.1:${address.port}`;
    const headers = {
      Authorization: `Bearer ${auth.token}`,
      'Content-Type': 'application/json',
    };

    try {
      // Unauthenticated request rejected
      expect((await fetch(`${base}/api/spaces/glances`)).status).toBe(401);

      // 1. POST /api/local-apps/promote (browser tabs -> seeded Space)
      const promoRes = await fetch(`${base}/api/local-apps/promote`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sourceKind: 'browser_tabs',
          title: '东京 5 日行程',
          preferStoreMatch: false,
          payload: {
            kind: 'browser_tabs',
            tabs: [
              { url: 'https://example.com/tokyo-a', title: '浅草寺攻略', excerpt: '上午去人少' },
              { url: 'https://example.com/tokyo-b', title: '涩谷展望台', excerpt: '需提前预约日落票' },
            ],
          },
        }),
      });
      expect(promoRes.status).toBe(201);
      const promoted = (await promoRes.json()) as { appId: string; extensionId: string; seededRecordCount: number; configuredFeedCount: number };
      expect(promoted.seededRecordCount).toBe(2);
      expect(promoted.configuredFeedCount).toBe(2);

      // 2. POST /api/local-apps/capture (quick capture -> pending inbox)
      const capRes = await fetch(`${base}/api/local-apps/capture`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          appId: promoted.appId,
          channel: 'chrome_extension',
          title: '银座拉面推荐',
          url: 'https://example.com/tokyo-ramen',
          text: '午市排队约 20 分钟',
          reviewState: 'pending',
        }),
      });
      expect(capRes.status).toBe(201);
      const captured = (await capRes.json()) as { recordId: string; collection: string; pendingInboxCount: number };
      expect(captured.pendingInboxCount).toBe(1);

      // 3. GET /api/local-apps/:appId/records/:collection?reviewState=pending
      const pendingRes = await fetch(
        `${base}/api/local-apps/${promoted.appId}/records/${captured.collection}?reviewState=pending`,
        { headers },
      );
      expect(pendingRes.status).toBe(200);
      const pendingBody = (await pendingRes.json()) as { records: Array<{ recordId: string }>; pendingInboxCount: number };
      expect(pendingBody.records).toHaveLength(1);
      expect(pendingBody.pendingInboxCount).toBe(1);

      // 4. GET /api/spaces/glances
      const glancesRes = await fetch(`${base}/api/spaces/glances`, { headers });
      expect(glancesRes.status).toBe(200);
      const glancesBody = (await glancesRes.json()) as { glances: Array<{ appId: string; pendingInboxCount: number }> };
      expect(glancesBody.glances[0]?.appId).toBe(promoted.appId);
      expect(glancesBody.glances[0]?.pendingInboxCount).toBe(1);

      // 5. POST /api/local-apps/:appId/records/:collection/:recordId/review
      const reviewRes = await fetch(
        `${base}/api/local-apps/${promoted.appId}/records/${captured.collection}/${captured.recordId}/review`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ decision: 'accept' }),
        },
      );
      expect(reviewRes.status).toBe(200);
      expect(((await reviewRes.json()) as { pendingInboxCount: number }).pendingInboxCount).toBe(0);

      // 6. GET / PATCH / POST sync on /api/local-apps/:appId/feeds
      const feedsRes = await fetch(`${base}/api/local-apps/${promoted.appId}/feeds`, { headers });
      expect(feedsRes.status).toBe(200);
      const feedsBody = (await feedsRes.json()) as { feeds: Array<{ feedId: string }> };
      expect(feedsBody.feeds.length).toBeGreaterThanOrEqual(2);

      const patchFeedRes = await fetch(`${base}/api/local-apps/${promoted.appId}/feeds/quick-clip`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ enabled: true, autoAccept: true }),
      });
      expect(patchFeedRes.status).toBe(200);
      expect(((await patchFeedRes.json()) as { feed: { autoAccept: boolean } }).feed.autoAccept).toBe(true);

      const syncFeedRes = await fetch(`${base}/api/local-apps/${promoted.appId}/feeds/quick-clip/sync`, {
        method: 'POST',
        headers,
      });
      expect(syncFeedRes.status).toBe(200);

      // 7. M2 routes: declare & enable a decision_pack_draft recipe, run it, review pack, query memory-slices
      recipes.ensureFromDeclaration(promoted.appId, promoted.extensionId, {
        id: 'draft-trip-email',
        title: '起草行程确认邮件',
        kind: 'decision_pack_draft',
        targetCollection: captured.collection,
        triggers: ['manual'],
        allowedWriteActions: ['cli:gmail.send_draft'],
        maxCostMicroUsd: 200_000,
      });

      const listRecipesRes = await fetch(`${base}/api/local-apps/${promoted.appId}/recipes`, { headers });
      expect(listRecipesRes.status).toBe(200);
      expect(((await listRecipesRes.json()) as { recipes: unknown[] }).recipes).toHaveLength(1);

      const patchRecipeRes = await fetch(`${base}/api/local-apps/${promoted.appId}/recipes/draft-trip-email`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ enabled: true }),
      });
      expect(patchRecipeRes.status).toBe(200);

      const runRecipeRes = await fetch(`${base}/api/local-apps/${promoted.appId}/recipes/draft-trip-email/runs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ input: { note: 'confirm hotel' } }),
      });
      expect(runRecipeRes.status).toBe(200);
      const runBody = (await runRecipeRes.json()) as { run: { status: string; decisionPackId: string } };
      expect(runBody.run.status).toBe('succeeded');
      expect(runBody.run.decisionPackId).toBeTruthy();

      const runsRes = await fetch(`${base}/api/local-apps/${promoted.appId}/recipe-runs`, { headers });
      expect(runsRes.status).toBe(200);
      expect(((await runsRes.json()) as { runs: unknown[] }).runs).toHaveLength(1);

      const packsRes = await fetch(`${base}/api/local-apps/${promoted.appId}/decision-packs?status=pending`, { headers });
      expect(packsRes.status).toBe(200);
      const packsBody = (await packsRes.json()) as { packs: Array<{ id: string; digest: string }>; pendingCount: number };
      expect(packsBody.pendingCount).toBe(1);

      const reviewPackRes = await fetch(
        `${base}/api/local-apps/${promoted.appId}/decision-packs/${packsBody.packs[0]!.id}/review`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ decision: 'approve', digest: packsBody.packs[0]!.digest }),
        },
      );
      expect(reviewPackRes.status).toBe(200);
      expect(((await reviewPackRes.json()) as { pendingCount: number }).pendingCount).toBe(0);

      const memRes = await fetch(
        `${base}/api/local-apps/${promoted.appId}/memory-slices?slices=preferences.diet,finance.currency`,
        { headers },
      );
      expect(memRes.status).toBe(200);
      expect(((await memRes.json()) as { grantedSlices: string[] }).grantedSlices).toEqual([
        'preferences.diet',
        'finance.currency',
      ]);

      // 8. M3 routes: blueprint export/import + authenticated share create/list/revoke + public token-gated read & guest contribute
      const exportRes = await fetch(`${base}/api/local-apps/${promoted.appId}/blueprint/export`, { headers });
      expect(exportRes.status).toBe(200);
      const exportedBp = ((await exportRes.json()) as { blueprint: Record<string, unknown> }).blueprint;
      expect(JSON.stringify(exportedBp)).not.toContain('浅草寺攻略');

      const importRes = await fetch(`${base}/api/local-apps/blueprint/import`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ blueprint: exportedBp, name: '东京蓝图 Remix', seedSampleRecords: true }),
      });
      expect(importRes.status).toBe(201);
      expect(((await importRes.json()) as { name: string }).name).toBe('东京蓝图 Remix');

      const shareCreateRes = await fetch(`${base}/api/local-apps/${promoted.appId}/shares`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode: 'scoped_contribute',
          allowedCollections: [captured.collection],
          fieldRedactions: {},
          contributeMode: 'pending',
          expiresInHours: 24,
        }),
      });
      expect(shareCreateRes.status).toBe(201);
      const createdShare = (await shareCreateRes.json()) as { share: { id: string }; publicApiPath: string };

      // Public GET without Bearer token succeeds via high-entropy share token!
      const publicGetRes = await fetch(`${base}${createdShare.publicApiPath}`);
      expect(publicGetRes.status).toBe(200);
      expect(((await publicGetRes.json()) as { mode: string }).mode).toBe('scoped_contribute');

      // Public guest contribution without Bearer token succeeds into pending inbox!
      const publicPostRes = await fetch(`${base}${createdShare.publicApiPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          collection: captured.collection,
          guestName: '同行好友',
          data: { title: '补充：上野公园' },
        }),
      });
      expect(publicPostRes.status).toBe(201);
      expect(((await publicPostRes.json()) as { reviewState: string }).reviewState).toBe('pending');

      // Owner revokes share -> public endpoint immediately returns 404!
      const revokeRes = await fetch(`${base}/api/local-apps/${promoted.appId}/shares/${createdShare.share.id}`, {
        method: 'DELETE',
        headers,
      });
      expect(revokeRes.status).toBe(200);
      expect((await fetch(`${base}${createdShare.publicApiPath}`)).status).toBe(404);
    } finally {
      await new Promise<void>((done, reject) => server.close((error) => (error ? reject(error) : done())));
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
