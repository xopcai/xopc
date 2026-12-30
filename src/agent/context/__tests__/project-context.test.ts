import { requireXopcDatabase as openFixtureDatabase } from '../../../storage/sqlite/connection.js';
import { ensureSessionRecord as ensureFixtureConversation } from '../../../storage/sqlite/session-repository.js';
function seedConversationFixtures(): void {
  openFixtureDatabase();
  ensureFixtureConversation("958be7fd-89d5-48d0-8a78-4d900096a8fb", '', {"agentId":"main","sourceChannel":"webchat","sourceChatId":"s1","sessionType":"chat","routing":{"agentId":"main","source":"webchat","accountId":"default","peerKind":"direct","peerId":"s1"}});
  ensureFixtureConversation("7f9f0629-ac4b-4546-8f45-0d071b02634b", '', {"agentId":"main","sourceChannel":"webchat","sourceChatId":"project-memory","sessionType":"chat","routing":{"agentId":"main","source":"webchat","accountId":"default","peerKind":"direct","peerId":"project-memory"}});
}
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ProjectTaskContext } from '../project-context.js';
import { ProjectService } from '../../../projects/index.js';
import type { Project } from '../../../projects/types.js';
import { formatMemoryEntryLine, parseMemoryDocument, upsertDocIndex } from '../../../memory-store/index.js';
import { resolveRoutedConversation } from '../../../storage/sqlite/conversation-repository.js';
import { deleteSessionRecord } from '../../../storage/sqlite/session-repository.js';
import { buildExecutionScopeContextForPrompt } from '../execution-scope.js';
import { ExecutionEnvironmentStore } from '../../../execution-environments/store.js';
import { LocalWorktreeManager } from '../../../execution-environments/local-worktree-manager.js';
import {
  closeXopcDatabase,
  ensureSessionRecord,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';
import {
  buildActiveProjectContextForPrompt,
  formatActiveProjectContextForPrompt,
} from '../project-context.js';

const project: Project = {
  id: 'project-1',
  name: 'xopc',
  slug: 'xopc',
  description: 'Personal assistant runtime',
  status: 'active',
  workspaceRoot: '/tmp/xopc',
  brief: 'Ship the Project feature.',
  instructions: 'Keep work scoped to Project context.',
  successCriteria: [],
  scope: {},
  nonGoals: [],
  health: 'on_track',
  version: 1,
  createdAt: 1,
  updatedAt: 2,
};

function task(patch: Partial<ProjectTaskContext> = {}): ProjectTaskContext {
  return {
    title: 'Finish project context',
    state: 'active/running',
    priority: 'high',
    ...patch,
  };
}

describe('formatActiveProjectContextForPrompt', () => {
  it('formats project metadata, active Tasks, and recent sessions', () => {
    seedConversationFixtures();
    const text = formatActiveProjectContextForPrompt({
      project,
      workspacePath: '/tmp/xopc',
      activeTasks: [task()],
      recentSessions: [
        {
          key: "958be7fd-89d5-48d0-8a78-4d900096a8fb",
          name: 'Project planning',
          updatedAt: '2026-07-06T00:00:00.000Z',
          agentId: 'main',
        },
      ],
      knowledgeItems: [
        {
          kind: 'session_summary',
          content: 'Decided to keep Project separate from Agent and Model.',
          updatedAt: Date.parse('2026-07-06T01:00:00.000Z'),
        },
      ],
    });

    expect(text).toContain('# Active Project');
    expect(text).toContain('Project: xopc');
    expect(text).toContain('Workspace root: /tmp/xopc');
    expect(text).toContain('Personal assistant runtime');
    expect(text).not.toContain('## Project Instructions');
    expect(text).toContain('- Finish project context | state=active/running | priority=high');
    expect(text).toContain('- Project planning | agent=main | updated=2026-07-06T00:00:00.000Z');
    expect(text).toContain('- session_summary | updated=2026-07-06T01:00:00.000Z | Decided to keep Project separate from Agent and Model.');
  });

  it('falls back to legacy brief when description is empty', () => {
    seedConversationFixtures();
    const text = formatActiveProjectContextForPrompt({
      project: { ...project, description: undefined, brief: 'Ship the Project feature.' },
      activeTasks: [],
      recentSessions: [],
    });

    expect(text).toContain('## Brief\nShip the Project feature.');
  });

  it('uses explicit empty markers when there are no active Tasks or sessions', () => {
    seedConversationFixtures();
    const text = formatActiveProjectContextForPrompt({
      project: { ...project, brief: undefined, instructions: undefined },
      activeTasks: [],
      recentSessions: [],
    });

    expect(text).toContain('## Active Tasks\n- None recorded.');
    expect(text).toContain('## Recent Project Sessions\n- None recorded.');
    expect(text).toContain('## Project Knowledge\n- None recorded.');
  });

  it('tells coder sessions which local-app release is stable', () => {
    seedConversationFixtures();
    const text = formatActiveProjectContextForPrompt({
      project,
      activeTasks: [],
      recentSessions: [],
      localApp: {
        extensionId: 'local-reading-list-abcd1234',
        draftVersion: 3,
        activeVersion: 2,
        installationState: 'installed',
        enabled: true,
        retainedVersions: [2, 1],
        latestAcceptance: {
          status: 'failed',
          sourceHash: '1234567890abcdef',
          failures: ['One interactive control needs an accessible name'],
          createdAt: 1234,
        },
      },
    });

    expect(text).toContain('## Local App Runtime');
    expect(text).toContain('Draft version: v3');
    expect(text).toContain('Installed version: v2');
    expect(text).toContain('Retained releases: v2, v1');
    expect(text).toContain('Latest acceptance: failed | source=1234567890ab | checked=1970-01-01T00:00:01.234Z');
    expect(text).toContain('Acceptance failure: One interactive control needs an accessible name');
    expect(text).toContain('Do not modify installed release artifacts directly');
  });
});

describe('buildActiveProjectContextForPrompt', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-project-context-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('uses the bound worktree instead of directing commands to the source checkout', async () => {
    const repositoryRoot = join(stateDir, 'repository');
    mkdirSync(repositoryRoot);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repositoryRoot, encoding: 'utf8' });
    git('init', '-b', 'main');
    git('-c', 'user.name=Test', '-c', 'user.email=test@xopc.local', 'commit', '--allow-empty', '-m', 'initial');
    const projects = new ProjectService();
    const scopedProject = projects.create({ name: 'Worktree Project', workspaceRoot: repositoryRoot });
    const conversationId = '958be7fd-89d5-48d0-8a78-4d900096a8fb';
    ensureSessionRecord(conversationId, repositoryRoot, { agentId: 'main' });
    projects.attachSession(conversationId, scopedProject.id);
    const store = new ExecutionEnvironmentStore();
    const environment = await new LocalWorktreeManager({ store, stateDir }).provisionManagedWorktree({
      projectId: scopedProject.id, repositoryPath: repositoryRoot,
    });
    store.bind({ conversationId, environmentId: environment.id });

    const text = buildActiveProjectContextForPrompt(conversationId, { includeKnowledge: false });

    expect(text).toContain(`Workspace root: ${environment.rootPath}`);
    expect(text).toContain(`Source repository (reference only): ${environment.repositoryRoot}`);
    expect(text).toContain('Run commands and file operations in this session workspace');
    expect(text).not.toContain(`Workspace root: ${environment.repositoryRoot}`);
    expect(text).not.toContain('This project session uses the project workspace');
  });

  it('keeps the project workspace when no execution environment is bound', () => {
    const repositoryRoot = join(stateDir, 'project');
    mkdirSync(repositoryRoot);
    const projects = new ProjectService();
    const scopedProject = projects.create({ name: 'Checkout Project', workspaceRoot: repositoryRoot });
    const conversationId = '958be7fd-89d5-48d0-8a78-4d900096a8fb';
    ensureSessionRecord(conversationId, repositoryRoot, { agentId: 'main' });
    projects.attachSession(conversationId, scopedProject.id);

    const text = buildActiveProjectContextForPrompt(conversationId, { includeKnowledge: false });

    expect(text).toContain(`Workspace root: ${scopedProject.workspaceRoot}`);
    expect(text).not.toContain('Source repository (reference only)');
  });

  it('builds execution context without knowledge from deleted source conversations', () => {
    seedConversationFixtures();
    const projects = new ProjectService();
    const scopedProject = projects.create({ name: 'Retained Memory Project' });
    const conversationId = '7f9f0629-ac4b-4546-8f45-0d071b02634b';
    projects.attachSession(conversationId, scopedProject.id);
    const sourceId = resolveRoutedConversation({ agentId: 'main', source: 'webchat', peerKind: 'direct', peerId: 'source' });
    upsertDocIndex(parseMemoryDocument(
      `projects/${scopedProject.id}.md`,
      [
        '---',
        `id: project-${scopedProject.id}`,
        'title: "Retained Memory Project"',
        'kind: project',
        `scope: project:${scopedProject.id}`,
        `projectId: ${scopedProject.id}`,
        'summary: "Project decisions"',
        'updated: 2026-07-06',
        '---',
        '',
        '## Decisions',
        formatMemoryEntryLine({
          content: 'Retained source decision',
          origin: 'explicit',
          sourceRef: `xopc://chat/${sourceId}`,
        }),
        '',
      ].join('\n'),
      2_000,
    ));
    expect(buildExecutionScopeContextForPrompt(conversationId)).toContain('Retained source decision');
    deleteSessionRecord(sourceId);
    const text = buildExecutionScopeContextForPrompt(conversationId);
    expect(text).toContain('Retained Memory Project');
    expect(text).not.toContain('Retained source decision');
  });

  it('keeps objective-relevant project knowledge alongside recent knowledge', () => {
    seedConversationFixtures();
    const projects = new ProjectService();
    const scopedProject = projects.create({ name: 'Memory Scope Project' });
    const conversationId = "7f9f0629-ac4b-4546-8f45-0d071b02634b";
    ensureSessionRecord(conversationId, process.cwd(), { agentId: "main" });
    projects.attachSession(conversationId, scopedProject.id);
    upsertDocIndex(parseMemoryDocument(
      `projects/${scopedProject.id}-relevant.md`,
      [
        '---',
        `id: project-${scopedProject.id}-relevant`,
        'title: "Relevant Lesson"',
        'kind: project',
        `scope: project:${scopedProject.id}`,
        `projectId: ${scopedProject.id}`,
        'summary: "Architecture lesson"',
        'updated: 2026-07-06',
        '---',
        '',
        '## Lessons',
        formatMemoryEntryLine({
          content: 'Needlearchitecture uses a single execution scope resolver.',
          origin: 'explicit',
        }),
        '',
      ].join('\n'),
      1_000,
    ));
    for (let index = 0; index < 6; index += 1) {
      upsertDocIndex(parseMemoryDocument(
        `projects/${scopedProject.id}-recent-${index}.md`,
        [
          '---',
          `id: project-${scopedProject.id}-recent-${index}`,
          `title: "Recent Note ${index}"`,
          'kind: project',
          `scope: project:${scopedProject.id}`,
          `projectId: ${scopedProject.id}`,
          'summary: "Recent note"',
          'updated: 2026-07-06',
          '---',
          '',
          '## Notes',
          formatMemoryEntryLine({
            content: `Recent unrelated project note ${index}.`,
            origin: 'explicit',
          }),
          '',
        ].join('\n'),
        2_000 + index,
      ));
    }

    const text = buildActiveProjectContextForPrompt(conversationId, {
      knowledgeQuery: 'Implement needlearchitecture safely',
    });

    expect(text).toContain('Needlearchitecture uses a single execution scope resolver.');
    expect(text).toContain('Recent unrelated project note 5.');
  });
});
