import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { saveChatSchedule } from '../../../../chat-schedules/repository.js';
import { matchesSidebarSessionFilter, SIDEBAR_CHANNEL_IDS } from '@xopcai/gateway-contract';
import { closeXopcDatabase, ensureSessionRecord, getSqliteDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../../storage/sqlite/index.js';
import { replaceSidebarLayout } from '../../../../storage/sqlite/sidebar-layout-repository.js';
import { listSessionMetadata } from '../../../../storage/sqlite/session-repository.js';
import type { SessionListQuery } from '../../../../session/types.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { registerSessionsRoutes } from '../sessions.js';

let dir: string;
let app: Hono;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'xopc-sidebar-automations-'));
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase({ path: join(dir, 'xopc.db') });
  app = new Hono();
  registerSessionsRoutes(app, { service: {
    isGatewayReady: () => true,
    projects: { listWithSidebarSessions: () => ({ items: [{ id: 'project-a' }], total: 1, hasMore: false }) },
    sessions: { listSessions: async (query: SessionListQuery) => listSessionMetadata(query) },
  } } as unknown as AuthenticatedRouteDeps);
});
afterEach(() => {
  closeXopcDatabase();
  resetXopcDatabaseSingletonForTest();
  rmSync(dir, { recursive: true, force: true });
});

it('includes automation executions by default in sidebar and supports sidebarFilter=all|chat|automation', async () => {
  const seed = (name: string, extra = {}) => ensureSessionRecord(randomUUID(), dir, { agentId: 'main', name, sourceChannel: 'webchat', hiddenFromSessionList: false, ...extra });
  const now = Date.now();
  seed('ordinary');
  const scheduled = seed('scheduled-chat');
  saveChatSchedule({
    id: 'cs_filter',
    conversationId: scheduled.key,
    transcriptId: scheduled.transcriptId!,
    mode: 'direct',
    status: 'active',
    prompt: 'Daily check-in',
    schedule: { kind: 'interval', everyMs: 60_000 },
    busyPolicy: 'skip',
    runCount: 0,
    skipCount: 0,
    consecutiveFailures: 0,
    maxConsecutiveFailures: 3,
    nextRunAtMs: now + 60_000,
    createdAtMs: now,
    updatedAtMs: now,
  });
  seed('project-chat', { projectId: 'project-a' });
  seed('pinned-config', { status: 'pinned', customData: { automationSetup: { automationId: 'news' } } });
  seed('project-config', { projectId: 'project-a', customData: { automationSetup: {} } });
  const execution = seed('execution', { sourceChannel: 'automation', customData: { origin: 'automation', automationId: 'news' } });
  seed('project-execution', { projectId: 'project-a', sourceChannel: 'automation', customData: { origin: 'automation', automationId: 'news' } });

  // Default (all): automation executions, setup chats, scheduled chats, and ordinary chats are all visible.
  const response = await app.request(`/api/sidebar/chat-list?includeConversationId=${execution.key}`);
  expect(response.status).toBe(200);
  const sidebar = await response.json();
  expect(sidebar.inbox.items.map((row: { name: string }) => row.name).sort()).toEqual(['execution', 'ordinary', 'pinned-config', 'scheduled-chat']);
  expect(sidebar.projects.items[0].sessions.map((row: { name: string }) => row.name).sort()).toEqual(['project-chat', 'project-config', 'project-execution']);
  expect(sidebar.pinned.map((row: { name: string }) => row.name)).toEqual(['pinned-config']);

  // sidebarFilter=chat excludes automation runs and setup chats, keeping ordinary and active-scheduled chats.
  const chatOnly = await (await app.request('/api/sidebar/chat-list?sidebarFilter=chat')).json();
  expect(chatOnly.inbox.items.map((row: { name: string }) => row.name).sort()).toEqual(['ordinary', 'scheduled-chat']);
  expect(chatOnly.projects.items[0].sessions.map((row: { name: string }) => row.name)).toEqual(['project-chat']);
  expect(chatOnly.pinned).toEqual([]);

  // sidebarFilter=automation shows automation runs, setup chats, and active-scheduled chats only.
  const automationOnly = await (await app.request('/api/sidebar/chat-list?sidebarFilter=automation')).json();
  expect(automationOnly.inbox.items.map((row: { name: string }) => row.name).sort()).toEqual(['execution', 'pinned-config', 'scheduled-chat']);
  expect(automationOnly.projects.items[0].sessions.map((row: { name: string }) => row.name).sort()).toEqual(['project-config', 'project-execution']);
  expect(automationOnly.pinned.map((row: { name: string }) => row.name)).toEqual(['pinned-config']);

  // Invalid filter returns 400.
  expect((await app.request('/api/sidebar/chat-list?sidebarFilter=bogus')).status).toBe(400);

  // /api/sessions supports sidebarFilter and preserves legacy excludeAutomationRuns=true.
  const sessionsAutomation = await (await app.request('/api/sessions?sidebarFilter=automation')).json();
  expect(sessionsAutomation.items.map((row: { name: string }) => row.name).sort())
    .toEqual(['execution', 'pinned-config', 'project-config', 'project-execution', 'scheduled-chat']);
  const sessionsChat = await (await app.request('/api/sessions?sidebarFilter=chat')).json();
  expect(sessionsChat.items.map((row: { name: string }) => row.name).sort())
    .toEqual(['ordinary', 'project-chat', 'scheduled-chat']);
  const legacyExclude = await app.request('/api/sessions?excludeAutomationRuns=true');
  expect(legacyExclude.status).toBe(200);
  expect((await legacyExclude.json()).items.map((row: { name: string }) => row.name).sort())
    .toEqual(['ordinary', 'pinned-config', 'project-chat', 'project-config', 'scheduled-chat']);
  const runs = await app.request('/api/sessions?purposes=automation');
  expect((await runs.json()).items.map((row: { name: string }) => row.name).sort()).toEqual(['execution', 'project-execution']);
});

it('filters all channel chats before pagination, including pinned, grouped and archived lists', async () => {
  const seed = (name: string, sourceChannel: string, extra = {}) => ensureSessionRecord(randomUUID(), dir, {
    agentId: 'main', name, sourceChannel, hiddenFromSessionList: false, ...extra,
  });
  const expected = SIDEBAR_CHANNEL_IDS.map(id => seed(id, id));
  const pinned = seed('pinned', ' Feishu ', { status: 'pinned', projectId: 'project-a' });
  const grouped = seed('grouped', 'dingtalk', { projectId: 'project-a' });
  const archived = seed('archived', 'wecom', { status: 'archived' });
  const excluded = ['webchat', 'browser_extension', 'cli', 'api', 'automation', 'system'].map(id => seed(id, id));
  excluded.push(seed('config', 'feishu', { customData: { automationSetup: {} } }),
    seed('worker', 'slack', { sessionType: 'subagent' }),
    seed('execution', 'telegram', { customData: { triggerSource: 'automation' } }));
  expect([...expected, pinned, grouped, archived].every(row => matchesSidebarSessionFilter(row, 'channel'))).toBe(true);
  expect(excluded.some(row => matchesSidebarSessionFilter(row, 'channel'))).toBe(false);

  const result = await app.request('/api/sessions?sidebarFilter=channel&excludeArchived=true&limit=2');
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ total: expected.length + 2, hasMore: true, items: [expect.any(Object), expect.any(Object)] });
  const sidebar = await (await app.request('/api/sidebar/chat-list?sidebarFilter=channel')).json();
  expect(sidebar.pinned.map((row: { key: string }) => row.key)).toEqual([pinned.key]);
  expect(sidebar.projects.items[0].sessions.map((row: { key: string }) => row.key)).toEqual([grouped.key]);
  expect(sidebar.inbox.items.map((row: { key: string }) => row.key).sort()).toEqual(expected.map(row => row.key).sort());
  const archive = await (await app.request('/api/sessions?sidebarFilter=channel&status=archived')).json();
  expect(archive.items.map((row: { key: string }) => row.key)).toEqual([archived.key]);
});

it('excludes pinned project sessions from project previews so they do not consume preview quota', async () => {
  const db = getSqliteDatabase();
  const now = Date.now();
  const seedTimed = (name: string, updatedAt: number, extra: Record<string, unknown> = {}) => {
    const record = ensureSessionRecord(randomUUID(), dir, {
      agentId: 'main',
      name,
      sourceChannel: 'webchat',
      hiddenFromSessionList: false,
      projectId: 'project-a',
      ...extra,
    });
    db.prepare('UPDATE sessions SET updated_at = ? WHERE conversation_id = ?').run(updatedAt, record.key);
    return record;
  };

  const pinnedNew = seedTimed('pinned-new', now + 5000, { status: 'pinned' });
  const pinnedOld = seedTimed('pinned-old', now + 4000, { status: 'pinned' });
  const regularNewest = seedTimed('regular-newest', now + 3000);
  const regularMiddle = seedTimed('regular-middle', now + 2000);
  const regularOldest = seedTimed('regular-oldest', now + 1000);

  const response = await app.request(`/api/sidebar/chat-list?sessionPreviewLimit=2&includeConversationId=${pinnedNew.key}`);
  expect(response.status).toBe(200);
  const sidebar = await response.json();

  expect(sidebar.pinned.map((row: { key: string }) => row.key)).toEqual([pinnedNew.key, pinnedOld.key]);
  expect(sidebar.projects.items[0].sessions.map((row: { key: string }) => row.key)).toEqual([
    regularNewest.key,
    regularMiddle.key,
  ]);
  expect(sidebar.projects.items[0].sessionTotal).toBe(3);
  expect(sidebar.projects.items[0].sessionHasMore).toBe(true);
  expect(sidebar.projects.items[0].sessions.map((row: { key: string }) => row.key)).not.toContain(regularOldest.key);

  const path = '/api/sessions?rootConversationsOnly=true&sidebarOrder=recent&projectId=project-a&excludeArchived=true';
  expect((await (await app.request(path)).json()).total).toBe(3);
  seedTimed('pinned-elsewhere', now, { status: 'pinned', projectId: 'project-b' });
  seedTimed('pinned-archived', now, { status: 'archived' });
  const search = await app.request(path + '&includePinned=true&search=pinned');
  expect(search.status).toBe(200);
  expect((await search.json()).items.map((row: { key: string }) => row.key)).toEqual([pinnedNew.key, pinnedOld.key]);
});

it.each(['inbox', 'project:project-a'])('pages %s in saved order before applying offsets', async (containerId) => {
  const projectId = containerId === 'inbox' ? undefined : 'project-a';
  const keys = [1, 2, 3].map(index => {
    const { key } = ensureSessionRecord(randomUUID(), dir, {
      agentId: 'main', projectId, sourceChannel: 'webchat', hiddenFromSessionList: false,
    });
    getSqliteDatabase().prepare('UPDATE sessions SET updated_at = ? WHERE conversation_id = ?').run(index, key);
    return key;
  });
  replaceSidebarLayout(containerId, keys, 0);
  const path = '/api/sessions?rootConversationsOnly=true&limit=1&' + (projectId ? 'projectId=project-a' : 'unassigned=true');
  const manual = await (await app.request(path + '&sidebarOrder=manual&offset=2')).json();
  expect(manual.items[0].key).toBe(keys[2]);
  expect(manual.hasMore).toBe(false);
  expect(manual.childrenByConversationId[keys[2]].items).toEqual([]);
  expect(manual.items[0]).not.toHaveProperty('usage');
  expect(manual.items[0]).not.toHaveProperty('hasActiveRun');
  const recent = await (await app.request(path + '&sidebarOrder=recent')).json();
  expect(recent.items[0].key).toBe(keys[2]);
  expect(recent.hasMore).toBe(true);
  const full = await (await app.request(path)).json();
  expect(full.items[0]).toHaveProperty('usage');
});

it('attaches activeSchedule summary only for active chat schedules across sidebar and session list routes', async () => {
  const now = Date.now();
  const watching = ensureSessionRecord(randomUUID(), dir, {
    agentId: 'main', name: 'watching', sourceChannel: 'webchat', hiddenFromSessionList: false,
  });
  const directProject = ensureSessionRecord(randomUUID(), dir, {
    agentId: 'main', name: 'direct-project', projectId: 'project-a', sourceChannel: 'webchat', hiddenFromSessionList: false,
  });
  const pausedPinned = ensureSessionRecord(randomUUID(), dir, {
    agentId: 'main', name: 'paused-pinned', status: 'pinned', sourceChannel: 'webchat', hiddenFromSessionList: false,
  });

  saveChatSchedule({
    id: 'cs_watch',
    conversationId: watching.key,
    transcriptId: watching.transcriptId!,
    mode: 'watch',
    status: 'active',
    prompt: 'Check PR',
    schedule: { kind: 'interval', everyMs: 180_000 },
    busyPolicy: 'skip',
    runCount: 0,
    skipCount: 0,
    consecutiveFailures: 0,
    maxConsecutiveFailures: 3,
    nextRunAtMs: now + 180_000,
    createdAtMs: now,
    updatedAtMs: now,
  });
  saveChatSchedule({
    id: 'cs_direct',
    conversationId: directProject.key,
    transcriptId: directProject.transcriptId!,
    mode: 'direct',
    status: 'active',
    prompt: 'Send check-in',
    schedule: { kind: 'interval', everyMs: 300_000 },
    busyPolicy: 'skip',
    runCount: 0,
    skipCount: 0,
    consecutiveFailures: 0,
    maxConsecutiveFailures: 3,
    nextRunAtMs: now + 300_000,
    createdAtMs: now,
    updatedAtMs: now,
  });
  saveChatSchedule({
    id: 'cs_paused',
    conversationId: pausedPinned.key,
    transcriptId: pausedPinned.transcriptId!,
    mode: 'watch',
    status: 'paused',
    prompt: 'Paused watch',
    schedule: { kind: 'interval', everyMs: 180_000 },
    busyPolicy: 'skip',
    runCount: 0,
    skipCount: 0,
    consecutiveFailures: 0,
    maxConsecutiveFailures: 3,
    nextRunAtMs: null,
    createdAtMs: now,
    updatedAtMs: now,
  });

  const sidebar = await (await app.request('/api/sidebar/chat-list')).json();
  const inboxWatching = sidebar.inbox.items.find((row: { key: string }) => row.key === watching.key);
  const projectDirect = sidebar.projects.items[0].sessions.find((row: { key: string }) => row.key === directProject.key);
  const pinnedPaused = sidebar.pinned.find((row: { key: string }) => row.key === pausedPinned.key);

  expect(inboxWatching.activeSchedule).toEqual({ id: 'cs_watch', mode: 'watch', nextRunAtMs: now + 180_000 });
  expect(projectDirect.activeSchedule).toEqual({ id: 'cs_direct', mode: 'direct', nextRunAtMs: now + 300_000 });
  expect(pinnedPaused.activeSchedule).toBeUndefined();

  const recentSidebar = await (await app.request('/api/sessions?rootConversationsOnly=true&sidebarOrder=recent')).json();
  expect(recentSidebar.items.find((row: { key: string }) => row.key === watching.key)?.activeSchedule)
    .toEqual({ id: 'cs_watch', mode: 'watch', nextRunAtMs: now + 180_000 });
  expect(recentSidebar.items.find((row: { key: string }) => row.key === pausedPinned.key)?.activeSchedule)
    .toBeUndefined();

  const fullSessions = await (await app.request('/api/sessions')).json();
  expect(fullSessions.items.find((row: { key: string }) => row.key === directProject.key)?.activeSchedule)
    .toEqual({ id: 'cs_direct', mode: 'direct', nextRunAtMs: now + 300_000 });
});
