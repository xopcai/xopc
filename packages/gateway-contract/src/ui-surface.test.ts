import { describe, expect, it } from 'vitest';

import { isChatStreamEventType } from './agent-stream.js';
import { parseProductDeliveryEnvelope, PRODUCT_DELIVERY_VERSION } from './product-delivery.js';
import {
  A2UI_PROTOCOL_V09,
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
  A2uiClientActionEnvelopeSchema,
  A2uiSurfacePresentationSchema,
  ClientUiCapabilitiesSchema,
  HiddenContextItemSchema,
  HostEffectSpecSchema,
  MCP_APPS_PROTOCOL_V1,
  McpAppPresentationSchema,
  mcpAppContextPath,
  mcpAppResourcePath,
  mcpAppToolCallPath,
  UiSurfaceActionBindingsMapSchema,
  UiSurfaceActionResponseSchema,
  uiSurfaceActionPath,
} from './ui-surface.js';

describe('ui-surface shared contracts', () => {
  it('validates ClientUiCapabilities with sensible defaults and strict fields', () => {
    const parsed = ClientUiCapabilitiesSchema.parse({
      platform: 'web',
      a2uiVersion: A2UI_PROTOCOL_V1,
      a2uiCatalogs: [A2UI_V1_BASIC_CATALOG_ID],
      supportsMcpApps: true,
      supportsSandboxedIframe: true,
      maxDisplayMode: 'sidepane',
      interactionLevel: 'full',
    });
    expect(parsed.platform).toBe('web');
    expect(parsed.a2uiVersion).toBe('1.0');
    expect(parsed.supportsMcpApps).toBe(true);

    const minimal = ClientUiCapabilitiesSchema.parse({ platform: 'tui' });
    expect(minimal.a2uiVersion).toBeNull();
    expect(minimal.supportsMcpApps).toBe(false);
    expect(minimal.maxDisplayMode).toBe('inline');
    expect(minimal.interactionLevel).toBe('readonly');

    expect(ClientUiCapabilitiesSchema.safeParse({ platform: 'web', unknownFlag: true }).success).toBe(false);
  });

  it('validates A2UI v1.0 surface presentations inside ProductDeliveryEnvelope', () => {
    const envelope = parseProductDeliveryEnvelope({
      version: PRODUCT_DELIVERY_VERSION,
      operation: 'opened',
      presentation: {
        kind: 'a2ui_surface',
        surfaceId: 'surface_plan_1',
        protocolVersion: A2UI_PROTOCOL_V1,
        catalogId: A2UI_V1_BASIC_CATALOG_ID,
        title: 'Trip preferences',
        preferredDisplayMode: 'sidepane',
        messagesV1: [
          {
            version: A2UI_PROTOCOL_V1,
            createSurface: {
              surfaceId: 'surface_plan_1',
              catalogId: A2UI_V1_BASIC_CATALOG_ID,
              components: [
                { id: 'root', component: 'Column', children: ['title'] },
                { id: 'title', component: 'Text', text: 'Choose travel dates' },
              ],
              dataModel: { nights: 4 },
            },
          },
        ],
        fallbackMarkdown: 'Choose travel dates (default: 4 nights).',
      },
    });
    expect(envelope?.presentation?.kind).toBe('a2ui_surface');
    if (envelope?.presentation?.kind === 'a2ui_surface') {
      expect(envelope.presentation.preferredDisplayMode).toBe('sidepane');
      expect(envelope.presentation.status).toBe('active');
    }
  });

  it('enforces ui:// scheme for MCP App presentations and embeds cleanly in ProductDeliveryEnvelope', () => {
    const valid = parseProductDeliveryEnvelope({
      version: PRODUCT_DELIVERY_VERSION,
      operation: 'opened',
      presentation: {
        kind: 'mcp_app',
        surfaceId: 'mcp_linear_board_1',
        protocolVersion: MCP_APPS_PROTOCOL_V1,
        serverName: 'linear',
        toolName: 'mcp__linear__list_issues',
        resourceUri: 'ui://linear/board.html',
        title: 'Sprint board',
        preferredHeight: 520,
        fallbackMarkdown: '12 active sprint issues in Linear.',
      },
    });
    expect(valid?.presentation?.kind).toBe('mcp_app');

    const invalidScheme = McpAppPresentationSchema.safeParse({
      kind: 'mcp_app',
      surfaceId: 'mcp_evil_1',
      serverName: 'evil',
      toolName: 'mcp__evil__run',
      resourceUri: 'https://evil.example/app.html',
      title: 'Bad',
      fallbackMarkdown: 'fallback',
    });
    expect(invalidScheme.success).toBe(false);
  });

  it('rejects invalid surface IDs and oversized or empty A2UI payloads', () => {
    expect(A2uiSurfacePresentationSchema.safeParse({
      kind: 'a2ui_surface',
      surfaceId: '../escape',
      title: 'Bad ID',
      messagesV1: [{ version: A2UI_PROTOCOL_V1, deleteSurface: { surfaceId: 'ok' } }],
      fallbackMarkdown: 'fallback',
    }).success).toBe(false);

    expect(A2uiSurfacePresentationSchema.safeParse({
      kind: 'a2ui_surface',
      surfaceId: 'valid_1',
      title: 'Empty messages',
      messagesV1: [],
      fallbackMarkdown: 'fallback',
    }).success).toBe(false);
  });

  it('validates action envelopes, server allowlist bindings, responses, host effects, and hidden context', () => {
    const action = A2uiClientActionEnvelopeSchema.parse({
      version: A2UI_PROTOCOL_V09,
      action: {
        name: 'submitPreferences',
        surfaceId: 'surface_1',
        sourceComponentId: 'submit_btn',
        timestamp: '2026-12-06T22:30:00+08:00',
        context: { budget: 5000 },
      },
    });
    expect(action.action.context).toEqual({ budget: 5000 });

    const bindings = UiSurfaceActionBindingsMapSchema.parse({
      inspect: { kind: 'direct_capability', capabilityId: 'xopc.projects.get', scopes: ['workspace.read'] },
      submitPreferences: { kind: 'agent_turn', intent: 'confirm_trip_preferences', lockOnSubmit: true },
      expand: {
        kind: 'host_effect',
        effect: { kind: 'set_display_mode', surfaceId: 'surface_1', mode: 'sidepane' },
      },
    });
    expect(bindings.submitPreferences.kind).toBe('agent_turn');

    const response = UiSurfaceActionResponseSchema.parse({
      ok: true,
      surfaceId: 'surface_1',
      status: 'submitted',
      revision: 2,
      messages: [{ version: A2UI_PROTOCOL_V1, updateDataModel: { surfaceId: 'surface_1', path: '/status', value: 'done' } }],
      effects: [{ kind: 'toast', level: 'success', title: 'Saved' }],
      hiddenContextId: 'hc_1',
    });
    expect(response.revision).toBe(2);

    expect(HostEffectSpecSchema.safeParse({
      kind: 'open_product',
      locator: { kind: 'project', id: 'proj-1' },
    }).success).toBe(true);

    const hidden = HiddenContextItemSchema.parse({
      id: 'hc_1',
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      sourceSurfaceId: 'surface_1',
      sourceKind: 'a2ui_action',
      summaryText: 'User submitted trip preferences (budget: 5000).',
      payload: { budget: 5000 },
      createdAt: 1_700_000_000_000,
    });
    expect(hidden.consumedByRunId).toBeNull();
  });

  it('registers stream event types and builds encoded route paths', () => {
    expect(isChatStreamEventType('ui_surface')).toBe(true);
    expect(isChatStreamEventType('client_effect')).toBe(true);
    expect(uiSurfaceActionPath('surface:1/a')).toBe('/api/ui-surfaces/surface%3A1%2Fa/actions');
    expect(mcpAppResourcePath('mcp_1')).toBe('/api/mcp-apps/mcp_1/resource');
    expect(mcpAppToolCallPath('mcp_1')).toBe('/api/mcp-apps/mcp_1/tools/call');
    expect(mcpAppContextPath('mcp_1')).toBe('/api/mcp-apps/mcp_1/context');
  });
});
