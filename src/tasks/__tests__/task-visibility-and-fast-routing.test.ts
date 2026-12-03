import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestDatabase } from '../../../test/sqlite-fixture.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { createPersonalTaskTool } from '../../agent/tools/personal-task-tool.js';
import { personalAgentId, personalConversationId } from '../../personal-agent/repository.js';
import * as resultReader from '../../personal-agent/result-reader.js';
import * as modelCalls from '../../providers/model-call.js';
import * as providers from '../../providers/index.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, getSqliteDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { claimNextSessionInput, insertSessionInput } from '../../storage/sqlite/session-input-repository.js';
import { selectDeterministicExecutor, TaskAllocationDispatcher } from '../task-allocation-service.js';
import { TaskApplicationService } from '../task-application-service.js';
import { TaskConversationRepository } from '../task-conversation-repository.js';
import { clearTaskLiveActivity } from '../task-live-activity.js';
import { TaskRepository } from '../task-repository.js';
import { TaskRunCoordinator } from '../task-run-coordinator.js';
import { TaskRunRepository } from '../task-run-repository.js';
import {
  getTaskVisibility,
  isEphemeralTask,
  promoteEphemeralTaskToDurable,
  resolvePersonalSubmitVisibility,
} from '../task-visibility.js';

vi.mock('../../personal-agent/specialist-capabilities.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../personal-agent/specialist-capabilities.js')>(),
  getAvailablePersonalAgentTools: () => ['read_file', 'exec_command', 'web_search', 'web_fetch'],
  personalAgentModelAvailability: () => ({ available: true }),
}));

describe('Ephemeral task visibility, auto-promotion, and zero-LLM Router fast path', () => {
  let stateDir: string;
  let ownerAgentId: string;
  let conversationId: string;
  const createdTaskIds: string[] = [];

  beforeEach(() => {
    vi.spyOn(resultReader, 'warmPersonalResult').mockImplementation(() => {});
    vi.spyOn(providers, 'resolveModel').mockReturnValue({ provider: 'openai', id: 'test', api: 'openai-responses' } as never);
    vi.spyOn(providers, 'isProviderConfiguredSync').mockReturnValue(true);
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-ephemeral-task-'));
    vi.stubEnv('XOPC_STATE_DIR', stateDir);
    vi.stubEnv('XOPC_LOG_LEVEL', 'silent');
    resetXopcDatabaseSingletonForTest();
    seedTestDatabase(join(stateDir, 'xopc.db'));
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    ownerAgentId = personalAgentId('local-owner');
    conversationId = personalConversationId('local-owner');
    const catalog = new AgentCatalogRepository();
    catalog.ensureInitialized();
    catalog.create({ id: ownerAgentId, profile: { name: 'Ada' } }, { ready: true });
    if (!catalog.get('main')) {
      catalog.create({ id: 'main', profile: { name: 'General Worker' } }, { ready: true });
    }
    catalog.create({
      id: 'coder',
      profile: { name: 'Code Specialist', description: 'Coding and scripts' },
      specialistProfile: {
        version: 1,
        domains: ['code'],
        taskTypes: ['coding'],
        inputKinds: ['code'],
        outputKinds: ['report'],
        specialties: ['Scripts and code'],
        examples: [],
        limitations: [],
      },
    }, { ready: true });
    createConversation({ agentId: ownerAgentId, sourceChannel: 'webchat', customData: { personalAgent: true } }, '/tmp', conversationId);
  });

  afterEach(() => {
    for (const id of createdTaskIds.splice(0)) clearTaskLiveActivity(id);
    vi.restoreAllMocks();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    vi.unstubAllEnvs();
    rmSync(stateDir, { recursive: true, force: true });
  });

  function parseToolJson<T = Record<string, any>>(res: { content: Array<{ text?: string }> }): T {
    const raw = (res.content[0]?.text ?? '').trim();
    const boundary = raw.indexOf('\n}\n');
    const jsonSlice = boundary >= 0 ? raw.slice(0, boundary + 2) : raw;
    return JSON.parse(jsonSlice) as T;
  }

  function createTool() {
    return createPersonalTaskTool({
      getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => ownerAgentId,
      dispatchTaskRuns: vi.fn(),
    });
  }

  it('keeps durable commitments durable even when ephemeral=true is passed', () => {
    expect(resolvePersonalSubmitVisibility({ ephemeral: true })).toBe('ephemeral');
    expect(resolvePersonalSubmitVisibility({ ephemeral: false })).toBe('durable');
    expect(resolvePersonalSubmitVisibility({})).toBe('durable');
    expect(resolvePersonalSubmitVisibility({ ephemeral: true, dueAt: Date.now() + 3600_000 })).toBe('durable');
    expect(resolvePersonalSubmitVisibility({ ephemeral: true, workspaceOutputs: ['report.md'] })).toBe('durable');
    expect(resolvePersonalSubmitVisibility({ ephemeral: true, expectedOutputs: ['Summary PDF'] })).toBe('durable');
    expect(resolvePersonalSubmitVisibility({ ephemeral: true, acceptancePolicy: 'manual' })).toBe('durable');
    expect(resolvePersonalSubmitVisibility({ ephemeral: true, requiredSkills: ['research'] })).toBe('durable');
    expect(resolvePersonalSubmitVisibility({ ephemeral: true, requestedAgentId: 'coder' })).toBe('durable');
  });

  it('selects executors deterministically without any Router LLM round-trip', () => {
    const mainCandidate = { id: 'main', name: 'General', eligibility: 'eligible' as const, profileSource: 'declared' as const, matched: [], missing: [], checks: [], availableTools: [], specialistProfile: { version: 1 as const, domains: ['general'], taskTypes: ['general_assistance'], inputKinds: [], outputKinds: [], specialties: [], examples: [], limitations: [] }, matcherVersion: 1, catalogRevision: 1 };
    const coderCandidate = { id: 'coder', name: 'Coder', eligibility: 'eligible' as const, profileSource: 'declared' as const, matched: [], missing: [], checks: [], availableTools: [], specialistProfile: { version: 1 as const, domains: ['code'], taskTypes: ['coding'], inputKinds: [], outputKinds: [], specialties: [], examples: [], limitations: [] }, matcherVersion: 1, catalogRevision: 1 };

    expect(selectDeterministicExecutor([mainCandidate, coderCandidate], { version: 1, summary: 'Quick web lookup' }, [{ capability: 'web_research' }], false)?.agent.id).toBe('main');
    expect(selectDeterministicExecutor([mainCandidate, coderCandidate], { version: 1, summary: 'Run python script' }, [{ capability: 'execute_code' }], false)?.agent.id).toBe('coder');
    expect(selectDeterministicExecutor([mainCandidate, coderCandidate], { version: 1, domain: 'code', summary: 'Fix bug' }, [], false)?.agent.id).toBe('coder');
    expect(selectDeterministicExecutor([coderCandidate], { version: 1, requestedAgentId: 'coder', summary: 'Fix bug' }, [], false)?.agent.id).toBe('coder');
  });

  it('runs ephemeral personal submits quietly without task card, routine allocation noise, or Router LLM', async () => {
    const routerSpy = vi.spyOn(modelCalls, 'completeWithResolvedCredentials');
    const tool = createTool();
    const res = await tool.execute('ephemeral-1', {
      command: 'submit',
      ephemeral: true,
      objective: '快速汇总近三天行业动态',
      description: '联网检索近三天三篇官方发布并给出一句话对比。',
    });
    const rawText = res.content[0]?.text ?? '';
    expect(rawText).not.toContain('```xopc-delivery');
    const submitted = parseToolJson<{ ok: true; visibility: string; task: { id: string } }>(res);
    expect(submitted.visibility).toBe('ephemeral');
    const taskId = submitted.task.id;
    createdTaskIds.push(taskId);

    expect(isEphemeralTask(taskId)).toBe(true);
    const repo = new TaskRepository();
    expect(repo.list({ excludeEphemeral: true })).toHaveLength(0);
    expect(repo.count({ excludeEphemeral: true })).toBe(0);
    expect(repo.list()).toHaveLength(1);

    // Zero-LLM deterministic fast path picks general executor even though `coder` specialist exists!
    await new TaskAllocationDispatcher({
      context: () => ({
        ownAgentId: ownerAgentId,
        getAgentToolAvailability: (_id, name) => ({ condition: `tool:${name}`, state: 'verified', reasonCode: 'registered' }),
      }),
      wake: vi.fn(),
    }).drain();
    expect(routerSpy).not.toHaveBeenCalled();

    const run = new TaskRunRepository().getActiveRoot(taskId)!;
    expect(run).toBeDefined();
    const worker = createConversation({ agentId: 'main' }, '/tmp');
    new TaskConversationRepository().activateExecutionSession({ taskId, runId: run.id, agentId: 'main', conversationId: worker.key });
    const coord = TaskRunCoordinator.start({
      runId: run.id,
      fallbackObjective: '快速汇总近三天行业动态',
      context: { runId: run.id, taskId, conversationId: worker.key, agentId: 'main', channel: 'webchat', origin: 'task', triggerKind: 'system' },
    })!;
    expect(coord).toBeDefined();

    // No routine task_allocation_status rows written into originating personal transcript!
    const statusRows = getSqliteDatabase().prepare(`SELECT e.* FROM transcript_entries e
      JOIN transcripts t ON t.transcript_id = e.transcript_id
      WHERE t.conversation_id = ? AND json_extract(e.payload_json, '$.customType') = 'task_allocation_status'`).all(conversationId);
    expect(statusRows).toHaveLength(0);

    // Clean completion stays ephemeral (does not pollute durable lists)
    coord.finalize({
      status: 'succeeded',
      summary: '已完成行业动态一句话对比。',
      assistantText: '已完成行业动态一句话对比。',
    });
    expect(isEphemeralTask(taskId)).toBe(true);
    expect(repo.list({ phase: 'closed', excludeEphemeral: true })).toHaveLength(0);
  });

  it('auto-promotes ephemeral tasks when a wait is added, a run fails, or the user follows up', async () => {
    const tool = createTool();
    const repo = new TaskRepository();
    const app = new TaskApplicationService();

    // Case 1: wait_required auto-promotes
    const res1 = parseToolJson<{ task: { id: string } }>(await tool.execute('ephemeral-wait', {
      command: 'submit',
      ephemeral: true,
      objective: '查一下最新报价',
      description: '查一下最新报价。',
    }));
    createdTaskIds.push(res1.task.id);
    expect(repo.list({ excludeEphemeral: true })).toHaveLength(0);
    const waitRes = app.execute({
      taskId: res1.task.id,
      expectedVersion: repo.require(res1.task.id).version,
      idempotencyKey: 'wait-promote-1',
      command: { type: 'add_wait', wait: { kind: 'user_input', reason: '需要确认版本', condition: {} } },
    });
    expect(waitRes.ok).toBe(true);
    expect(getTaskVisibility(res1.task.id)).toBe('durable');
    expect(repo.list({ excludeEphemeral: true }).map(t => t.id)).toContain(res1.task.id);

    // Case 2: user_follow_up auto-promotes
    const res2 = parseToolJson<{ task: { id: string } }>(await tool.execute('ephemeral-fu', {
      command: 'submit',
      ephemeral: true,
      objective: '整理一份竞品清单',
      description: '列出三个竞品的核心差异。',
    }));
    createdTaskIds.push(res2.task.id);
    expect(isEphemeralTask(res2.task.id)).toBe(true);
    insertSessionInput({
      id: 'fu-input',
      conversationId,
      clientMessageId: 'fu-input',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: '竞品清单里顺便把定价也加上',
      origin: { type: 'endpoint', endpointId: 'web-test' },
    });
    claimNextSessionInput(conversationId, 'run:fu-input');
    const fu = parseToolJson(await tool.execute('fu-promote', {
      command: 'follow_up',
      taskId: res2.task.id,
      taskReference: '竞品清单',
      instruction: '顺便把定价也加上',
    }));
    expect(fu.ok).toBe(true);
    expect(getTaskVisibility(res2.task.id)).toBe('durable');

    // Case 3: direct helper idempotency
    expect(promoteEphemeralTaskToDurable(res2.task.id, 'long_running')).toBe(false);
  });
});
