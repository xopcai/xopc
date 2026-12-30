import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AutomationEventEnvelope } from '../../automations/domain/types.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import {
  createFocusRule,
  deleteFocusRule,
  evaluateFocusRulesForEvent,
  listFocusRules,
  patchFocusRule,
  summarizeFocusRulesForPrompt,
} from '../focus-rules.js';
import { admitSignalAtGate1, claimDueCoalescedSignals } from '../repository.js';

const OWNER = 'local-owner';
const NOW = 1_797_120_000_000;

function makeEvent(overrides: Partial<AutomationEventEnvelope> = {}): AutomationEventEnvelope {
  return {
    id: 'evt-1',
    type: 'connector.gmail.message',
    source: 'composio:gmail',
    schemaVersion: 1,
    occurredAtMs: NOW,
    receivedAtMs: NOW,
    dedupeKey: 'dedupe-1',
    trust: 'connector',
    payload: {
      subject: 'Replit personal project deletion notice',
      sender: 'billing@replit.com',
      summary: 'Your projects will be removed on Jan 10',
    },
    ...overrides,
  };
}

describe('Proactive Focus Rules', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-focus-rules-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('supports CRUD, auto-infers keywords, and enforces mute precedence at Gate 1 with 0 tokens', () => {
    const watchRule = createFocusRule(OWNER, {
      title: '关注 Replit 备份与托管变化',
      instruction: '只要收到 Replit 或 sandbox 相关动态立即评估',
      mode: 'watch',
      scope: 'global',
      keywords: ['replit'],
      sources: ['gmail'],
      enabled: true,
    }, NOW);

    expect(listFocusRules(OWNER)).toHaveLength(1);
    expect(evaluateFocusRulesForEvent(OWNER, makeEvent())).toMatchObject({
      action: 'force_scout',
      matchedRule: { id: watchRule.id },
    });

    // Gate 1 admits and elevates to force_scout.
    const admitted = admitSignalAtGate1(OWNER, makeEvent({ id: 'evt-watch', dedupeKey: 'watch-1' }), NOW);
    expect(admitted.outcome).toBe('buffered');

    // Adding a mute rule for the same topic takes precedence and drops at Gate 1 (0 tokens).
    const muteRule = createFocusRule(OWNER, {
      title: '静默 Replit 账单邮件',
      instruction: '忽略来自 billing@replit.com 的邮件',
      mode: 'mute',
      scope: 'global',
      keywords: ['billing@replit.com'],
      sources: ['gmail'],
      enabled: true,
    }, NOW + 1_000);

    expect(evaluateFocusRulesForEvent(OWNER, makeEvent())).toMatchObject({
      action: 'drop',
      matchedRule: { id: muteRule.id },
    });

    const dropped = admitSignalAtGate1(OWNER, makeEvent({ id: 'evt-muted', dedupeKey: 'muted-1' }), NOW + 2_000);
    expect(dropped.outcome).toBe('dropped_rule');

    const patched = patchFocusRule(OWNER, muteRule.id, { expectedRevision: 1, enabled: false }, NOW + 3_000);
    expect(patched.enabled).toBe(false);
    expect(patched.revision).toBe(2);
    expect(summarizeFocusRulesForPrompt(OWNER)).toEqual([
      '[watch] 关注 Replit 备份与托管变化: 只要收到 Replit 或 sandbox 相关动态立即评估',
    ]);

    expect(deleteFocusRule(OWNER, watchRule.id)).toBe(true);
    expect(listFocusRules(OWNER, { enabledOnly: true })).toEqual([]);
  });

  it('keeps briefing updates out of a force_scout fold for the same entity', () => {
    createFocusRule(OWNER, {
      title: 'Release digest',
      instruction: 'Include daily reports in the briefing',
      mode: 'briefing_topic',
      scope: 'global',
      enabled: true,
      keywords: ['daily report'],
    }, NOW);

    for (const [index, title] of ['Review requested', 'Daily report', 'Daily report update', 'Review updated'].entries()) {
      const event = makeEvent({
        id: `release-${index}`,
        type: 'signal.inbound.release.update',
        source: 'signal-hook:release',
        trust: 'untrusted_webhook',
        payload: {
          title,
          entityKey: 'hook:release:issue:pay-42',
          _hookDefaultRoute: 'force_scout',
          _hookFoldWindowMs: 60_000,
        },
      });
      expect(admitSignalAtGate1(OWNER, event, NOW + index).outcome)
        .toBe(index < 2 ? 'buffered' : 'coalesced');
    }

    const signals = claimDueCoalescedSignals(NOW + 120_000);
    expect(signals).toHaveLength(2);
    expect(signals).toEqual(expect.arrayContaining([
      expect.objectContaining({ routeHint: 'digest_only', eventIds: ['release-1', 'release-2'] }),
      expect.objectContaining({ routeHint: 'force_scout', eventIds: ['release-0', 'release-3'] }),
    ]));
  });
});
