import { describe, expect, it } from 'vitest';

import { chatPlainAssistantBubbleText, chatTextBubbleWidth, chatUserPhotoBubbleWidth } from '../entry/src/main/ets/common/chatBubbleLayout.ets';

describe('user message bubble width', () => {
  it('keeps voice-only and media minimum widths without forcing short text wide', () => {
    expect(chatTextBubbleWidth('', 180)).toBe('180vp');
    expect(chatTextBubbleWidth('', 148)).toBe('148vp');
    expect(chatTextBubbleWidth('你好', 44)).toBe('62vp');
  });

  it('sizes Telegram-style photo bubbles cohesively for standalone and captioned messages', () => {
    expect(chatUserPhotoBubbleWidth('', 1, true)).toBe('256vp');
    expect(chatUserPhotoBubbleWidth('', 3, true)).toBe('268vp');
    expect(chatUserPhotoBubbleWidth('看看这张图', 1, false)).toBe('216vp');
    expect(chatUserPhotoBubbleWidth('看看这三张图', 3, false)).toBe('264vp');
    expect(chatUserPhotoBubbleWidth('很长的文字'.repeat(20), 1, false)).toBe('268vp');
  });

  it('grows for mixed Chinese and English text without jumping to full width', () => {
    expect(chatTextBubbleWidth('xopcflow.cn 这个怎么解释呢', 44)).toBe('248vp');
    expect(chatTextBubbleWidth('帮我查找一下今天最新的 AI 新闻，并总结为一篇 XML，然后可以被分享', 180)).toBe('360vp');
  });

  it('measures the longest explicit line and caps long messages', () => {
    expect(chatTextBubbleWidth('你好\n世界', 44)).toBe('62vp');
    expect(chatTextBubbleWidth('很长的文字'.repeat(20), 44)).toBe('360vp');
  });
});

describe('assistant message bubble width', () => {
  const reply = { id: 'reply', role: 'assistant', text: 'OK' };

  it('measures only the confirmed text, including during reveal', () => {
    expect(chatPlainAssistantBubbleText({ ...reply, live: true, blocks: [
      { id: 'progress', kind: 'text', text: 'Long intermediate text', presentation: 'narration' },
      { id: 'answer', kind: 'text', text: 'OK', presentation: 'answer' },
    ] })).toBe('OK');
  });

  it('reserves the reading width for structured Markdown and attachments', () => {
    expect(chatPlainAssistantBubbleText({ ...reply, text: '```sh\necho OK\n```' })).toBe('');
    expect(chatPlainAssistantBubbleText({ ...reply, text: '1. Item' })).toBe('');
    expect(chatPlainAssistantBubbleText({ ...reply, refs: [{ kind: 'note', sourceId: 'note', expectedVersion: '1' }] })).toBe('');
  });

  it('reserves the reading width for an A2UI card during and after streaming', () => {
    const deliveries = [{
      version: 2,
      operation: 'opened' as const,
      presentation: { kind: 'a2ui_surface' as const, surfaceId: 'surface_test', title: 'Native card' },
    }];
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries, live: true })).toBe('');
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries })).toBe('');
  });

  it('reserves the reading width for chat previews and MCP Apps during and after streaming', () => {
    const previewDeliveries = [{
      version: 2,
      operation: 'created' as const,
      presentation: {
        kind: 'inline_chat_preview' as const,
        reference: { kind: 'chat_preview', id: 'prev_1', title: 'Interactive calculator' },
        sourceHash: 'a'.repeat(64),
        preferredHeight: 420,
      },
    }];
    const wirePreviewDeliveries = [{
      version: 2,
      operation: 'created' as const,
      presentation: {
        kind: 'inline_preview' as const,
        reference: { kind: 'chat_preview', id: 'prev_2', title: 'Budget simulator' },
        sourceHash: 'b'.repeat(64),
        preferredHeight: 480,
      },
    }];
    const mcpDeliveries = [{
      version: 2,
      operation: 'opened' as const,
      presentation: {
        kind: 'mcp_app' as const,
        surfaceId: 'mcp_1',
        serverName: 'github',
        toolName: 'view_pr',
        resourceUri: 'ui://github/pr/1',
        title: 'PR #1',
      },
    }];
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries: previewDeliveries, live: true })).toBe('');
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries: previewDeliveries })).toBe('');
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries: wirePreviewDeliveries, live: true })).toBe('');
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries: mcpDeliveries, live: true })).toBe('');
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries: mcpDeliveries })).toBe('');
  });
});
