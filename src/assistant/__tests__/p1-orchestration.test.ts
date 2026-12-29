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
import {
  AssistantResultRelayService,
  buildAssistantRelayPrompt,
  isRelayNoReply,
} from '../result-relay-service.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { buildTaskRunMessage } from '../../tasks/task-run-dispatcher.js';
import { maybeProvisionTaskWorktree } from '../../tasks/task-worktree-isolation.js';

describe('P1: Ada Voice Relay, Layered Handoff, Worktree Isolation & Engineered Opening', () => {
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

  it('builds a bounded Ada Voice Relay prompt with untrusted-output isolation and suppresses NO_REPLY', async () => {
    const conv = createConversation({ agentId: 'main', sourceChannel: 'webchat', name: 'Ada' }, repoDir);
    const delivery = {
      deliveryId: 'del-1',
      taskId: 'task-1',
      taskRunId: 'run-1',
      taskTitle: 'Fix auth tests',
      conversationId: conv.key,
      assignmentEpoch: 1,
      createdAt: Date.now(),
      outcome: {
        outcomeId: 'out-1',
        runId: 'run-1',
        status: 'succeeded' as const,
        summary: 'Fixed 3 failing tests',
        deliverables: [],
        evidence: [],
        createdAt: Date.now(),
      },
    };

    const prompt = buildAssistantRelayPrompt({
      delivery,
      reportText: 'Ran vitest, fixed auth.test.ts and token.test.ts. All 12 tests pass.',
      objective: 'Fix auth tests',
      executorKind: 'external:codex',
      hasArtifactCard: false,
      codeChangesSummary: 'Modified 2 files (+18 / -4)',
      zh: true,
    });
    expect(prompt.systemPrompt).toContain('Do NOT call any tools');
    expect(prompt.userPrompt).toContain('<untrusted-worker-output>');
    expect(prompt.userPrompt).toContain('<code-changes>');

    expect(isRelayNoReply('NO_REPLY')).toBe(true);
    expect(isRelayNoReply('<no_reply/>')).toBe(true);
    expect(isRelayNoReply('Done!')).toBe(false);

    const suppressor = new AssistantResultRelayService(async () => 'NO_REPLY', { enabled: true });
    expect(await suppressor.compose({
      delivery,
      reportText: 'old result',
      objective: 'Fix auth tests',
      executorKind: 'external:codex',
      hasArtifactCard: false,
      zh: true,
    })).toEqual({ mode: 'suppressed', reason: 'relay_no_reply' });

    const voiceRelay = new AssistantResultRelayService(
      async () => '认证模块的单测已经修好了，改动了 2 个文件，12 项测试全部通过。',
      { enabled: true },
    );
    const res = await voiceRelay.compose({
      delivery,
      reportText: 'Ran vitest...',
      objective: 'Fix auth tests',
      executorKind: 'external:codex',
      hasArtifactCard: false,
      zh: true,
    });
    expect(res).toEqual({
      mode: 'voice_relay',
      text: '认证模块的单测已经修好了，改动了 2 个文件，12 项测试全部通过。',
    });

    const failingRelay = new AssistantResultRelayService(
      async () => { throw new Error('provider down'); },
      { enabled: true },
    );
    const fallback = await failingRelay.compose({
      delivery,
      reportText: 'Ran vitest...',
      objective: 'Fix auth tests',
      executorKind: 'external:codex',
      hasArtifactCard: false,
      zh: true,
    });
    expect(fallback.mode).toBe('fallback');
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
