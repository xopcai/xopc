import { describe, expect, it } from 'vitest';

import {
  buildAutomationIdeasPath,
  parseAutomationIdeasResponse,
  selectAutomationIdeaBatch,
} from '../entry/src/main/ets/common/automationIdeasProtocol.ets';

describe('HarmonyOS automation ideas protocol', () => {
  it('builds scoped and refresh query paths', () => {
    expect(buildAutomationIdeasPath('zh-CN', '', 3, false)).toBe('/api/automations/ideas?locale=zh&limit=3');
    expect(buildAutomationIdeasPath('en-US', 'proj-xopc', 9, true)).toBe('/api/automations/ideas/refresh?locale=en&limit=6&projectId=proj-xopc');
  });

  it('parses response payload and rotates batches while skipping dismissed items', () => {
    const raw = JSON.stringify({
      ok: true,
      payload: {
        scope: { kind: 'workspace' },
        catalogSource: 'store',
        personalizedCount: 1,
        generatedAt: 1700000000000,
        categories: [{ id: 'daily', label: '每日节奏', count: 4 }],
        featured: [
          {
            id: 'idea-1',
            intentKey: 'k1',
            source: 'personalized',
            category: 'daily',
            icon: 'sun',
            title: 'Idea 1',
            summary: 'Summary 1',
            cadenceLabel: '每天 08:30',
            reason: '为你推荐',
            prompt: 'Prompt 1',
            activationMode: 'quick_create',
            draft: { name: 'Idea 1', cron: '30 8 * * *', cadenceLabel: '每天 08:30', instruction: 'Run 1' },
            requiredCapabilities: [],
            graduated: false,
            score: 100,
          },
        ],
        catalog: [1, 2, 3, 4].map((n) => ({
          id: `idea-${n}`,
          intentKey: `k${n}`,
          source: n === 1 ? 'personalized' : 'store',
          category: 'daily',
          icon: 'sun',
          title: `Idea ${n}`,
          summary: `Summary ${n}`,
          cadenceLabel: '每天',
          prompt: `Prompt ${n}`,
          activationMode: 'quick_create',
          requiredCapabilities: [],
          graduated: false,
          score: 100 - n,
        })),
      },
    });

    const parsed = parseAutomationIdeasResponse(raw);
    expect(parsed.catalogSource).toBe('store');
    expect(parsed.featured[0]?.draft?.cron).toBe('30 8 * * *');

    const batch0 = selectAutomationIdeaBatch(parsed, new Set(['idea-2']), 0, 3);
    expect(batch0.map((i) => i.id)).toEqual(['idea-1', 'idea-3', 'idea-4']);
  });
});
