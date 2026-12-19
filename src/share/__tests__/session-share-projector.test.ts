import {
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
  MCP_APPS_PROTOCOL_V1,
  PRODUCT_DELIVERY_VERSION,
} from '@xopcai/gateway-contract';
import { describe, expect, it } from 'vitest';

import { projectSessionShare } from '../session-share-projector.js';

describe('projectSessionShare rich UI read-only fallback', () => {
  it('projects a2ui_surface, mcp_app, and inline_chat_preview fallback summaries into shared markdown', () => {
    const entries = [
      {
        seq: 1,
        createdAt: 1700000000000,
        row: {
          role: 'user',
          content: '帮我对比企业云盘方案',
          timestamp: 1700000000000,
        },
      },
      {
        seq: 2,
        createdAt: 1700000005000,
        row: {
          role: 'assistant',
          content: [
            { type: 'text', text: '优先推荐北辰 Pro。' },
            {
              type: 'tool_use',
              id: 'tc-1',
              name: 'emit_a2ui_surface',
              input: {},
            },
          ],
          timestamp: 1700000005000,
        },
      },
      {
        seq: 3,
        createdAt: 1700000006000,
        row: {
          role: 'toolResult',
          toolCallId: 'tc-1',
          toolName: 'emit_a2ui_surface',
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
          details: {
            delivery: {
              version: PRODUCT_DELIVERY_VERSION,
              operation: 'created',
              presentation: {
                kind: 'a2ui_surface',
                surfaceId: 'surf-1',
                protocolVersion: A2UI_PROTOCOL_V1,
                catalogId: A2UI_V1_BASIC_CATALOG_ID,
                title: '企业云盘方案对比',
                preferredDisplayMode: 'inline',
                status: 'submitted',
                messagesV1: [
                  {
                    version: A2UI_PROTOCOL_V1,
                    createSurface: {
                      surfaceId: 'surf-1',
                      catalogId: A2UI_V1_BASIC_CATALOG_ID,
                      components: [{ id: 'root', component: 'Text', text: '北辰 Pro' }],
                    },
                  },
                ],
                fallbackMarkdown: '- 北辰 Pro：¥7,200/年\n- 云帆 Standard：¥4,800/年',
              },
            },
          },
          timestamp: 1700000006000,
        },
      },
      {
        seq: 4,
        createdAt: 1700000007000,
        row: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tc-2',
              name: 'mcp__cal__view',
              input: {},
            },
            {
              type: 'tool_use',
              id: 'tc-3',
              name: 'emit_chat_preview',
              input: {},
            },
          ],
          timestamp: 1700000007000,
        },
      },
      {
        seq: 5,
        createdAt: 1700000008000,
        row: {
          role: 'toolResult',
          toolCallId: 'tc-2',
          toolName: 'mcp__cal__view',
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
          details: {
            delivery: {
              version: PRODUCT_DELIVERY_VERSION,
              operation: 'created',
              presentation: {
                kind: 'mcp_app',
                surfaceId: 'mcp-1',
                protocolVersion: MCP_APPS_PROTOCOL_V1,
                serverName: 'calendar',
                toolName: 'view',
                resourceUri: 'ui://cal/week.html',
                title: '本周项目日程',
                preferredDisplayMode: 'inline',
                preferredHeight: 440,
                status: 'active',
                fallbackMarkdown: '周四 14:00 Q4 财务结账复核会',
              },
            },
          },
          timestamp: 1700000008000,
        },
      },
      {
        seq: 6,
        createdAt: 1700000009000,
        row: {
          role: 'toolResult',
          toolCallId: 'tc-3',
          toolName: 'emit_chat_preview',
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
          details: {
            delivery: {
              version: PRODUCT_DELIVERY_VERSION,
              operation: 'created',
              presentation: {
                kind: 'inline_preview',
                reference: {
                  kind: 'chat_preview',
                  id: 'prev-1',
                  title: '房贷测算器',
                  revision: 'c'.repeat(64),
                },
                sourceHash: 'c'.repeat(64),
                preferredHeight: 480,
              },
            },
          },
          timestamp: 1700000009000,
        },
      },
    ];

    const projection = projectSessionShare(entries as never);
    const assistantMessages = projection.messages.filter((m) => m.role === 'assistant');
    expect(assistantMessages).toHaveLength(2);
    expect(assistantMessages[0].markdown).toContain('优先推荐北辰 Pro。');
    expect(assistantMessages[0].markdown).toContain('企业云盘方案对比 · 已提交');
    expect(assistantMessages[0].markdown).toContain('北辰 Pro：¥7,200/年');
    expect(assistantMessages[1].markdown).toContain('本周项目日程');
    expect(assistantMessages[1].markdown).toContain('周四 14:00 Q4 财务结账复核会');
    expect(assistantMessages[1].markdown).toContain('房贷测算器');
    expect(assistantMessages[1].markdown).toContain('快照摘要展示');
  });

  it('merges live persisted ui_surface overlay status and submission receipt into shared markdown', () => {
    const entries = [
      {
        seq: 1,
        createdAt: 1700000005000,
        row: {
          role: 'assistant',
          content: [
            { type: 'text', text: '请填写审批表单。' },
            { type: 'tool_use', id: 'tc-1', name: 'emit_a2ui_surface', input: {} },
          ],
          timestamp: 1700000005000,
        },
      },
      {
        seq: 2,
        createdAt: 1700000006000,
        row: {
          role: 'toolResult',
          toolCallId: 'tc-1',
          toolName: 'emit_a2ui_surface',
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
          details: {
            delivery: {
              version: PRODUCT_DELIVERY_VERSION,
              operation: 'created',
              presentation: {
                kind: 'a2ui_surface',
                surfaceId: 'surf-overlay',
                protocolVersion: A2UI_PROTOCOL_V1,
                catalogId: A2UI_V1_BASIC_CATALOG_ID,
                title: '报销审批',
                preferredDisplayMode: 'inline',
                status: 'active',
                messagesV1: [
                  {
                    version: A2UI_PROTOCOL_V1,
                    createSurface: {
                      surfaceId: 'surf-overlay',
                      catalogId: A2UI_V1_BASIC_CATALOG_ID,
                      components: [{ id: 'root', component: 'Text', text: '报销审批' }],
                    },
                  },
                ],
                fallbackMarkdown: '金额：¥1,280',
              },
            },
          },
          timestamp: 1700000006000,
        },
      },
    ];

    const projection = projectSessionShare(entries as never, {
      resolveUiSurface: (surfaceId) =>
        surfaceId === 'surf-overlay'
          ? {
              status: 'submitted',
              lastSubmission: { summaryText: '已同意报销 ¥1,280' },
            }
          : undefined,
    });

    expect(projection.messages).toHaveLength(1);
    expect(projection.messages[0].markdown).toContain('报销审批 · 已提交');
    expect(projection.messages[0].markdown).toContain('已提交：已同意报销 ¥1,280');
  });
});
