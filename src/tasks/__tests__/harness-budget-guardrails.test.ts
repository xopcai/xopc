import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { createRecallQueryPlanner, deepenExecutionContext } from '../../agent/context/deep-recall.js';
import { buildExecutionContext } from '../../agent/context/execution-context.js';
import { EXTERNAL_TOOL_SOURCES } from '../../agent/external-tools/types.js';
import { ASSISTANT_ONLY_TOOL_IDS } from '../../agent/embedded/execution-tool-policy.js';
import { buildSystemPrompt } from '../../agent/prompt/system-prompt.js';
import { createFollowUpTool, FOLLOW_UP_COMMANDS } from '../../agent/tools/follow-up-tool.js';
import { createDelegateTaskTool, DELEGATE_TASK_COMMANDS } from '../../agent/tools/delegate-task-tool.js';
import { createXopcUseTool } from '../../agent/tools/xopc-use-tool.js';
import { ConfigSchema } from '../../config/schema.js';
import { buildAssistantPromptSection } from '../../assistant/prompts.js';
import { assistantAgentId } from '../../assistant/repository.js';
import * as providers from '../../providers/index.js';
import * as modelCalls from '../../providers/model-call.js';
import { SessionStore } from '../../session/store.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { claimNextSessionInput, finishSessionInputRun, insertSessionInput } from '../../storage/sqlite/session-input-repository.js';
import { loadTranscriptRowsForSession } from '../../storage/sqlite/transcript-repository.js';
import { TaskApplicationService } from '../task-application-service.js';
import { DEFAULT_TASK_BUDGET, resolveTaskBudgetPolicyForSession } from '../task-budget-policy.js';
import { TaskCollaborationRepository } from '../task-collaboration-repository.js';
import { TaskConversationRepository } from '../task-conversation-repository.js';
import { TaskMainUpdateDecisionService } from '../task-main-update-decision-service.js';
import { TaskRepository } from '../task-repository.js';
import { TaskResultDeliveryService } from '../task-result-delivery-service.js';
import { TaskRunCoordinator } from '../task-run-coordinator.js';
import { TaskRunRepository } from '../task-run-repository.js';

describe('Harness zero-LLM & context budget guardrails', () => {
  let stateDir: string;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-harness-budget-'));
    process.env.XOPC_STATE_DIR = stateDir;
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase(join(stateDir, 'xopc.db'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    delete process.env.XOPC_STATE_DIR;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('keeps core tool JSON schemas and command surfaces strictly within token budgets', () => {
    const personalTask = createDelegateTaskTool({});
    const personalAttention = createFollowUpTool({});
    const xopcUse = createXopcUseTool({});

    expect(EXTERNAL_TOOL_SOURCES).not.toContain('memory');
    expect([...ASSISTANT_ONLY_TOOL_IDS]).toEqual([
      'delegate_task',
      'follow_up',
      'inbox',
    ]);

    expect(DELEGATE_TASK_COMMANDS).toEqual([
      'submit',
      'follow_up',
      'get',
      'list',
      'cancel',
      'read_result',
    ]);
    expect(personalTask.parameters.properties.command.enum).toEqual([...DELEGATE_TASK_COMMANDS]);

    expect(FOLLOW_UP_COMMANDS).toEqual([
      'matter_create',
      'matter_list',
      'matter_end',
      'matter_reopen',
      'matter_takeover',
      'follow',
      'update',
      'check',
      'stop',
      'list',
      'settings',
    ]);
    expect(personalAttention.parameters.properties.command.enum).toEqual([...FOLLOW_UP_COMMANDS]);

    const taskSchemaChars = JSON.stringify(personalTask.parameters).length + personalTask.description.length;
    const attentionSchemaChars = JSON.stringify(personalAttention.parameters).length + personalAttention.description.length;
    const xopcUseSchemaChars = JSON.stringify(xopcUse.parameters).length + xopcUse.description.length;

    expect(taskSchemaChars).toBeLessThanOrEqual(5_000);
    expect(attentionSchemaChars).toBeLessThanOrEqual(3_000);
    expect(xopcUseSchemaChars).toBeLessThanOrEqual(3_500);
  });

  it('keeps specialist and Personal Agent base system prompts compact', () => {
    const specialistPrompt = buildSystemPrompt(stateDir, {
      promptRole: 'executor',
      toolNames: ['read_file', 'write_file', 'edit_file', 'exec_command', 'grep', 'find', 'xopc_use'],
      promptMode: 'full',
    });
    const personalPrompt = buildSystemPrompt(stateDir, {
      promptRole: 'personal',
      toolNames: ['read_file', 'write_file', 'edit_file', 'exec_command', 'grep', 'find', 'xopc_use', ...ASSISTANT_ONLY_TOOL_IDS],
      promptMode: 'full',
    });

    expect(buildAssistantPromptSection([...ASSISTANT_ONLY_TOOL_IDS]).length).toBeLessThanOrEqual(6_000);
    expect(specialistPrompt.length).toBeLessThanOrEqual(11_500);
    expect(personalPrompt.length).toBeLessThanOrEqual(18_000);
  });

  it('executes pre-turn recall + submit -> allocate -> follow_up -> host_verified -> reply delivery with 0 auxiliary Harness LLM calls', async () => {
    vi.spyOn(providers, 'resolveModel').mockReturnValue({ provider: 'openai', id: 'test', api: 'openai-responses' } as never);
    vi.spyOn(providers, 'isProviderConfiguredSync').mockReturnValue(true);
    const modelSpy = vi.spyOn(modelCalls, 'completeWithResolvedCredentials');

    const ownerAgentId = assistantAgentId('local-owner');
    seedTestAgentCatalog({
      agents: [
        { id: 'main', enabled: true, toolAllowlist: [] },
        { id: ownerAgentId, enabled: true, profile: { name: 'Personal Assistant' } },
        {
          id: 'analyst',
          enabled: true,
          profile: { name: 'Data Analyst', description: 'CSV and metrics analysis' },
          specialistProfile: {
            version: 1,
            domains: ['data'],
            taskTypes: ['data_analysis'],
            inputKinds: ['csv'],
            outputKinds: ['report'],
            specialties: ['KPI aggregation'],
            limitations: [],
            examples: [],
          },
        },
      ],
    });
    const conversationId = createConversation(
      { agentId: ownerAgentId, sourceChannel: 'webchat', customData: { assistant: true } },
      stateDir,
    ).key;
    const config = ConfigSchema.parse({});
    const store = new SessionStore(stateDir);

    // 1. Deterministic pre-turn recall planner makes 0 LLM calls
    const request = {
      conversationId,
      agentId: ownerAgentId,
      workspacePath: stateDir,
      query: '上次线上生产环境的审批人和灰度规则是什么？',
    };
    const baseContext = buildExecutionContext(request);
    const deepened = await deepenExecutionContext({
      config,
      context: baseContext,
      request,
      recent: ['我们刚讨论了发布分支和灰度策略'],
      store,
      planQueries: createRecallQueryPlanner(),
    });
    expect(deepened.recall?.modelCalls ?? 0).toBe(0);
    expect(modelSpy).not.toHaveBeenCalled();

    // 2. Submit task via personal_task -> 0 LLM calls
    insertSessionInput({
      id: 'guardrail-input-1',
      conversationId,
      clientMessageId: 'guardrail-msg-1',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: '请统计 Q3 各渠道核心转化率并列出异常波动。',
      origin: { type: 'system', source: 'cli' },
    });
    claimNextSessionInput(conversationId, 'main-turn-1');

    const tool = createDelegateTaskTool({
      getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => ownerAgentId,
      dispatchTaskRuns: vi.fn(),
    });
    const submitted = await tool.execute('submit-1', {
      command: 'submit',
      goal: '统计 Q3 各渠道核心转化率并列出异常波动',
      context: '请统计 Q3 各渠道核心转化率并列出异常波动。',
      agentId: 'analyst',
    });
    finishSessionInputRun(conversationId, 'main-turn-1', 'completed');

    const submitPayload = JSON.parse((submitted.content[0] as { text: string }).text.split('\nOpen in xopc:')[0]!.split('\nxopc-product-delivery:')[0]!);
    const taskId = submitPayload.task.id as string;

    // 3. Synchronous specialist resolution -> 0 LLM calls
    expect(new TaskRepository().require(taskId).delegateAgentId).toBe('analyst');
    expect(modelSpy).not.toHaveBeenCalled();

    // 4. Deterministic progress gate suppresses routine progress -> 0 LLM calls
    const runRepo = new TaskRunRepository();
    const run = runRepo.claimNext({ owner: 'guardrail-worker', leaseMs: 60_000, executorKind: 'agent' })!;
    const workerChat = createConversation({ agentId: 'analyst' }, stateDir);
    new TaskConversationRepository().activateExecutionSession({
      taskId,
      runId: run.id,
      agentId: 'analyst',
      conversationId: workerChat.key,
    });
    const startWorkerTurn = () => TaskRunCoordinator.start({
      runId: run.id,
      fallbackObjective: '统计 Q3 各渠道核心转化率并列出异常波动',
      context: {
        runId: run.id,
        taskId,
        conversationId: workerChat.key,
        agentId: 'analyst',
        channel: 'webchat',
        origin: 'task',
        triggerKind: 'user',
      },
    })!;

    startWorkerTurn();
    const board = new TaskCollaborationRepository();
    const decisionService = new TaskMainUpdateDecisionService();
    const routineProgress = board.append({
      taskId,
      taskRunId: run.id,
      authorKind: 'worker_agent',
      authorId: 'analyst',
      kind: 'progress',
      body: '已读取 Q3 原始渠道表',
      idempotencyKey: 'guardrail-progress-1',
    });
    expect((await decisionService.decide({ conversationId, entry: routineProgress })).notify).toBe(false);

    // 5. Steer via unified follow_up -> 0 LLM calls
    const steered = JSON.parse((await tool.execute('steer-1', {
      command: 'follow_up',
      instruction: '排除内部测试流量渠道。',
    })).content[0]!.text as string);
    expect(steered).toMatchObject({ ok: true, taskId, action: 'steered_running' });

    // 6. Direct completion + deterministic result delivery -> 0 LLM calls
    const verifiedOutput = 'Q3 自然搜索转化率 4.8%，付费社交 2.1%（8 月中旬因落地页改版波动 -19%），已排除内部测试流量。';
    startWorkerTurn().finalize({
      status: 'succeeded',
      summary: verifiedOutput,
      assistantText: verifiedOutput,
    });
    expect(new TaskRepository().require(taskId)).toMatchObject({ status: 'completed' });

    await new TaskResultDeliveryService().drain(vi.fn());

    const mainTranscript = JSON.stringify(loadTranscriptRowsForSession(conversationId));
    expect(mainTranscript).toContain('4.8%');
    expect(modelSpy).not.toHaveBeenCalled();
  });

  it('applies DEFAULT_TASK_BUDGET wind-down guardrails to ordinary background tasks', () => {
    seedTestAgentCatalog();
    const app = new TaskApplicationService();
    const created = app.create(
      {
        title: 'Ordinary research task',
        idempotencyKey: 'budget-default-create',
        delegateAgentId: 'main',
        contract: {
          objective: 'Research Fly.io architecture',
          expectedOutputs: [],
          acceptanceCriteria: [],
          constraints: [],
          approvalRequired: [],
          assumptions: [],
          risks: [],
        },
        activation: { mode: 'start', executor: { kind: 'agent', agentId: 'main' } },
        dependencies: [],
        context: [],
        authorityGrants: [],
      },
      { kind: 'user', id: 'owner' },
    );
    expect(created.ok).toBe(true);
    if (!created.ok || !created.runId) return;
    const workerSession = createConversation({ agentId: 'main' }, '/tmp');
    insertSessionInput({
      id: 'budget-default-input',
      conversationId: workerSession.key,
      clientMessageId: 'budget-default-input',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'Research Fly.io architecture',
      origin: { type: 'system', source: 'task' },
      taskRunId: created.runId,
    });
    claimNextSessionInput(workerSession.key, 'budget-default-agent-run');

    const resolved = resolveTaskBudgetPolicyForSession(workerSession.key, 'budget-default-agent-run');
    expect(resolved).toBeDefined();
    expect(resolved!.snapshot().limits).toEqual(DEFAULT_TASK_BUDGET);
  });

  it('schedules a closing continuation turn instead of failing when a task hits a model request timeout or abort', () => {
    seedTestAgentCatalog();
    const app = new TaskApplicationService();
    const created = app.create(
      {
        title: 'Fly.io deep research',
        idempotencyKey: 'timeout-closing-create',
        delegateAgentId: 'main',
        contract: {
          objective: 'Compare Fly.io with alternatives',
          expectedOutputs: [],
          acceptanceCriteria: [],
          constraints: [],
          approvalRequired: [],
          assumptions: [],
          risks: [],
        },
        activation: { mode: 'start', executor: { kind: 'agent', agentId: 'main' } },
        dependencies: [],
        context: [],
        authorityGrants: [],
      },
      { kind: 'user', id: 'owner' },
    );
    expect(created.ok).toBe(true);
    if (!created.ok || !created.runId) return;
    const taskId = created.model.task.id;
    const workerSession = createConversation({ agentId: 'main' }, '/tmp');
    new TaskConversationRepository().activateExecutionSession({
      taskId,
      conversationId: workerSession.key,
      agentId: 'main',
      runId: created.runId,
    });
    const coordinator = TaskRunCoordinator.start({
      runId: created.runId,
      context: {
        kind: 'task',
        conversationId: workerSession.key,
        agentId: 'main',
        taskId,
        triggerKind: 'user',
      },
      fallbackObjective: 'Compare Fly.io with alternatives',
    });
    expect(coordinator).toBeDefined();

    coordinator!.finalize({
      status: 'failed',
      summary: 'Model request was interrupted while the agent run was still active; automatic recovery could not complete. Request was aborted',
    });

    const updatedRun = new TaskRunRepository().require(created.runId);
    expect(updatedRun.status).toBe('waiting');
    expect(updatedRun.policySnapshot?.continuation?.reason).toBe('model_failure');
    expect(updatedRun.policySnapshot?.continuation?.message).toContain('Do NOT start new web searches');
  });
});
