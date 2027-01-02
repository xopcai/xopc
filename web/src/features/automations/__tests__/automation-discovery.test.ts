import { describe, expect, it } from 'vitest';

import type { AutomationIdeasResponse } from '../automation-api';
import { automationConfigurationHref } from '../automation-create-navigation';
import { pickAutomationIdeas, selectIdeaBatch } from '../automation-discovery';

describe('conversation-first task discovery', () => {
  it('offers six unique ideas and can rotate the selection', () => {
    const first = pickAutomationIdeas(() => 0);
    const second = pickAutomationIdeas(() => 0.99);
    expect(first).toHaveLength(6);
    expect(new Set(first.map(idea => idea[1])).size).toBe(6);
    expect(first).not.toEqual(second);
  });

  it.each(['zh', 'en'] as const)('hands each idea to a scoped conversation in %s', language => {
    for (const idea of pickAutomationIdeas(() => 0.5)) {
      const prompt = language === 'zh' ? idea[5] : idea[6];
      const url = new URL(automationConfigurationHref('config-1', prompt), 'https://xopc.local');
      expect(url.pathname).toBe('/chat/config-1');
      expect(url.searchParams.get('setup')).toBe('automation');
      expect(url.searchParams.get('draft')).toBe(prompt);
      expect(url.searchParams.has('autoSend')).toBe(false);
    }
  });

  it('rotates server-provided automation ideas batches cleanly', () => {
    const makeIdea = (idx: number) => ({
      id: `idea-${idx}`,
      intentKey: `intent_${idx}`,
      source: idx === 0 ? 'personalized' as const : 'store' as const,
      category: 'daily' as const,
      icon: 'sun' as const,
      title: `Idea ${idx}`,
      summary: `Summary ${idx}`,
      cadenceLabel: 'Daily',
      prompt: `Prompt ${idx}`,
      activationMode: 'quick_create' as const,
      requiredCapabilities: [],
      graduated: false,
      score: 100 - idx,
    });
    const catalog = Array.from({ length: 8 }, (_, idx) => makeIdea(idx));
    const response: AutomationIdeasResponse = {
      scope: { kind: 'workspace' },
      catalogSource: 'store',
      featured: catalog.slice(0, 3),
      catalog,
      categories: [{ id: 'daily', label: 'Daily', count: 8 }],
      personalizedCount: 1,
      generatedAt: Date.now(),
    };

    const batch0 = selectIdeaBatch(response, 0, 4);
    const batch1 = selectIdeaBatch(response, 1, 4);
    expect(batch0.map(i => i.id)).toEqual(['idea-0', 'idea-1', 'idea-2', 'idea-3']);
    expect(batch1.map(i => i.id)).toEqual(['idea-4', 'idea-5', 'idea-6', 'idea-7']);
  });
});
