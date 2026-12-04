import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestDatabase } from '../../../test/sqlite-fixture.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { ConfigSchema } from '../../config/schema.js';
import { createHonoApp } from '../../gateway/hono/app.js';
import type { GatewayService } from '../../gateway/service.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { resetSessionRecord } from '../../storage/sqlite/session-repository.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../storage/sqlite/transaction.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import * as modelCall from '../../providers/model-call.js';
import * as providers from '../../providers/index.js';
import { TaskMainUpdateDecisionService } from '../../tasks/task-main-update-decision-service.js';
import { TaskAllocationRepository } from '../../tasks/task-allocation-repository.js';
import { TaskCollaborationRepository } from '../../tasks/task-collaboration-repository.js';
import { TaskMainUpdateDelivery } from '../../tasks/task-main-update-delivery.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { allowsAssistantTaskNotification } from '../notifications.js';
import { assistantAgentId, assistantConversationId } from '../repository.js';
import { markAssistantRead, assistantUnreadSnapshot } from '../unread.js';

const conversationId = assistantConversationId('local-owner');
let directory: string;
function reply(text = 'Done') {
  return appendTranscriptEntry(conversationId, { role: 'assistant', content: [{ type: 'text', text }],
    api: 'openai-responses', provider: 'openai', model: 'test', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
      totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: Date.now() });
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'personal-unread-'));
  resetXopcDatabaseSingletonForTest();
  seedTestDatabase(join(directory, 'xopc.db'));
  openXopcDatabase({ path: join(directory, 'xopc.db') });
  const catalog = new AgentCatalogRepository();
  catalog.ensureInitialized();
  catalog.create({ id: assistantAgentId('local-owner'), profile: { name: 'Joyce' } }, { ready: true });
  createConversation({ agentId: assistantAgentId('local-owner'), customData: { assistant: true } }, '', conversationId);
});
afterEach(() => {
  vi.restoreAllMocks();
  closeXopcDatabase();
  resetXopcDatabaseSingletonForTest();
  rmSync(directory, { recursive: true, force: true });
});

describe('Personal AI unread replies', () => {
  it.each(['queued', 'running', 'failed', 'waiting', 'no_run'] as const)(
    'handles an old allocation failure with current execution state %s', async status => {
      const task = new TaskRepository().create({ title: 'Shanghai weather', objective: 'Look up tomorrow’s weather' });
      const db = getSqliteDatabase();
      db.prepare('INSERT INTO task_origin_links (task_id, conversation_id, created_at) VALUES (?, ?, ?)')
        .run(task.id, conversationId, Date.now());
      runSqliteWriteTransaction(() => new TaskAllocationRepository().create(task.id, conversationId, task.version,
        { version: 1, summary: 'Look up weather' }));
      const board = new TaskCollaborationRepository();
      const failure = board.append({ taskId: task.id, authorKind: 'system', authorId: 'task-allocator',
        kind: 'failure', body: 'Temporary allocation failure', idempotencyKey: 'allocation-failure' });
      db.prepare("UPDATE task_allocations SET status = 'assigned', updated_at = ? WHERE task_id = ?")
        .run(Date.now(), task.id);
      if (status !== 'no_run') {
        const run = new TaskRunRepository().create({ taskId: task.id, executorKind: 'agent',
          executorRef: { agentId: 'worker' }, trigger: { kind: 'test' }, correlationId: 'recovery',
          idempotencyKey: 'recovery', contractVersion: 1 });
        db.prepare('UPDATE task_runs SET status = ? WHERE run_id = ?').run(status, run.id);
      }
      const submitAndConfirm = vi.fn(async () => true);
      await new TaskMainUpdateDelivery().drain({ isAvailable: () => true, decide: vi.fn(), submitAndConfirm });
      const recovered = status === 'queued' || status === 'running';
      expect(submitAndConfirm).toHaveBeenCalledTimes(recovered ? 0 : 1);
      expect(board.get(failure.id)?.body).toBe('Temporary allocation failure');
      expect(db.prepare('SELECT decision, status FROM task_main_update_deliveries WHERE entry_id = ?')
        .get(failure.id)).toMatchObject({ decision: recovered ? 'silent' : 'notify', status: 'delivered' });
      if (!recovered) expect(submitAndConfirm).toHaveBeenCalledWith(expect.objectContaining({
        content: expect.stringContaining('If recovery is confirmed and no user action or final failure remains, return NO_REPLY'),
      }));
    },
  );

  it('evaluates Personal progress deterministically without invoking an LLM', async () => {
    const task = new TaskRepository().create({ title: 'Shanghai weather', objective: 'Look up weather' });
    getSqliteDatabase().prepare('INSERT INTO task_origin_links (task_id, conversation_id, created_at) VALUES (?, ?, ?)')
      .run(task.id, conversationId, Date.now());
    const complete = vi.spyOn(modelCall, 'completeWithResolvedCredentials');
    const service = new TaskMainUpdateDecisionService();

    const routine = new TaskCollaborationRepository().append({ taskId: task.id,
      authorKind: 'worker_agent', authorId: 'worker', kind: 'progress',
      body: 'Query started.', idempotencyKey: 'progress-routine' });
    expect(await service.decide({ conversationId, entry: routine })).toMatchObject({ notify: false });

    const blocker = new TaskCollaborationRepository().append({ taskId: task.id,
      authorKind: 'worker_agent', authorId: 'worker', kind: 'question',
      body: 'Which district in Shanghai should I check?', idempotencyKey: 'progress-question' });
    expect(await service.decide({ conversationId, entry: blocker })).toMatchObject({ notify: true });
    expect(complete).not.toHaveBeenCalled();
  });

  it('counts replies rather than tool activity or artifact cards', () => {
    reply();
    appendTranscriptEntry(conversationId, { role: 'custom', customType: 'task_result_delivery', display: true,
      content: 'Artifact', details: { deliveryId: 'artifact' }, timestamp: Date.now() });
    appendTranscriptEntry(conversationId, { role: 'custom', customType: 'task_result_delivery', display: true,
      content: 'Result', details: { deliveryId: 'reply:result' }, timestamp: Date.now() });
    const tool = reply('Checking');
    getSqliteDatabase().prepare("UPDATE transcript_entries SET payload_json = json_set(payload_json, '$.stopReason', 'toolUse') WHERE entry_id = ?").run(tool.entry_id);
    expect(assistantUnreadSnapshot(conversationId)?.unreadCount).toBe(2);
  });

  it('suppresses delegated worker notifications while preserving user decisions and unrelated tasks', () => {
    const task = new TaskRepository().create({ title: 'Research', objective: 'Research' });
    const other = new TaskRepository().create({ title: 'Other', objective: 'Other' });
    getSqliteDatabase().prepare('INSERT INTO task_origin_links (task_id, conversation_id, created_at) VALUES (?, ?, ?)')
      .run(task.id, conversationId, Date.now());
    const worker = createConversation({ agentId: 'worker' }, directory);
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, conversationId: worker.key, agentId: 'worker' });
    expect(allowsAssistantTaskNotification({ type: 'chat.completed', target: { kind: 'chat', conversationId: worker.key } })).toBe(false);
    expect(allowsAssistantTaskNotification({ type: 'task.completed', target: { kind: 'task', taskId: task.id } })).toBe(false);
    expect(allowsAssistantTaskNotification({ type: 'task.failed', target: { kind: 'task', taskId: task.id } })).toBe(false);
    expect(allowsAssistantTaskNotification({ type: 'task.needs_input', target: { kind: 'task', taskId: task.id } })).toBe(true);
    expect(allowsAssistantTaskNotification({ type: 'task.completed', target: { kind: 'task', taskId: other.id } })).toBe(true);
    expect(allowsAssistantTaskNotification({ type: 'chat.completed', target: { kind: 'chat', conversationId, personal: true } })).toBe(true);
  });

  it('preserves new arrivals and refuses stale acknowledgements after reset', () => {
    reply();
    const first = assistantUnreadSnapshot(conversationId)!;
    reply();
    markAssistantRead(conversationId, first.transcriptId, first.lastSeq);
    expect(assistantUnreadSnapshot(conversationId)?.unreadCount).toBe(1);
    const second = assistantUnreadSnapshot(conversationId)!;
    markAssistantRead(conversationId, second.transcriptId, second.lastSeq);
    markAssistantRead(conversationId, first.transcriptId, first.lastSeq);
    expect(assistantUnreadSnapshot(conversationId)?.unreadCount).toBe(0);
    closeXopcDatabase();
    openXopcDatabase({ path: join(directory, 'xopc.db') });
    expect(assistantUnreadSnapshot(conversationId)?.unreadCount).toBe(0);
    resetSessionRecord(conversationId, directory);
    reply();
    markAssistantRead(conversationId, second.transcriptId, second.lastSeq);
    expect(assistantUnreadSnapshot(conversationId)?.unreadCount).toBe(1);
  });

  it('serves counts and read acknowledgements through authenticated lazy routes on a running Gateway', async () => {
    reply();
    const token = 'personal-unread-test';
    const emit = vi.fn();
    const app = createHonoApp({ service: {
      currentConfig: ConfigSchema.parse({ gateway: { auth: { mode: 'token', token } } }),
      getResolvedAuth: () => ({ mode: 'token', token }), getAuthToken: () => token,
      isGatewayReady: () => true, getExtensionLoader: () => null, emit,
    } as unknown as GatewayService });
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    try {
      const address = server.address() as { port: number };
      const base = `http://127.0.0.1:${address.port}/api/assistant`;
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      expect((await fetch(`${base}/unread`)).status).toBe(401);
      const snapshot = await (await fetch(`${base}/unread`, { headers })).json();
      expect(snapshot.payload.unreadCount).toBe(1);
      const read = await fetch(`${base}/read`, { headers, method: 'POST', body: JSON.stringify({
        transcriptId: snapshot.payload.transcriptId, lastSeq: snapshot.payload.lastSeq,
      }) });
      expect(read.status).toBe(200);
      expect((await read.json()).payload.unreadCount).toBe(0);
      expect(emit).toHaveBeenCalledWith('assistant.unread.updated', { conversationId });
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });
});
