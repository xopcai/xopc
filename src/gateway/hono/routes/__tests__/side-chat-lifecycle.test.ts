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
    const promote = vi.fn()
      .mockResolvedValueOnce({
        conversationId: 'side-1',
        created: true,
        session: { key: 'side-1', projectId: 'proj-1' },
      })
      .mockResolvedValueOnce({
        conversationId: 'side-1',
        created: false,
        session: { key: 'side-1', projectId: 'proj-1' },
      });
    const emit = vi.fn();
    const app = new Hono();
    registerSideChatRoutes(app, {
      service: { sideChatPromotions: { promote }, emit },
      chatRateLimitMiddleware: async (_c, next) => { await next(); },
    } as unknown as AuthenticatedRouteDeps);

    const response = await app.request('/api/side-chats/side-1/promote', {
      method: 'POST',
      headers: { 'x-xopc-client-instance-id': 'owner' },
    });

    expect(response.status).toBe(201);
    expect(promote).toHaveBeenCalledWith('side-1', 'owner');
    expect(emit).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith('session.created', {
      key: 'side-1',
      conversationId: 'side-1',
      projectId: 'proj-1',
    });
    expect(await response.json()).toMatchObject({ ok: true, conversationId: 'side-1', created: true });

    const duplicate = await app.request('/api/side-chats/side-1/promote', {
      method: 'POST',
      headers: { 'x-xopc-client-instance-id': 'owner' },
    });
    expect(duplicate.status).toBe(200);
    expect(emit).toHaveBeenCalledOnce();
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
    expect(allJson.limit).toBe(100);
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

  it('routes follow-up enqueue, edit, remove, steer, send, pause, and resume endpoints', async () => {
    const fakeView = { id: 'side-1', status: 'running', pendingFollowUps: [], queuePaused: false };
    const enqueue = vi.fn(() => ({ runId: 'run-1', delivery: 'next' as const, queued: true, inputId: 'fu-1', sideChat: fakeView }));
    const updateFollowUp = vi.fn(() => fakeView);
    const removeFollowUp = vi.fn(() => fakeView);
    const steerFollowUp = vi.fn(async () => ({ runId: 'run-1', delivery: 'steer' as const, sideChat: fakeView }));
    const sendFollowUp = vi.fn(() => ({ runId: 'run-2', delivery: 'next' as const, sideChat: fakeView }));
    const pauseQueue = vi.fn(() => ({ ...fakeView, queuePaused: true }));
    const resumeQueue = vi.fn(() => ({ ...fakeView, queuePaused: false }));
    const app = new Hono();
    registerSideChatRoutes(app, {
      service: {
        sideChatRuns: {
          enqueue,
          updateFollowUp,
          removeFollowUp,
          steerFollowUp,
          sendFollowUp,
          pauseQueue,
          resumeQueue,
        },
      },
      chatRateLimitMiddleware: async (_c, next) => { await next(); },
    } as unknown as AuthenticatedRouteDeps);

    const headers = { 'content-type': 'application/json', 'x-xopc-client-instance-id': 'owner' };

    const enqueued = await app.request('/api/side-chats/side-1/inputs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ content: 'next message', delivery: 'next', clientMessageId: 'cm-1' }),
    });
    expect(enqueued.status).toBe(202);
    expect(enqueue).toHaveBeenCalledWith('side-1', 'owner', {
      content: 'next message',
      attachments: undefined,
      clientMessageId: 'cm-1',
    });

    const patched = await app.request('/api/side-chats/side-1/inputs/fu-1', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ version: 1, content: 'updated', position: 0 }),
    });
    expect(patched.status).toBe(200);
    expect(updateFollowUp).toHaveBeenCalledWith('side-1', 'owner', 'fu-1', {
      version: 1,
      content: 'updated',
      attachments: undefined,
      position: 0,
    });

    const deleted = await app.request('/api/side-chats/side-1/inputs/fu-1?version=2', {
      method: 'DELETE',
      headers: { 'x-xopc-client-instance-id': 'owner' },
    });
    expect(deleted.status).toBe(200);
    expect(removeFollowUp).toHaveBeenCalledWith('side-1', 'owner', 'fu-1', 2);

    const steered = await app.request('/api/side-chats/side-1/inputs/fu-1/steer', {
      method: 'POST',
      headers,
      body: JSON.stringify({ version: 2 }),
    });
    expect(steered.status).toBe(202);
    expect(steerFollowUp).toHaveBeenCalledWith('side-1', 'owner', 'fu-1', 2);

    const sent = await app.request('/api/side-chats/side-1/inputs/fu-1/send', {
      method: 'POST',
      headers,
      body: JSON.stringify({ version: 2 }),
    });
    expect(sent.status).toBe(202);
    expect(sendFollowUp).toHaveBeenCalledWith('side-1', 'owner', 'fu-1', 2);

    const paused = await app.request('/api/side-chats/side-1/queue/pause', { method: 'POST', headers, body: '{}' });
    expect(paused.status).toBe(200);
    expect(pauseQueue).toHaveBeenCalledWith('side-1', 'owner');

    const resumed = await app.request('/api/side-chats/side-1/queue/resume', { method: 'POST', headers, body: '{}' });
    expect(resumed.status).toBe(200);
    expect(resumeQueue).toHaveBeenCalledWith('side-1', 'owner');
  });
});
