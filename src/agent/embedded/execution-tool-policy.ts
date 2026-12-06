import type { AgentTool } from '@earendil-works/pi-agent-core';

import { getSessionInteractionPolicy, isReadOnlySessionTool } from '../session/interaction-policy.js';
import { getExecutionAuthority } from '../../infra/execution-authority.js';
import { isAssistantConversation } from '../../assistant/repository.js';
import { getXopcDatabase, isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { mcpDelegatedRunPrincipal, TaskRunRepository } from '../../tasks/task-run-repository.js';
import { allowsReadOnlyRetryTool } from '../../tasks/task-retry-policy.js';

export const TASK_EXECUTION_TOOL_IDS: readonly string[] = ['task_collaboration', 'publish_task_result'];

/** Only these 4 product tools are exclusive to the Personal Agent permanent conversation. */
export const ASSISTANT_ONLY_TOOL_IDS: ReadonlySet<string> = new Set([
  'delegate_task',
  'read_task_result',
  'follow_up',
  'inbox',
]);

export type ExecutionToolPolicy = Readonly<{
  assistantConversation: boolean;
  taskExecution: boolean;
  mcpDelegation?: boolean;
  privateRoutine?: boolean;
  followUp?: boolean;
  readOnly?: boolean;
  readOnlyRetry?: boolean;
  nativeMcp: boolean;
  externalMaterialization: boolean;
  discovery: boolean;
  codemode: boolean;
  revision: string;
}>;

/** Resolve from persisted execution identity, never from tool names or model input. */
export function resolveExecutionToolPolicy(conversationId: string): ExecutionToolPolicy {
  const assistantConversation = isAssistantConversation(conversationId);
  const authority = getExecutionAuthority();
  const interaction = getSessionInteractionPolicy(conversationId);
  const readOnly = interaction.mode === 'plan' || interaction.access === 'read-only';
  const taskSession = isXopcDatabaseOpen() ? new TaskConversationRepository().resolveActiveExecutionSession(conversationId) : undefined;
  const taskRun = taskSession?.runId ? new TaskRunRepository().get(taskSession.runId) : undefined;
  const readOnlyRetry = taskRun?.trigger.readOnlyRetry === true;
  const followUp = Boolean(taskSession && getXopcDatabase().db.prepare('SELECT 1 FROM home_followup_steps WHERE task_id=? UNION ALL SELECT 1 FROM home_followups WHERE root_task_id=? LIMIT 1').get(taskSession.taskId, taskSession.taskId));
  const privateRoutine = followUp || Boolean(taskSession && getXopcDatabase().db.prepare(`SELECT 1 FROM observation_routine_executions WHERE task_id=?
    UNION ALL SELECT 1 FROM observation_methods WHERE validation_task_id=?
    UNION ALL SELECT 1 FROM home_observation_trials WHERE task_id=? LIMIT 1`).get(taskSession.taskId, taskSession.taskId, taskSession.taskId));
  const unrestricted = !privateRoutine && !readOnly && !readOnlyRetry && (!authority || authority.unrestrictedTools);
  const taskExecution = Boolean(taskSession);
  const mcpDelegation = Boolean(mcpDelegatedRunPrincipal(taskRun));
  return {
    assistantConversation,
    taskExecution,
    ...(mcpDelegation ? { mcpDelegation } : {}),
    privateRoutine,
    followUp,
    readOnly,
    readOnlyRetry,
    nativeMcp: unrestricted,
    externalMaterialization: unrestricted,
    discovery: unrestricted,
    codemode: unrestricted,
    revision: `unified-tool-discovery-v2:${assistantConversation ? 'personal' : 'standard'}:${interaction.mode}:${interaction.access}:${interaction.approvalTier ?? 'auto'}:${interaction.sandbox ?? 'configured'}:${interaction.network ?? false}:${authority?.revision ?? ''}:${privateRoutine ? 'private-routine' : ''}:${readOnlyRetry}`,
  };
}

export function allowsExecutionTool(policy: ExecutionToolPolicy, name: string): boolean {
  const authority = getExecutionAuthority();
  authority?.assertCurrent();
  if (policy.privateRoutine && !PRIVATE_ROUTINE_TOOLS.has(name) && !(policy.followUp && name === 'task_collaboration')) return false;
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

// Private routines can read evidence and finalize their Task, never delegate or mutate external systems.
const PRIVATE_ROUTINE_TOOLS = new Set([
  'read_file', 'list_dir', 'list_directory', 'find', 'grep', 'web_search', 'web_fetch',
  'knowledge_search', 'knowledge_get', 'session_status', 'session_search', 'session_recall',
  'user_context_search', 'user_context_get', 'skills_list', 'skill_view', 'tool_manual', 'publish_task_result',
]);
