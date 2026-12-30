import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import { resolveStateDir } from '../../config/paths-state.js';
import { runProcess } from '../../process/run-process.js';
import {
  buildResticExcludeFileContent,
  CLOUD_CELL_STATE_INITIALIZED_MARKER,
  CLOUD_CELL_STATE_LAST_PRUNE_MARKER,
  readTenantWorkspaceIgnorePatterns,
} from '../../storage/state-sync-exclusions.js';
import { createLogger } from '../../utils/logger.js';
import { isCloudCellMode } from '../security/cloud-edge-assertion.js';

const log = createLogger('Gateway:CloudStateSync');

const DEFAULT_DEBOUNCE_MS = 15_000;
const DEFAULT_MAX_WAIT_MS = 60_000;
const DEFAULT_MIN_INTERVAL_MS = 30_000;
const DEFAULT_INTERVAL_MS = 600_000;
const DEFAULT_SYNC_TIMEOUT_MS = 60_000;
const DEFAULT_PRUNE_TIMEOUT_MS = 120_000;
const DEFAULT_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_RETENTION_LAST = 10;
const DEFAULT_RETENTION_DAILY = 7;
const DEFAULT_MAX_FILE_SIZE = '100M';

export type CloudStateDirtyPriority = 'critical' | 'workspace';

export interface CloudStateSyncResult {
  ok: boolean;
  skipped?: boolean;
  partial?: boolean;
  snapshotId: string | null;
  durationMs: number;
  totalBytesProcessed?: number | null;
  dataAddedPacked?: number | null;
  filesNew?: number | null;
  filesChanged?: number | null;
  error?: string;
}

export interface CloudStateSyncStatus {
  enabled: boolean;
  inProgress: boolean;
  dirty: boolean;
  dirtyReason: string | null;
  lastAttemptAtMs: number | null;
  lastSuccessAtMs: number | null;
  lastDurationMs: number | null;
  lastSnapshotId: string | null;
  lastPruneAtMs: number | null;
  lastTotalBytesProcessed: number | null;
  lastDataAddedPacked: number | null;
  lastFilesNew: number | null;
  lastFilesChanged: number | null;
  maxFileSize: string | null;
  consecutiveFailures: number;
  lastError: string | null;
}

export interface ResticRunInput {
  args: string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export interface ResticRunOutput {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export type ResticRunner = (input: ResticRunInput) => Promise<ResticRunOutput>;

export interface CloudStateSyncConfig {
  enabled: boolean;
  freshTenant: boolean;
  stateDir: string;
  repository: string;
  password: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  cacheDir: string;
  debounceMs: number;
  maxWaitMs: number;
  minIntervalMs: number;
  intervalMs: number;
  retentionLast: number;
  retentionDaily: number;
  pruneIntervalMs: number;
  maxFileSize: string | null;
  resticBinary: string;
}

export interface CloudStateSyncOptions {
  env?: NodeJS.ProcessEnv;
  stateDir?: string;
  runner?: ResticRunner;
  now?: () => number;
  excludeFilePath?: string;
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw?.trim()) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseMaxFileSize(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return DEFAULT_MAX_FILE_SIZE;
  if (trimmed === '0' || trimmed.toLowerCase() === 'off' || trimmed.toLowerCase() === 'none') {
    return null;
  }
  return /^\d+[kKmMgGtT]?$/.test(trimmed) ? trimmed : DEFAULT_MAX_FILE_SIZE;
}

function buildResticRepository(endpoint: string, bucket: string, prefix: string, tenantId: string): string {
  const cleanEndpoint = endpoint.trim().replace(/\/+$/, '');
  const cleanPrefix = prefix.trim().replace(/^\/+|\/+$/g, '') || 'cells-state';
  const cleanTenant = tenantId.trim() || 'default';
  if (cleanEndpoint) {
    return `s3:${cleanEndpoint}/${bucket}/${cleanPrefix}/${cleanTenant}`;
  }
  return `s3:s3.amazonaws.com/${bucket}/${cleanPrefix}/${cleanTenant}`;
}

export function resolveCloudStateSyncConfig(
  env: NodeJS.ProcessEnv = process.env,
  stateDirOverride?: string,
): CloudStateSyncConfig {
  const stateDir = resolve(stateDirOverride ?? resolveStateDir(env));
  const rawEnabled = env.XOPC_STATE_SYNC_ENABLED?.trim().toLowerCase();
  const explicitlyDisabled = rawEnabled === 'false' || rawEnabled === '0';
  const bucket = (env.XOPC_STATE_SYNC_S3_BUCKET ?? env.LITESTREAM_S3_BUCKET ?? '').trim();
  const endpoint = (env.XOPC_STATE_SYNC_S3_ENDPOINT ?? env.LITESTREAM_S3_ENDPOINT ?? '').trim();
  const region = (env.XOPC_STATE_SYNC_S3_REGION ?? env.LITESTREAM_S3_REGION ?? 'auto').trim() || 'auto';
  const prefix = (env.XOPC_STATE_SYNC_S3_PREFIX ?? 'cells-state').trim() || 'cells-state';
  const tenantId = (env.XOPC_CLOUD_TENANT_ID ?? env.XOPC_WORKSPACE_ID ?? 'default').trim() || 'default';
  const password = (env.XOPC_STATE_SYNC_PASSWORD ?? '').trim();
  const accessKeyId = (
    env.XOPC_STATE_SYNC_ACCESS_KEY_ID
    ?? env.LITESTREAM_ACCESS_KEY_ID
    ?? env.AWS_ACCESS_KEY_ID
    ?? ''
  ).trim();
  const secretAccessKey = (
    env.XOPC_STATE_SYNC_SECRET_ACCESS_KEY
    ?? env.LITESTREAM_SECRET_ACCESS_KEY
    ?? env.AWS_SECRET_ACCESS_KEY
    ?? ''
  ).trim();
  const explicitRepo = env.XOPC_STATE_SYNC_REPO?.trim();

  const repository = explicitRepo || (bucket ? buildResticRepository(endpoint, bucket, prefix, tenantId) : '');
  const enabled = isCloudCellMode(env) && !explicitlyDisabled && Boolean(password) && Boolean(repository);
  const freshTenantRaw = env.XOPC_CLOUD_FRESH_TENANT?.trim().toLowerCase();
  const freshTenant = freshTenantRaw === 'true' || freshTenantRaw === '1';

  const debounceMs = parsePositiveInt(env.XOPC_STATE_SYNC_DEBOUNCE_MS, DEFAULT_DEBOUNCE_MS, 500, 300_000);
  const maxWaitMs = Math.max(
    debounceMs,
    parsePositiveInt(env.XOPC_STATE_SYNC_MAX_WAIT_MS, DEFAULT_MAX_WAIT_MS, 500, 600_000),
  );
  const minIntervalMs = parsePositiveInt(env.XOPC_STATE_SYNC_MIN_INTERVAL_MS, DEFAULT_MIN_INTERVAL_MS, 0, 300_000);

  return {
    enabled,
    freshTenant,
    stateDir,
    repository,
    password,
    accessKeyId,
    secretAccessKey,
    region,
    cacheDir: env.RESTIC_CACHE_DIR?.trim() || join(tmpdir(), 'restic-cache'),
    debounceMs,
    maxWaitMs,
    minIntervalMs,
    intervalMs: parsePositiveInt(env.XOPC_STATE_SYNC_INTERVAL_MS, DEFAULT_INTERVAL_MS, 30_000, 3_600_000),
    retentionLast: parsePositiveInt(env.XOPC_STATE_SYNC_RETENTION_LAST, DEFAULT_RETENTION_LAST, 1, 100),
    retentionDaily: parsePositiveInt(env.XOPC_STATE_SYNC_RETENTION_DAILY, DEFAULT_RETENTION_DAILY, 1, 90),
    pruneIntervalMs: parsePositiveInt(
      env.XOPC_STATE_SYNC_PRUNE_INTERVAL_MS,
      DEFAULT_PRUNE_INTERVAL_MS,
      60_000,
      7 * 24 * 60 * 60 * 1_000,
    ),
    maxFileSize: parseMaxFileSize(env.XOPC_STATE_SYNC_MAX_FILE_SIZE),
    resticBinary: env.XOPC_STATE_SYNC_RESTIC_BIN?.trim() || 'restic',
  };
}

function defaultResticRunner(binary: string): ResticRunner {
  return async ({ args, env, timeoutMs }) => {
    const result = await runProcess({
      program: binary,
      args,
      env,
      timeoutMs,
      maxOutputBytes: 8 * 1024 * 1024,
    });
    return {
      code: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      timedOut: result.timedOut,
    };
  };
}

interface ResticBackupSummary {
  snapshotId: string | null;
  totalBytesProcessed: number | null;
  dataAddedPacked: number | null;
  filesNew: number | null;
  filesChanged: number | null;
}

function asNonNegIntOrNull(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? Math.trunc(val) : null;
}

function parseResticBackupSummary(stdout: string): ResticBackupSummary {
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line || !line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line) as {
        message_type?: unknown;
        snapshot_id?: unknown;
        total_bytes_processed?: unknown;
        data_added_packed?: unknown;
        data_added?: unknown;
        files_new?: unknown;
        files_changed?: unknown;
      };
      if (parsed.message_type === 'summary') {
        const snapshotId = typeof parsed.snapshot_id === 'string' && parsed.snapshot_id.trim()
          ? parsed.snapshot_id.trim()
          : null;
        return {
          snapshotId,
          totalBytesProcessed: asNonNegIntOrNull(parsed.total_bytes_processed),
          dataAddedPacked: asNonNegIntOrNull(parsed.data_added_packed ?? parsed.data_added),
          filesNew: asNonNegIntOrNull(parsed.files_new),
          filesChanged: asNonNegIntOrNull(parsed.files_changed),
        };
      }
    } catch {
      /* ignore non-JSON diagnostic lines */
    }
  }
  return {
    snapshotId: null,
    totalBytesProcessed: null,
    dataAddedPacked: null,
    filesNew: null,
    filesChanged: null,
  };
}

function sanitizeSyncError(raw: string, secrets: string[]): string {
  let text = raw.replace(/\s+/g, ' ').trim();
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

function isStaleLockError(stderr: string): boolean {
  return /unable to create lock|repository is already locked/i.test(stderr);
}

/**
 * Cloud Cell file-state sync coordinator (`restic` -> Tigris/S3).
 *
 * Completely dormant (no-op) in Local mode or when `XOPC_STATE_SYNC_PASSWORD` is unset.
 */
export class CloudStateSyncService {
  private readonly config: CloudStateSyncConfig;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly runner: ResticRunner;
  private readonly now: () => number;
  private readonly excludeFilePath: string;
  private readonly ownsExcludeFile: boolean;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private inflightPromise: Promise<CloudStateSyncResult> | null = null;
  private inflightPrunePromise: Promise<{ ok: boolean; durationMs: number; error?: string }> | null = null;
  private inflightInitPromise: Promise<{ ok: boolean; error?: string }> | null = null;
  private forceWaiters = 0;
  private stopped = false;
  private excludeFileReady = false;
  private lastWorkspaceIgnoreMtimeMs: number | null = null;

  private dirty = false;
  private dirtyReason: string | null = null;
  private firstDirtyAtMs: number | null = null;
  private pendingPriority: CloudStateDirtyPriority = 'workspace';
  private lastAttemptAtMs: number | null = null;
  private lastSuccessAtMs: number | null = null;
  private lastDurationMs: number | null = null;
  private lastSnapshotId: string | null = null;
  private lastPruneAtMs: number | null = null;
  private lastTotalBytesProcessed: number | null = null;
  private lastDataAddedPacked: number | null = null;
  private lastFilesNew: number | null = null;
  private lastFilesChanged: number | null = null;
  private readonly startedOrCreatedAtMs: number;
  private consecutiveFailures = 0;
  private lastError: string | null = null;

  constructor(options: CloudStateSyncOptions = {}) {
    this.baseEnv = options.env ?? process.env;
    this.config = resolveCloudStateSyncConfig(this.baseEnv, options.stateDir);
    this.runner = options.runner ?? defaultResticRunner(this.config.resticBinary);
    this.now = options.now ?? (() => Date.now());
    this.startedOrCreatedAtMs = this.now();
    this.lastPruneAtMs = this.readPersistedLastPruneAtMs();
    this.ownsExcludeFile = !options.excludeFilePath;
    this.excludeFilePath = options.excludeFilePath ?? join(tmpdir(), `xopc-state-sync-${process.pid}.exclude`);
  }

  get enabled(): boolean {
    return this.config.enabled;
  }

  start(): void {
    if (!this.config.enabled || this.intervalTimer) return;
    this.stopped = false;
    this.ensureExcludeFile();
    const markerPath = join(this.config.stateDir, CLOUD_CELL_STATE_INITIALIZED_MARKER);
    if (this.config.freshTenant && !existsSync(markerPath)) {
      // Fresh-tenant boot skips synchronous `restic init` in entrypoint; initialize repo asynchronously.
      void this.ensureInitializedForFreshTenant().catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, errorMessage: em }, `Background Cloud Cell restic init failed: ${em}`);
      });
    }
    this.intervalTimer = setInterval(() => {
      if (this.stopped) return;
      // Periodic safety-net sync catches workspace/memory/OAuth mutations without scattering hooks into every file tool.
      void this.syncNow({ reason: 'periodic' }).catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, errorMessage: em }, `Periodic Cloud Cell state sync failed: ${em}`);
      });
    }, this.config.intervalMs);
    this.intervalTimer.unref?.();
    log.info(
      {
        stateDir: this.config.stateDir,
        debounceMs: this.config.debounceMs,
        intervalMs: this.config.intervalMs,
      },
      'Cloud Cell state file sync started',
    );
  }

  stop(): void {
    this.stopped = true;
    this.firstDirtyAtMs = null;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    if (this.ownsExcludeFile && this.excludeFileReady) {
      rmSync(this.excludeFilePath, { force: true });
      this.excludeFileReady = false;
    }
  }

  markDirty(reason: string, opts?: { priority?: CloudStateDirtyPriority }): void {
    if (!this.config.enabled || this.stopped) return;
    const priority: CloudStateDirtyPriority = opts?.priority ?? 'critical';
    const nowMs = this.now();
    if (!this.dirty || this.firstDirtyAtMs === null) {
      this.firstDirtyAtMs = nowMs;
      this.pendingPriority = priority;
    } else if (priority === 'critical') {
      this.pendingPriority = 'critical';
    }
    this.dirty = true;
    this.dirtyReason = reason;

    const elapsedSinceFirstDirty = Math.max(0, nowMs - this.firstDirtyAtMs);
    const maxWaitRemaining = Math.max(0, this.config.maxWaitMs - elapsedSinceFirstDirty);
    let delayMs = Math.min(this.config.debounceMs, maxWaitRemaining);

    if (
      this.pendingPriority === 'workspace'
      && this.lastSuccessAtMs !== null
      && this.config.minIntervalMs > 0
    ) {
      const cooldownRemaining = Math.max(0, this.config.minIntervalMs - Math.max(0, nowMs - this.lastSuccessAtMs));
      delayMs = Math.max(delayMs, cooldownRemaining);
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.stopped) return;
      void this.syncNow({ reason: this.dirtyReason ?? reason }).catch((err) => {
        const em = err instanceof Error ? err.message : String(err);
        log.warn({ err, reason, errorMessage: em }, `Debounced Cloud Cell state sync failed: ${em}`);
      });
    }, delayMs);
    this.debounceTimer.unref?.();
  }

  getStatus(): CloudStateSyncStatus {
    return {
      enabled: this.config.enabled,
      inProgress: this.inflightPromise !== null || this.inflightPrunePromise !== null,
      dirty: this.dirty,
      dirtyReason: this.dirtyReason,
      lastAttemptAtMs: this.lastAttemptAtMs,
      lastSuccessAtMs: this.lastSuccessAtMs,
      lastDurationMs: this.lastDurationMs,
      lastSnapshotId: this.lastSnapshotId,
      lastPruneAtMs: this.lastPruneAtMs,
      lastTotalBytesProcessed: this.lastTotalBytesProcessed,
      lastDataAddedPacked: this.lastDataAddedPacked,
      lastFilesNew: this.lastFilesNew,
      lastFilesChanged: this.lastFilesChanged,
      maxFileSize: this.config.maxFileSize,
      consecutiveFailures: this.consecutiveFailures,
      lastError: this.lastError,
    };
  }

  private async waitForInflightPrune(): Promise<void> {
    while (this.inflightPrunePromise) {
      await this.inflightPrunePromise.catch(() => {});
    }
  }

  private async waitForInflightBackup(): Promise<void> {
    while (this.inflightPromise) {
      await this.inflightPromise.catch(() => {});
    }
  }

  async syncNow(opts: { reason: string; timeoutMs?: number; force?: boolean }): Promise<CloudStateSyncResult> {
    if (!this.config.enabled) {
      return { ok: true, skipped: true, snapshotId: null, durationMs: 0 };
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (opts.force) {
      this.forceWaiters += 1;
    }
    try {
      // Wait out any active prune or backup, re-checking after each await so concurrent
      // callers waking from the same barrier never spawn overlapping restic processes.
      let waitedPrior: CloudStateSyncResult | undefined;
      while (this.inflightPrunePromise || this.inflightPromise) {
        if (this.inflightPrunePromise) {
          await this.waitForInflightPrune();
          continue;
        }
        if (this.inflightPromise) {
          waitedPrior = await this.inflightPromise;
          if (!opts.force && !this.dirty) {
            return waitedPrior;
          }
          // After waiting once for a prior backup, a single follow-up backup satisfies `force`.
          if (!this.inflightPrunePromise && !this.inflightPromise) {
            break;
          }
        }
      }

      const run = this.executeBackup(opts);
      this.inflightPromise = run;
      try {
        return await run;
      } finally {
        if (this.inflightPromise === run) {
          this.inflightPromise = null;
        }
      }
    } finally {
      if (opts.force) {
        this.forceWaiters = Math.max(0, this.forceWaiters - 1);
      }
    }
  }

  async pruneNow(timeoutMs = DEFAULT_PRUNE_TIMEOUT_MS): Promise<{ ok: boolean; durationMs: number; error?: string }> {
    if (!this.config.enabled) {
      return { ok: true, durationMs: 0 };
    }
    if (this.inflightPrunePromise) {
      return this.inflightPrunePromise;
    }
    const run = (async () => {
      if (this.inflightPromise) {
        await this.waitForInflightBackup();
      }
      const startedAt = this.now();
      const res = await this.runner({
        args: [
          'forget',
          '--keep-last',
          String(this.config.retentionLast),
          '--keep-daily',
          String(this.config.retentionDaily),
          '--prune',
        ],
        env: this.buildSubprocessEnv(),
        timeoutMs,
      });
      const durationMs = Math.max(0, this.now() - startedAt);
      if (res.code === 0) {
        this.lastPruneAtMs = this.now();
        this.writePersistedLastPruneAtMs(this.lastPruneAtMs);
        log.info({ durationMs }, 'Pruned old Cloud Cell state snapshots');
        return { ok: true, durationMs };
      }
      const error = sanitizeSyncError(res.stderr || `restic forget exited with ${String(res.code)}`, this.secretValues());
      log.warn({ durationMs, code: res.code, errorMessage: error }, `Cloud Cell state snapshot prune failed: ${error}`);
      return { ok: false, durationMs, error };
    })();
    this.inflightPrunePromise = run;
    try {
      return await run;
    } finally {
      if (this.inflightPrunePromise === run) {
        this.inflightPrunePromise = null;
      }
    }
  }

  private async ensureInitializedForFreshTenant(timeoutMs = 30_000): Promise<{ ok: boolean; error?: string }> {
    const markerPath = join(this.config.stateDir, CLOUD_CELL_STATE_INITIALIZED_MARKER);
    if (existsSync(markerPath)) {
      return { ok: true };
    }
    if (this.inflightInitPromise) {
      return this.inflightInitPromise;
    }
    const run = (async (): Promise<{ ok: boolean; error?: string }> => {
      const startedAt = this.now();
      const res = await this.runner({
        args: ['init'],
        env: this.buildSubprocessEnv(),
        timeoutMs,
      });
      const alreadyInitialized = res.code !== 0
        && /config file already exists|already initialized/i.test(res.stderr);
      if (res.code === 0 || alreadyInitialized) {
        try {
          mkdirSync(this.config.stateDir, { recursive: true, mode: 0o700 });
          writeFileSync(markerPath, `${Math.floor(this.now() / 1000)}\n`, {
            encoding: 'utf8',
            mode: 0o600,
          });
        } catch (err) {
          const em = err instanceof Error ? err.message : String(err);
          return { ok: false, error: `Failed to write state sync marker: ${em}` };
        }
        log.info(
          { durationMs: Math.max(0, this.now() - startedAt), alreadyInitialized },
          'Initialized Cloud Cell restic repository asynchronously for fresh tenant',
        );
        return { ok: true };
      }
      const rawErr = res.timedOut
        ? `restic init timed out after ${timeoutMs}ms`
        : (res.stderr || `restic init exited with code ${String(res.code)}`);
      const error = sanitizeSyncError(rawErr, this.secretValues());
      log.warn({ code: res.code, errorMessage: error }, `Deferred Cloud Cell restic init failed: ${error}`);
      return { ok: false, error };
    })();
    this.inflightInitPromise = run;
    try {
      return await run;
    } finally {
      if (this.inflightInitPromise === run) {
        this.inflightInitPromise = null;
      }
    }
  }

  private async executeBackup(opts: { reason: string; timeoutMs?: number; force?: boolean }): Promise<CloudStateSyncResult> {
    const startedAt = this.now();
    this.lastAttemptAtMs = startedAt;

    const markerPath = join(this.config.stateDir, CLOUD_CELL_STATE_INITIALIZED_MARKER);
    if (!existsSync(markerPath)) {
      if (this.config.freshTenant) {
        const initRes = await this.ensureInitializedForFreshTenant(Math.min(opts.timeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS, 30_000));
        if (!initRes.ok) {
          const error = initRes.error ?? 'Failed to initialize restic repository for fresh tenant';
          this.consecutiveFailures += 1;
          this.lastError = error;
          const durationMs = Math.max(0, this.now() - startedAt);
          this.lastDurationMs = durationMs;
          log.error({ stateDir: this.config.stateDir, reason: opts.reason, errorMessage: error }, error);
          return { ok: false, snapshotId: this.lastSnapshotId, durationMs, error };
        }
      } else {
        const error = `Refusing state sync because initialization marker is missing (${CLOUD_CELL_STATE_INITIALIZED_MARKER})`;
        this.consecutiveFailures += 1;
        this.lastError = error;
        const durationMs = Math.max(0, this.now() - startedAt);
        this.lastDurationMs = durationMs;
        log.error({ stateDir: this.config.stateDir, reason: opts.reason }, error);
        return { ok: false, snapshotId: this.lastSnapshotId, durationMs, error };
      }
    }

    this.ensureExcludeFile();
    // Clear dirty before spawning so mutations arriving during backup re-mark dirty for the next pass.
    this.dirty = false;
    this.dirtyReason = null;
    this.firstDirtyAtMs = null;
    this.pendingPriority = 'workspace';

    const timeoutMs = opts.timeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
    const tagReason = opts.reason.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 48) || 'manual';
    const args = [
      'backup',
      this.config.stateDir,
      '--exclude-file',
      this.excludeFilePath,
      '--exclude-caches',
      ...(this.config.maxFileSize ? ['--exclude-larger-than', this.config.maxFileSize] : []),
      '--compression',
      'auto',
      '--pack-size',
      '4',
      '--read-concurrency',
      '2',
      '--json',
      '--tag',
      `reason:${tagReason}`,
    ];

    let output = await this.runner({
      args,
      env: this.buildSubprocessEnv(),
      timeoutMs,
    });

    if (output.code === 1 && isStaleLockError(output.stderr)) {
      log.warn({ reason: opts.reason }, 'Detected stale restic repository lock; unlocking and retrying once');
      const unlockRes = await this.runner({
        args: ['unlock'],
        env: this.buildSubprocessEnv(),
        timeoutMs: Math.min(timeoutMs, 15_000),
      });
      if (unlockRes.code === 0) {
        output = await this.runner({
          args,
          env: this.buildSubprocessEnv(),
          timeoutMs,
        });
      }
    }

    const durationMs = Math.max(0, this.now() - startedAt);
    this.lastDurationMs = durationMs;

    // Exit code 0 = clean snapshot; exit code 3 = partial snapshot (some files vanished mid-backup,
    // snapshot still committed atomically). Keep dirty=true on partial so the next pass reconciles cleanly.
    if (output.code === 0 || output.code === 3) {
      const partial = output.code === 3;
      const summary = parseResticBackupSummary(output.stdout);
      const snapshotId = summary.snapshotId ?? this.lastSnapshotId;
      this.lastSuccessAtMs = this.now();
      this.lastSnapshotId = snapshotId;
      this.lastTotalBytesProcessed = summary.totalBytesProcessed ?? this.lastTotalBytesProcessed;
      this.lastDataAddedPacked = summary.dataAddedPacked ?? this.lastDataAddedPacked;
      this.lastFilesNew = summary.filesNew ?? this.lastFilesNew;
      this.lastFilesChanged = summary.filesChanged ?? this.lastFilesChanged;
      this.consecutiveFailures = 0;
      this.lastError = null;
      if (partial) {
        this.dirty = true;
        this.dirtyReason = `${opts.reason}:partial`;
        this.firstDirtyAtMs = this.now();
        log.warn(
          { reason: opts.reason, snapshotId, durationMs, dataAddedPacked: summary.dataAddedPacked },
          'Cloud Cell state sync completed with partial snapshot (code 3); scheduled follow-up',
        );
      } else {
        log.info(
          {
            reason: opts.reason,
            snapshotId,
            durationMs,
            totalBytesProcessed: summary.totalBytesProcessed,
            dataAddedPacked: summary.dataAddedPacked,
            filesNew: summary.filesNew,
            filesChanged: summary.filesChanged,
          },
          'Cloud Cell state files synced to object storage',
        );
      }

      const lastPruneAnchor = this.lastPruneAtMs ?? this.readInitializedAnchorAtMs() ?? this.startedOrCreatedAtMs;
      if (
        opts.reason !== 'quiesce'
        && !this.stopped
        && this.forceWaiters === 0
        && this.now() - lastPruneAnchor >= this.config.pruneIntervalMs
      ) {
        void this.pruneNow().catch(() => {});
      }

      return {
        ok: true,
        partial,
        snapshotId,
        durationMs,
        totalBytesProcessed: summary.totalBytesProcessed,
        dataAddedPacked: summary.dataAddedPacked,
        filesNew: summary.filesNew,
        filesChanged: summary.filesChanged,
      };
    }

    // Restore dirty so failed syncs retry on the next tick.
    this.dirty = true;
    this.dirtyReason = opts.reason;
    if (this.firstDirtyAtMs === null) {
      this.firstDirtyAtMs = this.now();
    }
    this.consecutiveFailures += 1;
    const rawErr = output.timedOut
      ? `restic backup timed out after ${timeoutMs}ms`
      : (output.stderr || `restic backup exited with code ${String(output.code)}`);
    const error = sanitizeSyncError(rawErr, this.secretValues());
    this.lastError = error;
    log.error(
      {
        reason: opts.reason,
        code: output.code,
        durationMs,
        consecutiveFailures: this.consecutiveFailures,
        errorMessage: error,
      },
      `Cloud Cell state file sync failed: ${error}`,
    );
    return { ok: false, snapshotId: this.lastSnapshotId, durationMs, error };
  }

  private readPersistedLastPruneAtMs(): number | null {
    try {
      const raw = readFileSync(join(this.config.stateDir, CLOUD_CELL_STATE_LAST_PRUNE_MARKER), 'utf8').trim();
      const parsed = Number.parseInt(raw, 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    } catch {
      return null;
    }
  }

  private writePersistedLastPruneAtMs(tsMs: number): void {
    try {
      writeFileSync(join(this.config.stateDir, CLOUD_CELL_STATE_LAST_PRUNE_MARKER), `${Math.trunc(tsMs)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch {
      /* best-effort local persistence */
    }
  }

  private readInitializedAnchorAtMs(): number | null {
    try {
      const markerPath = join(this.config.stateDir, CLOUD_CELL_STATE_INITIALIZED_MARKER);
      const raw = readFileSync(markerPath, 'utf8').trim();
      const parsedSec = Number.parseInt(raw, 10);
      if (Number.isFinite(parsedSec) && parsedSec > 1_000_000_000) {
        return parsedSec * 1_000;
      }
      return Math.trunc(statSync(markerPath).mtimeMs);
    } catch {
      return null;
    }
  }

  private ensureExcludeFile(): void {
    const { patterns: customPatterns, mtimeMs } = readTenantWorkspaceIgnorePatterns(this.config.stateDir);
    if (
      this.excludeFileReady
      && existsSync(this.excludeFilePath)
      && mtimeMs === this.lastWorkspaceIgnoreMtimeMs
    ) {
      return;
    }
    mkdirSync(this.config.cacheDir, { recursive: true, mode: 0o700 });
    writeFileSync(this.excludeFilePath, buildResticExcludeFileContent(this.config.stateDir, customPatterns), {
      encoding: 'utf8',
      mode: 0o600,
    });
    this.lastWorkspaceIgnoreMtimeMs = mtimeMs;
    this.excludeFileReady = true;
  }

  private buildSubprocessEnv(): NodeJS.ProcessEnv {
    return {
      ...this.baseEnv,
      RESTIC_REPOSITORY: this.config.repository,
      RESTIC_PASSWORD: this.config.password,
      RESTIC_CACHE_DIR: this.config.cacheDir,
      ...(this.config.accessKeyId ? { AWS_ACCESS_KEY_ID: this.config.accessKeyId } : {}),
      ...(this.config.secretAccessKey ? { AWS_SECRET_ACCESS_KEY: this.config.secretAccessKey } : {}),
      AWS_DEFAULT_REGION: this.config.region,
      GOMEMLIMIT: '128MiB',
      GOGC: '20',
    };
  }

  private secretValues(): string[] {
    return [this.config.password, this.config.secretAccessKey, this.config.accessKeyId];
  }
}
