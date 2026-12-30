import fs from 'node:fs';
import path from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';

import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { resolveXopcDatabasePath } from '../../storage/sqlite/paths.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { createLogger } from '../../utils/logger.js';
import { queryLogs } from '../../utils/logger/log-store.js';
import type { LogEntry, LogLevel, LogQuery } from '../../utils/logger/types.js';
import { CLOUD_CELL_COMPANION_HINT_HEADER, ingestCloudCellCompanionHint } from './cloud-cell-companion-hint.js';
import { ensureCloudCellCatalogWarm } from './cloud-cell-catalog-warm.js';
import {
  getCloudCellModelTokenStatus,
  ingestCloudCellModelToken,
  type CloudCellModelTokenStatus,
} from './cloud-cell-model-auth.js';
import type { CloudStateSyncResult, CloudStateSyncStatus } from './cloud-cell-state-sync.js';
import { isCloudCellMode } from '../security/cloud-edge-assertion.js';
import { safeEqualSecret } from '../security/secret-equal.js';

const log = createLogger('Gateway:CloudCell');

export interface CloudCellSanitizedLogEntry {
  timestamp: string;
  level: string;
  module: string | null;
  msg: string;
  phase: string | null;
  tool: string | null;
  requestId: string | null;
  errorMessage: string | null;
}

export interface CloudCellDiagnosticsSnapshot {
  ok: true;
  collectedAtMs: number;
  pid: number;
  nodeVersion: string;
  platform: string;
  status: CloudCellStatusSnapshot;
  memory: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    externalMb: number;
  };
  storage: {
    stateDir: string;
    dbOpen: boolean;
    dbSizeBytes: number | null;
    walSizeBytes: number | null;
    shmSizeBytes: number | null;
    diskTotalBytes: number | null;
    diskFreeBytes: number | null;
    diskUsedPct: number | null;
  };
  runtime: {
    activeRuns: Array<{ kind: 'session' | 'automation'; id: string; ageSec: number | null }>;
    enabledAutomationsCount: number;
    activeSchedulesCount: number;
    nextWakeAtMs: number | null;
  };
  stateSync: CloudStateSyncStatus;
  modelAuth: CloudCellModelTokenStatus;
}

export interface CloudCellRuntimeHooks {
  getActiveRunsCount?: () => number;
  getActiveConnectionsCount?: () => number;
  getPinnedBrowserSessionsCount?: () => number;
  getNextWakeAtMs?: () => number | null;
  onBeforeQuiesce?: () => Promise<void> | void;
  checkpointStorage?: () => boolean;
  syncStateFiles?: (opts: { reason: string; timeoutMs?: number; force?: boolean }) => Promise<CloudStateSyncResult>;
  pruneStateSnapshots?: (timeoutMs?: number) => Promise<{ ok: boolean; durationMs: number; error?: string }>;
  getStateSyncStatus?: () => CloudStateSyncStatus;
  queryLogs?: (query: LogQuery) => Promise<LogEntry[]>;
  clearStaleRuns?: (minAgeSec: number) => number;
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
    // Exclude internal system-managed automations (e.g. 60s proactivity.tick) so
    // hibernated Cloud Cells stay asleep at $0 until a user schedule or request arrives.
    const autoRow = db
      .prepare(
        `SELECT MIN(CAST(json_extract(state_json, '$.nextRunAtMs') AS INTEGER)) AS next_ms
         FROM automations
         WHERE enabled = 1
           AND management_json IS NULL
           AND COALESCE(json_extract(action_json, '$.kind'), '') != 'system'
           AND json_extract(state_json, '$.nextRunAtMs') IS NOT NULL`,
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

const SECRET_TOKEN_RE = /\b(Bearer\s+[A-Za-z0-9._~+/=-]{8,}|sk-[A-Za-z0-9_-]{12,}|xopc_[A-Za-z0-9_-]{12,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,})\b/g;

function sanitizeDiagnosticText(value: unknown, maxLen = 300): string {
  if (typeof value !== 'string') return '';
  const scrubbed = value.replace(SECRET_TOKEN_RE, '[REDACTED]').replace(/\s+/g, ' ').trim();
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, maxLen)}…` : scrubbed;
}

function projectSanitizedLogEntry(entry: LogEntry): CloudCellSanitizedLogEntry {
  const errObj = entry.err && typeof entry.err === 'object' ? (entry.err as { message?: unknown }) : null;
  const rawErr =
    typeof entry.errorMessage === 'string'
      ? entry.errorMessage
      : typeof errObj?.message === 'string'
        ? errObj.message
        : null;
  return {
    timestamp: typeof entry.timestamp === 'string' ? entry.timestamp : new Date().toISOString(),
    level: typeof entry.level === 'string' ? entry.level : 'info',
    module: typeof entry.module === 'string' && entry.module.trim() ? entry.module.trim() : null,
    msg: sanitizeDiagnosticText(entry.message ?? '', 300),
    phase: typeof entry.phase === 'string' && entry.phase.trim() ? entry.phase.trim().slice(0, 80) : null,
    tool:
      typeof entry.tool === 'string' && entry.tool.trim()
        ? entry.tool.trim().slice(0, 80)
        : typeof entry.toolName === 'string' && entry.toolName.trim()
          ? entry.toolName.trim().slice(0, 80)
          : null,
    requestId:
      typeof entry.requestId === 'string' && entry.requestId.trim()
        ? entry.requestId.trim().slice(0, 80)
        : null,
    errorMessage: rawErr ? sanitizeDiagnosticText(rawErr, 300) : null,
  };
}

function readFileSizeOrNull(filePath: string): number | null {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return null;
  }
}

function collectStorageDiagnostics(env: NodeJS.ProcessEnv): CloudCellDiagnosticsSnapshot['storage'] {
  const stateDir = env.XOPC_STATE_DIR?.trim() || path.dirname(resolveXopcDatabasePath());
  const dbPath = resolveXopcDatabasePath();
  const dbSizeBytes = readFileSizeOrNull(dbPath);
  const walSizeBytes = readFileSizeOrNull(`${dbPath}-wal`);
  const shmSizeBytes = readFileSizeOrNull(`${dbPath}-shm`);
  let diskTotalBytes: number | null = null;
  let diskFreeBytes: number | null = null;
  let diskUsedPct: number | null = null;
  try {
    const targetDir = fs.existsSync(stateDir) ? stateDir : path.dirname(dbPath);
    if (typeof fs.statfsSync === 'function' && fs.existsSync(targetDir)) {
      const stat = fs.statfsSync(targetDir);
      const bsize = Number(stat.bsize ?? 0);
      const blocks = Number(stat.blocks ?? 0);
      const bavail = Number(stat.bavail ?? stat.bfree ?? 0);
      if (bsize > 0 && blocks > 0) {
        diskTotalBytes = bsize * blocks;
        diskFreeBytes = bsize * bavail;
        diskUsedPct = Math.round(((diskTotalBytes - diskFreeBytes) / diskTotalBytes) * 1000) / 10;
      }
    }
  } catch {
    /* statfs unavailable in minimal environments */
  }
  return {
    stateDir,
    dbOpen: isXopcDatabaseOpen(),
    dbSizeBytes,
    walSizeBytes,
    shmSizeBytes,
    diskTotalBytes,
    diskFreeBytes,
    diskUsedPct,
  };
}

function collectRuntimeDiagnostics(
  nowMs: number,
  nextWakeAtMs: number | null,
): CloudCellDiagnosticsSnapshot['runtime'] {
  const activeRuns: CloudCellDiagnosticsSnapshot['runtime']['activeRuns'] = [];
  let enabledAutomationsCount = 0;
  let activeSchedulesCount = 0;
  if (!isXopcDatabaseOpen()) {
    return { activeRuns, enabledAutomationsCount, activeSchedulesCount, nextWakeAtMs };
  }
  const db = getSqliteDatabase();
  try {
    const rows = db
      .prepare(
        'SELECT active_run_id, updated_at_ms FROM session_input_runtime WHERE active_run_id IS NOT NULL LIMIT 25',
      )
      .all() as Array<{ active_run_id: string; updated_at_ms?: number | null }>;
    for (const row of rows) {
      const updatedMs = typeof row.updated_at_ms === 'number' ? row.updated_at_ms : null;
      activeRuns.push({
        kind: 'session',
        id: String(row.active_run_id),
        ageSec: updatedMs !== null ? Math.max(0, Math.floor((nowMs - updatedMs) / 1000)) : null,
      });
    }
  } catch {
    /* optional table */
  }
  try {
    const autoRows = db
      .prepare(
        `SELECT automation_id, management_json, json_extract(action_json, '$.kind') AS action_kind,
                json_extract(state_json, '$.runningRunId') AS run_id, updated_at_ms
         FROM automations
         WHERE enabled = 1`,
      )
      .all() as Array<{
        automation_id: string;
        management_json?: string | null;
        action_kind?: string | null;
        run_id?: string | null;
        updated_at_ms?: number | null;
      }>;
    enabledAutomationsCount = autoRows.filter(
      (row) => !row.management_json && row.action_kind !== 'system',
    ).length;
    for (const row of autoRows) {
      if (row.run_id) {
        const updatedMs = typeof row.updated_at_ms === 'number' ? row.updated_at_ms : Number.NaN;
        activeRuns.push({
          kind: 'automation',
          id: String(row.run_id),
          ageSec: Number.isFinite(updatedMs) ? Math.max(0, Math.floor((nowMs - updatedMs) / 1000)) : null,
        });
      }
    }
  } catch {
    /* optional table */
  }
  try {
    const schedRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM chat_schedules WHERE status = 'active'")
      .get() as { cnt: number } | undefined;
    activeSchedulesCount = Number(schedRow?.cnt ?? 0);
  } catch {
    /* optional table */
  }
  return { activeRuns, enabledAutomationsCount, activeSchedulesCount, nextWakeAtMs };
}

function defaultClearStaleRuns(minAgeSec: number): number {
  if (!isXopcDatabaseOpen()) return 0;
  const cutoffMs = Date.now() - Math.max(60, minAgeSec) * 1000;
  let cleared = 0;
  try {
    const db = getSqliteDatabase();
    const res = db
      .prepare(
        'UPDATE session_input_runtime SET active_run_id = NULL WHERE active_run_id IS NOT NULL AND updated_at_ms <= ?',
      )
      .run(cutoffMs);
    cleared += Number(res.changes ?? 0);
  } catch {
    /* optional table */
  }
  return cleared;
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
  const syncStateFiles = hooks.syncStateFiles;
  const pruneStateSnapshots = hooks.pruneStateSnapshots;
  const getStateSyncStatus = hooks.getStateSyncStatus ?? ((): CloudStateSyncStatus => ({
    enabled: false,
    inProgress: false,
    dirty: false,
    dirtyReason: null,
    lastAttemptAtMs: null,
    lastSuccessAtMs: null,
    lastDurationMs: null,
    lastSnapshotId: null,
    lastPruneAtMs: null,
    lastTotalBytesProcessed: null,
    lastDataAddedPacked: null,
    lastFilesNew: null,
    lastFilesChanged: null,
    maxFileSize: null,
    consecutiveFailures: 0,
    lastError: null,
  }));
  const queryLogsFn = hooks.queryLogs ?? queryLogs;
  const clearStaleRunsFn = hooks.clearStaleRuns ?? defaultClearStaleRuns;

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

  const buildStatusSnapshot = (): CloudCellStatusSnapshot => {
    const activeRuns = getActiveRuns();
    const resources = sampleResourceUsage(activeRuns, state.inflight);
    return {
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
  };

  app.get('/internal/status', (c) => c.json(buildStatusSnapshot()));

  app.get('/internal/diagnostics', (c) => {
    const collectedAtMs = Date.now();
    const status = buildStatusSnapshot();
    const mem = process.memoryUsage();
    const toMb = (bytes: number) => Math.round((bytes / (1024 * 1024)) * 10) / 10;
    const diagnostics: CloudCellDiagnosticsSnapshot = {
      ok: true,
      collectedAtMs,
      pid: process.pid,
      nodeVersion: process.version,
      platform: process.platform,
      status,
      memory: {
        rssMb: toMb(mem.rss),
        heapUsedMb: toMb(mem.heapUsed),
        heapTotalMb: toMb(mem.heapTotal),
        externalMb: toMb(mem.external),
      },
      storage: collectStorageDiagnostics(env),
      runtime: collectRuntimeDiagnostics(collectedAtMs, status.nextWakeAtMs),
      stateSync: getStateSyncStatus(),
      modelAuth: getCloudCellModelTokenStatus(collectedAtMs),
    };
    return c.json(diagnostics);
  });

  app.post('/internal/sync', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      action?: unknown;
      reason?: unknown;
      timeoutMs?: unknown;
    };
    const action = typeof body.action === 'string' && body.action.trim() ? body.action.trim() : 'backup';
    if (action === 'prune') {
      if (!pruneStateSnapshots) {
        return c.json({ ok: true, action: 'prune', skipped: true, stateSync: getStateSyncStatus() });
      }
      const timeoutMs = Math.max(5_000, Math.min(180_000, Number(body.timeoutMs ?? 120_000) || 120_000));
      const result = await pruneStateSnapshots(timeoutMs);
      return c.json({ ...result, action: 'prune', stateSync: getStateSyncStatus() }, result.ok ? 200 : 500);
    }
    if (action !== 'backup') {
      return c.json({ ok: false, error: 'Invalid sync action (expected backup or prune)' }, 400);
    }
    if (!syncStateFiles) {
      return c.json({ ok: true, action: 'backup', skipped: true, snapshotId: null, stateSync: getStateSyncStatus() });
    }
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'manual';
    const timeoutMs = Math.max(5_000, Math.min(120_000, Number(body.timeoutMs ?? 60_000) || 60_000));
    const result = await syncStateFiles({ reason, timeoutMs, force: true });
    return c.json(
      {
        ...result,
        action: 'backup',
        stateSync: getStateSyncStatus(),
      },
      result.ok ? 200 : 500,
    );
  });

  app.get('/internal/logs', async (c) => {
    const rawLevels = (c.req.query('levels') ?? 'warn,error,fatal').trim();
    const allowedLevels = new Set<LogLevel>(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
    const levels = rawLevels
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is LogLevel => allowedLevels.has(s as LogLevel));
    const rawLimit = Number(c.req.query('limit') ?? '80');
    const limit = Math.min(200, Math.max(1, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 80));
    const q = c.req.query('q')?.trim() || undefined;
    const rawSinceMs = Number(c.req.query('sinceMs'));
    const from = Number.isFinite(rawSinceMs) && rawSinceMs > 0 ? new Date(rawSinceMs).toISOString() : undefined;

    try {
      const entries = await queryLogsFn({
        levels: levels.length > 0 ? levels : ['warn', 'error', 'fatal'],
        limit,
        q,
        from,
        order: 'desc',
      });
      return c.json({
        ok: true,
        items: entries.map(projectSanitizedLogEntry),
      });
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      log.warn({ err }, `Cloud Cell internal log query failed: ${em}`);
      return c.json({ ok: false, error: 'Failed to read Cell logs' }, 500);
    }
  });

  app.post('/internal/recover', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      action?: unknown;
      staleRunMinAgeSec?: unknown;
    } | null;
    const action = typeof body?.action === 'string' ? body.action.trim() : '';

    if (action === 'wal_checkpoint') {
      const walCheckpointed = checkpointStorage();
      log.info({ tenantId, instanceId, action, walCheckpointed }, 'Cloud Cell soft-recover executed');
      return c.json({ ok: true, action, walCheckpointed });
    }

    if (action === 'close_browsers') {
      const beforePinnedBrowsers = getPinnedBrowserSessions();
      if (onBeforeQuiesce) {
        await onBeforeQuiesce();
      }
      const afterPinnedBrowsers = getPinnedBrowserSessions();
      log.info(
        { tenantId, instanceId, action, beforePinnedBrowsers, afterPinnedBrowsers },
        'Cloud Cell soft-recover closed managed browsers',
      );
      return c.json({ ok: true, action, beforePinnedBrowsers, afterPinnedBrowsers });
    }

    if (action === 'clear_stale_runs') {
      const minAgeSec = Math.max(
        60,
        Math.min(86_400, Number(body?.staleRunMinAgeSec ?? 600) || 600),
      );
      const clearedRuns = clearStaleRunsFn(minAgeSec);
      log.warn(
        { tenantId, instanceId, action, minAgeSec, clearedRuns },
        'Cloud Cell soft-recover cleared stale runs',
      );
      return c.json({ ok: true, action, minAgeSec, clearedRuns });
    }

    return c.json(
      { ok: false, error: 'Invalid recovery action (expected wal_checkpoint, close_browsers, or clear_stale_runs)' },
      400,
    );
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

  app.post('/internal/companion-hint', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { headerValue?: unknown };
    const headerValue =
      typeof body.headerValue === 'string' && body.headerValue.trim()
        ? body.headerValue.trim()
        : c.req.header(CLOUD_CELL_COMPANION_HINT_HEADER)?.trim() ?? '';
    if (!headerValue) {
      return c.json({ ok: false, error: 'Missing companion hint' }, 400);
    }
    const updated = ingestCloudCellCompanionHint(headerValue, { force: true });
    return c.json({ ok: true, updated });
  });

  app.post('/internal/quiesce', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      drainTimeoutMs?: number;
      syncTimeoutMs?: number;
      force?: boolean;
      reason?: string;
    };
    const drainTimeoutMs = Math.min(30_000, Math.max(0, Number(body.drainTimeoutMs ?? 5_000)));
    const syncTimeoutMs = Math.min(60_000, Math.max(2_000, Number(body.syncTimeoutMs ?? 15_000)));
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

    const syncStatusBefore = getStateSyncStatus();
    const stateSyncEnabled = syncStatusBefore.enabled;
    let filesSynced = !stateSyncEnabled;
    let lastSnapshotId: string | null = syncStatusBefore.lastSnapshotId;
    let filesSyncError: string | undefined;
    let stateSyncDurationMs: number | null = null;
    let stateSyncPartial = false;
    let dataAddedPacked: number | null = null;

    if (syncStateFiles && stateSyncEnabled) {
      try {
        const syncRes = await syncStateFiles({
          reason: 'quiesce',
          timeoutMs: syncTimeoutMs,
          force: true,
        });
        filesSynced = syncRes.ok;
        lastSnapshotId = syncRes.snapshotId;
        stateSyncDurationMs = syncRes.durationMs;
        stateSyncPartial = syncRes.partial === true;
        dataAddedPacked = syncRes.dataAddedPacked ?? null;
        if (!syncRes.ok) {
          filesSyncError = syncRes.error;
        }
      } catch (err) {
        const em = err instanceof Error ? err.message : String(err);
        filesSynced = false;
        filesSyncError = em;
        log.error({ err, errorMessage: em }, `Cloud Cell state file sync threw during quiesce: ${em}`);
      }
    }

    const storageAfter = collectStorageDiagnostics(env);
    const syncStatusAfter = getStateSyncStatus();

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
        stateSyncEnabled,
        filesSynced,
        stateSyncPartial,
        stateSyncDurationMs,
        dataAddedPacked,
        lastSnapshotId,
        diskUsedPct: storageAfter.diskUsedPct,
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
      stateSyncEnabled,
      filesSynced,
      stateSyncPartial,
      stateSyncDurationMs,
      dataAddedPacked,
      lastSnapshotId,
      consecutiveFailures: syncStatusAfter.consecutiveFailures,
      diskUsedPct: storageAfter.diskUsedPct,
      diskTotalBytes: storageAfter.diskTotalBytes,
      diskFreeBytes: storageAfter.diskFreeBytes,
      ...(filesSyncError ? { filesSyncError } : {}),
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
