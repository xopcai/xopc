import { z } from 'zod';

import type { CapabilityContext, CapabilityDispatcher } from '../capabilities/runtime/dispatcher.js';
import {
  cancelMcpProtocolTask,
  getMcpProtocolTask,
  getMcpProtocolTaskResult,
  listMcpProtocolTasks,
} from './mcp-tasks.js';
import {
  getMcpPrompt,
  listMcpPrompts,
  listMcpResources,
  listMcpResourceTemplates,
  readMcpResource,
} from './resources-and-prompts.js';
import { filterMcpOutputForProjects } from './scope-guard.js';

export const McpBridgeProtocolActionSchema = z.discriminatedUnion('bridgeAction', [
  z.strictObject({ bridgeAction: z.literal('resources/list') }),
  z.strictObject({ bridgeAction: z.literal('resources/templates/list') }),
  z.strictObject({ bridgeAction: z.literal('resources/read'), uri: z.string().min(1).max(2048) }),
  z.strictObject({ bridgeAction: z.literal('prompts/list') }),
  z.strictObject({
    bridgeAction: z.literal('prompts/get'),
    name: z.string().min(1).max(200),
    arguments: z.record(z.string(), z.string()).optional(),
  }),
  z.strictObject({ bridgeAction: z.literal('tasks/list'), cursor: z.string().max(128).optional() }),
  z.strictObject({ bridgeAction: z.literal('tasks/get'), taskId: z.string().min(1).max(128) }),
  z.strictObject({ bridgeAction: z.literal('tasks/result'), taskId: z.string().min(1).max(128) }),
  z.strictObject({ bridgeAction: z.literal('tasks/cancel'), taskId: z.string().min(1).max(128) }),
]);

export type McpBridgeProtocolAction = z.infer<typeof McpBridgeProtocolActionSchema>;

export async function executeMcpProtocolAction(
  payload: McpBridgeProtocolAction,
  dispatcher: CapabilityDispatcher,
  context: CapabilityContext,
  projectIds?: readonly string[],
): Promise<unknown> {
  switch (payload.bridgeAction) {
    case 'resources/list':
      return { resources: listMcpResources(dispatcher, context) };
    case 'resources/templates/list':
      return { resourceTemplates: listMcpResourceTemplates(dispatcher, context) };
    case 'resources/read':
      return readMcpResource(payload.uri, dispatcher, context, (id, res) => filterMcpOutputForProjects(id, res, projectIds));
    case 'prompts/list':
      return { prompts: listMcpPrompts(dispatcher, context) };
    case 'prompts/get':
      return getMcpPrompt(payload.name, payload.arguments, dispatcher, context);
    case 'tasks/list':
      return listMcpProtocolTasks(context, payload.cursor);
    case 'tasks/get':
      return getMcpProtocolTask(payload.taskId, context);
    case 'tasks/result':
      return getMcpProtocolTaskResult(payload.taskId, dispatcher, context);
    case 'tasks/cancel':
      return cancelMcpProtocolTask(payload.taskId, dispatcher, context);
  }
}
