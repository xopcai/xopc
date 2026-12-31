// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import {
  getAssistantCopyMarkdown,
  getAssistantCopyPlainText,
} from '@/features/chat/messages/assistant-copy-utils';

describe('assistant copy presentation', () => {
  const content = [
    { type: 'text' as const, text: '我先检查项目。后续过程不展示。', presentation: 'narration' as const },
    { type: 'text' as const, text: 'I will now repeat the plan.', presentation: 'narration' as const },
    { type: 'text' as const, text: '**最终结果**', presentation: 'answer' as const },
  ];

  it('copies only the final answer', () => {
    expect(getAssistantCopyMarkdown(content)).toBe('**最终结果**');
    expect(getAssistantCopyPlainText(content)).toBe('最终结果');
  });
  it('copies only the final result on Personal as well', () => {
    const visible = [{ type: 'thinking' as const, text: 'private thought' }, ...content];
    expect(getAssistantCopyMarkdown(visible)).toBe('**最终结果**');
    expect(getAssistantCopyPlainText(visible)).not.toContain('private thought');
  });

  it('preserves single-tilde ranges when copying as plain text', () => {
    const text = '迁移执行步骤（预计 35~45 分钟，真正写入停服窗口仅 **~2~3 分钟**）';
    const blocks = [{ type: 'text' as const, text, presentation: 'answer' as const }];
    expect(getAssistantCopyPlainText(blocks)).toBe('迁移执行步骤（预计 35~45 分钟，真正写入停服窗口仅 ~2~3 分钟）');
  });
});
