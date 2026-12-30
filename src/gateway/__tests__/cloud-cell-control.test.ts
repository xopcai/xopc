import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { saveAutomation } from '../../automations/storage/index.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import {
  CloudCellControlServer,
  CloudCellState,
  cloudCellActivityMiddleware,
  createCloudCellControlApp,
  defaultNextWakeAtMs,
} from '../cloud-cell/cloud-cell-control.js';
import {
  __resetCloudCellModelAuthForTests,
  getCloudCellModelRouterUrl,
  getCloudCellOAuthTokenRecord,
} from '../cloud-cell/cloud-cell-model-auth.js';

describe('Cloud Cell internal control plane & two-phase quiesce', () => {
  it('reports liveness, readiness, status, blocks quiesce when active runs exist unless forced, and checkpoints WAL', async () => {
    let now = 10_000;
    let activeRuns = 1;
    const checkpointStorage = vi.fn(() => true);
    const state = new CloudCellState(() => now);
    const env: NodeJS.ProcessEnv = {
      XOPC_CLOUD_CELL: 'true',
      XOPC_CLOUD_TENANT_ID: 'ws_1',
      XOPC_CLOUD_INSTANCE_ID: 'cw_ws_1:cell',
      XOPC_CLOUD_GENERATION: '4',
      XOPC_CLOUD_CONTROL_TOKEN: 'ctrl-secret-123',
    };

    const control = createCloudCellControlApp({
      state,
      env,
      hooks: {
        getActiveRunsCount: () => activeRuns,
        getActiveConnectionsCount: () => 2,
        getNextWakeAtMs: () => 99_000,
        checkpointStorage,
      },
    });

    // Liveness is open; status/quiesce enforce control token
    expect((await control.request('/internal/liveness')).status).toBe(200);
    expect((await control.request('/internal/status')).status).toBe(401);

    const authHeaders = { authorization: 'Bearer ctrl-secret-123', 'content-type': 'application/json' };
    expect((await control.request('/internal/readiness', { headers: authHeaders })).status).toBe(200);

    const statusRes = await control.request('/internal/status', { headers: authHeaders });
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({
      ok: true,
      tenantId: 'ws_1',
      instanceId: 'cw_ws_1:cell',
      generation: 4,
      quiescing: false,
      activeRuns: 1,
      activeConnections: 2,
      nextWakeAtMs: 99_000,
    });

    // Quiesce refuses with 409 while an agent run is active
    const busyRes = await control.request('/internal/quiesce', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ drainTimeoutMs: 50 }),
    });
    expect(busyRes.status).toBe(409);
    expect(state.isQuiescing).toBe(false);

    // Once active run completes, quiesce succeeds, checkpoints WAL, and rejects new requests with 503
    activeRuns = 0;
    now = 15_000;
    const quiesceRes = await control.request('/internal/quiesce', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ drainTimeoutMs: 100, reason: 'idle_timeout' }),
    });
    expect(quiesceRes.status).toBe(200);
    expect(await quiesceRes.json()).toMatchObject({
      ok: true,
      quiesced: true,
      drained: true,
      walCheckpointed: true,
      nextWakeAtMs: 99_000,
    });
    expect(checkpointStorage).toHaveBeenCalledTimes(1);

    // Readiness flips to 503 once quiescing
    expect((await control.request('/internal/readiness', { headers: authHeaders })).status).toBe(503);

    // Activity middleware rejects subsequent traffic with 503 cell_quiescing
    const app = new Hono();
    app.use('*', cloudCellActivityMiddleware(state, env));
    app.get('/api/ping', (c) => c.json({ ok: true }));
    const blocked = await app.request('/api/ping');
    expect(blocked.status).toBe(503);
    expect(await blocked.json()).toMatchObject({ code: 'cell_quiescing' });
  });

  it('fails closed on protected internal routes when XOPC_CLOUD_CONTROL_TOKEN is missing', async () => {
    const control = createCloudCellControlApp({
      env: { XOPC_CLOUD_CELL: 'true' },
    });

    expect((await control.request('/internal/liveness')).status).toBe(200);
    expect((await control.request('/internal/readiness')).status).toBe(503);
    expect((await control.request('/internal/status')).status).toBe(503);
    expect(
      (await control.request('/internal/quiesce', { method: 'POST', body: '{}' })).status,
    ).toBe(503);

    const server = new CloudCellControlServer();
    await expect(
      server.start({ host: '127.0.0.1', port: 0, env: { XOPC_CLOUD_CELL: 'true' } }),
    ).rejects.toThrow(/XOPC_CLOUD_CONTROL_TOKEN/);
  });

  it('does not reset lastActivity when /health is probed', async () => {
    let now = 10_000;
    const state = new CloudCellState(() => now);
    const env: NodeJS.ProcessEnv = { XOPC_CLOUD_CELL: 'true' };
    const app = new Hono();
    app.use('*', cloudCellActivityMiddleware(state, env));
    app.get('/health', (c) => c.json({ status: 'ok', ready: true }));
    app.get('/api/ping', (c) => c.json({ ok: true }));

    now = 50_000;
    expect((await app.request('/health')).status).toBe(200);
    expect(state.lastActivity).toBe(10_000);

    expect((await app.request('/api/ping')).status).toBe(200);
    expect(state.lastActivity).toBe(50_000);
  });

  it('accepts POST /internal/model-token with control token and bypasses activity tracking on /internal/*', async () => {
    const prevCell = process.env.XOPC_CLOUD_CELL;
    process.env.XOPC_CLOUD_CELL = 'true';
    __resetCloudCellModelAuthForTests();
    try {
      let now = 10_000;
      const state = new CloudCellState(() => now);
      const env: NodeJS.ProcessEnv = {
        XOPC_CLOUD_CELL: 'true',
        XOPC_CLOUD_CONTROL_TOKEN: 'ctrl-secret-999',
      };
      const control = createCloudCellControlApp({ state, env });
      const app = new Hono();
      app.use('*', cloudCellActivityMiddleware(state, env));
      app.route('/', control);

      now = 80_000;
      const unauth = await app.request('/internal/model-token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'tok-123' }),
      });
      expect(unauth.status).toBe(401);
      expect(state.lastActivity).toBe(10_000);

      const ok = await app.request('/internal/model-token', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ctrl-secret-999',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          token: 'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjQ3OTAwMDAwMDB9.sig',
          routerUrl: 'https://router.xopc.ai/v1',
        }),
      });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ ok: true, updated: true });
      expect(getCloudCellOAuthTokenRecord()?.access).toBe(
        'eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjQ3OTAwMDAwMDB9.sig',
      );
      expect(getCloudCellModelRouterUrl()).toBe('https://router.xopc.ai/v1');
      expect(state.lastActivity).toBe(10_000);
    } finally {
      __resetCloudCellModelAuthForTests();
      if (prevCell === undefined) delete process.env.XOPC_CLOUD_CELL;
      else process.env.XOPC_CLOUD_CELL = prevCell;
    }
  });

  it('blocks non-forced quiesce while a managed browser session is pinned and flushes browsers before WAL checkpoint', async () => {
    let pinnedBrowsers = 1;
    const order: string[] = [];
    const state = new CloudCellState(() => 20_000);
    const control = createCloudCellControlApp({
      state,
      env: { XOPC_CLOUD_CELL: 'true', XOPC_CLOUD_CONTROL_TOKEN: 'ctrl-browser-tok' },
      hooks: {
        getActiveRunsCount: () => 0,
        getPinnedBrowserSessionsCount: () => pinnedBrowsers,
        onBeforeQuiesce: async () => {
          order.push('close_browsers');
        },
        checkpointStorage: () => {
          order.push('wal_checkpoint');
          return true;
        },
      },
    });
    const authHeaders = { authorization: 'Bearer ctrl-browser-tok', 'content-type': 'application/json' };

    const statusRes = await control.request('/internal/status', { headers: authHeaders });
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({ pinnedBrowserSessions: 1 });

    const blocked = await control.request('/internal/quiesce', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ drainTimeoutMs: 50 }),
    });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({
      ok: false,
      quiesced: false,
      reason: 'browser_session_pinned',
      pinnedBrowserSessions: 1,
    });
    expect(order).toEqual([]);

    pinnedBrowsers = 0;
    const ok = await control.request('/internal/quiesce', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ drainTimeoutMs: 50, reason: 'idle_timeout' }),
    });
    expect(ok.status).toBe(200);
    expect(order).toEqual(['close_browsers', 'wal_checkpoint']);
  });

  it('serves Zero-PII /internal/diagnostics, sanitized /internal/logs, and /internal/recover actions', async () => {
    const prevCell = process.env.XOPC_CLOUD_CELL;
    process.env.XOPC_CLOUD_CELL = 'true';
    __resetCloudCellModelAuthForTests();
    try {
      let pinned = 2;
      const checkpointStorage = vi.fn(() => true);
      const clearStaleRuns = vi.fn(() => 1);
      const control = createCloudCellControlApp({
        env: {
          XOPC_CLOUD_CELL: 'true',
          XOPC_CLOUD_TENANT_ID: 'ws_diag',
          XOPC_CLOUD_INSTANCE_ID: 'cw_ws_diag:cell',
          XOPC_CLOUD_CONTROL_TOKEN: 'ctrl-diag-tok',
        },
        hooks: {
          getActiveRunsCount: () => 0,
          getPinnedBrowserSessionsCount: () => pinned,
          onBeforeQuiesce: async () => {
            pinned = 0;
          },
          checkpointStorage,
          clearStaleRuns,
          queryLogs: async () => [
            {
              timestamp: '2026-12-27T08:00:00.000Z',
              level: 'error',
              module: 'AgentService',
              message: 'Upstream failed with Bearer supersecret123456 and sk-secretapikey999999',
              phase: 'llm_request',
              requestId: 'req_1',
              content: 'SHOULD_NOT_LEAK_USER_CHAT',
            } as unknown as import('../../utils/logger/types.js').LogEntry,
          ],
        },
      });
      const authHeaders = { authorization: 'Bearer ctrl-diag-tok', 'content-type': 'application/json' };

      // Unauthorized rejected
      expect((await control.request('/internal/diagnostics')).status).toBe(401);
      expect((await control.request('/internal/logs')).status).toBe(401);
      expect((await control.request('/internal/recover', { method: 'POST', body: '{}' })).status).toBe(401);

      // Diagnostics snapshot
      const diagRes = await control.request('/internal/diagnostics', { headers: authHeaders });
      expect(diagRes.status).toBe(200);
      const diag = await diagRes.json();
      expect(diag).toMatchObject({
        ok: true,
        status: { tenantId: 'ws_diag', instanceId: 'cw_ws_diag:cell', pinnedBrowserSessions: 2 },
        modelAuth: { injected: false, valid: false },
      });
      expect(typeof diag.memory.rssMb).toBe('number');
      expect(typeof diag.storage.dbOpen).toBe('boolean');

      // Sanitized logs omit raw content and redact tokens
      const logsRes = await control.request('/internal/logs?levels=error&limit=10', { headers: authHeaders });
      expect(logsRes.status).toBe(200);
      const logsBody = await logsRes.json();
      expect(logsBody.items).toHaveLength(1);
      expect(logsBody.items[0].msg).toContain('[REDACTED]');
      expect(logsBody.items[0].msg).not.toContain('supersecret123456');
      expect(logsBody.items[0].msg).not.toContain('sk-secretapikey999999');
      expect(logsBody.items[0].content).toBeUndefined();

      // Recovery actions
      const walRes = await control.request('/internal/recover', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ action: 'wal_checkpoint' }),
      });
      expect(walRes.status).toBe(200);
      expect(await walRes.json()).toEqual({ ok: true, action: 'wal_checkpoint', walCheckpointed: true });
      expect(checkpointStorage).toHaveBeenCalledTimes(1);

      const browserRes = await control.request('/internal/recover', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ action: 'close_browsers' }),
      });
      expect(browserRes.status).toBe(200);
      expect(await browserRes.json()).toEqual({
        ok: true,
        action: 'close_browsers',
        beforePinnedBrowsers: 2,
        afterPinnedBrowsers: 0,
      });

      const staleRes = await control.request('/internal/recover', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ action: 'clear_stale_runs', staleRunMinAgeSec: 300 }),
      });
      expect(staleRes.status).toBe(200);
      expect(await staleRes.json()).toEqual({
        ok: true,
        action: 'clear_stale_runs',
        minAgeSec: 300,
        clearedRuns: 1,
      });
      expect(clearStaleRuns).toHaveBeenCalledWith(300);

      const badRes = await control.request('/internal/recover', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ action: 'drop_database' }),
      });
      expect(badRes.status).toBe(400);
    } finally {
      __resetCloudCellModelAuthForTests();
      if (prevCell === undefined) delete process.env.XOPC_CLOUD_CELL;
      else process.env.XOPC_CLOUD_CELL = prevCell;
    }
  });

  it('ignores system-managed automations in defaultNextWakeAtMs so idle Cells stay asleep until a user schedule is due', () => {
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: ':memory:' });
    try {
      const now = Date.now();
      saveAutomation({
        id: 'system-proactivity',
        name: 'Personal AI attention checks',
        enabled: true,
        trigger: { kind: 'schedule', schedule: { kind: 'interval', everyMs: 60_000, anchorMs: now } },
        action: { kind: 'system', capability: 'proactivity.tick' },
        conversationMode: 'continuous',
        delivery: { notificationPolicy: 'none', destinations: [] },
        management: { owner: 'proactivity', editable: ['enabled', 'trigger'], runnable: true, deletable: false },
        state: { nextRunAtMs: now + 60_000 },
        createdAtMs: now,
        updatedAtMs: now,
      });

      // Only system automations exist -> must NOT wake an idle Cloud Cell every 60s
      expect(defaultNextWakeAtMs()).toBeNull();

      // Add a user-created scheduled brief -> defaultNextWakeAtMs returns the user brief's schedule
      const userBriefDue = now + 3_600_000;
      saveAutomation({
        id: 'user-morning-brief',
        name: 'Morning AI Brief',
        enabled: true,
        trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '30 8 * * *', tz: 'Asia/Shanghai' } },
        action: { kind: 'agent', instruction: 'Summarize AI news' },
        conversationMode: 'new_session',
        delivery: { notificationPolicy: 'all', destinations: [] },
        state: { nextRunAtMs: userBriefDue },
        createdAtMs: now,
        updatedAtMs: now,
      });

      expect(defaultNextWakeAtMs()).toBe(userBriefDue);
    } finally {
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
    }
  });

  it('runs state file sync after WAL checkpoint during /internal/quiesce and serves /internal/sync', async () => {
    const order: string[] = [];
    let syncedCount = 0;
    let lastSnapshotId: string | null = null;
    const syncStateFiles = vi.fn(async (opts: { reason: string; timeoutMs?: number; force?: boolean }) => {
      order.push(`sync:${opts.reason}`);
      syncedCount += 1;
      lastSnapshotId = `snap_${syncedCount}`;
      return { ok: true, snapshotId: lastSnapshotId, durationMs: 120 };
    });
    const pruneStateSnapshots = vi.fn(async () => ({ ok: true, durationMs: 80 }));

    const control = createCloudCellControlApp({
      state: new CloudCellState(),
      env: {
        XOPC_CLOUD_CELL: 'true',
        XOPC_CLOUD_TENANT_ID: 'ws_sync',
        XOPC_CLOUD_CONTROL_TOKEN: 'ctrl-sync-tok',
      },
      hooks: {
        getActiveRunsCount: () => 0,
        getPinnedBrowserSessionsCount: () => 0,
        onBeforeQuiesce: async () => {
          order.push('close_browsers');
        },
        checkpointStorage: () => {
          order.push('wal_checkpoint');
          return true;
        },
        syncStateFiles,
        pruneStateSnapshots,
        getStateSyncStatus: () => ({
          enabled: true,
          inProgress: false,
          dirty: false,
          dirtyReason: null,
          lastAttemptAtMs: Date.now(),
          lastSuccessAtMs: Date.now(),
          lastDurationMs: 120,
          lastSnapshotId,
          lastPruneAtMs: null,
          consecutiveFailures: 0,
          lastError: null,
        }),
      },
    });
    const authHeaders = { authorization: 'Bearer ctrl-sync-tok', 'content-type': 'application/json' };

    const manualSync = await control.request('/internal/sync', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ reason: 'operator' }),
    });
    expect(manualSync.status).toBe(200);
    await expect(manualSync.json()).resolves.toMatchObject({
      ok: true,
      action: 'backup',
      snapshotId: 'snap_1',
    });

    const pruneRes = await control.request('/internal/sync', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ action: 'prune' }),
    });
    expect(pruneRes.status).toBe(200);
    expect(pruneStateSnapshots).toHaveBeenCalledTimes(1);

    const quiesceRes = await control.request('/internal/quiesce', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ drainTimeoutMs: 50, syncTimeoutMs: 5_000, reason: 'hibernate' }),
    });
    expect(quiesceRes.status).toBe(200);
    await expect(quiesceRes.json()).resolves.toMatchObject({
      ok: true,
      quiesced: true,
      walCheckpointed: true,
      stateSyncEnabled: true,
      filesSynced: true,
      lastSnapshotId: 'snap_2',
    });
    expect(order).toEqual(['sync:operator', 'close_browsers', 'wal_checkpoint', 'sync:quiesce']);

    const diagRes = await control.request('/internal/diagnostics', { headers: authHeaders });
    expect(diagRes.status).toBe(200);
    await expect(diagRes.json()).resolves.toMatchObject({
      ok: true,
      stateSync: { enabled: true, lastSnapshotId: 'snap_2' },
    });
  });
});
