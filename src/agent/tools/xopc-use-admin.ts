import type { AgentToolResult, BeforeToolCallContext } from '@earendil-works/pi-agent-core';
import {
  AutomationCancelOutputSchema,
  AutomationDeleteOutputSchema,
  AutomationMutationOutputSchema,
  AutomationReadAllInputSchema,
  AutomationReadAllOutputSchema,
  AutomationReadOutputSchema,
  AutomationRecoveryOutputSchema,
  AutomationRunMutationOutputSchema,
  CapabilityResourceInputSchema,
} from '@xopcai/gateway-contract';

import { AutomationCreateCapabilityInputSchema, AutomationUpdatePatchSchema } from '../../automations/capabilities/write.js';
import { getAutomationSetup } from '../../automations/configuration-conversation.js';
import { AutomationMcpSourceInput, prepareAutomationMcpSource } from '../../automations/mcp-source.js';
import { CapabilityError, type CapabilityContext, type CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import {
  isManagedSetupScene,
  type SelfConfigAvatarTarget,
  type SelfConfigDomain,
} from '../../self-config/index.js';
import { getEmbeddedExecutionRunId } from '../embedded/execution-context.js';
import { getDelegationScope } from '../orchestration/delegation-scope.js';

import { deliveryForSelfConfigReceipt } from './personal-self-config-tool.js';
import { deliveryForXopcResult } from './xopc-use-delivery.js';
import {
  currentProjectId,
  errorText,
  finiteNumber,
  okText,
  pickDefined,
  record,
  trimString,
  type XopcUseDetails,
  type XopcUseToolDeps,
} from './xopc-use-shared.js';

function automationPayload(args: Record<string, unknown>, key: 'automation' | 'patch'): Record<string, unknown> {
  return record(args[key]) ?? args;
}

function automationProjectError(projectId: string | undefined, deps: XopcUseToolDeps): string | undefined {
  if (!projectId) return undefined;
  const projects = deps.getProjectService?.();
  if (!projects) return 'Project service is unavailable';
  return projects.get(projectId) ? undefined : `Project not found: ${projectId}`;
}

export async function executeMcpSetupCommand(
  command: string,
  args: Record<string, unknown>,
  dryRun: boolean,
  deps: XopcUseToolDeps,
  toolCallId: string,
  signal: AbortSignal | undefined,
  details: XopcUseDetails = { mode: 'mcp_setup', command, dryRun },
  includeAuthorizeResearch = true,
): Promise<AgentToolResult<XopcUseDetails>> {
  const service = deps.getMcpSetupService?.();
  const conversationId = deps.getCurrentConversationId?.();
  const agentId = deps.getCurrentAgentId?.();
  if (!service || !conversationId || !agentId) return errorText('MCP setup requires a Gateway conversation.', details);
  if (deps.authorizeCapability && !(await deps.authorizeCapability(`xopc.mcp_setup.${command}`, args))) {
    return errorText('MCP setup access denied', details);
  }
  try {
    const result = await service.command(
      command,
      args,
      {
        conversationId,
        agentId,
        signal,
        ...(includeAuthorizeResearch
          ? {
              authorizeResearch: async (tool, params) => {
                if (deps.getAgentToolAvailability?.(agentId, tool).state !== 'verified') return false;
                const scope = getDelegationScope();
                const current = scope?.getToolContext?.();
                if (scope && !scope.tools.some(item => item.name === tool)) return false;
                if (scope?.authorizeToolCall) {
                  if (!current) return false;
                  const decision = await scope.authorizeToolCall(
                    {
                      ...current,
                      toolCall: {
                        type: 'toolCall',
                        id: `${toolCallId}/research/${crypto.randomUUID()}`,
                        name: tool,
                        arguments: params as BeforeToolCallContext['toolCall']['arguments'],
                      },
                      args: params,
                    },
                    signal,
                  );
                  if (decision?.block) return false;
                }
                return !deps.authorizeCapability || (await deps.authorizeCapability(tool, params));
              },
            }
          : {}),
        canConfigure: deps.canConfigureFromConversation?.() === true,
        canRequestWeixinSetup: deps.canRequestWeixinMcpSetup?.() === true,
        showSetupCard: deps.canShowMcpSetupCard?.() === true,
        canOpenMobileForm: deps.canOpenMobileMcpForm?.() === true,
      },
      dryRun,
    );
    return okText({ ...details, result });
  } catch (error) {
    return errorText(error instanceof Error ? error.message : String(error), details);
  }
}

async function executePhoneSetupCommand(
  command: string,
  args: Record<string, unknown>,
  dryRun: boolean,
  deps: XopcUseToolDeps,
  details: XopcUseDetails,
  missingMessage: string,
): Promise<AgentToolResult<XopcUseDetails>> {
  const service = deps.getPhoneSetupService?.();
  const conversationId = deps.getCurrentConversationId?.();
  const agentId = deps.getCurrentAgentId?.();
  if (!service || !conversationId || !agentId) return errorText(missingMessage, details);
  if (deps.authorizeCapability && !(await deps.authorizeCapability(`xopc.phone_setup.${command}`, args))) {
    return errorText('Phone setup access denied', details);
  }
  try {
    const result = await service.command(
      command,
      args,
      {
        conversationId,
        agentId,
        canConfigure: deps.canConfigureFromConversation?.() === true,
        isAuthorized: deps.canConfigureFromConversation,
        runId: getEmbeddedExecutionRunId(),
      },
      dryRun,
    );
    return okText({ ...details, result });
  } catch (error) {
    return errorText(error instanceof Error ? error.message : String(error), details);
  }
}

async function executeBrowserSetupCommand(
  command: string,
  args: Record<string, unknown>,
  dryRun: boolean,
  deps: XopcUseToolDeps,
  details: XopcUseDetails,
  missingMessage: string,
): Promise<AgentToolResult<XopcUseDetails>> {
  const service = deps.getBrowserSetupService?.();
  const conversationId = deps.getCurrentConversationId?.();
  const agentId = deps.getCurrentAgentId?.();
  if (!service || !conversationId || !agentId) return errorText(missingMessage, details);
  if (deps.authorizeCapability && !(await deps.authorizeCapability(`xopc.browser_setup.${command}`, args))) {
    return errorText('Browser setup access denied', details);
  }
  try {
    const result = await service.command(
      command,
      args,
      { conversationId, agentId, canConfigure: deps.canConfigureFromConversation?.() === true },
      dryRun,
    );
    return okText({ ...details, result });
  } catch (error) {
    return errorText(error instanceof Error ? error.message : String(error), details);
  }
}

export async function handleDirectAdminCommand(
  details: XopcUseDetails,
  args: Record<string, unknown>,
  deps: XopcUseToolDeps,
  capabilities: CapabilityDispatcher,
  toolCallId: string,
  signal?: AbortSignal,
): Promise<AgentToolResult<XopcUseDetails> | null> {
  const { mode, command, dryRun } = details;

  if (mode === 'mcp_setup') {
    return executeMcpSetupCommand(command, args, dryRun, deps, toolCallId, signal, details, true);
  }

  if (mode === 'phone_setup') {
    return executePhoneSetupCommand(
      command,
      args,
      dryRun,
      deps,
      details,
      'Phone setup requires a Gateway conversation. Open Settings → Phone Use.',
    );
  }

  if (mode === 'browser_setup') {
    return executeBrowserSetupCommand(
      command,
      args,
      dryRun,
      deps,
      details,
      'Browser setup requires a Gateway conversation. Open Settings → Browser.',
    );
  }

  if (mode === 'context' && command === 'resolve') {
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['gateway.admin'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    return okText({ ...details, result: await capabilities.call('xopc.context.resolve', args, caller) });
  }

  if (mode === 'setup') {
    const sceneRaw = trimString(args.scene);
    if (!sceneRaw) return errorText('args.scene is required (models | web_search | voice | channels | computer | browser | phone | mcp).', details);
    if (sceneRaw === 'browser') {
      return executeBrowserSetupCommand(command, args, dryRun, deps, details, 'Browser setup requires a Gateway conversation.');
    }
    if (sceneRaw === 'phone') {
      return executePhoneSetupCommand(command, args, dryRun, deps, details, 'Phone setup requires a Gateway conversation.');
    }
    if (sceneRaw === 'mcp') {
      return executeMcpSetupCommand(command, args, dryRun, deps, toolCallId, signal, details, false);
    }
    if (!isManagedSetupScene(sceneRaw)) {
      return errorText(`Unsupported setup scene "${sceneRaw}". Supported scenes: models, web_search, voice, channels, computer, browser, phone, mcp.`, details);
    }
    const setupScenes = deps.getSetupSceneService?.();
    const conversationId = deps.getCurrentConversationId?.();
    const agentId = deps.getCurrentAgentId?.() ?? 'main';
    if (!setupScenes || !conversationId) {
      return errorText(`Guided setup for "${sceneRaw}" requires an active Gateway conversation.`, details);
    }
    if (deps.authorizeCapability && !(await deps.authorizeCapability(`xopc.setup.${sceneRaw}.${command}`, args))) {
      return errorText('Setup access denied', details);
    }
    try {
      const result = await setupScenes.command(
        sceneRaw,
        command,
        args,
        { conversationId, agentId, canConfigure: deps.canConfigureFromConversation?.() === true },
        dryRun,
      );
      return okText({ ...details, result });
    } catch (error) {
      return errorText(error instanceof Error ? error.message : String(error), details);
    }
  }

  if (mode === 'settings' && command === 'open') {
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['gateway.status'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    try {
      const result = await capabilities.call('xopc.settings.open', args, caller);
      return okText({ ...details, result, delivery: deliveryForXopcResult(mode, command, result, dryRun) });
    } catch (error) {
      const message = error instanceof CapabilityError && error.code === 'INVALID_INPUT'
        ? 'Invalid settings target. Read tool_manual({tool:"xopc_use",topic:"settings"}); never invent a settings section.'
        : error instanceof Error ? error.message : String(error);
      return errorText(message, details);
    }
  }

  if (mode === 'settings' && ['inspect', 'patch', 'set_avatar', 'delete_avatar', 'rollback', 'changes'].includes(command)) {
    const selfConfig = deps.getSelfConfigService?.();
    if (!selfConfig) {
      return errorText('Self-configuration service is unavailable in this runtime.', details);
    }
    if (deps.authorizeCapability && !(await deps.authorizeCapability(`xopc.settings.${command}`, args))) {
      return errorText('Self-configuration access denied', details);
    }
    if (['patch', 'set_avatar', 'delete_avatar', 'rollback'].includes(command)
      && (!dryRun || command === 'rollback') && deps.canConfigureFromConversation?.() !== true) {
      return errorText('Continue in an authorized interactive conversation to change settings.', details);
    }
    const conversationId = deps.getCurrentConversationId?.();
    const agentId = deps.getCurrentAgentId?.();
    try {
      if (command === 'inspect') {
        const domain = (trimString(args.domain) ?? 'all') as SelfConfigDomain;
        return okText({ ...details, result: await selfConfig.inspect(domain) });
      }
      if (command === 'changes') {
        const limit = finiteNumber(args.limit) ?? 20;
        return okText({ ...details, result: { ok: true, items: selfConfig.listChanges(limit) } });
      }
      if (command === 'rollback') {
        const changeId = trimString(args.changeId) ?? trimString(args.id);
        if (!changeId) return errorText('changeId is required', details);
        const result = await selfConfig.rollback(changeId);
        return result.ok ? okText({ ...details, result }) : errorText(result.error ?? 'Rollback failed', details);
      }
      if (command === 'set_avatar') {
        const target = trimString(args.target) as SelfConfigAvatarTarget | undefined;
        if (!target || !['user', 'agent', 'personal_agent'].includes(target)) {
          return errorText('target must be user, agent, or personal_agent', details);
        }
        const result = await selfConfig.setAvatar(
          {
            target,
            agentId: trimString(args.agentId) ?? (target === 'agent' ? agentId : undefined),
            source: trimString(args.source),
            preset: trimString(args.preset),
          },
          { conversationId, dryRun },
        );
        if (!result.ok) return errorText(result.error ?? 'Failed to set avatar', details);
        return okText({ ...details, result, delivery: dryRun ? undefined : deliveryForSelfConfigReceipt(result.receipt) });
      }
      if (command === 'delete_avatar') {
        const target = trimString(args.target) as SelfConfigAvatarTarget | undefined;
        if (!target || !['user', 'agent', 'personal_agent'].includes(target)) {
          return errorText('target must be user, agent, or personal_agent', details);
        }
        const result = await selfConfig.deleteAvatar(
          { target, agentId: trimString(args.agentId) ?? (target === 'agent' ? agentId : undefined) },
          { conversationId, dryRun },
        );
        if (!result.ok) return errorText(result.error ?? 'Failed to delete avatar', details);
        return okText({ ...details, result, delivery: dryRun ? undefined : deliveryForSelfConfigReceipt(result.receipt) });
      }
      const target = trimString(args.target);
      const patch = record(args.patch);
      if (!target) return errorText('target is required', details);
      if (!patch) return errorText('patch object is required', details);
      const result = await selfConfig.patch({
        target,
        patch,
        confirm: args.confirm === true,
        dryRun,
        conversationId,
      });
      return okText({
        ...details,
        result,
        delivery: !dryRun && result.ok ? deliveryForSelfConfigReceipt(result.receipt) : undefined,
      });
    } catch (error) {
      return errorText(error instanceof Error ? error.message : String(error), details);
    }
  }

  if (mode === 'automation' && command === 'prepare_source') {
    const config = deps.getConfig?.();
    if (!config || !deps.getWorkspace) return errorText('MCP source preparation is unavailable in this runtime.', details);
    if (deps.authorizeCapability && !(await deps.authorizeCapability('xopc.automations.prepare_source', args))) {
      return errorText('Source preparation denied', details);
    }
    const input = AutomationMcpSourceInput.parse(args);
    if (dryRun) return okText({ ...details, result: { dryRun: true, ...input } });
    return okText({
      ...details,
      result: await prepareAutomationMcpSource(input, {
        conversationId: deps.getCurrentConversationId?.(),
        agentId: deps.getCurrentAgentId?.(),
        canConfigure: deps.canConfigureFromConversation?.() === true,
        workspaceDir: deps.getWorkspace(),
        readConfig: () => deps.getConfig?.() ?? config,
        signal,
      }),
    });
  }

  if (mode === 'automation' && ['get_run', 'run_events', 'metrics', 'events', 'deliveries', 'product_events'].includes(command)) {
    const projectedInput = command === 'metrics' ? {} : command === 'events'
      ? { type: args.eventType, source: args.source, limit: args.limit }
      : command === 'deliveries'
        ? { runId: args.runId, limit: args.limit }
        : command === 'product_events'
          ? { eventType: args.eventType, source: args.source, payloadKey: args.payloadKey, payloadValue: args.payloadValue, limit: args.limit }
          : { id: args.runId ?? args.id, ...(command === 'get_run' && args.waitMs !== undefined ? { waitMs: args.waitMs } : {}) };
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['automations.read'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    const result = await capabilities.call(`xopc.automations.${command}`, projectedInput, caller);
    return okText({ ...details, result });
  }

  if (mode === 'automation' && ['draft', 'repair_draft', 'simulate'].includes(command)) {
    const operation = `xopc.automations.${command}`;
    const { idempotencyKey, ...input } = args;
    if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string') return errorText('idempotencyKey must be a string', details);
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: [command === 'simulate' ? 'automations.read' : 'automations.write'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    if (dryRun && command !== 'simulate') return okText({ ...details, result: { ok: true, dryRun: true, input } });
    return okText({
      ...details,
      result: await capabilities.call(operation, input, caller, {
        ...capabilities.describe(operation, caller),
        idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : toolCallId,
      }),
    });
  }

  if (mode === 'automation' && ['get', 'list', 'history'].includes(command)) {
    const id = trimString(args.automationId) ?? trimString(args.id);
    const projectId = command === 'get' || (command === 'history' && id) ? undefined : currentProjectId(args, deps);
    const projectedInput = command === 'get' ? { id } : command === 'list' ? { projectId }
      : { automationId: id, projectId, limit: args.limit ?? 20 };
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['automations.read'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    const result = await capabilities.call(`xopc.automations.${command}`, projectedInput, caller);
    return okText({ ...details, result, delivery: deliveryForXopcResult(mode, command, result, dryRun) });
  }

  return null;
}

export async function handleAgent(
  command: string,
  args: Record<string, unknown>,
  dryRun: boolean,
  capabilities: CapabilityDispatcher,
  deps: XopcUseToolDeps,
  toolCallId: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const readCommands = new Set(['list', 'get']);
  const writeCommands = new Set(['create', 'update', 'patch_profile', 'set_default', 'disable', 'delete', 'purge']);
  if (!readCommands.has(command) && !writeCommands.has(command)) {
    return { ok: false, error: `Unsupported agent command: ${command}` };
  }

  const operation = `xopc.agents.${command}`;
  const { idempotencyKey, ...fields } = args;
  if (idempotencyKey !== undefined && !trimString(idempotencyKey)) {
    return { ok: false, error: 'idempotencyKey must be a non-empty string' };
  }
  const input = command === 'list' ? {} : fields;
  const caller: CapabilityContext = {
    principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
    surface: 'agent',
    scopes: writeCommands.has(command) ? ['gateway.admin'] : ['agents.read'],
    actor: { kind: 'agent', id: deps.getCurrentAgentId?.() ?? 'main' },
    authorize: deps.authorizeCapability ?? (() => true),
    signal,
  };
  if (dryRun && writeCommands.has(command)) {
    const validatedInput = await capabilities.validateInput(operation, input, caller);
    return { ok: true, dryRun: true, action: command, input: validatedInput };
  }
  const expected = writeCommands.has(command)
    ? { ...capabilities.describe(operation, caller), idempotencyKey: trimString(idempotencyKey) ?? toolCallId }
    : undefined;
  const result = await capabilities.call(operation, input, caller, expected);
  if (writeCommands.has(command)) deps.onAgentCatalogMutate?.();
  return result;
}

export async function handleAutomation(
  command: string,
  args: Record<string, unknown>,
  deps: XopcUseToolDeps,
  dryRun: boolean,
  capabilities: CapabilityDispatcher,
  toolCallId: string,
): Promise<unknown> {
  const automations = deps.getAutomationService?.();
  if (!automations) return { ok: false, error: 'Automation service is unavailable' };
  const invoke = async (operation: string, input: unknown) => {
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      conversationId: deps.getCurrentConversationId?.(),
      scopes: ['automations.write'],
      authorize: deps.authorizeCapability ?? (() => true),
    };
    try {
      const schema = operation === 'xopc.automations.delete' ? AutomationDeleteOutputSchema
        : operation === 'xopc.automations.cancel' ? AutomationCancelOutputSchema
        : operation === 'xopc.automations.read' ? AutomationReadOutputSchema
        : operation === 'xopc.automations.read_all' ? AutomationReadAllOutputSchema
        : operation === 'xopc.automations.replay_event' || operation === 'xopc.automations.retry_delivery' ? AutomationRecoveryOutputSchema
        : operation === 'xopc.automations.run' || operation === 'xopc.automations.rerun' ? AutomationRunMutationOutputSchema
        : AutomationMutationOutputSchema;
      return schema.parse(await capabilities.call(
        operation,
        input,
        caller,
        { ...capabilities.describe(operation, caller), idempotencyKey: trimString(args.idempotencyKey) ?? toolCallId },
      ));
    } catch (error) {
      if (error instanceof CapabilityError) return { ok: false as const, error: error.message, code: error.code };
      throw error;
    }
  };

  if (command === 'cancel' || command === 'read' || command === 'read_all') {
    const input = command === 'read_all'
      ? AutomationReadAllInputSchema.parse({ projectId: trimString(args.projectId) })
      : CapabilityResourceInputSchema.parse({ id: trimString(args.runId) ?? trimString(args.id) });
    if (dryRun) return { ok: true, dryRun: true, action: command, input };
    return invoke(`xopc.automations.${command}`, input);
  }

  if (command === 'replay_event' || command === 'retry_delivery') {
    const reason = trimString(args.reason);
    if (!reason) return { ok: false, error: 'reason is required' };
    const input = command === 'replay_event'
      ? { id: trimString(args.eventId) ?? trimString(args.id), reason }
      : {
          runId: trimString(args.runId) ?? trimString(args.id),
          destinationKey: trimString(args.destinationKey),
          reason,
        };
    if (command === 'replay_event' && !input.id) return { ok: false, error: 'eventId is required' };
    if (command === 'retry_delivery' && !input.runId) return { ok: false, error: 'runId is required' };
    if (command === 'retry_delivery' && !input.destinationKey) return { ok: false, error: 'destinationKey is required' };
    if (dryRun) return { ok: true, dryRun: true, action: command, input };
    return invoke(`xopc.automations.${command}`, input);
  }

  if (command === 'create') {
    const source = automationPayload(args, 'automation');
    const explicitProjectId = trimString(args.projectId) ?? trimString(source.projectId);
    const projectId = explicitProjectId ?? currentProjectId({}, deps);
    if (dryRun) {
      const projectError = automationProjectError(projectId, deps);
      if (projectError) return { ok: false, error: projectError };
    }
    const input = AutomationCreateCapabilityInputSchema.parse({
      ...pickDefined(source, [
        'id', 'name', 'description', 'enabled', 'trigger', 'action', 'safety', 'conversationMode',
        'delivery', 'reliability', 'state',
      ]),
      ...(projectId ? { projectId } : {}),
    });
    if (dryRun) return { ok: true, dryRun: true, action: 'create_automation', input, projectId };
    const result = await invoke('xopc.automations.create', input);
    return { ...result, ...(result.ok && projectId ? { projectId } : {}) };
  }

  if (command === 'update') {
    const id = trimString(args.automationId) ?? trimString(args.id);
    if (!id) return { ok: false, error: 'automationId is required' };
    const source = automationPayload(args, 'patch');
    const patch = AutomationUpdatePatchSchema.parse(pickDefined(source, [
      'name', 'description', 'projectId', 'enabled', 'trigger', 'action', 'safety', 'conversationMode',
      'delivery', 'reliability', 'state',
    ]));
    if (dryRun) {
      const projectError = automationProjectError(patch.projectId, deps);
      if (projectError) return { ok: false, error: projectError };
      return { ok: true, dryRun: true, action: 'update_automation', automationId: id, patch };
    }
    if ((args.idempotencyKey !== undefined || getAutomationSetup(deps.getCurrentConversationId?.())?.automationId) && args.expectedRevision === undefined) {
      return { ok: false, error: 'Idempotent automation changes require expectedRevision from the original read' };
    }
    const expectedRevision = args.expectedRevision !== undefined ? args.expectedRevision : (await automations.get(id))?.updatedAtMs;
    if (expectedRevision === undefined) return { ok: false, error: `Automation not found: ${id}` };
    return invoke('xopc.automations.update', { id, patch, expectedRevision });
  }

  if (command === 'rerun') {
    const runId = trimString(args.runId) ?? trimString(args.id);
    if (!runId) return { ok: false, error: 'runId is required' };
    if (dryRun) return { ok: true, dryRun: true, action: 'rerun_automation', runId };
    return invoke('xopc.automations.rerun', { id: runId });
  }

  if (!['delete', 'run', 'pause', 'resume'].includes(command)) {
    return { ok: false, error: `Unsupported automation command: ${command}` };
  }

  const id = trimString(args.automationId) ?? trimString(args.id);
  if (!id) return { ok: false, error: 'automationId is required' };
  if (!dryRun && command === 'run') return invoke('xopc.automations.run', { id });
  if (!dryRun && command === 'delete') {
    if ((args.idempotencyKey !== undefined || getAutomationSetup(deps.getCurrentConversationId?.())?.automationId) && args.expectedRevision === undefined) {
      return { ok: false, error: 'Idempotent deletion requires the original expectedRevision' };
    }
    const expectedRevision = args.expectedRevision !== undefined ? args.expectedRevision : (await automations.get(id))?.updatedAtMs ?? null;
    return invoke('xopc.automations.delete', { id, expectedRevision });
  }
  if (!dryRun && (command === 'pause' || command === 'resume')) {
    if ((args.idempotencyKey !== undefined || getAutomationSetup(deps.getCurrentConversationId?.())?.automationId) && args.expectedRevision === undefined) {
      return { ok: false, error: 'Idempotent automation changes require expectedRevision from the original read' };
    }
    const expectedRevision = args.expectedRevision !== undefined ? args.expectedRevision : (await automations.get(id))?.updatedAtMs;
    if (expectedRevision === undefined) return { ok: false, error: `Automation not found: ${id}` };
    return invoke('xopc.automations.set_enabled', { id, enabled: command === 'resume', expectedRevision });
  }
  const current = await automations.get(id);
  if (!current) return { ok: false, error: `Automation not found: ${id}` };
  if (dryRun) {
    return { ok: true, dryRun: true, action: `${command}_automation`, automationId: id, automation: current };
  }

  return { ok: false, error: `Automation command failed: ${command}` };
}
