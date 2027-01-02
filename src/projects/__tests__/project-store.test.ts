import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestDatabase } from '../../../test/sqlite-fixture.js';

import { saveChatSchedule } from '../../chat-schedules/repository.js';
import {
  closeXopcDatabase,
  ensureSessionRecord,
  getSqliteDatabase,
  openXopcDatabase,
  patchSessionMetadata,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { TaskApplicationService, TaskRepository } from '../../tasks/index.js';
import { inferSuggestedProjectDefaultAgentId } from '../project-agent-suggestion.js';
import { inferProjectKind } from '../project-kind.js';
import { ProjectService } from '../project-service.js';
import { canonicalWorkspacePath, ProjectWorkspaceConflictError } from '../workspace-project.js';

const CONVERSATION_ID = "45152f36-8488-43a2-8ead-d08f18f5b1a2";

describe('ProjectService', () => {
  let stateDir: string;
  let projects: ProjectService;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-projects-'));
    resetXopcDatabaseSingletonForTest();
    seedTestDatabase(join(stateDir, 'xopc.db'));
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedTestAgentCatalog({ agents: [{ id: 'main', enabled: true }, { id: 'coder', enabled: true }] });
    projects = new ProjectService();
  });

  afterEach(() => {
    vi.useRealTimers();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('creates unique slugs and lists projects', () => {
    const first = projects.create({ name: 'XOPC Project' });
    const second = projects.create({ name: 'XOPC Project' });

    expect(first.slug).toBe('xopc-project');
    expect(second.slug).toBe('xopc-project-2');
    expect(projects.getBySlug('xopc-project')?.id).toBe(first.id);
    expect(projects.list({ search: 'xopc' }).total).toBe(2);
  });

  it('stores the project outcome, scope, health, and optimistic version', () => {
    const project = projects.create({
      name: 'Outcome project',
      outcome: 'Launch the new task system',
      successCriteria: ['All task runs are traceable'],
      scope: { product: 'tasks' },
      nonGoals: ['Legacy compatibility'],
      health: 'on_track',
      ownerId: 'user-1',
      targetAt: 123_456,
    });
    expect(project).toMatchObject({
      outcome: 'Launch the new task system',
      successCriteria: ['All task runs are traceable'],
      scope: { product: 'tasks' },
      nonGoals: ['Legacy compatibility'],
      health: 'on_track',
      ownerId: 'user-1',
      targetAt: 123_456,
      version: 1,
    });
    expect(projects.update(project.id, { health: 'at_risk' }))
      .toMatchObject({ health: 'at_risk', version: 2 });
  });

  it('stores milestones and immutable project updates in the project detail', () => {
    const project = projects.create({ name: 'Operating project' });
    const milestone = projects.createMilestone(project.id, {
      title: 'Public beta',
      targetAt: 500,
      sortOrder: 2,
    });
    const completed = projects.updateMilestone(project.id, milestone.id, { status: 'completed' });
    const update = projects.createUpdate(project.id, {
      health: 'at_risk',
      summary: 'Beta depends on one external review.',
      progress: ['Execution boundary shipped'],
      risks: ['External review pending'],
      nextSteps: ['Resolve review wait'],
      actor: { kind: 'user', id: 'user-1' },
    });

    expect(completed.status).toBe('completed');
    expect(update).toMatchObject({ health: 'at_risk', risks: ['External review pending'] });
    expect(projects.getWithDetails(project.id)).toMatchObject({
      health: 'at_risk',
      version: 4,
      milestones: [{ id: milestone.id, status: 'completed' }],
      recentUpdates: [{ id: update.id }],
    });
    expect(projects.deleteMilestone(project.id, milestone.id)).toBe(true);
    expect(projects.listMilestones(project.id)).toEqual([]);
  });

  it('searches projects through the project FTS index', () => {
    const first = projects.create({
      name: 'Compiler Renovation',
      brief: 'Replace fragile parser orchestration',
      instructions: 'Track symbol graph rebuild work',
      defaultAgentId: 'coder',
    });
    const second = projects.create({ name: 'Inbox Cleanup', brief: 'Triage daily messages' });

    expect(projects.list({ search: 'symbol graph' }).items.map((project) => project.id)).toEqual([first.id]);
    expect(projects.list({ search: 'daily messages' }).items.map((project) => project.id)).toEqual([second.id]);

    projects.update(first.id, { instructions: 'Archive the old parser plan' });
    expect(projects.list({ search: 'symbol graph' }).total).toBe(0);
    expect(projects.list({ search: 'old parser' }).items.map((project) => project.id)).toEqual([first.id]);

    projects.delete(first.id);
    expect(projects.list({ search: 'old parser' }).total).toBe(0);
  });

  it('uses the workspace folder name when project name is omitted', () => {
    const workspaceRoot = join(stateDir, 'folder-name-project');
    mkdirSync(workspaceRoot, { recursive: true });

    const project = projects.create({ workspaceRoot });

    expect(project.name).toBe('folder-name-project');
    expect(project.slug).toBe('folder-name-project');
  });

  it('requires confirmation before storing a missing workspace root', () => {
    const workspaceRoot = `~/.xopc-test-missing-workspace-root-${process.pid}-${Date.now()}`;
    expect(() => projects.create({ workspaceRoot })).toThrow('Workspace root does not exist');
  });

  it('creates and stores a user-relative workspace root as an absolute path when confirmed', () => {
    const workspaceName = `.xopc-test-created-workspace-root-${process.pid}-${Date.now()}`;
    const workspaceRoot = `~/${workspaceName}`;
    const absoluteRoot = join(homedir(), workspaceName);
    rmSync(absoluteRoot, { recursive: true, force: true });

    const project = projects.create({ workspaceRoot, createWorkspaceRoot: true });

    expect(project.workspaceRoot).toBe(absoluteRoot);
    expect(project.workspaceRoot).not.toContain('~');
    expect(isAbsolute(project.workspaceRoot ?? '')).toBe(true);
    expect(existsSync(absoluteRoot)).toBe(true);

    rmSync(absoluteRoot, { recursive: true, force: true });
  });

  it('stores a user-relative workspace root as an absolute path on update', () => {
    const workspaceName = `.xopc-test-updated-workspace-root-${process.pid}-${Date.now()}`;
    const workspaceRoot = join(homedir(), workspaceName);
    mkdirSync(workspaceRoot, { recursive: true });
    const project = projects.create({ name: 'Update Workspace Root' });

    const updated = projects.update(project.id, { workspaceRoot: `~/${workspaceName}` });

    expect(updated.workspaceRoot).toBe(workspaceRoot);
    expect(updated.workspaceRoot).not.toContain('~');
    expect(isAbsolute(updated.workspaceRoot ?? '')).toBe(true);

    rmSync(workspaceRoot, { recursive: true, force: true });
  });

  it('requires confirmation before updating to a missing workspace root', () => {
    const project = projects.create({ name: 'Missing Update Workspace Root' });
    const workspaceRoot = join(stateDir, 'missing-update-root');

    expect(() => projects.update(project.id, { workspaceRoot })).toThrow('Workspace root does not exist');
  });

  it('prevents binding the same workspace root to multiple projects', () => {
    const workspaceRoot = join(stateDir, 'duplicate-root');
    mkdirSync(workspaceRoot, { recursive: true });
    const first = projects.create({ name: 'First', workspaceRoot });

    expect(() => projects.create({ name: 'Second', workspaceRoot })).toThrow(ProjectWorkspaceConflictError);
    expect(projects.findByWorkspaceRoot(workspaceRoot)?.id).toBe(first.id);
  });

  it('resolves or auto-creates a project for a TUI workspace path', () => {
    const workspaceRoot = join(stateDir, 'auto-project');
    const child = join(workspaceRoot, 'src');
    mkdirSync(child, { recursive: true });

    const created = projects.resolveOrCreateForWorkspacePath({ workspacePath: workspaceRoot, agentId: 'main', autoCreate: true });
    expect(created?.created).toBe(true);
    expect(created?.project.name).toBe('auto-project');

    const matched = projects.resolveOrCreateForWorkspacePath({ workspacePath: child, agentId: 'main', autoCreate: true });
    expect(matched?.created).toBe(false);
    expect(matched?.reason).toBe('contained');
    expect(matched?.project.id).toBe(created?.project.id);
  });

  it('auto-creates a project at the detected project root instead of the launch subdirectory', () => {
    const workspaceRoot = join(stateDir, 'repo-root');
    const child = join(workspaceRoot, 'src', 'feature');
    mkdirSync(child, { recursive: true });
    writeFileSync(join(workspaceRoot, 'package.json'), '{"name":"repo-root"}');

    const created = projects.resolveOrCreateForWorkspacePath({ workspacePath: child, agentId: 'main', autoCreate: true });

    expect(created?.created).toBe(true);
    expect(created?.project.name).toBe('repo-root');
    expect(created?.project.workspaceRoot).toBe(canonicalWorkspacePath(workspaceRoot));
  });

  it('infers coding project kind from workspace markers', () => {
    const workspaceRoot = join(stateDir, 'coding-root');
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, 'tsconfig.json'), '{}');

    const inference = inferProjectKind({ workspaceRoot });

    expect(inference.kind).toBe('coding');
    expect(inference.confidence).toBeGreaterThan(0.7);
  });

  it('defaults coding Git projects to the project directory', () => {
    const workspaceRoot = join(stateDir, 'coding-repository');
    mkdirSync(join(workspaceRoot, '.git'), { recursive: true });
    writeFileSync(join(workspaceRoot, 'package.json'), '{"name":"coding-repository"}');

    expect(projects.create({ workspaceRoot }).executionMode).toBe('local_checkout');
  });

  it('defaults non-Git projects to the local checkout', () => {
    const workspaceRoot = join(stateDir, 'local-project');
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, 'package.json'), '{"name":"local-project"}');

    expect(projects.create({ workspaceRoot }).executionMode).toBe('local_checkout');
  });

  it('does not treat version control metadata alone as a coding project', () => {
    const workspaceRoot = join(stateDir, 'notes-repository');
    mkdirSync(join(workspaceRoot, '.git'), { recursive: true });
    writeFileSync(join(workspaceRoot, 'README.md'), '# Team notes');

    expect(inferProjectKind({ workspaceRoot }).kind).toBe('general');
  });

  it('suggests coder for coding projects when the agent exists', () => {
    const config = {};

    expect(inferSuggestedProjectDefaultAgentId({ config: config as never, projectKind: 'coding' })).toBe('coder');
    expect(inferSuggestedProjectDefaultAgentId({ config: config as never, projectKind: 'general' })).toBeUndefined();
  });

  it('auto-created coding workspace projects can default to coder without using the current session agent', () => {
    const workspaceRoot = join(stateDir, 'auto-coder-project');
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, 'package.json'), '{"name":"auto-coder-project"}');

    const created = projects.resolveOrCreateForWorkspacePath({
      workspacePath: workspaceRoot,
      agentId: 'main',
      defaultAgentId: 'coder',
      autoCreate: true,
    });

    expect(created?.created).toBe(true);
    expect(created?.project.defaultAgentId).toBe('coder');
  });

  it('auto-created general workspace projects can keep the global default dynamic', () => {
    const workspaceRoot = join(stateDir, 'auto-general-project');
    mkdirSync(workspaceRoot, { recursive: true });

    const created = projects.resolveOrCreateForWorkspacePath({
      workspacePath: workspaceRoot,
      agentId: 'main',
      defaultAgentId: undefined,
      autoCreate: true,
    });

    expect(created?.created).toBe(true);
    expect(created?.project.defaultAgentId).toBeUndefined();
  });

  it('checks duplicate workspace roots beyond the first project page', () => {
    const workspaceRoot = join(stateDir, 'paged-duplicate-root');
    mkdirSync(workspaceRoot, { recursive: true });
    const first = projects.create({ name: 'Paged Duplicate', workspaceRoot });
    for (let index = 0; index < 501; index += 1) {
      projects.create({ name: `Filler ${index}` });
    }

    expect(() => projects.create({ name: 'Paged Duplicate Again', workspaceRoot })).toThrow(ProjectWorkspaceConflictError);
    expect(projects.findByWorkspaceRoot(workspaceRoot)?.id).toBe(first.id);
  });

  it('returns an existing archived project for an occupied workspace instead of auto-creating a duplicate', () => {
    const workspaceRoot = join(stateDir, 'archived-root');
    mkdirSync(workspaceRoot, { recursive: true });
    const archived = projects.create({ name: 'Archived Workspace', workspaceRoot });
    projects.update(archived.id, { status: 'archived' });

    const match = projects.resolveOrCreateForWorkspacePath({ workspacePath: workspaceRoot, agentId: 'main', autoCreate: true });

    expect(match?.created).toBe(false);
    expect(match?.project.id).toBe(archived.id);
  });

  it('stores and clears the project default agent id', () => {
    const project = projects.create({ name: 'Agent Project', defaultAgentId: 'coder' });

    expect(projects.get(project.id)?.defaultAgentId).toBe('coder');
    expect(projects.getWithDetails(project.id)?.defaultAgentId).toBe('coder');

    projects.update(project.id, { defaultAgentId: null });
    expect(projects.get(project.id)?.defaultAgentId).toBeUndefined();
  });

  it('keeps sidebar project pages stable when conversations are created or updated', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-01T00:00:00Z'));
    const older = projects.create({ name: 'Older Project' });
    const olderKey = 'ae3a0d64-3c41-42cc-a777-d55055c8f7a4';
    ensureSessionRecord(olderKey, process.cwd(), { agentId: "main", projectId: older.id });

    vi.setSystemTime(new Date('2026-09-02T00:00:00Z'));
    const newer = projects.create({ name: 'Newer Project' });
    ensureSessionRecord('ae3a0d64-3c41-42cc-a777-d55055c8f7a1', process.cwd(), { agentId: "main", projectId: newer.id });

    const readPages = () => [0, 1].map((offset) => {
      const page = projects.listWithSidebarSessions({ status: 'active', limit: 1, offset });
      expect(page.total).toBe(2);
      expect(page.hasMore).toBe(offset === 0);
      return page.items[0].id;
    });
    expect(readPages()).toEqual([newer.id, older.id]);

    vi.setSystemTime(new Date('2026-09-03T00:00:00Z'));
    ensureSessionRecord('ae3a0d64-3c41-42cc-a777-d55055c8f7a2', process.cwd(), { agentId: "main", projectId: older.id });
    expect(readPages()).toEqual([newer.id, older.id]);

    vi.setSystemTime(new Date('2026-09-04T00:00:00Z'));
    patchSessionMetadata(olderKey, { updatedAt: new Date().toISOString() });
    projects.update(older.id, { name: 'Renamed Project' });
    expect(readPages()).toEqual([newer.id, older.id]);
  });

  it('includes empty active projects in sidebar pagination before their first conversation', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-01T00:00:00Z'));
    const older = projects.create({ name: 'Older Empty Project' });
    vi.setSystemTime(new Date('2026-09-02T00:00:00Z'));
    const newer = projects.create({ name: 'New Empty Project' });
    const archived = projects.create({ name: 'Archived Empty Project' });
    projects.update(archived.id, { status: 'archived' });
    const query = { status: 'active' as const, limit: 1, updatedAfter: Date.now() - 86_400_000 };

    const first = projects.listWithSidebarSessions(query);
    expect(first.items.map((project) => project.id)).toEqual([newer.id]);
    expect(first.total).toBe(2);
    expect(first.hasMore).toBe(true);
    const second = projects.listWithSidebarSessions({ ...query, offset: 1 });
    expect(second.items.map((project) => project.id)).toEqual([older.id]);
    expect(second.hasMore).toBe(false);

    ensureSessionRecord(CONVERSATION_ID, process.cwd(), { agentId: "main", projectId: newer.id });
    ensureSessionRecord('ae3a0d64-3c41-42cc-a777-d55055c8f7a3', process.cwd(), { agentId: "main", projectId: newer.id });
    expect(projects.listWithSidebarSessions(query).total).toBe(2);
    expect(projects.listWithSidebarSessions(query).items.map((project) => project.id)).toEqual([newer.id]);
  });

  it('pins projects ahead of more recent sidebar projects', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-01T00:00:00Z'));
    const pinned = projects.create({ name: 'Pinned Sidebar Project' });
    vi.setSystemTime(new Date('2026-09-02T00:00:00Z'));
    const recent = projects.create({ name: 'Recent Sidebar Project' });
    ensureSessionRecord("5883cd96-e527-4395-8689-df6aa6cb36d2", process.cwd(), {
      agentId: "main",
      projectId: recent.id,
    });
    ensureSessionRecord("111830c3-bb42-4d44-8805-ee88a58cf86c", process.cwd(), {
      agentId: "main",
      projectId: pinned.id,
    });

    projects.pin(pinned.id);

    const page = projects.listWithSidebarSessions({ status: 'active', limit: 10 });
    expect(page.items.map((project) => project.id).slice(0, 2)).toEqual([pinned.id, recent.id]);

    projects.unpin(pinned.id);
    expect(projects.get(pinned.id)?.pinnedAt).toBeUndefined();
    expect(projects.listWithSidebarSessions().items.map((project) => project.id)).toEqual([recent.id, pinned.id]);
  });

  it('binds sessions and tasks without deleting them when project is deleted', () => {
    const project = projects.create({ name: 'Grouped Work' });
    ensureSessionRecord(CONVERSATION_ID, process.cwd(), { agentId: "main" });
    const created = new TaskApplicationService().create({
      idempotencyKey: 'grouped-work',
      title: 'Ship grouped work',
      projectId: project.id,
      priority: 'normal',
      contract: {
        objective: 'Ship grouped work', expectedOutputs: [], acceptanceCriteria: [], constraints: [],
        approvalRequired: [], assumptions: [], risks: [], acceptancePolicy: 'manual', outputDestinations: [],
      },
      dependencies: [], context: [], authorityGrants: [], activation: { mode: 'capture', phase: 'backlog' },
    });
    if (!created.ok) throw new Error('Expected task creation');

    projects.attachSession(CONVERSATION_ID, project.id);

    const details = projects.getWithDetails(project.id);
    expect(details?.sessionCount).toBe(1);
    expect(details?.taskCount).toBe(1);
    expect(projects.listConversationIds(project.id)).toEqual([CONVERSATION_ID]);

    projects.delete(project.id);
    expect(projects.get(project.id)).toBeNull();
    expect(new TaskRepository().get(created.model.task.id)).toBeDefined();
    expect(new TaskRepository().get(created.model.task.id)?.projectId).toBeUndefined();
  });

  it('filters sidebar projects for sidebarFilter=automation consistently with project previews', () => {
    const emptyProject = projects.create({ name: 'Empty Project' });
    const chatOnlyProject = projects.create({ name: 'Chat Only Project' });
    const pinnedOnlyProject = projects.create({ name: 'Pinned Automation Only Project' });
    const internalOnlyProject = projects.create({ name: 'Internal Memory Only Project' });
    const runProject = projects.create({ name: 'Automation Run Project' });
    const cronProject = projects.create({ name: 'Cron Project' });
    const setupProject = projects.create({ name: 'Automation Setup Project' });
    const scheduledProject = projects.create({ name: 'Scheduled Chat Project' });

    ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: chatOnlyProject.id,
      sourceChannel: 'webchat',
    });
    ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: pinnedOnlyProject.id,
      status: 'pinned',
      sourceChannel: 'automation',
      customData: { origin: 'automation', automationId: 'pinned-job' },
    });
    ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: internalOnlyProject.id,
      sourceChannel: 'automation',
      customData: { origin: 'automation', automationId: 'system-memory-nightly', systemInternal: true },
    });
    ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: runProject.id,
      sourceChannel: 'automation',
      customData: { origin: 'automation', automationId: 'daily-brief' },
    });
    ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: cronProject.id,
      sourceChannel: 'cron',
      sessionType: 'cron',
    });
    ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: setupProject.id,
      sourceChannel: 'webchat',
      customData: { automationSetup: { automationId: 'weekly-sync' } },
    });
    const scheduledSession = ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: scheduledProject.id,
      sourceChannel: 'webchat',
    });
    const now = Date.now();
    saveChatSchedule({
      id: 'cs_project_filter',
      conversationId: scheduledSession.key,
      transcriptId: scheduledSession.transcriptId!,
      mode: 'direct',
      status: 'active',
      prompt: 'Check build status',
      schedule: { kind: 'interval', everyMs: 60_000 },
      busyPolicy: 'skip',
      runCount: 0,
      skipCount: 0,
      consecutiveFailures: 0,
      maxConsecutiveFailures: 3,
      nextRunAtMs: now + 60_000,
      createdAtMs: now,
      updatedAtMs: now,
    });

    const filtered = projects.listWithSidebarSessions({
      status: 'active',
      sidebarFilter: 'automation',
      limit: 20,
    });
    const filteredIds = filtered.items.map((project) => project.id).sort();
    expect(filtered.total).toBe(4);
    expect(filteredIds).toEqual(
      [runProject.id, cronProject.id, setupProject.id, scheduledProject.id].sort(),
    );
    expect(filteredIds).not.toContain(emptyProject.id);
    expect(filteredIds).not.toContain(chatOnlyProject.id);
    expect(filteredIds).not.toContain(pinnedOnlyProject.id);
    expect(filteredIds).not.toContain(internalOnlyProject.id);
  });

  it('filters sidebar projects and pre-limit conversation ids for sidebarFilter=channel', () => {
    const emptyProject = projects.create({ name: 'Empty Channel Project' });
    const webchatOnlyProject = projects.create({ name: 'Webchat Only Project' });
    const pinnedOnlyChannelProject = projects.create({ name: 'Pinned Channel Project' });
    const archivedOnlyChannelProject = projects.create({ name: 'Archived Channel Project' });
    const activeChannelProject = projects.create({ name: 'Active Channel Project' });

    ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: webchatOnlyProject.id,
      sourceChannel: 'webchat',
    });
    ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: pinnedOnlyChannelProject.id,
      status: 'pinned',
      sourceChannel: 'feishu',
    });
    ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: archivedOnlyChannelProject.id,
      status: 'archived',
      sourceChannel: 'wecom',
    });

    const olderChannel = ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: activeChannelProject.id,
      sourceChannel: ' DingTalk ',
    });
    const newerWebchat = ensureSessionRecord(randomUUID(), process.cwd(), {
      agentId: 'main',
      projectId: activeChannelProject.id,
      sourceChannel: 'webchat',
    });
    const db = getSqliteDatabase();
    const now = Date.now();
    db.prepare('UPDATE sessions SET updated_at = ? WHERE conversation_id = ?').run(now - 10_000, olderChannel.key);
    db.prepare('UPDATE sessions SET updated_at = ? WHERE conversation_id = ?').run(now, newerWebchat.key);

    const filtered = projects.listWithSidebarSessions({
      status: 'active',
      sidebarFilter: 'channel',
      limit: 20,
    });
    expect(filtered.total).toBe(1);
    expect(filtered.items.map((project) => project.id)).toEqual([activeChannelProject.id]);
    expect(filtered.items.map((project) => project.id)).not.toContain(emptyProject.id);

    expect(projects.listConversationIds(activeChannelProject.id, 1, 0, true)).toEqual([olderChannel.key]);
  });
});
