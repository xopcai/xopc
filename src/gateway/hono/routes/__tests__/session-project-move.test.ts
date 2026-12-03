import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GatewayService } from '../../../service.js';
import { registerSessionLifecycleAndMutationRoutes } from '../sessions/lifecycle-and-mutation-routes.js';
import { ProjectService } from '../../../../projects/project-service.js';
import { ProjectStore } from '../../../../projects/project-store.js';
import { ExecutionEnvironmentStore } from '../../../../execution-environments/store.js';
import { useTestDatabase } from '../../../../storage/sqlite/__tests__/test-database.js';
import {
  ensureSessionRecord,
  getSessionConfig,
  getSessionMetadata,
  setSessionConfig,
} from '../../../../storage/sqlite/index.js';
import { getSqliteDatabase } from '../../../../storage/sqlite/transaction.js';

describe('PATCH /api/sessions/:key project move guards and sync', () => {
  useTestDatabase();

  const tempDirs: string[] = [];
  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  function makeTempDir(prefix: string): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    tempDirs.push(dir);
    return dir;
  }

  function createFixture(options?: { activeRunId?: string }) {
    const projects = new ProjectService();
    const flushCommittedEffects = vi.spyOn(projects, 'flushCommittedEffects');
    const evictSessionAgent = vi.fn();
    const emit = vi.fn();
    const service = {
      projects,
      sessions: {
        getSession: vi.fn(async (key: string) => getSessionMetadata(key)),
        patch: vi.fn(async (key: string) => (getSessionMetadata(key) ? { ok: true } : { ok: false, error: 'Session not found' })),
      },
      agentService: { evictSessionAgent },
      getActiveWebchatRunId: vi.fn(() => options?.activeRunId),
      emit,
    } as unknown as GatewayService;

    const app = new Hono();
    registerSessionLifecycleAndMutationRoutes(app, { service });
    return { app, projects, flushCommittedEffects, evictSessionAgent, emit };
  }

  it('binds an unbound session to a project, aligns transcript cwd, clears stale override, and evicts agent', async () => {
    const oldWorkspace = makeTempDir('xopc-old-ws-');
    const projectWorkspace = makeTempDir('xopc-proj-ws-');
    const { app, projects, flushCommittedEffects, evictSessionAgent, emit } = createFixture();
    const project = projects.create({ name: 'Alpha', workspaceRoot: projectWorkspace });
    const conversationId = 'ae3a0d64-3c41-42cc-a777-d55055c8f801';
    ensureSessionRecord(conversationId, oldWorkspace, { agentId: 'main' });
    setSessionConfig(conversationId, { workingDirectoryOverride: oldWorkspace }, oldWorkspace);

    const res = await app.request(`/api/sessions/${conversationId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.id }),
    });

    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; session: { projectId?: string; cwd?: string } };
    expect(body.ok).toBe(true);
    expect(body.session.projectId).toBe(project.id);

    const transcriptRow = getSqliteDatabase()
      .prepare(`SELECT cwd FROM transcripts WHERE conversation_id = ?`)
      .get(conversationId) as { cwd: string };
    expect(transcriptRow.cwd).toBe(projectWorkspace);
    expect(getSessionConfig(conversationId)?.workingDirectoryOverride).toBeUndefined();
    expect(evictSessionAgent).toHaveBeenCalledWith(conversationId);
    expect(flushCommittedEffects).toHaveBeenCalledWith(project.id);
    expect(emit).toHaveBeenCalledWith('session.updated', { key: conversationId, projectId: project.id });
  });

  it('rejects moving into an archived project', async () => {
    const workspace = makeTempDir('xopc-arch-ws-');
    const { app, projects } = createFixture();
    const project = projects.create({ name: 'Archived Project', workspaceRoot: workspace });
    new ProjectStore().update(project.id, { status: 'archived' });
    const conversationId = 'ae3a0d64-3c41-42cc-a777-d55055c8f802';
    ensureSessionRecord(conversationId, workspace, { agentId: 'main' });

    const res = await app.request(`/api/sessions/${conversationId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.id }),
    });

    expect(res.status).toBe(409);
    expect(getSessionMetadata(conversationId)?.projectId).toBeUndefined();
  });

  it('rejects moving a session while a run is active', async () => {
    const workspace = makeTempDir('xopc-run-ws-');
    const { app, projects } = createFixture({ activeRunId: 'run-live' });
    const project = projects.create({ name: 'Active Target', workspaceRoot: workspace });
    const conversationId = 'ae3a0d64-3c41-42cc-a777-d55055c8f803';
    ensureSessionRecord(conversationId, workspace, { agentId: 'main' });

    const res = await app.request(`/api/sessions/${conversationId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.id }),
    });

    expect(res.status).toBe(409);
    expect(getSessionMetadata(conversationId)?.projectId).toBeUndefined();
  });

  it('rejects moving automation setup or system sessions', async () => {
    const workspace = makeTempDir('xopc-sys-ws-');
    const { app, projects } = createFixture();
    const project = projects.create({ name: 'Target', workspaceRoot: workspace });
    const automationId = 'ae3a0d64-3c41-42cc-a777-d55055c8f804';
    ensureSessionRecord(automationId, workspace, {
      agentId: 'main',
      customData: { automationSetup: { automationId: 'auto-1' } },
    });

    const res = await app.request(`/api/sessions/${automationId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.id }),
    });

    expect(res.status).toBe(409);
    expect(getSessionMetadata(automationId)?.projectId).toBeUndefined();
  });

  it('rejects moving a session with an active execution environment', async () => {
    const workspace = makeTempDir('xopc-env-ws-');
    const { app, projects } = createFixture();
    const project = projects.create({ name: 'Target', workspaceRoot: workspace });
    const conversationId = 'ae3a0d64-3c41-42cc-a777-d55055c8f805';
    ensureSessionRecord(conversationId, workspace, { agentId: 'main' });
    const envStore = new ExecutionEnvironmentStore();
    const created = envStore.create({ projectId: project.id, kind: 'local_checkout', rootPath: workspace });
    const provisioning = envStore.transition({
      environmentId: created.id,
      expectedVersion: created.version,
      toStatus: 'provisioning',
      reason: 'test_provisioning',
    });
    const ready = envStore.transition({
      environmentId: provisioning.id,
      expectedVersion: provisioning.version,
      toStatus: 'ready',
      reason: 'test_ready',
    });
    envStore.bind({ conversationId, environmentId: ready.id });

    const res = await app.request(`/api/sessions/${conversationId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.id }),
    });

    expect(res.status).toBe(409);
    const body = await res.json() as { code?: string };
    expect(body.code).toBe('execution_environment_active');
  });
});
