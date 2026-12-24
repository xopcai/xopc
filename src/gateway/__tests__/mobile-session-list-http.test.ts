import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { ProjectStore } from '../../projects/project-store.js';
import { useTestDatabase } from '../../storage/sqlite/__tests__/test-database.js';
import { ensureSessionRecord, listSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { replaceSidebarLayout } from '../../storage/sqlite/sidebar-layout-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { createHonoApp } from '../hono/app.js';
import type { GatewayService } from '../service.js';

useTestDatabase();

function seed(name: string, options: { updatedAt: number; messageCount?: number; status?: 'archived' | 'pinned'; projectId?: string }) {
  const id = randomUUID();
  ensureSessionRecord(id, '/workspace', { agentId: 'main', sourceChannel: 'webchat', name, ...options });
  getSqliteDatabase().prepare('UPDATE sessions SET updated_at = ?, message_count = ? WHERE conversation_id = ?')
    .run(options.updatedAt, options.messageCount ?? 1, id);
  return id;
}

it('serves mobile cursor pages and ordered sidebar previews alongside the legacy list through the authenticated Gateway', async () => {
  const db = getSqliteDatabase();
  const token = 'mobile-sessions-http-fixture';
  const auth = { mode: 'token' as const, token };
  const service = {
    currentConfig: ConfigSchema.parse({ gateway: { auth } }),
    getResolvedAuth: () => auth,
    getAuthToken: () => token,
    isGatewayReady: () => true,
    getExtensionLoader: () => null,
    projects: new ProjectStore(),
    sessions: { listSessions: listSessionMetadata, listActiveRuns: () => [] },
  } as unknown as GatewayService;
  const app = createHonoApp({ service });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  try {
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing listener');
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { authorization: `Bearer ${token}` };
    const now = Date.now();
    const empty = seed('Empty', { updatedAt: now + 4, messageCount: 0 });
    const starting = seed('Starting chat', { updatedAt: now + 5, messageCount: 0 });
    db.prepare(`
      INSERT INTO session_inputs (
        id, conversation_id, client_message_id, requested_delivery, effective_delivery,
        status, content, origin_json, position, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, 'next', 'next', 'queued', 'hello', '{"type":"webchat"}', 1, ?, ?)
    `).run(randomUUID(), starting, randomUUID(), now + 5, now + 5);
    const archived = seed('Archived', { updatedAt: now + 3, status: 'archived' });
    const excluded = seed('Excluded', { updatedAt: now + 2 });
    const pinned = [seed('Pinned new', { updatedAt: now + 1, status: 'pinned' }),
      seed('Pinned old', { updatedAt: now - 2, status: 'pinned' })];
    const regular = [seed('Regular A', { updatedAt: now }), seed('Regular B', { updatedAt: now })].sort();

    const list = '/api/sessions?limit=1&excludeArchived=true&excludeAutomationRuns=true&rootConversationsOnly=true';
    expect((await fetch(`${base}${list}&view=mobile`)).status).toBe(401);
    const legacyResponse = await fetch(`${base}${list}`, { headers });
    expect(legacyResponse.status).toBe(200);
    expect(await legacyResponse.json()).toMatchObject({ total: 7, offset: 0, hasMore: true,
      items: [{ key: starting, usage: { calls: 0 } }], childrenByConversationId: { [starting]: { total: 0 } } });

    const mobile = `${base}${list}&view=mobile&sidebar=true&excludeConversationId=${excluded}`;
    const first = await (await fetch(mobile, { headers })).json();
    expect(first).toMatchObject({ view: 'mobile', hasMore: true, nextCursor: expect.any(String),
      items: [{ key: pinned[0] }, { key: starting }] });
    expect(first).not.toHaveProperty('total');
    expect(first).not.toHaveProperty('childrenByConversationId');
    expect(first.items[0]).not.toHaveProperty('usage');
    // Remove starting and regular[0] to confirm cursor pagination still advances cleanly and excludes `empty`.
    db.prepare('DELETE FROM session_inputs WHERE conversation_id = ?').run(starting);
    db.prepare('DELETE FROM sessions WHERE conversation_id = ?').run(starting);
    const second = await (await fetch(`${mobile}&cursor=${first.nextCursor}`, { headers })).json();
    expect(second).toMatchObject({ hasMore: true, nextCursor: expect.any(String), items: [{ key: pinned[1] }, { key: regular[0] }] });
    db.prepare('DELETE FROM sessions WHERE conversation_id = ?').run(regular[0]!);
    const next = await (await fetch(`${mobile}&cursor=${second.nextCursor}`, { headers })).json();
    expect(next).toMatchObject({ hasMore: false, nextCursor: null, items: [{ key: regular[1] }] });
    expect((await fetch(`${mobile}&cursor=invalid`, { headers })).status).toBe(400);
    expect((await fetch(`${base}${list}&view=mobile`, { headers }).then(response => response.json()))
      .childrenByConversationId[pinned[0]!]).toEqual({ total: 0, activeCount: 0, items: [] });
    expect(await fetch(`${base}/api/sessions?limit=1&view=mobile`, { headers }).then(response => response.json()))
      .toMatchObject({ items: [{ key: pinned[0] }, { key: archived }] });

    db.prepare('INSERT INTO projects(project_id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('project', 'Project', 'project', now, now);
    const stale = seed('Current stale', { updatedAt: 1, projectId: 'project' });
    const projectNew = seed('Project recent', { updatedAt: now + 6, projectId: 'project' });
    const projectUnranked = seed('Project unranked', { updatedAt: now + 7, projectId: 'project' });
    replaceSidebarLayout('project:project', [stale, projectNew], 0);
    replaceSidebarLayout('inbox', [pinned[1]!, archived, empty], 0);
    const sidebar = await fetch(`${base}/api/sidebar/chat-list?sessionPreviewLimit=2&inboxLimit=2&inboxOffset=3&includeConversationId=${stale}`, { headers });
    expect(sidebar.status).toBe(200);
    expect(await sidebar.json()).toMatchObject({
      projects: { items: [{ project: { id: 'project' }, sessions: [{ key: projectUnranked }, { key: stale }], sessionTotal: 3, sessionHasMore: true }] },
      inbox: { items: [{ key: pinned[1] }, { key: archived }], offset: 3, limit: 2, hasMore: true },
      layouts: { 'project:project': { itemIds: [stale, projectNew], revision: 1 } },
    });
  } finally {
    server.close();
    await once(server, 'close');
  }
});
