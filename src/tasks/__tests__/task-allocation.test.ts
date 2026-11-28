import { fileResourceId, fileSpaceId } from '../../files/file-service.js';
import { NotesStore } from '../../notes/store.js';
import { getTaskHandoff, readTaskConversationExcerpts, readTaskHandoffSource, materializeTaskHandoffFile, parseTaskHandoffReferences } from '../task-handoff.js';
import { assessTaskExecutor, assertTaskExecutorReady, savedExecutionRequirements } from '../task-execution-capabilities.js';
import { createTaskCollaborationTool } from '../../agent/tools/task-collaboration-tool.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Ajv from 'ajv';
import { acquireEmbeddedRunLease } from '../../agent/embedded/runs.js';
import { TaskCreateRequestSchema } from '@xopcai/gateway-contract';
import { serve } from '@hono/node-server';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, realpathSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { initializeTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { resolveEffectiveAgentConfig } from '../../agent-config/index.js';
import { AgentToolsFactory } from '../../agent/tools/factory.js';
import type { MessageBus } from '../../infra/bus/index.js';
import { writeKnowledgeItem } from '../../knowledge-memory/index.js';
import { personalAgentId } from '../../personal-agent/repository.js';
import { ProjectStore } from '../../projects/project-store.js';
import { TaskRunCoordinator } from '../task-run-coordinator.js';
import { TaskCollaborationDelivery } from '../task-collaboration-delivery.js';
import { buildTaskExecutionDirective } from '../task-context-assembler.js';
import { createXopcUseTool } from '../../agent/tools/xopc-use-tool.js';
import { createPersonalTaskTool } from '../../agent/tools/personal-task-tool.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, getSqliteDatabase } from '../../storage/sqlite/index.js';
import { claimNextSessionInput, insertSessionInput } from '../../storage/sqlite/session-input-repository.js';
import { AgentSelectionRepository } from '../../agent-matching/selection-repository.js';
import { matchSpecialists } from '../../agent-matching/service.js';
import { TaskApplicationService } from '../task-application-service.js';
import { TaskAllocationRepository } from '../task-allocation-repository.js';
import { TaskAllocationDispatcher } from '../task-allocation-service.js';
import { TaskRepository } from '../task-repository.js';
import { bindResearchSources, taskResearchEvidence } from '../task-research-result.js';
import { TaskRunRepository } from '../task-run-repository.js';
import { TaskRunDispatcher } from '../task-run-dispatcher.js';
import { retryTask } from '../task-retry-service.js';
import { TaskConversationRepository } from '../task-conversation-repository.js';
import { saveMediaBuffer } from '../../media/store.js';
import { TaskResultDeliveryService } from '../task-result-delivery-service.js';
import { defineTaskContract } from '../task-contract-definition.js';
import { ConfigSchema } from '../../config/schema.js';
import { SessionStore } from '../../session/store.js';
import { createHonoApp } from '../../gateway/hono/app.js';
import { GatewayService } from '../../gateway/service.js';
import { getTaskNotificationPreference } from '../task-notification-preference.js';
import { TaskCollaborationRepository } from '../task-collaboration-repository.js';

import { PersonalReplyComposer, buildPersonalReplyPrompt } from '../../personal-agent/reply-composer.js';

vi.mock('../../personal-agent/specialist-capabilities.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../personal-agent/specialist-capabilities.js')>(),
  getAvailablePersonalAgentTools: () => ['read_file'], personalAgentModelAvailability: () => ({ available: true }),
}));

let catalog: ReturnType<typeof initializeTestAgentCatalog>;
let conversationId: string;
let stateDirectory: string;
let previousStateDirectory: string | undefined;
const profile = { version: 1 as const, domains: ['data'], taskTypes: ['data_analysis'], inputKinds: ['csv'],
  outputKinds: ['report'], specialties: ['Sales analysis'], examples: [], limitations: [] };
const requirements = { version: 1 as const, summary: 'Analyze sales', domain: 'data', taskType: 'data_analysis', requiredTools: ['read_file'] };
const context = () => ({ ownAgentId: personalAgentId('local-owner'), getAgentToolAvailability: (_id: string, tool: string) =>
  ({ condition: `tool:${tool}`, state: 'verified' as const, reasonCode: 'registered' }) });
beforeEach(() => {
  previousStateDirectory = process.env.XOPC_STATE_DIR;
  stateDirectory = mkdtempSync(join(tmpdir(), 'xopc-allocation-'));
  process.env.XOPC_STATE_DIR = stateDirectory;
  catalog = initializeTestAgentCatalog({ agents: [{ id: personalAgentId('local-owner') }, { id: 'general' },
    { id: 'analyst', profile: { name: 'Data Analyst' }, specialistProfile: profile },
    { id: 'task-router', purpose: 'task_dispatcher', toolAllowlist: [] }] });
  conversationId = createConversation({ agentId: personalAgentId('local-owner'), customData: { personalAgent: true } }, '/tmp').key;
});
afterEach(() => {
  vi.restoreAllMocks(); closeXopcDatabase();
  if (previousStateDirectory === undefined) delete process.env.XOPC_STATE_DIR;
  else process.env.XOPC_STATE_DIR = previousStateDirectory;
  rmSync(stateDirectory, { recursive: true, force: true });
});

function submit(key = 'submit', acceptancePolicy: 'manual' | 'verified_auto' = 'manual') {
  const result = new TaskApplicationService().create(TaskCreateRequestSchema.parse({ idempotencyKey: key,
    title: 'Analyze sales', body: 'Read media://inbound/sales.csv and report monthly totals.', originConversationId: conversationId,
    contract: { ...defineTaskContract('Analyze sales'), acceptancePolicy, outputDestinations: [] },
    activation: { mode: 'allocate', requirements } }));
  if (!result.ok) throw new Error('Expected submission');
  return result.model.task;
}

function addSecondAnalyst() {
  catalog.create({ id: 'second-analyst', profile: { name: 'Second Analyst' }, specialistProfile: profile }, { ready: true });
}

const decide = vi.fn(async () => ({ kind: 'select' as const, agentId: 'analyst', reason: 'Sales expertise and verified tools' }));
const dispatcher = () => new TaskAllocationDispatcher({ context, decide, wake: vi.fn() });

describe('background task allocation', () => {
  it('routes an evidence-based weekly report with registered history and knowledge tools', async () => {
    catalog.create({ id: 'researcher', specialistProfile: { ...profile, domains: ['research'], taskTypes: ['research'] } }, { ready: true });
    const general = catalog.get('general')!;
    catalog.update(general.id, general.revision, { id: general.id, tools: { knowledge_get: { mode: 'deny' } } });
    const project = new ProjectStore().create({ name: 'Atlas', workspaceRoot: stateDirectory });
    const source = createConversation({ agentId: 'analyst', sourceChannel: 'webchat', projectId: project.id }, stateDirectory);
    appendTranscriptEntry(source.key, { role: 'user', content: 'Atlas completed the migration.', timestamp: Date.now() });
    const decisionText = 'Atlas rollout is scheduled for Friday.';
    const decision = writeKnowledgeItem({ kind: 'decision', scope: { type: 'project', id: project.id }, content: decisionText,
      canonicalKey: 'atlas-rollout', confidence: 1, importance: 0.8, originClass: 'owner', status: 'active' }).item;
    const config = ConfigSchema.parse({});
    const store = new SessionStore({ config });
    let executionConversationId = conversationId;
    const factory = new AgentToolsFactory({ workspace: stateDirectory, bus: {} as MessageBus,
      getCurrentContext: () => ({ channel: 'webchat', chatId: 'default', conversationId: executionConversationId }),
      getConfig: () => config, getSessionStore: () => store,
      getPrimaryModel: () => ({ provider: 'test', id: 'fast', input: ['text'] }) as never });
    const objective = 'Compile a weekly report with citations from past conversations and saved project decisions';
    const created = new TaskApplicationService().create(TaskCreateRequestSchema.parse({
      idempotencyKey: 'weekly-report', title: 'Weekly report', body: objective, projectId: project.id, originConversationId: conversationId,
      contract: { ...defineTaskContract(objective), outputDestinations: [] },
      activation: { mode: 'allocate', requirements: { version: 1, summary: objective } },
    }));
    if (!created.ok) throw new Error('Expected a submitted weekly report');
    const task = created.model.task;
    await new TaskAllocationDispatcher({
      context: () => ({ ...context(), getConfig: () => config,
        getAgentRegisteredToolNames: id => factory.getAgentRegisteredToolNames(id),
        getAgentToolAvailability: (id, name) => factory.getAgentToolAvailability(id, name) }),
      decide: async ({ candidates }) => {
        expect(candidates.find(candidate => candidate.id === 'researcher')).toMatchObject({
          toolEvidence: 'registration',
          availableTools: expect.arrayContaining(['session_search', 'knowledge_search', 'knowledge_get']),
        });
        expect(candidates.find(candidate => candidate.id === 'general')?.availableTools).not.toContain('knowledge_get');
        return { kind: 'select', agentId: 'researcher', reason: 'Research expertise and registered evidence readers' };
      },
      wake: vi.fn(),
    }).drain();
    const run = new TaskRunRepository().getActiveRoot(task.id)!;
    expect(run.executorRef).toMatchObject({ agentId: 'researcher' });
    const worker = createConversation({ agentId: 'researcher', sourceChannel: 'webchat', projectId: project.id }, stateDirectory);
    executionConversationId = worker.key;
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, runId: run.id, agentId: 'researcher', conversationId: worker.key });
    TaskRunCoordinator.start({ runId: run.id, fallbackObjective: objective, context: {
      runId: run.id, conversationId: worker.key, agentId: 'researcher', taskId: task.id, origin: 'task', channel: 'webchat', triggerKind: 'user',
    } });
    const workerTools = factory.createAllTools({ agentId: 'researcher', conversationId: worker.key });
    const read = async (name: string, args: unknown, toolCallId = name) => {
      const result = await workerTools.find(tool => tool.name === name)!.execute(toolCallId, args);
      appendTranscriptEntry(worker.key, { role: 'toolResult', toolCallId, toolName: name, ...result, isError: false, timestamp: Date.now() });
      return result;
    };
    await read('session_search', { limit: 5 }, 'list-sessions');
    const history = await read('session_search', { conversationId: source.key });
    expect(history.content[0]).toMatchObject({ text: expect.stringContaining('Atlas completed the migration.') });
    const search = await read('knowledge_search', { query: 'Atlas rollout' });
    expect(search.details).toMatchObject({ results: [expect.objectContaining({ id: decision.id })] });
    const decisionRead = await read('knowledge_get', { id: decision.id });
    expect(decisionRead.details).toMatchObject({ item: { content: decisionText } });
    const evidence = taskResearchEvidence(worker.key).tools;
    expect(evidence.map(tool => tool.toolCallId)).toEqual(['session_search', 'knowledge_search', 'knowledge_get']);
    expect(bindResearchSources({ claims: [], sources: [
      { id: 'history', toolCallId: 'session_search', excerpt: 'Atlas completed the migration.' },
      { id: 'decision', toolCallId: 'knowledge_get', excerpt: decisionText },
    ] }, evidence)).toHaveLength(2);
  });

  it('allocates persisted tasks with old discovery requirements using the current tool entry', async () => {
    const task = submit('legacy-discovery-requirement');
    const analyst = catalog.get('analyst')!;
    catalog.update(analyst.id, analyst.revision, { id: analyst.id,
      toolAllowlist: ['read_file', 'tool_search', 'xopc_tool_describe', 'xopc_tool_execute', 'task_collaboration'] });
    getSqliteDatabase().prepare('UPDATE task_allocations SET requirements_json = ? WHERE task_id = ?')
      .run(JSON.stringify({ version: 1, summary: 'Read connected records', requestedAgentId: analyst.id,
        requiredTools: ['xopc_tool_search', 'xopc_tool_describe', 'xopc_tool_execute'] }), task.id);
    const probe = vi.fn((_id: string, tool: string) => ({ condition: `tool:${tool}`,
      state: tool === 'xopc_tool_search' ? 'blocked' as const : 'verified' as const, reasonCode: 'registered' }));
    await new TaskAllocationDispatcher({ context: () => ({ ...context(), getAgentToolAvailability: probe }),
      planner: { plan: async () => defineTaskContract('Analyze sales') }, wake: vi.fn() }).drain();
    expect(new TaskRunRepository().getActiveRoot(task.id)).toBeDefined();
    expect(savedExecutionRequirements(task.id)?.requirements.requiredTools).toContain('tool_search');
    expect(savedExecutionRequirements(task.id)?.requirements.requiredTools).not.toContain('xopc_tool_search');
    expect(probe.mock.calls.some(([, tool]) => tool === 'tool_search')).toBe(true);
    expect(probe.mock.calls.some(([, tool]) => tool === 'xopc_tool_search')).toBe(false);
  });

  it('plans the default acceptance contract before queuing execution', async () => {
    const task = submit('planned-contract');
    const planner = { plan: vi.fn(async () => ({ ...defineTaskContract('Analyze sales'),
      expectedOutputs: ['monthly.csv'], acceptanceCriteria: ['All source rows are aggregated', 'Growth is calculated with stated units'],
      constraints: ['Write only within the supplied output directory'] })) };
    await new TaskAllocationDispatcher({ context, decide, planner, wake: vi.fn() }).drain();
    const updated = new TaskRepository().require(task.id);
    expect(planner.plan).toHaveBeenCalledOnce();
    expect(updated.contract!.acceptanceCriteria).toHaveLength(2);
    expect(updated.contract!.acceptanceCriteria[0]).toBe('All source rows are aggregated');
    expect(updated.contract!.constraints).toContain('Write only within the supplied output directory');
    expect(new TaskRunRepository().getActiveRoot(task.id)!.contractVersion).toBe(updated.latestContractVersion);
  });
  it('uses one persisted Chinese locale for submission, planning, assignment and execution', async () => {
    const objective = '核对销售数据并提供报告';
    const created = new TaskApplicationService().create(TaskCreateRequestSchema.parse({
      idempotencyKey: 'chinese-task', title: objective, body: 'Read the English sales.csv source.',
      originConversationId: conversationId,
      contract: { ...defineTaskContract(objective), acceptancePolicy: 'manual', outputDestinations: [] },
      activation: { mode: 'allocate', requirements },
    }));
    if (!created.ok) throw new Error('Expected submission');
    const task = created.model.task;
    expect(task.locale).toBe('zh');
    const planner = { plan: vi.fn(async () => ({ ...defineTaskContract(objective, 'zh'),
      acceptanceCriteria: ['报告中的月度合计与源数据一致。'] })) };
    await new TaskAllocationDispatcher({ context, planner, wake: vi.fn(),
      decide: async () => ({ kind: 'select', agentId: 'analyst', reason: '擅长销售数据核对。' }),
    }).drain();
    expect(planner.plan).toHaveBeenCalledWith(expect.objectContaining({ locale: 'zh' }));
    const run = new TaskRunRepository().getActiveRoot(task.id)!;
    const worker = createConversation({ agentId: 'analyst' }, '/tmp');
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, runId: run.id,
      agentId: 'analyst', conversationId: worker.key });
    expect(TaskRunCoordinator.start({ runId: run.id, fallbackObjective: objective,
      context: { runId: run.id, taskId: task.id, conversationId: worker.key,
        channel: 'webchat', origin: 'task', triggerKind: 'system' },
    })).toBeDefined();
    const rows = getSqliteDatabase().prepare(`SELECT e.* FROM transcript_entries e
      JOIN transcripts t ON t.transcript_id = e.transcript_id WHERE t.conversation_id = ?`).all(conversationId);
    const transcript = JSON.stringify(rows);
    expect(transcript).toContain('任务已提交，正在分配执行者。');
    expect(rows).toHaveLength(3);
    for (const row of rows as Array<{ payload_json: string }>) {
      expect(JSON.parse(row.payload_json)).toMatchObject({ display: false });
    }
    expect(transcript).toContain('已分配给 Data Analyst');
    expect(transcript).toContain('已进入执行队列。');
    expect(transcript).toContain('由 Data Analyst 开始执行。');
    expect(transcript).not.toContain('Task submitted;');
    expect(transcript).not.toContain('started by analyst');
  });

  it('retains the human acceptance requirement discovered in the original brief during planning', async () => {
    const task = submit('planned-manual', 'verified_auto');
    await new TaskAllocationDispatcher({ context, decide, wake: vi.fn(), planner: { plan: async () => ({
      ...defineTaskContract('Analyze sales'), acceptancePolicy: 'manual',
    }) } }).drain();
    expect(new TaskRepository().require(task.id).contract?.acceptancePolicy).toBe('manual');
    expect(new TaskRunRepository().getActiveRoot(task.id)).toBeDefined();
  });

  it('retries Personal capability planning in the background and blocks if it stays unavailable', async () => {
    const task = submit('planner-unavailable');
    const allocator = new TaskAllocationDispatcher({ context, decide, wake: vi.fn(), planner: { plan: async () => ({
      ...defineTaskContract('Analyze sales'), capabilityPlanning: 'unavailable' }) } });
    await allocator.drain();
    expect(new TaskAllocationRepository().summary(task.id)).toMatchObject({ status: 'pending', attempts: 1 });
    for (let attempt = 2; attempt <= 3; attempt++) {
      getSqliteDatabase().prepare('UPDATE task_allocations SET next_attempt_at = 0 WHERE task_id = ?').run(task.id);
      await allocator.drain();
    }
    expect(new TaskAllocationRepository().summary(task.id)).toMatchObject({ status: 'blocked', reasonCode: 'capability_planning_unavailable' });
    expect(new TaskRunRepository().getActiveRoot(task.id)).toBeUndefined();
    expect(new TaskRunRepository().listByTask(task.id)).toHaveLength(0);
  });

  it('normalizes structured result references locally without reading source data', () => {
    expect(parseTaskHandoffReferences([{ kind: 'result', resultId: 'delivery-id', sourceId: 'report.md' }]))
      .toEqual([{ kind: 'result', sourceId: 'result:delivery-id:report.md' }]);
    expect(parseTaskHandoffReferences([{ kind: 'result', sourceId: 'delivery-id:report.md' }]))
      .toEqual([{ kind: 'result', sourceId: 'result:delivery-id:report.md' }]);
    expect(parseTaskHandoffReferences([{ kind: 'file' }])).toBeNull();
  });

  it('advertises streamlined 6-command surface without foreground executor-selection or version-lock clutter', () => {
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    expect(tool.parameters.properties.command.enum).toEqual([
      'submit', 'follow_up', 'get', 'list', 'capabilities', 'cancel',
    ]);
    expect(tool.parameters.properties).not.toHaveProperty('agentId');
    expect(tool.parameters.properties).not.toHaveProperty('matchId');
    expect(tool.parameters.properties).not.toHaveProperty('baselineResultId');
    expect(tool.parameters.properties).not.toHaveProperty('baselineVersion');
    expect(tool.parameters.properties).not.toHaveProperty('expectedVersion');
    expect(tool.parameters.properties).not.toHaveProperty('questionId');
    expect(tool.parameters.properties.requirements.properties).not.toHaveProperty('requiredTools');
    expect(tool.parameters.properties.requirements.properties).not.toHaveProperty('requiredSkills');
    expect(tool.description).not.toContain('legacy direct delegation');
  });
  it('defers candidate checks until after the submission wake callback returns', async () => {
    const task = submit();
    const probe = vi.fn(context);
    const worker = new TaskAllocationDispatcher({ context: probe, decide, wake: vi.fn() });
    worker.dispatch();
    expect(probe).not.toHaveBeenCalled();
    expect(new TaskAllocationRepository().summary(task.id)?.status).toBe('pending');
    await new Promise<void>(resolve => setImmediate(resolve));
    await vi.waitFor(() => expect(new TaskAllocationRepository().summary(task.id)?.status).toBe('assigned'));
    worker.stop();
  });
  it('atomically retains the original input and pinned selected context separately from a shortened interpretation', async () => {
    const raw = 'Use the selected source. '.repeat(600) + 'TAIL: do not convert CNY to USD.';
    const selected = new TaskRepository().create({ title: 'Selected source', objective: 'Selected source' });
    const sourceText = 'Source line. '.repeat(900) + 'PINNED TAIL';
    insertSessionInput({ id: 'original-input', conversationId, clientMessageId: 'original', requestedDelivery: 'next', effectiveDelivery: 'next',
      status: 'queued', content: raw, origin: { type: 'system', source: 'cli' },
      contextSnapshots: [{ kind: 'task', sourceId: selected.id, version: String(selected.version), title: 'Selected input', text: sourceText }] });
    claimNextSessionInput(conversationId, 'foreground');
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId, getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    const command = { command: 'submit' as const, objective: 'Summarize', description: 'Short interpretation', idempotencyKey: 'handoff' };
    const submitted = await tool.execute('submit', command);
    expect(JSON.stringify(submitted.content)).not.toContain('Task execution service is unavailable');
    await tool.execute('uncertain-retry', command);
    const task = new TaskRepository().list().find(task => task.id !== selected.id)!;
    expect(getTaskHandoff(task.id)).toMatchObject({ inputId: 'original-input', originalRequest: raw,
      interpretation: expect.stringContaining('Short interpretation'), sources: [{ sourceId: selected.id, version: String(selected.version) }],
      completeness: { originalInput: 'captured', omitted: [] } });
    let body = ''; let offset = 0;
    do {
      const page = await readTaskHandoffSource(task.id, 0, { command: 'read', offset });
      body += page.text; offset = page.nextOffset ?? 0;
    } while (offset);
    expect(body).toBe(sourceText);
    expect(getSqliteDatabase().prepare("SELECT count(*) AS n FROM context_snapshots WHERE owner_id = ?").get(task.id)).toMatchObject({ n: 1 });
    await expect(readTaskHandoffSource(task.id, 1, { command: 'read' })).rejects.toThrow('not selected');
    getSqliteDatabase().prepare('UPDATE tasks SET version = version + 1 WHERE task_id = ?').run(selected.id);
    await expect(readTaskHandoffSource(task.id, 0, { command: 'read' })).rejects.toThrow('revoked or changed');
    getSqliteDatabase().prepare('DELETE FROM session_inputs WHERE id = ?').run('original-input');
    await expect(readTaskHandoffSource(task.id, 0, { command: 'read' })).rejects.toThrow('no longer available');
  });

  it.each([
    ['[{"id":1,"name":"one"},{"id":2,"name":"two"}]', true, false],
    ['[{"id":1,"name":"one"},{"id":2,"name":"two"}]', true, true],
    ['[{"id":1},{"id":2,"name":"two"}]', false, false],
    ['[{"id":1,"name":"one"}]', false, false],
    ['invalid JSON', false, false],
  ] as const)('checks actual JSON artifact bytes without model review (%s, %s, %s)', async (content, accepted, changedAfterVerification) => {
    const original = 'Create a JSON file named records.json containing exactly 2 objects, each with fields id, name.';
    insertSessionInput({ id: 'json-input', conversationId, clientMessageId: 'json-original', requestedDelivery: 'next',
      effectiveDelivery: 'next', status: 'queued', content: original, origin: { type: 'system', source: 'cli' } });
    claimNextSessionInput(conversationId, 'json-origin');
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    const submitted = await tool.execute('json-submit', { command: 'submit', objective: 'Create records.json',
      useOriginalRequest: true, notificationPreference: 'final_only', dueAt: Date.now() + 60_000 });
    expect(submitted.content[0].text).toContain('"ok": true');
    const task = new TaskRepository().list()[0]!;
    expect(getTaskNotificationPreference(task.id, conversationId)).toBe('final_only');
    expect(task.dueAt).toBeGreaterThan(Date.now());
    const planner = { plan: vi.fn() };
    await new TaskAllocationDispatcher({ context, decide, planner, wake: vi.fn() }).drain();
    expect(planner.plan).not.toHaveBeenCalled();
    const run = new TaskRunRepository().getLatestRoot(task.id)!;
    const worker = createConversation({ agentId: 'analyst' });
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, conversationId: worker.key, agentId: 'analyst', runId: run.id });
    const coordinator = TaskRunCoordinator.start({ runId: run.id, fallbackObjective: task.title,
      context: { runId: run.id, conversationId: worker.key, agentId: 'analyst', taskId: task.id, channel: 'webchat', origin: 'task', triggerKind: 'user' } })!;
    expect(buildTaskExecutionDirective(worker.key)).toContain('This check replaces publish_task_result');
    const file = await saveMediaBuffer(Buffer.from(content), { bucket: 'outbound', contentType: 'application/json' });
    coordinator.captureOutcome({ version: 1, outcomeId: 'json-publication', runId: run.id, turnId: run.id, status: 'succeeded',
      evidence: [], deliverables: [{ artifactId: file.id, kind: 'document', title: 'records.json', availability: 'available',
        location: 'artifact_store', uri: file.uri, capabilities: ['download'] }], createdAt: new Date().toISOString() });
    coordinator.finalize({ status: 'succeeded', summary: 'File written', assistantText: 'Worker claimed verification.' });
    const runs = new TaskRunRepository();
    if (!accepted) {
      expect(runs.require(run.id).policySnapshot.continuation).toMatchObject({ reason: 'acceptance_repair', message: expect.stringContaining('agreed JSON structure') });
      expect(runs.getReceipt(run.id)).toBeUndefined();
      return;
    }
    expect(runs.getReceipt(run.id)).toMatchObject({ verification: { status: 'passed',
      checks: expect.arrayContaining([expect.objectContaining({ method: 'tool_verified', status: 'passed' })]) }, completionVerdict: 'achieved' });
    expect(new TaskRepository().require(task.id).phase).toBe('closed');
    const result = getSqliteDatabase().prepare('SELECT payload_json FROM task_result_deliveries WHERE task_run_id = ?').get(run.id);
    expect(JSON.parse(String(result?.payload_json))).toMatchObject({ outcome: { status: 'succeeded',
      deliverables: [expect.objectContaining({ sha256: expect.stringMatching(/^[a-f0-9]{64}$/) })] } });
    if (changedAfterVerification) writeFileSync(file.path, '[]');
    await new TaskResultDeliveryService().drain(vi.fn());
    const delivered = getSqliteDatabase().prepare('SELECT payload_json FROM task_result_deliveries WHERE task_run_id = ?').get(run.id);
    expect(JSON.parse(String(delivered?.payload_json))).toMatchObject({ outcome: {
      status: changedAfterVerification ? 'failed' : 'succeeded',
      deliverables: [expect.objectContaining({ availability: changedAfterVerification ? 'failed' : 'available' })],
    } });
  });

  it('shares only an exact selected passage from the originating chat with the active worker', async () => {
    const quote = 'Use the second version.';
    const visible = appendTranscriptEntry(conversationId, { role: 'user', content: `${quote} Unrelated private detail.`, timestamp: Date.now() });
    const other = createConversation({ agentId: personalAgentId('local-owner') });
    const foreign = appendTranscriptEntry(other.key, { role: 'user', content: quote, timestamp: Date.now() });
    const hidden = appendTranscriptEntry(conversationId, { role: 'user', content: quote, timestamp: Date.now(),
      metadata: { hiddenFromClient: true } } as never);
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    const command = { command: 'submit' as const, objective: 'Update the report', description: 'Use the agreed version.' };
    for (const [entryId, text] of [[foreign.entry_id, quote], [hidden.entry_id, quote], [visible.entry_id, 'Invented text']]) {
      const result = await tool.execute(entryId, { ...command, conversationExcerpts: [{ entryId, quote: text }] });
      expect(JSON.parse(result.content[0].text)).toMatchObject({ ok: false });
    }
    const result = await tool.execute('selected-excerpt', { ...command, conversationExcerpts: [{ entryId: visible.entry_id, quote }] });
    expect(result.content[0].text).toContain('"ok": true');
    const task = new TaskRepository().list()[0]!;
    const handoff = getTaskHandoff(task.id)!;
    expect(JSON.stringify(handoff)).not.toContain(quote);
    expect(readTaskConversationExcerpts(handoff)).toEqual([{ entryId: visible.entry_id, role: 'user', text: quote }]);
    const started = new TaskApplicationService().execute({ taskId: task.id, expectedVersion: task.version, idempotencyKey: 'start-excerpt',
      actor: { kind: 'system', id: 'task-router' }, command: { type: 'start', executor: { kind: 'agent', agentId: 'analyst' } } });
    if (!started.ok || !started.runId) throw new Error('Expected a TaskRun');
    const worker = createConversation({ agentId: 'analyst' });
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, conversationId: worker.key, agentId: 'analyst', runId: started.runId });
    const workerTool = createTaskCollaborationTool({ getCurrentConversationId: () => worker.key, getCurrentAgentId: () => 'analyst' });
    const read = await workerTool.execute('read-excerpt', { command: 'get', section: 'handoff' });
    expect(read.content[0].text).toContain(quote);
    expect(read.content[0].text).not.toContain('Unrelated private detail');
    const config = ConfigSchema.parse({ userContext: { enabled: false } });
    expect(readTaskConversationExcerpts(handoff, config)).toEqual([{ entryId: visible.entry_id, unavailable: true }]);
    getSqliteDatabase().prepare('DELETE FROM transcript_entries WHERE entry_id = ?').run(visible.entry_id);
    expect(readTaskConversationExcerpts(handoff)).toEqual([{ entryId: visible.entry_id, unavailable: true }]);
  });

  it('persists model-selected history pointers without reading them before submit and resolves their version in the background', async () => {
    const notes = new NotesStore(); notes.addNote({ id: 'history-note', kind: 'thought', status: 'inbox', markdown: 'HISTORY SOURCE',
      createdAt: 1, updatedAt: 2, capturedVia: 'text' } as never);
    const discovery = vi.fn();
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId, getCurrentAgentId: () => personalAgentId('local-owner'),
      getAgentToolAvailability: discovery, dispatchTaskRuns: vi.fn() });
    await tool.execute('history-submit', { command: 'submit', objective: 'Use history', description: 'Use the referenced note',
      sourceRefs: [{ kind: 'note', sourceId: 'history-note' }] });
    const task = new TaskRepository().list()[0]!;
    expect(getTaskHandoff(task.id)).toMatchObject({ requestedSources: [{ kind: 'note', sourceId: 'history-note' }], sources: [] });
    expect(discovery).not.toHaveBeenCalled();
    await dispatcher().drain();
    expect(getTaskHandoff(task.id)).toMatchObject({ requestedSources: [], sources: [{ kind: 'note', sourceId: 'history-note', version: '2' }],
      completeness: { unresolvedReferences: [] } });
    expect((await readTaskHandoffSource(task.id, 0, { command: 'read' })).text).toBe('HISTORY SOURCE');
    expect(new TaskRunRepository().getActiveRoot(task.id)).toBeDefined();
  });

  it('resolves a relative input path only in the original conversation workspace after commit', async () => {
    const root = join(stateDirectory, 'origin-files'); mkdirSync(root); writeFileSync(join(root, 'input.csv'), 'x\n1\n');
    const agent = catalog.get(personalAgentId('local-owner'))!;
    catalog.update(agent.id, agent.revision, { id: agent.id, workspace: root });
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId, getCurrentAgentId: () => agent.id, dispatchTaskRuns: vi.fn() });
    await tool.execute('path-submit', { command: 'submit', objective: 'Read input', description: 'Process input.csv',
      sourceRefs: [{ kind: 'file', sourceId: fileResourceId(fileSpaceId(realpathSync(root)), 'input.csv') }, { kind: 'file', sourceId: 'input.csv' }] });
    const task = new TaskRepository().list()[0]!;
    expect(getTaskHandoff(task.id)?.sources).toEqual([]);
    await new TaskAllocationDispatcher({ context: () => ({ ...context(), getConfig: () => ConfigSchema.parse({}) }), decide, wake: vi.fn() }).drain();
    const selected = getTaskHandoff(task.id)!;
    expect(selected.sources).toHaveLength(1);
    expect(selected.sources[0].sourceId).toBe(fileResourceId(fileSpaceId(realpathSync(root)), 'input.csv'));
    expect(selected.completeness.unresolvedReferences).toEqual([]);
    expect(new TaskAllocationRepository().summary(task.id)?.status).toBe('assigned');
  });

  it('blocks invalid history pointers and replaces them on the same unstarted task', async () => {
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId, getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    await tool.execute('stale-history', { command: 'submit', objective: 'Use history', description: 'Use the selected note',
      sourceRefs: [{ kind: 'note', sourceId: 'deleted-note', expectedVersion: '1' }] });
    const task = new TaskRepository().list()[0]!;
    await dispatcher().drain();
    expect(new TaskAllocationRepository().summary(task.id)).toMatchObject({ status: 'blocked', reasonCode: 'source_reference_unavailable' });
    expect(new TaskRunRepository().getActiveRoot(task.id)).toBeUndefined();

    await tool.execute('direction', { command: 'instruct', taskId: task.id, instruction: 'Keep waiting for the source' });
    expect(new TaskAllocationRepository().summary(task.id)?.status).toBe('blocked');
    new NotesStore().addNote({ id: 'replacement', kind: 'thought', status: 'inbox', markdown: 'Replacement source',
      createdAt: 1, updatedAt: 2, capturedVia: 'text' } as never);
    const retry = await tool.execute('replace-source', { command: 'retry_allocation', taskId: task.id,
      sourceRefs: [{ kind: 'note', sourceId: 'replacement', expectedVersion: '2' }] });
    expect(JSON.parse(retry.content[0].text)).toMatchObject({ ok: true, taskId: task.id });
    await dispatcher().drain();
    expect(new TaskAllocationRepository().summary(task.id)?.status).toBe('assigned');
    expect((await readTaskHandoffSource(task.id, 0, { command: 'read' })).text).toBe('Replacement source');
    expect(new TaskRepository().list()).toHaveLength(1);
  });

  it('supplements truncated selected text files with bounded UTF-8 pages and rejects changed bytes or escaped paths', async () => {
    const root = join(stateDirectory, 'selected-workspace'); mkdirSync(root);
    const agent = catalog.get(personalAgentId('local-owner'))!;
    catalog.update(agent.id, agent.revision, { id: agent.id, workspace: root });
    const full = '原文'.repeat(3200) + 'TAIL-CODE';
    writeFileSync(join(root, 'selected.txt'), full);
    const secret = join(stateDirectory, 'outside.txt'); writeFileSync(secret, 'PRIVATE');
    symlinkSync(secret, join(root, 'escape.txt'));
    const version = (path: string) => { const info = statSync(path, { bigint: true }); return `${info.mtimeNs}:${info.ctimeNs}:${info.ino}:${info.size}`; };
    const space = fileSpaceId(realpathSync(root));
    insertSessionInput({ id: 'file-input', conversationId, clientMessageId: 'file', requestedDelivery: 'next', effectiveDelivery: 'next',
      status: 'queued', content: 'Read only the selected file', origin: { type: 'system', source: 'cli' }, contextSnapshots: [
        { kind: 'file', fileKind: 'file', sourceId: fileResourceId(space, 'selected.txt'), version: version(join(root, 'selected.txt')),
          title: 'selected.txt', text: full.slice(0, 20), truncated: true },
        { kind: 'file', fileKind: 'file', sourceId: fileResourceId(space, 'escape.txt'), version: version(secret), title: 'escape.txt', text: 'preview', truncated: true },
      ] });
    claimNextSessionInput(conversationId, 'foreground');
    const task = submit('selected-file'); let offset = 0; let text = '';
    do {
      const page = await readTaskHandoffSource(task.id, 0, { command: 'read', offset }, ConfigSchema.parse({}));
      expect(page.offsetUnit).toBe('utf8_bytes'); expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(4000);
      text += page.text; offset = page.nextOffset ?? 0;
    } while (offset);
    expect(text).toBe(full);
    const workerRoot = join(stateDirectory, 'worker-workspace'); mkdirSync(workerRoot);
    const copied = await materializeTaskHandoffFile(task.id, 0, workerRoot, ConfigSchema.parse({}));
    expect(readFileSync(copied.readOnlyPath, 'utf8')).toBe(full);
    expect(copied.scope).toBe('selected_input_copy_only');
    expect(await materializeTaskHandoffFile(task.id, 0, workerRoot, ConfigSchema.parse({}))).toEqual(copied);
    await expect(materializeTaskHandoffFile(task.id, 1, workerRoot, ConfigSchema.parse({}))).rejects.toThrow('outside');
    const escapedRoot = join(stateDirectory, 'worker-with-link'); mkdirSync(escapedRoot);
    const outside = join(stateDirectory, 'copy-outside'); mkdirSync(outside);
    symlinkSync(outside, join(escapedRoot, '.task-inputs'));
    await expect(materializeTaskHandoffFile(task.id, 0, escapedRoot, ConfigSchema.parse({}))).rejects.toThrow('escapes');
    expect(existsSync(join(outside, task.id))).toBe(false);
    await expect(readTaskHandoffSource(task.id, 1, { command: 'read' }, ConfigSchema.parse({}))).rejects.toThrow('unavailable');
    writeFileSync(join(root, 'selected.txt'), 'Changed');
    await expect(readTaskHandoffSource(task.id, 0, { command: 'read' }, ConfigSchema.parse({}))).rejects.toThrow('changed');
  });

  it('supplements a truncated note from its pinned current version and refuses a trashed note', async () => {
    const notes = new NotesStore(); const markdown = 'Retained note. '.repeat(500) + 'NOTE TAIL';
    notes.addNote({ id: 'selected-note', kind: 'thought', status: 'inbox', markdown, createdAt: 1, updatedAt: 2, capturedVia: 'text' } as never);
    insertSessionInput({ id: 'note-input', conversationId, clientMessageId: 'note', requestedDelivery: 'next', effectiveDelivery: 'next',
      status: 'queued', content: 'Read selected note', origin: { type: 'system', source: 'cli' },
      contextSnapshots: [{ kind: 'note', sourceId: 'selected-note', version: '2', title: 'Note', text: 'Short preview', truncated: true }] });
    claimNextSessionInput(conversationId, 'foreground');
    const task = submit('selected-note');
    const page = await readTaskHandoffSource(task.id, 0, { command: 'read', offset: 6000 });
    expect(page.text).toBe(markdown.slice(6000)); expect(page.complete).toBe(true);
    notes.updateNote('selected-note', { status: 'trashed' });
    await expect(readTaskHandoffSource(task.id, 0, { command: 'read' })).rejects.toThrow('unavailable');
  });

  it('provides bounded complete long brief pages to an ordinary executor', async () => {
    const task = submit('long-brief');
    const body = 'Important requirement. '.repeat(900) + 'FINAL: retain the exact marker.';
    const tasks = new TaskRepository();
    const edited = tasks.update(task.id, { expectedVersion: task.version, body });
    expect(edited?.contract).toMatchObject({ brief: body, version: task.latestContractVersion + 1 });
    expect(tasks.getContract(task.id, task.latestContractVersion)?.brief).toBe(task.body);
    await dispatcher().drain();
    const run = new TaskRunRepository().getActiveRoot(task.id)!;
    const chat = createConversation({ agentId: 'analyst' }, '/tmp');
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, runId: run.id, conversationId: chat.key, agentId: 'analyst' });
    const tool = createTaskCollaborationTool({ getCurrentConversationId: () => chat.key, getCurrentAgentId: () => 'analyst' });
    let read = ''; let offset = 0;
    do {
      const page = JSON.parse((await tool.execute('brief', { command: 'get', section: 'brief', offset })).content[0].text);
      expect(page.text.length).toBeLessThanOrEqual(4000); read += page.text; offset = page.nextOffset ?? 0;
    } while (offset);
    expect(read).toBe(body);
    expect(savedExecutionRequirements(task.id)?.requirements.requiredTools).toContain('task_collaboration');
  });

  it('blocks an explicitly requested executor lacking a background-derived operation and recovers on the same Task', async () => {
    const task = submit('capability');
    const planner = { plan: vi.fn(async () => ({ ...defineTaskContract('Analyze sales'), requiredCapabilities: ['execute_code' as const], acceptanceCriteria: ['Totals verified'] })) };
    let ready = false;
    const executionContext = () => ({ ...context(), getAgentToolAvailability: (id: string, tool: string) => ({ condition: `tool:${tool}`,
      state: tool === 'exec_command' && !ready ? 'blocked' as const : 'verified' as const, reasonCode: 'registered' }) });
    await new TaskAllocationDispatcher({ context: executionContext, decide, planner, wake: vi.fn() }).drain();
    expect(new TaskAllocationRepository().summary(task.id)).toMatchObject({ status: 'blocked', reasonCode: 'no_eligible_candidate' });
    expect(new TaskRunRepository().getActiveRoot(task.id)).toBeUndefined();
    ready = true;
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId, getCurrentAgentId: () => personalAgentId('local-owner') });
    await tool.execute('retry', { command: 'retry_allocation', taskId: task.id });
    await new TaskAllocationDispatcher({ context: executionContext, decide, planner, wake: vi.fn() }).drain();
    expect(new TaskAllocationRepository().summary(task.id)?.status).toBe('assigned');
    ready = false;
    expect(() => assertTaskExecutorReady(task.id, conversationId, 'analyst', executionContext())).toThrow('capability changed');
    const runAgent = vi.fn();
    const runner = new TaskRunDispatcher({ workerId: 'recheck', ensureSession: async () => 'unused', runAgent,
      validateExecutor: () => assertTaskExecutorReady(task.id, conversationId, 'analyst', executionContext()) });
    await runner.drain(); runner.stop();
    expect(runAgent).not.toHaveBeenCalled();
    expect(new TaskRepository().list()).toHaveLength(1);
  });

  it('accepts a verified equivalent reader while rejecting policy-denied operations', () => {
    const needs = [{ capability: 'read_input' as const, source: 'structured_input' as const, reason: 'CSV input' }];
    const ctx = { ...context(), getAgentToolAvailability: (_id: string, tool: string) => ({ condition: `tool:${tool}`,
      state: tool === 'read_media' ? 'verified' as const : 'blocked' as const, reasonCode: 'registered' }) };
    expect(assessTaskExecutor('analyst', requirements, needs, ctx).checks).toContainEqual(expect.objectContaining({ condition: 'capability:read_input', state: 'verified' }));
    const agent = catalog.get('analyst')!;
    catalog.update(agent.id, agent.revision, { id: agent.id, specialistProfile: agent.specialistProfile, tools: { read_media: { mode: 'deny' } } });
    expect(assessTaskExecutor('analyst', requirements, needs, ctx).checks).toContainEqual(expect.objectContaining({ condition: 'capability:read_input', state: 'blocked' }));
  });
  it('submits from the personal tool without discovery or model calls and deduplicates retries', async () => {
    const probe = vi.fn();
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn(), getAgentSkillAvailability: probe, getAgentToolAvailability: probe });
    const input = { command: 'submit' as const, objective: 'Analyze sales', description: 'Read media://inbound/sales.csv',
      requirements, idempotencyKey: 'fast-submit' };
    const first = await tool.execute('submit', input);
    expect(JSON.parse((first.content[0] as { text: string }).text.split('\nOpen in xopc:')[0]!.split('\nxopc-product-delivery:')[0]!)).toMatchObject({ ok: true, operationalState: 'allocating', allocation: { status: 'pending' } });
    await tool.execute('retry', input);
    expect(new TaskRepository().list()).toHaveLength(1);
    expect(new TaskRunRepository().listByTask(new TaskRepository().list()[0]!.id)).toHaveLength(0);
    expect(probe).not.toHaveBeenCalled();
  });

  it('rejects incomplete model commands before execution', () => {
    const validate = new Ajv({ strict: false }).compile(createPersonalTaskTool({}).parameters);
    expect(validate({ command: 'submit', objective: 'Analyze' })).toBe(false);
    expect(validate({ command: 'submit', objective: 'Analyze', description: 'Use uploaded CSV' })).toBe(true);
    expect(validate({ command: 'answer', taskId: 'task', instruction: 'yes' })).toBe(false);
    expect(validate({ command: 'cancel', taskId: 'task' })).toBe(true);
  });

  it('reserves requestedAgentId in the model-facing contract for an explicit user choice', () => {
    const tool = createPersonalTaskTool({});
    expect(tool.description).toContain('requirements.requestedAgentId only when the user explicitly names the specialist');
    expect(tool.parameters.properties.requirements.properties.requestedAgentId.description).toContain('the user explicitly named');
  });

  it('cancels through the personal tool during router selection without starting an executor', async () => {
    addSecondAnalyst();
    const task = submit();
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    await new TaskAllocationDispatcher({ context, wake: vi.fn(), decide: async () => {
      const result = await tool.execute('cancel-during-selection', { command: 'cancel', taskId: task.id });
      expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({ status: 'cancelled', executionStopConfirmed: true });
      return { kind: 'select', agentId: 'analyst', reason: 'fit' };
    } }).drain();
    expect(new TaskRepository().require(task.id)).toMatchObject({ phase: 'closed', resolution: 'cancelled' });
    expect(new TaskAllocationRepository().summary(task.id)?.status).toBe('cancelled');
    expect(new TaskRunRepository().listByTask(task.id)).toHaveLength(0);
    await tool.execute('cancel-retry', { command: 'cancel', taskId: task.id });
    await expect(tool.execute('foreign', { command: 'cancel', taskId: 'foreign' })).rejects.toThrow('belong');
  });

  it('aborts an active embedded executor and reports conservative stop confirmation', async () => {
    const task = submit();
    await dispatcher().drain();
    const runs = new TaskRunRepository();
    const run = runs.getActiveRoot(task.id)!;
    const chat = createConversation({ agentId: 'analyst' }, '/tmp');
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, runId: run.id, agentId: 'analyst', conversationId: chat.key });
    getSqliteDatabase().prepare("UPDATE task_runs SET status = 'running', conversation_id = ? WHERE run_id = ?").run(chat.key, run.id);
    insertSessionInput({ id: crypto.randomUUID(), conversationId: chat.key, clientMessageId: 'active-task-worker', taskRunId: run.id,
      requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: 'Execute the assigned task', origin: { type: 'system', source: 'task' } });
    claimNextSessionInput(chat.key, 'embedded-worker');
    const lease = acquireEmbeddedRunLease({ conversationId: chat.key, transcriptId: 'test', runId: 'embedded-worker' });
    const abort = vi.fn(async () => {});
    await lease.attach({} as never, abort);
    try {
      const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId, getCurrentAgentId: () => personalAgentId('local-owner') });
      const result = await tool.execute('stop-worker', { command: 'cancel', taskId: task.id });
      expect(abort).toHaveBeenCalledOnce();
      expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({ executionStopConfirmed: false });
      expect(runs.require(run.id).status).toBe('cancelled');
      const retry = await tool.execute('stop-worker-retry', { command: 'cancel', taskId: task.id });
      expect(JSON.parse((retry.content[0] as { text: string }).text).executionStopConfirmed).toBe(false);
    } finally { lease.release(); }
  });

  it('uses a separate router inheriting the global model and excludes it from specialists', () => {
    const router = resolveEffectiveAgentConfig({ agent: catalog.snapshot().agents.find(agent => agent.id === 'task-router')!, defaults: catalog.getSettings().defaults }).config;
    expect(router.models).toEqual(catalog.getSettings().defaults.models);
    expect(matchSpecialists(requirements, context()).candidates.map(candidate => candidate.id)).not.toContain('task-router');
  });

  it('atomically assigns one executor and creates one run despite concurrent dispatchers', async () => {
    const task = submit();
    await Promise.all([dispatcher().drain(), dispatcher().drain()]);
    expect(new TaskRepository().require(task.id)).toMatchObject({ delegateAgentId: 'analyst', phase: 'active' });
    expect(new TaskAllocationRepository().summary(task.id)).toMatchObject({ status: 'assigned', selectedAgentId: 'analyst' });
    expect(new TaskRunRepository().listByTask(task.id)).toHaveLength(1);
    expect(new AgentSelectionRepository().list(conversationId, { taskId: task.id })).toHaveLength(1);
    await dispatcher().drain();
    expect(new TaskRunRepository().listByTask(task.id)).toHaveLength(1);
  });

  it('returns current assignment when a submitted personal tool call is retried', async () => {
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    const input = { command: 'submit' as const, objective: 'Analyze sales', description: 'Inspect sales.csv', requirements, idempotencyKey: 'assigned-retry' };
    await tool.execute('submit', input);
    await dispatcher().drain();
    const retry = await tool.execute('retry', input);
    expect((retry.content[0] as { text: string }).text).toContain('"status": "assigned"');
    expect(new TaskRepository().list()).toHaveLength(1);
  });

  it('cannot start an unallocated task through an ordinary command', () => {
    const task = submit();
    expect(new TaskApplicationService().execute({ taskId: task.id, expectedVersion: task.version, idempotencyKey: 'bypass',
      command: { type: 'start', executor: { kind: 'agent', agentId: 'general' } } }).ok).toBe(false);
  });

  it('ignores a router result when the user cancels during selection', async () => {
    addSecondAnalyst();
    const task = submit();
    const worker = new TaskAllocationDispatcher({ context, wake: vi.fn(), decide: async () => {
      new TaskApplicationService().execute({ taskId: task.id, expectedVersion: task.version, idempotencyKey: 'cancel',
        command: { type: 'close', resolution: 'cancelled' } });
      return { kind: 'select', agentId: 'analyst', reason: 'fit' };
    } });
    await worker.drain();
    expect(new TaskRunRepository().listByTask(task.id)).toHaveLength(0);
    expect(new TaskAllocationRepository().summary(task.id)?.status).toBe('cancelled');
  });

  it('recovers an expired allocation lease and rejects the old lease token', async () => {
    const task = submit();
    const repository = new TaskAllocationRepository();
    const old = repository.claim()!;
    getSqliteDatabase().prepare('UPDATE task_allocations SET lease_expires_at = 0 WHERE task_id = ?').run(task.id);
    await dispatcher().drain();
    expect(repository.owns(old)).toBe(false);
    expect(repository.summary(task.id)?.status).toBe('assigned');
    expect(new TaskRunRepository().listByTask(task.id)).toHaveLength(1);
  });

  it('does not replace a user-specified unavailable executor', async () => {
    const input = TaskCreateRequestSchema.parse({ idempotencyKey: 'specified', title: 'Analyze', originConversationId: conversationId,
      contract: { ...defineTaskContract('Analyze'), acceptancePolicy: 'manual', outputDestinations: [] },
      activation: { mode: 'allocate', requirements: { ...requirements, requestedAgentId: 'missing' } } });
    const result = new TaskApplicationService().create(input);
    if (!result.ok) throw new Error('Expected task');
    await dispatcher().drain();
    expect(new TaskAllocationRepository().summary(result.model.task.id)).toMatchObject({ status: 'blocked', reasonCode: 'no_eligible_candidate' });
    expect(new TaskRunRepository().listByTask(result.model.task.id)).toHaveLength(0);
    const history = await new SessionStore(stateDirectory).getMessagePage(conversationId);
    expect(JSON.stringify(history)).toContain('Task allocation needs attention:');
  });

  it('resolves an explicitly requested display name in the background', async () => {
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    const input = { command: 'submit' as const, objective: 'Analyze', description: 'Check the numbers',
      requirements: { requestedAgentId: 'Data Analyst' } };
    expect(new Ajv({ strict: false }).compile(tool.parameters)(input)).toBe(true);
    await tool.execute('named', input);
    const [task] = new TaskRepository().list();
    if (!task) throw new Error('Expected task');
    const router = vi.fn();
    await new TaskAllocationDispatcher({ context, decide: router, wake: vi.fn() }).drain();
    expect(new TaskAllocationRepository().summary(task.id)).toMatchObject({ status: 'assigned', selectedAgentId: 'analyst' });
    expect(savedExecutionRequirements(task.id)?.requirements).toMatchObject({ summary: 'Analyze', requestedAgentId: 'analyst' });
    expect(() => assertTaskExecutorReady(task.id, conversationId, 'analyst', context())).not.toThrow();
    expect(router).not.toHaveBeenCalled();
  });

  it('assigns a unique eligible specialty without treating it as a user selection', async () => {
    const task = submit('unique-specialty');
    const router = vi.fn();
    await new TaskAllocationDispatcher({ context, decide: router, wake: vi.fn() }).drain();
    expect(router).not.toHaveBeenCalled();
    expect(new TaskAllocationRepository().summary(task.id)).toMatchObject({ status: 'assigned', selectedAgentId: 'analyst' });
    expect(savedExecutionRequirements(task.id)?.requirements.requestedAgentId).toBeUndefined();
    expect(getSqliteDatabase().prepare('SELECT selection_source, reason_source FROM agent_selection_records WHERE task_id = ?').get(task.id))
      .toMatchObject({ selection_source: 'match', reason_source: 'system' });
  });

  it('asks the model router when a second eligible specialist matches the same requirements', async () => {
    addSecondAnalyst();
    const task = submit('ambiguous-specialty');
    const router = vi.fn(async () => ({ kind: 'select' as const, agentId: 'second-analyst', reason: 'Also qualified' }));
    await new TaskAllocationDispatcher({ context, decide: router, wake: vi.fn() }).drain();
    expect(router).toHaveBeenCalledOnce();
    expect(new TaskAllocationRepository().summary(task.id)).toMatchObject({ status: 'assigned', selectedAgentId: 'second-analyst' });
  });

  it('retries allocation on the same Task after answering the router question', async () => {
    addSecondAnalyst();
    const task = submit();
    await new TaskAllocationDispatcher({ context, wake: vi.fn(), decide: async () => ({ kind: 'needs_input', question: 'Which period?' }) }).drain();
    const question = new TaskCollaborationRepository().recent(task.id, undefined, 10).find(entry => entry.kind === 'question')!;
    const tool = createPersonalTaskTool({ getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    await tool.execute('answer-period', { command: 'answer', taskId: task.id, questionId: question.id, instruction: 'January through March' });
    expect(new TaskAllocationRepository().summary(task.id)?.status).toBe('pending');
    await dispatcher().drain();
    expect(new TaskAllocationRepository().summary(task.id)?.status).toBe('assigned');
    expect(new TaskRepository().list()).toHaveLength(1);
    expect(new TaskCollaborationRepository().recent(task.id, undefined, 10).some(entry => entry.body === 'January through March')).toBe(true);
  });

  it.each(['new', 'legacy', 'failed legacy'] as const)('opens the task conversation (%s)', async scenario => {
    addSecondAnalyst();
    const directory = mkdtempSync(join(tmpdir(), 'xopc-allocation-http-'));
    const store = new SessionStore(directory);
    const token = 'allocation-http-test-token';
    const config = ConfigSchema.parse({ gateway: { auth: { mode: 'token', token } } });
    const service = {
      config,
      currentConfig: config,
      getResolvedAuth: () => ({ mode: 'token', token }), getAuthToken: () => token,
      isGatewayReady: () => true, getExtensionLoader: () => null,
      dispatchTaskEvents: vi.fn(), dispatchTaskRuns: vi.fn(),
      sessionIndexInstance: store,
      sessions: { getMessagePage: store.getMessagePage.bind(store), getSession: store.get.bind(store) },
      ensureTaskConversation: GatewayService.prototype.ensureTaskConversation,
      retryTask: (input: Parameters<typeof retryTask>[0]) => retryTask(input, {
        connectionRecovery: { act: vi.fn(), snapshot: vi.fn() }, wake: vi.fn(),
      }),
    } as unknown as GatewayService;
    const app = createHonoApp({ service });
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    try {
      if (!server.listening) await once(server, 'listening');
      const port = (server.address() as { port: number }).port;
      const base = `http://127.0.0.1:${port}`;
      const headers = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      expect((await fetch(`${base}/api/tasks`, { method: 'POST', body: '{}' })).status).toBe(401);
      const response = await fetch(`${base}/api/tasks`, { method: 'POST', headers,
        body: JSON.stringify({ idempotencyKey: 'http-submit', title: 'Analyze sales', originConversationId: conversationId,
          contract: { ...defineTaskContract('Analyze sales'), acceptancePolicy: 'manual', outputDestinations: [] },
          activation: { mode: 'allocate', requirements } }) });
      expect(response.status).toBe(202);
      const accepted = await response.json();
      expect(accepted).toMatchObject({ operationalState: 'allocating', allocation: { status: 'pending' } });
      const taskId = accepted.task.id as string;
      const conversationUrl = `${base}/api/tasks/${taskId}/conversation`;
      const conversations = new TaskConversationRepository();
      const early = await fetch(conversationUrl, { method: 'POST', headers });
      expect(early.status).toBe(409);
      expect(await early.json()).toMatchObject({ error: 'Task executor has not been assigned' });
      expect(conversations.getActiveSession(taskId)).toBeUndefined();

      const oldConversation = scenario !== 'new' ? createConversation({ agentId: 'main' }, directory).key : undefined;
      if (oldConversation) {
        conversations.activateExecutionSession({ taskId, conversationId: oldConversation, agentId: 'main' });
      }
      await dispatcher().drain();
      const detail = await (await fetch(`${base}/api/tasks/${taskId}`, { headers })).json();
      expect(detail).toMatchObject({ allocation: { status: 'assigned', selectedAgentId: 'analyst' }, operationalState: 'queued' });
      const history = await (await fetch(`${base}/api/sessions/${conversationId}/history?view=compact`, { headers })).json();
      expect(JSON.stringify(history)).not.toContain('Sales expertise');
      expect(JSON.stringify(history)).not.toContain('Task submitted;');
      expect(detail.allocation.selectionReason).toBe('Sales expertise and verified tools');

      const runs = new TaskRunRepository();
      let run = runs.getActiveRoot(taskId)!;
      if (scenario === 'failed legacy') {
        const failed = new TaskApplicationService().completeRun({
          runId: run.id, expectedRunVersion: run.version, terminalCode: 'dispatch_failed',
          terminalMessage: 'Task executor differs from the active conversation',
          receipt: {
            status: 'failed', summary: 'TaskRun dispatch failed', changes: [], evidence: [],
            verification: { status: 'unverified', checks: [] }, remainingWork: [], needsUser: false,
            failure: { code: 'dispatch_failed', phase: 'dispatch' },
          },
        });
        expect(failed.ok).toBe(true);
        const existing = await fetch(conversationUrl, { method: 'POST', headers });
        expect(existing.status).toBe(200);
        expect(await existing.json()).toMatchObject({ agentId: 'main', conversationId: oldConversation, created: false });
        expect(conversations.getActiveSession(taskId)?.conversationId).toBe(oldConversation);
        const retried = await fetch(`${base}/api/tasks/${taskId}/retry`, { method: 'POST', headers,
          body: JSON.stringify({ idempotencyKey: 'retry-legacy-dispatch', expectedRunId: run.id }) });
        expect(retried.status).toBe(200);
        expect(await retried.json()).toMatchObject({ status: 'queued' });
        expect(runs.getActiveRoot(taskId)).toMatchObject({ retryOfRunId: run.id, executorRef: { agentId: 'analyst' } });
        run = runs.getActiveRoot(taskId)!;
      }
      // Opening the conversation before the dispatcher claims the run must use the same binding.
      const preopened = await fetch(conversationUrl, { method: 'POST', headers });
      expect(preopened.status).toBe(200);
      const selected = await preopened.json();
      expect(selected).toMatchObject({ agentId: 'analyst', created: true });
      const runAgent = vi.fn(async () => {});
      await new TaskRunDispatcher({ workerId: 'http-allocation-test', maxConcurrency: 1, runAgent,
        ensureSession: async (id, runId, agentId) =>
          (await service.ensureTaskConversation(id, { runId, requestedAgentId: agentId })).conversationId,
      }).drain();
      const active = conversations.getActiveSession(taskId);
      expect(active).toMatchObject({ agentId: 'analyst', runId: run.id });
      expect(active?.conversationId).toBe(selected.conversationId);
      expect(runAgent).toHaveBeenCalledExactlyOnceWith(run.id, active?.conversationId, expect.any(String));
      if (oldConversation) {
        expect(conversations.listSessions(taskId)).toContainEqual(expect.objectContaining({
          conversationId: oldConversation, agentId: 'main', status: 'superseded',
        }));
      }
      const opened = await fetch(conversationUrl, { method: 'POST', headers });
      expect(opened.status).toBe(200);
      expect(await opened.json()).toMatchObject({ agentId: 'analyst', conversationId: active?.conversationId, created: false });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('reads a complete long question, answers it, resumes and confirms changes on the same execution', async () => {
    const task = submit();
    await dispatcher().drain();
    const run = new TaskRunRepository().getActiveRoot(task.id)!;
    const worker = createConversation({ agentId: 'analyst' }, '/tmp');
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, runId: run.id,
      agentId: 'analyst', conversationId: worker.key });
    TaskRunCoordinator.start({ runId: run.id, fallbackObjective: task.title, context: {
      runId: run.id, conversationId: worker.key, taskId: task.id,
      channel: 'webchat', origin: 'task', triggerKind: 'system' } });
    const personal = createPersonalTaskTool({ getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => personalAgentId('local-owner'), dispatchTaskRuns: vi.fn() });
    const executor = createXopcUseTool({ getCurrentConversationId: () => worker.key,
      getCurrentAgentId: () => 'analyst', dispatchTaskRuns: vi.fn() });
    const fullQuestion = 'Important context. '.repeat(300) + 'Exact question at the end?';
    await executor.execute('question', { mode: 'task', command: 'collaboration_post', args: {
      taskId: task.id, kind: 'question', body: fullQuestion, idempotencyKey: 'long-question' } });
    const board = new TaskCollaborationRepository();
    const question = board.latest(task.id)!;
    const read = JSON.parse((await personal.execute('get', { command: 'get', taskId: task.id })).content[0].text);
    expect(read.attention).toContainEqual(expect.objectContaining({ kind: 'input_required' }));
    expect(read.waits[0].condition.collaborationEntryId).toBe(question.id);
    expect(read.waits[0].reason).toBe(fullQuestion);
    expect(read.runs[0].id).toBe(run.id);
    expect(read.conversation).toBeDefined();
    const first = JSON.parse((await personal.execute('entry', { command: 'entry', taskId: task.id, entryId: question.id })).content[0].text);
    const second = JSON.parse((await personal.execute('entry-next', { command: 'entry', taskId: task.id,
      entryId: question.id, bodyOffset: first.nextBodyOffset })).content[0].text);
    expect(first.entry.body + second.entry.body).toBe(fullQuestion);
    const answerInput = { command: 'answer' as const, taskId: task.id, questionId: question.id,
      instruction: 'Use the supplied currency CNY', idempotencyKey: 'answer-key' };
    await personal.execute('answer', answerInput);
    await personal.execute('answer-replay', answerInput);
    expect(board.coordination(task.id).filter(entry => entry.kind === 'answer')).toHaveLength(1);
    const answer = board.latest(task.id)!;
    await new TaskCollaborationDelivery().drain(vi.fn(async () => true));
    expect(new TaskRunRepository().listActiveWaits(task.id)).toEqual([]);
    expect(board.get(answer.id)?.deliveryStatus).toBe('delivered');
    const directive = buildTaskExecutionDirective(worker.key);
    expect(directive).toContain(answer.id);
    expect(directive).toContain(answer.body);
    expect(directive).toContain('ack');
    const ackArgs = { taskId: task.id, kind: 'ack', causationId: answer.id,
      body: 'Use CNY in the result', idempotencyKey: 'ack-key' };
    await executor.execute('ack', { mode: 'task', command: 'collaboration_post', args: ackArgs });
    await executor.execute('ack-replay', { mode: 'task', command: 'collaboration_post', args: ackArgs });
    expect(board.get(answer.id)?.deliveryStatus).toBe('confirmed');
    expect(board.coordination(task.id).filter(entry => entry.kind === 'ack')).toHaveLength(1);
    expect(board.pendingMainUpdates().some(item => item.entry.kind === 'ack')).toBe(true);
    await personal.execute('instruct', { command: 'instruct', taskId: task.id,
      instruction: 'Double all displayed amounts', idempotencyKey: 'new-direction' });
    const instruction = board.latest(task.id)!;
    const submitDelivery = vi.fn(async () => true);
    await new TaskCollaborationDelivery().drain(submitDelivery);
    expect(submitDelivery).toHaveBeenCalledWith(expect.objectContaining({ conversationId: worker.key, delivery: 'steer' }));
    for (let index = 0; index < 25; index++) board.append({ taskId: task.id, kind: 'progress',
      authorKind: 'worker_agent', authorId: 'analyst', body: `Step ${index}`, idempotencyKey: `progress-${index}` });
    expect(buildTaskExecutionDirective(worker.key)).toContain(instruction.id);
    expect(buildTaskExecutionDirective(worker.key)).toContain(instruction.body);
    await executor.execute('ack-instruction', { mode: 'task', command: 'collaboration_post', args: {
      taskId: task.id, kind: 'ack', causationId: instruction.id, body: 'Will double the amounts', idempotencyKey: 'instruction-ack' } });
    expect(board.get(instruction.id)?.deliveryStatus).toBe('confirmed');
    for (let index = 0; index < 15; index++) board.append({ taskId: task.id, kind: 'progress',
      authorKind: 'worker_agent', authorId: 'analyst', body: `Later step ${index}`, idempotencyKey: `later-${index}` });
    expect(buildTaskExecutionDirective(worker.key)).toContain(instruction.body);
    expect(buildTaskExecutionDirective(worker.key)).toContain(answer.body);
    const page = JSON.parse((await personal.execute('board-page', { command: 'collaboration', taskId: task.id, limit: 2 })).content[0].text);
    const next = JSON.parse((await personal.execute('board-next', { command: 'collaboration', taskId: task.id,
      limit: 2, afterSequence: page.nextAfterSequence })).content[0].text);
    expect(next.items[0].sequence).toBeGreaterThan(page.items.at(-1).sequence);
    const unrelated = new TaskRepository().create({ title: 'Other', objective: 'Other' });
    await expect(personal.execute('cross-task', { command: 'entry', taskId: task.id,
      entryId: board.append({ taskId: unrelated.id, authorKind: 'system', authorId: 'test', kind: 'question',
        body: 'Private question', idempotencyKey: 'private' }).id })).rejects.toThrow(/does not belong/);
    expect(new TaskRunRepository().listByTask(task.id)).toHaveLength(1);
    expect(new TaskRunRepository().listByTask(task.id)[0].id).toBe(run.id);
  });

  it('runs the assigned specialist and persists assignment and terminal result to the origin', async () => {
    const task = submit();
    await dispatcher().drain();
    const run = new TaskRunRepository().getActiveRoot(task.id)!;
    const runner = new TaskRunDispatcher({ workerId: 'test', maxConcurrency: 1,
      ensureSession: async (taskId, runId, agentId) => {
        expect(agentId).toBe('analyst');
        const worker = createConversation({ agentId }, '/tmp');
        new TaskConversationRepository().activateExecutionSession({ taskId, runId, agentId: agentId!, conversationId: worker.key });
        return worker.key;
      },
      runAgent: async (runId, workerConversationId, message) => {
        expect(message).toContain('sales.csv');
        const coordinator = TaskRunCoordinator.start({ runId, fallbackObjective: 'Analyze sales', context: {
          runId, conversationId: workerConversationId, taskId: task.id,
          channel: 'webchat', origin: 'task', triggerKind: 'system' } })!;
        coordinator.captureOutcome({ version: 1, outcomeId: `outcome:${runId}`, runId, turnId: runId,
          status: 'succeeded', summary: 'Monthly totals verified', evidence: [], deliverables: [], createdAt: new Date().toISOString() });
        const active = new TaskRunRepository().require(runId);
        new TaskApplicationService().completeRun({ runId, expectedRunVersion: active.version,
          resultText: 'Monthly totals verified', receipt: { status: 'succeeded', summary: 'Monthly totals verified',
            changes: [], evidence: [], verification: { status: 'passed', checks: [] }, remainingWork: [],
            needsUser: false, completionVerdict: 'achieved' } });
      },
    });
    await runner.drain();
    runner.stop();
    expect(new TaskRunRepository().require(run.id).status).toBe('succeeded');
    const notify = vi.fn();
    await new TaskResultDeliveryService().drain(notify);
    expect(notify).toHaveBeenCalledWith(conversationId, expect.any(String));
    const transcript = getSqliteDatabase().prepare('SELECT e.* FROM transcript_entries e JOIN transcripts t ON t.transcript_id = e.transcript_id WHERE t.conversation_id = ?').all(conversationId);
    expect(JSON.stringify(transcript)).toContain('analyst');
    expect(JSON.stringify(transcript)).toContain('started by Data Analyst');
    expect(JSON.stringify(transcript)).not.toContain('started by undefined');
    expect(getSqliteDatabase().prepare('SELECT reply_status FROM task_result_deliveries WHERE task_run_id = ?').get(run.id)).toMatchObject({ reply_status: 'pending' });
    const board = new TaskCollaborationRepository();
    const instruction = board.append({ taskId: task.id, authorKind: 'main_agent', authorId: personalAgentId('local-owner'),
      kind: 'instruction', body: 'New direction persists beyond recent chat', idempotencyKey: 'final-direction', deliverToWorker: true });
    await new PersonalReplyComposer(async packet => {
      const context = JSON.parse(buildPersonalReplyPrompt(packet).split('\n\n').at(-1)!);
      expect(context.collaboration).toContainEqual(expect.objectContaining({ id: instruction.id, body: instruction.body, deliveryStatus: 'pending' }));
      expect(context.task.receipt.verification).toBe('passed');
      expect(context.task.receipt.verdict).toBe('achieved');
      expect(context.task.phase).toBeDefined();
      return 'Monthly totals verified by analyst.';
    }).drain(vi.fn());
    const delivered = getSqliteDatabase().prepare(`SELECT e.payload_json FROM transcript_entries e
      JOIN transcripts t ON t.transcript_id = e.transcript_id WHERE t.conversation_id = ?`).all(conversationId);
    expect(JSON.stringify(delivered)).not.toContain('Monthly totals verified by analyst.');
    expect(getSqliteDatabase().prepare('SELECT reply_status FROM task_result_deliveries WHERE task_run_id = ?').get(run.id)).toMatchObject({ reply_status: 'stale' });
  });
});
