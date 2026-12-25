import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import { seedTestAgentCatalog } from '../../../../agent-catalog/test-support.js';
import { fileResourceId, fileSpaceId, SPACE_LIBRARY_SPACE_ID } from '../../../../files/file-service.js';
import { saveMediaBuffer } from '../../../../media/store.js';
import { effectiveWorkspacePathForSession } from '../../../../session/session-workspace.js';
import { archiveSpaceContent, spaceMarkdown } from '../../../../space/ingest.js';
import { getSpaceItem } from '../../../../space/repository.js';
import { getSessionConfig, setSessionConfig } from '../../../../storage/sqlite/config-repository.js';
import { getProjectForSession } from '../../../../projects/workspace.js';
import { ensureSessionRecord, patchSessionMetadata } from '../../../../storage/sqlite/session-repository.js';
import { ProjectService } from '../../../../projects/index.js';
import {
  closeXopcDatabase,
  getSqliteDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../../storage/sqlite/index.js';
import type { GatewayService } from '../../../service.js';
import { TaskRunRepository } from '../../../../tasks/task-run-repository.js';
import { registerFilesRoutes } from '../files.js';

describe('files routes', () => {
  let stateDir: string;
  let previousStateDir: string | undefined;

  beforeEach(() => {
    previousStateDir = process.env.XOPC_STATE_DIR;
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-files-routes-'));
    process.env.XOPC_STATE_DIR = stateDir;
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedTestAgentCatalog();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    if (previousStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = previousStateDir;
    rmSync(stateDir, { recursive: true, force: true });
  });

  function appFor(workspaceRoot: string, agents = [{ id: 'main', workspace: workspaceRoot }]) {
    seedTestAgentCatalog({ agents });
    const config = ConfigSchema.parse({});
    const projects = new ProjectService();
    const project = projects.findByWorkspaceRoot(workspaceRoot) ?? projects.create({ name: 'Files', workspaceRoot });
    const service = {
      currentConfig: config,
      projects,
      agentService: { getResolvedWorkspaceForSession: () => workspaceRoot },
      sessions: { getEffectiveWorkspacePath: async (key: string) => effectiveWorkspacePathForSession(config, key, getSessionConfig(key), getProjectForSession(key)) },
    } as unknown as GatewayService;
    const app = new Hono();
    registerFilesRoutes(app, { service } as never);
    return { app, project };
  }

  it('saves an immutable snapshot and makes duplicate requests idempotent', async () => {
    const workspace = join(stateDir, 'versioned');
    mkdirSync(workspace);
    const file = join(workspace, 'report.html');
    writeFileSync(file, '<p>first</p>');
    const { app } = appFor(workspace);
    const base = '/api/files/' + fileResourceId(fileSpaceId(realpathSync(workspace)), 'report.html');
    const { resource } = await (await app.request(base)).json() as { resource: { revision: string } };
    const id = randomUUID();
    const save = (versionId: string) => app.request(base + '/versions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: versionId, revision: resource.revision }),
    });
    const [first, duplicate] = await Promise.all([save(id), save(id)]);
    expect(first.status).toBe(201);
    expect(duplicate.status).toBe(201);
    expect(await duplicate.json()).toEqual(await first.json());
    expect(readFileSync(file, 'utf8')).toBe('<p>first</p>');
    writeFileSync(file, '<p>changed</p>');
    expect((await save(randomUUID())).status).toBe(409);
    expect(await (await app.request(base + '/versions')).json()).toMatchObject({ versions: [{ id }] });
    expect(await (await app.request(base + '/versions/' + id + '/content')).text()).toBe('<p>first</p>');
  });

  it('restores persisted session workspaces for context and direct IDs after restart', async () => {
    const agentRoot = join(stateDir, 'agent');
    const overrideRoot = join(stateDir, 'session');
    mkdirSync(agentRoot);
    mkdirSync(overrideRoot);
    writeFileSync(join(overrideRoot, 'report.md'), 'session report');
    const key = "abc3aeed-ef6c-49ca-8a31-7afd92f4683f";
    ensureSessionRecord(key, agentRoot, { agentId: "main" });
    setSessionConfig(key, { workingDirectoryOverride: overrideRoot }, agentRoot);
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    const { app } = appFor(agentRoot);
    const id = fileResourceId(fileSpaceId(realpathSync(overrideRoot)), 'report.md');
    const direct = await app.request(`/api/files/${id}/content`);
    expect(direct.status).toBe(200);
    expect(await direct.text()).toBe('session report');
    const context = await app.request(`/api/files/contexts/session/${encodeURIComponent(key)}`);
    expect(context.status).toBe(200);
    expect(await context.json()).toMatchObject({ space: { id: fileSpaceId(realpathSync(overrideRoot)) } });
  });

  it('restores the project binding ahead of a session directory override', async () => {
    const agentRoot = join(stateDir, 'agent');
    const overrideRoot = join(stateDir, 'override');
    const projectRoot = join(stateDir, 'project');
    for (const root of [agentRoot, overrideRoot, projectRoot]) mkdirSync(root);
    const key = "bd9a09c7-329c-4751-86e4-6d5a67d76e32";
    ensureSessionRecord(key, agentRoot, { agentId: "main" });
    setSessionConfig(key, { workingDirectoryOverride: overrideRoot }, agentRoot);
    const project = new ProjectService().create({ name: 'Bound project', workspaceRoot: projectRoot });
    patchSessionMetadata(key, { projectId: project.id });
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    const { app } = appFor(agentRoot);
    const response = await app.request(`/api/files/contexts/session/${encodeURIComponent(key)}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ space: { id: fileSpaceId(realpathSync(projectRoot)) } });
    const spaces = await (await app.request('/api/files/spaces')).json() as { spaces: Array<{ id: string }> };
    expect(spaces.spaces.some((space) => space.id === fileSpaceId(realpathSync(overrideRoot)))).toBe(false);
  });

  it('uses the configured default agent regardless of workspace modification order', async () => {
    const main = join(stateDir, 'main');
    const alternate = join(stateDir, 'alternate');
    mkdirSync(main);
    mkdirSync(alternate);
    utimesSync(main, 1000, 1000);
    utimesSync(alternate, 2000, 2000);
    const { app } = appFor(main, [
      { id: 'alternate', workspace: alternate }, { id: 'main', workspace: main },
    ]);
    const response = await app.request('/api/files/default-space');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ space: { id: fileSpaceId(realpathSync(main)) } });
  });

  it('returns an opaque managed resource for a file-space root', async () => {
    const workspaceRoot = join(stateDir, 'workspace');
    mkdirSync(workspaceRoot);
    const { app } = appFor(workspaceRoot);
    const spaceId = fileSpaceId(realpathSync(workspaceRoot));

    const response = await app.request(`/api/files/spaces/${spaceId}/root`);

    expect(response.status).toBe(200);
    const body = await response.json() as { resource: Record<string, unknown> };
    expect(body.resource).toMatchObject({
      id: fileResourceId(spaceId, ''),
      spaceId,
      name: 'workspace',
      relativePath: '',
      parentPath: '',
      kind: 'directory',
    });
    expect(body.resource).not.toHaveProperty('absolutePath');
    expect(body.resource).not.toHaveProperty('root');
  });

  it('supports fuzzy paths and empty-query file suggestions', async () => {
    const root = join(stateDir, 'workspace');
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'report.md'), 'report');
    const { app } = appFor(root);
    const spaceId = fileSpaceId(realpathSync(root));
    const fuzzyResponse = await app.request(`/api/files/search?spaceId=${spaceId}&q=dcrpt`);
    expect(fuzzyResponse.status).toBe(200);
    expect(await fuzzyResponse.json()).toMatchObject({ items: [{ relativePath: 'docs/report.md' }] });

    const pathResponse = await app.request(`/api/files/search?spaceId=${spaceId}&q=${encodeURIComponent('docs/')}`);
    expect(pathResponse.status).toBe(200);
    expect(await pathResponse.json()).toMatchObject({ items: [{ relativePath: 'docs/report.md' }] });

    const emptyResponse = await app.request(`/api/files/search?spaceId=${spaceId}&q=`);
    expect(emptyResponse.status).toBe(200);
    const emptyBody = await emptyResponse.json() as { items: Array<{ relativePath: string; kind: string }> };
    expect(emptyBody.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ relativePath: 'docs', kind: 'directory' }),
      expect.objectContaining({ relativePath: 'docs/report.md', kind: 'file' }),
    ]));
  });

  it('returns only the newest files across nested directories', async () => {
    const root = join(stateDir, 'workspace');
    mkdirSync(join(root, 'docs'), { recursive: true });
    mkdirSync(join(root, 'node_modules'), { recursive: true });
    writeFileSync(join(root, 'old.md'), 'old');
    writeFileSync(join(root, 'docs', 'new.md'), 'new');
    writeFileSync(join(root, 'node_modules', 'ignored.md'), 'ignored');
    utimesSync(join(root, 'old.md'), 1_000, 1_000);
    utimesSync(join(root, 'docs', 'new.md'), 3_000, 3_000);
    utimesSync(join(root, 'node_modules', 'ignored.md'), 4_000, 4_000);
    const { app } = appFor(root);

    const response = await app.request('/api/files/recent?limit=1');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [{ relativePath: 'docs/new.md' }] });
  });

  it.each(['note.markdown', '.env', 'deploy.sh', 'notes.custom'])(
    'edits supported text file %s using the returned revision',
    async (name) => {
      const root = join(stateDir, 'workspace');
      mkdirSync(root);
      writeFileSync(join(root, name), '# Before');
      const { app } = appFor(root);
      const id = fileResourceId(fileSpaceId(realpathSync(root)), name);
      const resource = await (await app.request(`/api/files/${id}`)).json() as { resource: { revision: string; capabilities: string[] } };
      expect(resource.resource.capabilities).toContain('edit');
      const saved = await app.request(`/api/files/${id}/content`, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: '# After', revision: resource.resource.revision }),
      });
      expect(saved.status).toBe(200);
      expect(readFileSync(join(root, name), 'utf8')).toBe('# After');
    },
  );

  it('lists and opens internal symlinks while rejecting escapes and terminating cycles', async () => {
    const root = join(stateDir, 'workspace');
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'report.md'), '# Linked');
    writeFileSync(join(stateDir, 'outside.md'), 'secret');
    symlinkSync(join(root, 'docs', 'report.md'), join(root, 'alias.md'));
    symlinkSync(join(root, 'docs'), join(root, 'shortcut'));
    symlinkSync(root, join(root, 'docs', 'cycle'));
    symlinkSync(join(stateDir, 'outside.md'), join(root, 'escape.md'));
    const { app } = appFor(root);
    const spaceId = fileSpaceId(realpathSync(root));
    const children = await (await app.request(`/api/files/spaces/${spaceId}/children`)).json() as { items: Array<{ name: string; id: string }> };
    expect(children.items.map((item) => item.name)).toEqual(['docs', 'shortcut', 'alias.md']);
    const alias = children.items.find((item) => item.name === 'alias.md')!;
    expect(await (await app.request(`/api/files/${alias.id}/content`)).text()).toBe('# Linked');
    const nested = await (await app.request(`/api/files/spaces/${spaceId}/children?path=shortcut`)).json() as { items: Array<{ relativePath: string }> };
    expect(nested.items.map((item) => item.relativePath)).toContain('shortcut/report.md');
    expect((await app.request('/api/files/recent')).status).toBe(200);
    expect((await app.request(`/api/files/${fileResourceId(spaceId, 'escape.md')}/content`)).status).toBe(400);
  });

  it('resolves external file actions without granting managed file access', async () => {
    const root = join(stateDir, 'workspace');
    mkdirSync(root);
    const outside = join(stateDir, 'report.pdf');
    writeFileSync(outside, 'external');
    const { app } = appFor(root);
    const spaceId = fileSpaceId(realpathSync(root));
    ensureSessionRecord("f964e453-e547-42a9-99ef-50633928e66a", root, { agentId: "main" });
    const resolveReference = (path: string) => app.request('/api/files/resolve-reference', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId, path, conversationId: 'f964e453-e547-42a9-99ef-50633928e66a' }),
    });
    const response = await resolveReference(outside);
    expect(response.status).toBe(200);
    const { reference } = await response.json() as { reference: { fileRefId: string; capabilities: string[]; manageRoute?: string } };
    expect(reference.capabilities).toEqual(['openExternal', 'revealInFolder', 'copyPath']);
    expect(reference.manageRoute).toBe('/settings/gateway');
    const action = (conversationId: string, kind = 'openExternal') => app.request(`/api/files/references/${reference.fileRefId}/action`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: kind, conversationId }),
    });
    expect((await action('f964e453-e547-42a9-99ef-50633928e66b')).status).toBe(403);
    expect((await action('f964e453-e547-42a9-99ef-50633928e66a', 'edit')).status).toBe(403);
    const opened = await action('f964e453-e547-42a9-99ef-50633928e66a');
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({ absolutePath: realpathSync(outside) });
    expect((await app.request(`/api/files/${spaceId + '.' + Buffer.from('../report.pdf').toString('base64url')}/content`)).status).toBe(400);
    const missing = await resolveReference(join(stateDir, 'missing.pdf'));
    expect(await missing.json()).toMatchObject({ reference: { scope: 'missing', exists: false } });
    const parent = await resolveReference('../report.pdf');
    expect(await parent.json()).toMatchObject({ reference: { scope: 'external', exists: true } });
  });

  it('serializes edits across a symlink and its target', async () => {
    const root = join(stateDir, 'workspace');
    mkdirSync(root);
    writeFileSync(join(root, 'note.md'), '# Before');
    symlinkSync(join(root, 'note.md'), join(root, 'alias.md'));
    const { app } = appFor(root);
    const spaceId = fileSpaceId(realpathSync(root));
    const id = fileResourceId(spaceId, 'note.md');
    const aliasId = fileResourceId(spaceId, 'alias.md');
    const { resource } = await (await app.request(`/api/files/${id}`)).json() as { resource: { revision: string } };
    const edit = (fileId: string) => app.request(`/api/files/${fileId}/content`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: fileId, revision: resource.revision }),
    });
    const responses = await Promise.all([edit(aliasId), edit(id)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const winningIndex = responses.findIndex((response) => response.status === 200);
    expect(await responses[winningIndex].json()).toMatchObject({ resource: { id: [aliasId, id][winningIndex] } });
  });

  it('exposes managed project resources without host paths', async () => {
    const workspace = join(stateDir, 'workspace');
    mkdirSync(join(workspace, 'docs'), { recursive: true });
    writeFileSync(join(workspace, 'docs', 'brief.md'), '# Brief');
    const outside = join(stateDir, 'outside.txt');
    writeFileSync(outside, 'secret');
    symlinkSync(outside, join(workspace, 'escape.txt'));
    const { app, project } = appFor(workspace);

    const context = await app.request(`/api/files/contexts/project/${project.id}`);
    expect(context.status).toBe(200);
    const contextBody = await context.json() as { space: { id: string; root?: string } };
    expect(contextBody.space.root).toBeUndefined();

    const children = await app.request(`/api/files/spaces/${contextBody.space.id}/children`);
    const body = await children.json() as { items: Array<{ name: string; id: string }> };
    expect(body.items.map((item) => item.name)).toEqual(['docs']);

    const resolved = await app.request('/api/files/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId: contextBody.space.id, path: 'docs/brief.md' }),
    });
    const resource = (await resolved.json() as { resource: { id: string; revision: string } }).resource;
    const hostPath = await app.request(`/api/files/${encodeURIComponent(resource.id)}/host-path`);
    expect(hostPath.status).toBe(200);
    expect(await hostPath.json()).toEqual({ absolutePath: realpathSync(join(workspace, 'docs', 'brief.md')) });
    const content = await app.request(`/api/files/${encodeURIComponent(resource.id)}/content`);
    expect(await content.text()).toBe('# Brief');
    expect(content.headers.get('etag')).toBe(resource.revision);
  });

  it('downloads files with non-ASCII names using an RFC 5987 content disposition', async () => {
    const workspace = join(stateDir, 'workspace');
    const fileName = '销售明细查询-按客户分类汇总.xlsx';
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, fileName), 'workbook');
    const { app, project } = appFor(workspace);

    const context = await app.request(`/api/files/contexts/project/${project.id}`);
    const spaceId = (await context.json() as { space: { id: string } }).space.id;
    const resolved = await app.request('/api/files/resolve', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId, path: fileName }),
    });
    const resource = (await resolved.json() as { resource: { id: string } }).resource;

    const response = await app.request(`/api/files/${encodeURIComponent(resource.id)}/content`);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('workbook');
    expect(response.headers.get('content-type'))
      .toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(response.headers.get('content-disposition')).toContain(`filename*=UTF-8''${encodeURIComponent(fileName)}`);
  });

  it('resolves forwarded relative links against the producing task workspace, including name collisions', async () => {
    const root = join(stateDir, 'personal');
    const workerRoot = join(stateDir, 'coder');
    mkdirSync(root);
    mkdirSync(workerRoot);
    writeFileSync(join(root, 'report.html'), 'unrelated personal file');
    writeFileSync(join(workerRoot, 'report.html'), 'worker result');
    writeFileSync(join(workerRoot, 'report.png'), 'worker image');
    const { app } = appFor(root, [{ id: 'main', workspace: root }, { id: 'coder', workspace: workerRoot }]);
    const workerId = 'cd747d63-04e8-45dc-963f-6e910de8f7b2';
    ensureSessionRecord(workerId, workerRoot, { agentId: 'coder' });
    vi.spyOn(TaskRunRepository.prototype, 'get').mockReturnValue({ conversationId: workerId } as never);
    for (const name of ['report.html', 'report.png']) {
      const response = await app.request('/api/files/resolve', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ spaceId: fileSpaceId(realpathSync(root)), path: name, taskRunId: 'producing-run' }),
      });
      expect(response.status).toBe(200);
      const { resource, absolutePath } = await response.json() as { resource: { id: string }; absolutePath: string };
      expect(absolutePath).toBe(realpathSync(join(workerRoot, name)));
      expect(await (await app.request(`/api/files/${resource.id}/content`)).text()).toBe(name.endsWith('.html') ? 'worker result' : 'worker image');
    }
    vi.spyOn(TaskRunRepository.prototype, 'get').mockReturnValue(undefined);
    expect((await app.request('/api/files/resolve', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId: fileSpaceId(realpathSync(root)), path: 'report.html', taskRunId: 'missing-run' }),
    })).status).toBe(404);
  });

  it('previews local files outside the workspace without granting write access', async () => {
    const workspace = join(stateDir, 'workspace');
    const inside = join(workspace, 'result.xlsx');
    const outside = join(stateDir, 'outside.xlsx');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(inside, 'inside');
    writeFileSync(outside, 'outside');
    const { app, project } = appFor(workspace);
    const context = await app.request(`/api/files/contexts/project/${project.id}`);
    const spaceId = (await context.json() as { space: { id: string } }).space.id;

    const resolvePath = (path: string) => app.request('/api/files/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId, path }),
    });

    expect((await resolvePath(inside)).status).toBe(200);
    expect((await resolvePath('../outside.xlsx')).status).toBe(200);
    const response = await resolvePath(outside);
    expect(response.status).toBe(200);
    const { resource, absolutePath } = await response.json() as { resource: { id: string; revision: string; capabilities: string[] }; absolutePath: string };
    expect(absolutePath).toBe(realpathSync(outside));
    expect(resource.capabilities).toContain('preview');
    expect(resource.capabilities).not.toContain('edit');
    expect(await (await app.request(`/api/files/${resource.id}/content`)).text()).toBe('outside');
    const edit = await app.request(`/api/files/${resource.id}/content`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'changed', revision: resource.revision }),
    });
    expect(edit.status).toBe(403);
    expect((await app.request(`/api/files/${resource.id}`, { method: 'DELETE' })).status).toBe(403);
    // Host IDs remain readable after a new service instance is created.
    expect(await (await appFor(workspace).app.request(`/api/files/${resource.id}/content`)).text()).toBe('outside');
    expect((await resolvePath(join(stateDir, 'missing.xlsx'))).status).toBe(404);
  });

  it('uses revisions for edits and never overwrites uploads', async () => {
    const workspace = join(stateDir, 'workspace');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'note.txt'), 'one');
    const { app, project } = appFor(workspace);
    const context = await app.request(`/api/files/contexts/project/${project.id}`);
    const spaceId = (await context.json() as { space: { id: string } }).space.id;
    const resolved = await app.request('/api/files/resolve', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId, path: 'note.txt' }),
    });
    const resource = (await resolved.json() as { resource: { id: string; revision: string } }).resource;

    const edit = await app.request(`/api/files/${encodeURIComponent(resource.id)}/content`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'two', revision: resource.revision }),
    });
    expect(edit.status).toBe(200);
    expect(readFileSync(join(workspace, 'note.txt'), 'utf8')).toBe('two');
    const stale = await app.request(`/api/files/${encodeURIComponent(resource.id)}/content`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'three', revision: resource.revision }),
    });
    expect(stale.status).toBe(409);

    const form = new FormData();
    form.set('directory', '');
    form.set('file', new File(['replacement'], 'note.txt', { type: 'text/plain' }));
    expect((await app.request(`/api/files/spaces/${spaceId}/upload`, { method: 'POST', body: form })).status).toBe(409);
    expect(readFileSync(join(workspace, 'note.txt'), 'utf8')).toBe('two');
  });

  it('uploads into a nested directory and deletes only files', async () => {
    const workspace = join(stateDir, 'workspace');
    mkdirSync(join(workspace, 'docs'), { recursive: true });
    const { app, project } = appFor(workspace);
    const context = await app.request(`/api/files/contexts/project/${project.id}`);
    const spaceId = (await context.json() as { space: { id: string } }).space.id;

    const form = new FormData();
    form.set('directory', 'docs');
    form.set('file', new File(['nested'], 'report.txt', { type: 'text/plain' }));
    const uploaded = await app.request(`/api/files/spaces/${spaceId}/upload`, { method: 'POST', body: form });
    expect(uploaded.status).toBe(201);
    const uploadedResource = (await uploaded.json() as { resource: { id: string; relativePath: string; capabilities: string[] } }).resource;
    expect(uploadedResource).toMatchObject({ relativePath: 'docs/report.txt' });
    expect(uploadedResource.capabilities).toContain('delete');
    expect(readFileSync(join(workspace, 'docs', 'report.txt'), 'utf8')).toBe('nested');

    const directoryId = fileResourceId(spaceId, 'docs');
    expect((await app.request(`/api/files/${encodeURIComponent(directoryId)}`, { method: 'DELETE' })).status).toBe(400);
    expect((await app.request(`/api/files/${encodeURIComponent(uploadedResource.id)}`, { method: 'DELETE' })).status).toBe(200);
    expect((await app.request(`/api/files/${encodeURIComponent(uploadedResource.id)}`)).status).toBe(404);
  });

  it('accepts only one concurrent edit for the same revision', async () => {
    const workspace = join(stateDir, 'workspace');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'note.txt'), 'one');
    const { app, project } = appFor(workspace);
    const context = await app.request(`/api/files/contexts/project/${project.id}`);
    const spaceId = (await context.json() as { space: { id: string } }).space.id;
    const resolved = await app.request('/api/files/resolve', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId, path: 'note.txt' }),
    });
    const resource = (await resolved.json() as { resource: { id: string; revision: string } }).resource;
    const url = `/api/files/${encodeURIComponent(resource.id)}/content`;
    const request = (content: string) => app.request(url, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content, revision: resource.revision }),
    });

    const responses = await Promise.all([request('two'), request('three')]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(['two', 'three']).toContain(readFileSync(join(workspace, 'note.txt'), 'utf8'));
  });

  it('previews archived Library (Space) HTML and inline Markdown files by filename, URI, or deleted path', async () => {
    const workspace = join(stateDir, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const { app, project } = appFor(workspace);
    const spaceId = fileSpaceId(realpathSync(workspace));
    const convA = randomUUID();
    const convB = randomUUID();
    ensureSessionRecord(convA, workspace, { agentId: 'main' });
    ensureSessionRecord(convB, workspace, { agentId: 'main' });

    const htmlA = Buffer.from('<!doctype html><h1>Today Review A</h1>', 'utf8');
    const htmlB = Buffer.from('<!doctype html><h1>Today Review B</h1>', 'utf8');
    const mediaA = await saveMediaBuffer(htmlA, {
      bucket: 'outbound',
      contentType: 'text/html',
      originalFilename: 'today-proactive-xopc-review.html',
    });
    const mediaB = await saveMediaBuffer(htmlB, {
      bucket: 'outbound',
      contentType: 'text/html',
      originalFilename: 'today-proactive-xopc-review.html',
    });

    const db = getSqliteDatabase();
    const itemA = archiveSpaceContent(db, {
      key: `turn:${convA}:1`,
      kind: 'chat',
      conversationId: convA,
      projectId: project.id,
      createdAt: 1000,
    }, `media:${mediaA.id}`, 'today-proactive-xopc-review.html', {
      kind: 'site',
      mediaId: mediaA.id,
      fileName: 'today-proactive-xopc-review.html',
      mimeType: 'text/html',
      size: htmlA.length,
      sha256: createHash('sha256').update(htmlA).digest('hex'),
    })!;
    const itemB = archiveSpaceContent(db, {
      key: `turn:${convB}:1`,
      kind: 'chat',
      conversationId: convB,
      createdAt: 2000,
    }, `media:${mediaB.id}`, 'today-proactive-xopc-review.html', {
      kind: 'site',
      mediaId: mediaB.id,
      fileName: 'today-proactive-xopc-review.html',
      mimeType: 'text/html',
      size: htmlB.length,
      sha256: createHash('sha256').update(htmlB).digest('hex'),
    })!;
    const versionA = getSpaceItem(itemA)!.currentVersion.id;

    // Conversation-scoped filename lookup prefers convA even though convB is newer.
    const resolvedA = await app.request('/api/files/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId, path: 'today-proactive-xopc-review.html', conversationId: convA }),
    });
    expect(resolvedA.status).toBe(200);
    const bodyA = await resolvedA.json() as { resource: { id: string; spaceId: string; name: string; relativePath: string; capabilities: string[]; revision: string } };
    expect(bodyA.resource.spaceId).toBe(SPACE_LIBRARY_SPACE_ID);
    expect(bodyA.resource.name).toBe('today-proactive-xopc-review.html');
    expect(bodyA.resource.capabilities).toContain('preview');
    expect(bodyA.resource.capabilities).not.toContain('edit');

    const contentA = await app.request(`/api/files/${encodeURIComponent(bodyA.resource.id)}/content`);
    expect(contentA.status).toBe(200);
    expect(await contentA.text()).toBe('<!doctype html><h1>Today Review A</h1>');

    const hostPathA = await app.request(`/api/files/${encodeURIComponent(bodyA.resource.id)}/host-path`);
    expect(hostPathA.status).toBe(200);
    expect((await hostPathA.json() as { absolutePath: string }).absolutePath).toBe(mediaA.path);

    // Read-only protection for Library items.
    expect((await app.request(`/api/files/${encodeURIComponent(bodyA.resource.id)}/content`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'mutated', revision: bodyA.resource.revision }),
    })).status).toBe(403);
    expect((await app.request(`/api/files/${encodeURIComponent(bodyA.resource.id)}`, { method: 'DELETE' })).status).toBe(403);

    // Missing absolute path still falls back to archived Library copy, and direct URIs work without spaceId.
    for (const candidatePath of [
      '/tmp/deleted-worktree/today-proactive-xopc-review.html',
      `xopc-space:${itemA}/${versionA}`,
      `/api/spaces/items/${itemA}/versions/${versionA}/content`,
      mediaA.uri,
      bodyA.resource.relativePath,
    ]) {
      const res = await app.request('/api/files/resolve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: candidatePath, conversationId: convA }),
      });
      expect(res.status, `expected ${candidatePath} to resolve`).toBe(200);
      const data = await res.json() as { resource: { id: string } };
      expect(await (await app.request(`/api/files/${encodeURIComponent(data.resource.id)}/content`)).text())
        .toBe('<!doctype html><h1>Today Review A</h1>');
    }

    // Inline body-backed Library item (no disk media_id) also previews cleanly.
    const bodyItem = archiveSpaceContent(db, {
      key: `reply:${convB}`,
      kind: 'chat',
      conversationId: convB,
      createdAt: 3000,
    }, `reply:${convB}`, 'Architecture Summary', spaceMarkdown('Architecture Summary', '# Saved in Library'), true)!;
    expect(bodyItem).toBeTruthy();
    const resolvedBody = await app.request('/api/files/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ spaceId, path: 'Architecture Summary.md', conversationId: convB }),
    });
    expect(resolvedBody.status).toBe(200);
    const bodyResource = (await resolvedBody.json() as { resource: { id: string } }).resource;
    expect(await (await app.request(`/api/files/${encodeURIComponent(bodyResource.id)}/content`)).text())
      .toBe('# Saved in Library');
    expect((await app.request(`/api/files/${encodeURIComponent(bodyResource.id)}/host-path`)).status).toBe(404);
    expect(await (await app.request(`/api/files/${encodeURIComponent(bodyResource.id)}/versions`)).json())
      .toEqual({ versions: [] });
    expect(itemB).toBeTruthy();
  });

  it('resolves local files across sibling workspaces, subdirectories, and xopc library directories', async () => {
    const projectRoot = join(stateDir, 'project');
    const coderRoot = join(stateDir, 'coder');
    const notesDir = join(stateDir, 'notes');
    const memoryDir = join(stateDir, 'memory', 'topics');
    mkdirSync(join(projectRoot, 'docs'), { recursive: true });
    mkdirSync(coderRoot, { recursive: true });
    mkdirSync(notesDir, { recursive: true });
    mkdirSync(memoryDir, { recursive: true });

    writeFileSync(join(projectRoot, 'docs', 'nested-report.html'), '<h1>Nested</h1>');
    writeFileSync(join(coderRoot, 'coder-output.html'), '<h1>Coder</h1>');
    writeFileSync(join(notesDir, 'saved-note.html'), '<h1>Note</h1>');
    writeFileSync(join(memoryDir, 'today.md'), '# Memory Topic');

    const { app } = appFor(projectRoot, [
      { id: 'main', workspace: projectRoot },
      { id: 'coder', workspace: coderRoot },
    ]);
    const spaceId = fileSpaceId(realpathSync(projectRoot));

    const checks: Array<[string, string]> = [
      ['nested-report.html', '<h1>Nested</h1>'],
      ['coder-output.html', '<h1>Coder</h1>'],
      ['saved-note.html', '<h1>Note</h1>'],
      ['topics/today.md', '# Memory Topic'],
    ];

    for (const [path, expected] of checks) {
      const resolved = await app.request('/api/files/resolve', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ spaceId, path }),
      });
      expect(resolved.status, `expected ${path} to resolve`).toBe(200);
      const { resource } = await resolved.json() as { resource: { id: string; capabilities: string[] } };
      expect(resource.capabilities).toContain('preview');
      expect(await (await app.request(`/api/files/${encodeURIComponent(resource.id)}/content`)).text()).toBe(expected);
    }
  });
});
