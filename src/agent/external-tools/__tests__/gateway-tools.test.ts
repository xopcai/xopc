import { Value } from '@sinclair/typebox/value';
import { describe, expect, it, vi } from 'vitest';

import { createExternalToolGatewayTools, EXTERNAL_TOOL_NAMES } from '../gateway-tools.js';
import { EXTERNAL_TOOL_SOURCES, type ExternalToolProvider } from '../types.js';
import { connectionCandidates } from '../../../connectors/connection-candidates.js';

vi.mock('../../../connectors/connection-candidates.js', () => ({
  connectionCandidates: vi.fn(() => []),
  resolveConnectionCandidate: vi.fn(),
}));

describe('external tool discovery gateway', () => {
  const contract = {
    toolRef: 'cli:wecom-workspace:doc.search', source: 'cli' as const,
    namespace: 'wecom-workspace', title: 'doc.search',
    summary: 'Search WeCom documents', description: 'Search WeCom documents',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  };
  const setup = () => {
    const cli: ExternalToolProvider = {
      source: 'cli', search: vi.fn(async () => [contract]),
      describe: vi.fn(async ref => ref === contract.toolRef ? contract : undefined),
      execute: vi.fn(async () => ({ content: [], details: {} })),
    };
    const tools = createExternalToolGatewayTools([cli]);
    return { cli, search: tools.find(tool => tool.name === EXTERNAL_TOOL_NAMES.search)!,
      describe: tools.find(tool => tool.name === EXTERNAL_TOOL_NAMES.describe)! };
  };
  const payload = (result: Awaited<ReturnType<ReturnType<typeof setup>['search']['execute']>>) =>
    JSON.parse((result.content[0] as { text: string }).text);

  it.each([undefined, ['cli']] as const)('discovers and describes WeCom with sources=%j', async sources => {
    const tools = setup();
    const params = { query: 'wecom doc.search', ...(sources ? { sources: [...sources] } : {}) };
    expect(Value.Check(tools.search.parameters, params)).toBe(true);
    const found = payload(await tools.search.execute('search', params));
    expect(found.tools).toHaveLength(1);
    if (!sources) expect(found.searchScope).toBeUndefined();
    expect(found.tools[0].toolRef).toBe(contract.toolRef);
    expect(found.instruction).toContain('execute the requested read');
    expect(found.instruction).toContain('do not ask for another confirmation');
    expect(tools.cli.search).toHaveBeenCalledWith('wecom doc.search');
    const described = payload(await tools.describe.execute('describe', { toolRefs: [found.tools[0].toolRef] }));
    expect(described.tools[0]).toMatchObject({ toolRef: contract.toolRef, inputSchema: contract.inputSchema });
    expect(described.tools[0].revision).toBeTruthy();
  });

  it('respects explicit filters and finds CLI tools when the filter is removed', async () => {
    const tools = setup();
    const filtered = payload(await tools.search.execute('search', {
      query: 'wecom doc.search', sources: ['mcp', 'composio', 'extension', 'endpoint'],
    }));
    expect(filtered.tools).toEqual([]);
    expect(filtered.searchScope.excludedSources).toContain('cli');
    expect(filtered.searchScope.instruction).toContain('Retry without sources');
    expect(tools.cli.search).not.toHaveBeenCalled();
    expect(payload(await tools.search.execute('retry', { query: 'wecom doc.search' })).tools).toHaveLength(1);
  });

  it('reports omitted CLI even when another source returns unrelated tools', async () => {
    const other: ExternalToolProvider = {
      source: 'composio',
      search: async () => [{ toolRef: 'composio:gmail:list', source: 'composio', namespace: 'gmail', title: 'list drafts', summary: 'Gmail drafts' }],
      describe: async () => undefined, execute: async () => ({ content: [], details: {} }),
    };
    const search = createExternalToolGatewayTools([other]).find(tool => tool.name === EXTERNAL_TOOL_NAMES.search)!;
    const found = payload(await search.execute('search', { query: 'Feishu Lark docs list documents drive files', sources: ['mcp', 'composio', 'extension', 'endpoint'] }));
    expect(found.tools).toHaveLength(1);
    expect(found.searchScope.excludedSources).toContain('cli');
    expect(found.searchScope.instruction).toContain('Results from other apps');
  });

  it('directs the agent to the connection flow when an app is available but disconnected', async () => {
    const provider: ExternalToolProvider = {
      source: 'composio', search: async () => [],
      connectionCandidates: async () => [{
        candidateRef: 'composio-clickup', source: 'composio', label: 'ClickUp',
        summary: 'Connect ClickUp', capabilities: ['tools'], reason: 'not_connected',
      }],
      describe: async () => undefined, execute: async () => ({ content: [], details: {} }),
    };
    const search = createExternalToolGatewayTools([provider]).find(tool => tool.name === EXTERNAL_TOOL_NAMES.search)!;
    const found = payload(await search.execute('search', { query: 'ClickUp list my tasks' }));

    expect(found.connectionCandidates).toEqual([
      expect.objectContaining({ candidateRef: 'composio-clickup' }),
    ]);
    expect(found.instruction).toContain('xopc_require_connection');
    expect(found.instruction).toContain('Prefer a relevant connection candidate');
    expect(found.instruction).toContain('no suitable connection route remains');
  });

  it('advertises every registered source and recommends searching without a filter', () => {
    const { search } = setup();
    for (const source of EXTERNAL_TOOL_SOURCES) expect(search.description).toContain(source);
    expect(search.description).toContain('WeCom');
    expect(search.description).toContain('retry without sources');
    expect(search.description).toContain('xopc_require_connection');
    expect(search.parameters.properties.sources.description).toContain('Omit to search all sources');
  });

  it('does not treat a catalog match with no tools as proof of missing authorization', async () => {
    vi.mocked(connectionCandidates).mockReturnValueOnce([{
      candidateRef: 'composio-slack', label: 'Slack', capabilities: ['tools'],
    }]);
    const search = createExternalToolGatewayTools([]).find(tool => tool.name === EXTERNAL_TOOL_NAMES.search)!;
    const found = payload(await search.execute('search', { query: 'Slack messages' }));
    expect(found.tools).toEqual([]);
    expect(found.connectionCandidates).toHaveLength(1);
    expect(found.instruction).toContain('does not prove the account is disconnected');
    expect(found.instruction).not.toContain('app is available but is not connected');
    expect(found.instruction).toContain('automatic continuation');
  });

  it('suppresses Composio Slack candidate when native Slack channel or extension tools are active', async () => {
    const extensionProvider: ExternalToolProvider = {
      source: 'extension',
      search: async () => [{
        toolRef: 'extension:slack:slack_read_messages',
        source: 'extension',
        namespace: 'slack',
        title: 'Slack Read Messages',
        summary: 'Read messages in a Slack channel',
      }],
      describe: async () => undefined,
      execute: async () => ({ content: [], details: {} }),
    };
    const composioProvider: ExternalToolProvider = {
      source: 'composio',
      search: async () => [],
      connectionCandidates: async () => [{
        candidateRef: 'composio-slack',
        source: 'composio',
        label: 'Slack',
        summary: 'Connect Slack',
        capabilities: ['messages.search'],
        reason: 'not_connected',
      }],
      describe: async () => undefined,
      execute: async () => ({ content: [], details: {} }),
    };
    vi.mocked(connectionCandidates).mockReturnValueOnce([{
      candidateRef: 'composio-slack', label: 'Slack', capabilities: ['messages.search'],
    }]);
    const search = createExternalToolGatewayTools(
      [extensionProvider, composioProvider],
      undefined,
      () => ({ channels: { slack: { enabled: true, botToken: 'xoxb-test' } } } as never),
    ).find(tool => tool.name === EXTERNAL_TOOL_NAMES.search)!;
    const found = payload(await search.execute('search', { query: 'Slack messages' }));
    expect(found.tools).toEqual([
      expect.objectContaining({ toolRef: 'extension:slack:slack_read_messages' }),
    ]);
    expect(found.connectionCandidates).toEqual([]);
  });
});
