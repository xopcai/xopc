import { describe, expect, it } from 'vitest';

import type { HomeAdvisor, HomeOpportunity, ProjectOperatingView } from '@xopcai/gateway-contract';

import type { ProactiveItem } from '../../proactive-hub/types.js';
import { buildMobileChatStarters, type WelcomeReadinessSnapshot } from '../chat-starters.js';

const NOW = 1_797_088_000_000;

function makeOpportunity(overrides: Partial<HomeOpportunity> = {}): HomeOpportunity {
  return {
    id: 'opp-1',
    revision: 2,
    kind: 'project_next_step',
    projectId: 'proj-xopc',
    title: 'XOPC 的远程 Agent 执行有了一个新选项',
    outcome: '评估 Kimi 托管 Agent 作为可选云端执行后端的价值',
    rationale: 'Kimi 新推出的托管 Agent 支持持久会话和隔离沙箱，可以结合 XOPC 的 runtime fleet 判断接入价值。',
    evidence: [{
      id: 'ev-1',
      sourceType: 'project',
      sourceRef: 'proj-xopc',
      revision: '1',
      observation: 'XOPC 的 runtime fleet：支持多端执行调度',
      observedAt: NOW - 60_000,
      freshUntil: NOW + 3_600_000,
      href: '/projects/proj-xopc',
    }],
    evidencePresentation: {
      version: 1,
      locale: 'zh',
      groups: [{ summary: 'XOPC runtime fleet 正在评估远程执行后端。', evidenceIds: ['ev-1'] }],
    },
    confidence: 'high',
    urgency: 'today',
    risk: 'analysis',
    proposedSteps: ['对比生命周期与成本'],
    capabilities: [],
    verification: ['输出最小验证方案'],
    ctaLabel: '评估接入方案',
    actionPrompt: '结合官方 API 文档与 XOPC 平台架构，评估 Kimi 作为云端执行后端的价值。保持 Local-first，不修改仓库。',
    actions: { canStart: true, canDiscuss: true, degradedStartAvailable: false },
    generatedAt: NOW - 120_000,
    expiresAt: NOW + 7_200_000,
    ...overrides,
  };
}

function makeProactiveItem(overrides: Partial<ProactiveItem> = {}): ProactiveItem {
  return {
    id: 'item-mail-1',
    ownerId: 'local-owner',
    agentId: 'main',
    coalesceKey: 'gmail:replit',
    sourceEventIds: ['ev-mail-1'],
    tier: 'tier_a_inbox',
    category: 'info',
    title: 'Replit 个人项目保留期限',
    summary: 'Replit 在12月10日的邮件中通知，个人项目最早于1月10日上午8点开始删除。',
    provenance: {
      source: 'composio:gmail',
      eventType: 'connector.gmail.message',
      trust: 'untrusted',
      coalescedCount: 1,
      reason: '检测到即将到期的个人项目删除通知',
      evidenceRefs: ['event:ev-mail-1'],
      score: { actionability: 3, urgency: 2, novelty: 2, preparedness: 2, disruptionPenalty: 0, netScore: 9 },
    },
    preparedPayload: {
      verifiedFacts: ['Replit 邮件通知 1月10日 08:00 起删除个人项目'],
      evidenceRefs: ['event:ev-mail-1'],
      ctaLabel: '比较备份方案',
    },
    state: 'ready',
    idempotencyKey: 'idem-1',
    validUntil: NOW + 86_400_000,
    createdAt: NOW - 300_000,
    updatedAt: NOW - 300_000,
    ...overrides,
  };
}

function makeReadiness(overrides: Partial<WelcomeReadinessSnapshot> = {}): WelcomeReadinessSnapshot {
  return {
    hasWebSearch: false,
    hasConnectedTools: false,
    hasChannels: false,
    hasVoice: false,
    hasBrowser: false,
    hasComputer: false,
    hasCustomSkills: false,
    hasAutomations: false,
    hasNotes: false,
    hasLocalApps: false,
    hasProjects: false,
    agentCount: 1,
    ...overrides,
  };
}

describe('buildMobileChatStarters', () => {
  it('merges proactive signals and advisor opportunities with citations, CTA, and greeting', () => {
    const advisor: HomeAdvisor = {
      state: 'ready',
      primary: makeOpportunity(),
      alternatives: [],
      placement: 'primary',
      generatedAt: NOW - 120_000,
      expiresAt: NOW + 7_200_000,
      stale: false,
    };

    const result = buildMobileChatStarters({
      locale: 'zh',
      now: NOW,
      greeting: { callName: 'Michael', timezone: 'Asia/Shanghai' },
      proactiveItems: [makeProactiveItem()],
      advisor,
      readiness: makeReadiness(),
      projectNameLookup: (id) => (id === 'proj-xopc' ? 'XOPC' : undefined),
    });

    expect(result.greeting.callName).toBe('Michael');
    expect(result.scope.kind).toBe('global');
    expect(result.isColdStart).toBe(false);
    expect(result.cards).toHaveLength(2);
    expect(result.cards[0]).toMatchObject({
      source: 'proactive_inbox',
      iconKind: 'mail',
      ctaLabel: '比较备份方案',
    });
    expect(result.cards[0]!.prefillPrompt).toContain('Replit 个人项目保留期限');
    expect(result.cards[1]).toMatchObject({
      source: 'home_opportunity',
      ctaLabel: '评估接入方案',
      contextBinding: { projectId: 'proj-xopc', projectName: 'XOPC', evidenceCount: 1 },
      backgroundAction: { kind: 'start_opportunity', targetId: 'opp-1', expectedRevision: 2 },
    });
    expect(result.cards[1]!.citations[0]?.anchorText).toBe('XOPC 的 runtime fleet');
  });

  it('falls back to 1-2 readiness cards for new users when no active signals exist', () => {
    const result = buildMobileChatStarters({
      locale: 'zh',
      now: NOW,
      advisor: { state: 'quiet', reason: 'no_change' },
      readiness: makeReadiness(),
    });

    expect(result.isColdStart).toBe(true);
    expect(result.cards).toHaveLength(2);
    expect(result.cards.every((card) => card.source === 'welcome_readiness')).toBe(true);
    expect(result.cards[0]!.citations[0]?.href).toBe('/capabilities/connectors');
    expect(result.cards[1]!.citations[0]?.href).toBe('/settings/capabilities/search');
  });

  it('stays quiet and empty for experienced users when advisor is quiet and no signals exist', () => {
    const result = buildMobileChatStarters({
      locale: 'zh',
      now: NOW,
      advisor: { state: 'quiet', reason: 'no_change' },
      readiness: makeReadiness({
        hasConnectedTools: true,
        hasWebSearch: true,
        hasProjects: true,
        hasNotes: true,
      }),
    });

    expect(result.isColdStart).toBe(false);
    expect(result.cards).toEqual([]);
  });

  it('strictly scopes cards to the requested project without leaking global items or readiness fallback', () => {
    const advisor: HomeAdvisor = {
      state: 'ready',
      primary: makeOpportunity({ id: 'opp-xopc', projectId: 'proj-xopc' }),
      alternatives: [makeOpportunity({ id: 'opp-other', projectId: 'proj-other', title: 'Unrelated project item' })],
      placement: 'primary',
      generatedAt: NOW - 120_000,
      expiresAt: NOW + 7_200_000,
      stale: false,
    };

    const view = {
      project: { id: 'proj-xopc', name: 'XOPC', updatedAt: NOW - 10_000 },
      blockers: [{ title: '离线安装单测失败', detail: '取消默认内置应用打包后离线路径回归失败' }],
      recentResults: [],
      digest: { health: 'attention', recommendedAction: '补充断网安装验证用例' },
      tasks: [],
    } as unknown as ProjectOperatingView;

    const result = buildMobileChatStarters({
      locale: 'zh',
      now: NOW,
      projectId: 'proj-xopc',
      projectName: 'XOPC',
      projectOperatingView: view,
      proactiveItems: [
        makeProactiveItem({ id: 'global-mail' }), // no matchedProjectId
        makeProactiveItem({
          id: 'proj-git',
          title: 'XOPC 应用商店解耦后的离线体验',
          provenance: {
            ...makeProactiveItem().provenance,
            source: 'local:git',
            eventType: 'local.git.repo_state_changed',
            matchedProjectId: 'proj-xopc',
          },
        }),
      ],
      advisor,
      readiness: makeReadiness(),
      projectNameLookup: (id) => (id === 'proj-xopc' ? 'XOPC' : undefined),
    });

    expect(result.scope).toEqual({ kind: 'project', projectId: 'proj-xopc', projectName: 'XOPC' });
    expect(result.isColdStart).toBe(false);
    expect(result.cards.some((c) => c.id.includes('global-mail'))).toBe(false);
    expect(result.cards.some((c) => c.id.includes('opp-other'))).toBe(false);
    expect(result.cards.some((c) => c.source === 'welcome_readiness')).toBe(false);
    expect(result.cards.map((c) => c.source)).toEqual([
      'project_context',
      'project_context',
      'proactive_inbox',
      'home_opportunity',
    ]);
    expect(result.cards.every((c) => c.contextBinding?.projectId === 'proj-xopc')).toBe(true);
  });

  it('returns empty cards in project scope when project has no relevant signals (never leaks cold-start)', () => {
    const result = buildMobileChatStarters({
      locale: 'en',
      now: NOW,
      projectId: 'proj-empty',
      projectName: 'Quiet Project',
      proactiveItems: [makeProactiveItem()],
      advisor: { state: 'quiet', reason: 'no_change' },
      readiness: makeReadiness(),
    });

    expect(result.scope).toEqual({ kind: 'project', projectId: 'proj-empty', projectName: 'Quiet Project' });
    expect(result.isColdStart).toBe(false);
    expect(result.cards).toEqual([]);
  });
});
