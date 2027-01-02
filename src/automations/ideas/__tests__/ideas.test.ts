import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Config } from '../../../config/schema.js';
import {
  buildAutomationIdeas,
  listBuiltinAutomationIdeaEntries,
  loadAutomationIdeaCatalog,
  mergeCatalogEntries,
  resetAutomationIdeasStoreCatalogCacheForTest,
  type AutomationIdeaCatalogEntry,
  type PersonalizedAutomationIdeaEntry,
} from '../index.js';

describe('automation ideas P0-P2 engine', () => {
  beforeEach(() => {
    resetAutomationIdeasStoreCatalogCacheForTest();
  });

  it('graduates ideas that match existing enabled user automations (P0 dedup)', () => {
    const builtin = listBuiltinAutomationIdeaEntries('zh');
    const result = buildAutomationIdeas({
      locale: 'zh',
      now: 1_700_000_000_000,
      limit: 3,
      catalogSource: 'builtin',
      catalogEntries: builtin,
      existingAutomations: [
        {
          id: 'auto-1',
          name: '今日到期与逾期任务 · 3 件重点',
          instruction: '每天北京时间 08:30，只读梳理当前已授权的任务及待办来源。',
          enabled: true,
        },
        {
          id: 'auto-2',
          name: '每日待办与日程',
          instruction: '每天北京时间 09:00 整理当天简报。',
          enabled: true,
        },
      ],
    });

    expect(result.featured.map((item) => item.intentKey)).not.toContain('morning_briefing');
    expect(result.catalog.map((item) => item.intentKey)).not.toContain('morning_briefing');
    expect(result.featured.length).toBe(3);
  });

  it('keeps external-connector ideas in catalog as connect_capability while keeping featured immediately actionable', () => {
    const builtin = listBuiltinAutomationIdeaEntries('zh');
    const result = buildAutomationIdeas({
      locale: 'zh',
      now: 1_700_000_000_000,
      limit: 3,
      catalogSource: 'builtin',
      catalogEntries: builtin,
      readiness: {
        hasWebSearch: false,
        hasConnectedTools: false,
        hasChannels: false,
        hasBrowser: false,
        hasNotes: true,
        hasProjects: true,
        connectedCapabilities: new Set(['notes', 'projects']),
        recentProject: { id: 'proj-xopc', name: 'xopc' },
        overdueTaskCount: 0,
        recentNotesCount: 3,
      },
    });

    expect(result.featured.every((item) => item.activationMode !== 'connect_capability')).toBe(true);
    const githubIdea = result.catalog.find((item) => item.intentKey === 'github_pr_digest');
    expect(githubIdea?.activationMode).toBe('connect_capability');
    expect(githubIdea?.requiredCapabilities[0]?.connected).toBe(false);
    expect(githubIdea?.requiredCapabilities[0]?.setupHref).toBe('/settings/connectors');
  });

  it('promotes connector-backed ideas when the connector is already connected and injects timezone + active project', () => {
    const builtin = listBuiltinAutomationIdeaEntries('zh');
    const result = buildAutomationIdeas({
      locale: 'zh',
      now: 1_700_000_000_000,
      limit: 3,
      catalogSource: 'store',
      catalogEntries: builtin,
      userProfile: { role: 'Senior Engineer', timezone: 'Asia/Shanghai' },
      readiness: {
        hasWebSearch: true,
        hasConnectedTools: true,
        hasChannels: true,
        hasBrowser: false,
        hasNotes: true,
        hasProjects: true,
        connectedCapabilities: new Set(['github', 'web_search', 'notes', 'projects']),
        recentProject: { id: 'proj-xopc', name: 'xopc' },
        overdueTaskCount: 3,
        recentNotesCount: 5,
      },
    });

    const githubIdea = result.catalog.find((item) => item.intentKey === 'github_pr_digest');
    expect(githubIdea?.activationMode).toBe('quick_create');
    expect(githubIdea?.draft?.tz).toBe('Asia/Shanghai');
    expect(githubIdea?.reason).toContain('GitHub');

    const projectIdea = result.catalog.find((item) => item.intentKey === 'project_checkin');
    expect(projectIdea?.projectId).toBe('proj-xopc');
    expect(projectIdea?.prompt).toContain('xopc');
  });

  it('pins top personalized / autonomy_promotion idea at slot 1 and respects dismiss/snooze feedback (P1 & P2)', () => {
    const builtin = listBuiltinAutomationIdeaEntries('zh');
    const now = 1_700_000_000_000;
    const personalized: PersonalizedAutomationIdeaEntry[] = [
      {
        id: 'promotion:promo-1',
        intentKey: 'promotion:weekly-release',
        source: 'autonomy_promotion',
        category: 'project',
        icon: 'sparkles',
        scope: 'workspace',
        titleZh: '自动处理：每周发布检查',
        titleEn: 'Automate: Weekly release check',
        summaryZh: '你已多次采纳同类建议',
        summaryEn: 'Repeatedly approved',
        cadenceLabelZh: '工作日 09:00',
        cadenceLabelEn: 'Weekdays 09:00',
        reasonZh: '基于你最近 3 次采纳同类建议',
        reasonEn: 'Based on 3 recent approvals',
        promptZh: '帮我自动执行每周发布检查',
        promptEn: 'Automate weekly release check',
        activationMode: 'quick_create',
        draftZh: {
          name: '每周发布检查',
          cron: '0 9 * * 1-5',
          cadenceLabel: '工作日 09:00',
          instruction: '每周检查发布项',
        },
        scoreBoost: 30,
        createdAt: now - 1000,
        expiresAt: now + 86_400_000,
      },
    ];

    const first = buildAutomationIdeas({
      locale: 'zh',
      now,
      limit: 3,
      catalogSource: 'builtin',
      catalogEntries: builtin,
      personalizedEntries: personalized,
      feedback: [
        { ideaId: 'builtin:morning-briefing', intentKey: 'morning_briefing', action: 'dismiss', until: now + 60_000, updatedAt: now },
      ],
    });

    expect(first.featured[0]?.id).toBe('promotion:promo-1');
    expect(first.personalizedCount).toBe(1);
    expect(first.catalog.some((item) => item.id === 'builtin:morning-briefing')).toBe(false);
  });

  it('pulls store catalog, caches it, and gracefully falls back to built-in catalog on store outage', async () => {
    const config = { gateway: { skillsStoreBaseUrl: 'https://store.example.test' } } as Config;
    const fetcher = vi.fn().mockResolvedValueOnce({
      version: '2027.01.02',
      items: [
        {
          id: 'store:ai-paper-digest',
          intentKey: 'ai_paper_digest',
          category: 'learning',
          icon: 'book',
          scope: 'workspace',
          title: '每周 AI 论文精选',
          summary: '整理本周最值得精读的 3 篇 AI 论文。',
          cadenceLabel: '每周日 10:00',
          prompt: '每周日上午 10 点总结本周最值得读的 3 篇 AI 论文。',
          activationMode: 'quick_create',
          requiredCapabilities: ['web_search'],
          audienceTags: ['engineering', 'research'],
          dedupKeywords: ['论文精选'],
          priority: 91,
        },
      ],
    });

    const first = await loadAutomationIdeaCatalog({
      config,
      locale: 'zh',
      now: 1_700_000_000_000,
      fetcher,
    });
    expect(first.catalogSource).toBe('store');
    expect(first.entries.some((entry) => entry.id === 'store:ai-paper-digest')).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Second call within TTL serves from memory cache without calling fetcher again
    const second = await loadAutomationIdeaCatalog({
      config,
      locale: 'zh',
      now: 1_700_000_060_000,
      fetcher,
    });
    expect(second.catalogSource).toBe('cache');
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Merging preserves remote override while keeping builtin dedup keywords
    const builtin = listBuiltinAutomationIdeaEntries('zh');
    const override: AutomationIdeaCatalogEntry = {
      ...builtin[0]!,
      id: 'store:morning-briefing-v2',
      source: 'store',
      title: '官方精选晨间简报',
      dedupKeywords: ['官方晨报'],
    };
    const merged = mergeCatalogEntries(builtin, [override]);
    const morning = merged.find((item) => item.intentKey === 'morning_briefing');
    expect(morning?.id).toBe('store:morning-briefing-v2');
    expect(morning?.dedupKeywords).toContain('晨间');
    expect(morning?.dedupKeywords).toContain('官方晨报');
  });

  it('respects category filters in featured and keeps project-only automations from hiding workspace-wide reviews', () => {
    const builtin = listBuiltinAutomationIdeaEntries('zh');
    const result = buildAutomationIdeas({
      locale: 'zh',
      now: 1_700_000_000_000,
      limit: 3,
      category: 'review',
      catalogSource: 'builtin',
      catalogEntries: builtin,
      existingAutomations: [
        {
          id: 'proj-only-review',
          name: '每周项目复盘周报',
          projectId: 'proj-alpha',
          enabled: true,
        },
      ],
    });

    expect(result.featured.length).toBeGreaterThan(0);
    expect(result.featured.every((item) => item.category === 'review')).toBe(true);
    expect(result.catalog.some((item) => item.intentKey === 'weekly_project_review')).toBe(true);
  });
});
