import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { assistantAgentId, assistantConversationId, getAssistant } from '../../assistant/repository.js';
import { ConfigSchema } from '../../config/schema.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { setSessionConfig } from '../../storage/sqlite/config-repository.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import {
  evaluateScheduledProactiveGate,
  proactiveDeliveryGovernor,
  stopProactiveSubject,
} from '../proactivity/delivery-governor.js';
import { getProactivitySettings, patchProactivitySettings } from '../proactivity/repository.js';
import { saveProactiveItem } from '../repository.js';
import {
  RepeatedOutputError,
  runWithBoundedLoopRecovery,
  VerbatimLoopDetector,
} from '../stream-loop-guard.js';
import {
  clampProactiveItemValidUntil,
  detectSleepWakeGap,
  EXPLORATION_MAX_LIFETIME_MS,
  formatLocalPromptTime,
  isScheduledTickTooLate,
  resolveSafeIanaTimezone,
} from '../time-guards.js';
import { ProactiveHubService } from '../triage-service.js';

describe('ProactiveHub P1 guards & pre-delivery re-check', () => {
  let stateDir: string;
  const ownerId = 'local-owner';
  const config = ConfigSchema.parse({});

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-p1-guards-'));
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

  it('detects verbatim repetition loops early while ignoring punctuation/whitespace', () => {
    const detector = new VerbatimLoopDetector();
    // Punctuation-only stream should not trip
    expect(detector.push('... --- \n '.repeat(400))).toBeNull();

    const unit = 'The quick brown fox jumps over the lazy dog 12345. ';
    let hit = null;
    for (let i = 0; i < 80; i += 1) {
      hit = detector.push(unit);
      if (hit) break;
    }
    expect(hit).not.toBeNull();
    expect(hit!.periodChars).toBe(unit.length);
    expect(hit!.repeats).toBeGreaterThanOrEqual(6);
  });

  it('bounds RecoverFinalize to a single recovery attempt on RepeatedOutputError', async () => {
    const recover = vi.fn(async () => '{"route":"drop"}');
    const ok = await runWithBoundedLoopRecovery(
      async () => {
        throw new RepeatedOutputError({ periodChars: 40, repeats: 60, accumulatedChars: 2400 });
      },
      recover,
    );
    expect(ok).toBe('{"route":"drop"}');
    expect(recover).toHaveBeenCalledTimes(1);

    await expect(
      runWithBoundedLoopRecovery(
        async () => {
          throw new RepeatedOutputError({ periodChars: 40, repeats: 60, accumulatedChars: 2400 });
        },
        async () => {
          throw new RepeatedOutputError({ periodChars: 40, repeats: 60, accumulatedChars: 2400 });
        },
      ),
    ).rejects.toThrow(RepeatedOutputError);
  });

  it('formats local IANA prompt time and rejects Etc/* timezones', () => {
    const ts = Date.UTC(2026, 11, 25, 9, 30, 0);
    expect(formatLocalPromptTime(ts, 'Asia/Shanghai')).toBe('2026-12-25 17:30:00 (Asia/Shanghai)');
    expect(resolveSafeIanaTimezone('Etc/GMT-8')).not.toBe('Etc/GMT-8');
  });

  it('skips late scheduled ticks beyond 5m tolerance and clamps exploration lifetime to 24h', () => {
    const now = 1_770_000_000_000;
    expect(isScheduledTickTooLate(now - 2 * 60_000, now)).toBe(false);
    expect(isScheduledTickTooLate(now - 10 * 60_000, now)).toBe(true);
    expect(detectSleepWakeGap(undefined, now)).toBe(false);
    expect(detectSleepWakeGap(now - 2 * 60_000, now)).toBe(false);
    expect(detectSleepWakeGap(now - 10 * 60_000, now)).toBe(true);
    expect(detectSleepWakeGap(now - 10 * 60_000, now, 0)).toBe(false);

    const clampedInfo = clampProactiveItemValidUntil('info', now + 72 * 3_600_000, now);
    expect(clampedInfo).toBe(now + EXPLORATION_MAX_LIFETIME_MS);

    const blocker = clampProactiveItemValidUntil('blocker', now + 48 * 3_600_000, now);
    expect(blocker).toBe(now + 48 * 3_600_000);
  });

  it('enforces scheduled proactive gate priority across sleep-wake, subject-stop, mode-off, and quiet hours', () => {
    const daytime = Date.parse('2026-11-23T10:00:00+08:00');
    const quietTime = Date.parse('2026-11-23T23:30:00+08:00');
    patchProactivitySettings(ownerId, {
      ...getProactivitySettings(ownerId),
      mode: 'balanced',
      timezone: 'Asia/Shanghai',
      quietStart: 22,
      quietEnd: 8,
    });

    expect(evaluateScheduledProactiveGate({
      ownerId,
      now: daytime,
      delegated: true,
      wokeFromSleep: true,
      scheduledForMs: daytime - 10 * 60_000,
    })).toEqual({ allowed: false, reason: 'late_arrival_skip' });

    stopProactiveSubject(ownerId, 'task:t-1', 'user_stopped', daytime);
    expect(evaluateScheduledProactiveGate({
      ownerId,
      now: daytime,
      delegated: true,
      subjectKey: 'task:t-1',
    })).toEqual({ allowed: false, reason: 'subject_stopped' });

    expect(evaluateScheduledProactiveGate({
      ownerId,
      now: quietTime,
      delegated: true,
      respectQuietHours: true,
    })).toEqual({ allowed: false, reason: 'quiet_hours' });

    expect(evaluateScheduledProactiveGate({
      ownerId,
      now: quietTime,
      delegated: true,
      respectQuietHours: false,
    })).toEqual({ allowed: true });

    patchProactivitySettings(ownerId, {
      ...getProactivitySettings(ownerId),
      mode: 'off',
    });
    expect(evaluateScheduledProactiveGate({
      ownerId,
      now: daytime,
      delegated: false,
    })).toEqual({ allowed: false, reason: 'mode_off' });
  });

  it('marks Tier-S item stale during pre-delivery live re-check without escalating to chat', async () => {
    const now = Date.parse('2026-11-23T10:00:00+08:00');
    const conversationId = assistantConversationId(ownerId);
    patchProactivitySettings(ownerId, {
      ...getProactivitySettings(ownerId),
      mode: 'balanced',
      timezone: 'Asia/Shanghai',
      quietStart: 22,
      quietEnd: 8,
      dailyMessages: 3,
      dailyModelCalls: 50,
    });
    const catalog = new AgentCatalogRepository();
    catalog.ensureInitialized();
    catalog.create({ id: assistantAgentId(ownerId), enabled: true, profile: { name: 'Ada' } }, { ready: true });
    createConversation({ agentId: assistantAgentId(ownerId), sourceChannel: 'webchat', customData: { assistant: true } }, '', conversationId);
    setSessionConfig(conversationId, { fixedModel: true }, stateDir);
    appendTranscriptEntry(conversationId, { role: 'user', content: 'hi', timestamp: now - 60 * 60_000 });
    appendTranscriptEntry(conversationId, { role: 'assistant', content: 'hello', timestamp: now - 59 * 60_000 });

    const item = saveProactiveItem({
      ownerId,
      agentId: assistantAgentId(ownerId),
      coalesceKey: 'connector:github:pr:321',
      sourceEventIds: ['ev-pr-321'],
      tier: 'tier_s_chat',
      category: 'blocker',
      title: 'PR #321 CI failed',
      summary: 'Tests failed on main branch',
      provenance: {
        source: 'connector:github',
        eventType: 'connector.github.ci_failed',
        trust: 'connector',
        coalescedCount: 1,
        reason: 'CI failure',
        evidenceRefs: ['event:ev-pr-321'],
        score: { actionability: 3, urgency: 3, novelty: 2, preparedness: 1, disruptionPenalty: 0, netScore: 9 },
      },
      state: 'ready',
      idempotencyKey: 'item-recheck-321',
      validUntil: now + 86_400_000,
      now,
    });

    const onEscalated = vi.fn();
    const hub = new ProactiveHubService({
      ownerId,
      getConfig: () => config,
      now: () => now,
      isConversationAvailable: () => true,
      onConversationEscalated: onEscalated,
      recheckItemBeforeDelivery: () => false,
    });

    expect(getAssistant(ownerId)?.state).toBe('ready');
    const preflight = proactiveDeliveryGovernor.check({
      ownerId,
      conversationId,
      authority: 'inferred',
      config,
      isAvailable: () => true,
      now,
      stopped: false,
    });
    expect(preflight.allowed, `preflight blocked: ${preflight.reason}`).toBe(true);

    hub.start();
    await hub.drain();
    expect(onEscalated).not.toHaveBeenCalled();

    const db = getSqliteDatabase();
    const row = db.prepare('SELECT state FROM proactive_items WHERE id = ?').get(item.id) as { state: string } | undefined;
    expect(row?.state).toBe('stale');
  });
});
