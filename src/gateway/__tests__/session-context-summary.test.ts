import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { LocalWorktreeManager } from '../../execution-environments/local-worktree-manager.js';
import { ExecutionEnvironmentStore } from '../../execution-environments/store.js';
import { fileResourceId, fileSpaceId } from '../../files/file-service.js';
import { ProjectContextRepository } from '../../projects/project-context-repository.js';
import { ProjectStore } from '../../projects/project-store.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { ensureSessionRecord, getCurrentTranscriptId, resetSessionRecord } from '../../storage/sqlite/session-repository.js';
import { insertSessionInput } from '../../storage/sqlite/session-input-repository.js';
import { upsertNoteRecord } from '../../storage/sqlite/notes-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { TaskContextRepository } from '../../tasks/task-context-repository.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { registerSessionsRoutes } from '../hono/routes/sessions.js';
import { gatewayScopes } from '../hono/middleware/scopes.js';
import { setGatewayPrincipal } from '../security/gateway-principal.js';
import type { GatewayScope } from '../security/gateway-scopes.js';
import type { GatewayService } from '../service.js';
import { getSessionContextSummary } from '../session-context/session-context-summary.js';

describe('session context summary', () => {
  let directory: string;
  let projectId: string;
  let config: ReturnType<typeof ConfigSchema.parse>;
  const conversationId = "648c72d6-227a-4e0f-8095-c47cfbe44d4f";
  const owner = ['gateway.admin'] as const;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const note = (id: string, status: 'inbox' | 'trashed' = 'inbox') => upsertNoteRecord({
    id, title: `Title ${id}`, kind: 'thought', status, markdown: 'PRIVATE BODY',
    capturedVia: { channel: 'web' }, createdAt: 1, updatedAt: 1,
  });
  const activeTask = () => {
    const task = new TaskRepository().create({ title: 'Current task', objective: 'PRIVATE OBJECTIVE', projectId });
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, conversationId, agentId: 'main' });
    return task;
  };
  const link = (taskId: string, targetId: string) => new TaskContextRepository().add({
    taskId, targetId, targetKind: 'note', role: 'reference', title: 'STALE PRIVATE TITLE', createdBy: { kind: 'user', id: 'owner' },
  });

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'xopc-context-summary-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(directory, 'xopc.db') });
    seedTestAgentCatalog({ agents: [{ id: 'main', enabled: true, workspace: directory }] });
    config = ConfigSchema.parse({});
    projectId = new ProjectStore().create({ name: 'Project', workspaceRoot: directory }).id;
    ensureSessionRecord(conversationId, directory, { agentId: "main", projectId, customData: {
      sourceBinding: { kind: 'note', sourceId: 'note-a', version: 'v1', attachedAt: 1 }, secret: 'PRIVATE DATA',
    } });
    note('note-a');
  });
  afterEach(() => {
    getSqliteDatabase().exec('PRAGMA query_only = OFF');
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(directory, { recursive: true, force: true });
  });

  it('reads metadata only with the database in read-only mode, merging source provenance', async () => {
    const task = activeTask();
    link(task.id, 'note-a');
    new TaskRepository().create({ title: 'Unrelated task', objective: 'Other', projectId });
    getSqliteDatabase().exec('PRAGMA query_only = ON');
    const result = await getSessionContextSummary(config, conversationId, owner);
    expect(result?.work).toEqual({
      project: { id: projectId, title: 'Project' },
      task: { id: task.id, title: task.title, status: task.status },
      delegatedTasks: [],
      delegatedTaskCount: 0,
    });
    expect(result?.sources).toEqual([{ kind: 'note', id: 'note-a', title: 'Title note-a', origins: [{ kind: 'session' }, { kind: 'task' }] }]);
    expect(result?.environment).toMatchObject({ kind: 'local_checkout', rootPath: directory, available: true });
    expect(result?.environment?.rootFileResourceId).toBeTruthy();
    expect(result?.unavailableSections).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|Unrelated/);
  });

  it('does not infer a current task from project membership', async () => {
    new TaskRepository().create({ title: 'Unrelated', objective: 'Other', projectId });
    expect((await getSessionContextSummary(config, conversationId, owner))?.work.task).toBeUndefined();
  });

  it('hides deleted and trashed titles, never using stored edge labels', async () => {
    const task = activeTask();
    link(task.id, 'deleted');
    note('note-a', 'trashed');
    const result = await getSessionContextSummary(config, conversationId, owner);
    expect(result?.sources).toHaveLength(2);
    expect(result?.sources.every((source) => source.unavailable && !source.title)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Title|STALE/);
  });

  it('bounds the source list and reports overflow', async () => {
    const task = activeTask();
    for (let i = 0; i < 30; i++) link(task.id, `source-${i}`);
    appendTranscriptEntry(conversationId, {
      role: 'user', content: 'Latest', metadata: { sourceContexts: [
        { kind: 'file', sourceId: 'latest-file', version: '1', title: 'latest.ts' },
      ] },
    } as Parameters<typeof appendTranscriptEntry>[1]);
    const result = await getSessionContextSummary(config, conversationId, owner);
    expect(result?.sources).toHaveLength(20);
    expect(result?.sourcesHasMore).toBe(true);
    expect(result?.sources[0]?.id).toBe('note-a');
    expect(result?.sources[1]?.id).toBe('latest-file');
  });

  it('shows only the latest visible turn sources and never trusts a stale Note title', async () => {
    appendTranscriptEntry(conversationId, {
      role: 'user', content: [{ type: 'text', text: 'Review these sources' }], timestamp: Date.now(),
      metadata: { sourceContexts: [
        { kind: 'note', sourceId: 'note-a', version: 'v1', title: 'STALE NOTE TITLE' },
        { kind: 'file', sourceId: 'file-1', version: 'v1', title: 'src/example.ts', fileKind: 'file', content: 'PRIVATE SOURCE BODY' },
        { kind: 'mcp_resource', sourceId: 'resource-1', version: 'v1', title: 'Issue #42' },
      ] },
      media: [{ uri: 'media://inbound/photo.png', name: 'photo.png', type: 'image', data: 'PRIVATE MEDIA BODY' }],
    } as Parameters<typeof appendTranscriptEntry>[1]);
    const result = await getSessionContextSummary(config, conversationId, owner);
    expect(result?.sources).toEqual([
      { kind: 'note', id: 'note-a', title: 'Title note-a', origins: [{ kind: 'session' }, { kind: 'recent' }] },
      { kind: 'file', id: 'file-1', title: 'src/example.ts', fileKind: 'file', origins: [{ kind: 'recent' }] },
      { kind: 'mcp_resource', id: 'resource-1', title: 'Issue #42', origins: [{ kind: 'recent' }] },
      { kind: 'attachment', id: 'media://inbound/photo.png', title: 'photo.png', origins: [{ kind: 'recent' }] },
    ]);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    appendTranscriptEntry(conversationId, {
      role: 'user', content: [{ type: 'text', text: 'Next turn' }], timestamp: Date.now(),
    } as Parameters<typeof appendTranscriptEntry>[1]);
    expect((await getSessionContextSummary(config, conversationId, owner))?.sources).toEqual([
      { kind: 'note', id: 'note-a', title: 'Title note-a', origins: [{ kind: 'session' }] },
    ]);
  });

  it('uses the current queued input, then clears recent sources after transcript reset', async () => {
    appendTranscriptEntry(conversationId, {
      role: 'user', content: 'Earlier', metadata: { sourceContexts: [
        { kind: 'file', sourceId: 'old-file', version: '1', title: 'old.ts' },
      ] },
    } as Parameters<typeof appendTranscriptEntry>[1]);
    insertSessionInput({
      id: 'queued-context', conversationId, clientMessageId: 'queued-context-client',
      expectedTranscriptId: getCurrentTranscriptId(conversationId)!,
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'Next',
      origin: { type: 'endpoint', endpointId: 'test' },
      contextRefs: [{ kind: 'session', sourceId: 'other-session', version: '1', title: 'Other chat' }],
    });
    expect((await getSessionContextSummary(config, conversationId, owner))?.sources.map((source) => source.id))
      .toEqual(['note-a', 'other-session']);
    resetSessionRecord(conversationId, directory);
    expect((await getSessionContextSummary(config, conversationId, owner))?.sources.map((source) => source.id))
      .toEqual(['note-a']);
  });

  it('omits cross-resource data when the device only has sessions.read', async () => {
    activeTask();
    const result = await getSessionContextSummary(config, conversationId, ['sessions.read']);
    expect(result).toMatchObject({ work: {}, sources: [], unavailableSections: ['work', 'sources', 'environment'] });
    expect(result?.environment).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(projectId);
  });

  it('does not reveal task references without tasks.read', async () => {
    const task = activeTask();
    link(task.id, 'task-only-note');
    const result = await getSessionContextSummary(config, conversationId, ['sessions.read', 'workspace.read']);
    expect(result?.work.task).toBeUndefined();
    expect(result?.sources.map((source) => source.id)).toEqual(['note-a']);
  });

  it('reports live branch and detached HEAD without changing the repository', async () => {
    git('init', '--initial-branch=summary-test');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Initial');
    const sha = git('rev-parse', 'HEAD');
    expect((await getSessionContextSummary(config, conversationId, owner))?.environment).toMatchObject({ branch: 'summary-test', headSha: sha, detached: false });
    git('checkout', '--detach');
    expect((await getSessionContextSummary(config, conversationId, owner))?.environment).toMatchObject({ headSha: sha, detached: true });
    expect(git('rev-parse', 'HEAD')).toBe(sha);
  });

  it('never falls back to the project directory when a bound workspace disappears', async () => {
    const rootPath = join(directory, 'bound');
    mkdirSync(rootPath);
    const store = new ExecutionEnvironmentStore();
    const environment = await new LocalWorktreeManager({ store }).registerLocalCheckout({ workspacePath: rootPath });
    store.bind({ conversationId, environmentId: environment.id });
    rmSync(rootPath, { recursive: true });
    expect((await getSessionContextSummary(config, conversationId, owner))?.environment).toMatchObject({ rootPath, available: false });
  });

  it('reports the managed worktree HEAD and fails closed when its Git metadata disappears', async () => {
    const repositoryPath = join(directory, 'repo');
    mkdirSync(repositoryPath);
    const repoGit = (...args: string[]) => execFileSync('git', ['-C', repositoryPath, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    repoGit('init', '--initial-branch=main');
    repoGit('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Initial');
    const store = new ExecutionEnvironmentStore();
    const environment = await new LocalWorktreeManager({ store, stateDir: directory }).provisionManagedWorktree({ projectId, repositoryPath });
    store.bind({ conversationId, environmentId: environment.id });
    expect((await getSessionContextSummary(config, conversationId, owner))?.environment).toMatchObject({
      kind: 'managed_worktree', rootPath: environment.rootPath, available: true, detached: true, headSha: repoGit('rev-parse', 'HEAD'),
    });
    rmSync(join(environment.rootPath, '.git'));
    expect((await getSessionContextSummary(config, conversationId, owner))?.environment).toEqual({
      id: environment.id, kind: 'managed_worktree', rootPath: environment.rootPath, available: false,
    });
  });

  it('returns 404 for missing sessions and enforces the route read scope', async () => {
    const appFor = (scopes: GatewayScope[]) => {
      const app = new Hono();
      app.use('*', async (c, next) => { setGatewayPrincipal(c, { kind: 'device', principalId: 'device', scopes }); await next(); });
      app.use('*', gatewayScopes());
      registerSessionsRoutes(app, { service: { isGatewayReady: () => true, currentConfig: config } as GatewayService });
      return app;
    };
    expect((await appFor(['workspace.read']).request(`/api/sessions/${encodeURIComponent(conversationId)}/context-summary`)).status).toBe(403);
    expect((await appFor(['sessions.read']).request('/api/sessions/missing/context-summary')).status).toBe(404);
    const response = await appFor(['sessions.read']).request(`/api/sessions/${encodeURIComponent(conversationId)}/context-summary`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await response.json()).summary.work).toEqual({});
  });

  it('extracts external links from transcript and merges with project-saved context items', async () => {
    new ProjectContextRepository().upsert(
      projectId,
      {
        kind: 'link',
        target: 'https://github.com/acme/acme-cloud/pull/418#discussion_r42',
        title: 'PR #418 Review · Auth race fix',
        summary: 'Reviewer requested concurrency test',
        pinned: true,
      },
      { kind: 'agent', id: 'main' },
      1000,
    );
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '请帮我看 https://github.com/acme/acme-cloud/pull/418#discussion_r42 和 https://acme.slack.com/archives/C123/p173000001',
      timestamp: 2000,
    } as Parameters<typeof appendTranscriptEntry>[1]);

    const result = await getSessionContextSummary(config, conversationId, owner);
    expect(result?.contextItems).toHaveLength(2);
    expect(result?.contextItems?.[0]).toMatchObject({
      scope: 'project',
      origin: 'agent',
      category: 'pr_review',
      title: 'PR #418 Review · Auth race fix',
      summary: 'Reviewer requested concurrency test',
      mentionedInSession: true,
      pinned: true,
    });
    expect(result?.contextItems?.[1]).toMatchObject({
      scope: 'session',
      origin: 'extracted',
      provider: 'slack',
      category: 'discussion',
      target: 'https://acme.slack.com/archives/C123/p173000001',
    });

    // Without workspace.read, project context items must not be revealed.
    const restricted = await getSessionContextSummary(config, conversationId, ['sessions.read']);
    expect(restricted?.contextItems).toBeUndefined();
  });

  it('dismisses extracted links via route and allows manually re-adding them', async () => {
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: '看看 https://acme.slack.com/archives/C999/p173000002 和 https://github.com/acme/app/pull/55',
      timestamp: 3000,
    } as Parameters<typeof appendTranscriptEntry>[1]);

    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'device', principalId: 'device', scopes: ['gateway.admin'] });
      await next();
    });
    app.use('*', gatewayScopes());
    registerSessionsRoutes(app, { service: { isGatewayReady: () => true, currentConfig: config } as GatewayService });

    const before = await getSessionContextSummary(config, conversationId, owner);
    expect(before?.contextItems?.map((i) => i.target)).toEqual([
      'https://acme.slack.com/archives/C999/p173000002',
      'https://github.com/acme/app/pull/55',
    ]);

    const dismissRes = await app.request(`/api/sessions/${encodeURIComponent(conversationId)}/context-items/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'link', target: 'https://acme.slack.com/archives/C999/p173000002' }),
    });
    expect(dismissRes.status).toBe(200);
    expect((await dismissRes.json()).dismissed).toBe(true);

    const afterDismiss = await getSessionContextSummary(config, conversationId, owner);
    expect(afterDismiss?.contextItems?.map((i) => i.target)).toEqual([
      'https://github.com/acme/app/pull/55',
    ]);

    // Manually re-adding the link via POST restores it.
    const addRes = await app.request(`/api/sessions/${encodeURIComponent(conversationId)}/context-items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'link',
        target: 'https://acme.slack.com/archives/C999/p173000002',
        title: '发布讨论串',
      }),
    });
    expect(addRes.status).toBe(201);
    const afterReAdd = await getSessionContextSummary(config, conversationId, owner);
    expect(afterReAdd?.contextItems?.some((i) => i.target === 'https://acme.slack.com/archives/C999/p173000002' && i.title === '发布讨论串')).toBe(true);
  });

  it('exposes git origin remote as a clickable repoUrl when configured', async () => {
    git('init', '--initial-branch=dev');
    git('remote', 'add', 'origin', 'git@github.com:acme/acme-cloud.git');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Initial');
    const result = await getSessionContextSummary(config, conversationId, owner);
    expect(result?.environment?.repoUrl).toBe('https://github.com/acme/acme-cloud');
  });

  it('deterministically extracts session-produced html/md/pdf report files, filters noise, and deduplicates with saved items', async () => {
    new ProjectContextRepository().upsert(
      projectId,
      {
        kind: 'file',
        target: 'output/design-spec.md',
        title: '核心架构设计文档',
        summary: '已固定的设计稿',
        pinned: true,
      },
      { kind: 'agent', id: 'main' },
      1000,
    );

    const spaceId = fileSpaceId(directory);
    // 1. Built-in write_file writing an html report + a pinned md file + noisy non-report files
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'tc-html', name: 'write_file', arguments: { path: 'output/q4-report.html' } },
        { type: 'toolCall', id: 'tc-md', name: 'write_file', arguments: { path: 'output/design-spec.md' } },
        { type: 'toolCall', id: 'tc-readme', name: 'write_file', arguments: { path: 'README.md' } },
        { type: 'toolCall', id: 'tc-agents', name: 'write_file', arguments: { path: 'AGENTS.md' } },
        { type: 'toolCall', id: 'tc-ts', name: 'write_file', arguments: { path: 'src/index.ts' } },
        { type: 'toolCall', id: 'tc-hidden', name: 'write_file', arguments: { path: '.xopc/cache.html' } },
        { type: 'toolCall', id: 'tc-failed', name: 'write_file', arguments: { path: 'output/failed.html' } },
      ],
      timestamp: 2000,
    } as Parameters<typeof appendTranscriptEntry>[1]);

    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-html',
      toolName: 'write_file',
      content: [{ type: 'text', text: 'File written' }],
      details: {
        path: join(directory, 'output/q4-report.html'),
        delivery: { primary: { kind: 'file', id: fileResourceId(spaceId, 'output/q4-report.html') } },
      },
      timestamp: 2001,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-md',
      toolName: 'write_file',
      content: [{ type: 'text', text: 'File written' }],
      details: { path: join(directory, 'output/design-spec.md') },
      timestamp: 2002,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-readme',
      toolName: 'write_file',
      content: [{ type: 'text', text: 'File written' }],
      details: { path: join(directory, 'README.md') },
      timestamp: 2003,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-agents',
      toolName: 'write_file',
      content: [{ type: 'text', text: 'File written' }],
      details: { path: join(directory, 'AGENTS.md') },
      timestamp: 2004,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-ts',
      toolName: 'write_file',
      content: [{ type: 'text', text: 'File written' }],
      details: { path: join(directory, 'src/index.ts') },
      timestamp: 2005,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-hidden',
      toolName: 'write_file',
      content: [{ type: 'text', text: 'File written' }],
      details: { path: join(directory, '.xopc/cache.html') },
      timestamp: 2006,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-failed',
      toolName: 'write_file',
      isError: true,
      content: [{ type: 'text', text: 'Permission denied' }],
      details: { status: 'failed' },
      timestamp: 2007,
    } as Parameters<typeof appendTranscriptEntry>[1]);

    // 2. Assistant message delivers a PDF report (with Chinese name + space) and provides a nicer title for the HTML report
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: [
        {
          type: 'text',
          text: '已生成报告：[Q4 经营复盘报告](xopc://workspace/file?path=output%2Fq4-report.html) 与 [年度总结 PDF](xopc://workspace/file?path=reports%2F2026%20%E5%B9%B4%E5%BA%A6%E6%80%BB%E7%BB%93.pdf)',
        },
      ],
      timestamp: 2010,
    } as Parameters<typeof appendTranscriptEntry>[1]);

    // 3. apply_patch adds one report and deletes another temporary draft
    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-patch-add',
      toolName: 'apply_patch',
      content: [{ type: 'text', text: 'Patched' }],
      details: {
        changes: [
          { kind: 'add', path: 'docs/temp-draft.md', absolutePath: join(directory, 'docs/temp-draft.md') },
          { kind: 'add', path: 'docs/final-audit.md', absolutePath: join(directory, 'docs/final-audit.md') },
        ],
      },
      timestamp: 2015,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-patch-del',
      toolName: 'apply_patch',
      content: [{ type: 'text', text: 'Patched' }],
      details: {
        changes: [
          { kind: 'delete', path: 'docs/temp-draft.md', absolutePath: join(directory, 'docs/temp-draft.md') },
        ],
      },
      timestamp: 2016,
    } as Parameters<typeof appendTranscriptEntry>[1]);

    const result = await getSessionContextSummary(config, conversationId, owner);
    const items = result?.contextItems ?? [];
    expect(items.map((item) => [item.kind, item.target, item.title, item.origin, item.scope])).toEqual([
      ['file', 'output/design-spec.md', '核心架构设计文档', 'agent', 'project'],
      ['file', 'docs/final-audit.md', 'final-audit.md', 'extracted', 'session'],
      ['file', 'output/q4-report.html', 'Q4 经营复盘报告', 'extracted', 'session'],
      ['file', 'reports/2026 年度总结.pdf', '年度总结 PDF', 'extracted', 'session'],
    ]);
    expect(items[0]?.mentionedInSession).toBe(true);
    expect(items[1]).toMatchObject({ id: 'extracted:file:docs/final-audit.md', category: 'doc' });
  });

  it('dismisses extracted report files and allows restoring via manual save', async () => {
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'tc-send', name: 'send_media', arguments: { filePath: 'reports/weekly.pdf' } }],
      timestamp: 3000,
    } as Parameters<typeof appendTranscriptEntry>[1]);
    appendTranscriptEntry(conversationId, {
      role: 'toolResult',
      toolCallId: 'tc-send',
      toolName: 'send_media',
      content: [{ type: 'text', text: 'Media attached: weekly.pdf (document)' }],
      details: { artifacts: [{ title: 'weekly.pdf', availability: 'available' }] },
      timestamp: 3001,
    } as Parameters<typeof appendTranscriptEntry>[1]);

    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'device', principalId: 'device', scopes: ['gateway.admin'] });
      await next();
    });
    app.use('*', gatewayScopes());
    registerSessionsRoutes(app, { service: { isGatewayReady: () => true, currentConfig: config } as GatewayService });

    const before = await getSessionContextSummary(config, conversationId, owner);
    expect(before?.contextItems?.map((i) => i.target)).toEqual(['reports/weekly.pdf']);

    const deleteRes = await app.request(
      `/api/sessions/${encodeURIComponent(conversationId)}/context-items/${encodeURIComponent('extracted:file:reports/weekly.pdf')}`,
      { method: 'DELETE' },
    );
    expect(deleteRes.status).toBe(200);
    expect((await deleteRes.json()).deleted).toBe(true);

    const afterDismiss = await getSessionContextSummary(config, conversationId, owner);
    expect(afterDismiss?.contextItems).toBeUndefined();

    const addRes = await app.request(`/api/sessions/${encodeURIComponent(conversationId)}/context-items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'file',
        target: 'reports/weekly.pdf',
        title: '周报 PDF',
      }),
    });
    expect(addRes.status).toBe(201);
    const afterRestore = await getSessionContextSummary(config, conversationId, owner);
    expect(afterRestore?.contextItems?.some((i) => i.target === 'reports/weekly.pdf' && i.title === '周报 PDF')).toBe(true);
  });
});
