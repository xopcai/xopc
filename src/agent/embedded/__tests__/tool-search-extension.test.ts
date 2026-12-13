import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition, ToolInfo } from '@earendil-works/pi-coding-agent';
import { Type } from '@sinclair/typebox';
import { describe, expect, it, vi } from 'vitest';

import type { ExternalDiscoveryParams, ExternalDiscoveryResult } from '../../external-tools/discovery.js';
import { ExternalToolService } from '../../external-tools/service.js';
import type { ExternalToolRegistry } from '../../external-tools/tool-registry.js';
import { createXopcToolSearchExtension, TOOL_DISCOVERY_STATE } from '../tool-search-extension.js';
import { setXopcToolMetadata } from '../tool-metadata.js';
import { xopcToolsToDefinitions } from '../xopc-tools-bridge.js';

function fixture(options: { nativeDiscovery?: boolean; externalDiscovery?: boolean; externalTimeoutMs?: number; external?: boolean;
  refreshNative?: () => Promise<AgentTool[]>; mcpSetup?: boolean } = {}) {
  const tools: AgentTool[] = ['web_search', 'xopc_tool_describe', 'xopc_tool_execute', ...(options.mcpSetup ? ['mcp_setup'] : [])].map(name => setXopcToolMetadata({
    name, label: name, description: name === 'web_search' ? 'Search WeCom documentation on the web' : name,
    parameters: Type.Object({}), execute: vi.fn(),
  }, { exposure: 'deferred' }));
  const definitions = xopcToolsToDefinitions(tools);
  let active: string[] = [];
  const appendEntry = vi.fn();
  const search = vi.fn(async (_params: ExternalDiscoveryParams) => ({
    tools: [{ toolRef: 'cli:wecom:doc.search', source: 'cli', namespace: 'wecom', title: 'doc.search', summary: 'WeCom documents' }],
    connectionCandidates: [], installCandidates: [], unavailableSources: [], selectedConnections: [],
  } as ExternalDiscoveryResult));
  const registry: ExternalToolRegistry = { service: new ExternalToolService([]), nativeSources: ['endpoint'], search, execute: vi.fn() };
  const api = {
    registerTool: (definition: ToolDefinition) => {
      const index = definitions.findIndex(tool => tool.name === definition.name);
      if (index < 0) definitions.push(definition); else definitions[index] = definition;
    },
    getAllTools: () => definitions as unknown as ToolInfo[],
    getActiveTools: () => [...active],
    setActiveTools: (names: string[]) => { active = [...new Set(names)].filter(name => definitions.some(tool => tool.name === name)); },
    appendEntry,
  } as unknown as ExtensionAPI;
  createXopcToolSearchExtension(tools, { ...options, registry: options.external === false ? undefined : registry })(api);
  const definition = definitions.find(tool => tool.name === 'tool_search')!;
  const call = async (input = { query: 'WeCom search', limit: 8 }, signal = new AbortController().signal) => {
    const result = await definition.execute('search', input, signal, undefined, {} as ExtensionToolContext);
    return JSON.parse((result.content[0] as { text: string }).text);
  };
  return { api, search, definition, call, appendEntry };
}

describe('unified tool_search', () => {
  it('loads a newly admitted device in the same turn and withdraws stale declarations on the next search', async () => {
    const device = setXopcToolMetadata({ name: 'device__temperature', label: 'Room temperature', description: 'Read room temperature sensor',
      parameters: Type.Object({}), execute: vi.fn() }, { exposure: 'deferred',
      external: { toolRef: 'endpoint:room:temperature', revision: 'revision-1', readOnly: false } });
    let available = [device];
    const f = fixture({ refreshNative: async () => available, external: false });
    expect(f.api.getActiveTools()).not.toContain(device.name);
    const first = await f.call({ query: 'room temperature', limit: 8 });
    expect(first.loadedTools).toContainEqual(expect.objectContaining({ name: device.name }));
    expect(f.api.getActiveTools()).toContain(device.name);
    available = [];
    const second = await f.call({ query: 'room temperature', limit: 8 });
    expect(second.loadedTools).toEqual([]);
    expect(f.api.getActiveTools()).not.toContain(device.name);
    expect(f.api.getAllTools().find(tool => tool.name === device.name)?.exposure).toBe('hidden');
  });
  it('loads native declarations, returns external references and makes describe/execute available', async () => {
    const f = fixture();
    const found = await f.call();
    expect(found.loadedTools).toEqual([expect.objectContaining({ name: 'web_search', nextAction: 'call' })]);
    expect(found.externalTools).toEqual([expect.objectContaining({ toolRef: 'cli:wecom:doc.search', nextAction: 'describe' })]);
    expect(f.api.getActiveTools()).toEqual(expect.arrayContaining(['web_search', 'xopc_tool_describe', 'xopc_tool_execute']));
    expect(f.api.getAllTools().some(tool => tool.name === 'doc.search')).toBe(false);
    expect(f.appendEntry).toHaveBeenCalledWith(TOOL_DISCOVERY_STATE, expect.objectContaining({ loaded: expect.any(Array) }));
    expect(f.definition.reachesTools?.({ query: 'WeCom' })).toBe('all');
    expect(f.definition.executionMode).toBe('sequential');
    expect(f.search.mock.calls[0][0]).not.toHaveProperty('sources');
  });

  it('review contract: an executable connector match is not an empty result', async () => {
    const f = fixture({ mcpSetup: true });
    const input = { query: 'doc.search', server: 'wecom', limit: 8 };
    const result = await f.call(input);
    expect(result.externalTools).toContainEqual(expect.objectContaining({ toolRef: 'cli:wecom:doc.search' }));
    expect(result.instruction).not.toContain('No matching tools found');
  });

  it('review contract: abort during automatic describe cancels tool discovery', async () => {
    const f = fixture();
    const abort = new AbortController();
    const spy = vi.spyOn(ExternalToolService.prototype, 'describe').mockImplementationOnce(async () => {
      abort.abort();
      return { tools: [], notFound: [] };
    });
    try {
      await expect(f.call({ query: 'WeCom search', limit: 8 }, abort.signal)).rejects.toThrow();
    } finally { spy.mockRestore(); }
  });
  it('retains connection candidates and account context without treating them as executable tools', async () => {
    const f = fixture();
    f.search.mockResolvedValueOnce({ tools: [], unavailableSources: [], installCandidates: [],
      connectionCandidates: [{ candidateRef: 'composio-gmail', label: 'Gmail', capabilities: ['email.search'] }],
      selectedConnections: [], waitingObjective: 'Find the weekly report',
      instruction: 'Use xopc_require_connection only when account authorization or selection is actually required.' } as ExternalDiscoveryResult);
    const found = await f.call({ query: 'weekly mail', limit: 8 });
    expect(found.externalTools).toEqual([]);
    expect(found.connectionCandidates[0].candidateRef).toBe('composio-gmail');
    expect(found.waitingObjective).toBe('Find the weekly report');
    expect(found.instruction).toContain('xopc_require_connection');
    expect(f.api.getActiveTools()).not.toContain('xopc_tool_execute');
  });

  it('offers named-service MCP discovery only when the setup tool and native discovery are available', async () => {
    const enabled = await fixture({ mcpSetup: true }).call();
    expect(enabled.instruction).toContain('call mcp_setup discover');
    expect((await fixture().call()).instruction).not.toContain('call mcp_setup discover');
    expect((await fixture({ mcpSetup: true, nativeDiscovery: false }).call()).instruction)
      .not.toContain('call mcp_setup discover');
  });

  it('preserves native results on connector failure and distinguishes a source error from no matches', async () => {
    const f = fixture();
    f.search.mockRejectedValueOnce(new Error('Directory offline'));
    const found = await f.call();
    expect(found.loadedTools[0].name).toBe('web_search');
    expect(found.sourceErrors).toEqual([{ source: 'connectors', message: 'Directory offline' }]);
    expect(found.instruction).toContain('do not prove missing authorization');
  });

  it('preserves an explicit external discovery denial while allowing native discovery', async () => {
    const f = fixture({ externalDiscovery: false });
    const found = await f.call();
    expect(found.loadedTools[0].name).toBe('web_search');
    expect(found.scope.connectors).toBe(false);
    expect(found.externalTools).toEqual([]);
    expect(f.search).not.toHaveBeenCalled();
  });

  it('bounds directory latency and does not lose native matches', async () => {
    const f = fixture({ externalTimeoutMs: 5 });
    f.search.mockImplementationOnce(() => new Promise(() => {}));
    const found = await f.call();
    expect(found.loadedTools).toHaveLength(1);
    expect(found.sourceErrors[0].message).toContain('timed out');
  });

  it('keeps a request worker connector-only and never restores native declarations', async () => {
    const f = fixture({ nativeDiscovery: false });
    const found = await f.call();
    expect(found.loadedTools).toEqual([]);
    expect(found.scope.native).toBe(false);
    expect(f.api.getActiveTools()).not.toContain('web_search');
    expect(found.externalTools).toHaveLength(1);
    expect(f.appendEntry).not.toHaveBeenCalled();
  });

  it('does not exceed the requested tool-result budget or overwrite active tools', async () => {
    const f = fixture();
    const found = await f.call({ query: 'WeCom', limit: 1 });
    expect(found.loadedTools.length + found.externalTools.length).toBeLessThanOrEqual(1);
    await f.call({ query: 'xopc_tool_describe', limit: 1 });
    expect(f.api.getActiveTools()).toContain('web_search');
  });

  it('aborts promptly without turning cancellation into a missing-capability result', async () => {
    const f = fixture();
    f.search.mockImplementationOnce(() => new Promise(() => {}));
    const controller = new AbortController();
    const promise = f.call(undefined, controller.signal);
    controller.abort(new Error('Cancelled by user'));
    await expect(promise).rejects.toThrow('Cancelled by user');
  });

  it.each([{ query: '', limit: 8 }, { query: 'mail', limit: 21 }, { query: 'mail', limit: 0 }])('rejects invalid discovery requests %j', async params => {
    const f = fixture();
    await expect(f.call(params)).rejects.toThrow('Tool search requires');
    expect(f.search).not.toHaveBeenCalled();
  });

  it('supports server-scoped search, compact browse mode, and Chinese-to-English MCP recall', async () => {
    const mcpDefs: ToolDefinition[] = [
      {
        name: 'mcp__github__create_issue',
        label: 'github/create_issue',
        description: 'Create a new issue in a GitHub repository',
        parameters: Type.Object({ owner: Type.String(), repo: Type.String(), title: Type.String() }),
        exposure: 'deferred',
        namespace: { name: 'mcp__github', aliases: ['github'], description: 'GitHub repositories and issues' },
        annotations: { readOnlyHint: false, destructiveHint: false },
        execute: vi.fn(),
      },
      {
        name: 'mcp__github__list_issues',
        label: 'github/list_issues',
        description: 'List issues in a GitHub repository',
        parameters: Type.Object({ owner: Type.String(), repo: Type.String() }),
        exposure: 'deferred',
        namespace: { name: 'mcp__github', aliases: ['github'], description: 'GitHub repositories and issues' },
        annotations: { readOnlyHint: true },
        execute: vi.fn(),
      },
      {
        name: 'mcp__linear__create_issue',
        label: 'linear/create_issue',
        description: 'Create a new issue in Linear',
        parameters: Type.Object({ teamId: Type.String(), title: Type.String() }),
        exposure: 'deferred',
        namespace: { name: 'mcp__linear', aliases: ['linear'], description: 'Linear issue tracking' },
        execute: vi.fn(),
      },
    ];
    const definitions = [...mcpDefs];
    let active: string[] = [];
    const api = {
      registerTool: (def: ToolDefinition) => {
        const idx = definitions.findIndex(t => t.name === def.name);
        if (idx < 0) definitions.push(def); else definitions[idx] = def;
      },
      getAllTools: () => definitions as unknown as ToolInfo[],
      getActiveTools: () => [...active],
      setActiveTools: (names: string[]) => { active = [...new Set(names)].filter(n => definitions.some(t => t.name === n)); },
      appendEntry: vi.fn(),
    } as unknown as ExtensionAPI;

    createXopcToolSearchExtension([], { externalDiscovery: false })(api);
    const searchDef = definitions.find(t => t.name === 'tool_search')!;
    const run = async (input: Record<string, unknown>) => {
      const res = await searchDef.execute('s', input, new AbortController().signal, undefined, {} as ExtensionToolContext);
      return JSON.parse((res.content[0] as { text: string }).text);
    };

    // Browse mode lists tools for github without activating any schemas.
    const browsed = await run({ server: 'github' });
    expect(browsed.mode).toBe('browse');
    expect(browsed.browsedTools.map((t: { name: string }) => t.name)).toEqual([
      'mcp__github__create_issue',
      'mcp__github__list_issues',
    ]);
    expect(active).toEqual([]);

    // Server-scoped Chinese query recalls the English GitHub create_issue tool and narrows reachesTools.
    expect(searchDef.reachesTools?.({ query: '新建工单', server: 'github' })).toEqual(['github', 'github', 'mcp__github']);
    const loaded = await run({ query: '新建工单', server: 'github', limit: 3 });
    expect(loaded.loadedTools[0]?.name).toBe('mcp__github__create_issue');
    expect(loaded.loadedTools.some((t: { name: string }) => t.name.includes('linear'))).toBe(false);
    expect(active).toContain('mcp__github__create_issue');
  });

  it('bounds active dynamic working set with LRU eviction while preserving recently used tools', async () => {
    const dynamicTools: ToolDefinition[] = Array.from({ length: 7 }, (_, i) => ({
      name: `mcp__svc__tool_${i + 1}`,
      label: `svc/tool_${i + 1}`,
      description: `Operation alpha${i + 1} for service svc`,
      parameters: Type.Object({}),
      exposure: 'deferred',
      namespace: { name: 'mcp__svc', aliases: ['svc'] },
      execute: vi.fn(),
    }));
    const definitions = [...dynamicTools];
    let active: string[] = ['read_file'];
    const listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
    const emit = (type: string, event: Record<string, unknown> = {}) => {
      for (const fn of listeners.get(type) ?? []) fn(event);
    };
    const api = {
      on: (type: string, fn: (event: Record<string, unknown>) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      registerTool: (def: ToolDefinition) => {
        const idx = definitions.findIndex(t => t.name === def.name);
        if (idx < 0) definitions.push(def); else definitions[idx] = def;
      },
      getAllTools: () => [{ name: 'read_file', exposure: 'direct', description: 'Read' }, ...definitions] as unknown as ToolInfo[],
      getActiveTools: () => [...active],
      setActiveTools: (names: string[]) => { active = [...new Set(names)]; },
      appendEntry: vi.fn(),
    } as unknown as ExtensionAPI;

    createXopcToolSearchExtension([], {
      externalDiscovery: false,
      maxActiveDynamicTools: 4,
      trimTargetDynamicTools: 3,
      recentTurnGrace: 2,
    })(api);
    const searchDef = definitions.find(t => t.name === 'tool_search')!;
    const run = async (query: string) => {
      const res = await searchDef.execute('s', { query, limit: 2 }, new AbortController().signal, undefined, {} as ExtensionToolContext);
      return JSON.parse((res.content[0] as { text: string }).text);
    };

    // Load tool_1 and tool_2 on turn 0; touch tool_1 on turn 3 so tool_2 is older LRU.
    await run('alpha1');
    await run('alpha2');
    emit('turn_start');
    await run('alpha3');
    emit('turn_start');
    await run('alpha4');
    emit('turn_start');
    emit('tool_call', { toolName: 'mcp__svc__tool_1' }); // bump tool_1 to turn 3
    // Exceed cap (4 -> 5 dynamic tools) on turn 3; tool_2 (last used turn 0) should be evicted, while read_file & tool_1 stay.
    const fifth = await run('alpha5');
    expect(fifth.evictedTools).toContain('mcp__svc__tool_2');
    expect(active).toContain('read_file');
    expect(active).toContain('mcp__svc__tool_1');
    expect(active).toContain('mcp__svc__tool_5');
    expect(active).not.toContain('mcp__svc__tool_2');
  });

  it('review contract: keeps tools across refresh, dynamically materializes resolvable CLI/Composio connector hits into direct-callable native tools', async () => {
    const definitions: ToolDefinition[] = [];
    let active: string[] = [];
    const executeConnector = vi.fn(async (_id, args) => ({
      content: [{ type: 'text' as const, text: `executed:${JSON.stringify(args)}` }],
      details: {},
    }));
    const provider = {
      source: 'cli' as const,
      search: vi.fn(async () => []),
      describe: vi.fn(async (ref: string) => ref === 'cli:wecom:doc.search' ? ({
        source: 'cli' as const,
        toolRef: 'cli:wecom:doc.search',
        namespace: 'wecom',
        title: 'doc.search',
        summary: 'Search WeCom docs',
        description: 'Search documents in WeCom workspace',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        annotations: { readOnlyHint: true },
        readOnly: true,
        batchRead: true,
      }) : undefined),
      execute: vi.fn(),
    };
    const service = new ExternalToolService([provider]);
    const registry: ExternalToolRegistry = {
      service,
      nativeSources: ['endpoint'],
      search: vi.fn(async () => ({
        tools: [{ toolRef: 'cli:wecom:doc.search', source: 'cli', namespace: 'wecom', title: 'doc.search', summary: 'Search WeCom docs' }],
        connectionCandidates: [],
        installCandidates: [],
        unavailableSources: [],
        selectedConnections: [],
      } as ExternalDiscoveryResult)),
      execute: executeConnector,
    };
    const api = {
      registerTool: (def: ToolDefinition) => {
        const idx = definitions.findIndex(t => t.name === def.name);
        if (idx < 0) definitions.push(def); else definitions[idx] = def;
      },
      getAllTools: () => definitions as unknown as ToolInfo[],
      getActiveTools: () => [...active],
      setActiveTools: (names: string[]) => { active = [...new Set(names)].filter(name => definitions.some(t => t.name === name)); },
      appendEntry: vi.fn(),
    } as unknown as ExtensionAPI;

    createXopcToolSearchExtension([], { registry, refreshNative: async () => [] })(api);
    const searchDef = definitions.find(t => t.name === 'tool_search')!;

    const first = JSON.parse((await searchDef.execute('s1', { query: 'wecom docs', limit: 5 }, new AbortController().signal, undefined, {} as ExtensionToolContext)).content[0]!.text);
    expect(first.loadedTools).toContainEqual(expect.objectContaining({ name: 'wecom__doc_search', nextAction: 'call' }));
    expect(first.externalTools).toEqual([]);
    expect(active).toContain('wecom__doc_search');
    expect(active).not.toContain('xopc_tool_describe');

    const materialized = definitions.find(t => t.name === 'wecom__doc_search')!;
    expect(materialized).toBeDefined();
    await materialized.execute('call-1', { query: 'Q4' }, new AbortController().signal, undefined, {} as ExtensionToolContext);
    expect(executeConnector).toHaveBeenCalledWith(
      'call-1',
      expect.objectContaining({ toolRef: 'cli:wecom:doc.search', arguments: { query: 'Q4' }, readOnly: true, revision: expect.any(String) }),
      expect.any(AbortSignal),
      undefined,
    );

    vi.mocked(registry.search).mockResolvedValueOnce({
      tools: [], connectionCandidates: [], installCandidates: [], unavailableSources: [], selectedConnections: [],
    } as ExternalDiscoveryResult);
    await searchDef.execute('s2', { query: 'calendar', limit: 5 }, new AbortController().signal, undefined, {} as ExtensionToolContext);
    expect(active).toContain('wecom__doc_search');
  });
  it('dynamically materializes resolvable CLI/Composio connector hits into direct-callable native tools', async () => {
    const definitions: ToolDefinition[] = [];
    let active: string[] = [];
    const executeConnector = vi.fn(async (_id, args) => ({
      content: [{ type: 'text' as const, text: `executed:${JSON.stringify(args)}` }],
      details: {},
    }));
    const provider = {
      source: 'cli' as const,
      search: vi.fn(async () => []),
      describe: vi.fn(async (ref: string) => ref === 'cli:wecom:doc.search' ? ({
        source: 'cli' as const,
        toolRef: 'cli:wecom:doc.search',
        namespace: 'wecom',
        title: 'doc.search',
        summary: 'Search WeCom docs',
        description: 'Search documents in WeCom workspace',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        annotations: { readOnlyHint: true },
        readOnly: true,
        batchRead: true,
      }) : undefined),
      execute: vi.fn(),
    };
    const service = new ExternalToolService([provider]);
    const registry: ExternalToolRegistry = {
      service,
      nativeSources: ['endpoint'],
      search: vi.fn(async () => ({
        tools: [{ toolRef: 'cli:wecom:doc.search', source: 'cli', namespace: 'wecom', title: 'doc.search', summary: 'Search WeCom docs' }],
        connectionCandidates: [],
        installCandidates: [],
        unavailableSources: [],
        selectedConnections: [],
      } as ExternalDiscoveryResult)),
      execute: executeConnector,
    };
    const api = {
      registerTool: (def: ToolDefinition) => {
        const idx = definitions.findIndex(t => t.name === def.name);
        if (idx < 0) definitions.push(def); else definitions[idx] = def;
      },
      getAllTools: () => definitions as unknown as ToolInfo[],
      getActiveTools: () => [...active],
      setActiveTools: (names: string[]) => { active = [...new Set(names)].filter(name => definitions.some(t => t.name === name)); },
      appendEntry: vi.fn(),
    } as unknown as ExtensionAPI;

    createXopcToolSearchExtension([], { registry })(api);
    const searchDef = definitions.find(t => t.name === 'tool_search')!;

    const first = JSON.parse((await searchDef.execute('s1', { query: 'wecom docs', limit: 5 }, new AbortController().signal, undefined, {} as ExtensionToolContext)).content[0]!.text);
    expect(first.loadedTools).toContainEqual(expect.objectContaining({ name: 'wecom__doc_search', nextAction: 'call' }));
    expect(first.externalTools).toEqual([]);
    expect(active).toContain('wecom__doc_search');
    expect(active).not.toContain('xopc_tool_describe');

    const materialized = definitions.find(t => t.name === 'wecom__doc_search')!;
    expect(materialized).toBeDefined();
    await materialized.execute('call-1', { query: 'Q4' }, new AbortController().signal, undefined, {} as ExtensionToolContext);
    expect(executeConnector).toHaveBeenCalledWith(
      'call-1',
      expect.objectContaining({ toolRef: 'cli:wecom:doc.search', arguments: { query: 'Q4' }, readOnly: true, revision: expect.any(String) }),
      expect.any(AbortSignal),
      undefined,
    );

    const second = JSON.parse((await searchDef.execute('s2', { query: 'wecom docs', limit: 5 }, new AbortController().signal, undefined, {} as ExtensionToolContext)).content[0]!.text);
    expect(second.loadedTools).toEqual([]);
    expect(second.alreadyLoaded).toContain('wecom__doc_search');
  });
});
