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
      'For a service name use discover {serviceName,purpose}, then propose {discoveryId,expectedVersion,plan,evidence}, select {discoveryId,expectedVersion,candidateId}, start {planId,expectedPlanVersion,serverId,purpose}. Read tool_manual topic mcp for plan fields and evidence. For documented manual Bearer authentication, quote the Token acquisition instructions and use the documented issuance URL as helpUrl. Explicit-address start: {serverId,url,purpose,displayName?,authentication?:"auto"|"bearer"|"header"|"none",transport?:"streamable-http"|"sse",secretFields?,helpUrl?,objective?:"connect_only"|"complete_task",expectedRevision?}. stdio start uses transport:"stdio" and execution instead of url and requires owner review. Re-authorize an installed custom remote MCP server whose tool failed with rejected/expired/missing auth: inspect {} then reauth {serverId,expectedRevision,purpose,objective?:"complete_task"} (never supply URL or secrets; the host opens the secure auth & headers form in chat and resumes automatically). get: {setupId}. advance/cancel: {setupId,expectedVersion}. Never include credential values.',
  })),
});

/** Direct MCP setup entry point without instantiating the full product capability dispatcher. */
export function createMcpSetupTool(deps: XopcUseToolDeps): AgentTool<typeof schema, Record<string, unknown>> {
  return {
    name: 'mcp_setup',
    label: 'Connect MCP service',
    parameters: schema,
    description:
      'Discover, configure, or re-authorize a requested MCP service. For a task that requires a named service with no matching usable tool, discover before asking for a URL or using a device. When an already-installed custom remote MCP server fails with an authorization error (e.g. HTTP 401/403 or provider auth error code), call inspect {} and reauth {serverId,expectedRevision,purpose} so the app opens the secure in-chat auth & headers card (Bearer Token, API Key, custom Authorization/headers, OAuth) instead of asking the user to open settings manually. For a name, discover official integration references and preserve evidence; do not guess the URL or ask the user for technical configuration. Read tool_manual xopc_use topic mcp. Explicit localhost addresses remain supported. Only connect means objective connect_only; a requested task means complete_task. Token/OAuth uses the host chat card, or the returned secure link for text-only channels. Keep credentials out of chat. stdio execution and unverified publishers require owner review. The host resumes the original objective after verification; tool counts are not business results.',
    execute: (id, rawParams, signal) => {
      const params = rawParams as Static<typeof schema>;
      return executeMcpSetupCommand(params.command, params.args ?? {}, false, deps, id, signal);
    },
  };
}
