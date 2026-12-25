import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return {
    agents: vi.fn(), models: vi.fn(), config: vi.fn(), draft: vi.fn(), setModel: vi.fn(),
    inputState: vi.fn(), retryPreparation: vi.fn(), rememberModel: vi.fn(), request: vi.fn(),
    interactionPolicy: vi.fn(), updateInteractionPolicy: vi.fn(), revokeApprovalGrant: vi.fn(),
  };
});
vi.mock('../entry/src/main/ets/repository/chatRepository.ets', () => ({ XopcChatRepository: class {
  agents = mock.agents; models = mock.models; config = mock.config; draft = mock.draft; setModel = mock.setModel; inputState = mock.inputState;
  retryPreparation = mock.retryPreparation;
  rememberModel = mock.rememberModel;
  interactionPolicy = mock.interactionPolicy;
  updateInteractionPolicy = mock.updateInteractionPolicy;
  revokeApprovalGrant = mock.revokeApprovalGrant;
} }));
vi.mock('../entry/src/main/ets/service/secureStore.ets', () => ({
  XopcSecureStore: class {
    read = vi.fn(async () => undefined);
    write = vi.fn(async () => {});
    remove = vi.fn(async () => {});
  },
  utf8: (value: string) => new TextEncoder().encode(value),
}));
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: { request: mock.request } }));
import { XopcChatOptionsViewModel } from '../entry/src/main/ets/viewmodel/chatOptionsViewModel.ets';
import { XopcChatModelCache } from '../entry/src/main/ets/service/chatModelCache.ets';
import { XopcSecureStore } from '../entry/src/main/ets/service/secureStore.ets';
describe('chat options and preparation', () => {
  beforeEach(() => {
    vi.resetAllMocks(); vi.useFakeTimers(); mock.agents.mockResolvedValue({ agents: [{ id: 'main', name: 'Main' }], defaultId: 'main' });
    mock.models.mockResolvedValue({ models: [{ id: 'p/a', name: 'A' }, { id: 'p/b', name: 'B' }] });
    mock.config.mockResolvedValue({ model: 'p/a' }); mock.draft.mockResolvedValue(undefined);
    mock.inputState.mockImplementation(async (id) => ({ conversationId: id }));
    mock.interactionPolicy.mockResolvedValue({ policy: { mode: 'default', access: 'configured', approvalTier: 'auto' }, approvalTier: 'auto', grants: [] });
  });
  afterEach(() => vi.useRealTimers());
  it('loads scoped models and does not change the displayed model after a failed save', async () => {
    const model = new XopcChatOptionsViewModel(); await model.load('one', 'main');
    expect(mock.models).toHaveBeenCalledWith('main'); expect(model.modelName('en')).toBe('A');
    mock.setModel.mockRejectedValue(new Error('save')); expect(await model.selectModel('p/b')).toBe(false);
    expect(model.modelId).toBe('p/a'); expect(model.error).toBe('save'); model.dispose();
  });
  it('switches a failed Worktree preparation while keeping the original queued input', async () => {
    const model = new XopcChatOptionsViewModel();
    const preparation = { operationId: 'operation', revision: 3, state: 'preparation_failed', executionMode: 'managed_worktree' };
    mock.inputState.mockResolvedValue({ conversationId: 'one', preparation });
    await model.load('one');
    expect(model.preparationError).toBe('SESSION_PREPARATION_FAILED');
    mock.retryPreparation.mockResolvedValue(undefined);
    mock.inputState.mockResolvedValue({ conversationId: 'one', preparation: {
      ...preparation, state: 'preparing', executionMode: 'local_checkout',
    } });
    await model.retryPreparation(true);
    expect(mock.retryPreparation).toHaveBeenCalledExactlyOnceWith('one', 'operation', 3, 'local_checkout');
    expect(model.preparation?.executionMode).toBe('local_checkout');
    expect(model.preparationError).toBe('');
    model.dispose();
  });
  it('remembers the selected model for this agent only after Gateway confirmation', async () => {
    const model = new XopcChatOptionsViewModel(); mock.config.mockResolvedValueOnce({ model: 'p/a', thinkingLevel: 'high' });
    await model.load('one', 'main'); expect(await model.selectModel('p/b')).toBe(true);
    expect(mock.rememberModel).toHaveBeenCalledWith('main', 'p/b', 'high'); model.dispose();
  });
  it('saves the assistant conversation model and thinking with the latest config revision', async () => {
    mock.models.mockResolvedValue({ models: [
      { id: 'p/a', name: 'A' },
      { id: 'p/b', name: 'B', thinking: { mode: 'levels', options: ['low', 'high'], initialValue: 'low' } },
    ] });
    mock.config.mockResolvedValue({ model: 'p/a', thinkingLevel: 'off', configVersion: 7 });
    mock.setModel.mockResolvedValueOnce({ model: 'p/b', thinkingLevel: 'low', configVersion: 8 });
    mock.setModel.mockResolvedValueOnce({ model: 'p/b', thinkingLevel: 'high', configVersion: 9 });
    const model = new XopcChatOptionsViewModel();
    await model.load('assistant-chat', 'assistant-agent');
    expect(await model.selectModel('p/b', false)).toBe(true);
    expect(await model.selectThinking('high', false)).toBe(true);
    expect(mock.setModel).toHaveBeenNthCalledWith(1, 'assistant-chat', 'p/b', 'low', 7);
    expect(mock.setModel).toHaveBeenNthCalledWith(2, 'assistant-chat', 'p/b', 'high', 8);
    expect(mock.rememberModel).not.toHaveBeenCalled();
    expect(model.thinkingLevel).toBe('high');
    model.dispose();
  });
  it('keeps the local draft config frozen while catalogs load instead of querying a nonexistent server session', async () => {
    mock.draft.mockResolvedValueOnce({ conversationId: 'draft', createdAt: '2026-09-27T00:00:00.000Z', creation: {
      agentId: 'main', projectId: null, execution: null, temporary: false, model: 'p/b', thinkingLevel: 'high',
    } });
    const model = new XopcChatOptionsViewModel(); await model.load('draft', 'main');
    expect(mock.config).not.toHaveBeenCalled(); expect(model.modelId).toBe('p/b'); expect(model.error).toBe(''); model.dispose();
  });
  it('rejects old conversation model/config results', async () => {
    let finish!: (value: unknown) => void; mock.config.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const model = new XopcChatOptionsViewModel(); const old = model.load('old');
    await vi.advanceTimersByTimeAsync(0); mock.config.mockResolvedValueOnce({ model: 'p/b' });
    await model.load('new'); finish({ model: 'p/a' }); await old; expect(model.modelId).toBe('p/b'); model.dispose();
  });
  it('polls while active and stops when the root is covered by a detail', async () => {
    const model = new XopcChatOptionsViewModel(); await model.load('one'); mock.inputState.mockClear();
    await vi.advanceTimersByTimeAsync(15000); expect(mock.inputState).toHaveBeenCalledOnce(); model.pause(); mock.inputState.mockClear();
    await vi.advanceTimersByTimeAsync(30000); expect(mock.inputState).not.toHaveBeenCalled(); model.dispose();
  });
  it('falls back to catalog default when agent config is blank or fails, and tolerates agents failure', async () => {
    mock.agents.mockRejectedValueOnce(new Error('agents down'));
    mock.models.mockResolvedValueOnce({ defaultId: 'anthropic/claude-sonnet-4-6', models: [{ id: 'anthropic/claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }] });
    mock.config.mockRejectedValueOnce(new Error('config down'));
    const model = new XopcChatOptionsViewModel();
    await model.load('one', 'main');
    expect(model.modelId).toBe('anthropic/claude-sonnet-4-6');
    expect(model.modelName('zh')).toBe('Claude Sonnet 4.6');
    expect(model.error).toBe('config down');

    mock.agents.mockResolvedValueOnce({ agents: [{ id: 'main', name: 'Main' }], defaultId: 'main' });
    mock.models.mockResolvedValueOnce({ defaultId: 'anthropic/claude-sonnet-4-6', models: [{ id: 'anthropic/claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }] });
    mock.config.mockResolvedValueOnce({ model: '   ', configVersion: 2 });
    const reload = model.load('one', 'main');
    expect(model.modelId).toBe('anthropic/claude-sonnet-4-6');
    await reload;
    expect(model.modelId).toBe('anthropic/claude-sonnet-4-6');
    expect(model.error).toBe('');
    model.dispose();
  });
  it('matches bare model IDs without provider prefix', async () => {
    mock.models.mockResolvedValueOnce({ models: [{ id: 'anthropic/claude-sonnet-4-6', name: 'Claude Sonnet 4.6' }] });
    mock.config.mockResolvedValueOnce({ model: 'claude-sonnet-4-6' });
    const model = new XopcChatOptionsViewModel();
    await model.load('one', 'main');
    expect(model.selectedModel()?.id).toBe('anthropic/claude-sonnet-4-6');
    expect(model.modelName('zh')).toBe('Claude Sonnet 4.6');
    model.dispose();
  });
  it('persists and restores per-conversation model and agent default across restarts', async () => {
    const bag = new Map<string, string>();
    const store = {
      read: async (key: string) => bag.get(key),
      write: async (key: string, value: string) => { bag.set(key, value); },
      remove: async (key: string) => { bag.delete(key); },
    } as unknown as XopcSecureStore;

    const cache1 = new XopcChatModelCache(store);
    await cache1.saveCatalog('gw-1', 'dev-1', 'main', 'openai/gpt-5', [
      { id: 'openai/gpt-5', name: 'GPT-5' },
      { id: 'anthropic/claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
    ]);
    await cache1.saveConversation('gw-1', 'dev-1', 'conv-a', 'anthropic/claude-sonnet-4-6', 'high', 'priority');

    // Synchronous hot peek works immediately.
    const hotA = cache1.peek('gw-1', 'dev-1', 'conv-a', 'main');
    expect(hotA?.modelId).toBe('anthropic/claude-sonnet-4-6');
    expect(hotA?.thinkingLevel).toBe('high');
    expect(hotA?.serviceTier).toBe('priority');

    // Fresh cache instance simulates cold start loading from disk.
    const cache2 = new XopcChatModelCache(store);
    const restoredA = await cache2.read('gw-1', 'dev-1', 'conv-a', 'main');
    expect(restoredA?.modelId).toBe('anthropic/claude-sonnet-4-6');
    expect(restoredA?.models).toHaveLength(2);

    // Unseen conversation on the same agent immediately gets the agent default.
    const unseenB = cache2.peek('gw-1', 'dev-1', 'conv-b', 'main');
    expect(unseenB?.modelId).toBe('openai/gpt-5');

    // Different gateway stays isolated.
    expect(await cache2.read('gw-2', 'dev-1', 'conv-a', 'main')).toBeUndefined();
  });

  it('loads and updates approval tier, plan mode, and remembered session grants', async () => {
    mock.interactionPolicy.mockResolvedValueOnce({
      policy: { mode: 'default', access: 'configured', approvalTier: 'auto' },
      approvalTier: 'auto',
      grants: [{ id: 'g1', signature: 'exec:pnpm:install', label: 'Allow `pnpm install *` this session' }],
    });
    const model = new XopcChatOptionsViewModel();
    await model.load('conv-approval', 'main');
    await vi.advanceTimersByTimeAsync(0);
    expect(model.approvalTier).toBe('auto');
    expect(model.approvalGrants).toHaveLength(1);
    expect(model.approvalSummary('zh')).toBe('替我审批 · 1 项已记住');
    expect(model.approvalSummary('en')).toBe('Approve for me · 1 remembered');

    mock.updateInteractionPolicy.mockResolvedValueOnce({
      policy: { mode: 'default', access: 'configured', approvalTier: 'full' },
      approvalTier: 'full',
      grants: [{ id: 'g1', signature: 'exec:pnpm:install', label: 'Allow `pnpm install *` this session' }],
    });
    expect(await model.selectApprovalTier('full')).toBe(true);
    expect(mock.updateInteractionPolicy).toHaveBeenCalledWith('conv-approval', { approvalTier: 'full' });
    expect(model.approvalTier).toBe('full');

    mock.updateInteractionPolicy.mockResolvedValueOnce({
      policy: { mode: 'plan', access: 'read-only', approvalTier: 'full' },
      approvalTier: 'full',
      grants: [],
    });
    expect(await model.setPlanMode(true)).toBe(true);
    expect(model.interactionMode).toBe('plan');
    expect(model.approvalSummary('zh')).toBe('只读规划');

    mock.revokeApprovalGrant.mockResolvedValueOnce([]);
    expect(await model.revokeApprovalGrant('all')).toBe(true);
    expect(mock.revokeApprovalGrant).toHaveBeenCalledWith('conv-approval', 'all');

    // Roll back on failure
    mock.updateInteractionPolicy.mockRejectedValueOnce(new Error('RUN_ACTIVE'));
    expect(await model.selectApprovalTier('ask')).toBe(false);
    expect(model.approvalTier).toBe('full');
    expect(model.approvalError).toBe('RUN_ACTIVE');
    model.dispose();
  });
});
