import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { seedTestAgentCatalog } from '../../../../../agent-catalog/test-support.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../../../storage/sqlite/connection.js';
import { FIRST_RUN_HINT, REPAIR_HINT } from '../../../../setup-guidance.js';
import { checkConfigHealth } from '../config-health.js';
import { checkStateIntegrity } from '../state-integrity.js';
import { checkWorkspaceStatus } from '../workspace-status.js';
import type { DoctorOptions } from '../../types.js';

const readOnly: DoctorOptions = { fix: false, json: false, deep: false, security: false };

function hintsText(hints: string[]): string {
  return hints.join('\n');
}

describe('setup guidance hints', () => {
  const envKeys = ['XOPC_STATE_DIR', 'XOPC_WORKSPACE', 'XOPC_CONFIG_PATH', 'XOPC_CONFIG'] as const;
  const previousEnv = new Map<string, string | undefined>();

  afterEach(() => {
    for (const [key, previous] of previousEnv) {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    previousEnv.clear();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  });

  function isolateEnv(): void {
    for (const key of envKeys) previousEnv.set(key, process.env[key]);
  }

  it('points a missing config file at doctor --fix', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'xopc-doctor-config-hint-'));
    try {
      const result = await checkConfigHealth({
        configPath: join(tempDir, 'xopc.json'),
        stateDir: join(tempDir, 'state'),
        options: readOnly,
      });
      expect(result.status).toBe('fail');
      expect(result.hints).toEqual([REPAIR_HINT]);
      expect(hintsText(result.hints)).not.toMatch(/xopc (init|setup)\b/);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('still creates a default config when doctor --fix is set', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'xopc-doctor-config-fix-'));
    const stateDir = join(tempDir, 'state');
    const configPath = join(tempDir, 'xopc.json');
    await mkdir(stateDir, { recursive: true });
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedTestAgentCatalog();
    try {
      const result = await checkConfigHealth({
        configPath,
        stateDir,
        options: { ...readOnly, fix: true },
      });
      expect(result).toMatchObject({
        status: 'pass',
        message: 'Created default config file.',
        fixed: true,
      });
      expect(existsSync(configPath)).toBe(true);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('points a missing state directory at doctor --fix', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'xopc-doctor-state-hint-'));
    const stateDir = join(tempDir, 'missing-state');
    try {
      const result = await checkStateIntegrity({
        configPath: join(tempDir, 'xopc.json'),
        stateDir,
        options: readOnly,
      });
      expect(result.status).toBe('fail');
      expect(result.hints).toEqual([`Expected: ${stateDir}`, REPAIR_HINT]);
      expect(hintsText(result.hints)).not.toMatch(/xopc (init|setup)\b/);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('points a missing workspace, profile, or SOUL.md at onboard --quick', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'xopc-doctor-workspace-hint-'));
    isolateEnv();
    const stateDir = join(tempDir, 'state');
    const workspace = join(tempDir, 'workspace');
    const configPath = join(tempDir, 'xopc.json');
    process.env.XOPC_STATE_DIR = stateDir;
    process.env.XOPC_WORKSPACE = workspace;
    await mkdir(stateDir, { recursive: true });
    await writeFile(configPath, '{}\n');
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedTestAgentCatalog();

    try {
      const missingWorkspace = await checkWorkspaceStatus({
        configPath,
        stateDir,
        options: readOnly,
      });
      expect(missingWorkspace.status).toBe('warn');
      expect(missingWorkspace.hints).toContain(FIRST_RUN_HINT);
      expect(hintsText(missingWorkspace.hints)).not.toMatch(/xopc (init|setup)\b/);

      await mkdir(workspace, { recursive: true });
      const missingProfile = await checkWorkspaceStatus({
        configPath,
        stateDir,
        options: readOnly,
      });
      expect(missingProfile.message).toBe('Agent profile directory is missing.');
      expect(missingProfile.hints).toContain(FIRST_RUN_HINT);

      const profileDir = missingProfile.hints[0];
      expect(profileDir).toBeTruthy();
      await mkdir(profileDir!, { recursive: true });
      const missingSoul = await checkWorkspaceStatus({
        configPath,
        stateDir,
        options: readOnly,
      });
      expect(missingSoul.message).toContain('SOUL.md');
      expect(missingSoul.hints).toContain(FIRST_RUN_HINT);
      expect(hintsText(missingSoul.hints)).not.toMatch(/xopc (init|setup)\b/);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('points a non-700 state directory at doctor --fix', async () => {
    if (process.platform === 'win32') return;
    const tempDir = await mkdtemp(join(tmpdir(), 'xopc-doctor-state-perms-'));
    const stateDir = join(tempDir, 'state');
    await mkdir(stateDir, { recursive: true });
    await chmod(stateDir, 0o755);
    try {
      const result = await checkStateIntegrity({
        configPath: join(tempDir, 'xopc.json'),
        stateDir,
        options: readOnly,
      });
      expect(result.status).toBe('warn');
      expect(result.hints).toEqual([stateDir, REPAIR_HINT]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('points a missing workspace for a custom default agent at init --agent-id', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'xopc-doctor-custom-agent-hint-'));
    isolateEnv();
    const stateDir = join(tempDir, 'state');
    const workspace = join(tempDir, 'workspace');
    const configPath = join(tempDir, 'xopc.json');
    process.env.XOPC_STATE_DIR = stateDir;
    process.env.XOPC_WORKSPACE = workspace;
    await mkdir(stateDir, { recursive: true });
    await writeFile(configPath, '{}\n');
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedTestAgentCatalog({
      defaultAgentId: 'custom-bot',
      agents: [
        { id: 'main', enabled: true },
        { id: 'custom-bot', enabled: true },
      ],
    });

    try {
      const missingWorkspace = await checkWorkspaceStatus({
        configPath,
        stateDir,
        options: readOnly,
      });
      expect(missingWorkspace.status).toBe('warn');
      expect(missingWorkspace.hints).toContain('Run: xopc init --agent-id custom-bot');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
