import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { BrainInteractionPolicy } from '../../brain/storage.types.js';
import { getSessionInteractionPolicy, isReadOnlySessionTool } from '../session/interaction-policy-state.js';
import { getExecutionAuthority } from '../../infra/execution-authority.js';
import { isAssistantConversation } from '../../assistant/repository.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { mcpDelegatedRunPrincipal, TaskRunRepository } from '../../tasks/task-run-repository.js';
import { allowsReadOnlyRetryTool } from '../../tasks/task-retry-policy.js';

export const TASK_EXECUTION_TOOL_IDS: readonly string[] = ['task_collaboration'];

/** Only these product tools are exclusive to the Personal Agent permanent conversation. */
export const ASSISTANT_ONLY_TOOL_IDS: ReadonlySet<string> = new Set([
  'delegate_task',
  'follow_up',
  'inbox',
]);

export type ExecutionToolPolicy = Readonly<{
  assistantConversation: boolean;
  taskExecution: boolean;
  mcpDelegation?: boolean;
  readOnly?: boolean;
  readOnlyRetry?: boolean;
  nativeMcp: boolean;
  externalMaterialization: boolean;
  discovery: boolean;
  codemode: boolean;
  revision: string;
}>;

/** Resolve from persisted execution identity, never from tool names or model input. */
export function resolveExecutionToolPolicy(
  conversationId: string,
  interactionOverride?: BrainInteractionPolicy,
): ExecutionToolPolicy {
  const assistantConversation = isAssistantConversation(conversationId);
  const authority = getExecutionAuthority();
  const interaction = interactionOverride ?? getSessionInteractionPolicy(conversationId);
  const readOnly = interaction.mode === 'plan' || interaction.access === 'read-only';
  const taskSession = isXopcDatabaseOpen() ? new TaskConversationRepository().resolveActiveExecutionSession(conversationId) : undefined;
  const taskRun = taskSession?.runId ? new TaskRunRepository().get(taskSession.runId) : undefined;
  const readOnlyRetry = taskRun?.trigger.readOnlyRetry === true;
  const unrestricted = !readOnly && !readOnlyRetry && (!authority || authority.unrestrictedTools);
  const taskExecution = Boolean(taskSession);
  const mcpDelegation = Boolean(mcpDelegatedRunPrincipal(taskRun));
  return {
    assistantConversation,
    taskExecution,
    ...(mcpDelegation ? { mcpDelegation } : {}),
    readOnly,
    readOnlyRetry,
    nativeMcp: unrestricted,
    externalMaterialization: unrestricted,
    discovery: unrestricted,
    codemode: unrestricted,
    revision: `unified-tool-discovery-v2:${assistantConversation ? 'personal' : 'standard'}:${interaction.mode}:${interaction.access}:${interaction.approvalTier ?? 'auto'}:${interaction.sandbox ?? 'configured'}:${interaction.network ?? false}:${authority?.revision ?? ''}:${readOnlyRetry}`,
  };
}

export function allowsExecutionTool(policy: ExecutionToolPolicy, name: string): boolean {
  const authority = getExecutionAuthority();
  authority?.assertCurrent();
  if (policy.readOnly && !isReadOnlySessionTool(name)) return false;
  if (policy.readOnlyRetry && !allowsReadOnlyRetryTool(name)) return false;
  if (authority && !authority.allowsTool(name)) return false;
  if (TASK_EXECUTION_TOOL_IDS.includes(name) && !policy.taskExecution) return false;
  if (ASSISTANT_ONLY_TOOL_IDS.has(name) && !policy.assistantConversation) return false;
  return true;
}

export function filterExecutionTools(policy: ExecutionToolPolicy, tools: readonly AgentTool[]): AgentTool[] {
  return tools.filter(tool => allowsExecutionTool(policy, tool.name));
}
