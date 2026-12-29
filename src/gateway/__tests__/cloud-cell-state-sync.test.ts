import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { CLOUD_CELL_STATE_INITIALIZED_MARKER } from '../../storage/state-sync-exclusions.js';
import {
  CloudStateSyncService,
  resolveCloudStateSyncConfig,
  type ResticRunInput,
  type ResticRunOutput,
} from '../cloud-cell-state-sync.js';

const tempDirs: string[] = [];

function createTempStateDir(withMarker = true): string {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-state-sync-test-'));
  tempDirs.push(dir);
  if (withMarker) {
    writeFileSync(join(dir, CLOUD_CELL_STATE_INITIALIZED_MARKER), '1700000000\n', 'utf8');
  }
  return dir;
}

function cloudSyncEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    XOPC_CLOUD_CELL: 'true',
    XOPC_CLOUD_TENANT_ID: 'tenant_alpha',
    LITESTREAM_S3_BUCKET: 'xopc-backups',
    LITESTREAM_S3_ENDPOINT: 'https://fly.storage.tigris.dev',
    LITESTREAM_S3_REGION: 'auto',
    LITESTREAM_ACCESS_KEY_ID: 'tid_access_key',
    LITESTREAM_SECRET_ACCESS_KEY: 'tsec_secret_key_value',
    XOPC_STATE_SYNC_PASSWORD: 'tenant-unique-strong-password-12345',
    XOPC_STATE_SYNC_DEBOUNCE_MS: '500',
    ...overrides,
  };
}

function resticSuccessJson(snapshotId: string): string {
  return `${JSON.stringify({ message_type: 'summary', snapshot_id: snapshotId, files_new: 2 })}\n`;
}

afterEach(() => {
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('CloudStateSyncService', () => {
  it('stays completely disabled (no-op) in Local mode or when password is absent', async () => {
    const stateDir = createTempStateDir();
    const runner = vi.fn(async (): Promise<ResticRunOutput> => ({ code: 0, stdout: '', stderr: '' }));

    const localSvc = new CloudStateSyncService({
      env: { LITESTREAM_S3_BUCKET: 'b', XOPC_STATE_SYNC_PASSWORD: 'pw' },
      stateDir,
      runner,
    });
    expect(localSvc.enabled).toBe(false);
    localSvc.start();
    localSvc.markDirty('skill_install');
    const localRes = await localSvc.syncNow({ reason: 'manual', force: true });
    expect(localRes).toMatchObject({ ok: true, skipped: true, snapshotId: null });
    expect(runner).not.toHaveBeenCalled();
    localSvc.stop();

    const noPassSvc = new CloudStateSyncService({
      env: { XOPC_CLOUD_CELL: 'true', LITESTREAM_S3_BUCKET: 'b' },
      stateDir,
      runner,
    });
    expect(noPassSvc.enabled).toBe(false);

    const explicitOff = new CloudStateSyncService({
      env: cloudSyncEnv({ XOPC_STATE_SYNC_ENABLED: 'false' }),
      stateDir,
      runner,
    });
    expect(explicitOff.enabled).toBe(false);
  });

  it('derives repository URL from Tigris/Litestream fallback env vars', () => {
    const stateDir = createTempStateDir();
    const cfg = resolveCloudStateSyncConfig(cloudSyncEnv(), stateDir);
    expect(cfg.enabled).toBe(true);
    expect(cfg.repository).toBe('s3:https://fly.storage.tigris.dev/xopc-backups/cells-state/tenant_alpha');
    expect(cfg.accessKeyId).toBe('tid_access_key');
    expect(cfg.secretAccessKey).toBe('tsec_secret_key_value');
  });

  it('refuses backup when the initialization sentinel marker is missing (prevents empty-volume clobber)', async () => {
    const stateDir = createTempStateDir(false);
    const runner = vi.fn(async (): Promise<ResticRunOutput> => ({ code: 0, stdout: '', stderr: '' }));
    const svc = new CloudStateSyncService({
      env: cloudSyncEnv(),
      stateDir,
      runner,
    });

    const res = await svc.syncNow({ reason: 'quiesce', force: true });
    expect(res.ok).toBe(false);
    expect(res.error).toContain(CLOUD_CELL_STATE_INITIALIZED_MARKER);
    expect(runner).not.toHaveBeenCalled();
    expect(svc.getStatus().consecutiveFailures).toBe(1);
  });

  it('coalesces rapid dirty events via debounce and runs one restic backup', async () => {
    vi.useFakeTimers();
    const stateDir = createTempStateDir();
    const calls: ResticRunInput[] = [];
    const runner = vi.fn(async (input: ResticRunInput): Promise<ResticRunOutput> => {
      calls.push(input);
      return { code: 0, stdout: resticSuccessJson('snap0001'), stderr: '' };
    });

    const svc = new CloudStateSyncService({
      env: cloudSyncEnv({ XOPC_STATE_SYNC_DEBOUNCE_MS: '500', XOPC_STATE_SYNC_PRUNE_INTERVAL_MS: '86400000' }),
      stateDir,
      runner,
    });

    svc.markDirty('skill_install');
    vi.advanceTimersByTime(300);
    svc.markDirty('agent_plugins');
    vi.advanceTimersByTime(300);
    expect(runner).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(250);
    // backup + background initial prune (since lastPruneAtMs was null)
    const backupCalls = calls.filter((c) => c.args[0] === 'backup');
    expect(backupCalls).toHaveLength(1);
    expect(backupCalls[0]!.args).toContain(stateDir);
    expect(backupCalls[0]!.args).toContain('--tag');
    expect(backupCalls[0]!.args).toContain('reason:agent_plugins');
    expect(backupCalls[0]!.env.GOMEMLIMIT).toBe('128MiB');
    expect(svc.getStatus()).toMatchObject({
      enabled: true,
      dirty: false,
      lastSnapshotId: 'snap0001',
      consecutiveFailures: 0,
    });
    svc.stop();
  });

  it('handles restic exit code 3 (partial backup) as ok while keeping dirty=true for follow-up', async () => {
    const stateDir = createTempStateDir();
    const runner = vi.fn(async (): Promise<ResticRunOutput> => ({
      code: 3,
      stdout: resticSuccessJson('snap_partial'),
      stderr: 'open /tmp/gone: no such file or directory',
    }));

    const svc = new CloudStateSyncService({
      env: cloudSyncEnv(),
      stateDir,
      runner,
    });
    const res = await svc.syncNow({ reason: 'quiesce', force: true });
    expect(res).toMatchObject({ ok: true, partial: true, snapshotId: 'snap_partial' });
    expect(svc.getStatus().dirty).toBe(true);
    expect(svc.getStatus().lastSnapshotId).toBe('snap_partial');
  });

  it('automatically unlocks stale repository lock once and retries backup', async () => {
    const stateDir = createTempStateDir();
    const invoked: string[] = [];
    let backupAttempt = 0;
    const runner = vi.fn(async (input: ResticRunInput): Promise<ResticRunOutput> => {
      invoked.push(input.args[0] ?? '');
      if (input.args[0] === 'backup') {
        backupAttempt += 1;
        if (backupAttempt === 1) {
          return { code: 1, stdout: '', stderr: 'unable to create lock in backend: repository is already locked' };
        }
        return { code: 0, stdout: resticSuccessJson('snap_after_unlock'), stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    });

    const svc = new CloudStateSyncService({
      env: cloudSyncEnv(),
      stateDir,
      runner,
    });
    const res = await svc.syncNow({ reason: 'quiesce', force: true });
    expect(res).toMatchObject({ ok: true, snapshotId: 'snap_after_unlock' });
    expect(invoked).toEqual(['backup', 'unlock', 'backup']);
  });

  it('waits for inflight backup and runs a follow-up backup when quiesce requests force=true', async () => {
    const stateDir = createTempStateDir();
    let releaseFirst!: () => void;
    let backupCount = 0;
    const runner = vi.fn(async (): Promise<ResticRunOutput> => {
      backupCount += 1;
      if (backupCount === 1) {
        await new Promise<void>((r) => { releaseFirst = r; });
        return { code: 0, stdout: resticSuccessJson('snap_bg'), stderr: '' };
      }
      return { code: 0, stdout: resticSuccessJson('snap_quiesce'), stderr: '' };
    });

    const svc = new CloudStateSyncService({
      env: cloudSyncEnv(),
      stateDir,
      runner,
    });

    const first = svc.syncNow({ reason: 'periodic' });
    const quiesce = svc.syncNow({ reason: 'quiesce', force: true });
    releaseFirst();

    const [firstRes, quiesceRes] = await Promise.all([first, quiesce]);
    expect(firstRes.snapshotId).toBe('snap_bg');
    expect(quiesceRes.snapshotId).toBe('snap_quiesce');
    expect(backupCount).toBe(2);
  });

  it('redacts passwords and S3 secrets from sync error messages', async () => {
    const stateDir = createTempStateDir();
    const runner = vi.fn(async (): Promise<ResticRunOutput> => ({
      code: 1,
      stdout: '',
      stderr: 'auth failed with password tenant-unique-strong-password-12345 and secret tsec_secret_key_value',
    }));

    const svc = new CloudStateSyncService({
      env: cloudSyncEnv(),
      stateDir,
      runner,
    });

    const res = await svc.syncNow({ reason: 'quiesce', force: true });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('[REDACTED]');
    expect(res.error).not.toContain('tenant-unique-strong-password-12345');
    expect(res.error).not.toContain('tsec_secret_key_value');
  });

  it('serializes pruneNow and syncNow so restic forget --prune never races with restic backup', async () => {
    const stateDir = createTempStateDir();
    const events: string[] = [];
    let releasePrune!: () => void;
    const runner = vi.fn(async (input: ResticRunInput): Promise<ResticRunOutput> => {
      const cmd = input.args[0] ?? '';
      events.push(`start:${cmd}`);
      if (cmd === 'forget') {
        await new Promise<void>((r) => { releasePrune = r; });
        events.push('end:forget');
        return { code: 0, stdout: '', stderr: '' };
      }
      events.push(`end:${cmd}`);
      return { code: 0, stdout: resticSuccessJson('snap_after_prune'), stderr: '' };
    });

    const svc = new CloudStateSyncService({
      env: cloudSyncEnv(),
      stateDir,
      runner,
    });

    const prunePromise = svc.pruneNow();
    const backupPromise = svc.syncNow({ reason: 'quiesce', force: true });
    releasePrune();

    const [pruneRes, backupRes] = await Promise.all([prunePromise, backupPromise]);
    expect(pruneRes.ok).toBe(true);
    expect(backupRes).toMatchObject({ ok: true, snapshotId: 'snap_after_prune' });
    expect(events).toEqual(['start:forget', 'end:forget', 'start:backup', 'end:backup']);
  });

  it('persists lastPruneAtMs across hibernations and auto-prunes once pruneIntervalMs has elapsed', async () => {
    const stateDir = createTempStateDir();
    const t0 = 1_800_000_000_000;
    const oldPruneMs = t0 - 25 * 60 * 60 * 1_000;
    writeFileSync(join(stateDir, '.xopc-cell-last-prune'), `${oldPruneMs}\n`);

    const cmds: string[] = [];
    const runner = vi.fn(async (input: ResticRunInput): Promise<ResticRunOutput> => {
      const cmd = input.args[0] ?? '';
      cmds.push(cmd);
      if (cmd === 'forget') {
        return { code: 0, stdout: '', stderr: '' };
      }
      return { code: 0, stdout: resticSuccessJson('snap_auto_prune'), stderr: '' };
    });

    const svc = new CloudStateSyncService({
      env: cloudSyncEnv(),
      stateDir,
      runner,
      now: () => t0,
    });

    const res = await svc.syncNow({ reason: 'skill_install' });
    expect(res.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(cmds).toEqual(['backup', 'forget']);
    expect(svc.getStatus().lastPruneAtMs).toBe(t0);
    expect(readFileSync(join(stateDir, '.xopc-cell-last-prune'), 'utf8').trim()).toBe(String(t0));
  });
});
