import { randomUUID } from 'node:crypto';

import type { AgentToolResult } from '@earendil-works/pi-agent-core';
import {
  CapabilityCallSchema,
  ChatPreviewCreateInputSchema,
  ChatPreviewReviseInputSchema,
  NoteDeleteOutputSchema,
  NoteGetOutputSchema,
  ProjectCreateInputSchema,
  ProjectDeleteInputSchema,
  ProjectDeleteOutputSchema,
  ProjectEditInputSchema,
  ProjectMilestoneCreateInputSchema,
  ProjectMilestoneDeleteInputSchema,
  ProjectMilestoneDeleteOutputSchema,
  ProjectMilestoneOutputSchema,
  ProjectMilestoneUpdateInputSchema,
  ProjectMutationOutputSchema,
  ProjectResolveWorkspaceInputSchema,
  ProjectResolveWorkspaceOutputSchema,
  ProjectSetPinnedInputSchema,
  ProjectUpdateCreateInputSchema,
  ProjectUpdateOutputSchema,
  ProjectContextSaveInputSchema,
  ProjectContextSaveOutputSchema,
  ProjectContextRemoveInputSchema,
  ProjectContextRemoveOutputSchema,
  ProductReadContracts,
  projectComparisonIdsSchema,
} from '@xopcai/gateway-contract';

import type { CapabilityContext, CapabilityDispatcher } from '../../capabilities/runtime/dispatcher.js';
import {
  listSessionContextItems,
  removeSessionContextItem,
  upsertSessionContextItem,
} from '../../gateway/session-context-items.js';
import { localAppCapabilities } from '../../local-apps/capabilities/runtime.js';
import type { NoteKind, NoteStatus } from '../../notes/index.js';

import { deliveryForXopcResult, deliveryText } from './xopc-use-delivery.js';
import {
  currentProjectId,
  enumValue,
  errorText,
  okText,
  optionalString,
  pickDefined,
  record,
  stringArray,
  trimString,
  type XopcUseDetails,
  type XopcUseToolDeps,
} from './xopc-use-shared.js';

const NOTE_KINDS = new Set<NoteKind>(['thought', 'todo', 'voice', 'media', 'bookmark', 'mixed', 'task']);
const NOTE_STATUSES = new Set<NoteStatus>(['inbox', 'processed', 'archived', 'trashed']);

function projectWorkspaceRootArg(args: Record<string, unknown>): string | undefined {
  return trimString(args.workspaceRoot) ?? trimString(args.workspacePath) ?? trimString(args.path);
}

function optionalProjectWorkspaceRootArg(args: Record<string, unknown>): string | null | undefined {
  if (args.workspaceRoot !== undefined) return optionalString(args.workspaceRoot);
  if (args.workspacePath !== undefined) return optionalString(args.workspacePath);
  if (args.path !== undefined) return optionalString(args.path);
  return undefined;
}

export async function handleDirectWorkspaceCommand(
  details: XopcUseDetails,
  args: Record<string, unknown>,
  deps: XopcUseToolDeps,
  capabilities: CapabilityDispatcher,
  toolCallId: string,
  signal?: AbortSignal,
): Promise<AgentToolResult<XopcUseDetails> | null> {
  const { mode, command, dryRun } = details;

  if (mode === 'local_app' && (command === 'capabilities' || command === 'invoke')) {
    const apps = deps.getLocalAppService?.();
    if (!apps) return errorText('Local app service is unavailable', details);
    if (typeof args.extensionId !== 'string') return errorText('extensionId is required', details);
    const manifestDigest = command === 'capabilities' ? apps.getUiGrant(args.extensionId).manifestDigest : args.manifestDigest;
    if (typeof manifestDigest !== 'string') return errorText('A discovered manifestDigest is required', details);
    if (command === 'invoke' && typeof args.grantRevision !== 'string') return errorText('A discovered grantRevision is required', details);
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['gateway.admin'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    const runtime = localAppCapabilities(
      apps,
      capabilities,
      args.extensionId,
      manifestDigest,
      caller,
      command === 'invoke' ? (args.grantRevision as string) : undefined,
    );
    if (command === 'capabilities') return okText({ ...details, result: runtime.list() });
    if (dryRun) return errorText('Use capabilities to inspect the pinned contract; invoke does not execute in dryRun', details);
    if (typeof args.capabilityId !== 'string') return errorText('capabilityId is required', details);
    const call = CapabilityCallSchema.parse(args.call);
    return okText({ ...details, result: await runtime.call(args.capabilityId, call) });
  }

  if (mode === 'local_app' && (command === 'layout_get' || command === 'layout_patch')) {
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['gateway.admin'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    if (command === 'layout_get') {
      const result = await capabilities.call('xopc.local_apps.layout_get', {}, caller);
      return okText({ ...details, result });
    }
    const { idempotencyKey, ...patchInput } = args;
    if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string') {
      return errorText('idempotencyKey must be a string', details);
    }
    if (dryRun) {
      return okText({ ...details, result: { ok: true, dryRun: true, patch: patchInput } });
    }
    const operation = 'xopc.local_apps.layout_patch';
    const result = await capabilities.call(operation, patchInput, caller, {
      ...capabilities.describe(operation, caller),
      idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : toolCallId,
    });
    return okText({ ...details, result });
  }

  if (
    mode === 'local_app'
    && (
      command === 'records_collections'
      || command === 'records_list'
      || command === 'records_upsert'
      || command === 'records_delete'
      || command === 'records_review'
    )
  ) {
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['gateway.admin'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    const { idempotencyKey, localAppId, id, ...rest } = args;
    const recordInput: Record<string, unknown> = { ...rest };
    if (recordInput.appId === undefined && recordInput.extensionId === undefined) {
      const aliasAppId = localAppId ?? id;
      if (aliasAppId !== undefined) recordInput.appId = aliasAppId;
    }
    const operation = `xopc.local_apps.${command}`;
    if (command === 'records_collections' || command === 'records_list') {
      const result = await capabilities.call(operation, recordInput, caller);
      return okText({ ...details, result });
    }
    if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string') {
      return errorText('idempotencyKey must be a string', details);
    }
    if (dryRun) {
      await capabilities.validateInput(operation, recordInput, caller);
      return okText({ ...details, result: { ok: true, dryRun: true, input: recordInput } });
    }
    const result = await capabilities.call(operation, recordInput, caller, {
      ...capabilities.describe(operation, caller),
      idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : toolCallId,
    });
    return okText({ ...details, result });
  }

  if (mode === 'local_app' && (command === 'get' || command === 'list' || command === 'validate')) {
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['gateway.admin'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    const id = args.localAppId ?? args.id;
    const result = (await capabilities.call(`xopc.local_apps.${command}`, command === 'list' ? {} : { id }, caller)) as Record<string, unknown>;
    if (command === 'validate') Object.assign(result, await capabilities.call('xopc.local_apps.get', { id }, caller));
    const appId = deliveryText(record(result.app)?.id);
    const snapshot = appId && command !== 'list' ? deps.getLocalAppService?.()?.materializeSnapshot(appId) : undefined;
    const deliveryResult = snapshot ? { ...result, snapshot } : result;
    return okText({ ...details, result: { ok: true, ...result }, delivery: deliveryForXopcResult(mode, command, deliveryResult, dryRun) });
  }

  if (mode === 'local_app' && command === 'record_acceptance') {
    const { idempotencyKey, localAppId, ...input } = args;
    if (idempotencyKey !== undefined && typeof idempotencyKey !== 'string') return errorText('idempotencyKey must be a string', details);
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['gateway.admin'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    if (dryRun) return okText({ ...details, result: { ok: true, dryRun: true, input } });
    const operation = 'xopc.local_apps.record_acceptance';
    return okText({
      ...details,
      result: await capabilities.call(operation, { ...input, id: localAppId ?? input.id }, caller, {
        ...capabilities.describe(operation, caller),
        idempotencyKey: typeof idempotencyKey === 'string' ? idempotencyKey : toolCallId,
      }),
    });
  }

  if (mode === 'note' && ['project_summaries', 'history', 'snapshot', 'preview_edit'].includes(command)) {
    const projectedInput = command === 'project_summaries' ? {} : {
      id: args.noteId ?? args.id,
      ...(command === 'snapshot' ? { timestamp: args.timestamp } : {}),
      ...(command === 'preview_edit' ? { instruction: args.instruction, markdown: args.markdown } : {}),
    };
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.read'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    const result = (await capabilities.call(`xopc.notes.${command}`, projectedInput, caller)) as Record<string, unknown>;
    return okText({
      ...details,
      result: command === 'preview_edit' ? { ok: true, ...result } : result,
      delivery: deliveryForXopcResult(mode, command, result, dryRun),
    });
  }

  if (mode === 'note' && (command === 'get' || command === 'list')) {
    const id = args.noteId ?? args.id;
    const projectId = currentProjectId(args, deps);
    const capabilityId = `xopc.notes.${command}`;
    const context: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.read', 'tasks.read'],
      allowedCapabilities: ['xopc.notes.get', 'xopc.notes.list'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    const input = command === 'get' ? { id } : {
      ...Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'conversationId')),
      ...(projectId ? { projectId } : {}),
      limit: args.limit ?? 20,
    };
    const result = (await capabilities.call(capabilityId, input, context)) as Record<string, unknown>;
    return okText({
      ...details,
      result: { ok: true, ...result, ...(command === 'list' && projectId ? { projectId } : {}) },
      delivery: deliveryForXopcResult(mode, command, result, dryRun),
    });
  }

  if (mode === 'project' && command === 'compare') {
    const ids = projectComparisonIdsSchema.safeParse(args.projectIds);
    if (!ids.success) return errorText('projectIds must contain two to four distinct project IDs', details);
    const context: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.read'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    const projects = await Promise.all(ids.data.map(async id => {
      const result = await capabilities.call('xopc.projects.get', { id }, context);
      return ProductReadContracts['xopc.projects.get'].output.parse(result).project;
    }));
    const { buildProjectComparison } = await import('../../projects/project-comparison.js');
    return okText({
      ...details,
      result: { ok: true, projects },
      delivery: dryRun ? undefined : buildProjectComparison(projects),
    });
  }

  if (mode === 'project' && ['get', 'list', 'list_milestones', 'list_updates', 'list_context'].includes(command)) {
    const id = args.projectId ?? args.id ?? (command === 'list_context' ? currentProjectId(args, deps) : undefined);
    if (command === 'list_context' && (args.scope === 'session' || !id)) {
      const conversationId = trimString(args.conversationId) ?? deps.getCurrentConversationId?.();
      if (!conversationId) return errorText('projectId or active conversationId is required', details);
      const items = listSessionContextItems(conversationId);
      return okText({ ...details, result: { ok: true, scope: 'session', conversationId, items } });
    }
    const projectedInput = command === 'list'
      ? Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'conversationId'))
      : { id, ...((command === 'list_updates' || command === 'list_context') && args.limit !== undefined ? { limit: args.limit } : {}) };
    const context: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.read'],
      authorize: deps.authorizeCapability ?? (() => true),
      signal,
    };
    const result = await capabilities.call(`xopc.projects.${command}`, projectedInput, context);
    return okText({ ...details, result, delivery: deliveryForXopcResult(mode, command, result, dryRun) });
  }

  return null;
}

export async function handleProject(
  command: string,
  args: Record<string, unknown>,
  deps: XopcUseToolDeps,
  dryRun: boolean,
  capabilities: CapabilityDispatcher,
): Promise<unknown> {
  const projects = deps.getProjectService?.();
  if (!projects) return { ok: false, error: 'Project service is unavailable' };

  if (command === 'resolve_workspace') {
    if (args.idempotencyKey !== undefined && !trimString(args.idempotencyKey)) return { ok: false, error: 'Invalid idempotencyKey' };
    const input = ProjectResolveWorkspaceInputSchema.parse({
      ...pickDefined(args, ['agentId', 'defaultAgentId', 'projectKind', 'autoCreate', 'conversationId']),
      workspacePath: projectWorkspaceRootArg(args),
    });
    if (dryRun) return { ok: true, dryRun: true, action: 'resolve_project_workspace', input };
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.write'],
      actor: { kind: 'agent', id: deps.getCurrentAgentId?.() },
      authorize: deps.authorizeCapability ?? (() => true),
    };
    const operation = 'xopc.projects.resolve_workspace';
    const result = ProjectResolveWorkspaceOutputSchema.parse(await capabilities.call(
      operation,
      input,
      caller,
      { ...capabilities.describe(operation, caller), idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID() },
    ));
    const { ok: _ok, ...match } = result;
    return result.project ? { ok: true, match } : { ok: false, error: 'No project matched workspace path' };
  }

  if (command === 'create' || command === 'update') {
    const fields = [
      'name', 'description', 'defaultAgentId', 'createWorkspaceRoot', 'executionMode', 'brief', 'instructions',
      'outcome', 'successCriteria', 'scope', 'nonGoals', 'health', 'ownerId', 'targetAt',
    ];
    const values = pickDefined(args, fields);
    const workspaceRoot = command === 'create' ? projectWorkspaceRootArg(args) : optionalProjectWorkspaceRootArg(args);
    if (workspaceRoot !== undefined) values.workspaceRoot = workspaceRoot;
    if (args.workspaceRoot !== undefined && typeof args.workspaceRoot !== 'string' && args.workspaceRoot !== null) {
      values.workspaceRoot = args.workspaceRoot;
    }
    if (args.idempotencyKey !== undefined && !trimString(args.idempotencyKey)) return { ok: false, error: 'Invalid idempotencyKey' };
    let input: unknown;
    if (command === 'create') {
      input = ProjectCreateInputSchema.parse({ ...values, ...pickDefined(args, ['projectKind', 'autoUnderstand']) });
    } else {
      const id = trimString(args.projectId) ?? trimString(args.id);
      if (!id) return { ok: false, error: 'projectId is required' };
      if (args.idempotencyKey !== undefined && args.expectedVersion === undefined) {
        return { ok: false, error: 'Stable retries require the original expectedVersion' };
      }
      const project = args.expectedVersion === undefined ? projects.get(id) : undefined;
      if (args.expectedVersion === undefined && !project) return { ok: false, error: 'Project not found' };
      input = ProjectEditInputSchema.parse({
        id,
        expectedVersion: args.expectedVersion === undefined ? project?.version : args.expectedVersion,
        patch: { ...values, ...pickDefined(args, ['status']) },
      });
    }
    if (dryRun) return { ok: true, dryRun: true, action: `${command}_project`, input };
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.write'],
      actor: { kind: 'agent', id: deps.getCurrentAgentId?.() },
      authorize: deps.authorizeCapability ?? (() => true),
    };
    const operation = `xopc.projects.${command}`;
    return ProjectMutationOutputSchema.parse(await capabilities.call(
      operation,
      input,
      caller,
      { ...capabilities.describe(operation, caller), idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID() },
    ));
  }

  if (command === 'pin' || command === 'unpin' || command === 'delete') {
    const id = trimString(args.projectId) ?? trimString(args.id);
    if (!id) return { ok: false, error: 'projectId is required' };
    if (args.idempotencyKey !== undefined && !trimString(args.idempotencyKey)) return { ok: false, error: 'Invalid idempotencyKey' };
    if (args.idempotencyKey !== undefined && args.expectedVersion === undefined) {
      return { ok: false, error: 'Stable retries require the original expectedVersion' };
    }
    const project = args.expectedVersion === undefined ? projects.get(id) : undefined;
    if (args.expectedVersion === undefined && !project) return { ok: false, error: 'Project not found' };
    const common = { id, expectedVersion: args.expectedVersion === undefined ? project?.version : args.expectedVersion };
    const input = command === 'delete'
      ? ProjectDeleteInputSchema.parse(common)
      : ProjectSetPinnedInputSchema.parse({ ...common, pinned: command === 'pin' });
    if (dryRun) return { ok: true, dryRun: true, action: `${command}_project`, input };
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.write'],
      actor: { kind: 'agent', id: deps.getCurrentAgentId?.() },
      authorize: deps.authorizeCapability ?? (() => true),
    };
    const operation = command === 'delete' ? 'xopc.projects.delete' : 'xopc.projects.set_pinned';
    const result = await capabilities.call(operation, input, caller, {
      ...capabilities.describe(operation, caller),
      idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID(),
    });
    return (command === 'delete' ? ProjectDeleteOutputSchema : ProjectMutationOutputSchema).parse(result);
  }

  if (['create_milestone', 'update_milestone', 'delete_milestone', 'create_update'].includes(command)) {
    const projectId = trimString(args.projectId) ?? trimString(args.id);
    if (!projectId) return { ok: false, error: 'projectId is required' };
    const operation = `xopc.projects.${command}`;
    let input: unknown;
    if (command === 'create_milestone') {
      input = ProjectMilestoneCreateInputSchema.parse({ projectId, ...pickDefined(args, ['title', 'description', 'status', 'targetAt', 'sortOrder']) });
    } else if (command === 'create_update') {
      if (args.idempotencyKey !== undefined && args.expectedVersion === undefined) {
        return { ok: false, error: 'Stable retries require the original expectedVersion' };
      }
      input = ProjectUpdateCreateInputSchema.parse({
        projectId,
        ...pickDefined(args, ['health', 'summary', 'progress', 'risks', 'nextSteps']),
        expectedVersion: args.expectedVersion === undefined ? projects.get(projectId)?.version : args.expectedVersion,
      });
    } else {
      const id = trimString(args.milestoneId);
      if (args.idempotencyKey !== undefined && args.expectedRevision === undefined) {
        return { ok: false, error: 'Stable retries require the original expectedRevision' };
      }
      const expectedRevision = args.expectedRevision === undefined
        ? projects.listMilestones(projectId).find(item => item.id === id)?.updatedAt
        : args.expectedRevision;
      const common = { projectId, id, expectedRevision };
      input = command === 'delete_milestone'
        ? ProjectMilestoneDeleteInputSchema.parse(common)
        : ProjectMilestoneUpdateInputSchema.parse({ ...common, patch: pickDefined(args, ['title', 'description', 'status', 'targetAt', 'sortOrder']) });
    }
    if (dryRun) return { ok: true, dryRun: true, action: command, input };
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.write'],
      actor: { kind: 'agent', id: deps.getCurrentAgentId?.() },
      authorize: deps.authorizeCapability ?? (() => true),
    };
    const result = await capabilities.call(operation, input, caller, {
      ...capabilities.describe(operation, caller),
      idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID(),
    });
    return (command === 'create_update'
      ? ProjectUpdateOutputSchema
      : command === 'delete_milestone'
        ? ProjectMilestoneDeleteOutputSchema
        : ProjectMilestoneOutputSchema).parse(result);
  }

  if (command === 'save_context' || command === 'remove_context') {
    const scope = args.scope === 'session' ? 'session' : 'project';
    const projectId = scope === 'project' ? (trimString(args.projectId) ?? trimString(args.id) ?? currentProjectId(args, deps)) : undefined;
    const conversationId = trimString(args.conversationId) ?? deps.getCurrentConversationId?.();
    const actor = { kind: 'agent' as const, id: deps.getCurrentAgentId?.() };

    if (scope === 'session' || !projectId) {
      if (!conversationId) return { ok: false, error: 'projectId or active conversationId is required' };
      if (command === 'remove_context') {
        const itemId = trimString(args.itemId) ?? trimString(args.id);
        if (!itemId) return { ok: false, error: 'itemId is required' };
        if (dryRun) return { ok: true, dryRun: true, action: 'remove_session_context', conversationId, itemId };
        return { ok: true, scope: 'session', deleted: removeSessionContextItem(conversationId, itemId) };
      }
      const target = trimString(args.target) ?? trimString(args.url);
      if (!target) return { ok: false, error: 'target (or url) is required' };
      const parsed = ProjectContextSaveInputSchema.omit({ projectId: true }).parse({
        ...pickDefined(args, ['kind', 'title', 'summary', 'category', 'pinned']),
        target,
      });
      if (dryRun) return { ok: true, dryRun: true, action: 'save_session_context', conversationId, input: parsed };
      const item = upsertSessionContextItem(conversationId, parsed, actor);
      if (!item) return { ok: false, error: 'Session not found' };
      return { ok: true, scope: 'session', item };
    }

    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.write'],
      actor,
      authorize: deps.authorizeCapability ?? (() => true),
    };
    if (command === 'remove_context') {
      const itemId = trimString(args.itemId) ?? trimString(args.contextId) ?? (args.projectId ? trimString(args.id) : undefined);
      if (!itemId) return { ok: false, error: 'itemId is required' };
      const input = ProjectContextRemoveInputSchema.parse({ projectId, id: itemId });
      if (dryRun) return { ok: true, dryRun: true, action: 'remove_project_context', input };
      const result = await capabilities.call('xopc.projects.remove_context', input, caller, {
        ...capabilities.describe('xopc.projects.remove_context', caller),
        idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID(),
      });
      return ProjectContextRemoveOutputSchema.parse(result);
    }

    const target = trimString(args.target) ?? trimString(args.url);
    if (!target) return { ok: false, error: 'target (or url) is required' };
    const input = ProjectContextSaveInputSchema.parse({
      projectId,
      ...pickDefined(args, ['kind', 'title', 'summary', 'category', 'pinned']),
      target,
      ...(conversationId ? { conversationId } : {}),
    });
    if (dryRun) return { ok: true, dryRun: true, action: 'save_project_context', input };
    const result = await capabilities.call('xopc.projects.save_context', input, caller, {
      ...capabilities.describe('xopc.projects.save_context', caller),
      idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID(),
    });
    return ProjectContextSaveOutputSchema.parse(result);
  }

  return { ok: false, error: `Unsupported project command: ${command}` };
}

export async function handleNote(
  command: string,
  args: Record<string, unknown>,
  deps: XopcUseToolDeps,
  dryRun: boolean,
  capabilities: CapabilityDispatcher,
): Promise<unknown> {
  const notes = deps.getNotesService?.();
  if (!notes) return { ok: false, error: 'Notes service is unavailable' };
  const invoke = async (operation: string, input: unknown) => {
    const context: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.write'],
      authorize: deps.authorizeCapability ?? (() => true),
      actor: { kind: 'agent', id: deps.getCurrentAgentId?.() ?? 'main' },
    };
    return NoteGetOutputSchema.parse(await capabilities.call(
      operation,
      input,
      context,
      { ...capabilities.describe(operation, context), idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID() },
    ));
  };

  if (command === 'create') {
    const projectId = currentProjectId(args, deps);
    const projectService = projectId ? deps.getProjectService?.() : undefined;
    if (projectId && !projectService) return { ok: false, error: 'Project service is unavailable' };
    const project = projectId ? projectService?.get(projectId) : undefined;
    if (projectId && !project) return { ok: false, error: `Project not found: ${projectId}` };
    const markdown = typeof args.markdown === 'string' ? args.markdown : trimString(args.content) ?? '';
    const input = {
      title: trimString(args.title),
      markdown,
      kind: enumValue(args.kind, NOTE_KINDS),
      tags: stringArray(args.tags),
      capturedVia: { channel: 'web' as const },
      pinned: args.pinned === true,
    };
    if (dryRun) return { ok: true, dryRun: true, action: 'create_note', input, projectId };
    const { note } = await invoke('xopc.notes.create', { ...input, projectId });
    return { ok: true, note, ...(projectId ? { projectId } : {}) };
  }

  if (command === 'append') {
    const id = trimString(args.noteId) ?? trimString(args.id);
    const content = trimString(args.content);
    if (!id) return { ok: false, error: 'noteId is required' };
    if (!content) return { ok: false, error: 'content is required' };
    const heading = trimString(args.heading);
    if (dryRun) return { ok: true, dryRun: true, action: 'append_note', noteId: id, heading, content };
    const { note } = await invoke('xopc.notes.append', { id, content, heading, expectedRevision: args.expectedRevision });
    return { ok: true, note };
  }

  if (command === 'update') {
    const id = trimString(args.noteId) ?? trimString(args.id);
    if (!id) return { ok: false, error: 'noteId is required' };
    if (args.title !== undefined && typeof args.title !== 'string') return { ok: false, error: 'Invalid note title' };
    if (args.markdown !== undefined && typeof args.markdown !== 'string') return { ok: false, error: 'Invalid note markdown' };
    if (args.tags !== undefined && !Array.isArray(args.tags)) return { ok: false, error: 'Invalid note tags' };
    const title = args.title as string | undefined;
    const markdown = args.markdown as string | undefined;
    const patch = {
      ...(args.title !== undefined ? { title } : {}),
      ...(args.markdown !== undefined ? { markdown } : {}),
      ...(args.kind !== undefined ? { kind: enumValue(args.kind, NOTE_KINDS) } : {}),
      ...(args.status !== undefined ? { status: enumValue(args.status, NOTE_STATUSES) } : {}),
      ...(args.tags !== undefined ? { tags: stringArray(args.tags) ?? [] } : {}),
      ...(typeof args.pinned === 'boolean' ? { pinned: args.pinned } : {}),
    };
    if (args.kind !== undefined && patch.kind === undefined) return { ok: false, error: 'Invalid note kind' };
    if (args.status !== undefined && patch.status === undefined) return { ok: false, error: 'Invalid note status' };
    if (args.idempotencyKey !== undefined && args.expectedRevision === undefined) {
      return { ok: false, error: 'Idempotent note updates require expectedRevision from the original read' };
    }
    if (dryRun) return { ok: true, dryRun: true, action: 'update_note', noteId: id, patch };
    const current = await notes.getNote(id);
    if (!current) return { ok: false, error: `Note not found: ${id}` };
    const { note } = await invoke('xopc.notes.update', { id, patch, expectedRevision: args.expectedRevision ?? current.remoteVersion ?? 1 });
    return { ok: true, note };
  }

  if (command === 'delete') {
    const id = trimString(args.noteId) ?? trimString(args.id);
    if (!id) return { ok: false, error: 'noteId is required' };
    if (dryRun) {
      const note = await notes.getNote(id);
      return note
        ? { ok: true, dryRun: true, action: 'delete_note', noteId: id, note }
        : { ok: false, error: `Note not found: ${id}` };
    }
    if (args.idempotencyKey !== undefined && args.expectedRevision === undefined) {
      return { ok: false, error: 'Stable retries require the original expectedRevision' };
    }
    let expectedRevision = args.expectedRevision;
    if (expectedRevision === undefined) {
      const note = await notes.getNote(id);
      if (!note) return { ok: false, error: `Note not found: ${id}` };
      expectedRevision = note.remoteVersion ?? 1;
    }
    const caller: CapabilityContext = {
      principalId: `agent:${deps.getCurrentAgentId?.() ?? 'main'}`,
      surface: 'agent',
      scopes: ['workspace.write'],
      authorize: deps.authorizeCapability ?? (() => true),
    };
    const operation = 'xopc.notes.delete';
    const result = NoteDeleteOutputSchema.parse(await capabilities.call(
      operation,
      { id, expectedRevision, revokeShares: args.revokeShares },
      caller,
      { ...capabilities.describe(operation, caller), idempotencyKey: trimString(args.idempotencyKey) ?? randomUUID() },
    ));
    return { ok: true, removed: result.deleted, noteId: id, revokedShares: result.revokedShares };
  }

  return { ok: false, error: `Unsupported note command: ${command}` };
}

export async function handleLocalApp(
  command: string,
  args: Record<string, unknown>,
  deps: XopcUseToolDeps,
  dryRun: boolean,
): Promise<unknown> {
  const localApps = deps.getLocalAppService?.();
  if (!localApps) return { ok: false, error: 'Local app service is unavailable' };

  if (command === 'store_search') {
    const q = trimString(args.query) ?? trimString(args.q);
    const category = trimString(args.category);
    const catalog = await localApps.listStoreApps({ q, category, page: 1, pageSize: 20 });
    return { ok: true, ...catalog };
  }

  if (command === 'store_install') {
    const packageName = trimString(args.packageName) ?? trimString(args.name);
    if (!packageName) return { ok: false, error: 'packageName is required' };
    const version = trimString(args.version);
    const remix = args.remix === true;
    if (dryRun) {
      return { ok: true, dryRun: true, action: 'install_store_app', input: { packageName, version, remix } };
    }
    const result = await localApps.installFromStore({ packageName, version, remix, verifiedOnly: false });
    return { ok: true, ...result };
  }

  if (command === 'create') {
    const name = trimString(args.name);
    const idea = trimString(args.idea);
    if (!name) return { ok: false, error: 'name is required' };
    if (!idea) return { ok: false, error: 'idea is required' };
    const input = { name, idea, description: trimString(args.description) };
    if (dryRun) return { ok: true, dryRun: true, action: 'create_local_app', input };
    return { ok: true, app: localApps.create(input, deps.getCurrentConversationId?.()) };
  }

  return { ok: false, error: `Unsupported local_app command: ${command}` };
}

export async function handleChatPreview(
  command: string,
  args: Record<string, unknown>,
  deps: XopcUseToolDeps,
  dryRun: boolean,
): Promise<unknown> {
  const previews = deps.getChatPreviewService?.();
  if (!previews) return { ok: false, error: 'Chat preview service is unavailable' };
  const id = trimString(args.previewId) ?? trimString(args.id);

  if (command === 'create') {
    const conversationId = deps.getCurrentConversationId?.();
    if (!conversationId) return { ok: false, error: 'A current conversation is required' };
    const input = ChatPreviewCreateInputSchema.parse(args);
    if (dryRun) return { ok: true, dryRun: true, action: 'create_chat_preview', input };
    return { ok: true, ...previews.create(conversationId, input) };
  }

  if (!id) return { ok: false, error: 'previewId is required' };
  if (command === 'get') {
    const preview = previews.get(id);
    const revision = previews.getRevision(id, trimString(args.sourceHash) ?? preview.latestRevision);
    return { ok: true, preview, revision };
  }
  if (command === 'revise') {
    const { previewId: _previewId, id: _id, ...rawInput } = args;
    const input = ChatPreviewReviseInputSchema.parse(rawInput);
    if (dryRun) return { ok: true, dryRun: true, action: 'revise_chat_preview', previewId: id, input };
    return { ok: true, ...previews.revise(id, input) };
  }
  return { ok: false, error: `Unsupported chat_preview command: ${command}` };
}
