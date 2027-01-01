import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { z } from 'zod';

import { connectionPlanSchema, discoverSchema, evidenceSchema, proposeHint, remoteStartHint, stdioStartHint, targetSchema } from '../mcp/setup-plan.js';
import { executeMcpSetupCommand } from './xopc-use-admin.js';
import type { XopcUseToolDeps } from './xopc-use-shared.js';

const MCP_SETUP_COMMANDS = [
  'discover', 'propose', 'select', 'repair', 'inspect', 'start', 'reauth', 'get', 'advance', 'cancel', 'set_enabled', 'remove',
] as const;

type McpSetupCommand = (typeof MCP_SETUP_COMMANDS)[number];

// Keep a provider-compatible object at the root. Each command validates its own required fields.
const argsSchema = targetSchema.extend({
  ...discoverSchema.shape,
  discoveryId: z.string().uuid(), candidateId: z.string().uuid(),
  plan: connectionPlanSchema, evidence: evidenceSchema,
  setupId: z.string(), expectedVersion: z.number().int().positive(), enabled: z.boolean(),
}).partial().loose(); // Forward unknown keys to strict per-command validation for actionable retry hints.
const { $schema: _dialect, ...argsJson } = z.toJSONSchema(argsSchema, { io: 'input', target: 'draft-7' });
const schema = Type.Object({
  command: Type.Unsafe<McpSetupCommand>(Type.String({ enum: [...MCP_SETUP_COMMANDS] })),
  args: Type.Optional(Type.Unsafe<Record<string, unknown>>({
    ...argsJson,
    description: [
      'Use a stable ASCII serverId and write purpose and labels in the user’s language.',
      remoteStartHint, stdioStartHint,
      'Name only: discover {serviceName,purpose},', proposeHint,
      'select {discoveryId,expectedVersion,candidateId}, then start {serverId,purpose,planId,expectedPlanVersion}.',
      'For planned call advance {setupId,expectedVersion:version}. Follow the returned instruction. Check reloadRequired before reporting success.',
      'inspect {} then reauth {serverId,expectedRevision,purpose,objective?} for auth errors. get {setupId}. advance/cancel {setupId,expectedVersion}. repair adds planId,expectedPlanVersion. remove/set_enabled {serverId,expectedRevision} plus enabled for set_enabled.',
    ].join(' '),
  })),
});

/** Direct MCP setup entry point without instantiating the full product capability dispatcher. */
export function createMcpSetupTool(deps: XopcUseToolDeps): AgentTool<typeof schema, Record<string, unknown>> {
  return {
    name: 'mcp_setup',
    label: 'Connect MCP service',
    parameters: schema,
    description: [
      'Connect or reauthorize MCP services. For an exact endpoint call start directly. Use web_fetch for repository guides or the matching package README. For stdio call start with verified launch details. The Gateway checks execution after approval. Skip shell prechecks.',
      'Use objective="connect_only" for installation or verification, "complete_task" for a requested business operation. Never pass secrets. Stop for approval or credentials in the secure form.',
    ].join(' '),
    execute: (id, rawParams, signal) => {
      const params = rawParams as Static<typeof schema>;
      return executeMcpSetupCommand(params.command, params.args ?? {}, false, deps, id, signal);
    },
  };
}
