import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import {
  CloudCellControlServer,
  CloudCellState,
  cloudCellActivityMiddleware,
  createCloudCellControlApp,
} from '../cloud-cell-control.js';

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
});
