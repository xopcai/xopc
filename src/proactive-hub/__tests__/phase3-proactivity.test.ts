import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AutomationEvent } from '../../automations/domain/types.js';
import { buildMobileChatStarters } from '../../home-intelligence/chat-starters.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import {
  listActiveConsumedAttentionKeys,
  recordAttentionConsumption,
} from '../attention-sync.js';
import { EndpointContextSignalProducer } from '../endpoint-signals.js';
import { listFocusRules } from '../focus-rules.js';
import {
  acceptAutonomyPromotion,
  listAutonomyPromotions,
  recordProactiveApprovalForAutonomy,
  recordProactiveRejectionForAutonomy,
  rollbackAutonomyPromotion,
} from '../graduated-autonomy.js';
import { getProactivityObservabilitySnapshot } from '../metrics.js';

const OWNER = 'local-owner';
const NOW = 1_797_150_000_000;

describe('Phase 3 Proactivity: Graduated Autonomy, Cross-Surface Sync, Endpoint Signals & Metrics', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-phase3-proactivity-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('proposes Graduated Autonomy after 3 consecutive safe approvals and supports accept + instant rollback', () => {
    const base = { ownerId: OWNER, kind: 'project_next_step', projectId: 'proj-xopc', title: '每周五起草项目周报', risk: 'analysis' as const, locale: 'zh' as const };
    expect(recordProactiveApprovalForAutonomy({ ...base, now: NOW }).proposal).toBeUndefined();
    expect(recordProactiveApprovalForAutonomy({ ...base, now: NOW + 1_000 }).proposal).toBeUndefined();

    const third = recordProactiveApprovalForAutonomy({ ...base, now: NOW + 2_000 });
    expect(third.proposal).toBeDefined();
    expect(third.proposal?.status).toBe('pending');
    expect(third.proposal?.consecutiveApprovals).toBe(3);

    // Projects into mobile starters while pending.
    const starters = buildMobileChatStarters({
      locale: 'zh',
      now: NOW + 3_000,
      pendingPromotions: listAutonomyPromotions(OWNER, { status: 'pending' }),
    });
    expect(starters.cards).toHaveLength(1);
    expect(starters.cards[0]?.ctaLabel).toBe('确认自动预备规则');

    // Accepting creates an active Focus Rule; rolling back removes it cleanly.
    const accepted = acceptAutonomyPromotion(OWNER, third.proposal!.id, NOW + 4_000);
    expect(accepted.status).toBe('accepted');
    expect(accepted.createdFocusRuleId).toBeTruthy();
    expect(listFocusRules(OWNER, { enabledOnly: true })).toHaveLength(1);

    const rolledBack = rollbackAutonomyPromotion(OWNER, accepted.id, NOW + 5_000);
    expect(rolledBack.status).toBe('rolled_back');
    expect(listFocusRules(OWNER, { enabledOnly: true })).toHaveLength(0);

    // Rejection resets streak and never promotes external_write patterns.
    recordProactiveRejectionForAutonomy({ ownerId: OWNER, kind: 'project_next_step', projectId: 'proj-xopc', title: '每周五起草项目周报', now: NOW + 6_000 });
    expect(recordProactiveApprovalForAutonomy({ ...base, risk: 'external_write', now: NOW + 7_000 }).proposal).toBeUndefined();
  });

  it('suppresses cross-surface consumed & active snoozed items in mobile starters while expiring past snoozes', () => {
    recordAttentionConsumption(OWNER, {
      itemKey: 'opportunity:opp-done',
      surface: 'workbench',
      action: 'done',
    }, NOW);
    recordAttentionConsumption(OWNER, {
      itemKey: 'opportunity:opp-snoozed',
      surface: 'mobile_starter',
      action: 'snoozed',
      untilMs: NOW + 60_000,
    }, NOW);

    const activeAtNow = listActiveConsumedAttentionKeys(OWNER, NOW + 10_000);
    expect(activeAtNow.has('opportunity:opp-done')).toBe(true);
    expect(activeAtNow.has('opportunity:opp-snoozed')).toBe(true);

    const activeAfterSnooze = listActiveConsumedAttentionKeys(OWNER, NOW + 120_000);
    expect(activeAfterSnooze.has('opportunity:opp-done')).toBe(true);
    expect(activeAfterSnooze.has('opportunity:opp-snoozed')).toBe(false);
  });

  it('emits bounded desktop idle-window and deduplicated browser saved-item signals', () => {
    const emitted: AutomationEvent[] = [];
    const producer = new EndpointContextSignalProducer({
      ingestEvent: (event) => emitted.push(event),
      now: () => NOW,
    });

    expect(producer.report({ kind: 'desktop_idle_window', idleSeconds: 60 })).toEqual({ emitted: false, reason: 'below_idle_threshold' });
    expect(producer.report({ kind: 'desktop_idle_window', idleSeconds: 300, activeProjectId: 'proj-xopc' })).toEqual({ emitted: true });
    expect(producer.report({ kind: 'desktop_idle_window', idleSeconds: 400 })).toEqual({ emitted: false, reason: 'cooldown_active' });

    expect(producer.report({
      kind: 'browser_saved_item',
      url: 'https://docs.example.test/kimi-agent',
      title: 'Kimi Hosted Agent API',
      projectId: 'proj-xopc',
    })).toEqual({ emitted: true });
    expect(producer.report({
      kind: 'browser_saved_item',
      url: 'https://docs.example.test/kimi-agent',
      title: 'Kimi Hosted Agent API',
    })).toEqual({ emitted: false, reason: 'duplicate_bookmark' });

    expect(emitted.map((e) => e.type)).toEqual(['endpoint.desktop.idle_window', 'endpoint.browser.saved_item']);
  });

  it('computes proactivity observability metrics snapshot cleanly', () => {
    recordAttentionConsumption(OWNER, { itemKey: 'briefing:1', surface: 'mobile_starter', action: 'consumed' }, NOW);
    const snapshot = getProactivityObservabilitySnapshot(OWNER, { windowDays: 7, now: NOW });
    expect(snapshot.windowDays).toBe(7);
    expect(snapshot.counts.crossSurfaceConsumptions).toBe(1);
    expect(snapshot.rates.autoTightenRecommended).toBe(false);
  });
});
