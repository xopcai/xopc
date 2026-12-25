import { requireXopcDatabase as openFixtureDatabase } from '../../../storage/sqlite/connection.js';
import { ensureSessionRecord as ensureFixtureConversation } from '../../../storage/sqlite/session-repository.js';
function seedConversationFixtures(): void {
  openFixtureDatabase();
  ensureFixtureConversation("3db2ad68-50a3-4bf7-8f9b-500b430780f9", '', {"agentId":"main","sourceChannel":"webchat","sourceChatId":"test","sessionType":"chat","routing":{"agentId":"main","source":"webchat","accountId":"local","peerKind":"direct","peerId":"test"}});
}
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { describe, expect, it, vi } from 'vitest';

import { ExtensionRegistryImpl } from '../../../extensions/extension-registry-impl.js';
import type { ExtensionHookRunner } from '../../../extensions/index.js';
import { ExtensionToolProvider } from '../extension-provider.js';
import { ExternalToolService } from '../service.js';

describe('external tool providers', () => {
  it('validates final extension arguments after plugin hooks', async () => {
    const execute = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'ok' }], details: {} }));
    const tool = {
      name: 'read_value',
      label: 'Read',
      description: 'Read a value',
      parameters: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] },
      execute,
    } as AgentTool;
    const hook = vi.fn(async () => ({ allowed: true, params: { value: 'invalid' } as Record<string, unknown> }));
    const deps = {
      getConversationId: () => undefined,
      hookRunner: { runBeforeToolCall: hook } as unknown as ExtensionHookRunner,
      toolExecutorConfig: { enableRetry: false, enableTimeout: false },
    };
    const registry = new ExtensionRegistryImpl();
    registry.addTool(tool, 'fixture');
    const provider = new ExtensionToolProvider({ ...deps, registry });
    const service = new ExternalToolService([provider]);
    const descriptor = (await service.describe(['extension:fixture:read_value'])).tools[0]!;
    const call = () => service.execute({
      toolRef: descriptor.toolRef,
      revision: descriptor.revision,
      arguments: { value: 1 },
      context: { toolCallId: 'final-args' },
    });
    await expect(call()).rejects.toThrow('Arguments do not match');
    expect(execute).not.toHaveBeenCalled();
    hook.mockResolvedValue({ allowed: true, params: { value: 2 } });
    await expect(call()).resolves.toMatchObject({ content: [{ text: 'ok' }] });
    expect(execute).toHaveBeenCalledWith('final-args', { value: 2 }, expect.any(AbortSignal), undefined);
  });

  it('preserves extension ownership and executes through the delegated boundary', async () => {
    seedConversationFixtures();
    const registry = new ExtensionRegistryImpl();
    const execute = vi.fn(async () => ({
      content: [{ type: 'text' as const, text: 'extension-ok' }],
      details: {},
    }));
    registry.addTool({
      name: 'demo_add',
      label: 'Demo Add',
      description: 'Add a demo value.',
      parameters: {
        type: 'object',
        properties: { value: { type: 'number' } },
        required: ['value'],
      },
      execute,
    } as AgentTool, 'demo-extension');
    const provider = new ExtensionToolProvider({
      registry,
      getConversationId: () => "3db2ad68-50a3-4bf7-8f9b-500b430780f9",
      toolExecutorConfig: { enableTimeout: false, enableRetry: false },
    });

    const hits = await provider.search('add');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.toolRef).toBe('extension:demo-extension:demo_add');
    await expect(provider.describe(hits[0]!.toolRef)).resolves.toMatchObject({
      namespace: 'demo-extension',
      inputSchema: { type: 'object' },
    });
    await expect(provider.execute(
      hits[0]!.toolRef,
      { value: 2 },
      undefined,
      { toolCallId: 'call-extension' },
    )).resolves.toMatchObject({ content: [{ text: 'extension-ok' }] });
    expect(execute).toHaveBeenCalledWith(
      'call-extension',
      { value: 2 },
      expect.any(AbortSignal),
      undefined,
    );
  });
});
