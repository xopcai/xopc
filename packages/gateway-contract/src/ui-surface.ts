import { z } from 'zod';

export const UI_SURFACE_ACTION_ROUTE_PREFIX = '/api/ui-surfaces' as const;
export const MCP_APPS_ROUTE_PREFIX = '/api/mcp-apps' as const;

export const A2UI_PROTOCOL_V1 = '1.0' as const;
export const A2UI_PROTOCOL_V09 = 'v0.9' as const;
export const MCP_APPS_PROTOCOL_V1 = 'mcp-apps-v1' as const;

export const A2UI_V1_BASIC_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json' as const;
export const A2UI_V09_BASIC_CATALOG_ID = 'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json' as const;
export const A2UI_XOPC_CATALOG_ID = 'https://xopc.ai/a2ui/catalogs/xopc-v1.json' as const;

export const UI_SURFACE_MAX_COMPONENTS = 120;
export const UI_SURFACE_MAX_MESSAGES = 64;
export const UI_SURFACE_MAX_FALLBACK_CHARS = 16_000;

export const UiSurfaceIdSchema = z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9._:-]+$/);
export const UiSurfaceKindSchema = z.enum(['a2ui_surface', 'mcp_app']);
export const UiSurfaceDisplayModeSchema = z.enum(['inline', 'sidepane', 'modal']);
export const UiSurfaceStatusSchema = z.enum(['active', 'submitted', 'closed']);
export const UiSurfaceCloseReasonSchema = z.enum(['superseded', 'agent_closed']);
export const UiSurfaceSubmissionPolicySchema = z.enum([
  'once_per_surface',
  'repeatable',
]);
export const A2uiProtocolVersionSchema = z.enum([A2UI_PROTOCOL_V1, A2UI_PROTOCOL_V09]);

export type UiSurfaceKind = z.infer<typeof UiSurfaceKindSchema>;
export type UiSurfaceDisplayMode = z.infer<typeof UiSurfaceDisplayModeSchema>;
export type UiSurfaceStatus = z.infer<typeof UiSurfaceStatusSchema>;
export type UiSurfaceCloseReason = z.infer<typeof UiSurfaceCloseReasonSchema>;
export type UiSurfaceSubmissionPolicy = z.infer<typeof UiSurfaceSubmissionPolicySchema>;
export type A2uiProtocolVersion = z.infer<typeof A2uiProtocolVersionSchema>;

/** Summary receipt persisted on a UI surface after a state-changing action succeeds. */
export const UiSurfaceSubmissionReceiptSchema = z.strictObject({
  actionId: z.string().trim().min(1).max(128),
  actionName: z.string().trim().min(1).max(128),
  sourceComponentId: z.string().trim().min(1).max(128),
  summaryText: z.string().trim().min(1).max(1_000).optional(),
  submittedAtMs: z.number().int().nonnegative(),
  triggeredRunId: z.string().trim().min(1).max(128).optional(),
});

export type UiSurfaceSubmissionReceipt = z.infer<typeof UiSurfaceSubmissionReceiptSchema>;

/** Client-safe metadata describing an allowlisted action without leaking capability IDs or scopes. */
export const UiSurfaceActionDescriptorSchema = z.strictObject({
  kind: z.enum(['agent_turn', 'direct_capability', 'host_effect']),
  submissionPolicy: UiSurfaceSubmissionPolicySchema,
});

export type UiSurfaceActionDescriptor = z.infer<typeof UiSurfaceActionDescriptorSchema>;

/** Compact state snapshot attached to 409 lock conflicts and realtime `ui_surface.updated` events. */
export const UiSurfaceStateSnapshotSchema = z.strictObject({
  surfaceId: UiSurfaceIdSchema,
  conversationId: z.string().trim().min(1).max(128).optional(),
  transcriptId: z.string().trim().min(1).max(128).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  status: UiSurfaceStatusSchema,
  closeReason: UiSurfaceCloseReasonSchema.nullable().optional(),
  revision: z.number().int().positive(),
  dataPatches: z.array(z.unknown()).max(500).optional(),
  lastSubmission: UiSurfaceSubmissionReceiptSchema.nullable().optional(),
});

export type UiSurfaceStateSnapshot = z.infer<typeof UiSurfaceStateSnapshotSchema>;

/** Client-reported UI rendering capabilities for capability negotiation and graceful degradation. */
export const ClientUiCapabilitiesSchema = z.strictObject({
  platform: z.enum(['web', 'electron', 'ios', 'android', 'harmony', 'tui', 'channel']),
  channelType: z.enum(['telegram', 'weixin', 'feishu', 'slack', 'discord', 'dingtalk']).optional(),
  a2uiVersion: A2uiProtocolVersionSchema.nullable().default(null),
  a2uiCatalogs: z.array(z.string().url().max(256)).max(16).default([]),
  supportsMcpApps: z.boolean().default(false),
  supportsSandboxedIframe: z.boolean().default(false),
  maxDisplayMode: z.enum(['inline', 'sidepane', 'modal', 'fullscreen']).default('inline'),
  interactionLevel: z.enum(['full', 'buttons_only', 'readonly']).default('readonly'),
});

export type ClientUiCapabilities = z.infer<typeof ClientUiCapabilitiesSchema>;

/** Allowlisted host-side UI effects shared across L1 A2UI, L2 MCP Apps, Chat Preview, and Local Apps. */
export const HostEffectProductLocatorSchema = z.strictObject({
  kind: z.enum([
    'agent',
    'task',
    'project',
    'note',
    'calendar_event',
    'automation',
    'follow_up',
    'local_app',
    'chat_preview',
    'file',
    'session',
    'settings',
  ]),
  id: z.string().trim().min(1).max(256),
  runId: z.string().trim().min(1).max(256).optional(),
  taskView: z.enum(['detail', 'chat']).optional(),
});

export const HostEffectSpecSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('set_display_mode'),
    surfaceId: UiSurfaceIdSchema,
    mode: UiSurfaceDisplayModeSchema,
    title: z.string().trim().min(1).max(120).optional(),
    surfaceKind: z.enum(['a2ui_surface', 'mcp_app', 'chat_preview', 'local_app']).optional(),
  }),
  z.strictObject({
    kind: z.literal('open_product'),
    locator: HostEffectProductLocatorSchema,
  }),
  z.strictObject({
    kind: z.literal('fill_composer'),
    text: z.string().min(1).max(8_000),
    replace: z.boolean().default(false),
  }),
  z.strictObject({
    kind: z.literal('toast'),
    level: z.enum(['info', 'success', 'warning', 'error']).default('info'),
    title: z.string().trim().min(1).max(160),
    message: z.string().trim().max(500).optional(),
  }),
  z.strictObject({
    kind: z.literal('promote_to_space'),
    surfaceId: UiSurfaceIdSchema,
    suggestedTitle: z.string().trim().min(1).max(60).optional(),
  }),
  z.strictObject({
    kind: z.literal('open_permission_review'),
    requestId: z.string().trim().min(1).max(256).optional(),
  }),
]);

export type HostEffectSpec = z.infer<typeof HostEffectSpecSchema>;

/** Standard A2UI component record & wire messages (v1.0 and v0.9). */
const a2uiComponentsArraySchema = z.array(z.record(z.string(), z.json())).max(UI_SURFACE_MAX_COMPONENTS);

export const A2uiV1ServerMessageSchema = z.union([
  z.strictObject({
    version: z.literal(A2UI_PROTOCOL_V1),
    createSurface: z.strictObject({
      surfaceId: UiSurfaceIdSchema,
      catalogId: z.string().url().max(256),
      components: a2uiComponentsArraySchema.optional(),
      dataModel: z.record(z.string(), z.json()).optional(),
    }),
  }),
  z.strictObject({
    version: z.literal(A2UI_PROTOCOL_V1),
    updateComponents: z.strictObject({
      surfaceId: UiSurfaceIdSchema,
      components: a2uiComponentsArraySchema,
    }),
  }),
  z.strictObject({
    version: z.literal(A2UI_PROTOCOL_V1),
    updateDataModel: z.strictObject({
      surfaceId: UiSurfaceIdSchema,
      path: z.string().min(1).max(512),
      value: z.json(),
    }),
  }),
  z.strictObject({
    version: z.literal(A2UI_PROTOCOL_V1),
    deleteSurface: z.strictObject({
      surfaceId: UiSurfaceIdSchema,
    }),
  }),
]);

export const A2uiV09ServerMessageSchema = z.union([
  z.strictObject({
    version: z.literal(A2UI_PROTOCOL_V09),
    createSurface: z.strictObject({
      surfaceId: UiSurfaceIdSchema,
      catalogId: z.string().url().max(256),
    }),
  }),
  z.strictObject({
    version: z.literal(A2UI_PROTOCOL_V09),
    updateComponents: z.strictObject({
      surfaceId: UiSurfaceIdSchema,
      components: a2uiComponentsArraySchema,
    }),
  }),
  z.strictObject({
    version: z.literal(A2UI_PROTOCOL_V09),
    updateDataModel: z.strictObject({
      surfaceId: UiSurfaceIdSchema,
      path: z.string().min(1).max(512),
      value: z.json(),
    }),
  }),
  z.strictObject({
    version: z.literal(A2UI_PROTOCOL_V09),
    deleteSurface: z.strictObject({
      surfaceId: UiSurfaceIdSchema,
    }),
  }),
]);

export const A2uiServerMessageSchema = z.union([A2uiV1ServerMessageSchema, A2uiV09ServerMessageSchema]);

export type A2uiV1ServerMessage = z.infer<typeof A2uiV1ServerMessageSchema>;
export type A2uiV09ServerMessage = z.infer<typeof A2uiV09ServerMessageSchema>;
export type A2uiServerMessage = z.infer<typeof A2uiServerMessageSchema>;

/** Standard A2UI client-to-server action envelope. */
export const A2uiClientActionEnvelopeSchema = z.strictObject({
  version: A2uiProtocolVersionSchema,
  clientActionId: z.string().trim().min(1).max(128).optional(),
  action: z.strictObject({
    name: z.string().trim().min(1).max(128),
    surfaceId: UiSurfaceIdSchema,
    sourceComponentId: z.string().trim().min(1).max(128),
    timestamp: z.iso.datetime({ offset: true }),
    context: z.record(z.string(), z.json()).default({}),
  }),
});

export type A2uiClientActionEnvelope = z.infer<typeof A2uiClientActionEnvelopeSchema>;

/** L1 A2UI presentation carried inside ProductDeliveryEnvelope. */
export const A2uiSurfacePresentationSchema = z.strictObject({
  kind: z.literal('a2ui_surface'),
  surfaceId: UiSurfaceIdSchema,
  protocolVersion: A2uiProtocolVersionSchema.default(A2UI_PROTOCOL_V1),
  catalogId: z.string().url().max(256).default(A2UI_V1_BASIC_CATALOG_ID),
  title: z.string().trim().min(1).max(120),
  preferredDisplayMode: UiSurfaceDisplayModeSchema.default('inline'),
  status: UiSurfaceStatusSchema.default('active'),
  messagesV1: z.array(A2uiV1ServerMessageSchema).min(1).max(UI_SURFACE_MAX_MESSAGES),
  messagesV09: z.array(A2uiV09ServerMessageSchema).min(1).max(UI_SURFACE_MAX_MESSAGES).optional(),
  fallbackMarkdown: z.string().trim().min(1).max(UI_SURFACE_MAX_FALLBACK_CHARS),
});

export type A2uiSurfacePresentation = z.infer<typeof A2uiSurfacePresentationSchema>;

/** L2 MCP Apps (`ui://`) presentation carried inside ProductDeliveryEnvelope. */
export const McpAppPresentationSchema = z.strictObject({
  kind: z.literal('mcp_app'),
  surfaceId: UiSurfaceIdSchema,
  protocolVersion: z.literal(MCP_APPS_PROTOCOL_V1).default(MCP_APPS_PROTOCOL_V1),
  serverName: z.string().trim().min(1).max(128),
  toolName: z.string().trim().min(1).max(256),
  resourceUri: z.string().trim().min(1).max(1024).refine(
    uri => uri.startsWith('ui://'),
    'MCP App resourceUri must use the ui:// scheme',
  ),
  title: z.string().trim().min(1).max(120),
  preferredDisplayMode: UiSurfaceDisplayModeSchema.default('inline'),
  preferredHeight: z.number().int().min(200).max(960).default(440),
  status: UiSurfaceStatusSchema.default('active'),
  fallbackMarkdown: z.string().trim().min(1).max(UI_SURFACE_MAX_FALLBACK_CHARS),
});

export type McpAppPresentation = z.infer<typeof McpAppPresentationSchema>;

/** Server-persisted allowlisted handler binding for an A2UI surface action name. */
export const UiSurfaceActionBindingSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('direct_capability'),
    capabilityId: z.string().trim().min(1).max(160),
    scopes: z.array(z.string().trim().min(1).max(80)).max(16).default([]),
    syncToModel: z.enum(['none', 'hidden_context']).default('none'),
    requiresApproval: z.boolean().default(false),
    submissionPolicy: UiSurfaceSubmissionPolicySchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('agent_turn'),
    intent: z.string().trim().min(1).max(160),
    lockOnSubmit: z.boolean().default(true),
    submissionPolicy: UiSurfaceSubmissionPolicySchema.optional(),
    supersedeOnUserMessage: z.boolean().optional(),
    summaryTemplate: z.string().trim().max(500).optional(),
  }),
  z.strictObject({
    kind: z.literal('host_effect'),
    effect: HostEffectSpecSchema,
  }),
]);

export type UiSurfaceActionBinding = z.infer<typeof UiSurfaceActionBindingSchema>;

/** Resolves the effective submission policy for an action binding, preserving `lockOnSubmit` defaults. */
export function resolveUiSurfaceSubmissionPolicy(
  binding: UiSurfaceActionBinding,
): UiSurfaceSubmissionPolicy {
  if (binding.kind === 'host_effect') return 'repeatable';
  if (binding.submissionPolicy) return binding.submissionPolicy;
  if (binding.kind === 'agent_turn') {
    return binding.lockOnSubmit ? 'once_per_surface' : 'repeatable';
  }
  return 'repeatable';
}

export const UiSurfaceActionBindingsMapSchema = z.record(
  z.string().trim().min(1).max(128),
  UiSurfaceActionBindingSchema,
);

export type UiSurfaceActionBindingsMap = z.infer<typeof UiSurfaceActionBindingsMapSchema>;

/** Unified Gateway action response for POST /api/ui-surfaces/:surfaceId/actions. */
export const UiSurfaceActionResponseSchema = z.strictObject({
  ok: z.literal(true),
  surfaceId: UiSurfaceIdSchema,
  status: UiSurfaceStatusSchema,
  closeReason: UiSurfaceCloseReasonSchema.nullable().optional(),
  revision: z.number().int().positive(),
  messages: z.array(A2uiServerMessageSchema).max(UI_SURFACE_MAX_MESSAGES).default([]),
  effects: z.array(HostEffectSpecSchema).max(8).default([]),
  hiddenContextId: z.string().trim().min(1).max(128).optional(),
  triggeredRunId: z.string().trim().min(1).max(128).optional(),
  continuation: z.enum(['queued', 'started']).optional(),
  lastSubmission: UiSurfaceSubmissionReceiptSchema.optional(),
  idempotentReplay: z.boolean().optional(),
});

export type UiSurfaceActionResponse = z.infer<typeof UiSurfaceActionResponseSchema>;

/** Hidden context written from UI interactions: visible to LLM, never rendered as a chat bubble. */
export const HiddenContextSourceKindSchema = z.enum([
  'a2ui_action',
  'mcp_app_context',
  'clarification',
]);

export const HiddenContextItemSchema = z.strictObject({
  id: z.string().trim().min(1).max(128),
  conversationId: z.string().trim().min(1).max(128),
  transcriptId: z.string().trim().min(1).max(128),
  sourceSurfaceId: UiSurfaceIdSchema.nullable().default(null),
  sourceKind: HiddenContextSourceKindSchema,
  summaryText: z.string().trim().min(1).max(4_000),
  payload: z.record(z.string(), z.json()).nullable().default(null),
  consumedByRunId: z.string().trim().min(1).max(128).nullable().default(null),
  createdAt: z.number().int().nonnegative(),
});

export type HiddenContextSourceKind = z.infer<typeof HiddenContextSourceKindSchema>;
export type HiddenContextItem = z.infer<typeof HiddenContextItemSchema>;

/** Streaming payloads emitted over agent-stream for live surface creation/patching and host effects. */
export const AgentStreamUiSurfacePayloadSchema = z.strictObject({
  surfaceId: UiSurfaceIdSchema,
  kind: UiSurfaceKindSchema,
  operation: z.enum(['open', 'patch_components', 'patch_data', 'status', 'close']),
  revision: z.number().int().positive(),
  title: z.string().trim().min(1).max(120).optional(),
  status: UiSurfaceStatusSchema.optional(),
  closeReason: UiSurfaceCloseReasonSchema.nullable().optional(),
  messagesV1: z.array(A2uiV1ServerMessageSchema).max(UI_SURFACE_MAX_MESSAGES).optional(),
  messagesV09: z.array(A2uiV09ServerMessageSchema).max(UI_SURFACE_MAX_MESSAGES).optional(),
  mcpAppState: z.record(z.string(), z.json()).optional(),
});

export const AgentStreamClientEffectPayloadSchema = z.strictObject({
  effect: HostEffectSpecSchema,
  sourceSurfaceId: UiSurfaceIdSchema.optional(),
});

export type AgentStreamUiSurfacePayload = z.infer<typeof AgentStreamUiSurfacePayloadSchema>;
export type AgentStreamClientEffectPayload = z.infer<typeof AgentStreamClientEffectPayloadSchema>;

export function uiSurfaceActionPath(surfaceId: string): string {
  return `${UI_SURFACE_ACTION_ROUTE_PREFIX}/${encodeURIComponent(surfaceId)}/actions`;
}

export function mcpAppResourcePath(surfaceId: string): string {
  return `${MCP_APPS_ROUTE_PREFIX}/${encodeURIComponent(surfaceId)}/resource`;
}

export function mcpAppToolCallPath(surfaceId: string): string {
  return `${MCP_APPS_ROUTE_PREFIX}/${encodeURIComponent(surfaceId)}/tools/call`;
}

export function mcpAppContextPath(surfaceId: string): string {
  return `${MCP_APPS_ROUTE_PREFIX}/${encodeURIComponent(surfaceId)}/context`;
}
