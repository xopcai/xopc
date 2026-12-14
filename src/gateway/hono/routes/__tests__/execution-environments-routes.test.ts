import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../../../config/schema.js';
import { LocalWorktreeManager } from '../../../../execution-environments/local-worktree-manager.js';
import { ExecutionEnvironmentStore } from '../../../../execution-environments/store.js';
import { ProjectService } from '../../../../projects/project-service.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../../storage/sqlite/index.js';
import type { GatewayService } from '../../../service.js';
import { registerExecutionEnvironmentRoutes } from '../execution-environments.js';
import { registerSessionsRoutes } from '../sessions.js';

describe('local execution environment routes', () => {
  let stateDir: string;
  let app: Hono;
  let store: ExecutionEnvironmentStore;
  let environmentId: string;
  const getActiveWebchatRunId = vi.fn();
  const deleteSession = vi.fn();

  beforeEach(async () => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-environment-routes-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedTestAgentCatalog({ agents: [{ id: 'main', workspace: stateDir }] });
    store = new ExecutionEnvironmentStore();
    const environment = await new LocalWorktreeManager({ store }).registerLocalCheckout({ workspacePath: stateDir });
    environmentId = environment.id;
    store.bind({ conversationId: 'session-a', environmentId });
    getActiveWebchatRunId.mockReset();
    deleteSession.mockReset();
    const service = {
      currentConfig: ConfigSchema.parse({}),
      projects: new ProjectService(),
      emit: vi.fn(),
      getActiveWebchatRunId,
      sessions: { delete: deleteSession, getSession: vi.fn(async () => null) },
    } as unknown as GatewayService;
    app = new Hono();
    registerExecutionEnvironmentRoutes(app, { service });
    registerSessionsRoutes(app, { service });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it.each([
    ['POST', '/api/sessions/session-a/environment'],
    ['DELETE', '/api/sessions/session-a/environment'],
    ['DELETE', '/api/sessions/session-a'],
  ])('rejects %s %s while the session is running', async (method, path) => {
    getActiveWebchatRunId.mockReturnValue('run-a');

    const response = await app.request(path, { method });

    expect(response.status).toBe(409);
    expect(store.resolveBinding('session-a')?.environmentId).toBe(environmentId);
    expect(deleteSession).not.toHaveBeenCalled();
  });

  it('releases an idle local checkout without retiring the user directory', async () => {
    const response = await app.request('/api/sessions/session-a/environment', { method: 'DELETE' });

    expect(response.status).toBe(200);
    expect(store.resolveBinding('session-a')).toBeUndefined();
    expect(store.get(environmentId)?.status).toBe('ready');
  });

  it('refuses direct deletion of a bound environment', async () => {
    const response = await app.request(`/api/execution-environments/${environmentId}`, { method: 'DELETE' });

    expect(response.status).toBe(409);
    expect(store.resolveBinding('session-a')).toBeDefined();
  });

  it('recovers a project session when its local_checkout root disappears via session recover endpoint', async () => {
    const projects = new ProjectService();
    const oldDir = join(stateDir, 'old-project');
    const newDir = join(stateDir, 'new-project');
    mkdirSync(oldDir, { recursive: true });
    mkdirSync(newDir, { recursive: true });
    const project = projects.create({ workspaceRoot: oldDir });
    const env = await new LocalWorktreeManager({ store }).registerLocalCheckout({
      projectId: project.id,
      workspacePath: oldDir,
    });
    store.bind({ conversationId: 'session-project', environmentId: env.id });
    rmSync(oldDir, { recursive: true, force: true });

    const response = await app.request('/api/sessions/session-project/environment/recover', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'relocate', workspaceRoot: newDir }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      project: { workspaceRoot: string };
      environment: { rootPath: string };
      reboundConversationIds: string[];
    };
    const canonicalNewDir = realpathSync(newDir);
    expect(body.ok).toBe(true);
    expect(body.project.workspaceRoot).toBe(canonicalNewDir);
    expect(body.environment.rootPath).toBe(canonicalNewDir);
    expect(body.reboundConversationIds).toEqual(['session-project']);
    expect(store.get(store.resolveBinding('session-project')!.environmentId)?.rootPath).toBe(canonicalNewDir);
  });

  it('returns 409 workspace_root_missing when relocating a project to a non-existent folder without opt-in', async () => {
    const projects = new ProjectService();
    const oldDir = join(stateDir, 'existing-project');
    const missingDir = join(stateDir, 'not-created-yet');
    mkdirSync(oldDir, { recursive: true });
    const project = projects.create({ workspaceRoot: oldDir });

    const response = await app.request(`/api/projects/${project.id}/workspace/relocate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspaceRoot: missingDir }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      ok: false,
      code: 'workspace_root_missing',
    });
  });

  it('detaches a session bound to a missing managed worktree via recover release', async () => {
    const missingWorktree = store.create({
      kind: 'managed_worktree',
      rootPath: join(stateDir, 'missing-worktree'),
      repositoryRoot: join(stateDir, 'missing-repo'),
      gitCommonDir: join(stateDir, 'missing-repo', '.git'),
    });
    const prov = store.transition({
      environmentId: missingWorktree.id,
      expectedVersion: missingWorktree.version,
      toStatus: 'provisioning',
      reason: 'test',
    });
    store.transition({
      environmentId: missingWorktree.id,
      expectedVersion: prov.version,
      toStatus: 'ready',
      reason: 'test',
    });
    store.bind({ conversationId: 'session-wt', environmentId: missingWorktree.id });

    const response = await app.request('/api/sessions/session-wt/environment/recover', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'release' }),
    });

    expect(response.status).toBe(200);
    expect(store.resolveBinding('session-wt')).toBeUndefined();
  });
});
