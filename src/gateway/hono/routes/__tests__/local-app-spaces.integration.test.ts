import { once } from 'node:events';

import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/connection.js';
import { buckets } from '../../../rate-limit/index.js';
import type { GatewayService } from '../../../service.js';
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
});
