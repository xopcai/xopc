import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CalendarOccurrence, HomeAdvisor } from '@xopcai/gateway-contract';

import { buildMobileChatStarters } from '../../home-intelligence/chat-starters.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { generateDailyBriefing, getLatestDailyBriefing, listDailyBriefings } from '../daily-briefing.js';

const OWNER = 'local-owner';
const NOW = 1_797_120_000_000;

describe('Ada Structured Daily Briefings', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-daily-briefings-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stays completely silent (returns null) when all sections are empty', () => {
    const empty = generateDailyBriefing({
      ownerId: OWNER,
      window: 'morning',
      locale: 'zh',
      timezone: 'Asia/Shanghai',
      now: NOW,
      calendarOccurrences: [],
      attentionTasks: [],
      matters: [],
      proactiveItems: [],
      bufferedDigestItems: [],
      advisor: { state: 'quiet', reason: 'no_change' },
    });

    expect(empty).toBeNull();
    expect(listDailyBriefings(OWNER)).toEqual([]);
  });

  it('synthesizes multi-section morning briefing, persists it, and projects into mobile chat starters', () => {
    const calendarOccurrences: CalendarOccurrence[] = [{
      eventId: 'evt-1',
      title: '架构评审会',
      startAt: new Date(NOW + 3_600_000).toISOString(),
      endAt: new Date(NOW + 5_400_000).toISOString(),
      startAtMs: NOW + 3_600_000,
      endAtMs: NOW + 5_400_000,
      allDay: false,
      status: 'confirmed',
      category: 'meeting',
      source: 'google_calendar',
      notes: '讨论移动端卡片交互与主动简报',
    } as CalendarOccurrence];

    const advisor: HomeAdvisor = {
      state: 'quiet',
      reason: 'no_change',
    };

    const briefing = generateDailyBriefing({
      ownerId: OWNER,
      window: 'morning',
      locale: 'zh',
      timezone: 'Asia/Shanghai',
      now: NOW,
      calendarOccurrences,
      attentionTasks: [{ id: 'task-1', title: '核查离线安装回归测试', detail: '等待验收结果', projectId: 'proj-xopc' }],
      matters: [],
      proactiveItems: [],
      bufferedDigestItems: [],
      advisor,
      focusTopics: ['XOPC 仓库变更'],
    });

    expect(briefing).not.toBeNull();
    expect(briefing?.window).toBe('morning');
    expect(briefing?.sections.map((s) => s.kind)).toEqual(['schedule', 'attention']);
    expect(briefing?.itemCount).toBe(2);
    expect(getLatestDailyBriefing(OWNER, NOW)?.id).toBe(briefing?.id);

    const starters = buildMobileChatStarters({
      locale: 'zh',
      now: NOW,
      latestBriefing: briefing!,
      advisor,
    });
    expect(starters.cards).toHaveLength(1);
    expect(starters.cards[0]).toMatchObject({
      source: 'pulse_digest',
      iconKind: 'digest',
      title: briefing!.headline,
      ctaLabel: '梳理今日优先级',
    });
    expect(starters.cards[0]!.citations.map((c) => c.sourceLabel)).toEqual(['今日关键日程', '需要你拍板或跟进']);
  });
});
