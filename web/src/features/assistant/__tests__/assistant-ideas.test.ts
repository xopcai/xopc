// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  findPromptSlots,
  getAssistantIdeaFloors,
  getOnboardingHeroIdea,
  getQuickCollarIdeaItems,
  getSlotSelectionRange,
  initialSlotIndex,
  isAssistantIdeasShortcut,
  nextSlotIndex,
  replaceSlotAt,
  resolveActiveSlotSession,
  splitPromptTokens,
} from '../assistant-ideas';

describe('assistant-ideas catalog & slot helpers', () => {
  it('prepends onboarding floor (including PC workspace scenario) only in cold start', () => {
    const coldFloors = getAssistantIdeaFloors('zh', true);
    const activeFloors = getAssistantIdeaFloors('zh', false);

    expect(coldFloors[0].id).toBe('onboarding');
    expect(coldFloors[0].items.some((item) => item.id === 'ada-ob-workspace')).toBe(true);
    expect(activeFloors[0].id).toBe('delegate');
    expect(activeFloors.some((floor) => floor.id === 'onboarding')).toBe(false);
  });

  it('filters floors and items by search query in both zh and en', () => {
    const zhHits = getAssistantIdeaFloors('zh', true, '早报');
    expect(zhHits.length).toBeGreaterThan(0);
    expect(zhHits.every((floor) => floor.items.length > 0)).toBe(true);

    const enHits = getAssistantIdeaFloors('en', false, 'github');
    expect(enHits.some((floor) => floor.items.some((item) => item.id === 'ada-idea-connect'))).toBe(true);

    expect(getAssistantIdeaFloors('zh', false, '不存在的场景关键词xyz')).toEqual([]);
  });

  it('returns 4 quick collar items adapted to cold start vs active chat', () => {
    const coldQuick = getQuickCollarIdeaItems('zh', true);
    const activeQuick = getQuickCollarIdeaItems('zh', false);

    expect(coldQuick).toHaveLength(4);
    expect(coldQuick[0].id).toBe('ada-ob-profile');
    expect(coldQuick.some((item) => item.id === 'ada-ob-workspace')).toBe(true);

    expect(activeQuick).toHaveLength(4);
    expect(activeQuick[0].id).toBe('ada-idea-research');
    expect(getOnboardingHeroIdea('en').id).toBe('ada-ob-profile');
  });

  it('parses, focuses, and replaces both CJK 「」 and English [] prompt slots', () => {
    const zhPrompt = '帮我设一个自动化：每「天早上 8:30」，帮我汇总「」并推送简短摘要给我。';
    const zhSlots = findPromptSlots(zhPrompt);
    expect(zhSlots).toHaveLength(2);
    expect(zhSlots[0].inner).toBe('天早上 8:30');
    expect(zhSlots[1].inner).toBe('');
    expect(initialSlotIndex(zhPrompt)).toBe(1);

    const firstRange = getSlotSelectionRange(zhPrompt, 0);
    expect(firstRange).not.toBeNull();
    expect(zhPrompt.slice(firstRange!.start, firstRange!.end)).toBe('天早上 8:30');

    const emptyRange = getSlotSelectionRange(zhPrompt, 1);
    expect(emptyRange).not.toBeNull();
    expect(emptyRange!.start).toBe(emptyRange!.end);

    const replaced = replaceSlotAt(zhPrompt, 1, '今日日程与待办');
    expect(replaced?.nextText).toContain('汇总「今日日程与待办」并推送');

    const enPrompt = 'Create a recurring automation every [day at 8:30 AM] to summarize [] and send me a short digest.';
    const enSlots = findPromptSlots(enPrompt);
    expect(enSlots).toHaveLength(2);
    expect(initialSlotIndex(enPrompt)).toBe(1);
    const enReplaced = replaceSlotAt(enPrompt, 1, 'project updates');
    expect(enReplaced?.nextText).toContain('summarize [project updates] and send');
  });

  it('cycles slots bidirectionally and auto-clears session when draft has no slots left', () => {
    expect(nextSlotIndex(0, 2, 1)).toBe(1);
    expect(nextSlotIndex(1, 2, 1)).toBe(0);
    expect(nextSlotIndex(0, 2, -1)).toBe(1);

    const followItem = getAssistantIdeaFloors('zh', false)
      .flatMap((floor) => floor.items)
      .find((item) => item.id === 'ada-idea-follow')!;

    expect(resolveActiveSlotSession({ item: followItem, slotIndex: 5 }, followItem.prompt)?.slotIndex).toBe(1);
    expect(resolveActiveSlotSession({ item: followItem, slotIndex: 0 }, 'plain text without brackets')).toBeNull();
  });

  it('splits prompt into highlighted slot tokens with empty placeholder', () => {
    const parts = splitPromptTokens('深度调研「」并保存', 'zh');
    expect(parts).toEqual([
      { text: '深度调研', isSlot: false },
      { text: '「待填入」', isSlot: true, isEmpty: true },
      { text: '并保存', isSlot: false },
    ]);
  });

  it('matches Cmd+J on darwin and Ctrl+J on non-darwin without repeat or extra modifiers', () => {
    const originalElectron = window.electronAPI;
    try {
      Object.defineProperty(window, 'electronAPI', { configurable: true, value: { platform: 'darwin' } });
      expect(isAssistantIdeasShortcut({ key: 'j', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, repeat: false })).toBe(true);
      expect(isAssistantIdeasShortcut({ key: 'j', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, repeat: false })).toBe(false);
      expect(isAssistantIdeasShortcut({ key: 'j', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, repeat: false })).toBe(false);
      expect(isAssistantIdeasShortcut({ key: 'j', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, repeat: true })).toBe(false);

      Object.defineProperty(window, 'electronAPI', { configurable: true, value: { platform: 'win32' } });
      expect(isAssistantIdeasShortcut({ key: 'J', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false, repeat: false })).toBe(true);
      expect(isAssistantIdeasShortcut({ key: 'j', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, repeat: false })).toBe(false);
    } finally {
      Object.defineProperty(window, 'electronAPI', { configurable: true, value: originalElectron });
    }
  });
});
