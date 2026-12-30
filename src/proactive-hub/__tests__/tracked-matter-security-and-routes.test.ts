import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { createFollowUpTool } from '../../agent/tools/follow-up-tool.js';
import { assistantAgentId, assistantConversationId } from '../../assistant/repository.js';
import { ConfigSchema } from '../../config/schema.js';
import { setGatewayPrincipal, type GatewayPrincipal } from '../../gateway/security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from '../../gateway/hono/routes/deps.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import { registerTaskReadCapabilities } from '../../tasks/capabilities/read.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import {
  createRecurringTask,
  createTaskTrigger,
  endRecurringTask,
  getRecurringTask,
} from '../recurring-task-repository.js';
import { registerProactivityRoutes } from '../../gateway/hono/routes/proactivity.js';

describe('Tracked security, policy boundaries, HTTP redaction/validation, and task isolation', () => {
  let stateDir: string;
  const ownerId = 'local-owner';
  let conversationId: string;
  const config = ConfigSchema.parse({});

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-matter-sec-'));
    process.env.XOPC_STATE_DIR = stateDir;
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase();
    conversationId = assistantConversationId(ownerId);
    const catalog = new AgentCatalogRepository();
    catalog.ensureInitialized();
    catalog.create({ id: assistantAgentId(ownerId), profile: { name: 'Ada' } }, { ready: true });
    createConversation({ agentId: assistantAgentId(ownerId), sourceChannel: 'webchat', customData: { assistant: true } }, '', conversationId);
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    delete process.env.XOPC_STATE_DIR;
    rmSync(stateDir, { recursive: true, force: true });
  });

  function buildRoutesApp(scopes: GatewayPrincipal['scopes']) {
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, {
        kind: 'owner',
        principalId: ownerId,
        scopes,
      });
      await next();
    });
    const deps = {
      strictRateLimitMiddleware: async (_c: unknown, next: () => Promise<void>) => { await next(); },
      service: {
        currentConfig: config,
        emit: () => {},
      },
    } as unknown as AuthenticatedRouteDeps;
    registerProactivityRoutes(app, deps, () => ownerId);
    return app;
  }

  it('enforces writePolicy, audience isolation, live-turn requirement, and matterStatus=resolved in follow_up tool', async () => {
    const now = Date.parse('2026-12-29T10:00:00+08:00');
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: 'Track release deploy for me',
      timestamp: now,
    });

    // 1) writePolicy === 'deny' blocks matter_create
    const denyConfig = ConfigSchema.parse({
      userContext: { userModel: { writePolicy: 'deny' } },
    });
    const denyTool = createFollowUpTool({ getConversationId: () => conversationId, getConfig: () => denyConfig });
    await expect(denyTool.execute('tc-deny', {
      command: 'matter_create',
      title: 'Blocked matter',
    })).rejects.toThrow(/unavailable/i);

    // 2) Normal live user turn creates tracked matter
    const tool = createFollowUpTool({ getConversationId: () => conversationId, getConfig: () => config });
    const createdRes = await tool.execute('tc-create', {
      command: 'matter_create',
      title: 'Release v2 rollout',
      goal: 'Monitor canary metrics',
      checkIntervalMinutes: 30,
    });
    const createdPayload = JSON.parse((createdRes.content[0] as { text: string }).text);
    const matterId = createdPayload.matter.taskId as string;
    expect(createdPayload.triggers).toHaveLength(1);

    // 3) Hidden undelegated task cannot be ended or reopened via follow_up tool
    const hidden = createRecurringTask({ ownerId, title: 'Secret discovered item', delegated: false, now });
    await expect(tool.execute('tc-end-hidden', {
      command: 'matter_end',
      taskId: hidden.taskId,
    })).rejects.toThrow(/not found/i);

    // 4) End active matter and verify matterStatus='resolved' maps to 'ended'
    await tool.execute('tc-end', {
      command: 'matter_end',
      taskId: matterId,
      endedReason: 'goal_achieved',
    });
    const listRes = await tool.execute('tc-list-resolved', {
      command: 'matter_list',
      matterStatus: 'resolved',
    });
    const listed = JSON.parse((listRes.content[0] as { text: string }).text);
    expect(listed.status).toBe('ended');
    expect(listed.items.map((m: { taskId: string }) => m.taskId)).toContain(matterId);

    // 5) Stale historical user turn (after an assistant reply) blocks privileged matter_reopen & matter_takeover
    appendTranscriptEntry(conversationId, {
      role: 'assistant',
      content: 'Done ending it.',
      timestamp: now + 5_000,
    });
    await expect(tool.execute('tc-reopen-stale', {
      command: 'matter_reopen',
      taskId: matterId,
    })).rejects.toThrow(/live user turn/i);
    await expect(tool.execute('tc-takeover-stale', {
      command: 'matter_takeover',
      taskId: hidden.taskId,
    })).rejects.toThrow(/live user turn/i);

    // 6) Fresh live user turn allows takeover
    appendTranscriptEntry(conversationId, {
      role: 'user',
      content: 'Please take over tracking that item for me',
      timestamp: now + 10_000,
    });
    const takeoverRes = await tool.execute('tc-takeover-live', {
      command: 'matter_takeover',
      taskId: hidden.taskId,
    });
    expect(JSON.parse((takeoverRes.content[0] as { text: string }).text).delegated).toBe(true);
  });

  it('redacts triggers & mutation payloads without tasks.read, blocks 1ms interval DoS, forces once repeat=false, and exposes endedMatterCount', async () => {
    const now = Date.parse('2026-12-29T10:00:00+08:00');
    const active = createRecurringTask({ ownerId, title: 'Sensitive audit', objective: 'Check SOC2 controls', delegated: true, now });
    createTaskTrigger({
      taskId: active.taskId,
      kind: 'event',
      conditionText: 'Secret condition text',
      watcherPrompt: 'Secret watcher prompt',
      sources: ['composio:github'],
      now,
    });
    const ended = createRecurringTask({ ownerId, title: 'Finished audit', delegated: true, now });
    endRecurringTask({ taskId: ended.taskId, ownerId, reason: 'goal_achieved', expectedVersion: ended.version, now: now + 1000 });

    // Without tasks.read scope: triggers and lifecycle responses must be redacted and use normalized `id`
    const restrictedApp = buildRoutesApp([]);
    const detailRes = await restrictedApp.request(`/api/proactivity/matters/${active.taskId}`);
    expect(detailRes.status).toBe(200);
    const detailBody = await detailRes.json() as {
      payload: { matter: Record<string, unknown>; triggers: Array<Record<string, unknown>> };
    };
    expect(detailBody.payload.matter.id).toBe(active.taskId);
    expect(detailBody.payload.matter.title).toBe('');
    expect(detailBody.payload.triggers[0]?.conditionText).toBeUndefined();
    expect(detailBody.payload.triggers[0]?.watcherPrompt).toBeUndefined();
    expect(detailBody.payload.triggers[0]?.sources).toEqual([]);

    const endRes = await restrictedApp.request(`/api/proactivity/matters/${active.taskId}/lifecycle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'end', reason: 'user_stopped', expectedVersion: active.version }),
    });
    expect(endRes.status).toBe(200);
    const endBody = await endRes.json() as { payload: Record<string, unknown> };
    expect(endBody.payload.id).toBe(active.taskId);
    expect(endBody.payload.taskId).toBeUndefined();
    expect(endBody.payload.title).toBe('');

    // GET /following includes endedMatterCount even when active matters = 0
    const fullApp = buildRoutesApp(['tasks.read']);
    const followingRes = await fullApp.request('/api/proactivity/following');
    expect(followingRes.status).toBe(200);
    const followingBody = await followingRes.json() as { payload: { matters: unknown[]; endedMatterCount: number } };
    expect(followingBody.payload.matters).toHaveLength(0);
    expect(followingBody.payload.endedMatterCount).toBe(2);

    // Reopen active matter to test trigger creation validation
    const latestVer = getRecurringTask(active.taskId)!.version;
    const reopenRes = await fullApp.request(`/api/proactivity/matters/${active.taskId}/lifecycle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reopen', expectedVersion: latestVer }),
    });
    expect(reopenRes.status).toBe(200);

    // 1ms interval DoS rejected with 400
    const dosRes = await fullApp.request(`/api/proactivity/matters/${active.taskId}/triggers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'schedule',
        repeat: true,
        schedule: { kind: 'interval', everyMs: 1 },
      }),
    });
    expect(dosRes.status).toBe(400);

    // Invalid schedule kind rejected with 400 (no uncaught TypeError)
    const badKindRes = await fullApp.request(`/api/proactivity/matters/${active.taskId}/triggers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'schedule',
        schedule: { kind: 'bogus' },
      }),
    });
    expect(badKindRes.status).toBe(400);

    // kind: 'once' forces repeat: false
    const onceRes = await fullApp.request(`/api/proactivity/matters/${active.taskId}/triggers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'schedule',
        repeat: true,
        schedule: { kind: 'once', at: new Date(Date.now() + 3_600_000).toISOString() },
      }),
    });
    expect(onceRes.status).toBe(201);
    const onceBody = await onceRes.json() as { payload: { repeat: boolean } };
    expect(onceBody.payload.repeat).toBe(false);
  });

  it('hides undelegated tasks from xopc.tasks.get and TaskRepository.listChildren', async () => {
    const now = Date.now();
    const parent = createRecurringTask({ ownerId, title: 'Parent delegated task', delegated: true, now });
    const hiddenChild = createRecurringTask({ ownerId, title: 'Hidden child', delegated: false, now });
    getSqliteDatabase().prepare('UPDATE tasks SET parent_task_id = ? WHERE task_id = ?').run(parent.taskId, hiddenChild.taskId);

    // TaskRepository.listChildren excludes delegated = 0
    expect(new TaskRepository().listChildren(parent.taskId)).toHaveLength(0);

    // xopc.tasks.get rejects delegated = 0 with NOT_FOUND
    const dispatcher = new CapabilityDispatcher();
    registerTaskReadCapabilities(dispatcher);
    const caller = {
      surface: 'http' as const,
      principalId: ownerId,
      scopes: ['tasks.read'] as const,
      authorize: () => true,
    };
    await expect(dispatcher.call('xopc.tasks.get', { id: hiddenChild.taskId }, caller)).rejects.toThrow(/not found/i);
    const visible = await dispatcher.call('xopc.tasks.get', { id: parent.taskId }, caller) as { ok: boolean; task: { id: string } };
    expect(visible.ok).toBe(true);
    expect(visible.task.id).toBe(parent.taskId);
  });
});
