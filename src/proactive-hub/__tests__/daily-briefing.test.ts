import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CalendarOccurrence, HomeAdvisor } from '@xopcai/gateway-contract';

import { buildMobileChatStarters } from '../../home-intelligence/chat-starters.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import {
  buildTaskDeliveryDedupeKey,
  hasDeliveredDedupeKey,
} from '../proactivity/delivery-governor.js';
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

  it('includes morning completed delivery pack section with dedupe registration and evening delegatable section', () => {
    const morning = generateDailyBriefing({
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
      completedDeliveries: [{
        taskId: 'task-overnight-1',
        title: 'Q1 渠道调研简报',
        summary: '已完成 3 个渠道 ROI 对比与缺口梳理，共引用 8 份来源。',
        criteriaPassed: 4,
        criteriaTotal: 4,
        costUsd: '0.68',
        pendingOutboxCount: 2,
        resultVersion: 'run-ov-1',
      }],
    });
    expect(morning?.sections[0]?.kind).toBe('completed');
    expect(morning?.sections[0]?.items[0]?.meta).toContain('4/4 自检通过');
    expect(morning?.sections[0]?.items[0]?.meta).toContain('$0.68');
    expect(morning?.sections[0]?.items[0]?.meta).toContain('2 条待放行');
    expect(hasDeliveredDedupeKey(OWNER, buildTaskDeliveryDedupeKey('task-overnight-1', 'run-ov-1'), NOW)).toBe(true);

    const evening = generateDailyBriefing({
      ownerId: OWNER,
      window: 'evening',
      locale: 'zh',
      timezone: 'Asia/Shanghai',
      now: NOW,
      calendarOccurrences: [],
      attentionTasks: [],
      matters: [],
      proactiveItems: [],
      bufferedDigestItems: [],
      delegatableItems: [{
        id: 'task:t-2',
        title: '竞品 12 月更新对照表',
        detail: '整理 3 家竞品近期发布与定价变化',
        templateId: 'competitor_scan',
      }],
    });
    expect(evening?.sections[0]?.kind).toBe('delegatable');
    expect(evening?.sections[0]?.items[0]?.meta).toBe('competitor_scan');
  });
});
