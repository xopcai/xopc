import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LocalWorktreeManager } from '../../../../execution-environments/local-worktree-manager.js';
import { ExecutionEnvironmentStore } from '../../../../execution-environments/store.js';
import { ProjectService } from '../../../../projects/project-service.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../../storage/sqlite/index.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { registerExecutionEnvironmentRoutes } from '../execution-environments.js';

function git(cwd: string, args: string[]): string {
  return String(execFileSync('git', args, { cwd, encoding: 'utf8' }));
}

describe('execution-environments delivery and gc HTTP routes', () => {
  let stateDir: string;
  let repo: string;
  let projectId: string;
  let app: Hono;
  let store: ExecutionEnvironmentStore;
  let manager: LocalWorktreeManager;
  let prevStateDir: string | undefined;

  beforeEach(() => {
    prevStateDir = process.env.XOPC_STATE_DIR;
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-ee-routes-'));
    process.env.XOPC_STATE_DIR = stateDir;
    repo = join(stateDir, 'repo');
    mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@xopc.local']);
    git(repo, ['config', 'user.name', 'xopc test']);
    writeFileSync(join(repo, 'app.ts'), 'export const value = 1;\n');
    git(repo, ['add', 'app.ts']);
    git(repo, ['commit', '-m', 'init']);

    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    const projects = new ProjectService();
    projectId = projects.create({ name: 'Route Test', workspaceRoot: repo }).id;
    store = new ExecutionEnvironmentStore();
    manager = new LocalWorktreeManager({ store, stateDir });

    app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, {
        kind: 'device',
        principalId: 'device-1',
        scopes: ['workspace.read', 'workspace.write'],
      });
      await next();
    });
    registerExecutionEnvironmentRoutes(app, {
      service: {
        projects,
        getActiveWebchatRunId: () => undefined,
        emit: () => undefined,
      } as unknown as AuthenticatedRouteDeps['service'],
    } as AuthenticatedRouteDeps);
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = prevStateDir;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('inspects, applies, and discards worktree delivery over HTTP and runs dry-run GC', async () => {
    const env = await manager.provisionManagedWorktree({
      projectId,
      repositoryPath: repo,
      skipHydration: true,
    });
    writeFileSync(join(env.rootPath, 'app.ts'), 'export const value = 42;\n');

    const inspectRes = await app.request(`/api/execution-environments/${env.id}/delivery`);
    expect(inspectRes.status).toBe(200);
    const inspectBody = await inspectRes.json() as {
      ok: boolean;
      delivery: { changedFiles: string[]; applyCheck?: { clean: boolean }; rootFileResourceId?: string };
    };
    expect(inspectBody.ok).toBe(true);
    expect(inspectBody.delivery.changedFiles).toEqual(['app.ts']);
    expect(inspectBody.delivery.applyCheck).toEqual({ clean: true });
    expect(inspectBody.delivery.rootFileResourceId).toBeTruthy();

    const applyRes = await app.request(`/api/execution-environments/${env.id}/delivery/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cleanup: false }),
    });
    expect(applyRes.status).toBe(200);
    expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('export const value = 42;\n');
    expect(existsSync(env.rootPath)).toBe(true);

    const gcDryRes = await app.request('/api/execution-environments/gc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dryRun: true, projectId }),
    });
    expect(gcDryRes.status).toBe(200);
    const gcDryBody = await gcDryRes.json() as { ok: boolean; result: { dryRun: boolean } };
    expect(gcDryBody.ok).toBe(true);
    expect(gcDryBody.result.dryRun).toBe(true);

    const discardRes = await app.request(`/api/execution-environments/${env.id}/delivery/discard`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(discardRes.status).toBe(200);
    expect(existsSync(env.rootPath)).toBe(false);
  });
});
