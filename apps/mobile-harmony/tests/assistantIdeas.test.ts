import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assistantIdeaCaretOffset,
  assistantIdeaFloors,
  assistantIdeaHasSlots,
  assistantIdeaInitialSlotIndex,
  assistantIdeaPromptSegments,
  assistantIdeaQuickItems,
  assistantIdeaReplaceSlot,
} from '../entry/src/main/ets/common/assistantIdeas.ets';

describe('Ada mobile ideas catalog & slot helpers (HarmonyOS)', () => {
  it('includes onboarding floor only in cold start and keeps 5 standard floors', () => {
    const cold = assistantIdeaFloors(true, true);
    expect(cold.map((f) => f.id)).toEqual(['onboarding', 'delegate', 'follow', 'schedule', 'daily', 'setup']);

    const warm = assistantIdeaFloors(true, false);
    expect(warm.map((f) => f.id)).toEqual(['delegate', 'follow', 'schedule', 'daily', 'setup']);

    const en = assistantIdeaFloors(false, false);
    expect(en.map((f) => f.id)).toEqual(['delegate', 'follow', 'schedule', 'daily', 'setup']);
    expect(en.every((f) => f.items.length > 0)).toBe(true);

    const coldIds = cold.flatMap((f) => f.items).map((i) => i.id);
    expect(new Set(coldIds).size).toBe(coldIds.length);
  });

  it('aligns initialSlotIndex with first empty slot and caret offset', () => {
    const briefPrompt = '帮我设一个自动化：每「天早上 8:30」，帮我汇总「」并推送简短摘要给我。';
    expect(assistantIdeaInitialSlotIndex(briefPrompt)).toBe(1);
    expect(assistantIdeaCaretOffset(briefPrompt)).toBe(briefPrompt.indexOf('「」') + 1);

    const allDefaults = '帮我设一个自动化：每天「早上 8:30」，整理「AI 动态」。';
    expect(assistantIdeaInitialSlotIndex(allDefaults)).toBe(0);
  });

  it('adapts quick collar items to cold start vs daily usage', () => {
    expect(assistantIdeaQuickItems(true, true).map((i) => i.id)).toEqual([
      'ada-idea-profile',
      'ada-idea-brief',
      'ada-idea-follow',
      'ada-idea-research',
    ]);
    expect(assistantIdeaQuickItems(false, false).map((i) => i.id)).toEqual([
      'ada-idea-research',
      'ada-idea-follow',
      'ada-idea-brief',
      'ada-idea-today',
    ]);
  });

  it('places caret inside empty Chinese and English slots', () => {
    const zh = '帮我持续跟进「」，重点留意「」，有进展提醒我。';
    expect(assistantIdeaHasSlots(zh)).toBe(true);
    expect(assistantIdeaCaretOffset(zh)).toBe(zh.indexOf('「」') + 1);

    const en = 'Keep following up on "", watching for "".';
    expect(assistantIdeaHasSlots(en)).toBe(true);
    expect(assistantIdeaCaretOffset(en)).toBe(en.indexOf('""') + 1);
  });

  it('replaces slots sequentially and clears active session after final slot', () => {
    const prompt = '帮我持续跟进「」，重点留意「」，有进展提醒我。';
    const first = assistantIdeaReplaceSlot(prompt, 0, '发版验收', 2);
    expect(first.text).toBe('帮我持续跟进「发版验收」，重点留意「」，有进展提醒我。');
    expect(first.nextSlotIndex).toBe(1);

    const second = assistantIdeaReplaceSlot(first.text, 1, '阻塞风险', 2);
    expect(second.text).toBe('帮我持续跟进「发版验收」，重点留意「阻塞风险」，有进展提醒我。');
    expect(second.nextSlotIndex).toBe(-1);
    expect(second.caretOffset).toBe(second.text.length);
  });

  it('parses prompt segments with empty placeholder highlighting', () => {
    expect(assistantIdeaPromptSegments('深度调研「」并对比「已填」', '待填入')).toEqual([
      { text: '深度调研', isSlot: false },
      { text: '「待填入」', isSlot: true },
      { text: '并对比', isSlot: false },
      { text: '「已填」', isSlot: true },
    ]);
  });

  it('wires elevator sheet and ideas collar into ChatView using standardized xopcSheetOptions', () => {
    const chat = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
    const views = readFileSync(new URL('../entry/src/main/ets/view/AssistantIdeasViews.ets', import.meta.url), 'utf8');
    expect(chat).toContain('XopcAssistantIdeasCollar({');
    expect(chat).toContain('XopcAssistantIdeasSheet({');
    expect(chat).toContain("xopcSheetOptions('medium',");
    expect(views).toContain(".id('ada-ideas-elevator-bar')");
    expect(views).toContain(".id('ada-ideas-sheet-close')");
    expect(views).toContain('.onScrollIndex(');
  });
});
