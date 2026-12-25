import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { computeProactiveDisruptionPenalty } from '../attention-governor.js';
import {
  isBackgroundWriteToolAllowed,
  resolveTwoStateLifecycle,
  shouldBlockSameItemHandover,
  shouldSuppressSameTurnAnnouncement,
} from '../delegation-boundary.js';
import {
  getSourceNegativeRate,
  recordNegativeSourceSignal,
  recordStructuredProactiveFeedback,
  settleDeliveredProactivePushes,
  summarizeLearnedPreferencesForPrompt,
} from '../feedback-settlement.js';
import { listFocusRules } from '../focus-rules.js';
import { saveProactiveItem } from '../repository.js';

describe('ProactiveHub P2 delegation boundary & feedback settlement', () => {
  let stateDir: string;
  const ownerId = 'owner-p2';

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-p2-'));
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

  it('enforces Act-first-speak-once, same-item handover loop guard, and background write gate', () => {
    expect(shouldSuppressSameTurnAnnouncement({ spawnedBackgroundWork: true, delegated: false })).toBe(true);
    expect(shouldSuppressSameTurnAnnouncement({ spawnedBackgroundWork: true, delegated: true })).toBe(false);
    expect(shouldSuppressSameTurnAnnouncement({ spawnedBackgroundWork: false, delegated: false })).toBe(false);

    expect(shouldBlockSameItemHandover('thread-1', 'thread-1')).toBe(true);
    expect(shouldBlockSameItemHandover('thread-1', 'thread-2')).toBe(false);

    expect(isBackgroundWriteToolAllowed('send_email', true)).toBe(false);
    expect(isBackgroundWriteToolAllowed('github_comment', true)).toBe(false);
    expect(isBackgroundWriteToolAllowed('read_file', true)).toBe(true);
    expect(isBackgroundWriteToolAllowed('send_email', false)).toBe(true);

    expect(resolveTwoStateLifecycle('active')).toBe('active');
    expect(resolveTwoStateLifecycle('paused')).toBe('active');
    expect(resolveTwoStateLifecycle('completed')).toBe('ended');
    expect(resolveTwoStateLifecycle('expired')).toBe('ended');
  });

  it('settles 24h+ delivered pushes into click / negative / ignore without auto-muting ignores', () => {
    const now = 1_770_000_000_000;
    const oldTs = now - 30 * 3_600_000;

    saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey: 'k-click',
      sourceEventIds: ['e1'],
      tier: 'tier_a_inbox',
      category: 'blocker',
      title: 'Acted item',
      summary: 'Done',
      provenance: {
        source: 'connector:github',
        eventType: 'connector.github.review_requested',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'test',
        evidenceRefs: [],
        score: { actionability: 2, urgency: 2, novelty: 1, preparedness: 1, disruptionPenalty: 0, netScore: 6 },
      },
      state: 'acted',
      idempotencyKey: 'settle-click',
      validUntil: oldTs + 86_400_000,
      now: oldTs,
    });
    saveProactiveItem({
      ownerId,
      agentId: 'main',
      coalesceKey: 'k-ignore',
      sourceEventIds: ['e2'],
      tier: 'tier_a_inbox',
      category: 'info',
      title: 'Ignored item',
      summary: 'No reply',
      provenance: {
        source: 'connector:gmail',
        eventType: 'connector.gmail.message_received',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'test',
        evidenceRefs: [],
        score: { actionability: 1, urgency: 1, novelty: 1, preparedness: 1, disruptionPenalty: 0, netScore: 4 },
      },
      state: 'delivered',
      idempotencyKey: 'settle-ignore',
      validUntil: oldTs + 86_400_000,
      now: oldTs,
    });

    const settled = settleDeliveredProactivePushes(ownerId, now);
    expect(settled).toHaveLength(2);
    expect(settled.find(r => r.source === 'connector:github')?.outcome).toBe('click');
    expect(settled.find(r => r.source === 'connector:gmail')?.outcome).toBe('ignore');

    // Second sweep is idempotent
    expect(settleDeliveredProactivePushes(ownerId, now)).toHaveLength(0);
    // Ignores never create mute rules
    expect(listFocusRules(ownerId, { mode: 'mute' })).toHaveLength(0);
  });

  it('auto-mutes a source after 3 distinct negative signals within 14 days while exempting task_result', () => {
    const now = 1_770_000_000_000;
    const exempt = recordNegativeSourceSignal(ownerId, 'task_result', 'done', 'r1', now);
    expect(exempt).toEqual({ count: 0, autoDisabled: false });

    expect(recordNegativeSourceSignal(ownerId, 'connector:news', 'daily', 'n1', now).autoDisabled).toBe(false);
    expect(recordNegativeSourceSignal(ownerId, 'connector:news', 'daily', 'n2', now + 1000).autoDisabled).toBe(false);
    const third = recordNegativeSourceSignal(ownerId, 'connector:news', 'daily', 'n3', now + 2000);
    expect(third.count).toBe(3);
    expect(third.autoDisabled).toBe(true);

    const muteRules = listFocusRules(ownerId, { enabledOnly: true, mode: 'mute' });
    expect(muteRules.some(r => r.sources.includes('connector:news') && r.title.startsWith('Auto-muted:'))).toBe(true);
  });

  it('tracks 3-axis feedback with evidence floor N=3, omits accuracy=unsure, and adjusts VoI penalty', () => {
    const now = 1_770_000_000_000;
    recordStructuredProactiveFeedback(ownerId, {
      itemId: 'i1',
      source: 'connector:slack',
      eventType: 'connector.slack.mention',
      helpfulness: 'no',
      accuracy: 'unsure',
      timing: 'bad',
      note: 'Too noisy during focus time',
    }, now);
    // Below floor (n=1): still observing, not surfaced in prompt
    expect(summarizeLearnedPreferencesForPrompt(ownerId, 'connector:slack')).toHaveLength(0);

    recordStructuredProactiveFeedback(ownerId, {
      itemId: 'i2',
      source: 'connector:slack',
      eventType: 'connector.slack.mention',
      helpfulness: 'partial',
      accuracy: 'yes',
      timing: 'bad',
    }, now + 1000);
    const third = recordStructuredProactiveFeedback(ownerId, {
      itemId: 'i3',
      source: 'connector:slack',
      eventType: 'connector.slack.mention',
      helpfulness: 'no',
      accuracy: 'no',
      timing: 'bad',
    }, now + 2000);

    expect(third.preference.status).toBe('established');
    expect(third.preference.accuracyYes).toBe(1);
    expect(third.preference.accuracyNo).toBe(1);
    expect(third.autoDisabled).toBe(true);

    const lines = summarizeLearnedPreferencesForPrompt(ownerId, 'connector:slack');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('connector:slack::connector.slack.mention');

    const stats = getSourceNegativeRate(ownerId, 'connector:slack', 'connector.slack.mention');
    expect(stats.sampleCount).toBeGreaterThanOrEqual(3);
    expect(stats.negativeRate).toBeGreaterThanOrEqual(0.3);

    const basePenalty = computeProactiveDisruptionPenalty({
      quietHours: false,
      conversationBusy: false,
      followUpOnlyMode: false,
      usedDailyMessages: 0,
      dailyMessageLimit: 3,
    });
    const tightenedPenalty = computeProactiveDisruptionPenalty({
      quietHours: false,
      conversationBusy: false,
      followUpOnlyMode: false,
      usedDailyMessages: 0,
      dailyMessageLimit: 3,
      sourceNegativeRate: stats.negativeRate,
      sourceSampleCount: stats.sampleCount,
      autoTightenActive: true,
    });
    expect(tightenedPenalty).toBe(basePenalty + 4);
  });
});
