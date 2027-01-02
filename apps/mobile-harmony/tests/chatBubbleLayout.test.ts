import { describe, expect, it } from 'vitest';

import {
  CHAT_BUBBLE_HORIZONTAL_ALLOWANCE_VP,
  chatAssistantBubbleWidth,
  chatHasWideUserMarkdown,
  chatPlainAssistantBubbleText,
  chatStandardUserBubbleWidth,
  chatTextBubbleWidth,
  chatUserPhotoBubbleWidth,
} from '../entry/src/main/ets/common/chatBubbleLayout.ets';

describe('user message bubble width', () => {
  it('keeps voice-only and media minimum widths without forcing short text wide', () => {
    expect(chatTextBubbleWidth('', 180)).toBe('180vp');
    expect(chatTextBubbleWidth('', 148)).toBe('148vp');
    expect(chatTextBubbleWidth('你好', 44)).toBe('70vp');
  });

  it('sizes Telegram-style photo bubbles cohesively for standalone and captioned messages', () => {
    expect(chatUserPhotoBubbleWidth('', 1, true)).toBe('256vp');
    expect(chatUserPhotoBubbleWidth('', 3, true)).toBe('268vp');
    expect(chatUserPhotoBubbleWidth('看看这张图', 1, false)).toBe('216vp');
    expect(chatUserPhotoBubbleWidth('看看这三张图', 3, false)).toBe('264vp');
    expect(chatUserPhotoBubbleWidth('很长的文字'.repeat(20), 1, false)).toBe('268vp');
  });

  it('uses platform text measurement per line with safety allowance so CJK/Latin mixes do not prematurely wrap', () => {
    const measuredLines: string[] = [];
    const measureLineVp = (line: string): number => {
      measuredLines.push(line);
      // Simulate real HarmonyOS Sans metrics where p/0/1 + CJK exceed the old 0.55 heuristic
      let width = 0;
      for (const ch of line) {
        width += ch.charCodeAt(0) > 255 ? 16.4 : 9.8;
      }
      return width;
    };

    // "从p0到p1分阶段推进": 7 * 16.4 + 4 * 9.8 = 154.00000000000003vp -> ceil + 36 = 191vp (inner 163vp > 154vp)
    expect(chatTextBubbleWidth('从p0到p1分阶段推进', 44, measureLineVp)).toBe('191vp');
    expect(measuredLines).toEqual(['从p0到p1分阶段推进']);

    // Multi-line picks the widest measured line rather than summing all lines
    measuredLines.length = 0;
    expect(chatTextBubbleWidth('短行\n从p0到p1分阶段推进\nok', 44, measureLineVp)).toBe('191vp');
    expect(measuredLines).toEqual(['短行', '从p0到p1分阶段推进', 'ok']);

    // Photo caption bubble also respects the injected measurer
    expect(chatUserPhotoBubbleWidth('从p0到p1分阶段推进再多一点文字', 1, false, measureLineVp)).toBe('268vp');

    // chatStandardUserBubbleWidth forwards measurer to plain text bubbles
    expect(chatStandardUserBubbleWidth({ id: 'u1', role: 'user', text: '从p0到p1分阶段推进' }, undefined, measureLineVp)).toBe('191vp');

    // Inline code backticks apply monospace compensation instead of underestimating width
    expect(chatTextBubbleWidth('看下 `RouteDirector`', 44, () => 140)).toBe('204vp');

    // Defensive fallback when measurer returns non-positive or NaN
    expect(chatTextBubbleWidth('从p0到p1分阶段推进', 44, () => 0)).toBe('196vp');
    expect(chatTextBubbleWidth('从p0到p1分阶段推进', 44, () => Number.NaN)).toBe('196vp');
  });

  it('widens structured user Markdown blocks to full bubble cap while keeping inline punctuation compact', () => {
    expect(chatHasWideUserMarkdown('# 标题')).toBe(true);
    expect(chatHasWideUserMarkdown('- 列表项')).toBe(true);
    expect(chatHasWideUserMarkdown('1. 第一步')).toBe(true);
    expect(chatHasWideUserMarkdown('> 引用')).toBe(true);
    expect(chatHasWideUserMarkdown('```ts\nconst a = 1\n```')).toBe(true);
    expect(chatHasWideUserMarkdown('| a | b |')).toBe(true);
    expect(chatHasWideUserMarkdown('$$x^2$$')).toBe(true);
    expect(chatHasWideUserMarkdown('从p0到p1分阶段推进')).toBe(false);
    expect(chatHasWideUserMarkdown('p0 -> p1 用 $100')).toBe(false);

    expect(chatTextBubbleWidth('- 列表项', 44, () => 50)).toBe('360vp');
    expect(chatTextBubbleWidth('从p0到p1分阶段推进', 44)).toBe('196vp');
  });

  it('grows for mixed Chinese and English text without jumping to full width', () => {
    expect(chatTextBubbleWidth('xopcflow.cn 这个怎么解释呢', 44)).toBe('279vp');
    expect(chatTextBubbleWidth('帮我查找一下今天最新的 AI 新闻，并总结为一篇 XML，然后可以被分享', 180)).toBe('360vp');
  });

  it('measures the longest explicit line and caps long messages', () => {
    expect(chatTextBubbleWidth('你好\n世界', 44)).toBe('70vp');
    expect(chatTextBubbleWidth('很长的文字'.repeat(20), 44)).toBe('360vp');
  });
});

describe('assistant message bubble width', () => {
  const reply = { id: 'reply', role: 'assistant', text: 'OK' };

  it('applies the shared horizontal safety allowance to measured plain assistant text', () => {
    const width = chatAssistantBubbleWidth(reply, () => 60, (px) => px / 2);
    expect(width).toBe(`${Math.max(44, 30 + CHAT_BUBBLE_HORIZONTAL_ALLOWANCE_VP)}vp`);
  });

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

  it('keeps short assistant text compact for detached chat previews while reserving width for inline MCP Apps', () => {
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
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries: previewDeliveries, live: true })).toBe('OK');
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries: previewDeliveries })).toBe('OK');
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries: wirePreviewDeliveries, live: true })).toBe('OK');
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries: mcpDeliveries, live: true })).toBe('');
    expect(chatPlainAssistantBubbleText({ ...reply, deliveries: mcpDeliveries })).toBe('');
  });
});
