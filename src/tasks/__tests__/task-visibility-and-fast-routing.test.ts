import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestDatabase } from '../../../test/sqlite-fixture.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { createDelegateTaskTool } from '../../agent/tools/delegate-task-tool.js';
import { assistantAgentId, assistantConversationId } from '../../assistant/repository.js';
import * as modelCalls from '../../providers/model-call.js';
import * as providers from '../../providers/index.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, getSqliteDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { claimNextSessionInput, insertSessionInput } from '../../storage/sqlite/session-input-repository.js';
import { resolveDelegatedAgentId } from '../task-agent-resolution.js';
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

vi.mock('../../assistant/specialist-capabilities.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../assistant/specialist-capabilities.js')>(),
  getAvailableAssistantTools: () => ['read_file', 'exec_command', 'web_search', 'web_fetch'],
  assistantModelAvailability: () => ({ available: true }),
}));

describe('Ephemeral task visibility, auto-promotion, and zero-LLM Router fast path', () => {
  let stateDir: string;
  let ownerAgentId: string;
  let conversationId: string;
  const createdTaskIds: string[] = [];

  beforeEach(() => {
    vi.spyOn(providers, 'resolveModel').mockReturnValue({ provider: 'openai', id: 'test', api: 'openai-responses' } as never);
    vi.spyOn(providers, 'isProviderConfiguredSync').mockReturnValue(true);
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-ephemeral-task-'));
    vi.stubEnv('XOPC_STATE_DIR', stateDir);
    vi.stubEnv('XOPC_LOG_LEVEL', 'silent');
    resetXopcDatabaseSingletonForTest();
    seedTestDatabase(join(stateDir, 'xopc.db'));
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    ownerAgentId = assistantAgentId('local-owner');
    conversationId = assistantConversationId('local-owner');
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
    createConversation({ agentId: ownerAgentId, sourceChannel: 'webchat', customData: { assistant: true } }, '/tmp', conversationId);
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
    return createDelegateTaskTool({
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

  it('resolves delegated executors synchronously without any Router LLM round-trip', () => {
    const catalog = new AgentCatalogRepository();
    expect(resolveDelegatedAgentId()).toBe('coder');
    expect(() => resolveDelegatedAgentId('main')).toThrow(/not ready/);
    catalog.markProvisioned('main');
    expect(resolveDelegatedAgentId()).toBe('main');
    catalog.setDefault('coder', catalog.getSettings().revision);
    expect(resolveDelegatedAgentId()).toBe('coder');
    getSqliteDatabase().exec(`INSERT INTO projects (project_id,name,slug,default_agent_id,created_at,updated_at)
      VALUES ('p','p','p','main',1,1)`);
    expect(resolveDelegatedAgentId(undefined, 'p')).toBe('main');
    expect(resolveDelegatedAgentId('coder', 'p')).toBe('coder');
    expect(() => resolveDelegatedAgentId('missing')).toThrow(/Unknown/);
    expect(() => resolveDelegatedAgentId(ownerAgentId)).toThrow(/not ready/);
    const caps = { getAgentToolAvailability: (id: string) => ({ state: id === 'main' ? 'verified' : 'blocked' }) };
    expect(resolveDelegatedAgentId(undefined, undefined, { requiredTools: ['read_file'] }, caps)).toBe('main');
    expect(() => resolveDelegatedAgentId('coder', undefined, { requiredTools: ['read_file'] }, caps)).toThrow(/read_file/);
    expect(() => resolveDelegatedAgentId('coder', undefined, { requiredSkills: ['audit'] }, caps)).toThrow(/audit/);
    expect(resolveDelegatedAgentId('coder')).toBe('coder');
    expect(resolveDelegatedAgentId('Code Specialist')).toBe('coder');
    catalog.create({ id: 'other', profile: { name: 'Code Specialist' } }, { ready: true });
    expect(() => resolveDelegatedAgentId('code specialist')).toThrow(/ambiguous/);
    catalog.create({ id: 'disabled', enabled: false }, { ready: true });
    expect(() => resolveDelegatedAgentId('disabled')).toThrow(/disabled/);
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
