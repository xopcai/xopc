import { createHash } from 'node:crypto';

import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { Type, type TSchema } from '@sinclair/typebox';

import { buildExternalWarmContextBrief } from '../../src/agent/external/context-brief.js';
import {
  resolveExternalContextAccess,
  resolveExternalTurnMcpContext,
  revokeAllExternalSessionMcpGrants,
} from '../../src/agent/external/mcp-bridge.js';
import { buildMemorySection } from '../../src/agent/prompt/sections/memory-skills.js';
import { createSessionSearchTool } from '../../src/agent/tools/session-search-tool.js';
import {
  CapabilityDispatcher,
  CapabilityError,
  type CapabilityContext,
} from '../../src/capabilities/runtime/dispatcher.js';
import { ConfigSchema, type Config } from '../../src/config/schema.js';
import {
  createMcpProjectScopeAuthorizer,
  filterMcpOutputForProjects,
} from '../../src/mcp/scope-guard.js';
import {
  McpSessionListOutput,
  McpSessionReadOutput,
  McpSessionSearchOutput,
  mcpSessionTools,
  registerSessionTools,
} from '../../src/mcp/session-tools.js';
import {
  describeTool,
  MCP_SERVER_INSTRUCTIONS,
  parseToolArguments,
  toolFailure,
  toolName,
  toolResult,
} from '../../src/mcp/tool-contract.js';
import {
  buildPortableSessionHandoff,
  DEFAULT_HANDOFF_CHAR_CAP,
  DEFAULT_HANDOFF_TOKEN_CAP,
  extractPortableHandoffItems,
  MAX_OMITTED_HANDOFF_ENTRY_IDS,
  MAX_SINGLE_HANDOFF_ENTRY_CHARS,
  renderPortableHandoffPrompt,
  selectPortableHandoffItems,
  SESSION_HANDOFF_CONTEXT_TYPE,
} from '../../src/session/handoff-context.js';
import type { EvalHarness } from './schema.js';

export {
  buildExternalWarmContextBrief,
  buildMemorySection,
  buildPortableSessionHandoff,
  CapabilityDispatcher,
  CapabilityError,
  ConfigSchema,
  createMcpProjectScopeAuthorizer,
  createSessionSearchTool,
  DEFAULT_HANDOFF_CHAR_CAP,
  DEFAULT_HANDOFF_TOKEN_CAP,
  describeTool,
  extractPortableHandoffItems,
  filterMcpOutputForProjects,
  MAX_OMITTED_HANDOFF_ENTRY_IDS,
  MAX_SINGLE_HANDOFF_ENTRY_CHARS,
  MCP_SERVER_INSTRUCTIONS,
  McpSessionListOutput,
  McpSessionReadOutput,
  McpSessionSearchOutput,
  mcpSessionTools,
  parseToolArguments,
  registerSessionTools,
  renderPortableHandoffPrompt,
  resolveExternalContextAccess,
  resolveExternalTurnMcpContext,
  revokeAllExternalSessionMcpGrants,
  selectPortableHandoffItems,
  SESSION_HANDOFF_CONTEXT_TYPE,
  toolFailure,
  toolName,
  toolResult,
};
export type { CapabilityContext, Config };

export interface EvalToolDefinition {
  name: string;
  capabilityId?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Tool['annotations'];
}

export function createSessionCapabilityDispatcher(getConfig: () => Config = () => ConfigSchema.parse({})): CapabilityDispatcher {
  const dispatcher = new CapabilityDispatcher();
  registerSessionTools(dispatcher, getConfig);
  for (const [id, spec] of Object.entries(mcpSessionTools)) {
    dispatcher.exposeToMcp(id, spec);
  }
  return dispatcher;
}

export function getSourceMcpSessionTools(cfg: Config = ConfigSchema.parse({})): Tool[] {
  const dispatcher = createSessionCapabilityDispatcher(() => cfg);
  const descriptors = dispatcher.list({
    principalId: 'eval:mcp-handoff',
    surface: 'mcp',
    scopes: ['workspace.read'],
    authorize: () => true,
  });
  return descriptors.map((descriptor) => describeTool(descriptor));
}

export function getSourceEmbeddedSessionSearchTool(_cfg: Config = ConfigSchema.parse({})): EvalToolDefinition {
  const dummyStore = {
    load: async () => [],
    list: async () => [],
  };
  const tool = createSessionSearchTool({
    getSessionStore: () => dummyStore as never,
    getPrimaryModel: () => ({ id: 'eval-model', provider: 'eval', api: 'openai-completions' } as never),
    localOnly: true,
    canAccess: () => true,
  });
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: JSON.parse(JSON.stringify(tool.parameters as TSchema)) as Record<string, unknown>,
  };
}

/**
 * Matches `src/agent/external/turn-runner.ts:731-733` first-turn handoff envelope.
 */
export function wrapExternalFirstTurnHandoffPrompt(
  handoffPromptBlock: string | undefined,
  activeUserPrompt: string,
): string {
  if (!handoffPromptBlock) return activeUserPrompt;
  return `${handoffPromptBlock}\n\n<current_user_request>\n${activeUserPrompt}\n</current_user_request>`;
}

export function getSourceToolCatalogForHarness(
  harness: EvalHarness,
  cfg: Config = ConfigSchema.parse({}),
): EvalToolDefinition[] {
  if (harness === 'embedded') {
    const readFileSchema = Type.Object({
      path: Type.String({ description: 'Workspace-relative file path to read.' }),
    });
    return [
      getSourceEmbeddedSessionSearchTool(cfg),
      {
        name: 'read_file',
        description: 'Read targeted file contents before editing',
        inputSchema: JSON.parse(JSON.stringify(readFileSchema)) as Record<string, unknown>,
      },
    ];
  }

  return getSourceMcpSessionTools(cfg).map((tool) => ({
    name: tool.name,
    capabilityId: tool.name.replaceAll('_', '.'),
    description: tool.description ?? '',
    inputSchema: tool.inputSchema as Record<string, unknown>,
    annotations: tool.annotations,
  }));
}

export function buildSystemPromptFromSource(params: {
  harness: EvalHarness;
  warmContextBrief?: string;
  systemHint?: string;
}): string {
  const parts: string[] = [];

  if (params.harness === 'external-mcp') {
    parts.push(
      'You are an external coding/assistant runtime connected to xopc via MCP.',
      MCP_SERVER_INSTRUCTIONS,
    );
    if (params.warmContextBrief) {
      parts.push(params.warmContextBrief);
    }
  } else {
    parts.push(
      'You are an embedded xopc assistant.',
      buildMemorySection({
        availableTools: new Set(['session_search', 'session_recall']),
        includeMemorySection: true,
      }),
    );
  }

  if (params.systemHint?.trim()) {
    parts.push(params.systemHint.trim());
  }

  return parts.filter(Boolean).join('\n\n');
}

function sha256Short(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

export function renderSourceContextReport(): string {
  const mcpTools = getSourceMcpSessionTools();
  const embeddedTool = getSourceEmbeddedSessionSearchTool();
  const sampleHandoff = renderPortableHandoffPrompt({
    sourceConversationId: 'conv-src-sample',
    sourceSessionName: 'Sample Handoff',
    sourceAgentId: 'main',
    targetAgentId: 'codex-1',
    selected: [{ entryId: 'entry-1', role: 'user', text: 'Sample prior turn', estimatedTokens: 4, truncated: false }],
    omittedCount: 1,
    omittedEntryIds: ['entry-0'],
  });
  const embeddedMemory = buildMemorySection({ availableTools: new Set(['session_search', 'session_recall']) });

  const lines = [
    '# xopc Source Context Metrics (evals/mcp-handoff)',
    '',
    `MCP_SERVER_INSTRUCTIONS: ${MCP_SERVER_INSTRUCTIONS.length} chars (sha256:${sha256Short(MCP_SERVER_INSTRUCTIONS)})`,
    `Embedded memory section: ${embeddedMemory.length} chars (sha256:${sha256Short(embeddedMemory)})`,
    `renderPortableHandoffPrompt sample: ${sampleHandoff.length} chars (sha256:${sha256Short(sampleHandoff)})`,
    '',
    '## Source-Imported MCP Session Tools',
    ...mcpTools.map((tool) => {
      const schemaStr = JSON.stringify(tool.inputSchema);
      return `- ${tool.name} (readOnly=${String(tool.annotations?.readOnlyHint)}): desc=${tool.description?.length ?? 0} chars, schema=${schemaStr.length} chars (sha256:${sha256Short(`${tool.description}\n${schemaStr}`)})`;
    }),
    '',
    '## Source-Imported Embedded Tool',
    `- ${embeddedTool.name}: desc=${embeddedTool.description.length} chars, schema=${JSON.stringify(embeddedTool.inputSchema).length} chars`,
  ];
  return lines.join('\n');
}
