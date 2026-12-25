import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { collectSignalReadOnlyContext } from '../context-probe.js';
import { listFocusRules } from '../focus-rules.js';
import { getProactivityObservabilitySnapshot } from '../metrics.js';
import { reconcileProactivityAutomation } from '../proactivity/automation.js';
import {
  admitSignalAtGate1,
  claimDueCoalescedSignals,
  listProactiveInboxItems,
  listProactiveSubscriptions,
  saveProactiveItem,
  wakeDueSnoozedProactiveItems,
} from '../repository.js';
import { ProactiveHubService } from '../triage-service.js';
import type { CoalescedSignal } from '../types.js';

describe('ProactiveHub P0 fixes', () => {
  let stateDir: string;
  const ownerId = 'owner-p0';

  const config = ConfigSchema.parse({});

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-p0-fixes-'));
    process.env.XOPC_STATE_DIR = stateDir;
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase();
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    delete process.env.XOPC_STATE_DIR;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('persists a mute Focus Rule on mute_rule(drop) so Gate 1 drops future matching events', async () => {
    let now = 1_770_000_000_000;
    const hub = new ProactiveHubService({
      getConfig: () => config,
      now: () => now,
      isConversationAvailable: () => true,
    });
    const item = saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey: 'connector:gmail:thread:t1',
      sourceEventIds: ['ev-1'],
      tier: 'tier_a_inbox',
      category: 'info',
      title: 'Weekly marketing newsletter',
      summary: 'Promo digest',
      provenance: {
        source: 'connector:gmail',
        eventType: 'connector.gmail.message_received',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'test',
        evidenceRefs: [],
        score: { actionability: 1, urgency: 1, novelty: 1, preparedness: 1, disruptionPenalty: 0, netScore: 4 },
      },
      state: 'ready',
      idempotencyKey: 'item-mute-drop',
      validUntil: now + 86_400_000,
      now,
    });

    await hub.resolveItem(item.id, {
      action: 'mute_rule',
      mode: 'drop',
      senderOrSubjectFilter: 'marketing',
      idempotencyKey: 'mute-drop-1',
    }, ownerId);

    const muteRules = listFocusRules(ownerId, { enabledOnly: true, mode: 'mute' });
    expect(muteRules.length).toBe(1);
    expect(muteRules[0]?.keywords).toContain('marketing');

    const admitted = admitSignalAtGate1(ownerId, {
      id: 'ev-2',
      type: 'connector.gmail.message_received',
      source: 'connector:gmail',
      schemaVersion: 1,
      occurredAtMs: now + 1000,
      ingestedAtMs: now + 1000,
      correlationId: 'c2',
      rootEventId: 'ev-2',
      chainDepth: 0,
      trust: 'connector',
      payload: { subject: 'Special marketing offer', from: 'promo@example.com' },
    }, now + 1000);
    expect(admitted.outcome).toBe('dropped_rule');
  });

  it('persists a digest_only subscription on mute_rule(digest_only) matching payload fields', async () => {
    const now = 1_770_000_000_000;
    const hub = new ProactiveHubService({
      getConfig: () => config,
      now: () => now,
      isConversationAvailable: () => true,
    });
    const item = saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey: 'connector:github:pr:42',
      sourceEventIds: ['ev-gh-1'],
      tier: 'tier_a_inbox',
      category: 'info',
      title: 'Dependabot bump',
      summary: 'Dependency update',
      provenance: {
        source: 'connector:github',
        eventType: 'connector.github.pr_opened',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'test',
        evidenceRefs: [],
        score: { actionability: 1, urgency: 1, novelty: 1, preparedness: 1, disruptionPenalty: 0, netScore: 4 },
      },
      state: 'ready',
      idempotencyKey: 'item-mute-digest',
      validUntil: now + 86_400_000,
      now,
    });

    await hub.resolveItem(item.id, {
      action: 'mute_rule',
      mode: 'digest_only',
      senderOrSubjectFilter: 'release-notes',
      idempotencyKey: 'mute-digest-1',
    }, ownerId);

    const subs = listProactiveSubscriptions(ownerId);
    expect(subs.some(s => s.authority === 'user_explicit' && s.defaultRoute === 'digest_only')).toBe(true);

    const admitted = admitSignalAtGate1(ownerId, {
      id: 'ev-gh-2',
      type: 'connector.github.pr_opened',
      source: 'connector:github',
      schemaVersion: 1,
      occurredAtMs: now + 1000,
      ingestedAtMs: now + 1000,
      correlationId: 'gh-2',
      rootEventId: 'ev-gh-2',
      chainDepth: 0,
      trust: 'connector',
      payload: { title: 'Update release-notes for v2', author: 'alice' },
    }, now + 1000);
    expect(admitted.outcome).toBe('buffered');
    const claimed = claimDueCoalescedSignals(now + 300_000, 10, undefined, { ownerId });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.routeHint).toBe('digest_only');
  });

  it('wakes snoozed items back to ready when snoozeUntil arrives without expiring them', async () => {
    let now = 1_770_000_000_000;
    const hub = new ProactiveHubService({
      getConfig: () => config,
      now: () => now,
      isConversationAvailable: () => true,
    });
    const item = saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey: 'connector:github:pr:99',
      sourceEventIds: ['ev-sn-1'],
      tier: 'tier_a_inbox',
      category: 'blocker',
      title: 'Review PR #99',
      summary: 'CI passed, waiting review',
      provenance: {
        source: 'connector:github',
        eventType: 'connector.github.review_requested',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'test',
        evidenceRefs: [],
        score: { actionability: 2, urgency: 2, novelty: 2, preparedness: 1, disruptionPenalty: 0, netScore: 7 },
      },
      state: 'ready',
      idempotencyKey: 'item-snooze',
      validUntil: now + 3_600_000,
      now,
    });

    const snoozeUntil = now + 2 * 3_600_000;
    const snoozed = await hub.resolveItem(item.id, {
      action: 'snooze',
      untilMs: snoozeUntil,
      idempotencyKey: 'snooze-1',
    }, ownerId);
    expect(snoozed.state).toBe('snoozed');
    expect(snoozed.humanResolution?.snoozeUntil).toBe(snoozeUntil);
    expect(listProactiveInboxItems(ownerId, { now: now + 3_600_000 })).toHaveLength(0);

    // Advance past snoozeUntil: should wake up into ready instead of expiring
    now = snoozeUntil + 1_000;
    const woken = wakeDueSnoozedProactiveItems(ownerId, now);
    expect(woken).toBe(1);
    const active = listProactiveInboxItems(ownerId, { now });
    expect(active).toHaveLength(1);
    expect(active[0]?.id).toBe(item.id);
    expect(active[0]?.state).toBe('ready');
    expect(active[0]?.humanResolution).toBeUndefined();
  });

  it('finds prior_alert by top-level coalesce_key in context-probe', () => {
    const now = 1_770_000_000_000;
    const coalesceKey = 'connector:github:pr:777';
    saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey,
      sourceEventIds: ['ev-prior-1'],
      tier: 'tier_a_inbox',
      category: 'blocker',
      title: 'PR #777 CI failed',
      summary: 'Unit test timeout',
      provenance: {
        source: 'connector:github',
        eventType: 'connector.github.ci_failed',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'test',
        evidenceRefs: [],
        score: { actionability: 2, urgency: 2, novelty: 2, preparedness: 1, disruptionPenalty: 0, netScore: 7 },
      },
      state: 'delivered',
      idempotencyKey: 'item-prior-1',
      validUntil: now + 86_400_000,
      now,
    });

    const signal: CoalescedSignal = {
      ownerId,
      coalesceKey,
      source: 'connector:github',
      eventType: 'connector.github.ci_failed',
      trust: 'connector',
      latestEventId: 'ev-prior-2',
      eventIds: ['ev-prior-2'],
      eventCount: 1,
      payload: { title: 'PR #777 CI failed again' },
      contentFingerprint: 'fp-2',
      routeHint: 'triage',
      windowStartedAt: now,
      flushAfter: now,
      status: 'processing',
      leaseUntil: now + 60_000,
      updatedAt: now,
    };

    const ctx = collectSignalReadOnlyContext({ ownerId, signal, config: config });
    expect(ctx.some(item => item.ref.startsWith('prior_alert:'))).toBe(true);
  });

  it('reconciles both system-proactivity and system-proactive-pulse schedules', async () => {
    const created: Array<{ id: string; capability: string }> = [];
    const fakeService = {
      get: async () => undefined,
      create: async (def: { id: string; action: { capability: string } }) => {
        created.push({ id: def.id, capability: def.action.capability });
      },
      update: async () => undefined,
    };
    await reconcileProactivityAutomation(fakeService as never);
    expect(created).toEqual([
      { id: 'system-proactivity', capability: 'proactivity.tick' },
      { id: 'system-proactive-pulse', capability: 'proactive.pulse.flush' },
    ]);
  });

  it('filters metrics by windowDays and counts pulse digests in briefingsGenerated', () => {
    const now = 1_770_000_000_000;
    const oldTs = now - 20 * 86_400_000;
    saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey: 'pulse:old',
      sourceEventIds: ['e-old'],
      tier: 'tier_a_inbox',
      category: 'pulse_digest',
      title: 'Old digest',
      summary: 'Old',
      provenance: {
        source: 'temporal:pulse',
        eventType: 'temporal.pulse.window',
        trust: 'system',
        coalescedCount: 1,
        reason: 'test',
        evidenceRefs: [],
        score: { actionability: 1, urgency: 1, novelty: 1, preparedness: 1, disruptionPenalty: 0, netScore: 4 },
      },
      state: 'acted',
      idempotencyKey: 'digest-old',
      validUntil: oldTs + 86_400_000,
      now: oldTs,
    });
    saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey: 'pulse:new',
      sourceEventIds: ['e-new'],
      tier: 'tier_a_inbox',
      category: 'pulse_digest',
      title: 'New digest',
      summary: 'New',
      provenance: {
        source: 'temporal:pulse',
        eventType: 'temporal.pulse.window',
        trust: 'system',
        coalescedCount: 1,
        reason: 'test',
        evidenceRefs: [],
        score: { actionability: 1, urgency: 1, novelty: 1, preparedness: 1, disruptionPenalty: 0, netScore: 4 },
      },
      state: 'acted',
      idempotencyKey: 'digest-new',
      validUntil: now + 86_400_000,
      now,
    });

    const snap7 = getProactivityObservabilitySnapshot(ownerId, { windowDays: 7, now });
    expect(snap7.hub.actedCount).toBe(1);
    expect(snap7.counts.briefingsGenerated).toBe(1);

    const snap30 = getProactivityObservabilitySnapshot(ownerId, { windowDays: 30, now });
    expect(snap30.hub.actedCount).toBe(2);
    expect(snap30.counts.briefingsGenerated).toBe(2);
  });
});
