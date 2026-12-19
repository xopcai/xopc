import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../../config/schema.js';
import type { MessageBus } from '../../../infra/bus/index.js';
import { ExtensionRegistryImpl } from '../../../extensions/extension-registry-impl.js';
import {
  createAgentCapabilitySessionState,
  getAgentCapabilityToolNames,
  listAgentCapabilities,
  resolveAgentCapabilityCatalog,
} from '../../capabilities/index.js';
import { runWithEmbeddedExecutionSession } from '../../embedded/execution-context.js';
import { withDelegationScope } from '../../orchestration/delegation-scope.js';
import { AgentCatalogRepository } from '../../../agent-catalog/repository.js';
import { assistantAgentId } from '../../../assistant/repository.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { TaskConversationRepository } from '../../../tasks/task-conversation-repository.js';
import { ASSISTANT_ONLY_TOOL_IDS } from '../../embedded/execution-tool-policy.js';
import { ProjectStore } from '../../../projects/project-store.js';
import { SessionStore } from '../../../session/store.js';
import { STARTER_AGENTS } from '../../starter-agents.js';
import { appendTranscriptEntry, closeXopcDatabase, setSessionConfig } from '../../../storage/sqlite/index.js';
import { AgentToolsFactory } from '../factory.js';
import { getExternalToolRegistry } from '../../external-tools/tool-registry.js';
import { getXopcToolMetadata } from '../../embedded/tool-metadata.js';

describe('AgentToolsFactory', () => {
  beforeAll(() => initializeTestAgentCatalog({ agents: [{ id: assistantAgentId('local-owner') }, { id: 'coder' }, { id: 'writer' }] }));
  afterAll(() => closeXopcDatabase());

  it('keeps core execution eager and preserves specialized capabilities through native discovery', () => {
    const factory = new AgentToolsFactory({ workspace: '/tmp', bus: {} as MessageBus, getCurrentContext: () => null });
    const tools = factory.createAllTools();
    for (const name of ['read_file', 'write_file', 'exec_command', 'review_workspace', 'tool_manual', 'web_search', 'web_fetch', 'web_extract', 'read_media', 'clarify']) {
      expect(getXopcToolMetadata(tools.find(tool => tool.name === name)!)?.exposure).not.toBe('deferred');
    }
    for (const name of ['browser_use', 'send_message', 'knowledge_write', 'data_batch', 'update_plan', 'session_status']) {
      expect(getXopcToolMetadata(tools.find(tool => tool.name === name)!)?.exposure).toBe('deferred');
    }
    const coderTools = factory.createAllTools({ agentId: 'coder' });
    expect(getXopcToolMetadata(coderTools.find(tool => tool.name === 'language_diagnostics')!)?.exposure).not.toBe('deferred');
    expect(getXopcToolMetadata(coderTools.find(tool => tool.name === 'code_intelligence')!)?.exposure).not.toBe('deferred');
    expect(getXopcToolMetadata(coderTools.find(tool => tool.name === 'workspace_checkpoint')!)?.exposure).not.toBe('deferred');
    expect(getXopcToolMetadata(coderTools.find(tool => tool.name === 'worktree_delivery')!)?.exposure).not.toBe('deferred');
    expect(getXopcToolMetadata(tools.find(tool => tool.name === 'code_intelligence')!)?.exposure).toBe('deferred');
    expect(getXopcToolMetadata(tools.find(tool => tool.name === 'workspace_checkpoint')!)?.exposure).toBe('deferred');
    expect(getXopcToolMetadata(tools.find(tool => tool.name === 'worktree_delivery')!)?.exposure).toBe('deferred');
    const all = tools.reduce((sum, tool) => sum + JSON.stringify(tool.parameters).length, 0);
    const eager = tools.filter(tool => getXopcToolMetadata(tool)?.exposure !== 'deferred')
      .reduce((sum, tool) => sum + JSON.stringify(tool.parameters).length, 0);
    expect(eager).toBeLessThan(all * 0.35);
    expect(factory.createCoreTools({ disabledTools: new Set(['web_search']) }).some(tool => tool.name === 'web_search')).toBe(false);
  });

  it('offers batching to ordinary agents while preserving individual tool denials', async () => {
    const factory = new AgentToolsFactory({ workspace: '/tmp', bus: {} as MessageBus, getCurrentContext: () => null });
    expect(factory.createCoreTools().map(tool => tool.name)).toContain('data_batch');
    expect(factory.createCoreTools({ disabledTools: new Set(['data_batch']) }).map(tool => tool.name)).not.toContain('data_batch');
    expect(factory.createCoreTools({ disabledTools: new Set(['read_file', 'grep', 'exec_command', 'knowledge_search', 'knowledge_get', 'web_search', 'web_fetch', 'xopc_tool_execute']) }).map(tool => tool.name)).not.toContain('data_batch');
    const batch = factory.createCoreTools({ disabledTools: new Set(['read_file']) }).find(tool => tool.name === 'data_batch')!;
    const result = await batch.execute('denied', { operations: [{ id: 'r', kind: 'file_read', path: 'x' }] });
    expect(result.details).toMatchObject({ sourceRequests: 0, status: 'failed' });
  });
  it('uses the workspace as a default while allowing host paths in interactive local chats', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'xopc-chat-directories-')));
    try {
      const workspace = join(root, 'workspace');
      const external = join(root, 'external');
      await mkdir(workspace);
      await mkdir(external);
      await writeFile(join(external, '.env'), 'fixture-secret');
      const factory = new AgentToolsFactory({ workspace, bus: {} as MessageBus, getCurrentContext: () => null });
      const conversationId = createConversation({ agentId: 'main', sourceChannel: 'webchat', sessionType: 'chat' }, workspace).key;
      const tools = factory.createCoreTools({ conversationId, agentId: 'main' });
      const invoke = (name: string, args: unknown) => tools.find(tool => tool.name === name)!.execute(name, args);

      const local = await invoke('write_file', { path: 'local.txt', content: 'default workspace' });
      expect(local.details).toHaveProperty('delivery');
      expect(await readFile(join(workspace, 'local.txt'), 'utf8')).toBe('default workspace');

      const path = join(external, 'nested', 'outside.txt');
      const written = await invoke('write_file', { path, content: 'cross-directory content' });
      expect(written.details).toMatchObject({ path });
      expect(written.details).not.toHaveProperty('delivery');
      const read = await invoke('read_file', { path });
      expect(read.content).toEqual([{ type: 'text', text: 'cross-directory content' }]);
      const listed = await invoke('list_dir', { path: join(external, 'nested') });
      expect(listed.content).toEqual([{ type: 'text', text: 'f outside.txt' }]);
      expect(JSON.stringify((await invoke('find', { path: external, pattern: '*.txt' })).content)).toContain('outside.txt');
      expect(JSON.stringify((await invoke('grep', { path: external, pattern: 'cross-directory' })).content)).toContain('cross-directory content');

      const patched = await invoke('apply_patch', {
        patch: `*** Begin Patch\n*** Update File: ${path}\n@@\n-cross-directory content\n+updated\n*** End Patch`,
      });
      expect(patched.details).toMatchObject({ files: [path.replaceAll('\\', '/')] });
      expect(await readFile(path, 'utf8')).toMatch(/^updated\s*$/);

      const command = await invoke('exec_command', { cmd: process.platform === 'win32' ? 'cd' : 'pwd', cwd: external });
      expect(command.details).toMatchObject({ status: 'success', cwd: await realpath(external).then(path => path.replaceAll('\\', '/')) });

      const started = await invoke('managed_job', {
        action: 'start', command: process.platform === 'win32' ? 'cd' : 'pwd', cwd: external,
      });
      expect(started.details).toHaveProperty('id');
      const finished = await invoke('managed_job', { action: 'wait', jobId: started.details.id });
      expect(finished.details).toMatchObject({ status: 'success', cwd: command.details.cwd });

      const batch = await invoke('data_batch', { operations: [{ id: 'outside', kind: 'file_read', path }] });
      expect(batch.details).toMatchObject({ status: 'completed', partialCount: 0 });
      expect(JSON.stringify(batch.content)).toContain('updated');

      const inherited = await withDelegationScope({ tools, restrictToWorkspace: true },
        () => invoke('read_file', { path }));
      expect(inherited.details).toMatchObject({ status: 'failed' });

      const denied = await invoke('read_file', { path: join(external, '.env') });
      expect(denied.details).toMatchObject({ status: 'failed' });
      expect(JSON.stringify(denied.content)).not.toContain('fixture-secret');
      const protectedWrite = await invoke('write_file', { path: join(external, '.env'), content: 'overwritten' });
      expect(protectedWrite.details).toMatchObject({ status: 'failed' });
      expect(await readFile(join(external, '.env'), 'utf8')).toBe('fixture-secret');

      const automationId = createConversation({ agentId: 'main', sourceChannel: 'automation', sessionType: 'chat' }, workspace).key;
      const automationRead = factory.createCoreTools({ conversationId: automationId, agentId: 'main' }).find(tool => tool.name === 'read_file')!;
      expect((await automationRead.execute('restricted', { path })).details).toMatchObject({ status: 'failed' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('omits the dedicated settings entry without a configuration service', () => {
    const factory = new AgentToolsFactory({
      workspace: '/tmp', bus: {} as MessageBus, getCurrentContext: () => null, dispatchTaskRuns: () => {},
    });
    expect(factory.createCoreTools().map(tool => tool.name)).not.toContain('xopc_settings');
  });

  it('disabling product management also disables its new aliases', () => {
    const factory = new AgentToolsFactory({
      workspace: '/tmp', bus: {} as MessageBus, getCurrentContext: () => null, dispatchTaskRuns: () => {},
      getSelfConfigService: () => undefined,
    });
    expect(factory.createCoreTools().map(tool => tool.name)).toContain('xopc_settings');
    const names = factory.createCoreTools({ disabledTools: new Set(['xopc_use']) }).map(t => t.name);
    expect(names.filter(name => ['xopc_use','xopc_agent','xopc_settings'].includes(name))).toEqual([]);
  });
  it('applies an Agent tool allowlist to core and dynamic tools', () => {
    const factory = new AgentToolsFactory({
      workspace: '/tmp', bus: {} as MessageBus, getCurrentContext: () => null,
      dispatchTaskRuns: () => {},
    });
    const toolAllowlist = ['xopc_use', 'tool_manual'];
    const names = factory.createCoreTools({ toolAllowlist }).map((tool) => tool.name);
    expect(names).toContain('xopc_use');
    expect(names).toContain('tool_manual');
    expect(names).not.toContain('exec_command');
    expect(names).not.toContain('data_batch');
    expect(names).toHaveLength(2);
    expect(factory.createCapabilityTools(['extension-authoring'], { toolAllowlist })).toEqual([]);
  });
  it('does not expose Personal tools to ordinary or unidentified conversations despite an explicit allowlist', () => {
    const factory = new AgentToolsFactory({ workspace: '/tmp', bus: {} as MessageBus,
      getCurrentContext: () => null, dispatchTaskRuns: () => {} });
    for (const conversationId of [undefined, createConversation({ agentId: 'main' }).key,
      createConversation({ agentId: assistantAgentId('local-owner') }).key]) {
      const names = factory.createCoreTools({ conversationId,
        toolAllowlist: [...ASSISTANT_ONLY_TOOL_IDS, 'clarify'] }).map(tool => tool.name);
      expect(names.some(name => name.startsWith('personal_'))).toBe(false);
      expect(names).toContain('clarify');
    }
  });
  it('checks prospective Task capability without registering tools in ordinary chats', () => {
    const factory = new AgentToolsFactory({ workspace: '/tmp', bus: {} as MessageBus, getCurrentContext: () => null });
    const catalog = new AgentCatalogRepository();
    catalog.create({ id: 'task-tools-denied', tools: { task_collaboration: { mode: 'deny' } },
      toolAllowlist: ['task_collaboration'] }, { ready: true });
    catalog.create({ id: 'task-tools-excluded', toolAllowlist: ['read_file'] }, { ready: true });
    for (const name of ['task_collaboration', 'publish_task_result']) {
      expect(factory.getAgentToolAvailability('main', name).state).toBe('verified');
      expect(factory.getAgentToolAvailability('task-tools-excluded', name).state).toBe('blocked');
      expect(factory.createCoreTools().some(tool => tool.name === name)).toBe(false);
    }
    expect(factory.getAgentToolAvailability('task-tools-denied', 'task_collaboration').state).toBe('blocked');
  });
  it('recognizes unified discovery capability and legacy allowlists without overriding denies', () => {
    const factory = new AgentToolsFactory({ workspace: '/tmp', bus: {} as MessageBus, getCurrentContext: () => null });
    const catalog = new AgentCatalogRepository();
    for (const name of ['tool_search', 'xopc_tool_search']) {
      const id = name === 'tool_search' ? 'discovery-current' : 'discovery-legacy';
      catalog.create({ id, toolAllowlist: [name, 'xopc_tool_describe', 'xopc_tool_execute'] }, { ready: true });
      expect(factory.getAgentToolAvailability(id, 'tool_search').state).toBe('verified');
      catalog.create({ id: `${id}-denied`, toolAllowlist: [name], tools: { [name]: { mode: 'deny' } } }, { ready: true });
      expect(factory.getAgentToolAvailability(`${id}-denied`, 'tool_search').state).toBe('blocked');
    }
    expect(factory.createAllTools().some(tool => tool.name === 'xopc_tool_search')).toBe(false);
    const legacyDenied = factory.createAllTools({ disabledTools: new Set(['xopc_tool_search']) });
    expect(getExternalToolRegistry(legacyDenied)?.discovery).toEqual({ native: true, connectors: false });
    const unifiedDenied = factory.createAllTools({ disabledTools: new Set(['tool_search']) });
    expect(getExternalToolRegistry(unifiedDenied)?.discovery).toEqual({ native: false, connectors: false });
    const noDiscoveryGrant = factory.createAllTools({ toolAllowlist: ['xopc_tool_describe', 'xopc_tool_execute'] });
    expect(getExternalToolRegistry(noDiscoveryGrant)?.discovery?.connectors).toBe(false);
  });

  it('exposes Task tools only while the conversation is an active execution', () => {
    const conversationId = createConversation({ agentId: 'main' }).key;
    const factory = new AgentToolsFactory({ workspace: '/tmp', bus: {} as MessageBus, getCurrentContext: () => null });
    const names = () => factory.createCoreTools({ conversationId }).map(tool => tool.name);
    const taskTools = ['task_collaboration', 'publish_task_result'];
    for (const name of taskTools) expect(names()).not.toContain(name);
    const task = new TaskRepository().create({ title: 'Tool boundary', objective: 'Verify execution tools' });
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, conversationId, agentId: 'main' });
    expect(names()).toEqual(expect.arrayContaining(taskTools));
    expect(factory.createCoreTools({ conversationId, disabledTools: new Set(taskTools) })
      .some(tool => taskTools.includes(tool.name))).toBe(false);
    const replacement = createConversation({ agentId: 'main' }).key;
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, conversationId: replacement, agentId: 'main' });
    for (const name of taskTools) expect(names()).not.toContain(name);
  });
  it('exposes the full standard Agent tool surface plus the 4 Personal tools in Personal conversations', () => {
    const factory = new AgentToolsFactory({ workspace: '/tmp', bus: {} as MessageBus, getCurrentContext: () => null,
      dispatchTaskRuns: () => {}, getSessionStore: () => ({}) as never,
      getProactiveHubService: () => ({}) as never,
      getPrimaryModel: () => ({ provider: 'test', id: 'fast', input: ['text'] }) as never });
    const conversationId = createConversation({ agentId: assistantAgentId('local-owner'), customData: { assistant: true } }).key;
    const tools = factory.createCoreTools({ conversationId });
    const names = tools.map(tool => tool.name);
    expect(names).toEqual(expect.arrayContaining([
      'read_file', 'write_file', 'apply_patch', 'exec_command', 'list_dir', 'find', 'grep',
      'read_media', 'web_search', 'web_fetch', 'xopc_use', 'clarify',
      'session_search', 'user_context_search', 'user_context_get', 'user_context_update',
      'knowledge_search', 'knowledge_get', 'knowledge_write',
      'delegate_task', 'read_task_result', 'follow_up', 'inbox',
    ]));
    expect(names).not.toEqual(expect.arrayContaining([
      'personal_read', 'personal_note', 'personal_calendar', 'personal_schedule',
      'personal_self_config', 'personal_memory', 'personal_request', 'personal_capability',
      'user_context_read', 'knowledge_read',
    ]));
    expect(getXopcToolMetadata(tools.find(tool => tool.name === 'delegate_task')!)?.exposure).not.toBe('deferred');
    for (const deferredName of ['read_task_result', 'follow_up', 'inbox']) {
      expect(getXopcToolMetadata(tools.find(tool => tool.name === deferredName)!)?.exposure).toBe('deferred');
    }
  });

  it('provides Coding Expert with the ordinary Agent tool surface', () => {
    const factory = new AgentToolsFactory({
      workspace: '/tmp', bus: {} as MessageBus, getCurrentContext: () => null,
      dispatchTaskRuns: () => {},
      getSkillManager: () => ({}) as never,
    });
    const toolAllowlist = STARTER_AGENTS.find((agent) => agent.id === 'coder')?.toolAllowlist;
    const names = factory.createCoreTools({ agentId: 'coder', toolAllowlist,
      getSkillManager: () => ({}) as never }).map(tool => tool.name);
    expect(names).toEqual(expect.arrayContaining([
      'xopc_use', 'tool_manual',
      'knowledge_search', 'knowledge_get', 'user_context_search', 'user_context_get',
      'find', 'grep', 'read_file', 'write_file', 'apply_patch', 'exec_command',
      'knowledge_write', 'skills_list', 'skill_view', 'skill_manage',
    ]));
  });
  it('routes heartbeat notifications through final-result delivery even with explicit destinations', async () => {
    const conversationId = createConversation({ agentId: 'main', sourceChannel: 'heartbeat', sessionType: 'heartbeat' }).key;
    const publishOutbound = vi.fn();
    const factory = new AgentToolsFactory({
      workspace: '/tmp/xopc-tools-factory-test', bus: { publishOutbound } as unknown as MessageBus,
      getCurrentContext: () => ({ channel: 'heartbeat', chatId: 'main', conversationId, origin: { type: 'system', source: 'heartbeat' } }),
      getConfig: () => ConfigSchema.parse({ messages: { tts: { enabled: true } } }),
    });
    for (const [name, params] of [
      ['send_message', { content: 'Result', channel: 'weixin', chat_id: 'explicit' }],
      ['send_media', { path: '/tmp/missing.png' }],
      ['text_to_speech', { text: 'Result' }],
    ] as const) {
      const tool = factory.createCoreTools().find(tool => tool.name === name)!;
      expect(tool).toBeDefined();
      await expect(tool.execute('heartbeat-guard', params)).rejects.toThrow('policy-controlled delivery');
    }
    expect(publishOutbound).not.toHaveBeenCalled();
  });

  it('does not register browser_use when browser runtime is disabled', () => {
    const factory = new AgentToolsFactory({
      workspace: '/tmp/xopc-tools-factory-test',
      bus: {} as MessageBus,
      getCurrentContext: () => null,
      getConfig: () =>
        ConfigSchema.parse({
          browser: { enabled: false, driver: { kind: 'extension' } },
        }),
    });

    expect(factory.createCoreTools().map((tool) => tool.name)).not.toContain('browser_use');
  });

  it('exposes provider-compatible object schemas for every core tool', () => {
    const factory = new AgentToolsFactory({
      workspace: '/tmp/xopc-tools-factory-test',
      bus: {} as MessageBus,
      getCurrentContext: () => null,
      getConfig: () => ConfigSchema.parse({ browser: { enabled: true, driver: { kind: 'extension' } } }),
    });

    for (const tool of factory.createCoreTools()) {
      expect(tool.parameters, tool.name).toMatchObject({ type: 'object' });
    }
  });

  it('does not register desktop pet creation as a core tool', () => {
    const factory = new AgentToolsFactory({
      workspace: '/tmp/xopc-tools-factory-test',
      bus: {} as MessageBus,
      getCurrentContext: () => null,
    });

    expect(factory.createCoreTools().map((tool) => tool.name)).not.toContain('create_desktop_pet');
    expect(factory.createCapabilityTools(['missing-capability'])).toEqual([]);
  });

  it('registers marketplace discovery without requiring a CLI or local skill manager', () => {
    const factory = new AgentToolsFactory({
      workspace: '/tmp/xopc-tools-factory-test',
      bus: {} as MessageBus,
      getCurrentContext: () => null,
      getConfig: () => ConfigSchema.parse(undefined),
    });

    expect(factory.createCoreTools().map((tool) => tool.name)).toContain('skills_marketplace_search');
    expect(factory.createCoreTools().map((tool) => tool.name)).toContain('publish_artifacts');
  });

  it('exposes exactly three stable gateway tools instead of external tool definitions', () => {
    const extensionRegistry = new ExtensionRegistryImpl();
    extensionRegistry.addTool({
      name: 'extension_demo',
      description: 'An extension tool that must stay out of the model tool list.',
      parameters: { type: 'object' },
      execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
    } as AgentTool, 'demo');
    const factory = new AgentToolsFactory({
      workspace: '/tmp/xopc-tools-factory-test',
      bus: {} as MessageBus,
      getCurrentContext: () => null,
      extensionRegistry,
    });

    const names = factory.createAllTools().map((tool) => tool.name);
    expect(names.filter((name) => name.startsWith('xopc_tool_'))).toEqual([
      'xopc_tool_describe',
      'xopc_tool_execute',
    ]);
    expect(names).not.toContain('extension_demo');
    expect(names.some((name) => name.startsWith('composio_'))).toBe(false);
  });

  it('registers skill_install as a core tool when the runtime provides installation', () => {
    const factory = new AgentToolsFactory({
      workspace: '/tmp/xopc-tools-factory-test',
      bus: {} as MessageBus,
      getCurrentContext: () => null,
      installSkillFromSource: async () => ({
        skillId: 'demo',
        path: '/tmp/demo',
        source: 'https://example.com/demo.git',
        kind: 'git',
        contentHash: 'abc',
      }),
    });

    expect(factory.createCoreTools().map((tool) => tool.name)).toContain('skill_install');
    expect(factory.getLazyCapabilityToolNames()).not.toContain('skill_install');
  });

  it('resolves declared capability tool names from the registry', () => {
    expect(getAgentCapabilityToolNames(['automation-authoring'])).toEqual(['automation']);
    expect(getAgentCapabilityToolNames(['missing-capability'])).toEqual([]);
    expect(listAgentCapabilities().map((capability) => capability.id)).toEqual(
      expect.arrayContaining([
        'automation-authoring',
        'extension-authoring',
        'skill-authoring',
        'visual-asset-authoring',
        'browser-research',
        'data-analysis',
      ]),
    );
  });

  it('creates capability session state with the declared ttl', () => {
    expect(createAgentCapabilitySessionState('automation-authoring', 'skill', 1234)).toMatchObject({
      id: 'automation-authoring',
      source: 'skill',
      activatedAt: 1234,
      ttl: 'until-complete',
      status: 'collecting',
    });
    expect(createAgentCapabilitySessionState('browser-research', 'ui', 1234)).toMatchObject({
      id: 'browser-research',
      source: 'ui',
      ttl: 'turn',
    });
    expect(createAgentCapabilitySessionState('missing-capability', 'skill', 1234)).toBeNull();
  });

  it('reports capability tool availability separately from declarations', () => {
    const catalog = resolveAgentCapabilityCatalog({
      registeredToolNames: ['read_file', 'write_file', 'web_search'],
      lazyToolNames: [],
      deniedToolNames: ['write_file'],
    });

    const extension = catalog.find((capability) => capability.id === 'extension-authoring');
    expect(extension?.availableTools).toEqual(['read_file']);
    expect(extension?.unavailableTools).toEqual(
      expect.arrayContaining(['write_file', 'apply_patch', 'list_dir', 'grep', 'find', 'exec_command']),
    );

    const data = catalog.find((capability) => capability.id === 'data-analysis');
    expect(data?.availableTools).toEqual(['read_file']);
    expect(data?.tools).not.toContain('execute_code');
  });
  it('routes side chat clarification through its isolated execution without a persistent session context', async () => {
    const requestClarification = vi.fn(async () => ({ status: 'answered' as const, answer: 'yes' }));
    const factory = new AgentToolsFactory({
      workspace: '/tmp/xopc-tools-factory-test',
      bus: {} as MessageBus,
      getCurrentContext: () => null,
      gatewayClarify: { requestClarification },
    });
    const tool = factory.createCoreTools().find((tool) => tool.name === 'clarify')!;
    const result = await runWithEmbeddedExecutionSession(
      'parent:side-chat:isolated',
      () => tool.execute('q1', { question: 'Continue?' }),
      'run-1',
    );
    expect(result.details).toMatchObject({ answer: 'yes' });
    expect(requestClarification).toHaveBeenCalledWith(
      { conversationId: 'parent:side-chat:isolated', runId: 'run-1', toolCallId: 'q1' },
      expect.objectContaining({ question: 'Continue?' }),
    );
  });

  it('wires session_search to allow Ada and specialist agents to discover and read across agents, projects, and workspaces while keeping privacy guards', async () => {
    const adaAgent = assistantAgentId('local-owner');
    const config = ConfigSchema.parse({});
    const store = new SessionStore({ config });
    const projectA = new ProjectStore().create({ name: 'Project Alpha', workspaceRoot: '/ws-alpha' });
    const projectB = new ProjectStore().create({ name: 'Project Beta', workspaceRoot: '/ws-beta' });

    const adaConv = createConversation({
      agentId: adaAgent,
      sourceChannel: 'webchat',
      name: 'Ada Personal',
      hiddenFromSessionList: true,
      customData: { assistant: true, keepHiddenFromSessionList: true },
    }, '/ws-home').key;
    const coderConv = createConversation({
      agentId: 'coder',
      sourceChannel: 'webchat',
      projectId: projectA.id,
      name: 'Alpha Weekly Coding',
    }, '/ws-alpha').key;
    const writerConv = createConversation({
      agentId: 'writer',
      sourceChannel: 'webchat',
      projectId: projectB.id,
      name: 'Beta Release Notes',
    }, '/ws-beta').key;
    const tempConv = createConversation({
      agentId: 'coder',
      sourceChannel: 'webchat',
      name: 'Temporary Scratch',
    }, '/ws-alpha').key;
    setSessionConfig(tempConv, { userContextMode: 'temporary' }, '/ws-alpha');

    appendTranscriptEntry(adaConv, { role: 'user', content: 'Coordinated weekly review with Ada', timestamp: Date.now() });
    appendTranscriptEntry(coderConv, { role: 'user', content: 'Shipped Project Alpha caching layer', timestamp: Date.now() });
    appendTranscriptEntry(writerConv, { role: 'user', content: 'Finished Project Beta release draft', timestamp: Date.now() });
    appendTranscriptEntry(tempConv, { role: 'user', content: 'Secret temporary note', timestamp: Date.now() });

    // Ada can list and read coder (Project A) and writer (Project B), excluding temporary session
    const adaFactory = new AgentToolsFactory({
      workspace: '/ws-home',
      bus: {} as MessageBus,
      getCurrentContext: () => ({ channel: 'webchat', chatId: 'default', conversationId: adaConv }),
      getConfig: () => config,
      getSessionStore: () => store,
      getPrimaryModel: () => ({ provider: 'test', id: 'fast', input: ['text'] }) as never,
    });
    const adaSearch = adaFactory.createCoreTools({ conversationId: adaConv, agentId: adaAgent })
      .find(tool => tool.name === 'session_search')!;
    const adaList = JSON.parse((await adaSearch.execute('ada-list', { limit: 10 })).content[0].text);
    const adaListedIds = adaList.results.map((item: { key: string }) => item.key);
    expect(adaListedIds).toEqual(expect.arrayContaining([coderConv, writerConv]));
    expect(adaListedIds).not.toContain(tempConv);

    const adaReadCoder = JSON.parse((await adaSearch.execute('ada-read', { conversationId: coderConv })).content[0].text);
    expect(adaReadCoder).toMatchObject({ success: true, mode: 'read', conversationId: coderConv, agentId: 'coder', projectId: projectA.id });
    expect(adaReadCoder.messages[0].content).toContain('Shipped Project Alpha caching layer');

    // Coder (Project A) can discover and read Ada's hidden personal session and Writer's Project B session
    const coderFactory = new AgentToolsFactory({
      workspace: '/ws-alpha',
      bus: {} as MessageBus,
      getCurrentContext: () => ({ channel: 'webchat', chatId: 'default', conversationId: coderConv }),
      getConfig: () => config,
      getSessionStore: () => store,
      getPrimaryModel: () => ({ provider: 'test', id: 'fast', input: ['text'] }) as never,
    });
    const coderSearch = coderFactory.createCoreTools({ conversationId: coderConv, agentId: 'coder' })
      .find(tool => tool.name === 'session_search')!;
    const coderList = JSON.parse((await coderSearch.execute('coder-list', { limit: 10 })).content[0].text);
    const coderListedIds = coderList.results.map((item: { key: string }) => item.key);
    expect(coderListedIds).toEqual(expect.arrayContaining([adaConv, writerConv]));
    expect(coderListedIds).not.toContain(tempConv);

    const coderReadAda = JSON.parse((await coderSearch.execute('coder-read-ada', { conversationId: adaConv })).content[0].text);
    expect(coderReadAda).toMatchObject({ success: true, mode: 'read', conversationId: adaConv, agentId: adaAgent });
    expect(coderReadAda.messages[0].content).toContain('Coordinated weekly review with Ada');
  });

  it('registers image_generation, music_generation, and video_draft for webchat chats even when getCurrentContext points elsewhere', () => {
    const personalConv = createConversation({
      agentId: assistantAgentId('local-owner'),
      sourceChannel: 'webchat',
      customData: { assistant: true },
    }, '/tmp').key;
    const otherFactory = new AgentToolsFactory({
      workspace: '/tmp',
      bus: {} as MessageBus,
      getCurrentContext: () => ({ channel: 'telegram', chatId: 'other', conversationId: 'other-conv' }),
      getConfig: () => ConfigSchema.parse({}),
      getPrimaryModel: () => ({ provider: 'test', id: 'fast', input: ['text'] }) as never,
    });
    const names = otherFactory.createCoreTools({ conversationId: personalConv, agentId: assistantAgentId('local-owner') })
      .map(tool => tool.name);
    expect(names).toEqual(expect.arrayContaining(['image_generation', 'music_generation', 'video_draft']));
  });

});
