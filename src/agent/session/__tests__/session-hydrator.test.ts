import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../config/schema.js';
import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { ExecutionEnvironmentStore } from '../../../execution-environments/store.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { SessionHydrator } from '../session-hydrator.js';

const CONVERSATION_ID = 'agent:main:webchat:default:direct:missing-environment';

const config = ConfigSchema.parse({});

describe('SessionHydrator execution environment safety', () => {
  let stateDir: string | undefined;

  beforeEach(async () => {
    stateDir = await mkdtemp(`${tmpdir()}/xopc-session-hydrator-`);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: `${stateDir}/xopc.db` });
    seedTestAgentCatalog({ agents: [{ id: 'main', workspace: '/tmp/xopc-default-workspace' }] });
  });

  afterEach(async () => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    if (stateDir) await rm(stateDir, { recursive: true, force: true });
  });

  it('fails closed instead of recreating a missing managed worktree root', async () => {
    const rootPath = `${stateDir}/missing-worktree`;
    const store = new ExecutionEnvironmentStore();
    const requested = store.create({
      id: 'missing-environment',
      kind: 'managed_worktree',
      rootPath,
      repositoryRoot: `${stateDir}/repository`,
      gitCommonDir: `${stateDir}/repository/.git`,
    });
    const provisioning = store.transition({
      environmentId: requested.id,
      expectedVersion: requested.version,
      toStatus: 'provisioning',
      reason: 'test provisioning',
    });
    const ready = store.transition({
      environmentId: requested.id,
      expectedVersion: provisioning.version,
      toStatus: 'ready',
      reason: 'test ready',
    });
    store.bind({ conversationId: CONVERSATION_ID, environmentId: ready.id });

    const setSessionWorkspaceOverride = vi.fn();
    const hydrator = new SessionHydrator({
      sessionConfigStore: { get: vi.fn(async () => null) } as never,
      agentManager: { setSessionWorkspaceOverride } as never,
      modelManager: {} as never,
      getConfig: () => config,
    });

    await expect(hydrator.workspace(CONVERSATION_ID)).rejects.toThrow(/root is unavailable/);
    expect(setSessionWorkspaceOverride).not.toHaveBeenCalled();
    expect(existsSync(rootPath)).toBe(false);
  });

  it('does not leak external agent bare model overrides into ModelManager', async () => {
    seedTestAgentCatalog({
      agents: [
        { id: 'main', enabled: true },
        { id: 'agy-1', enabled: true, execution: { kind: 'agy' } },
      ],
    });
    const externalConv = createConversation({ agentId: 'agy-1' }, stateDir!);
    const builtInConv = createConversation({ agentId: 'main' }, stateDir!);

    const restoreSessionModel = vi.fn();
    const clearSessionModelOverride = vi.fn();
    const hydrator = new SessionHydrator({
      sessionConfigStore: {
        get: vi.fn(async (id: string) =>
          id === externalConv.key
            ? { modelOverride: 'gemini-4-neon', fixedModel: true }
            : { modelOverride: 'openai/gpt-6-sol', fixedModel: true },
        ),
      } as never,
      agentManager: {} as never,
      modelManager: { restoreSessionModel, clearSessionModelOverride } as never,
      getConfig: () => config,
    });

    await hydrator.model(externalConv.key);
    expect(restoreSessionModel).not.toHaveBeenCalled();
    expect(clearSessionModelOverride).toHaveBeenCalledWith(externalConv.key);

    await hydrator.model(builtInConv.key);
    expect(restoreSessionModel).toHaveBeenCalledWith(builtInConv.key, 'openai/gpt-6-sol', true);
  });

  it('skips built-in model thinking validation for external agent sessions', async () => {
    seedTestAgentCatalog({
      agents: [
        { id: 'main', enabled: true },
        { id: 'agy-1', enabled: true, execution: { kind: 'agy' } },
      ],
    });
    const externalConv = createConversation({ agentId: 'agy-1' }, stateDir!);

    const getResolvedModelForSession = vi.fn(() => {
      throw new Error('No built-in provider configured');
    });
    const setThinkingLevel = vi.fn();
    const hydrator = new SessionHydrator({
      sessionConfigStore: {
        get: vi.fn(async () => ({ modelOverride: 'gemini-4-neon', fixedModel: true, thinkingLevel: 'xhigh' })),
      } as never,
      agentManager: { setThinkingLevel } as never,
      modelManager: { getResolvedModelForSession } as never,
      getConfig: () => config,
    });

    await expect(hydrator.thinking(externalConv.key, 'xhigh')).resolves.toBeUndefined();
    expect(getResolvedModelForSession).not.toHaveBeenCalled();
    expect(setThinkingLevel).not.toHaveBeenCalled();
  });
});
