import { serve, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';

import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import { ensureCloudCellCatalogWarm, ingestCloudCellModelToken } from './cloud-cell-model-auth.js';
import { isCloudCellMode } from './security/cloud-edge-assertion.js';
import { safeEqualSecret } from './security/secret-equal.js';

const log = createLogger('Gateway:CloudCell');

export interface CloudCellRuntimeHooks {
  getActiveRunsCount?: () => number;
  getActiveConnectionsCount?: () => number;
  getPinnedBrowserSessionsCount?: () => number;
  getNextWakeAtMs?: () => number | null;
  onBeforeQuiesce?: () => Promise<void> | void;
  checkpointStorage?: () => boolean;
}

export interface CloudCellStatusSnapshot {
  ok: true;
  tenantId: string;
  instanceId: string;
  generation: number;
  quiescing: boolean;
  quiescedAtMs: number | null;
  inflightRequests: number;
  activeRuns: number;
  activeConnections: number;
  pinnedBrowserSessions: number;
  lastActivityAtMs: number;
  nextWakeAtMs: number | null;
  uptimeSec: number;
  cpuPercent: number;
  rssMb: number;
  cpuAnomaly: boolean;
}

export class CloudCellState {
  private lastActivityAtMs: number;
  private inflightRequests = 0;
  private quiescing = false;
  private quiescedAtMs: number | null = null;
  private readonly startedAtMs: number;

  constructor(private readonly now: () => number = () => Date.now()) {
    this.startedAtMs = this.now();
    this.lastActivityAtMs = this.startedAtMs;
  }

  touchActivity(): void {
    this.lastActivityAtMs = this.now();
  }

  enterRequest(): void {
    this.inflightRequests += 1;
    this.touchActivity();
  }

  leaveRequest(): void {
    this.inflightRequests = Math.max(0, this.inflightRequests - 1);
    this.touchActivity();
  }

  get isQuiescing(): boolean {
    return this.quiescing;
  }

  get inflight(): number {
    return this.inflightRequests;
  }

  get lastActivity(): number {
    return this.lastActivityAtMs;
  }

  get quiescedAt(): number | null {
    return this.quiescedAtMs;
  }

  get uptimeSec(): number {
    return Math.max(0, Math.floor((this.now() - this.startedAtMs) / 1000));
  }

  beginQuiesce(): void {
    if (!this.quiescing) {
      this.quiescing = true;
      this.quiescedAtMs = this.now();
    }
  }

  resetForTests(): void {
    this.quiescing = false;
    this.quiescedAtMs = null;
    this.inflightRequests = 0;
    this.lastActivityAtMs = this.now();
  }
}

export const defaultCloudCellState = new CloudCellState();

export function touchCloudCellActivity(): void {
  defaultCloudCellState.touchActivity();
}

/**
 * Tracks in-flight HTTP requests and rejects new requests once the Cell enters quiescing.
 * Zero overhead when `XOPC_CLOUD_CELL !== 'true'`.
 */
export function cloudCellActivityMiddleware(
  state: CloudCellState = defaultCloudCellState,
  env: NodeJS.ProcessEnv = process.env,
) {
  return createMiddleware(async (c, next) => {
    if (!isCloudCellMode(env)) {
      return next();
    }
    if (c.req.method === 'GET' && c.req.path === '/health') {
      return next();
    }
    if (c.req.path.startsWith('/internal/')) {
      return next();
    }
    if (state.isQuiescing) {
      return c.json(
        { error: 'Cell is quiescing for hibernation', code: 'cell_quiescing' },
        503,
      );
    }
    state.enterRequest();
    try {
      await next();
    } finally {
      state.leaveRequest();
    }
  });
}

function defaultActiveRunsCount(): number {
  if (!isXopcDatabaseOpen()) return 0;
  let total = 0;
  try {
    const db = getSqliteDatabase();
    const row = db
      .prepare('SELECT COUNT(*) AS cnt FROM session_input_runtime WHERE active_run_id IS NOT NULL')
      .get() as { cnt: number } | undefined;
    total += Number(row?.cnt ?? 0);
  } catch {
    /* table may be absent in minimal test fixtures */
  }
  try {
    const db = getSqliteDatabase();
    const autoRow = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM automations WHERE enabled = 1 AND json_extract(state_json, '$.runningRunId') IS NOT NULL",
      )
      .get() as { cnt: number } | undefined;
    total += Number(autoRow?.cnt ?? 0);
  } catch {
    /* table may be absent in minimal test fixtures */
  }
  return total;
}

export function defaultNextWakeAtMs(): number | null {
  if (!isXopcDatabaseOpen()) return null;
  const candidates: number[] = [];
  try {
    const db = getSqliteDatabase();
    const autoRow = db
      .prepare(
        "SELECT MIN(CAST(json_extract(state_json, '$.nextRunAtMs') AS INTEGER)) AS next_ms FROM automations WHERE enabled = 1 AND json_extract(state_json, '$.nextRunAtMs') IS NOT NULL",
      )
      .get() as { next_ms: number | null } | undefined;
    if (typeof autoRow?.next_ms === 'number' && Number.isFinite(autoRow.next_ms) && autoRow.next_ms > 0) {
      candidates.push(autoRow.next_ms);
    }
  } catch {
    /* table may be absent in minimal test fixtures */
  }
  try {
    const db = getSqliteDatabase();
    const schedRow = db
      .prepare(
        "SELECT MIN(next_run_at_ms) AS next_ms FROM chat_schedules WHERE status = 'active' AND next_run_at_ms IS NOT NULL",
      )
      .get() as { next_ms: number | null } | undefined;
    if (typeof schedRow?.next_ms === 'number' && Number.isFinite(schedRow.next_ms) && schedRow.next_ms > 0) {
      candidates.push(schedRow.next_ms);
    }
  } catch {
    /* table may be absent in minimal test fixtures */
  }
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

function defaultCheckpointStorage(): boolean {
  if (!isXopcDatabaseOpen()) return true;
  try {
    const db = getSqliteDatabase();
    const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get() as { busy: number } | undefined;
    return (row?.busy ?? 0) === 0;
  } catch (err) {
    log.warn({ err }, 'Cloud Cell SQLite WAL checkpoint failed during quiesce');
    return false;
  }
}

export interface CreateCloudCellControlAppOptions {
  state?: CloudCellState;
  env?: NodeJS.ProcessEnv;
  hooks?: CloudCellRuntimeHooks;
  controlToken?: string;
}

export function createCloudCellControlApp(options: CreateCloudCellControlAppOptions = {}): Hono {
  const state = options.state ?? defaultCloudCellState;
  const env = options.env ?? process.env;
  const hooks = options.hooks ?? {};
  const controlToken = options.controlToken ?? env.XOPC_CLOUD_CONTROL_TOKEN?.trim() ?? '';

  const tenantId = (env.XOPC_CLOUD_TENANT_ID ?? env.XOPC_WORKSPACE_ID ?? '').trim();
  const instanceId = (env.XOPC_CLOUD_INSTANCE_ID ?? env.XOPC_SANDBOX_ENDPOINT_ID ?? '').trim();
  const rawGen = env.XOPC_CLOUD_GENERATION?.trim();
  const generation = rawGen && /^\d+$/.test(rawGen) ? Number.parseInt(rawGen, 10) : 1;

  const getActiveRuns = hooks.getActiveRunsCount ?? defaultActiveRunsCount;
  const getActiveConnections = hooks.getActiveConnectionsCount ?? (() => 0);
  const getPinnedBrowserSessions = hooks.getPinnedBrowserSessionsCount ?? (() => 0);
  const getNextWakeAtMs = hooks.getNextWakeAtMs ?? defaultNextWakeAtMs;
  const onBeforeQuiesce = hooks.onBeforeQuiesce;
  const checkpointStorage = hooks.checkpointStorage ?? defaultCheckpointStorage;

  let lastCpuUsage = process.cpuUsage();
  let lastCpuSampleMs = Date.now();
  let lastCpuPercent = 0;
  let idleHighCpuStreak = 0;

  const sampleResourceUsage = (activeRuns: number, inflightRequests: number): {
    cpuPercent: number;
    rssMb: number;
    cpuAnomaly: boolean;
  } => {
    const nowMs = Date.now();
    const elapsedMs = nowMs - lastCpuSampleMs;
    if (elapsedMs >= 500) {
      const delta = process.cpuUsage(lastCpuUsage);
      lastCpuUsage = process.cpuUsage();
      lastCpuSampleMs = nowMs;
      const totalCpuMs = (delta.user + delta.system) / 1000;
      lastCpuPercent = Math.round(Math.min(1000, (totalCpuMs / elapsedMs) * 100) * 10) / 10;
      if (activeRuns === 0 && inflightRequests === 0 && lastCpuPercent >= 85) {
        idleHighCpuStreak += 1;
        if (idleHighCpuStreak === 3) {
          log.warn(
            { tenantId, instanceId, cpuPercent: lastCpuPercent, idleHighCpuStreak },
            'Cloud Cell sustained high CPU while idle (possible runaway or crypto-miner)',
          );
        }
      } else {
        idleHighCpuStreak = 0;
      }
    }
    const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
    return { cpuPercent: lastCpuPercent, rssMb, cpuAnomaly: idleHighCpuStreak >= 3 };
  };

  const app = new Hono();

  app.use('/internal/*', async (c, next) => {
    if (c.req.path === '/internal/liveness') return next();
    if (!controlToken) {
      return c.json({ ok: false, error: 'Control token is not configured' }, 503);
    }
    const header = c.req.header('authorization');
    const provided = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!provided || !safeEqualSecret(provided, controlToken)) {
      return c.json({ ok: false, error: 'Unauthorized' }, 401);
    }
    return next();
  });

  app.get('/internal/liveness', (c) =>
    c.json({ ok: true, pid: process.pid, uptimeSec: state.uptimeSec }),
  );

  app.get('/internal/readiness', (c) => {
    if (state.isQuiescing) {
      return c.json({ ok: false, ready: false, quiescing: true }, 503);
    }
    return c.json({ ok: true, ready: true, quiescing: false });
  });

  app.get('/internal/status', (c) => {
    const activeRuns = getActiveRuns();
    const resources = sampleResourceUsage(activeRuns, state.inflight);
    const snapshot: CloudCellStatusSnapshot = {
      ok: true,
      tenantId,
      instanceId,
      generation,
      quiescing: state.isQuiescing,
      quiescedAtMs: state.quiescedAt,
      inflightRequests: state.inflight,
      activeRuns,
      activeConnections: getActiveConnections(),
      pinnedBrowserSessions: getPinnedBrowserSessions(),
      lastActivityAtMs: state.lastActivity,
      nextWakeAtMs: getNextWakeAtMs(),
      uptimeSec: state.uptimeSec,
      cpuPercent: resources.cpuPercent,
      rssMb: resources.rssMb,
      cpuAnomaly: resources.cpuAnomaly,
    };
    return c.json(snapshot);
  });

  app.post('/internal/model-token', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      token?: unknown;
      routerUrl?: unknown;
    };
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const routerUrl = typeof body.routerUrl === 'string' ? body.routerUrl.trim() : undefined;
    if (!token) {
      return c.json({ ok: false, error: 'Missing token' }, 400);
    }
    const updated = ingestCloudCellModelToken(token, routerUrl);
    void ensureCloudCellCatalogWarm();
    return c.json({ ok: true, updated });
  });

  app.post('/internal/quiesce', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      drainTimeoutMs?: number;
      force?: boolean;
      reason?: string;
    };
    const drainTimeoutMs = Math.min(30_000, Math.max(0, Number(body.drainTimeoutMs ?? 5_000)));
    const force = body.force === true;

    const initialRuns = getActiveRuns();
    if (initialRuns > 0 && !force) {
      return c.json(
        {
          ok: false,
          quiesced: false,
          reason: 'active_runs_in_progress',
          activeRuns: initialRuns,
          pinnedBrowserSessions: getPinnedBrowserSessions(),
          inflightRequests: state.inflight,
        },
        409,
      );
    }

    const pinnedBrowsers = getPinnedBrowserSessions();
    if (pinnedBrowsers > 0 && !force) {
      return c.json(
        {
          ok: false,
          quiesced: false,
          reason: 'browser_session_pinned',
          activeRuns: initialRuns,
          pinnedBrowserSessions: pinnedBrowsers,
          inflightRequests: state.inflight,
        },
        409,
      );
    }

    state.beginQuiesce();
    const deadline = Date.now() + drainTimeoutMs;
    while (state.inflight > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    if (onBeforeQuiesce) {
      try {
        await onBeforeQuiesce();
      } catch (err) {
        log.warn({ err }, 'Cloud Cell pre-quiesce browser cleanup hook failed');
      }
    }

    const activeRuns = getActiveRuns();
    const drained = state.inflight === 0 && activeRuns === 0;
    const walCheckpointed = checkpointStorage();

    log.info(
      {
        tenantId,
        instanceId,
        generation,
        reason: body.reason ?? 'hibernate',
        drained,
        inflightRequests: state.inflight,
        activeRuns,
        walCheckpointed,
      },
      'Cloud Cell quiesced for hibernation',
    );

    return c.json({
      ok: true,
      quiesced: true,
      drained,
      inflightRequests: state.inflight,
      activeRuns,
      walCheckpointed,
      nextWakeAtMs: getNextWakeAtMs(),
    });
  });

  return app;
}

export class CloudCellControlServer {
  private server?: ServerType;

  async start(options: CreateCloudCellControlAppOptions & { host?: string; port?: number } = {}): Promise<{ host: string; port: number }> {
    const env = options.env ?? process.env;
    const controlToken = (options.controlToken ?? env.XOPC_CLOUD_CONTROL_TOKEN ?? '').trim();
    if (!controlToken) {
      throw new Error('Cloud Cell control server requires XOPC_CLOUD_CONTROL_TOKEN');
    }
    const host = options.host ?? env.XOPC_CLOUD_CONTROL_HOST?.trim() ?? '0.0.0.0';
    const port = options.port ?? Number.parseInt(env.XOPC_CLOUD_CONTROL_PORT ?? '18799', 10);
    const app = createCloudCellControlApp({ ...options, controlToken });

    return new Promise((resolve, reject) => {
      const server = serve(
        {
          fetch: app.fetch,
          hostname: host,
          port,
        },
        (info) => {
          server.off('error', reject);
          log.info({ host, port: info.port }, 'Cloud Cell internal control server listening');
          resolve({ host, port: info.port });
        },
      );
      server.once('error', reject);
      this.server = server;
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}
