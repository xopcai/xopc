import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import { executeMcpSetupCommand } from './xopc-use-admin.js';
import type { XopcUseToolDeps } from './xopc-use-shared.js';

const MCP_SETUP_COMMANDS = [
  'discover', 'propose', 'select', 'repair', 'inspect', 'start', 'reauth', 'get', 'advance', 'cancel', 'set_enabled', 'remove',
] as const;

type McpSetupCommand = (typeof MCP_SETUP_COMMANDS)[number];

const schema = Type.Object({
  command: Type.Unsafe<McpSetupCommand>(Type.String({ enum: [...MCP_SETUP_COMMANDS] })),
  args: Type.Optional(Type.Record(Type.String(), Type.Any(), {
    description:
      'Command args (read tool_manual tool="xopc_use" topic="mcp" for full fields). Key flows: discover {serviceName,purpose} -> propose/select/start; explicit start {serverId,url,purpose,authentication?,transport?,objective?}; auth failure on installed server: inspect {} then reauth {serverId,expectedRevision,purpose,objective?:"complete_task"}; get {setupId}; advance/cancel {setupId,expectedVersion}. Never pass secrets.',
  })),
});

/** Direct MCP setup entry point without instantiating the full product capability dispatcher. */
export function createMcpSetupTool(deps: XopcUseToolDeps): AgentTool<typeof schema, Record<string, unknown>> {
  return {
    name: 'mcp_setup',
    label: 'Connect MCP service',
    parameters: schema,
    description:
      'Discover, configure, or re-authorize MCP services (read tool_manual tool="xopc_use" topic="mcp" for details). For named services without a matching tool, call discover before asking for a URL. On auth errors (401/403 or provider auth code) for an installed custom remote server, call inspect {} then reauth {serverId,expectedRevision,purpose} to open the in-chat auth/headers card and auto-resume. Keep credentials out of chat; use objective="connect_only" only for connection alone, otherwise "complete_task".',
    execute: (id, rawParams, signal) => {
      const params = rawParams as Static<typeof schema>;
      return executeMcpSetupCommand(params.command, params.args ?? {}, false, deps, id, signal);
    },
  };
}
