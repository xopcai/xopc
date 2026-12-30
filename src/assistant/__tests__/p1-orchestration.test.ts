import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestDatabase } from '../../../test/sqlite-fixture.js';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { ProjectStore } from '../../projects/project-store.js';
import { buildEngineeredDelegateOpening, shouldEmitEngineeredOpening } from '../engineered-opening.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { buildTaskRunMessage } from '../../tasks/task-run-dispatcher.js';
import { maybeProvisionTaskWorktree } from '../../tasks/task-worktree-isolation.js';

describe('P1: Layered Handoff, Worktree Isolation & Engineered Opening', () => {
  let stateDir: string;
  let repoDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-p1-state-'));
    repoDir = mkdtempSync(join(tmpdir(), 'xopc-p1-repo-'));
    resetXopcDatabaseSingletonForTest();
    const dbPath = join(stateDir, 'xopc.db');
    seedTestDatabase(dbPath);
    openXopcDatabase({ path: dbPath });
    seedTestAgentCatalog();
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  });

  it('adds external worker protocol and worktree root to delegated external task messages', () => {
    const msg = buildTaskRunMessage(
      'Refactor session cache',
      { kind: 'manual' },
      'Refactor session cache without breaking API',
      'task-abc',
      { isExternalWorker: true, worktreeRoot: '/tmp/wt-task-abc' },
    );
    expect(msg).toContain('<worker-protocol>');
    expect(msg).toContain('xopc_task_report_progress');
    expect(msg).toContain('Isolated Git worktree root: /tmp/wt-task-abc');
  });

  it('provisions an isolated Git worktree for external agent when policy is always', async () => {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@xopc.local'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    writeFileSync(join(repoDir, 'README.md'), '# Test Repo\n');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    new AgentCatalogRepository().create({
      id: 'codex-iso',
      enabled: true,
      profile: { name: 'Codex' },
      execution: { kind: 'codex', contextAccess: 'read_write', permissionMode: 'auto_edit' },
    }, { ready: true });

    const project = new ProjectStore().create({ name: 'Test Project', workspaceRoot: repoDir });
    const taskUuid = '11111111-2222-4333-8444-555555555555';
    const wt = await maybeProvisionTaskWorktree({
      taskId: taskUuid,
      runId: 'run-iso-1',
      agentId: 'codex-iso',
      projectId: project.id,
      repositoryPath: repoDir,
      policy: 'always',
      stateDir,
    });

    expect(wt).toBeTruthy();
    expect(wt?.branchRef).toBe(`xopc/task-${taskUuid}`);
    expect(wt?.rootPath).not.toBe(repoDir);
  });

  it('synthesizes localized engineered opening only when textless delegate occurred and no result was already delivered', () => {
    const conv = createConversation({ agentId: 'main', sourceChannel: 'webchat', name: 'Ada' }, repoDir);
    expect(shouldEmitEngineeredOpening({
      enabled: true,
      firstTextSeen: false,
      receipt: { taskId: 'task-new', title: '修复单测', action: 'submit' },
      conversationId: conv.key,
    })).toBe(true);
    expect(shouldEmitEngineeredOpening({
      enabled: true,
      firstTextSeen: true,
      receipt: { taskId: 'task-new', title: '修复单测', action: 'submit' },
      conversationId: conv.key,
    })).toBe(false);
    expect(buildEngineeredDelegateOpening({
      receipt: { taskId: 'task-new', title: '修复单测', action: 'submit' },
      zh: true,
    })).toContain('修复单测');
    expect(buildEngineeredDelegateOpening({
      receipt: { taskId: 'task-new', title: 'Fix tests', action: 'follow_up' },
      zh: false,
    })).toContain('Fix tests');
    vi.restoreAllMocks();
  });
});
