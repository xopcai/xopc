import { describe, expect, it } from 'vitest';

import {
  AutomationIdeaActivateRequestSchema,
  AutomationIdeaFeedbackRequestSchema,
  AutomationIdeasResponseSchema,
} from './automation-ideas.js';

describe('automation ideas contract', () => {
  it('validates a full ideas response payload', () => {
    const parsed = AutomationIdeasResponseSchema.parse({
      scope: { kind: 'workspace' },
      catalogSource: 'store',
      featured: [
        {
          id: 'builtin:morning-briefing',
          intentKey: 'morning_briefing',
          source: 'builtin',
          category: 'daily',
          icon: 'sun',
          title: '晨间任务与日程简报',
          summary: '每天整理今天到期和逾期的任务与重点日程。',
          cadenceLabel: '每天 08:30',
          reason: '适合每天开启工作节奏',
          prompt: '每天早上 8:30 梳理今天到期和逾期的任务，列出 3 件最需要推进的重点。',
          activationMode: 'quick_create',
          draft: {
            name: '晨间任务与日程简报',
            cron: '30 8 * * *',
            tz: 'Asia/Shanghai',
            cadenceLabel: '每天 08:30',
            instruction: '只读梳理今天到期和逾期的任务，列出 3 件最需要推进的重点。',
          },
          requiredCapabilities: [],
          graduated: false,
          score: 92,
        },
      ],
      catalog: [],
      categories: [{ id: 'daily', label: '每日节奏', count: 1 }],
      personalizedCount: 0,
      generatedAt: 1_700_000_000_000,
    });

    expect(parsed.featured).toHaveLength(1);
    expect(parsed.featured[0]?.activationMode).toBe('quick_create');
  });

  it('validates feedback and activate payloads strictly', () => {
    expect(AutomationIdeaFeedbackRequestSchema.parse({
      ideaId: 'builtin:morning-briefing',
      intentKey: 'morning_briefing',
      action: 'snooze',
    }).action).toBe('snooze');

    expect(AutomationIdeaActivateRequestSchema.parse({
      ideaId: 'builtin:morning-briefing',
      intentKey: 'morning_briefing',
      draft: {
        name: '晨间简报',
        cron: '30 8 * * *',
        tz: 'Asia/Shanghai',
        instruction: '每天整理今日重点任务',
      },
    }).draft.cron).toBe('30 8 * * *');

    expect(AutomationIdeaFeedbackRequestSchema.safeParse({
      ideaId: 'x',
      action: 'dismiss',
      extra: true,
    }).success).toBe(false);
  });
});
