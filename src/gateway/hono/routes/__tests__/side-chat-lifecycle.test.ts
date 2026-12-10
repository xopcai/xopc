import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { EphemeralSideChatManager } from '../../../side-chat/manager.js';
import type { SessionMetadata } from '../../../../session/types.js';
import { registerSideChatRoutes } from '../side-chats.js';
import type { AuthenticatedRouteDeps } from '../deps.js';

describe('side chat lifecycle routes', () => {
  it('reports an authenticated expiry as 410 and refuses heartbeat or extension after the deadline', async () => {
    let now = 0;
    const manager = new EphemeralSideChatManager({
      now: () => now,
      idleTtlMs: 1000,
      startSweepTimer: false,
      getParentMetadata: async () => ({ transcriptId: 'parent-id', key: 'parent' }) as SessionMetadata,
      loadParentMessages: async () => [],
      getDefaultModelRef: () => 'openai/test',
      getWorkspacePath: () => '/tmp',
    });
    const app = new Hono();
    registerSideChatRoutes(app, {
      service: { sideChats: manager },
      chatRateLimitMiddleware: async (_c, next) => { await next(); },
    } as unknown as AuthenticatedRouteDeps);
    const chat = await manager.create({ parentConversationId: 'parent', clientInstanceId: 'owner' });
    const request = (operation: string, owner = 'owner') => app.request(`/api/side-chats/${chat.id}/${operation}`, {
      method: 'POST', headers: { 'x-xopc-client-instance-id': owner },
    });
    now = 500;
    const heartbeat = await request('heartbeat');
    expect((await heartbeat.json()).sideChat.expiresAt).toBe(new Date(1000).toISOString());
    const extended = await request('extend');
    expect((await extended.json()).sideChat.expiresAt).toBe(new Date(1500).toISOString());
    now = 1500;
    for (const operation of ['heartbeat', 'extend']) {
      const result = await request(operation);
      expect(result.status).toBe(410);
      expect(await result.json()).toMatchObject({ code: 'EXPIRED', reason: 'idle' });
    }
    expect((await request('heartbeat', 'other')).status).toBe(404);
    await manager.disposeAll();
  });

  it('accepts attachment-only inputs and passes validated attachments to the run service', async () => {
    const manager = new EphemeralSideChatManager({
      startSweepTimer: false,
      getParentMetadata: async () => ({ transcriptId: 'parent-id', key: 'parent' }) as SessionMetadata,
      loadParentMessages: async () => [],
      getDefaultModelRef: () => 'openai/test',
      getWorkspacePath: () => '/tmp',
    });
    const submit = vi.fn(() => ({ runId: 'run-1' }));
    const app = new Hono();
    registerSideChatRoutes(app, {
      service: { sideChats: manager, sideChatRuns: { submit } },
      chatRateLimitMiddleware: async (_c, next) => { await next(); },
    } as unknown as AuthenticatedRouteDeps);
    const chat = await manager.create({ parentConversationId: 'parent', clientInstanceId: 'owner' });
    const attachment = { type: 'file', name: 'notes.txt', mimeType: 'text/plain', data: 'aGVsbG8=' };

    const response = await app.request(`/api/side-chats/${chat.id}/inputs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-xopc-client-instance-id': 'owner' },
      body: JSON.stringify({ content: '', attachments: [attachment] }),
    });

    expect(response.status).toBe(202);
    expect(submit).toHaveBeenCalledWith(chat.id, 'owner', { content: '', attachments: [attachment] });
    await manager.disposeAll();
  });

  it('routes delivery=steer inputs to sideChatRuns.steer and forwards clientMessageId', async () => {
    const manager = new EphemeralSideChatManager({
      startSweepTimer: false,
      getParentMetadata: async () => ({ transcriptId: 'parent-id', key: 'parent' }) as SessionMetadata,
      loadParentMessages: async () => [],
      getDefaultModelRef: () => 'openai/test',
      getWorkspacePath: () => '/tmp',
    });
    const steer = vi.fn(async () => ({ runId: 'run-1', delivery: 'steer' as const }));
    const submit = vi.fn(() => ({ runId: 'run-2' }));
    const app = new Hono();
    registerSideChatRoutes(app, {
      service: { sideChats: manager, sideChatRuns: { submit, steer } },
      chatRateLimitMiddleware: async (_c, next) => { await next(); },
    } as unknown as AuthenticatedRouteDeps);
    const chat = await manager.create({ parentConversationId: 'parent', clientInstanceId: 'owner' });

    const response = await app.request(`/api/side-chats/${chat.id}/inputs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-xopc-client-instance-id': 'owner' },
      body: JSON.stringify({
        content: 'change direction',
        delivery: 'steer',
        clientMessageId: 'cm-steer-1',
      }),
    });

    expect(response.status).toBe(202);
    expect(steer).toHaveBeenCalledWith(chat.id, 'owner', {
      content: 'change direction',
      attachments: undefined,
      clientMessageId: 'cm-steer-1',
    });
    expect(submit).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({
      ok: true,
      payload: { runId: 'run-1', delivery: 'steer' },
    });
    await manager.disposeAll();
  });

  it('promotes a side chat with client ownership and preserves idempotent status', async () => {
    const promote = vi.fn(async () => ({
      conversationId: 'side-1',
      created: true,
      session: { key: 'side-1' },
    }));
    const app = new Hono();
    registerSideChatRoutes(app, {
      service: { sideChatPromotions: { promote } },
      chatRateLimitMiddleware: async (_c, next) => { await next(); },
    } as unknown as AuthenticatedRouteDeps);

    const response = await app.request('/api/side-chats/side-1/promote', {
      method: 'POST',
      headers: { 'x-xopc-client-instance-id': 'owner' },
    });

    expect(response.status).toBe(201);
    expect(promote).toHaveBeenCalledWith('side-1', 'owner');
    expect(await response.json()).toMatchObject({ ok: true, conversationId: 'side-1', created: true });
  });

  it('patches side chat agentId through /api/side-chats/:sideChatId/config', async () => {
    const manager = new EphemeralSideChatManager({
      startSweepTimer: false,
      getParentMetadata: async () => ({ transcriptId: 'parent-id', key: 'parent', agentId: 'main' }) as SessionMetadata,
      loadParentMessages: async () => [],
      getDefaultModelRef: () => 'openai/test',
      getWorkspacePath: () => '/tmp',
    });
    const app = new Hono();
    registerSideChatRoutes(app, {
      service: { sideChats: manager },
      chatRateLimitMiddleware: async (_c, next) => { await next(); },
    } as unknown as AuthenticatedRouteDeps);
    const chat = await manager.create({ parentConversationId: 'parent', clientInstanceId: 'owner' });

    const response = await app.request(`/api/side-chats/${chat.id}/config`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-xopc-client-instance-id': 'owner' },
      body: JSON.stringify({ agentId: 'coder' }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      sideChat: {
        id: chat.id,
        config: { agentId: 'coder' },
      },
    });
    await manager.disposeAll();
  });

  it('lists client-owned active side chats via GET /api/side-chats with optional parent filter', async () => {
    const manager = new EphemeralSideChatManager({
      startSweepTimer: false,
      getParentMetadata: async (key) => ({ transcriptId: `${key}-t`, key, name: `Title ${key}` }) as SessionMetadata,
      loadParentMessages: async () => [],
      getDefaultModelRef: () => 'openai/test',
      getWorkspacePath: () => '/tmp',
    });
    const app = new Hono();
    registerSideChatRoutes(app, {
      service: { sideChats: manager },
      chatRateLimitMiddleware: async (_c, next) => { await next(); },
    } as unknown as AuthenticatedRouteDeps);

    const a = await manager.create({ parentConversationId: 'parent-a', clientInstanceId: 'owner' });
    const b = await manager.create({ parentConversationId: 'parent-b', clientInstanceId: 'owner' });
    await manager.create({ parentConversationId: 'parent-a', clientInstanceId: 'other' });

    const allRes = await app.request('/api/side-chats', {
      method: 'GET',
      headers: { 'x-xopc-client-instance-id': 'owner' },
    });
    expect(allRes.status).toBe(200);
    const allJson = await allRes.json();
    expect(allJson.ok).toBe(true);
    expect(allJson.limit).toBe(5);
    expect(allJson.sideChats.map((item: { id: string }) => item.id).sort()).toEqual([a.id, b.id].sort());

    const filteredRes = await app.request('/api/side-chats?parentConversationId=parent-a', {
      method: 'GET',
      headers: { 'x-xopc-client-instance-id': 'owner' },
    });
    expect(filteredRes.status).toBe(200);
    const filteredJson = await filteredRes.json();
    expect(filteredJson.sideChats.map((item: { id: string }) => item.id)).toEqual([a.id]);
    expect(filteredJson.sideChats[0].parentTitle).toBe('Title parent-a');

    const missingClientRes = await app.request('/api/side-chats', { method: 'GET' });
    expect(missingClientRes.status).toBe(400);
    await manager.disposeAll();
  });
});
