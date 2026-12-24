import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { describe, expect, it, vi } from 'vitest';

import { EphemeralSideChatManager, SideChatError, type EphemeralSideChatManagerOptions } from '../manager.js';
import type { SessionMetadata } from '../../../session/types.js';

function metadata(): SessionMetadata {
  return {
    key: "0beb9c69-d789-4c8d-87be-22e9abe391a5",
    status: 'active' as SessionMetadata['status'],
    tags: [],
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    lastAccessedAt: new Date(0).toISOString(),
    messageCount: 1,
    estimatedTokens: 1,
    compactedCount: 0,
    sourceChannel: 'webchat',
    sourceChatId: 'parent',
    sessionType: 'chat',
    transcriptId: 'parent-session-id',
    cwd: '/tmp/side-chat-test',
  };
}

function createManager(params: { now?: () => number; maxPerClient?: number; messages?: AgentMessage[]; options?: Partial<EphemeralSideChatManagerOptions> } = {}) {
  const messages = params.messages ?? [{ role: 'user', content: 'parent message', timestamp: 1 }];
  return new EphemeralSideChatManager({
    getParentMetadata: async (key) => key === metadata().key ? metadata() : null,
    loadParentMessages: async () => messages,
    getDefaultModelRef: () => 'openai/test-model',
    getWorkspacePath: (session) => session.cwd || '/tmp',
    now: params.now,
    maxPerClient: params.maxPerClient,
    idleTtlMs: 1_000,
    startSweepTimer: false,
    ...params.options,
  });
}

describe('EphemeralSideChatManager', () => {
  it('defaults to six hours of inactivity and renews that window on extension', async () => {
    let now = 0;
    const ttl = 6 * 60 * 60_000;
    const manager = createManager({ now: () => now, options: { idleTtlMs: undefined } });
    try {
      const chat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'owner' });
      expect(Date.parse(chat.expiresAt!)).toBe(ttl);
      now = 30 * 60_000;
      expect(manager.get(chat.id, 'owner').id).toBe(chat.id);
      expect(Date.parse(manager.extend(chat.id, 'owner').expiresAt!)).toBe(now + ttl);
      now += ttl - 1;
      expect(manager.get(chat.id, 'owner').id).toBe(chat.id);
      now += 1;
      expect(() => manager.get(chat.id, 'owner')).toThrow(expect.objectContaining({ code: 'EXPIRED', reason: 'idle' }));
    } finally {
      await manager.disposeAll();
    }
  });

  it('forks an immutable parent snapshot into an in-memory transcript', async () => {
    const parentMessages: AgentMessage[] = [{ role: 'user', content: 'original', timestamp: 1 }];
    const manager = createManager({ messages: parentMessages });
    const sideChat = await manager.create({
      parentConversationId: metadata().key,
      clientInstanceId: 'tab-1',
      selections: [{ id: 'selection-1', type: 'text', text: 'selected text' }],
    });

    parentMessages[0] = { role: 'user', content: 'mutated', timestamp: 2 };
    const runtimeMessages = await manager.getRuntime(sideChat.id, 'tab-1').loadMessages();

    expect(sideChat.context.parentTranscriptId).toBe('parent-session-id');
    expect(sideChat.context.parentMessageCount).toBe(1);
    expect(sideChat.context.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(runtimeMessages)).toContain('original');
    expect(JSON.stringify(runtimeMessages)).toContain('selected text');
    expect(JSON.stringify(runtimeMessages)).not.toContain('mutated');
    expect(manager.getMessages(sideChat.id, 'tab-1')).toEqual([]);
    await manager.disposeAll();
  });

  it('isolates side chats by client and enforces the per-client limit', async () => {
    const manager = createManager({ maxPerClient: 1 });
    const sideChat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'tab-1' });

    expect(() => manager.get(sideChat.id, 'tab-2')).toThrowError(SideChatError);
    await expect(manager.create({ parentConversationId: metadata().key, clientInstanceId: 'tab-1' }))
      .rejects.toMatchObject({ code: 'LIMIT_REACHED' });
    await expect(manager.create({ parentConversationId: metadata().key, clientInstanceId: 'tab-2' }))
      .resolves.toMatchObject({ clientInstanceId: 'tab-2' });
    await manager.disposeAll();
  });

  it('hands ephemeral transcript media to disposal cleanup', async () => {
    const onBeforeDispose = vi.fn();
    const manager = createManager({ options: { onBeforeDispose } });
    const sideChat = await manager.create({
      parentConversationId: metadata().key,
      clientInstanceId: 'tab-1',
    });
    manager.getRuntime(sideChat.id, 'tab-1').openSessionManager('/tmp').appendMessage({
      role: 'user',
      content: 'Please inspect this file.',
      timestamp: 2,
      media: [{
        uri: 'media://inbound/file-1',
        path: '/tmp/file-1.txt',
        name: 'file-1.txt',
        mimeType: 'text/plain',
        size: 1,
      }],
    } as AgentMessage);

    await manager.dispose(sideChat.id, 'tab-1');

    expect(onBeforeDispose).toHaveBeenCalledWith(
      sideChat.id,
      'tab-1',
      [expect.objectContaining({ media: [expect.objectContaining({ uri: 'media://inbound/file-1' })] })],
    );
  });

  it('freezes an idle conversation into a promotion snapshot and can roll back', async () => {
    const manager = createManager({ options: { getParentConfig: async () => ({ responseLanguage: 'zh' }) } });
    const sideChat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'tab-1' });
    manager.getRuntime(sideChat.id, 'tab-1').openSessionManager('/tmp').appendMessage({
      role: 'user', content: 'persist me', timestamp: 2,
    } as AgentMessage);

    const snapshot = manager.beginPromotion(sideChat.id, 'tab-1');

    expect(snapshot.parentConfig).toEqual({ responseLanguage: 'zh' });
    expect(snapshot.contextMessages).toContainEqual(expect.objectContaining({ content: 'parent message' }));
    expect(snapshot.conversationRows).toEqual([expect.objectContaining({ content: 'persist me' })]);
    expect(manager.get(sideChat.id, 'tab-1').status).toBe('promoting');
    expect(() => manager.beginPromotion(sideChat.id, 'tab-1')).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    await expect(manager.dispose(sideChat.id, 'tab-1')).rejects.toMatchObject({ code: 'CONFLICT' });
    manager.cancelPromotion(sideChat.id, 'tab-1');
    expect(manager.get(sideChat.id, 'tab-1').status).toBe('idle');
    await manager.disposeAll();
  });

  it('rejects promotion of an empty side chat', async () => {
    const manager = createManager();
    const sideChat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'tab-1' });

    expect(() => manager.beginPromotion(sideChat.id, 'tab-1'))
      .toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    await manager.disposeAll();
  });

  it('extends only on explicit activity and removes expired side chats', async () => {
    let now = 1_000;
    const manager = createManager({ now: () => now });
    const sideChat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'tab-1' });

    now = 1_500;
    const seen = manager.heartbeat(sideChat.id, 'tab-1');
    expect(seen.expiresAt).toBe(sideChat.expiresAt);
    expect(seen.lastActiveAt).toBe(sideChat.lastActiveAt);
    expect(seen.lastSeenAt).not.toBe(sideChat.lastSeenAt);
    manager.updateConfig(sideChat.id, 'tab-1', { modelRef: 'openai/changed' });
    expect(manager.get(sideChat.id, 'tab-1').expiresAt).toBe(sideChat.expiresAt);
    const refreshed = manager.extend(sideChat.id, 'tab-1');
    expect(Date.parse(refreshed.expiresAt!)).toBe(2_500);
    now = 2_499;
    await expect(manager.sweepExpired()).resolves.toBe(0);
    now = 2_500;
    await expect(manager.sweepExpired()).resolves.toBe(1);
    expect(() => manager.get(sideChat.id, 'tab-1')).toThrowError(SideChatError);
  });

  it('rejects missing parents and oversized or malformed selections', async () => {
    const manager = createManager();
    await expect(manager.create({ parentConversationId: 'missing', clientInstanceId: 'tab-1' }))
      .rejects.toMatchObject({ code: 'PARENT_NOT_FOUND' });
    await expect(manager.create({
      parentConversationId: metadata().key,
      clientInstanceId: 'tab-1',
      selections: [{ id: 'bad', type: 'file-range', path: 'a.ts', startLine: 2, endLine: 1, text: 'x' }],
    })).rejects.toThrow('endLine must be >= startLine');
    await manager.disposeAll();
  });
  it('rejects expired reads and writes before the sweep, without disclosing the reason to other clients', async () => {
    let now = 0;
    const onExpired = vi.fn();
    const onBeforeDispose = vi.fn();
    const manager = createManager({ now: () => now, options: { onExpired, onBeforeDispose } });
    const chat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'owner' });
    now = 1000;
    expect(() => manager.heartbeat(chat.id, 'other')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(onExpired).not.toHaveBeenCalled();
    for (const request of [() => manager.heartbeat(chat.id, 'owner'), () => manager.extend(chat.id, 'owner'),
      () => manager.getRuntime(chat.id, 'owner'), () => manager.setStatus(chat.id, 'owner', 'running')]) {
      expect(request).toThrow(expect.objectContaining({ code: 'EXPIRED', reason: 'idle' }));
    }
    expect(onExpired).toHaveBeenCalledOnce();
    expect(onBeforeDispose).toHaveBeenCalledOnce();
    await manager.disposeAll();
  });

  it('updates next-turn config while preserving the active run configuration', async () => {
    const manager = createManager();
    const chat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'owner' });
    manager.setStatus(chat.id, 'owner', 'running', 'run-1');
    const activeConfig = manager.get(chat.id, 'owner').config;
    const next = manager.updateConfig(chat.id, 'owner', { modelRef: 'openai/changed', thinkingLevel: 'low' });
    expect(next).toMatchObject({ status: 'running', runId: 'run-1', config: { modelRef: 'openai/changed', thinkingLevel: 'low' } });
    expect(activeConfig).toEqual(chat.config);
    expect(activeConfig).not.toEqual(next.config);
    manager.setStatus(chat.id, 'owner', 'idle');
    expect(manager.get(chat.id, 'owner').config).toEqual(next.config);
    await manager.disposeAll();
  });

  it('keeps long runs alive, then starts a full idle window when the run finishes', async () => {
    let now = 0;
    const manager = createManager({ now: () => now });
    const chat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'owner' });
    manager.setStatus(chat.id, 'owner', 'running', 'run-1');
    now = 100_000;
    await expect(manager.sweepExpired()).resolves.toBe(0);
    expect(manager.get(chat.id, 'owner')).toMatchObject({ expiresAt: null, runId: 'run-1' });
    manager.setStatus(chat.id, 'owner', 'idle');
    expect(manager.get(chat.id, 'owner').expiresAt).toBe(new Date(101_000).toISOString());
    now = 101_000;
    await expect(manager.sweepExpired()).resolves.toBe(1);
    await manager.disposeAll();
  });

  it.each(['waiting-input', 'waiting-approval'] as const)('expires %s even though a run is still open', async (status) => {
    let now = 0;
    const manager = createManager({ now: () => now });
    const chat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'owner' });
    manager.setStatus(chat.id, 'owner', 'running');
    manager.setStatus(chat.id, 'owner', status);
    now = 500;
    manager.extend(chat.id, 'owner');
    now = 1500;
    expect(() => manager.get(chat.id, 'owner')).toThrow(expect.objectContaining({ code: 'EXPIRED', reason: 'waiting' }));
    await manager.disposeAll();
  });

  it('reserves capacity while parent context loads and releases reservations on failure', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const load = vi.fn(async () => { await gate; return []; });
    const manager = createManager({ maxPerClient: 1, options: { loadParentMessages: load } });
    const first = manager.create({ parentConversationId: metadata().key, clientInstanceId: 'owner' });
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
    await expect(manager.create({ parentConversationId: metadata().key, clientInstanceId: 'owner' })).rejects.toMatchObject({ code: 'LIMIT_REACHED' });
    release();
    await first;
    await manager.disposeAll();
    const failed = createManager({ maxPerClient: 1 });
    await expect(failed.create({ parentConversationId: 'missing', clientInstanceId: 'owner' })).rejects.toThrow();
    await expect(failed.create({ parentConversationId: metadata().key, clientInstanceId: 'owner' })).resolves.toHaveProperty('id');
    await failed.disposeAll();
  });

  it('bounds expired reason records and removes them after their retention window', async () => {
    let now = 0;
    const manager = createManager({ now: () => now });
    let first = '';
    let latest = '';
    for (let i = 0; i < 502; i++) {
      const chat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'owner' });
      first ||= chat.id;
      latest = chat.id;
      now += 1000;
      await manager.sweepExpired();
    }
    expect(() => manager.get(first, 'owner')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => manager.get(latest, 'owner')).toThrow(expect.objectContaining({ code: 'EXPIRED' }));
    now += 30 * 60_000;
    expect(() => manager.get(latest, 'owner')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    await manager.disposeAll();
  });

  it('switches the executing agent while idle and rejects switching while running', async () => {
    const manager = createManager();
    const chat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'owner' });
    expect(chat.config.agentId).toBe('main');

    const switched = await manager.patchConfig(chat.id, 'owner', { agentId: 'coder', modelRef: 'openai/gpt-5' });
    expect(switched.config.agentId).toBe('coder');

    manager.setStatus(chat.id, 'owner', 'running', 'run-1');
    await expect(manager.patchConfig(chat.id, 'owner', { agentId: 'main' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    await manager.disposeAll();
  });

  it('lists active side chats for a client, filters by parent, sweeps expired, and derives preview/parentTitle', async () => {
    let now = 1000;
    const parentA = { ...metadata(), key: 'parent-a', name: 'Browser CodeAct' };
    const parentB = { ...metadata(), key: 'parent-b', name: 'Gateway Plan' };
    const manager = createManager({
      now: () => now,
      maxPerClient: 5,
      options: {
        idleTtlMs: 2000,
        getParentMetadata: async (key) => (key === 'parent-a' ? parentA : key === 'parent-b' ? parentB : null),
      },
    });
    try {
      const first = await manager.create({
        parentConversationId: 'parent-a',
        clientInstanceId: 'mobile-1',
        selections: [{ id: 'sel-1', type: 'text', text: 'Online-Mind2Web requires HF_TOKEN' }],
      });
      now = 1500;
      const second = await manager.create({
        parentConversationId: 'parent-b',
        clientInstanceId: 'mobile-1',
      });
      await manager.create({
        parentConversationId: 'parent-a',
        clientInstanceId: 'other-client',
      });
      manager.getRuntime(second.id, 'mobile-1').openSessionManager('/tmp').appendMessage({
        role: 'user',
        content: [{ type: 'text', text: 'Compare WebVoyager vs Mind2Web' }],
        timestamp: 1500,
      });

      const all = await manager.listByClient('mobile-1');
      expect(all.limit).toBe(5);
      expect(all.sideChats.map((item) => item.id)).toEqual([second.id, first.id]);
      expect(all.sideChats[0]).toMatchObject({
        id: second.id,
        parentTitle: 'Gateway Plan',
        preview: 'Compare WebVoyager vs Mind2Web',
        messageCount: 1,
      });
      expect(all.sideChats[1]).toMatchObject({
        id: first.id,
        parentTitle: 'Browser CodeAct',
        preview: 'Online-Mind2Web requires HF_TOKEN',
        messageCount: 0,
      });

      const filtered = await manager.listByClient('mobile-1', 'parent-a');
      expect(filtered.sideChats.map((item) => item.id)).toEqual([first.id]);

      now = 3200; // expires first (created 1000 + 2000 = 3000), keeps second (created 1500 + 2000 = 3500)
      const afterSweep = await manager.listByClient('mobile-1');
      expect(afterSweep.sideChats.map((item) => item.id)).toEqual([second.id]);
    } finally {
      await manager.disposeAll();
    }
  });

  it('disposes side chats by parent conversation and frees per-client quota slots', async () => {
    const parentA = { ...metadata(), key: 'parent-a', name: 'Deleted Parent' };
    const parentB = { ...metadata(), key: 'parent-b', name: 'Remaining Parent' };
    const manager = createManager({
      maxPerClient: 1,
      options: {
        getParentMetadata: async (key) => (key === 'parent-a' ? parentA : key === 'parent-b' ? parentB : null),
      },
    });
    try {
      const chatA = await manager.create({ parentConversationId: 'parent-a', clientInstanceId: 'client-1' });
      const chatB = await manager.create({ parentConversationId: 'parent-b', clientInstanceId: 'client-2' });

      await expect(manager.create({ parentConversationId: 'parent-b', clientInstanceId: 'client-1' }))
        .rejects.toMatchObject({ code: 'LIMIT_REACHED' });

      expect(await manager.disposeByParent('parent-a')).toBe(1);
      expect(() => manager.get(chatA.id, 'client-1')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(manager.get(chatB.id, 'client-2').id).toBe(chatB.id);

      const next = await manager.create({ parentConversationId: 'parent-b', clientInstanceId: 'client-1' });
      expect(next.parentConversationId).toBe('parent-b');
    } finally {
      await manager.disposeAll();
    }
  });

  it('defaults to 100 side chats per client without hitting the total capacity cap', async () => {
    const manager = createManager();
    try {
      for (let i = 0; i < 100; i++) {
        await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'tab-1' });
      }
      const listed = await manager.listByClient('tab-1');
      expect(listed.limit).toBe(100);
      expect(listed.sideChats).toHaveLength(100);
      await expect(manager.create({ parentConversationId: metadata().key, clientInstanceId: 'tab-1' }))
        .rejects.toMatchObject({ code: 'LIMIT_REACHED' });
    } finally {
      await manager.disposeAll();
    }
  });

  it('creates a side chat while the parent conversation first turn is still in progress', async () => {
    const manager = createManager({
      messages: [{ role: 'user', content: 'Send Slack greeting to qiaomin', timestamp: 1 }],
    });
    try {
      const sideChat = await manager.create({ parentConversationId: metadata().key, clientInstanceId: 'tab-1' });
      expect(sideChat.context.parentMessageCount).toBe(1);
      expect(manager.getMessages(sideChat.id, 'tab-1')).toEqual([]);
    } finally {
      await manager.disposeAll();
    }
  });

});
