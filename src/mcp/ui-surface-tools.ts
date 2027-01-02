import {
  A2UI_V1_BASIC_CATALOG_ID,
  ChatPreviewCreateInputSchema,
  ChatPreviewRecordSchema,
  ChatPreviewReviseInputSchema,
  ChatPreviewRevisionSchema,
  ChatPreviewRevisionSummarySchema,
  ProductDeliveryEnvelopeSchema,
  summarizeChatPreviewRevision,
  UI_SURFACE_MAX_COMPONENTS,
  UI_SURFACE_MAX_FALLBACK_CHARS,
  UI_SURFACE_MAX_MESSAGES,
  UiSurfaceDisplayModeSchema,
  UiSurfaceIdSchema,
  UiSurfaceStatusSchema,
  type AgentStreamUiSurfacePayload,
  type ProductDeliveryEnvelope,
} from '@xopcai/gateway-contract';
import { z } from 'zod';

import {
  extractMcpToolUiPayload,
  persistMcpAppSurface,
} from '../agent/mcp/mcp-apps.js';
import {
  executeEmitA2uiSurface,
  executeUpdateA2uiSurface,
  type EmitA2uiSurfaceToolDetails,
  type UpdateA2uiSurfaceToolDetails,
} from '../agent/tools/ui-surface-tool.js';
import { deliveryForXopcResult } from '../agent/tools/xopc-use-delivery.js';
import {
  CapabilityError,
  defineAtomicCapability,
  defineExternalCapability,
  defineReadCapability,
  type CapabilityContext,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';
import {
  ChatPreviewNotFoundError,
  ChatPreviewRevisionConflictError,
  type ChatPreviewService,
} from '../chat-previews/index.js';
import type { McpAppRuntimeBridge } from '../gateway/hono/routes/mcp-apps.js';
import { getSessionMetadata } from '../storage/sqlite/session-read-repository.js';

const EmitA2uiSurfaceInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(120).describe(
    'Concise user-facing title for the interactive surface (1-120 chars).',
  ),
  surfaceId: UiSurfaceIdSchema.optional().describe(
    'Optional stable surface identifier (alphanumeric plus . _ : -). Auto-generated if omitted.',
  ),
  catalogId: z.string().trim().url().max(256).optional().describe(
    `Optional A2UI catalog URI. Defaults to ${A2UI_V1_BASIC_CATALOG_ID}; use "https://xopc.ai/a2ui/catalogs/xopc-v1.json" when using XopcBadge, XopcMetric, XopcProgress, XopcKeyValue, XopcStepList, XopcResourceChip, or XopcChart.`,
  ),
  preferredDisplayMode: UiSurfaceDisplayModeSchema.optional().describe(
    'Preferred host placement: inline (default), sidepane, or modal.',
  ),
  components: z.array(z.record(z.string(), z.unknown())).min(1).max(UI_SURFACE_MAX_COMPONENTS).describe(
    `Flat list of 1-${UI_SURFACE_MAX_COMPONENTS} A2UI v1.0 component objects. Must include a component with id "root".`,
  ),
  dataModel: z.record(z.string(), z.unknown()).optional().describe(
    'Optional initial JSON data model referenced by { "@path": "/..." } bindings.',
  ),
  replacesSurfaceId: UiSurfaceIdSchema.optional().describe(
    'Optional ID of an earlier active surface in this conversation to mark superseded when issuing a revised replacement card.',
  ),
  actionBindings: z.record(z.string(), z.unknown()).optional().describe(
    'Optional allowlisted action bindings keyed by Button action name. Each entry must be { kind: "agent_turn", intent, lockOnSubmit?, supersedeOnUserMessage?, summaryTemplate? } or { kind: "host_effect", effect }.',
  ),
  fallbackMarkdown: z.string().trim().min(1).max(UI_SURFACE_MAX_FALLBACK_CHARS).describe(
    'Concise readable Markdown fallback for non-A2UI clients (TUI, IM channels, share links).',
  ),
});

const UpdateA2uiSurfaceInputSchema = z.strictObject({
  surfaceId: UiSurfaceIdSchema.describe(
    'Identifier of an existing A2UI surface owned by the current conversation.',
  ),
  dataPatches: z.array(z.strictObject({
    path: z.string().min(1).max(512).describe(
      'RFC 6901 JSON Pointer path starting with "/" (e.g. "/progress" or "/steps/0/status").',
    ),
    value: z.unknown().describe('JSON-serializable value to write at the given pointer path.'),
  })).min(1).max(UI_SURFACE_MAX_MESSAGES).optional().describe(
    'Optional list of data model patches applied via A2UI updateDataModel.',
  ),
  components: z.array(z.record(z.string(), z.unknown())).min(1).max(UI_SURFACE_MAX_COMPONENTS).optional().describe(
    'Optional A2UI v1.0 component definitions to upsert into the surface via updateComponents.',
  ),
  status: UiSurfaceStatusSchema.optional().describe(
    'Optional lifecycle status update: active, submitted, or closed.',
  ),
  title: z.string().trim().min(1).max(120).optional().describe(
    'Optional updated surface title.',
  ),
  fallbackMarkdown: z.string().trim().min(1).max(UI_SURFACE_MAX_FALLBACK_CHARS).optional().describe(
    'Optional updated readable Markdown fallback.',
  ),
});

const ChatPreviewGetInputSchema = z.strictObject({
  previewId: z.string().trim().min(1).max(128).describe('ID of the chat preview created in this conversation.'),
  sourceHash: z.string().trim().min(1).max(128).optional().describe('Optional immutable revision sourceHash; defaults to latestRevision.'),
});

const ChatPreviewReviseMcpInputSchema = ChatPreviewReviseInputSchema.extend({
  previewId: z.string().trim().min(1).max(128).describe('ID of the chat preview owned by this conversation.'),
});

const ThirdPartyMcpServerNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine(
    (name) => name.toLowerCase() !== 'xopc',
    'Cannot target the built-in "xopc" MCP server.',
  );

const McpAppsListToolsInputSchema = z.strictObject({
  serverName: ThirdPartyMcpServerNameSchema.describe(
    'Configured third-party MCP server name (as listed in xopc MCP settings) to inspect for MCP App UI tools.',
  ),
});

const McpAppsCallInputSchema = z.strictObject({
  serverName: ThirdPartyMcpServerNameSchema.describe(
    'Configured third-party MCP server name (cannot be "xopc").',
  ),
  toolName: z.string().trim().min(1).max(200).describe(
    'Tool name on that MCP server to invoke through xopc so any _meta.ui MCP App surface renders inline in the chat.',
  ),
  arguments: z.record(z.string(), z.unknown()).optional().describe(
    'Optional JSON arguments object forwarded to the MCP tool.',
  ),
  title: z.string().trim().min(1).max(120).optional().describe(
    'Optional human-readable title override for the rendered MCP App card.',
  ),
  preferredHeight: z.number().int().min(200).max(960).optional().describe(
    'Optional preferred iframe height in pixels (200-960).',
  ),
});

const EmitA2uiSurfaceOutputSchema = z.object({
  ok: z.literal(true),
  surfaceId: z.string(),
  revision: z.number().int().nonnegative(),
  displayMode: UiSurfaceDisplayModeSchema,
  delivery: ProductDeliveryEnvelopeSchema,
});

const UpdateA2uiSurfaceOutputSchema = z.object({
  ok: z.literal(true),
  surfaceId: z.string(),
  revision: z.number().int().nonnegative(),
  status: UiSurfaceStatusSchema,
});

const ChatPreviewMutationOutputSchema = z.object({
  ok: z.literal(true),
  preview: ChatPreviewRecordSchema,
  revision: ChatPreviewRevisionSummarySchema,
  delivery: ProductDeliveryEnvelopeSchema,
});

const ChatPreviewGetOutputSchema = z.object({
  ok: z.literal(true),
  preview: ChatPreviewRecordSchema,
  revision: ChatPreviewRevisionSchema,
});

const McpAppsListToolsOutputSchema = z.object({
  ok: z.literal(true),
  serverName: z.string(),
  tools: z.array(z.object({
    name: z.string(),
    description: z.string().optional(),
    inputSchema: z.unknown().optional(),
    readOnlyHint: z.boolean().optional(),
    destructiveHint: z.boolean().optional(),
    hasUiApp: z.boolean(),
    resourceUri: z.string().optional(),
  })),
});

const McpAppsCallOutputSchema = z.object({
  ok: z.literal(true),
  serverName: z.string(),
  toolName: z.string(),
  isMcpApp: z.boolean(),
  summary: z.string(),
  surfaceId: z.string().optional(),
  delivery: ProductDeliveryEnvelopeSchema.optional(),
  structuredContent: z.unknown().optional(),
});

export const mcpUiSurfaceTools = {
  'xopc.ui_surface.emit': {
    scope: 'sessions.write' as const,
    output: EmitA2uiSurfaceOutputSchema,
    description:
      'Emit a persistent, interactive A2UI v1.0 surface card in the CURRENT xopc conversation (structured forms, comparison cards, progress boards, KPI + XopcChart dashboards). ' +
      'Prefer plain Markdown or a standalone ```chart block for simple responses; emit at most 1 primary card per turn, provide concise fallbackMarkdown, bind interactive buttons in actionBindings, and keep prose to 1-2 short sentences without repeating card contents. Read resource xopc://guides/a2ui for exact component schemas and examples.',
  },
  'xopc.ui_surface.update': {
    scope: 'sessions.write' as const,
    output: UpdateA2uiSurfaceOutputSchema,
    description:
      'Update an existing A2UI surface owned by the CURRENT conversation by applying dataPatches (RFC 6901 JSON Pointers), upserting components, updating status (active/submitted/closed), or refreshing title/fallbackMarkdown.',
  },
  'xopc.chat_preview.create': {
    scope: 'sessions.write' as const,
    output: ChatPreviewMutationOutputSchema,
    description:
      'Create a sandboxed interactive HTML/CSS/JS preview card (L2) inline in the CURRENT conversation. Pass complete { title, markup, styles, script, preferredHeight?: 220..720 } in one call; keep surrounding prose to 1-2 short sentences. Use for custom interactive prototypes, calculators, or visual mockups that A2UI components cannot express. Write fluid, mobile-first CSS (width: 100%, avoid fixed >320px widths) so cards fit cleanly on ~360px phone screens as well as desktop.',
  },
  'xopc.chat_preview.revise': {
    scope: 'sessions.write' as const,
    output: ChatPreviewMutationOutputSchema,
    description:
      'Revise an existing chat preview owned by the CURRENT conversation with optimistic concurrency (baseRevision = current sourceHash) and render the updated preview card inline.',
  },
  'xopc.chat_preview.get': {
    scope: 'sessions.read' as const,
    output: ChatPreviewGetOutputSchema,
    description:
      'Inspect a chat preview and its immutable source revision (markup, styles, script) owned by the CURRENT conversation.',
  },
  'xopc.mcp_apps.list_tools': {
    scope: 'sessions.read' as const,
    output: McpAppsListToolsOutputSchema,
    description:
      'Inspect tools exposed by a configured third-party MCP server in xopc and identify which tools declare an MCP App UI (_meta.ui.resourceUri) that can be rendered inline via xopc_mcp_apps_call.',
  },
  'xopc.mcp_apps.call': {
    scope: 'sessions.write' as const,
    output: McpAppsCallOutputSchema,
    description:
      'Invoke a tool on a configured third-party MCP server through xopc so that if the tool returns MCP App UI metadata (_meta.ui.resourceUri), xopc persists and renders the interactive MCP App card inline in the CURRENT conversation.',
  },
} as const;

export interface McpUiSurfaceDeps {
  getChatPreviews?: () => ChatPreviewService | undefined;
  getMcpAppBridge?: () => McpAppRuntimeBridge | undefined;
  onUiSurfaceEvent?: (payload: AgentStreamUiSurfacePayload, conversationId: string) => void;
}

function requireActiveConversation(context: CapabilityContext): { conversationId: string; transcriptId: string } {
  const conversationId = context.conversationId?.trim();
  if (!conversationId) {
    throw new CapabilityError('FORBIDDEN', 'Interactive UI tools are only available inside an active conversation session.');
  }
  const session = getSessionMetadata(conversationId);
  const transcriptId = session?.transcriptId?.trim();
  if (!transcriptId) {
    throw new CapabilityError('NOT_FOUND', 'Active conversation transcript not found.');
  }
  return { conversationId, transcriptId };
}

function requireChatPreviewService(getChatPreviews?: () => ChatPreviewService | undefined): ChatPreviewService {
  const service = getChatPreviews?.();
  if (!service) {
    throw new CapabilityError('UNAVAILABLE', 'Chat preview service is not available in this gateway runtime.');
  }
  return service;
}

function extractTextFromMcpContent(content: unknown[] | undefined): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === 'object' && !Array.isArray(block)) {
      const rec = block as Record<string, unknown>;
      if (rec.type === 'text' && typeof rec.text === 'string' && rec.text.trim()) {
        parts.push(rec.text.trim());
      }
    }
  }
  return parts.join('\n').trim();
}

function readUiResourceUri(meta: Record<string, unknown> | undefined): string | undefined {
  if (!meta) return undefined;
  const ui = meta.ui;
  if (ui && typeof ui === 'object' && !Array.isArray(ui)) {
    const uri = (ui as Record<string, unknown>).resourceUri;
    if (typeof uri === 'string' && uri.trim().startsWith('ui://')) return uri.trim();
  }
  const legacy = meta['ui/resourceUri'];
  if (typeof legacy === 'string' && legacy.trim().startsWith('ui://')) return legacy.trim();
  return undefined;
}

function mapChatPreviewError(err: unknown): never {
  if (err instanceof CapabilityError) throw err;
  if (err instanceof ChatPreviewNotFoundError) throw new CapabilityError('NOT_FOUND', err.message);
  if (err instanceof ChatPreviewRevisionConflictError) throw new CapabilityError('REVISION_CONFLICT', err.message);
  if (err instanceof z.ZodError) throw new CapabilityError('INVALID_INPUT', err.message);
  throw new CapabilityError('INTERNAL', err instanceof Error ? err.message : String(err));
}

export function registerUiSurfaceTools(
  dispatcher: CapabilityDispatcher,
  deps: McpUiSurfaceDeps = {},
): void {
  dispatcher.register(defineAtomicCapability({
    id: 'xopc.ui_surface.emit',
    majorVersion: 1,
    description: mcpUiSurfaceTools['xopc.ui_surface.emit'].description,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: EmitA2uiSurfaceInputSchema,
    output: EmitA2uiSurfaceOutputSchema,
    execute(input, context) {
      const { conversationId, transcriptId } = requireActiveConversation(context);
      const result = executeEmitA2uiSurface(
        {
          getConversationId: () => conversationId,
          getTranscriptId: () => transcriptId,
          emitStreamEvent: (payload) => deps.onUiSurfaceEvent?.(payload, conversationId),
        },
        input,
      );
      const details = result.details as EmitA2uiSurfaceToolDetails | undefined;
      if (!details || !('surfaceId' in details)) {
        const message = details && 'error' in details ? details.error : 'Failed to emit A2UI surface';
        throw new CapabilityError('INVALID_INPUT', message);
      }
      const parsedText = JSON.parse(
        result.content[0]?.type === 'text' ? result.content[0].text : '{}',
      ) as { surfaceId?: string; revision?: number; displayMode?: 'inline' | 'sidepane' | 'modal' };
      return {
        ok: true as const,
        surfaceId: details.surfaceId,
        revision: parsedText.revision ?? 1,
        displayMode: parsedText.displayMode ?? input.preferredDisplayMode ?? 'inline',
        delivery: details.delivery,
      };
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.ui_surface.update',
    majorVersion: 1,
    description: mcpUiSurfaceTools['xopc.ui_surface.update'].description,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: UpdateA2uiSurfaceInputSchema,
    output: UpdateA2uiSurfaceOutputSchema,
    execute(input, context) {
      const { conversationId, transcriptId } = requireActiveConversation(context);
      const result = executeUpdateA2uiSurface(
        {
          getConversationId: () => conversationId,
          getTranscriptId: () => transcriptId,
          emitStreamEvent: (payload) => deps.onUiSurfaceEvent?.(payload, conversationId),
        },
        input,
      );
      const details = result.details as UpdateA2uiSurfaceToolDetails;
      if (!details || details.ok === false) {
        const message = details && 'error' in details ? details.error : 'Failed to update A2UI surface';
        const code = message.includes('not found') ? 'NOT_FOUND' : 'INVALID_INPUT';
        throw new CapabilityError(code, message);
      }
      return {
        ok: true as const,
        surfaceId: details.surfaceId,
        revision: details.revision,
        status: details.status,
      };
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.chat_preview.create',
    majorVersion: 1,
    description: mcpUiSurfaceTools['xopc.chat_preview.create'].description,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: ChatPreviewCreateInputSchema,
    output: ChatPreviewMutationOutputSchema,
    execute(input, context) {
      const { conversationId } = requireActiveConversation(context);
      const previews = requireChatPreviewService(deps.getChatPreviews);
      try {
        const created = previews.create(conversationId, input);
        const delivery = deliveryForXopcResult('chat_preview', 'create', { ok: true, ...created }, false);
        if (!delivery) {
          throw new CapabilityError('INTERNAL', 'Failed to construct chat preview delivery envelope.');
        }
        return {
          ok: true as const,
          preview: created.preview,
          revision: summarizeChatPreviewRevision(created.revision),
          delivery,
        };
      } catch (err) {
        mapChatPreviewError(err);
      }
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.chat_preview.revise',
    majorVersion: 1,
    description: mcpUiSurfaceTools['xopc.chat_preview.revise'].description,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: ChatPreviewReviseMcpInputSchema,
    output: ChatPreviewMutationOutputSchema,
    execute(input, context) {
      const { conversationId } = requireActiveConversation(context);
      const previews = requireChatPreviewService(deps.getChatPreviews);
      try {
        const existing = previews.get(input.previewId);
        if (existing.conversationId !== conversationId) {
          throw new CapabilityError('NOT_FOUND', 'Chat preview not found in the current conversation.');
        }
        const { previewId, ...reviseInput } = input;
        const revised = previews.revise(previewId, reviseInput);
        const delivery = deliveryForXopcResult('chat_preview', 'revise', { ok: true, ...revised }, false);
        if (!delivery) {
          throw new CapabilityError('INTERNAL', 'Failed to construct chat preview delivery envelope.');
        }
        return {
          ok: true as const,
          preview: revised.preview,
          revision: summarizeChatPreviewRevision(revised.revision),
          delivery,
        };
      } catch (err) {
        mapChatPreviewError(err);
      }
    },
  }));

  dispatcher.register(defineReadCapability({
    id: 'xopc.chat_preview.get',
    majorVersion: 1,
    description: mcpUiSurfaceTools['xopc.chat_preview.get'].description,
    effect: 'read',
    surfaces: ['mcp'],
    scopes: ['sessions.read'],
    input: ChatPreviewGetInputSchema,
    output: ChatPreviewGetOutputSchema,
    execute(input, context) {
      const { conversationId } = requireActiveConversation(context);
      const previews = requireChatPreviewService(deps.getChatPreviews);
      try {
        const preview = previews.get(input.previewId);
        if (preview.conversationId !== conversationId) {
          throw new CapabilityError('NOT_FOUND', 'Chat preview not found in the current conversation.');
        }
        const revision = previews.getRevision(input.previewId, input.sourceHash ?? preview.latestRevision);
        return { ok: true as const, preview, revision };
      } catch (err) {
        mapChatPreviewError(err);
      }
    },
  }));

  dispatcher.register(defineReadCapability({
    id: 'xopc.mcp_apps.list_tools',
    majorVersion: 1,
    description: mcpUiSurfaceTools['xopc.mcp_apps.list_tools'].description,
    effect: 'read',
    surfaces: ['mcp'],
    scopes: ['sessions.read'],
    input: McpAppsListToolsInputSchema,
    output: McpAppsListToolsOutputSchema,
    async execute(input, context) {
      const { conversationId } = requireActiveConversation(context);
      if (input.serverName.trim().toLowerCase() === 'xopc') {
        throw new CapabilityError('INVALID_INPUT', 'Cannot inspect the built-in "xopc" server through xopc_mcp_apps_list_tools.');
      }
      const bridge = deps.getMcpAppBridge?.();
      if (!bridge?.listTools) {
        throw new CapabilityError('UNAVAILABLE', 'MCP Apps bridge is not available in this gateway runtime.');
      }
      try {
        const tools = await bridge.listTools({
          serverName: input.serverName,
          conversationId,
          signal: context.signal,
        });
        return {
          ok: true as const,
          serverName: input.serverName,
          tools: tools
            .filter((tool): tool is typeof tool & { name: string } => typeof tool.name === 'string' && tool.name.length > 0)
            .map((tool) => {
              const resourceUri = readUiResourceUri(tool.meta);
              return {
                name: tool.name,
                ...(tool.description ? { description: tool.description } : {}),
                ...(tool.inputSchema !== undefined ? { inputSchema: tool.inputSchema } : {}),
                ...(tool.readOnlyHint !== undefined ? { readOnlyHint: tool.readOnlyHint } : {}),
                ...(tool.destructiveHint !== undefined ? { destructiveHint: tool.destructiveHint } : {}),
                hasUiApp: Boolean(resourceUri),
                ...(resourceUri ? { resourceUri } : {}),
              };
            }),
        };
      } catch (err) {
        if (err instanceof CapabilityError) throw err;
        throw new CapabilityError('UNAVAILABLE', err instanceof Error ? err.message : String(err));
      }
    },
  }));

  dispatcher.register(defineExternalCapability({
    id: 'xopc.mcp_apps.call',
    majorVersion: 1,
    description: mcpUiSurfaceTools['xopc.mcp_apps.call'].description,
    effect: 'external-write',
    recovery: 'manual',
    surfaces: ['mcp'],
    scopes: ['sessions.write'],
    requestScope: (context) => context.conversationId ?? context.principalId,
    input: McpAppsCallInputSchema,
    output: McpAppsCallOutputSchema,
    async execute(input, context) {
      const { conversationId, transcriptId } = requireActiveConversation(context);
      if (input.serverName.trim().toLowerCase() === 'xopc') {
        throw new CapabilityError('INVALID_INPUT', 'Cannot invoke the built-in "xopc" server through xopc_mcp_apps_call.');
      }
      const bridge = deps.getMcpAppBridge?.();
      if (!bridge) {
        throw new CapabilityError('UNAVAILABLE', 'MCP Apps bridge is not available in this gateway runtime.');
      }
      try {
        const toolMeta = bridge.describeTool
          ? (await bridge.describeTool({
              serverName: input.serverName,
              toolName: input.toolName,
              conversationId,
            }).catch(() => null))?.meta
          : undefined;

        const callResult = await bridge.callTool({
          serverName: input.serverName,
          toolName: input.toolName,
          args: input.arguments ?? {},
          conversationId,
          signal: context.signal,
        });

        const textSummary = extractTextFromMcpContent(callResult.content);
        if (callResult.isError) {
          throw new CapabilityError('UNAVAILABLE', textSummary || `MCP tool "${input.toolName}" returned an error.`);
        }

        const uiPayload = extractMcpToolUiPayload({
          toolName: input.toolName,
          serverName: input.serverName,
          toolInput: input.arguments ?? {},
          toolMeta,
          resultMeta: callResult._meta,
          structuredContent: callResult.structuredContent,
          fallbackMarkdown: textSummary || `${input.serverName}: ${input.toolName}`,
          title: input.title,
          preferredHeight: input.preferredHeight,
        });

        if (uiPayload) {
          const persisted = persistMcpAppSurface({
            conversationId,
            transcriptId,
            payload: uiPayload,
          });
          const parsedMcpAppState = z.record(z.string(), z.json()).safeParse(uiPayload.uiMeta);
          deps.onUiSurfaceEvent?.(
            {
              surfaceId: persisted.surface.surfaceId,
              kind: 'mcp_app',
              operation: 'open',
              revision: persisted.surface.revision,
              title: persisted.surface.title,
              status: persisted.surface.status,
              ...(parsedMcpAppState.success ? { mcpAppState: parsedMcpAppState.data } : {}),
            },
            conversationId,
          );
          const delivery: ProductDeliveryEnvelope = persisted.delivery;
          return {
            ok: true as const,
            serverName: input.serverName,
            toolName: input.toolName,
            isMcpApp: true,
            summary: uiPayload.llmSummaryMarkdown,
            surfaceId: persisted.surface.surfaceId,
            delivery,
          };
        }

        return {
          ok: true as const,
          serverName: input.serverName,
          toolName: input.toolName,
          isMcpApp: false,
          summary: textSummary || `Completed ${input.serverName}.${input.toolName}.`,
          ...(callResult.structuredContent !== undefined ? { structuredContent: callResult.structuredContent } : {}),
        };
      } catch (err) {
        if (err instanceof CapabilityError) throw err;
        throw new CapabilityError('UNAVAILABLE', err instanceof Error ? err.message : String(err));
      }
    },
  }));
}
