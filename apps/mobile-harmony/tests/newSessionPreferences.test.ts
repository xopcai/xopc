import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  request: vi.fn(),
  save: vi.fn(),
  read: vi.fn(),
  remove: vi.fn(),
  readCommand: vi.fn(),
  saveCommand: vi.fn(),
  clearCommand: vi.fn(),
  uuid: vi.fn(),
  turnClaim: vi.fn(),
  assertConnection: vi.fn(),
  gatewayId: 'gw-a',
  connection: 'connected',
  backing: new Map<string, string>(),
}));

vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: {
    request: mock.request,
    currentProfile: () => ({ gatewayId: mock.gatewayId, deviceId: 'dev-1' }),
    connectionRevision: () => 0,
    assertConnection: mock.assertConnection,
  },
}));
vi.mock('../entry/src/main/ets/service/realtimeClient.ets', () => ({
  realtimeClient: {
    currentTransportState: () => ({ phase: mock.connection, generation: 1, networkStatus: mock.connection === 'offline' ? 'offline' : 'online', attempt: 0 }),
    environment: () => undefined,
    turnClaim: mock.turnClaim,
    supportsClarificationV2: () => false,
  },
}));
vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({
  XopcDeviceCrypto: class {
    uuid() { return mock.uuid(); }
  },
}));
vi.mock('../entry/src/main/ets/service/secureStore.ets', () => ({
  XopcSecureStore: class {
    async read(key: string) { return mock.backing.get(key); }
    async write(key: string, value: string) { mock.backing.set(key, value); }
    async remove(key: string) { mock.backing.delete(key); }
  },
}));
vi.mock('../entry/src/main/ets/service/chatHistoryCache.ets', () => ({
  chatHistoryCache: { revision: () => 0 },
}));
vi.mock('../entry/src/main/ets/service/localSessionStore.ets', () => ({
  localSessionStore: {
    scope: () => `${mock.gatewayId}:dev-1`,
    read: mock.read,
    save: mock.save,
    remove: mock.remove,
    readCommand: mock.readCommand,
    saveCommand: mock.saveCommand,
    clearCommand: mock.clearCommand,
  },
}));
vi.mock('../entry/src/main/ets/service/transport.ets', () => ({
  XopcHttpError: class extends Error {
    status: number;
    body: string = '';
    constructor(status: number = 500) {
      super(`HTTP_${status}`);
      this.status = status;
    }
  },
}));

import { XopcChatRepository } from '../entry/src/main/ets/repository/chatRepository.ets';
import {
  chooseModelThinking,
  newSessionPreferences,
  parseNewSessionPreferences,
  resolveNewSessionAgentId,
  resolveProjectScope,
  thinkingForModel,
  XopcNewSessionPreferencesStore,
} from '../entry/src/main/ets/service/newSessionPreferences.ets';
import { XopcSecureStore } from '../entry/src/main/ets/service/secureStore.ets';
import { XopcHttpError } from '../entry/src/main/ets/service/transport.ets';

describe('Harmony new-session preferences & context preservation', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mock.backing.clear();
    mock.gatewayId = 'gw-a';
    mock.connection = 'connected';
    mock.uuid.mockReturnValue('draft-uuid-1');
    await newSessionPreferences.remove('gw-a');
    await newSessionPreferences.remove('gw-b');
  });

  it('resolves project and agent following the Web contract', () => {
    expect(resolveProjectScope(
      { kind: 'project', projectId: ' proj-a ' },
      { currentProjectId: 'curr', lastChatScope: { kind: 'project', projectId: 'last' } },
    )).toEqual({ kind: 'project', projectId: 'proj-a' });

    expect(resolveProjectScope(
      { kind: 'none' },
      { currentProjectId: 'curr', lastChatScope: { kind: 'project', projectId: 'last' } },
    )).toEqual({ kind: 'none' });

    expect(resolveProjectScope(
      { kind: 'inherit-current' },
      { currentProjectId: 'curr', lastChatScope: { kind: 'project', projectId: 'last' } },
    )).toEqual({ kind: 'project', projectId: 'curr' });

    expect(resolveProjectScope(
      { kind: 'remember-last' },
      { currentProjectId: 'curr', lastChatScope: { kind: 'project', projectId: 'last' } },
    )).toEqual({ kind: 'project', projectId: 'last' });

    expect(resolveNewSessionAgentId(
      { kind: 'inherit-current' },
      undefined,
      { currentAgentId: 'Research', projectDefaultAgentId: 'proj-agent', selectedAgentId: 'selected', defaultAgentId: 'main' },
    )).toBe('research');

    expect(resolveNewSessionAgentId(
      { kind: 'remember-last' },
      undefined,
      { projectDefaultAgentId: 'proj-agent', selectedAgentId: 'selected', defaultAgentId: 'main' },
    )).toBe('proj-agent');

    expect(resolveNewSessionAgentId(
      { kind: 'remember-last' },
      ' Coder ',
      { projectDefaultAgentId: 'proj-agent', selectedAgentId: 'selected', defaultAgentId: 'main' },
    )).toBe('coder');
  });

  it('persists per-gateway preferences and per-model thinking effort', async () => {
    const storeA = new XopcNewSessionPreferencesStore(new XopcSecureStore());
    await storeA.rememberSelectedAgent('gw-a', ' Coder ');
    await storeA.rememberLastChatScope('gw-a', ' proj-1 ');
    await storeA.rememberAgentModel('gw-a', 'Coder', 'openai/gpt-5', 'high');
    await storeA.rememberAgentModel('gw-a', 'coder', 'anthropic/claude', 'low');
    await storeA.rememberSelectedAgent('gw-b', 'writer');

    const reloaded = new XopcNewSessionPreferencesStore(new XopcSecureStore());
    const prefsA = await reloaded.read('gw-a');
    expect(prefsA.selectedAgentId).toBe('coder');
    expect(prefsA.lastChatScope).toEqual({ kind: 'project', projectId: 'proj-1' });
    expect(prefsA.modelByAgent.coder.modelRef).toBe('anthropic/claude');
    expect(thinkingForModel(prefsA.modelByAgent.coder, 'openai/gpt-5')).toBe('high');
    expect(thinkingForModel(prefsA.modelByAgent.coder, 'anthropic/claude')).toBe('low');

    const prefsB = await reloaded.read('gw-b');
    expect(prefsB.selectedAgentId).toBe('writer');
    expect(prefsB.lastChatScope).toEqual({ kind: 'none' });
    expect(prefsB.modelByAgent).toEqual({});

    expect(chooseModelThinking(['off', 'low', 'medium', 'high'], 'medium', 'low', 'high')).toBe('high');
    expect(chooseModelThinking(['off', 'low', 'medium'], 'medium', 'low', 'high')).toBe('low');
    expect(chooseModelThinking(['off', 'low'], 'low', 'high', undefined)).toBe('low');
    expect(parseNewSessionPreferences('{bad')).toEqual({ version: 1, modelByAgent: {}, lastChatScope: { kind: 'none' } });
  });

  it.each(['offline', 'backoff'])('opens remembered and inherited project drafts while %s', async state => {
    mock.connection = state;
    const repo = new XopcChatRepository();
    await repo.rememberSessionContext('research', 'proj-1');
    await repo.rememberModel('research', 'anthropic/claude', 'low');
    await expect(repo.createRemembered()).resolves.toBe('draft-uuid-1');
    mock.uuid.mockReturnValueOnce('draft-uuid-2');
    await expect(repo.create('proj-1', 'research')).resolves.toBe('draft-uuid-2');
    expect(mock.request).not.toHaveBeenCalled();
    expect(mock.save).toHaveBeenCalledTimes(2);
    for (const [draft] of mock.save.mock.calls) {
      expect(draft.creation).toMatchObject({
        projectId: 'proj-1', agentId: 'research', model: 'anthropic/claude', thinkingLevel: 'low',
      });
    }
  });

  it('restores remembered project, agent, and model in createRemembered and clears archived projects', async () => {
    const repo = new XopcChatRepository();
    await repo.rememberSessionContext('research', 'proj-1');
    await repo.rememberModel('coder', 'openai/gpt-5', 'high');
    await repo.rememberModel('research', 'anthropic/claude', 'low');

    // Active project with defaultAgentId + workspaceRoot wins for generic new chat.
    mock.request.mockResolvedValueOnce(JSON.stringify({
      project: { id: 'proj-1', name: 'App', status: 'active', defaultAgentId: 'coder', workspaceRoot: '/repo/app' },
    }));
    await repo.createRemembered();
    expect(mock.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        conversationId: 'draft-uuid-1',
        creation: expect.objectContaining({
          agentId: 'coder',
          projectId: 'proj-1',
          execution: { mode: 'local_checkout' },
          model: 'openai/gpt-5',
          thinkingLevel: 'high',
        }),
      }),
      'gw-a:dev-1',
    );

    // Explicit agent overrides project defaultAgentId while keeping project and that agent's model.
    mock.request.mockResolvedValueOnce(JSON.stringify({
      project: { id: 'proj-1', name: 'App', status: 'active', defaultAgentId: 'coder', workspaceRoot: '/repo/app' },
    }));
    await repo.createRemembered('research');
    expect(mock.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        creation: expect.objectContaining({
          agentId: 'research',
          projectId: 'proj-1',
          execution: { mode: 'local_checkout' },
          model: 'anthropic/claude',
          thinkingLevel: 'low',
        }),
      }),
      'gw-a:dev-1',
    );

    // 404 or archived project clears stale lastChatScope and falls back to remembered agent + model.
    mock.request.mockRejectedValueOnce(new XopcHttpError(404));
    await repo.createRemembered();
    expect(mock.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        creation: expect.objectContaining({
          agentId: 'research',
          projectId: null,
          execution: null,
          model: 'anthropic/claude',
          thinkingLevel: 'low',
        }),
      }),
      'gw-a:dev-1',
    );
    expect((await newSessionPreferences.read('gw-a')).lastChatScope).toEqual({ kind: 'none' });
  });

  it('persists lastConversation and lastChatTab per gateway across reloads and clears on match', async () => {
    const store = new XopcNewSessionPreferencesStore(new XopcSecureStore());
    await store.rememberLastConversation('gw-a', {
      id: ' conv-42 ',
      title: ' Release Plan ',
      agentId: ' Coder ',
      projectId: ' proj-2 ',
    });
    await store.rememberLastChatTab('gw-a', 'ada');
    await store.rememberSelectedAgent('gw-a', 'research');
    await store.updateLastConversationTitle('gw-a', 'conv-42', 'Release Plan v2');
    await store.clearLastConversation('gw-a', 'unrelated-conv');

    const reloaded = new XopcNewSessionPreferencesStore(new XopcSecureStore());
    const prefsA = await reloaded.read('gw-a');
    expect(prefsA.selectedAgentId).toBe('research');
    expect(prefsA.lastChatTab).toBe('ada');
    expect(prefsA.lastConversation).toEqual({
      id: 'conv-42',
      title: 'Release Plan v2',
      agentId: 'coder',
      projectId: 'proj-2',
    });

    const prefsB = await reloaded.read('gw-b');
    expect(prefsB.lastConversation).toBeUndefined();
    expect(prefsB.lastChatTab).toBeUndefined();

    // Clearing matching conversation updates hot cache immediately and persists removal.
    const clearPromise = reloaded.clearLastConversation('gw-a', 'conv-42');
    expect(reloaded.peek('gw-a')?.lastConversation).toBeUndefined();
    await clearPromise;

    const afterClear = new XopcNewSessionPreferencesStore(new XopcSecureStore());
    const clearedPrefs = await afterClear.read('gw-a');
    expect(clearedPrefs.lastConversation).toBeUndefined();
    expect(clearedPrefs.lastChatTab).toBe('ada');
  });
});
