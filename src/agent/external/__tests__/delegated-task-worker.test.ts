import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { seedTestDatabase } from '../../../../test/sqlite-fixture.js';
import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { AgentCatalogRepository } from '../../../agent-catalog/repository.js';
import { resolveBuiltInCapabilityIds } from '../mcp-bridge.js';
import {
  clearExternalTaskApprovals,
  isExternalOperationOutsideRoot,
  isExternalTaskApprovalRemembered,
  rememberExternalTaskApproval,
} from '../approval-memory.js';
import {
  createDelegatedExternalTaskWait,
  findActiveDelegatedExternalWaitByPromptId,
  formatParkedPromptResumeMessage,
  parkDelegatedExternalTaskWait,
  readExternalPromptCondition,
  settleDelegatedExternalTaskWait,
} from '../delegated-hitl.js';
import {
  canAccessExternalInteraction,
  getActiveExternalInteractionSnapshot,
  resolveExternalInteraction,
  waitForExternalInteraction,
} from '../interaction.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import {
  closeXopcDatabase,
  getSqliteDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';
import { TaskApplicationService } from '../../../tasks/task-application-service.js';
import { TaskContextRepository } from '../../../tasks/task-context-repository.js';
import { TaskConversationRepository } from '../../../tasks/task-conversation-repository.js';
import { TaskOriginRepository } from '../../../tasks/task-origin-repository.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { TASK_WORKER_CAPABILITY_IDS } from '../../../mcp/task-worker-tools.js';
import { resolveDelegatedAgentId } from '../../../tasks/task-agent-resolution.js';

describe('P0: External Agent as Ada Delegated Task Worker', () => {
  let stateDir: string;
  let workspaceDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-ext-task-state-'));
    workspaceDir = mkdtempSync(join(tmpdir(), 'xopc-ext-task-ws-'));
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
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  function seedOriginAndWorkerTask() {
    const catalog = new AgentCatalogRepository();
    catalog.create({
      id: 'codex-worker',
      enabled: true,
      profile: { name: 'Codex', description: 'External Codex runtime' },
      execution: {
        kind: 'codex',
        contextAccess: 'read_write',
        permissionMode: 'auto_edit',
      },
    }, { ready: true });

    const originSession = createConversation({
      agentId: 'main',
      sourceChannel: 'webchat',
      name: 'Ada Main',
    }, workspaceDir);
    const workerSession = createConversation({
      agentId: 'codex-worker',
      sourceChannel: 'webchat',
      name: 'Codex Task Worker',
    }, workspaceDir);

    const originConversationId = originSession.key;
    const workerConversationId = workerSession.key;

    const app = new TaskApplicationService();
    const created = app.create(
      {
        title: 'Fix login unit tests',
        body: 'Fix the failing login unit tests in auth module',
        priority: 'normal',
        dependencies: [],
        context: [],
        authorityGrants: [],
        delegateAgentId: 'codex-worker',
        originConversationId,
        idempotencyKey: 'task-create-1',
        contract: {
          objective: 'Fix failing login unit tests',
          expectedOutputs: [],
          acceptanceCriteria: [],
          constraints: [],
          approvalRequired: [],
          assumptions: [],
          risks: [],
          acceptancePolicy: 'verified_auto',
          outputDestinations: [],
        },
        activation: { mode: 'start', executor: { kind: 'agent', agentId: 'codex-worker' } },
      },
      { kind: 'agent', id: 'main' },
    );

    if (!created.ok || !created.runId) {
      throw new Error('Expected task creation to succeed with queued runId');
    }

    const taskId = created.model.task.id;
    const runId = created.runId;
    new TaskConversationRepository().activateExecutionSession({
      taskId,
      conversationId: workerConversationId,
      agentId: 'codex-worker',
      runId,
    });
    const runs = new TaskRunRepository();
    const run = runs.require(runId);
    const snapshot = new TaskContextRepository().captureSnapshot({
      ownerKind: 'task_run',
      ownerId: run.id,
      conversationId: workerConversationId,
      query: 'Fix failing login unit tests',
      selectedItems: [],
      authorizationSnapshot: { grants: [] },
    });
    runs.start({
      runId: run.id,
      expectedVersion: run.version,
      contextSnapshotId: snapshot.id,
      policySnapshot: { executorKind: 'agent' },
      conversationId: workerConversationId,
    });

    return { originConversationId, workerConversationId, taskId, runId };
  }

  it('resolves external coding agent capabilities without failing on pi-ai tool allowlists', () => {
    seedOriginAndWorkerTask();
    const selected = resolveDelegatedAgentId(
      'codex-worker',
      undefined,
      { requiredTools: ['exec_command', 'write_file', 'read_file'] },
      { getAgentToolAvailability: () => ({ state: 'unavailable' }) },
    );
    expect(selected).toBe('codex-worker');
  });

  it('scopes task_worker MCP capabilities strictly to active delegated task sessions and removes recursive tasks.create', () => {
    const { originConversationId, workerConversationId } = seedOriginAndWorkerTask();

    const workerCaps = resolveBuiltInCapabilityIds({
      contextAccess: 'read_write',
      agentId: 'codex-worker',
      conversationId: workerConversationId,
    });
    for (const id of TASK_WORKER_CAPABILITY_IDS) {
      expect(workerCaps).toContain(id);
    }
    expect(workerCaps).not.toContain('xopc.tasks.create');

    const regularCaps = resolveBuiltInCapabilityIds({
      contextAccess: 'read_write',
      agentId: 'codex-worker',
      conversationId: originConversationId,
    });
    for (const id of TASK_WORKER_CAPABILITY_IDS) {
      expect(regularCaps).not.toContain(id);
    }
  });

  it('surfaces delegated external approval to origin Ada conversation, persists TaskWait, and remembers task-scoped approval', async () => {
    const { originConversationId, workerConversationId, taskId, runId } = seedOriginAndWorkerTask();
    const sampleFile = join(workspaceDir, 'login.test.ts');
    writeFileSync(sampleFile, 'export const ok = true;\n');

    const controller = new AbortController();
    const hitlEvents: string[] = [];
    const emitted: Array<{ type: string; [k: string]: unknown }> = [];

    const request = {
      kind: 'approval' as const,
      actionKind: 'command' as const,
      title: 'Run tests',
      question: 'Run pnpm vitest run login.test.ts',
      operation: {
        kind: 'command' as const,
        runtime: 'codex' as const,
        workspace: workspaceDir,
        cwd: workspaceDir,
        command: 'pnpm vitest run login.test.ts',
      },
    };

    const waitPromise = waitForExternalInteraction({
      conversationId: workerConversationId,
      transcriptId: 'tr-worker-1',
      runId,
      cwd: workspaceDir,
      delegatedTask: {
        taskId,
        taskRunId: runId,
        originConversationId,
        assignmentEpoch: 1,
        principalId: 'local-owner',
        worktreeRoot: workspaceDir,
        onHitlRequested: (p) => hitlEvents.push(`req:${p.mode}:${p.originConversationId}`),
        onHitlResolved: (p) => hitlEvents.push(`res:${p.resolution}`),
      },
      request,
      signal: controller.signal,
      emitClarifyEvent: (ev) => emitted.push(ev),
    });

    const originSnapshot = getActiveExternalInteractionSnapshot(originConversationId);
    expect(originSnapshot?.clarification).toBeTruthy();
    const promptId = originSnapshot!.clarification!.id;
    expect(emitted[0]?.type).toBe('clarify_request');
    expect(hitlEvents).toEqual([`req:live_suspended:${originConversationId}`]);

    const persistedWait = findActiveDelegatedExternalWaitByPromptId(promptId);
    expect(persistedWait?.status).toBe('active');
    expect(readExternalPromptCondition(persistedWait!)?.originConversationId).toBe(originConversationId);

    expect(
      canAccessExternalInteraction(promptId, {
        kind: 'owner',
        principalId: 'local-owner',
        scopes: ['workspace.write', 'gateway.admin'],
      } as never),
    ).toBe(true);

    const resolved = resolveExternalInteraction({
      id: promptId,
      expectedVersion: 1,
      action: 'answer',
      decision: 'approve_session',
    });
    expect(resolved?.ok).toBe(true);

    const response = await waitPromise;
    expect(response).toEqual({ kind: 'approval', decision: 'approve' });
    expect(hitlEvents).toContain('res:approve_task');

    expect(findActiveDelegatedExternalWaitByPromptId(promptId)).toBeUndefined();

    expect(
      isExternalTaskApprovalRemembered(workerConversationId, 'tr-worker-1', taskId, request, 'local-owner'),
    ).toBe(true);

    clearExternalTaskApprovals(workerConversationId, taskId);
    expect(
      isExternalTaskApprovalRemembered(workerConversationId, 'tr-worker-1', taskId, request, 'local-owner'),
    ).toBe(false);

    expect(rememberExternalTaskApproval(workerConversationId, 'tr-worker-1', taskId, request, 'local-owner')).toBe(true);
  });

  it('flags out-of-worktree file writes as outside root so they are never silently auto-approved', () => {
    const outsideDir = mkdtempSync(join(tmpdir(), 'xopc-outside-'));
    try {
      const outsideFile = join(outsideDir, 'secret.txt');
      writeFileSync(outsideFile, 'secret');
      const outsideReq = {
        kind: 'approval' as const,
        actionKind: 'file_change' as const,
        question: 'Edit outside file',
        operation: {
          kind: 'file_change' as const,
          runtime: 'codex' as const,
          workspace: workspaceDir,
          file: outsideFile,
          action: 'write',
        },
      };
      expect(isExternalOperationOutsideRoot(outsideReq, workspaceDir)).toBe(true);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('parks an unanswered delegated external wait and formats structured resume prompt', () => {
    const { originConversationId, workerConversationId, taskId, runId } = seedOriginAndWorkerTask();
    const wait = createDelegatedExternalTaskWait({
      promptId: 'ext-int-park-1',
      workerConversationId,
      delegatedTask: {
        taskId,
        taskRunId: runId,
        originConversationId,
        assignmentEpoch: 1,
        principalId: 'local-owner',
      },
      request: {
        kind: 'question',
        question: 'Should we keep backwards compatibility with v1 API?',
        choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
      },
      cwd: workspaceDir,
    });
    expect(wait?.status).toBe('active');

    const parked = parkDelegatedExternalTaskWait({
      promptId: 'ext-int-park-1',
      binding: { nativeSessionId: 'codex-thread-99', cwd: workspaceDir },
    });
    expect(parked).toBeTruthy();
    const cond = readExternalPromptCondition(parked!);
    expect(cond?.mode).toBe('parked');
    expect(cond?.nativeSessionId).toBe('codex-thread-99');
    expect(getSqliteDatabase().prepare('SELECT status FROM task_runs WHERE run_id = ?').get(runId)).toEqual({ status: 'waiting' });

    const prompt = formatParkedPromptResumeMessage({
      wait: parked!,
      answer: 'Yes, keep v1 aliases until next release',
    });
    expect(prompt).toContain('<owner_response kind="question">');
    expect(prompt).toContain('Yes, keep v1 aliases until next release');

    const settled = settleDelegatedExternalTaskWait({
      promptId: 'ext-int-park-1',
      status: 'resolved',
      resolution: { kind: 'external_question', text: 'Yes' },
    });
    expect(settled?.status).toBe('resolved');
    expect(new TaskOriginRepository().owns(taskId, originConversationId)).toBe(true);
    expect(getSqliteDatabase().prepare('SELECT status FROM task_runs WHERE run_id = ?').get(runId)).toEqual({ status: 'running' });
  });
});
