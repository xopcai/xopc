import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createXopcUseTool } from '../../agent/tools/xopc-use-tool.js';
import { type CapabilityContext } from '../../capabilities/runtime/dispatcher.js';
import { createProductDispatcher } from '../../capabilities/runtime/product.js';
import { ExecutionEnvironmentStore } from '../../execution-environments/store.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { ProjectService } from '../project-service.js';

describe('project deletion capability', () => {
  let directory: string;
  let projects: ProjectService;
  const writer: CapabilityContext = { principalId: 'user', surface: 'http', scopes: ['workspace.write'], authorize: () => true };
  const operation = 'xopc.projects.delete';
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'xopc-project-delete-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(directory, 'xopc.db') });
    projects = new ProjectService();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(directory, { recursive: true, force: true });
  });
  function fixture(id: string, expectedVersion = 1) {
    const dispatcher = createProductDispatcher(undefined, { getProjects: () => projects });
    const input = { id, expectedVersion };
    const options = { ...dispatcher.describe(operation, writer), idempotencyKey: 'delete-project' };
    return { dispatcher, input, options, call: () => dispatcher.call(operation, input, writer, options) };
  }

  it('deletes the project idempotently while preserving local files and other projects', async () => {
    const project = projects.create({ name: 'Deleted', workspaceRoot: directory });
    const other = projects.create({ name: 'Other' });
    const file = join(directory, 'keep.txt');
    writeFileSync(file, 'user content');
    const { call, dispatcher, input, options } = fixture(project.id);
    expect(await call()).toEqual({ ok: true, deleted: true, executionStopConfirmed: false });
    expect(await call()).toEqual({ ok: true, deleted: true, executionStopConfirmed: false });
    expect(projects.get(project.id)).toBeNull();
    expect(projects.get(other.id)).not.toBeNull();
    expect(existsSync(file)).toBe(true);
    const events = getSqliteDatabase().prepare("SELECT * FROM domain_outbox WHERE event_type = 'project.deleted'").all();
    expect(events).toHaveLength(1);
    await expect(dispatcher.call(operation, input, { ...writer, authorize: () => false }, options)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rolls project, event and receipt back when receipt persistence fails', async () => {
    const project = projects.create({ name: 'Rollback' });
    getSqliteDatabase().exec(`CREATE TRIGGER reject_delete_receipt BEFORE INSERT ON capability_operations
      BEGIN SELECT RAISE(ABORT, 'receipt failure'); END`);
    const { call } = fixture(project.id);
    await expect(call()).rejects.toThrow();
    expect(projects.get(project.id)).toEqual(project);
    expect(getSqliteDatabase().prepare("SELECT * FROM domain_outbox WHERE event_type = 'project.deleted'").all()).toHaveLength(0);
    expect(getSqliteDatabase().prepare('SELECT * FROM capability_operations').all()).toHaveLength(0);
    getSqliteDatabase().exec('DROP TRIGGER reject_delete_receipt');
    expect(await call()).toMatchObject({ deleted: true });
  });

  it('does not delete when the project version is stale or a managed worktree exists', async () => {
    const project = projects.create({ name: 'Protected' });
    projects.update(project.id, { name: 'Newer' });
    await expect(fixture(project.id).call()).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    new ExecutionEnvironmentStore().create({
      projectId: project.id,
      kind: 'managed_worktree',
      rootPath: join(directory, 'wt'),
      repositoryRoot: directory,
      gitCommonDir: join(directory, '.git'),
    });
    await expect(fixture(project.id, 2).call()).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(() => projects.delete(project.id)).toThrow('managed worktrees');
    expect(projects.get(project.id)?.version).toBe(2);
  });

  it('retires idle local_checkout environments and releases bindings on delete, while blocking active runs', async () => {
    const project = projects.create({ name: 'With local checkout', workspaceRoot: directory });
    const envStore = new ExecutionEnvironmentStore();
    const created = envStore.create({ projectId: project.id, kind: 'local_checkout', rootPath: directory });
    const provisioning = envStore.transition({ environmentId: created.id, expectedVersion: created.version, toStatus: 'provisioning', reason: 'test' });
    const ready = envStore.transition({ environmentId: created.id, expectedVersion: provisioning.version, toStatus: 'ready', reason: 'test' });
    envStore.bind({ conversationId: 'conv-1', environmentId: ready.id });

    const activeDispatcher = createProductDispatcher(undefined, {
      getProjects: () => projects,
      isConversationActive: (conversationId) => conversationId === 'conv-1',
    });
    const activeOpts = { ...activeDispatcher.describe(operation, writer), idempotencyKey: 'delete-active' };
    await expect(activeDispatcher.call(operation, { id: project.id, expectedVersion: 1 }, writer, activeOpts))
      .rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(projects.get(project.id)).not.toBeNull();

    expect(await fixture(project.id, 1).call()).toMatchObject({ ok: true, deleted: true });
    expect(projects.get(project.id)).toBeNull();
    expect(envStore.get(ready.id)?.status).toBe('deleted');
    expect(envStore.listBindings(ready.id)).toHaveLength(0);
    expect(existsSync(directory)).toBe(true);
  });

  it('replays after reopening the database without recreating the deleted project', async () => {
    const project = projects.create({ name: 'Recover' });
    vi.spyOn(projects, 'flushCommittedEffects').mockImplementationOnce(() => { throw new Error('notification failed'); });
    const { call } = fixture(project.id);
    await expect(call()).rejects.toThrow('notification failed');
    const event = getSqliteDatabase().prepare("SELECT payload_json FROM domain_outbox WHERE event_type = 'project.deleted'").get();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(directory, 'xopc.db') });
    expect(await call()).toMatchObject({ deleted: true });
    expect(getSqliteDatabase().prepare("SELECT payload_json FROM domain_outbox WHERE event_type = 'project.deleted'").get()).toEqual(event);
    expect(projects.get(project.id)).toBeNull();
  });

  it('supports Agent dry run and replay without looking up an already deleted project', async () => {
    const project = projects.create({ name: 'Agent deletion' });
    const tool = createXopcUseTool({ getProjectService: () => projects });
    const args = { projectId: project.id, expectedVersion: 1, idempotencyKey: 'agent-delete' };
    await tool.execute('preview', { mode: 'project', command: 'delete', args, dryRun: true });
    expect(projects.get(project.id)).toEqual(project);
    const first = await tool.execute('delete', { mode: 'project', command: 'delete', args });
    expect(first.details.result).toMatchObject({ deleted: true, executionStopConfirmed: false });
    expect(await tool.execute('replay', { mode: 'project', command: 'delete', args })).toEqual(first);
    expect(projects.get(project.id)).toBeNull();
  });
});
