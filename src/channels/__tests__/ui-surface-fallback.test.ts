import { describe, expect, it } from 'vitest';

import {
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
  MCP_APPS_PROTOCOL_V1,
  type A2uiSurfacePresentation,
  type McpAppPresentation,
} from '@xopcai/gateway-contract';

import { formatUiSurfaceForChannel } from '../ui-surface-fallback.js';

describe('formatUiSurfaceForChannel', () => {
  it('renders fallbackMarkdown and extracts bounded quick actions for button-capable channels', () => {
    const surface: A2uiSurfacePresentation = {
      kind: 'a2ui_surface',
      surfaceId: 'surface_choose_1',
      protocolVersion: A2UI_PROTOCOL_V1,
      catalogId: A2UI_V1_BASIC_CATALOG_ID,
      title: 'Deploy target',
      preferredDisplayMode: 'inline',
      status: 'active',
      messagesV1: [
        {
          version: A2UI_PROTOCOL_V1,
          createSurface: {
            surfaceId: 'surface_choose_1',
            catalogId: A2UI_V1_BASIC_CATALOG_ID,
            components: [
              { id: 'root', component: 'Row', children: ['btn_stage', 'btn_prod'] },
              { id: 'lbl_stage', component: 'Text', text: 'Staging' },
              { id: 'btn_stage', component: 'Button', child: 'lbl_stage', action: { event: { name: 'deployStage' } } },
              { id: 'lbl_prod', component: 'Text', text: 'Production' },
              { id: 'btn_prod', component: 'Button', child: 'lbl_prod', action: { event: { name: 'deployProd' } } },
            ],
            dataModel: {},
          },
        },
      ],
      fallbackMarkdown: 'Choose Staging or Production for release 2.4.',
    };

    const telegram = formatUiSurfaceForChannel(surface, { supportsButtons: true });
    expect(telegram.text).toBe('Deploy target\nChoose Staging or Production for release 2.4.');
    expect(telegram.actions).toEqual([
      { id: 'btn_stage', label: 'Staging', actionName: 'deployStage' },
      { id: 'btn_prod', label: 'Production', actionName: 'deployProd' },
    ]);

    const plain = formatUiSurfaceForChannel(surface, { supportsButtons: false });
    expect(plain.actions).toEqual([]);
  });

  it('formats MCP App presentations as concise text summaries without executable HTML', () => {
    const app: McpAppPresentation = {
      kind: 'mcp_app',
      surfaceId: 'mcp_linear_1',
      protocolVersion: MCP_APPS_PROTOCOL_V1,
      serverName: 'linear',
      toolName: 'mcp__linear__board',
      resourceUri: 'ui://linear/board.html',
      title: 'Sprint Board',
      preferredDisplayMode: 'inline',
      preferredHeight: 440,
      status: 'active',
      fallbackMarkdown: '5 issues in progress, 2 blocked.',
    };

    const result = formatUiSurfaceForChannel(app, { supportsButtons: true });
    expect(result.text).toBe('[Sprint Board · MCP linear]\n5 issues in progress, 2 blocked.');
    expect(result.actions).toEqual([]);
  });
});
