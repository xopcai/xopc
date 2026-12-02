import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { updateSessionConfig } from '../../../storage/sqlite/config-repository.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';

const { getAvailableModelsMock, isProviderConfiguredMock } = vi.hoisted(() => ({
  getAvailableModelsMock: vi.fn(async () => [] as Array<{ provider: string; id: string }>),
  isProviderConfiguredMock: vi.fn(async (_provider: string) => false),
}));

vi.mock('../../../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../providers/index.js')>();
  return {
    ...actual,
    getAvailableModels: getAvailableModelsMock,
    isProviderConfigured: isProviderConfiguredMock,
  };
});

import { resolveSideChatDefaultModelRef, resolveSideChatDefaultThinkingLevel } from '../defaults.js';

describe('Side chat defaults for external and built-in parents', () => {
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await mkdtemp(`${tmpdir()}/xopc-side-chat-defaults-`);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: `${stateDir}/xopc.db` });
    getAvailableModelsMock.mockReset().mockResolvedValue([]);
    isProviderConfiguredMock.mockReset().mockResolvedValue(false);
  });

  afterEach(async () => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    await rm(stateDir, { recursive: true, force: true });
  });

  it('uses the configured global built-in default instead of an external agent bare model', async () => {
    seedTestAgentCatalog({
      defaults: {
        models: { chat: { primary: 'google/gemini-4-neon', fallbacks: [] } },
      } as never,
      agents: [
        { id: 'main', enabled: true },
        { id: 'agy-1', enabled: true, execution: { kind: 'agy' } },
      ],
    });
    const externalConv = createConversation({ agentId: 'agy-1' }, stateDir);
    isProviderConfiguredMock.mockImplementation(async (provider) => provider === 'google');

    const getSessionModelRef = vi.fn(() => 'gemini-4-neon');
    const resolved = await resolveSideChatDefaultModelRef(externalConv.key, getSessionModelRef);

    expect(resolved).toBe('google/gemini-4-neon');
    expect(getSessionModelRef).not.toHaveBeenCalled();
  });

  it('falls back to the first configured built-in model when the global default is unconfigured', async () => {
    seedTestAgentCatalog({
      defaults: {
        models: { chat: { primary: 'openai/gpt-6-sol', fallbacks: [] } },
      } as never,
      agents: [
        { id: 'main', enabled: true },
        { id: 'agy-1', enabled: true, execution: { kind: 'agy' } },
      ],
    });
    const externalConv = createConversation({ agentId: 'agy-1' }, stateDir);
    isProviderConfiguredMock.mockResolvedValue(false);
    getAvailableModelsMock.mockResolvedValue([{ provider: 'anthropic', id: 'claude-sonnet-4-6' }]);

    const resolved = await resolveSideChatDefaultModelRef(externalConv.key, () => 'gemini-4-neon');

    expect(resolved).toBe('anthropic/claude-sonnet-4-6');
  });

  it('returns empty string when no built-in default or configured model exists for an external parent', async () => {
    seedTestAgentCatalog({
      agents: [
        { id: 'main', enabled: true },
        { id: 'agy-1', enabled: true, execution: { kind: 'agy' } },
      ],
    });
    const externalConv = createConversation({ agentId: 'agy-1' }, stateDir);

    const resolved = await resolveSideChatDefaultModelRef(externalConv.key, () => 'gemini-4-neon');

    expect(resolved).toBe('');
  });

  it('keeps the canonical built-in session model for non-external parents', async () => {
    seedTestAgentCatalog({
      agents: [{ id: 'main', enabled: true }],
    });
    const builtInConv = createConversation({ agentId: 'main' }, stateDir);

    const resolved = await resolveSideChatDefaultModelRef(builtInConv.key, () => 'openai/gpt-6-sol');

    expect(resolved).toBe('openai/gpt-6-sol');
  });

  it('reads thinking level from session config for external parents without instantiating an embedded agent', () => {
    seedTestAgentCatalog({
      agents: [
        { id: 'main', enabled: true },
        { id: 'agy-1', enabled: true, execution: { kind: 'agy' } },
      ],
    });
    const externalConv = createConversation({ agentId: 'agy-1' }, stateDir);
    updateSessionConfig(externalConv.key, { thinkingLevel: 'high' });

    const getSessionThinking = vi.fn(() => 'low' as const);
    expect(resolveSideChatDefaultThinkingLevel(externalConv.key, getSessionThinking)).toBe('high');
    expect(getSessionThinking).not.toHaveBeenCalled();
  });
});
