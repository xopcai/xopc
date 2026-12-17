import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it } from 'vitest';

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

it('keeps configuration chats in their original lists while excluding active execution transcripts', async () => {
  const seed = (name: string, extra = {}) => ensureSessionRecord(randomUUID(), dir, { agentId: 'main', name, sourceChannel: 'webchat', hiddenFromSessionList: false, ...extra });
  seed('ordinary');
  seed('project-chat', { projectId: 'project-a' });
  seed('pinned-config', { status: 'pinned', customData: { automationSetup: { automationId: 'news' } } });
  seed('project-config', { projectId: 'project-a', customData: { automationSetup: {} } });
  const execution = seed('execution', { sourceChannel: 'automation' });
  const response = await app.request(`/api/sidebar/chat-list?includeConversationId=${execution.key}`);
  expect(response.status).toBe(200);
  const sidebar = await response.json();
  expect(sidebar.inbox.items.map((row: { name: string }) => row.name).sort()).toEqual(['ordinary', 'pinned-config']);
  expect(sidebar.projects.items[0].sessions.map((row: { name: string }) => row.name).sort()).toEqual(['project-chat', 'project-config']);
  expect(sidebar.pinned.map((row: { name: string }) => row.name)).toEqual(['pinned-config']);

  const conversations = await app.request('/api/sessions?excludeAutomationRuns=true');
  expect(conversations.status).toBe(200);
  expect((await conversations.json()).items.map((row: { name: string }) => row.name).sort())
    .toEqual(['ordinary', 'pinned-config', 'project-chat', 'project-config']);
  const runs = await app.request('/api/sessions?purposes=automation');
  expect((await runs.json()).items.map((row: { name: string }) => row.name)).toEqual(['execution']);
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
