import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  CancelTaskRequestSchema,
  GetPromptRequestSchema,
  GetTaskPayloadRequestSchema,
  GetTaskRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListTasksRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { CapabilityDescriptor } from '@xopcai/gateway-contract';

import { PACKAGE_VERSION } from '../package-version.js';
import { getCapabilityTier } from './capability-registry.js';
import { MCP_BRIDGE_PATH } from './connection-grants.js';
import { GatewayHttpError, type GatewayHttpClient } from './gateway-http-client.js';
import { buildProgressiveToolList, executeProgressiveToolCall, shouldUseProgressiveSurface } from './progressive-surface.js';
import { MCP_SERVER_INSTRUCTIONS, MCP_STANDALONE_INSTRUCTIONS } from './tool-contract.js';

export function createCapabilityMcpServer(
  client: Pick<GatewayHttpClient, 'getJson' | 'postJson'>,
  options: { standalone?: boolean } = {},
): Server {
  const server = new Server({ name: 'xopc-gateway', version: PACKAGE_VERSION }, {
    capabilities: {
      tools: {},
      resources: {},
      prompts: {},
      tasks: { list: {}, cancel: {} },
    },
    instructions: options.standalone ? MCP_STANDALONE_INSTRUCTIONS : MCP_SERVER_INSTRUCTIONS,
  });
  const catalog = async (signal: AbortSignal) => {
    const result = await client.getJson<{ capabilities: CapabilityDescriptor[] }>(MCP_BRIDGE_PATH, signal);
    return result.capabilities.filter(item => item.surfaces.includes('mcp'));
  };
  let discovered = new Map<string, string>();

  server.setRequestHandler(ListToolsRequestSchema, async (_request, { signal }) => {
    const items = await catalog(signal);
    const progressive = shouldUseProgressiveSurface(items);
    const listedItems = progressive ? items.filter(item => getCapabilityTier(item.id) === 'eager') : items;
    discovered = new Map(listedItems.map(item => [item.id, item.descriptorDigest]));
    return { tools: buildProgressiveToolList(items) };
  });

  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const items = await catalog(signal);
    return executeProgressiveToolCall({
      name: params.name,
      rawArgs: params.arguments,
      items,
      discoveredDigests: discovered,
      dispatch: async ({ item, input, idempotencyKey }) => {
        const { data } = await client.postJson<{ data: Record<string, unknown> }>(MCP_BRIDGE_PATH, {
          capability: item.id,
          majorVersion: item.majorVersion,
          descriptorDigest: item.descriptorDigest,
          input,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        }, signal);
        return data;
      },
      classifyError: (error, writeDispatched) => {
        if (error instanceof GatewayHttpError) {
          const code = error.code ?? ((error.status === 401 || error.status === 403) ? 'FORBIDDEN'
            : (error.status === 400 || error.status === 413) ? 'INVALID_INPUT'
            : error.status === 429 ? 'RATE_LIMITED'
            : writeDispatched ? 'OUTCOME_UNKNOWN' : 'UNAVAILABLE');
          return { code, operationId: error.operationId, hint: error.hint };
        }
        return { code: writeDispatched ? 'OUTCOME_UNKNOWN' : signal.aborted ? 'CANCELLED' : 'UNAVAILABLE' };
      },
    });
  });

  const bridgeAction = async <T>(payload: Record<string, unknown>, signal: AbortSignal): Promise<T> => {
    const { data } = await client.postJson<{ data: T }>(MCP_BRIDGE_PATH, payload, signal);
    return data;
  };

  server.setRequestHandler(ListResourcesRequestSchema, async (_req, { signal }) =>
    bridgeAction({ bridgeAction: 'resources/list' }, signal),
  );
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async (_req, { signal }) =>
    bridgeAction({ bridgeAction: 'resources/templates/list' }, signal),
  );
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }, { signal }) =>
    bridgeAction({ bridgeAction: 'resources/read', uri: params.uri }, signal),
  );
  server.setRequestHandler(ListPromptsRequestSchema, async (_req, { signal }) =>
    bridgeAction({ bridgeAction: 'prompts/list' }, signal),
  );
  server.setRequestHandler(GetPromptRequestSchema, async ({ params }, { signal }) =>
    bridgeAction({ bridgeAction: 'prompts/get', name: params.name, ...(params.arguments ? { arguments: params.arguments } : {}) }, signal),
  );
  server.setRequestHandler(ListTasksRequestSchema, async ({ params }, { signal }) =>
    bridgeAction({ bridgeAction: 'tasks/list', ...(params?.cursor ? { cursor: params.cursor } : {}) }, signal),
  );
  server.setRequestHandler(GetTaskRequestSchema, async ({ params }, { signal }) =>
    bridgeAction({ bridgeAction: 'tasks/get', taskId: params.taskId }, signal),
  );
  server.setRequestHandler(GetTaskPayloadRequestSchema, async ({ params }, { signal }) =>
    bridgeAction({ bridgeAction: 'tasks/result', taskId: params.taskId }, signal),
  );
  server.setRequestHandler(CancelTaskRequestSchema, async ({ params }, { signal }) =>
    bridgeAction({ bridgeAction: 'tasks/cancel', taskId: params.taskId }, signal),
  );

  return server;
}
