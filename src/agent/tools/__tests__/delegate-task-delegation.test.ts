import { validateToolArguments } from '@earendil-works/pi-ai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { assistantAgentId } from '../../../assistant/repository.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { claimNextSessionInput, insertSessionInput } from '../../../storage/sqlite/session-input-repository.js';
import { closeXopcDatabase, getSqliteDatabase } from '../../../storage/sqlite/index.js';
import { TaskRunRepository } from '../../../tasks/task-run-repository.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskOriginRepository } from '../../../tasks/task-origin-repository.js';
import { TaskApplicationService } from '../../../tasks/task-application-service.js';
import { TaskCollaborationDelivery } from '../../../tasks/task-collaboration-delivery.js';
import { TaskCollaborationRepository } from '../../../tasks/task-collaboration-repository.js';
import { TaskConversationRepository } from '../../../tasks/task-conversation-repository.js';
import { buildDelegatedTaskDirective } from '../../../tasks/task-context-assembler.js';
import { createDelegateTaskTool } from '../delegate-task-tool.js';

vi.mock('../../../assistant/specialist-capabilities.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../assistant/specialist-capabilities.js')>(),
  getAvailableAssistantTools: () => ['read_file'],
  assistantModelAvailability: () => ({ available: true }),
}));

describe('Personal AI durable delegation', () => {
  afterEach(() => closeXopcDatabase());

  it('persists the requested agent, context, and files and queues execution once', async () => {
    const agentId = assistantAgentId('local-owner');
    initializeTestAgentCatalog({ agents: [{ id: agentId }, { id: 'researcher' }] });
    const conversation = createConversation({ agentId, customData: { assistant: true } }, '/tmp');
    const dispatchTaskRuns = vi.fn();
    const tool = createDelegateTaskTool({
      getCurrentConversationId: () => conversation.key,
      getCurrentAgentId: () => agentId,
      dispatchTaskRuns,
    });
    const input = {
      command: 'submit' as const,
      agentId: 'researcher',
      goal: 'Compare these reports',
      context: 'Read the complete /workspace/reports/full.pdf and cite the source.',
      files: ['reports/comparison.md'],
      idempotencyKey: 'explicit-research-request',
    };
    await tool.execute('submit', input);
    const tasks = new TaskRepository().list();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ delegateAgentId: 'researcher', status: 'running' });
    expect(tasks[0]!.body).toContain('/workspace/reports/full.pdf');
    expect(tasks[0]!.contract!.outputDestinations).toMatchObject([{ relativePath: 'reports/comparison.md' }]);
    expect(new TaskOriginRepository().owns(tasks[0]!.id, conversation.key)).toBe(true);
    expect(new TaskOriginRepository().list(conversation.key).items[0]).toMatchObject({ status: 'queued' });
    expect(dispatchTaskRuns).toHaveBeenCalled();

    await tool.execute('retry', input);
    expect(new TaskRepository().list()).toHaveLength(1);
    expect(new TaskRunRepository().listByTask(tasks[0]!.id)).toHaveLength(1);
  });

  it('submits idempotently and steers the running task via follow_up', async () => {
    const agentId = assistantAgentId('local-owner');
    initializeTestAgentCatalog({ agents: [{ id: agentId }, { id: 'researcher' }] });
    const conversation = createConversation({ agentId, customData: { assistant: true } }, '/tmp');
    const tool = createDelegateTaskTool({
      getCurrentConversationId: () => conversation.key,
      getCurrentAgentId: () => agentId,
      dispatchTaskRuns: vi.fn(),
    });
    const args = {
      command: 'submit' as const,
      goal: 'Compare the reports',
      context: 'Preserve 0.016667 and exact marker KEEP-原文.',
      idempotencyKey: 'compare-reports',
    };
    const first = await tool.execute('first', args);
    expect((first.content[0] as { text: string }).text).toContain('"ok": true');
    await tool.execute('retry', args);
    const tasks = new TaskRepository().list();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.body).toContain('KEEP-原文');

    const direction = await tool.execute('new-direction', {
      command: 'follow_up',
      taskId: tasks[0]!.id,
      instruction: 'Also retain the original units.',
    });
    expect((direction.content[0] as { text: string }).text).toContain('steered_running');
    expect(new TaskRepository().list()).toHaveLength(1);
  });

  it('finds an older task by query and adds a direction only to that task', async () => {
    const agentId = assistantAgentId('local-owner');
    initializeTestAgentCatalog({ agents: [{ id: agentId }, { id: 'researcher' }] });
    const createChat = () => createConversation({ agentId, customData: { assistant: true } }, '/tmp');
    const conversation = createChat();
    const toolFor = (conversationId: string) => createDelegateTaskTool({
      getCurrentConversationId: () => conversationId,
      getCurrentAgentId: () => agentId,
      dispatchTaskRuns: vi.fn(),
    });
    const tool = toolFor(conversation.key);
    const submit = (target: typeof tool, goal: string) => target.execute(goal, {
      command: 'submit',
      title: 'Budget report',
      goal,
      context: goal,
    });
    await submit(tool, '华东预算及原始单位');
    const east = new TaskOriginRepository().list(conversation.key).items[0]!.id;
    getSqliteDatabase().prepare('UPDATE tasks SET updated_at = 1 WHERE task_id = ?').run(east);
    for (let index = 0; index < 8; index += 1) await submit(tool, `华南预算 ${index}`);
    const other = toolFor(createChat().key);
    await submit(other, '华东预算及原始单位');

    const directive = buildDelegatedTaskDirective(conversation.key);
    expect(directive).toContain('Showing 8 of 9 tasks');
    expect(directive).not.toContain(east);
    const result = await tool.execute('find-east', { command: 'list', query: '华东预算' });
    expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
      total: 1,
      items: [{ id: east, title: 'Budget report', objective: '华东预算及原始单位' }],
    });
    await expect(other.execute('wrong-chat', { command: 'follow_up', taskId: east, instruction: 'Keep original units.' }))
      .rejects.toThrow('Task does not belong to this personal conversation');

    insertSessionInput({
      id: 'update-east-input',
      conversationId: conversation.key,
      clientMessageId: 'update-east',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: '给华东预算那份加一条要求，保留原始单位。',
      origin: { type: 'system', source: 'cli' },
    });
    claimNextSessionInput(conversation.key, 'update-east-run');
    await tool.execute('update-east', { command: 'follow_up', taskId: east, instruction: 'Keep original units.' });
    const board = new TaskCollaborationRepository();
    const tasks = new TaskOriginRepository().list(conversation.key).items;
    expect(tasks).toHaveLength(9);
    expect(tasks.flatMap(task => board.coordination(task.id))).toMatchObject([
      { taskId: east, kind: 'instruction', body: 'Keep original units.' },
    ]);
  });

  it('steers the active news task without creating a duplicate task', async () => {
    const agentId = assistantAgentId('local-owner');
    initializeTestAgentCatalog({ agents: [{ id: agentId }, { id: 'researcher' }] });
    const conversation = createConversation({ agentId, customData: { assistant: true } }, '/tmp');
    const tool = createDelegateTaskTool({
      getCurrentConversationId: () => conversation.key,
      getCurrentAgentId: () => agentId,
      dispatchTaskRuns: vi.fn(),
    });
    const tasks = new TaskOriginRepository();
    await tool.execute('old-task', { command: 'submit', goal: '整理预算报告', context: '列出经费。' });
    const [oldSummary] = tasks.list(conversation.key).items;
    const oldTask = new TaskRepository().require(oldSummary!.id);
    expect(new TaskApplicationService().execute({
      taskId: oldTask.id,
      expectedVersion: oldTask.version,
      idempotencyKey: 'cancel-old-task',
      command: { type: 'cancel' },
    }).ok).toBe(true);

    const goal = '调研最近有趣的新闻并用简体中文简要汇总';
    await tool.execute('news-task', { command: 'submit', agentId: 'researcher', goal, context: '附可靠来源和发布日期。' });
    const [{ id: taskId }] = tasks.list(conversation.key, 1).items;
    const run = new TaskRunRepository().getActiveRoot(taskId)!;
    const worker = createConversation({ agentId: 'researcher' }, '/tmp');
    new TaskConversationRepository().activateExecutionSession({ taskId, runId: run.id, agentId: 'researcher', conversationId: worker.key });

    insertSessionInput({
      id: 'news-follow-up',
      conversationId: conversation.key,
      clientMessageId: 'news-follow-up',
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: '先查科技和AI方面的有趣新闻就行',
      origin: { type: 'system', source: 'cli' },
    });
    claimNextSessionInput(conversation.key, 'news-follow-up-run');
    const instruction = '只查科技和 AI 方面的有趣新闻。';
    await tool.execute('focus-news', { command: 'follow_up', taskId, instruction });

    const delivery = vi.fn(async () => true);
    expect(await new TaskCollaborationDelivery().drain(delivery)).toBe(1);
    expect(delivery).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      conversationId: worker.key,
      delivery: 'steer',
      content: expect.stringContaining(instruction),
    }));
    expect(new TaskCollaborationRepository().coordination(oldTask.id)).toEqual([]);
    expect(tasks.list(conversation.key).total).toBe(2);
    expect(new TaskRunRepository().listByTask(taskId).map(taskRun => taskRun.id)).toEqual([run.id]);
  });

  it('advertises minimal command schema and rejects invalid or legacy arguments', () => {
    const tool = createDelegateTaskTool({});
    const check = (args: Record<string, unknown>) => validateToolArguments(tool, { id: 'schema', name: tool.name, arguments: args });
    expect(check({ command: 'submit', goal: 'Research Fly.io' })).toMatchObject({ command: 'submit', goal: 'Research Fly.io' });
    expect(check({ command: 'submit', goal: 'Research Fly.io', context: 'Focus on pricing', agentId: 'researcher', files: ['out.md'] }))
      .toMatchObject({ command: 'submit', goal: 'Research Fly.io', agentId: 'researcher' });
    expect(() => check({ goal: 'Analyze' })).toThrow('command');
    expect(() => check({ command: 'submit' })).toThrow('Validation failed');
    expect(() => check({ command: 'submit', goal: 'Analyze', useOriginalRequest: true })).toThrow('Validation failed');
    expect(() => check({ command: 'cancel', goal: 'Analyze' })).toThrow('Validation failed');
    expect(() => check({ command: 'not-a-command', goal: 'Analyze' })).toThrow('Validation failed');
    expect(tool.parameters.properties.command).toMatchObject({ type: 'string', enum: expect.arrayContaining(['submit', 'follow_up', 'get', 'list', 'cancel', 'read_result']) });
  });
});
