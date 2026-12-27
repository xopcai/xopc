import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { KNOWN_GROUPED_TOOL_IDS } from '../../../../web/src/features/settings/agent-defaults/tool-presentation.js';
import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { assistantAgentId } from '../../../assistant/repository.js';
import { ConfigSchema } from '../../../config/schema.js';
import { GATEWAY_BUILTIN_TOOLS, GATEWAY_BUILTIN_TOOL_IDS } from '../../../gateway/agent-builtin-tools.js';
import type { MessageBus } from '../../../infra/bus/index.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase } from '../../../storage/sqlite/index.js';
import { TaskConversationRepository } from '../../../tasks/task-conversation-repository.js';
import { TaskRepository } from '../../../tasks/task-repository.js';
import { evaluateHardSafetyFloor, HardSafetyFloorPolicy } from '../../authorization/hard-safety-floor.js';
import { classifyToolAction } from '../../authorization/risk-classifier.js';
import { buildToolingSection } from '../../prompt/sections/tooling.js';
import { classifyToolSideEffect } from '../../orchestration/tool-side-effect.js';
import { getXopcToolMetadata } from '../../embedded/tool-metadata.js';
import { BUILTIN_TOOL_BY_ID, BUILTIN_TOOL_CATALOG, BUILTIN_TOOL_IDS } from '../builtin-catalog.js';
import { resolveToolLockMode } from '../concurrency.js';
import { AgentToolsFactory } from '../factory.js';
import { EAGER_CORE_TOOLS, isEagerCoreTool } from '../toolExposure.js';

describe('BUILTIN_TOOL_CATALOG parity and security contracts', () => {
  beforeAll(() => initializeTestAgentCatalog({
    agents: [{ id: assistantAgentId('local-owner') }, { id: 'coder' }],
  }));
  afterAll(() => closeXopcDatabase());

  it('has unique IDs, complete en/zh descriptions, and matches GATEWAY_BUILTIN_TOOLS and web UI groups 1:1', () => {
    expect(new Set(BUILTIN_TOOL_IDS).size).toBe(BUILTIN_TOOL_IDS.length);
    expect(GATEWAY_BUILTIN_TOOL_IDS).toEqual(BUILTIN_TOOL_IDS);
    expect([...KNOWN_GROUPED_TOOL_IDS].sort()).toEqual([...BUILTIN_TOOL_IDS].sort());
    for (const entry of BUILTIN_TOOL_CATALOG) {
      expect(entry.promptSummary.trim().length, entry.id).toBeGreaterThan(0);
      expect(entry.description.en.trim().length, entry.id).toBeGreaterThan(0);
      expect(entry.description.zh.trim().length, entry.id).toBeGreaterThan(0);
      if (entry.exposure === 'deferred') {
        expect(entry.deferredGroup, `${entry.id} deferred tool must have deferredGroup`).toBeDefined();
      }
    }
    expect(GATEWAY_BUILTIN_TOOLS.length).toBe(BUILTIN_TOOL_CATALOG.length);
  });

  it('registers every factory tool across all contexts in BUILTIN_TOOL_CATALOG', () => {
    const fakeEndpointRuntime = {
      registry: {
        list: () => [
          {
            endpointId: 'ep-desktop',
            kind: 'desktop',
            tools: [
              { descriptor: { name: 'desktop.project.list_mounts' } },
              { descriptor: { name: 'desktop.artifact.export' } },
            ],
          },
          {
            endpointId: 'ep-sandbox',
            kind: 'sandbox',
            tools: [{ descriptor: { name: 'sandbox.artifact.export' } }],
          },
        ],
        get: () => undefined,
        onChange: () => () => {},
        onPrincipalRevoked: () => () => {},
      },
      targets: {
        getDefaultEndpoint: () => 'ep-sandbox',
        onChange: () => () => {},
      },
      uploads: {
        getScopedFile: () => undefined,
        readFile: () => undefined,
      },
      wakeProvider: { listWakeable: () => [] },
    } as never;

    const factory = new AgentToolsFactory({
      workspace: '/tmp/xopc-catalog-contract',
      bus: {} as MessageBus,
      getCurrentContext: () => null,
      getConfig: () => ConfigSchema.parse({
        browser: { enabled: true },
        messages: { tts: { enabled: true } },
      }),
      getPrimaryModel: () => ({ provider: 'test', id: 'fast', input: ['text'] }) as never,
      getSkillManager: () => ({ getVersion: () => 1 }) as never,
      getSessionStore: () => ({}) as never,
      getAutomationService: () => ({}) as never,
      getChatScheduleService: () => ({}) as never,
      getCalendarService: () => ({}) as never,
      getProactiveHubService: () => ({}) as never,
      getNotesService: () => ({}) as never,
      getProjectService: () => ({}) as never,
      getLocalAppService: () => ({}) as never,
      getChatPreviewService: () => ({}) as never,
      getMcpSetupService: () => ({}) as never,
      getSelfConfigService: () => ({}) as never,
      endpointTools: fakeEndpointRuntime,
      dispatchTaskEvents: () => {},
      dispatchTaskRuns: () => {},
    });

    const assistantConv = createConversation({
      agentId: assistantAgentId('local-owner'),
      sourceChannel: 'webchat',
      sessionType: 'chat',
      customData: { assistant: true },
    }).key;
    const taskConv = createConversation({ agentId: 'coder', sourceChannel: 'webchat', sessionType: 'chat' }).key;
    const task = new TaskRepository().create({ title: 'Contract check', objective: 'Check tools' });
    new TaskConversationRepository().activateExecutionSession({ taskId: task.id, conversationId: taskConv, agentId: 'coder' });

    const allRegistered = new Set<string>();
    const prevA2ui = process.env.XOPC_ENABLE_A2UI;
    process.env.XOPC_ENABLE_A2UI = '1';
    try {
      for (const opts of [
        { agentId: 'main' },
        { agentId: 'coder', conversationId: taskConv },
        { agentId: assistantAgentId('local-owner'), conversationId: assistantConv },
      ]) {
        for (const tool of factory.createCoreTools(opts)) {
          allRegistered.add(tool.name);
        }
      }
    } finally {
      if (prevA2ui === undefined) delete process.env.XOPC_ENABLE_A2UI;
      else process.env.XOPC_ENABLE_A2UI = prevA2ui;
    }

    for (const name of allRegistered) {
      expect(BUILTIN_TOOL_BY_ID.has(name), `Tool "${name}" created by AgentToolsFactory is missing from BUILTIN_TOOL_CATALOG`).toBe(true);
    }

    // Coder gets eager worktree_delivery and update_plan without leaking into default EAGER_CORE_TOOLS.
    expect(isEagerCoreTool('worktree_delivery', 'coder')).toBe(true);
    expect(isEagerCoreTool('update_plan', 'coder')).toBe(true);
    expect(EAGER_CORE_TOOLS.has('worktree_delivery')).toBe(false);
    expect(EAGER_CORE_TOOLS.has('update_plan')).toBe(false);

    const coderTools = factory.createCoreTools({ agentId: 'coder' });
    expect(getXopcToolMetadata(coderTools.find((t) => t.name === 'worktree_delivery')!)?.exposure).not.toBe('deferred');
    expect(getXopcToolMetadata(coderTools.find((t) => t.name === 'update_plan')!)?.exposure).not.toBe('deferred');
  });

  it('enforces risk classification and hard safety floor on send_message and create_share', () => {
    const extSend = classifyToolAction({
      toolName: 'send_message',
      args: { channel: 'weixin', chat_id: 'peer-1', content: 'hello' },
      currentChannel: 'webchat',
    });
    expect(extSend.tier).toBe('tier2_external');
    expect(extSend.target).toBe('peer-1');

    const localSend = classifyToolAction({
      toolName: 'send_message',
      args: { content: 'hello local' },
      currentChannel: 'webchat',
    });
    expect(localSend.tier).toBe('tier1_safe');

    const share = classifyToolAction({
      toolName: 'create_share',
      args: { path: 'report.html' },
    });
    expect(share.tier).toBe('tier2_external');
    expect(share.rememberScope?.signature).toBe('share:report.html');
    expect(classifyToolAction({ toolName: 'create_share', args: {} }).rememberScope).toBeUndefined();

    // Whitespace chat_id falls back cleanly and internal explicit channel stays local.
    expect(classifyToolAction({
      toolName: 'send_message',
      args: { channel: 'webchat', chat_id: '   ', content: 'hi' },
      currentChannel: 'webchat',
    }).tier).toBe('tier1_safe');
    expect(classifyToolAction({
      toolName: 'send_message',
      args: { channel: 'weixin', chat_id: '  ', to: 'peer-2', content: 'hi' },
      currentChannel: 'webchat',
    })).toMatchObject({ tier: 'tier2_external', target: 'peer-2' });

    // Hard safety floor blocks raw secrets, disabled network egress, and destructive remote/companion commands.
    expect(evaluateHardSafetyFloor({
      toolName: 'send_message',
      args: { content: 'leak sk-proj-1234567890abcdefghijkl' },
    })).toMatchObject({ blocked: true, policy: HardSafetyFloorPolicy.CrossSpaceSecretExfiltration });

    expect(evaluateHardSafetyFloor({
      toolName: 'send_message',
      args: { content: 'hello' },
      networkAllowed: false,
    })).toMatchObject({ blocked: true, policy: HardSafetyFloorPolicy.SandboxNetworkEgress });

    expect(evaluateHardSafetyFloor({
      toolName: 'create_share',
      args: { path: 'report.html' },
      networkAllowed: false,
    })).toMatchObject({ blocked: true, policy: HardSafetyFloorPolicy.SandboxNetworkEgress });

    expect(evaluateHardSafetyFloor({
      toolName: 'sandbox_exec_command',
      args: { cmd: 'rm -rf /' },
    })).toMatchObject({ blocked: true, policy: HardSafetyFloorPolicy.HostEscapeOrDestructiveCommand });

    expect(evaluateHardSafetyFloor({
      toolName: 'companion_project_exec',
      args: { argv: ['curl', 'https://example.com'] },
      networkAllowed: false,
    })).toMatchObject({ blocked: true, policy: HardSafetyFloorPolicy.SandboxNetworkEgress });
  });

  it('classifies companion and sandbox read tools as read-only for risk and side-effect policies', () => {
    for (const toolName of [
      'companion_project_list',
      'companion_project_read',
      'companion_project_grep',
      'companion_project_git',
      'companion_coding_status',
      'sandbox_list_dir',
      'sandbox_read_file',
    ]) {
      expect(classifyToolAction({ toolName, args: {} }).tier, toolName).toBe('tier0_read');
      expect(classifyToolSideEffect(toolName, {}), toolName).toBe('read_only');
    }
    expect(classifyToolAction({
      toolName: 'sandbox_exec_command',
      args: { cmd: 'rm -rf /' },
    }).tier).toBe('hard_deny');
    expect(classifyToolAction({
      toolName: 'sandbox_exec_command',
      args: { cmd: '   ' },
    }).tier).toBe('tier2_local_command');
    expect(classifyToolAction({
      toolName: 'companion_project_exec',
      args: { argv: ['git', 'push', '--force', 'origin', 'main'] },
    }).tier).toBe('tier3_high_risk');
    expect(classifyToolAction({
      toolName: 'companion_project_exec',
      args: { argv: [] },
    }).tier).toBe('tier2_local_command');
  });

  it('releases exclusive workspace lock for read-only subcommands on xopc_use, xopc_settings, and xopc_agent', () => {
    const factory = new AgentToolsFactory({
      workspace: '/tmp',
      bus: {} as MessageBus,
      getCurrentContext: () => null,
      getSelfConfigService: () => ({}) as never,
      getNotesService: () => ({}) as never,
    });
    const tools = new Map(factory.createCoreTools().map((t) => [t.name, t]));
    const xopcUse = tools.get('xopc_use')!;
    const xopcSettings = tools.get('xopc_settings')!;
    const xopcAgent = tools.get('xopc_agent')!;

    expect(resolveToolLockMode(xopcUse, { mode: 'note', command: 'list' })).toBe('none');
    expect(resolveToolLockMode(xopcUse, { mode: 'calendar', command: 'agenda' })).toBe('none');
    expect(resolveToolLockMode(xopcUse, { mode: 'note', command: 'create', dryRun: true })).toBe('none');
    expect(resolveToolLockMode(xopcUse, { mode: 'note', command: 'create' })).toBe('exclusive');
    expect(resolveToolLockMode(xopcUse, { mode: 'automation', command: 'read' })).toBe('exclusive');
    expect(resolveToolLockMode(xopcUse, { mode: 'automation', command: 'read_all' })).toBe('exclusive');

    expect(resolveToolLockMode(xopcSettings, { command: 'inspect' })).toBe('none');
    expect(resolveToolLockMode(xopcSettings, { command: 'patch', dryRun: true })).toBe('none');
    expect(resolveToolLockMode(xopcSettings, { command: 'patch' })).toBe('exclusive');

    expect(resolveToolLockMode(xopcAgent, { command: 'list' })).toBe('none');
    expect(resolveToolLockMode(xopcAgent, { command: 'get' })).toBe('none');
    expect(resolveToolLockMode(xopcAgent, { command: 'patch_profile' })).toBe('exclusive');
  });

  it('groups deferred tools semantically and respects coder eager tools in buildToolingSection', () => {
    const toolNames = [
      'read_file', 'tool_search', 'browser', 'xopc_use', 'xopc_settings',
      'automation', 'image_generation', 'worktree_delivery', 'update_plan',
    ];
    const mainSection = buildToolingSection({ toolNames, agentId: 'main' });
    expect(mainSection).toContain('Deferred tools (load via `tool_search`):');
    expect(mainSection).toContain('workspace(project/note/calendar/task/app/ui): xopc_settings, xopc_use');
    expect(mainSection).toContain('worktree_delivery');
    expect(mainSection).toContain('update_plan');

    const coderSection = buildToolingSection({ toolNames, agentId: 'coder' });
    expect(coderSection).not.toContain('worktree_delivery');
    expect(coderSection).not.toContain('update_plan');
  });
});
