import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import { MobileAppBuildCoordinator } from '../../../../local-apps/mobile-build-coordinator.js';
import type { LocalAppService } from '../../../../local-apps/service.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../../storage/sqlite/connection.js';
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
});
