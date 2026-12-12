import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { HomeAdvisor, HomeOpportunity } from '@xopcai/gateway-contract';

import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { buildMobileChatStarters } from '../chat-starters.js';
import {
  dismissPreparedHomeDraft,
  getPreparedDraftForOpportunity,
  isOpportunityEligibleForPrivateDraft,
  listPreparedHomeDrafts,
  preparePrivateDraftForOpportunity,
} from '../draft-preparer.js';

const OWNER = 'local-owner';
const NOW = 1_797_120_000_000;

function makeOpportunity(overrides: Partial<HomeOpportunity> = {}): HomeOpportunity {
  return {
    id: 'opp-draft-1',
    revision: 1,
    kind: 'meeting_prep',
    projectId: 'proj-xopc',
    title: '为下午的架构评审准备议程草稿',
    outcome: '输出 1 页聚焦决策点的会议议程与风险清单',
    rationale: '下午 3 点有架构评审日程，结合近期离线包改造记录可提前备好讨论要点。',
    evidence: [{
      id: 'ev-cal-1',
      sourceType: 'calendar',
      sourceRef: 'evt-1',
      revision: '1',
      observation: '下午 3 点架构评审会',
      observedAt: NOW - 60_000,
      freshUntil: NOW + 7_200_000,
    }],
    confidence: 'high',
    urgency: 'today',
    risk: 'analysis',
    proposedSteps: ['汇总 3 个待拍板架构问题', '列出离线安装测试风险'],
    capabilities: [],
    verification: ['确认所有结论均有项目证据支持'],
    actionPrompt: '基于项目背景准备会议议程，不直接发送给参会人。',
    actions: { canStart: true, canDiscuss: true, degradedStartAvailable: false },
    generatedAt: NOW - 60_000,
    expiresAt: NOW + 7_200_000,
    ...overrides,
  };
}

describe('Draft-First Private Draft Preparer', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-draft-preparer-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('allows high-confidence analysis opportunities and rejects external_write auto-preparation', async () => {
    const safeOpp = makeOpportunity();
    const riskyOpp = makeOpportunity({ id: 'opp-risky', risk: 'external_write' });

    expect(isOpportunityEligibleForPrivateDraft(safeOpp)).toBe(true);
    expect(isOpportunityEligibleForPrivateDraft(riskyOpp)).toBe(false);

    await expect(preparePrivateDraftForOpportunity({
      ownerId: OWNER,
      opportunity: riskyOpp,
      locale: 'zh',
      now: NOW,
    })).rejects.toThrow();

    const draft = await preparePrivateDraftForOpportunity({
      ownerId: OWNER,
      opportunity: safeOpp,
      locale: 'zh',
      now: NOW,
    });

    expect(draft.ctaLabel).toBe('审阅预备草稿');
    expect(draft.draftMarkdown).toContain('私人预备草稿');
    expect(getPreparedDraftForOpportunity(OWNER, safeOpp.id, NOW)?.id).toBe(draft.id);
    expect(listPreparedHomeDrafts(OWNER, NOW)).toHaveLength(1);

    // Projects seamlessly into mobile starter card CTA + embedded prefill draft.
    const advisor: HomeAdvisor = {
      state: 'ready',
      primary: safeOpp,
      alternatives: [],
      placement: 'primary',
      generatedAt: NOW,
      expiresAt: NOW + 7_200_000,
      stale: false,
    };
    const starters = buildMobileChatStarters({
      locale: 'zh',
      now: NOW,
      advisor,
      preparedDrafts: new Map([[safeOpp.id, draft]]),
    });
    expect(starters.cards[0]?.ctaLabel).toBe('审阅预备草稿');
    expect(starters.cards[0]?.prefillPrompt).toContain('私人预备草稿');

    expect(dismissPreparedHomeDraft(OWNER, safeOpp.id)).toBe(true);
    expect(listPreparedHomeDrafts(OWNER, NOW)).toEqual([]);
  });
});
