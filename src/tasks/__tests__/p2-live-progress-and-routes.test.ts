import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
  appendTranscriptEntry,
} from '../../storage/sqlite/index.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { assistantAgentId, assistantConversationId } from '../../assistant/repository.js';
import { createDelegateTaskTool } from '../../agent/tools/delegate-task-tool.js';
import {
  createDelegatedExternalTaskWait,
  findActiveDelegatedExternalWaitByPromptId,
  parkDelegatedExternalTaskWait,
} from '../../agent/external/delegated-hitl.js';
import { TaskRepository } from '../task-repository.js';
import { TaskApplicationService } from '../task-application-service.js';
import { TaskRunRepository } from '../task-run-repository.js';
import { TaskContextRepository } from '../task-context-repository.js';
import { TaskConversationRepository } from '../task-conversation-repository.js';
import { patchSessionMetadata } from '../../storage/sqlite/session-repository.js';
import {
  clearTaskLiveActivity,
  getTaskLiveActivityWithTelemetry,
  recordTaskLiveHitlStage,
  recordTaskLivePlan,
  recordTaskLiveStart,
  recordTaskLiveToolEnd,
  recordTaskLiveToolStart,
  scanAndMarkStalledTaskRuns,
} from '../task-live-activity.js';
import { readTaskWorkerHistory } from '../task-worker-history.js';
import { getTaskOrchestrationMetrics } from '../task-orchestration-metrics.js';
import { setGatewayPrincipal } from '../../gateway/security/gateway-principal.js';
import { findAuthenticatedLazyRouteBundle } from '../../gateway/hono/routes/lazy-bundles.js';

function seedAdaFixture(workspaceDir: string): { agentId: string; conversationId: string } {
  const agentId = assistantAgentId('local-owner');
  const catalog = new AgentCatalogRepository();
  if (!catalog.get(agentId)) {
    catalog.create({
      id: agentId,
      enabled: true,
      workspace: workspaceDir,
      profile: { name: 'Ada' },
    }, { ready: true });
  }
  const created = createConversation({
    agentId,
    sourceChannel: 'webchat',
    name: 'Ada',
  }, workspaceDir);
  patchSessionMetadata(created.key, {
    customData: { assistant: true, ownerId: 'local-owner' },
  });
  return { agentId, conversationId: created.key };
}

function createDelegatedTaskFixture(originConversationId: string, workerConversationId: string, agentId = 'main', suffix = '1') {
  const app = new TaskApplicationService();
  const created = app.create(
    {
      title: 'Implement OAuth PKCE flow',
      body: 'Implement OAuth PKCE flow with tests',
      priority: 'normal',
      dependencies: [],
      context: [],
      authorityGrants: [],
      delegateAgentId: agentId,
      originConversationId,
      idempotencyKey: `task-p2-${suffix}`,
      contract: {
        objective: 'Implement OAuth PKCE flow with tests',
        expectedOutputs: ['PR diff'],
        acceptanceCriteria: ['All tests pass'],
        constraints: [],
        approvalRequired: [],
        assumptions: [],
        risks: [],
        acceptancePolicy: 'manual',
        outputDestinations: [],
      },
      activation: { mode: 'start', executor: { kind: 'agent', agentId } },
    },
    { kind: 'agent', id: 'main' },
  );
  if (!created.ok || !created.runId) {
    throw new Error('Expected delegated task creation to succeed');
  }
  const taskId = created.model.task.id;
  const runId = created.runId;
  const runs = new TaskRunRepository();
  const run = runs.require(runId);
  getSqliteDatabase().prepare('UPDATE task_runs SET executor_ref_json = ? WHERE run_id = ?')
    .run(JSON.stringify({ ...run.executorRef, worktreeBranchRef: 'xopc/task-oauth-pkce' }), runId);
  const snapshot = new TaskContextRepository().captureSnapshot({
    ownerKind: 'task_run',
    ownerId: runId,
    conversationId: workerConversationId,
    query: 'Implement OAuth PKCE flow',
    selectedItems: [],
    authorizationSnapshot: {},
  });
  runs.start({
    runId,
    expectedVersion: run.version,
    contextSnapshotId: snapshot.id,
    policySnapshot: { executorKind: 'agent' },
    conversationId: workerConversationId,
  });
  new TaskConversationRepository().activateExecutionSession({
    taskId,
    conversationId: workerConversationId,
    agentId,
    runId,
  });
  return { taskId, runId };
}

describe('P2: Durable live progress, worker history, parked superseding, and authenticated live routes', () => {
  let stateDir: string;
  let workspaceDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-p2-state-'));
    workspaceDir = mkdtempSync(join(tmpdir(), 'xopc-p2-ws-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedTestAgentCatalog();
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it('persists live activity in SQLite task_run_live_state and detects dual-clock stalls without flagging HITL waits', () => {
    const ada = seedAdaFixture(workspaceDir);
    const workerConv = createConversation({
      agentId: 'main',
      sourceChannel: 'webchat',
      name: 'Worker Live 1',
    }, workspaceDir);
    const { taskId, runId } = createDelegatedTaskFixture(ada.conversationId, workerConv.key, 'main', 'live-1');

    recordTaskLiveStart(taskId, runId, false, 'external:codex');
    recordTaskLiveToolStart(taskId, runId, 'apply_patch', { category: 'code', action: 'edit' }, false);
    recordTaskLiveToolEnd(taskId, runId, 'apply_patch', false);
    recordTaskLivePlan(taskId, runId, [
      { status: 'completed' },
      { status: 'in_progress' },
      { status: 'pending' },
    ]);

    const persistedRow = getSqliteDatabase().prepare(
      'SELECT executor_kind, stage, step_count, plan_completed, plan_total, modified_files_count FROM task_run_live_state WHERE task_id = ?',
    ).get(taskId) as Record<string, unknown>;
    expect(persistedRow).toMatchObject({
      executor_kind: 'external:codex',
      step_count: 1,
      plan_completed: 1,
      plan_total: 3,
      modified_files_count: 1,
    });

    const telemetry = getTaskLiveActivityWithTelemetry(taskId, Date.now() + 5_000);
    expect(telemetry?.executorKind).toBe('external:codex');
    expect(telemetry?.recentActions?.length).toBe(1);
    expect(telemetry?.possiblyStalled).toBe(false);

    // Simulate both clocks exceeding thresholds (progressIdleMs >= 180s and idleMs >= 90s).
    const future = Date.now() + 250_000;
    const stalled = scanAndMarkStalledTaskRuns(future, 180_000, 90_000);
    expect(stalled).toHaveLength(1);
    expect(stalled[0]!.taskId).toBe(taskId);
    expect(getTaskLiveActivityWithTelemetry(taskId, future)?.possiblyStalled).toBe(true);

    // Metrics reflect stalled active run.
    const metrics = getTaskOrchestrationMetrics(Date.now() - 60_000);
    expect(metrics.stalledActiveRuns).toBe(1);

    // Entering waiting_hitl clears possiblyStalled and prevents stall scan from flagging it.
    recordTaskLiveHitlStage(taskId, runId, 'waiting_hitl', 'Waiting for approval');
    expect(scanAndMarkStalledTaskRuns(future + 500_000, 180_000, 90_000)).toEqual([]);

    clearTaskLiveActivity(taskId, runId);
    expect(getTaskLiveActivityWithTelemetry(taskId)).toBeUndefined();
  });

  it('paginates worker transcript history and exposes activity/history through delegate_task(get)', async () => {
    const ada = seedAdaFixture(workspaceDir);
    const workerConv = createConversation({
      agentId: 'main',
      sourceChannel: 'webchat',
      name: 'Worker Hist 1',
    }, workspaceDir);
    const { taskId, runId } = createDelegatedTaskFixture(ada.conversationId, workerConv.key, 'main', 'hist-1');
    recordTaskLiveStart(taskId, runId, false, 'external:claude_code');

    appendTranscriptEntry(workerConv.key, {
      role: 'user',
      content: 'Start implementing PKCE challenge generator',
      timestamp: Date.now() - 3_000,
    });
    appendTranscriptEntry(workerConv.key, {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'tc-1', name: 'write_file', arguments: {} },
        { type: 'text', text: 'Created pkce.ts with S256 verifier' },
      ],
      api: 'openai-completions',
      provider: 'openai',
      model: 'gpt-4o',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
      timestamp: Date.now() - 2_000,
    } as never);
    appendTranscriptEntry(workerConv.key, {
      role: 'assistant',
      content: [{ type: 'text', text: 'All 12 OAuth PKCE unit tests pass.' }],
      api: 'openai-completions',
      provider: 'openai',
      model: 'gpt-4o',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
      timestamp: Date.now() - 1_000,
    } as never);

    const page1 = readTaskWorkerHistory(taskId, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();
    const page2 = readTaskWorkerHistory(taskId, { limit: 2, cursor: page1.nextCursor! });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeUndefined();

    const tool = createDelegateTaskTool({
      getCurrentConversationId: () => ada.conversationId,
      getCurrentAgentId: () => ada.agentId,
      dispatchTaskRuns: vi.fn(),
    });
    const activityRes = await tool.execute('call-1', {
      command: 'get',
      taskId,
      section: 'activity',
    });
    const activityJson = JSON.parse((activityRes.content[0] as { text: string }).text);
    expect(activityJson.ok).toBe(true);
    expect(activityJson.activity.executorKind).toBe('external:claude_code');

    const historyRes = await tool.execute('call-2', {
      command: 'get',
      taskId,
      section: 'history',
      limit: 2,
    });
    const historyJson = JSON.parse((historyRes.content[0] as { text: string }).text);
    expect(historyJson.ok).toBe(true);
    expect(historyJson.items).toHaveLength(2);
  });

  it('supersedes a parked external question wait via follow_up, but never auto-approves a parked approval wait', async () => {
    const ada = seedAdaFixture(workspaceDir);
    const workerConvA = createConversation({
      agentId: 'main',
      sourceChannel: 'webchat',
      name: 'Worker Park Q',
    }, workspaceDir);
    const { taskId: taskQ, runId: runQ } = createDelegatedTaskFixture(ada.conversationId, workerConvA.key, 'main', 'park-q');

    createDelegatedExternalTaskWait({
      promptId: 'ext-q-park-1',
      workerConversationId: workerConvA.key,
      delegatedTask: {
        taskId: taskQ,
        taskRunId: runQ,
        originConversationId: ada.conversationId,
        assignmentEpoch: 1,
        principalId: 'local-owner',
        permissionCeiling: 'workspace_write',
      },
      request: { kind: 'question', question: 'Use Redis or SQLite cache?' },
      cwd: workspaceDir,
    });
    parkDelegatedExternalTaskWait({
      promptId: 'ext-q-park-1',
      binding: { nativeSessionId: 'thread-q-1', cwd: workspaceDir },
    });

    const dispatchTaskRuns = vi.fn();
    const tool = createDelegateTaskTool({
      getCurrentConversationId: () => ada.conversationId,
      getCurrentAgentId: () => ada.agentId,
      dispatchTaskRuns,
    });
    const resQ = await tool.execute('call-q', {
      command: 'follow_up',
      taskId: taskQ,
      instruction: 'Skip Redis and use SQLite WAL only.',
    });
    const payloadQ = JSON.parse((resQ.content[0] as { text: string }).text);
    expect(payloadQ.ok).toBe(true);
    expect(payloadQ.action).toBe('steered_running');
    expect(findActiveDelegatedExternalWaitByPromptId('ext-q-park-1')).toBeUndefined();
    expect(dispatchTaskRuns).toHaveBeenCalledTimes(1);

    // Now test parked approval wait: prose follow_up MUST NOT auto-approve it!
    const workerConvB = createConversation({
      agentId: 'main',
      sourceChannel: 'webchat',
      name: 'Worker Park A',
    }, workspaceDir);
    const { taskId: taskA, runId: runA } = createDelegatedTaskFixture(ada.conversationId, workerConvB.key, 'main', 'park-a');
    createDelegatedExternalTaskWait({
      promptId: 'ext-a-park-1',
      workerConversationId: workerConvB.key,
      delegatedTask: {
        taskId: taskA,
        taskRunId: runA,
        originConversationId: ada.conversationId,
        assignmentEpoch: 1,
        principalId: 'local-owner',
        permissionCeiling: 'workspace_write',
      },
      request: { kind: 'approval', title: 'Force push', question: 'Run git push --force?' },
      riskTier: 'tier3',
      cwd: workspaceDir,
    });
    parkDelegatedExternalTaskWait({
      promptId: 'ext-a-park-1',
      binding: { nativeSessionId: 'thread-a-1', cwd: workspaceDir },
    });

    const resA = await tool.execute('call-a', {
      command: 'follow_up',
      taskId: taskA,
      instruction: 'Go ahead and run it',
    });
    const payloadA = JSON.parse((resA.content[0] as { text: string }).text);
    expect(payloadA.ok).toBe(true);
    expect(payloadA.action).toBe('saved_while_waiting_authorization');
    // Approval wait remains active!
    expect(findActiveDelegatedExternalWaitByPromptId('ext-a-park-1')).toBeTruthy();

    const metrics = getTaskOrchestrationMetrics(Date.now() - 60_000);
    expect(metrics.activeExternalHitlWaits).toBe(1);
    expect(metrics.parkedExternalHitlWaits).toBe(1);
  });

  it('serves all 4 P2 routes through the lazy-bundle registry with scope enforcement', async () => {
    const ada = seedAdaFixture(workspaceDir);
    const workerConv = createConversation({
      agentId: 'main',
      sourceChannel: 'webchat',
      name: 'Worker HTTP 1',
    }, workspaceDir);
    const { taskId, runId } = createDelegatedTaskFixture(ada.conversationId, workerConv.key, 'main', 'http-1');
    recordTaskLiveStart(taskId, runId, false, 'external:codex');
    appendTranscriptEntry(workerConv.key, {
      role: 'assistant',
      content: [{ type: 'text', text: 'Completed refactor and verified all unit tests.' }],
      api: 'openai-completions',
      provider: 'openai',
      model: 'gpt-4o',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
      timestamp: Date.now(),
    } as never);

    // Mount through the real lazy-bundle loader to mirror Gateway runtime selection.
    const bundle = findAuthenticatedLazyRouteBundle(`/api/tasks/${taskId}/live-activity`);
    expect(bundle?.id).toBe('task-orchestration-live');
    const mod = await bundle!.load();

    const app = new Hono();
    app.use('*', async (c, next) => {
      const scopesHeader = c.req.header('x-test-scopes');
      const scopes = scopesHeader !== undefined
        ? scopesHeader.split(',').map((s) => s.trim()).filter(Boolean)
        : ['tasks.read', 'workspace.read', 'workspace.write'];
      setGatewayPrincipal(c, {
        kind: 'owner',
        principalId: 'local-owner',
        scopes: scopes as never,
      });
      await next();
    });
    mod.register(app, {
      strictRateLimitMiddleware: async (_c, next) => next(),
      taskRateLimitMiddleware: async (_c, next) => next(),
    } as never);

    // 1. GET /api/tasks/:taskId/live-activity
    const liveForbidden = await app.request(`/api/tasks/${taskId}/live-activity`, {
      headers: { 'x-test-scopes': '' },
    });
    expect(liveForbidden.status).toBe(403);

    const liveRes = await app.request(`/api/tasks/${taskId}/live-activity`);
    expect(liveRes.status).toBe(200);
    const liveBody = await liveRes.json() as {
      ok: boolean;
      worktreeBranchRef: string | null;
      activity: { executorKind: string };
    };
    expect(liveBody.ok).toBe(true);
    expect(liveBody.worktreeBranchRef).toBe('xopc/task-oauth-pkce');
    expect(liveBody.activity.executorKind).toBe('external:codex');

    // 2. GET /api/tasks/:taskId/worker-history
    const histRes = await app.request(`/api/tasks/${taskId}/worker-history?limit=5`);
    expect(histRes.status).toBe(200);
    const histBody = await histRes.json() as { ok: boolean; items: Array<{ text: string }> };
    expect(histBody.ok).toBe(true);
    expect(histBody.items[0]?.text).toContain('Completed refactor');

    // 3. POST /api/tasks/:taskId/worktree/merge
    const mergeForbidden = await app.request(`/api/tasks/${taskId}/worktree/merge`, {
      method: 'POST',
      headers: { 'x-test-scopes': 'tasks.read' },
    });
    expect(mergeForbidden.status).toBe(403);

    const mergeConflict = await app.request(`/api/tasks/${taskId}/worktree/merge`, { method: 'POST' });
    // No worktreeEnvironmentId provisioned for this mock fixture -> 409 conflict
    expect(mergeConflict.status).toBe(409);

    // 4. POST /api/sessions/:conversationId/handoff-back-to-assistant
    const handoffForbidden = await app.request(`/api/sessions/${workerConv.key}/handoff-back-to-assistant`, {
      method: 'POST',
      headers: { 'x-test-scopes': 'workspace.read', 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(handoffForbidden.status).toBe(403);

    const handoffRes = await app.request(`/api/sessions/${workerConv.key}/handoff-back-to-assistant`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Codex Session' }),
    });
    expect(handoffRes.status).toBe(200);
    const handoffBody = await handoffRes.json() as { ok: boolean; targetConversationId: string; entryId: string | null };
    expect(handoffBody.ok).toBe(true);
    expect(handoffBody.targetConversationId).toBe(ada.conversationId);
    expect(handoffBody.entryId).toBeTruthy();
  });
});
