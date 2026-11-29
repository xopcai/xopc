import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { createRecallQueryPlanner, deepenExecutionContext } from '../../agent/context/deep-recall.js';
import { buildExecutionContext } from '../../agent/context/execution-context.js';
import { EXTERNAL_TOOL_SOURCES } from '../../agent/external-tools/types.js';
import { buildSystemPrompt } from '../../agent/prompt/system-prompt.js';
import { createPersonalAttentionTool, PERSONAL_ATTENTION_COMMANDS } from '../../agent/tools/personal-attention-tool.js';
import { createPersonalMemoryTool } from '../../agent/tools/personal-memory-tool.js';
import { createPersonalTaskTool, PERSONAL_TASK_COMMANDS } from '../../agent/tools/personal-task-tool.js';
import { createXopcUseTool } from '../../agent/tools/xopc-use-tool.js';
import { ConfigSchema } from '../../config/schema.js';
import { PERSONAL_MAIN_TOOL_IDS } from '../../personal-agent/policy.js';
import { personalInstructions } from '../../personal-agent/prompts.js';
import { PersonalReplyComposer } from '../../personal-agent/reply-composer.js';
import { personalAgentId } from '../../personal-agent/repository.js';
import * as providers from '../../providers/index.js';
import * as modelCalls from '../../providers/model-call.js';
import { SessionStore } from '../../session/store.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { claimNextSessionInput, finishSessionInputRun, insertSessionInput } from '../../storage/sqlite/session-input-repository.js';
import { appendTranscriptEntry, loadTranscriptRowsForSession } from '../../storage/sqlite/transcript-repository.js';
import { TaskAllocationDispatcher } from '../task-allocation-service.js';
import { TaskAllocationRepository } from '../task-allocation-repository.js';
import { TaskCollaborationRepository } from '../task-collaboration-repository.js';
import { TaskConversationRepository } from '../task-conversation-repository.js';
import { TaskMainUpdateDecisionService } from '../task-main-update-decision-service.js';
import { TaskRepository } from '../task-repository.js';
import { submitTaskResearchResult } from '../task-research-result.js';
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
    const personalTask = createPersonalTaskTool({});
    const personalAttention = createPersonalAttentionTool({});
    const personalMemory = createPersonalMemoryTool({
      getConversationId: () => undefined,
      getCurrentUserText: () => undefined,
      getConfig: () => undefined,
      agentId: 'main',
      workspaceId: stateDir,
      getProjectId: () => undefined,
    });
    const xopcUse = createXopcUseTool({});

    expect(EXTERNAL_TOOL_SOURCES).not.toContain('memory');
    expect(PERSONAL_MAIN_TOOL_IDS).not.toContain('memory_maintenance');

    expect(PERSONAL_TASK_COMMANDS).toEqual([
      'submit',
      'follow_up',
      'get',
      'list',
      'capabilities',
      'cancel',
    ]);
    expect(personalTask.parameters.properties.command.enum).toEqual([...PERSONAL_TASK_COMMANDS]);

    expect(PERSONAL_ATTENTION_COMMANDS).toEqual([
      'follow',
      'update',
      'check',
      'stop',
      'list',
      'settings',
    ]);
    expect(personalAttention.parameters.properties.command.enum).toEqual([...PERSONAL_ATTENTION_COMMANDS]);

    const taskSchemaChars = JSON.stringify(personalTask.parameters).length + personalTask.description.length;
    const attentionSchemaChars = JSON.stringify(personalAttention.parameters).length + personalAttention.description.length;
    const memorySchemaChars = JSON.stringify(personalMemory.parameters).length + personalMemory.description.length;
    const xopcUseSchemaChars = JSON.stringify(xopcUse.parameters).length + xopcUse.description.length;

    expect(taskSchemaChars).toBeLessThanOrEqual(6_500);
    expect(attentionSchemaChars).toBeLessThanOrEqual(5_200);
    expect(memorySchemaChars).toBeLessThanOrEqual(2_200);
    expect(xopcUseSchemaChars).toBeLessThanOrEqual(4_000);
  });

  it('keeps specialist and Personal Agent base system prompts compact', () => {
    const specialistPrompt = buildSystemPrompt(stateDir, {
      promptRole: 'executor',
      toolNames: ['read_file', 'write_file', 'edit_file', 'exec_command', 'grep', 'find', 'xopc_use'],
      promptMode: 'full',
    });
    const personalPrompt = buildSystemPrompt(stateDir, {
      promptRole: 'personal',
      toolNames: [...PERSONAL_MAIN_TOOL_IDS],
      promptMode: 'full',
    });

    expect(personalInstructions().length).toBeLessThanOrEqual(18_500);
    expect(specialistPrompt.length).toBeLessThanOrEqual(11_500);
    expect(personalPrompt.length).toBeLessThanOrEqual(28_000);
  });

  it('executes pre-turn recall + submit -> allocate -> follow_up -> host_verified -> reply delivery with 0 auxiliary Harness LLM calls', async () => {
    vi.spyOn(providers, 'resolveModel').mockReturnValue({ provider: 'openai', id: 'test', api: 'openai-responses' } as never);
    vi.spyOn(providers, 'isProviderConfiguredSync').mockReturnValue(true);
    const modelSpy = vi.spyOn(modelCalls, 'completeWithResolvedCredentials');

    const ownerAgentId = personalAgentId('local-owner');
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
      { agentId: ownerAgentId, sourceChannel: 'webchat', customData: { personalAgent: true } },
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

    const tool = createPersonalTaskTool({
      getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => ownerAgentId,
      dispatchTaskRuns: vi.fn(),
    });
    const submitted = await tool.execute('submit-1', {
      command: 'submit',
      objective: '统计 Q3 各渠道核心转化率并列出异常波动',
      useOriginalRequest: true,
      requirements: { domain: 'data' },
    });
    finishSessionInputRun(conversationId, 'main-turn-1', 'completed');

    const submitPayload = JSON.parse((submitted.content[0] as { text: string }).text.split('\nOpen in xopc:')[0]!.split('\nxopc-product-delivery:')[0]!);
    const taskId = submitPayload.task.id as string;

    // 3. Deterministic contract planning + unique specialist allocation -> 0 LLM calls
    await new TaskAllocationDispatcher({
      context: () => ({
        ownAgentId: ownerAgentId,
        getAgentToolAvailability: (_id, name) => ({ condition: `tool:${name}`, state: 'verified', reasonCode: 'registered' }),
      }),
      wake: vi.fn(),
    }).drain();
    expect(new TaskAllocationRepository().summary(taskId)).toMatchObject({
      status: 'assigned',
      selectedAgentId: 'analyst',
    });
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
    const coordinator = TaskRunCoordinator.start({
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

    // 6. Host-verified research submission + deterministic PersonalReplyComposer -> 0 LLM calls
    const verifiedOutput = 'Q3 自然搜索转化率 4.8%，付费社交 2.1%（8 月中旬因落地页改版波动 -19%），已排除内部测试流量。';
    appendTranscriptEntry(workerChat.key, {
      role: 'toolResult',
      toolCallId: 'exec-q3-stats',
      toolName: 'exec_command',
      content: [{ type: 'text', text: verifiedOutput }],
      isError: false,
      timestamp: Date.now(),
    });
    const verification = await submitTaskResearchResult(workerChat.key, 'verify-q3', {
      finalText: verifiedOutput,
      sources: [],
      claims: [],
    });
    expect(verification.review).toBe('host_verified');
    expect(verification.checks.every(check => check.status === 'passed')).toBe(true);

    coordinator.finalize({
      status: 'succeeded',
      summary: verifiedOutput,
      assistantText: verifiedOutput,
    });
    expect(new TaskRepository().require(taskId)).toMatchObject({ phase: 'closed', resolution: 'done' });

    await new TaskResultDeliveryService().drain(vi.fn());
    await new PersonalReplyComposer().drain(vi.fn());

    const mainTranscript = JSON.stringify(loadTranscriptRowsForSession(conversationId));
    expect(mainTranscript).toContain('4.8%');
    expect(modelSpy).not.toHaveBeenCalled();
  });
});
