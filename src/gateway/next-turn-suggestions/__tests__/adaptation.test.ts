import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../config/schema.js';
import {
  appendTranscriptEntry,
  claimNextSessionInput,
  closeXopcDatabase,
  ensureSessionRecord,
  finishSessionInputRun,
  getCurrentTranscriptId,
  insertSessionInput,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';
import { deleteSessionRecord } from '../../../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import {
  recordNextTurnSuggestionFeedback,
  saveNextTurnSuggestion,
  SUGGESTION_DISPLAY_MS,
} from '../../../storage/sqlite/next-turn-suggestion-repository.js';
import { canUseAssertion, deleteUserAssertion, listUserAssertions, reconcileAssertion } from '../../../user-model/index.js';
import { inferStyleFromPrompt, isCjkDominant, parseSuggestionCandidates } from '../generator.js';
import { recordSuggestionOutcomeFromFollowUp } from '../outcomes-repository.js';
import { decayFactor, readAgentSuggestionPriors, recordPriorSignal } from '../priors-repository.js';
import { rankSuggestionCandidates, type SuggestionCandidate } from '../ranker.js';
import { NextTurnSuggestionService } from '../service.js';
import { readSuggestionSnapshot } from '../snapshot.js';
import { synthesizeNextTurnTendencies, TENDENCY_SLOTS } from '../tendency-learner.js';

describe('next turn suggestion adaptation (M1 + M2 + M3)', () => {
  let dir: string;
  const origin = { type: 'endpoint' as const, endpointId: 'browser' };

  function seedCompletedTurn(
    conversationId: string,
    userText: string,
    assistantText: string,
    options: { agentId?: string; peerKind?: 'direct' | 'group' } = {},
  ) {
    const agentId = options.agentId ?? 'main';
    const peerKind = options.peerKind ?? 'direct';
    ensureSessionRecord(conversationId, '', {
      agentId,
      sessionType: 'chat',
      sourceChannel: 'webchat',
      sourceChatId: peerKind === 'direct' ? 'owner' : 'team',
      routing: {
        agentId,
        source: 'webchat',
        accountId: 'default',
        peerKind,
        peerId: peerKind === 'direct' ? 'owner' : 'team',
      },
    });
    const runId = randomUUID();
    insertSessionInput({
      conversationId,
      id: randomUUID(),
      clientMessageId: randomUUID(),
      expectedTranscriptId: getCurrentTranscriptId(conversationId)!,
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: userText,
      origin,
    });
    claimNextSessionInput(conversationId, runId);
    appendTranscriptEntry(conversationId, { role: 'user', content: userText, timestamp: Date.now() });
    appendTranscriptEntry(conversationId, { role: 'assistant', content: [{ type: 'text', text: assistantText }] } as never);
    finishSessionInputRun(conversationId, runId, 'completed');
    return runId;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-next-turn-adapt-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('parses multi-candidate JSON, deduplicates intents, and keeps legacy prompt fallback', () => {
    const parsed = parseSuggestionCandidates(JSON.stringify({
      candidates: [
        { prompt: '这个方案有哪些边界风险？', intent: 'challenge', kind: 'question', style: 'direct' },
        { prompt: '帮我列出风险', intent: 'challenge', kind: 'action', style: 'terse' },
        { prompt: '先把第一阶段拆成任务', intent: 'plan', kind: 'action', style: 'direct' },
        { prompt: '好的', intent: 'deepen', kind: 'expression', style: 'terse' },
      ],
    }));
    expect(parsed).toEqual([
      { prompt: '这个方案有哪些边界风险？', intent: 'challenge', kind: 'question', style: 'direct' },
      { prompt: '先把第一阶段拆成任务', intent: 'plan', kind: 'action', style: 'direct' },
    ]);

    expect(parseSuggestionCandidates(JSON.stringify({ prompt: '展开讲讲' }))).toEqual([
      { prompt: '展开讲讲', intent: 'deepen', kind: 'action', style: 'terse' },
    ]);
  });

  it('enforces hard guards for no-execute constraints, repair state, and recent duplicates', () => {
    const conversationId = randomUUID();
    seedCompletedTurn(conversationId, '先分析架构，不要改代码', '这是架构分析结论。');
    const snapshot = readSuggestionSnapshot(conversationId)!;
    const priors = readAgentSuggestionPriors('main', 'zh');
    const candidates: SuggestionCandidate[] = [
      { prompt: '直接按这个方案改代码', intent: 'execute', kind: 'action', style: 'direct' },
      { prompt: '这个架构最大的瓶颈在哪？', intent: 'challenge', kind: 'question', style: 'direct' },
    ];
    const decision = rankSuggestionCandidates({
      candidates,
      snapshot,
      priors,
      snapshotKey: 'stable-key-1',
      enableExploration: false,
    });
    expect(decision.selected?.intent).toBe('challenge');
    expect(decision.filtered).toEqual([
      { prompt: '直接按这个方案改代码', intent: 'execute', reason: 'constraint_no_execute' },
    ]);

    const repairConv = randomUUID();
    seedCompletedTurn(repairConv, '你没理解我，别给我建议', '抱歉，我重新听你说。');
    const repairSnap = readSuggestionSnapshot(repairConv)!;
    expect(repairSnap.interactionState.repairStatus).toBe('needed');
    const repairDecision = rankSuggestionCandidates({
      candidates: [
        { prompt: '帮我立刻修好它', intent: 'execute', kind: 'action', style: 'terse' },
        { prompt: '我真正卡住的地方其实是……', intent: 'express', kind: 'expression', style: 'conversational' },
      ],
      snapshot: repairSnap,
      priors,
      snapshotKey: 'stable-key-repair',
      enableExploration: false,
    });
    expect(repairDecision.selected?.intent).toBe('express');

    // Outside listen/repair flows, non-actionable express candidates are filtered out.
    const actConv = randomUUID();
    seedCompletedTurn(actConv, '帮我修一下键盘导航问题', '已完成修改，但有 1 项检查失败。');
    const actSnap = readSuggestionSnapshot(actConv)!;
    const actDecision = rankSuggestionCandidates({
      candidates: [
        { prompt: '我先感受一下这个改动效果', intent: 'express', kind: 'expression', style: 'conversational' },
        { prompt: '排查并修复失败的那项检查', intent: 'verify', kind: 'action', style: 'direct' },
      ],
      snapshot: actSnap,
      priors,
      snapshotKey: 'stable-key-act',
      enableExploration: false,
    });
    expect(actDecision.selected?.intent).toBe('verify');
    expect(actDecision.filtered).toEqual([
      { prompt: '我先感受一下这个改动效果', intent: 'express', reason: 'non_actionable_express' },
    ]);
  });

  it('gradually shifts candidate ranking based on decayed EMA intent priors', () => {
    const conversationId = randomUUID();
    seedCompletedTurn(conversationId, '看看这个接口设计方案', '方案已整理完成。');
    const snapshot = readSuggestionSnapshot(conversationId)!;
    const now = Date.now();

    const candidates: SuggestionCandidate[] = [
      { prompt: '直接开始实现这个接口', intent: 'execute', kind: 'action', style: 'direct' },
      { prompt: '这个接口在并发下有什么风险？', intent: 'challenge', kind: 'question', style: 'direct' },
    ];

    // A single click should NOT abruptly flip the model's top candidate (gradual adaptation).
    recordPriorSignal({ agentId: 'main', locale: 'zh', dimension: 'intent', bucket: 'challenge', event: 'submitted', now });
    const afterOne = rankSuggestionCandidates({
      candidates,
      snapshot,
      priors: readAgentSuggestionPriors('main', 'zh', now),
      snapshotKey: 'prior-shift-key',
      enableExploration: false,
    });
    expect(afterOne.selected?.intent).toBe('execute');

    // Simulate recurring user behavior: consistently accepts challenge, dismisses execute.
    for (let i = 0; i < 12; i++) {
      recordPriorSignal({ agentId: 'main', locale: 'zh', dimension: 'intent', bucket: 'challenge', event: 'shown', now });
      recordPriorSignal({ agentId: 'main', locale: 'zh', dimension: 'intent', bucket: 'challenge', event: 'submitted', now });
      recordPriorSignal({ agentId: 'main', locale: 'zh', dimension: 'intent', bucket: 'execute', event: 'shown', now });
      recordPriorSignal({ agentId: 'main', locale: 'zh', dimension: 'intent', bucket: 'execute', event: 'dismissed', now });
    }

    const priors = readAgentSuggestionPriors('main', 'zh', now);
    const decision = rankSuggestionCandidates({
      candidates,
      snapshot,
      priors,
      snapshotKey: 'prior-shift-key',
      enableExploration: false,
    });
    expect(decision.selected?.intent).toBe('challenge');
    expect(decayFactor(14 * 86_400_000)).toBeCloseTo(0.5, 4);
  });

  it('isolates user tendencies by session access policy and injects authorized recommend-use assertions', () => {
    const config = ConfigSchema.parse({ userContext: { enabled: true } });
    reconcileAssertion({
      subject: { type: 'user', id: 'self' },
      predicate: TENDENCY_SLOTS.pacing.predicate,
      cardinality: 'single',
      scope: { type: 'agent', id: 'main' },
      kind: 'preference',
      value: { statement: '喜欢先质疑边界风险再做决定' },
      normalizedValue: '喜欢先质疑边界风险再做决定',
      statement: '喜欢先质疑边界风险再做决定',
      authority: 'system_inferred',
      confidence: 0.78,
      inferredImportance: 0.7,
      consequence: 'low',
      actionability: 0.7,
      volatility: 'slow',
      sensitivity: 'normal',
      disclosurePolicy: 'silent',
      domain: 'preferences',
      layer: 'pattern',
      allowedUses: ['recommend', 'rank'],
      observedAt: Date.now(),
      reviewAt: Date.now() + 86_400_000,
      createdBy: 'maintenance',
    });

    const directConv = randomUUID();
    seedCompletedTurn(directConv, '帮我看下迁移方案', '迁移方案如下。', { peerKind: 'direct' });
    const directSnapshot = readSuggestionSnapshot(directConv, undefined, config)!;
    expect(directSnapshot.userTendencies).toHaveLength(1);
    expect(directSnapshot.userTendencies[0]?.statement).toBe('喜欢先质疑边界风险再做决定');

    // Group session must NEVER receive private owner tendencies.
    const groupConv = randomUUID();
    seedCompletedTurn(groupConv, '帮我看下迁移方案', '迁移方案如下。', { peerKind: 'group' });
    const groupSnapshot = readSuggestionSnapshot(groupConv, undefined, config)!;
    expect(groupSnapshot.userTendencies).toEqual([]);

    // Disabled userContext must also isolate completely.
    const disabledConfig = ConfigSchema.parse({ userContext: { enabled: false } });
    const disabledSnapshot = readSuggestionSnapshot(directConv, undefined, disabledConfig)!;
    expect(disabledSnapshot.userTendencies).toEqual([]);
  });

  it('records follow-up outcomes, credits runner-up implicit matches, respects privacy gates, and cascades on delete', () => {
    const config = ConfigSchema.parse({ userContext: { enabled: true } });
    const conversationId = randomUUID();
    const runId = seedCompletedTurn(conversationId, '看下缓存方案', '缓存方案已完成。');
    const suggestionId = randomUUID();
    const candidatesJson = JSON.stringify({
      ranked: [
        { prompt: '直接实现缓存代码', intent: 'execute', kind: 'action', style: 'direct', score: 0.75 },
        { prompt: '这个缓存方案在雪崩场景下有什么风险？', intent: 'challenge', kind: 'question', style: 'direct', score: 0.68 },
      ],
      filtered: [],
    });
    saveNextTurnSuggestion(
      conversationId,
      'zh',
      'snap-key',
      suggestionId,
      Date.now() + SUGGESTION_DISPLAY_MS,
      {
        id: suggestionId,
        conversationId,
        transcriptId: getCurrentTranscriptId(conversationId)!,
        sourceRunId: runId,
        inputRevision: 1,
        transcriptCursor: 2,
        agentId: 'main',
        locale: 'zh',
        prompt: '直接实现缓存代码',
        expiresAt: Date.now() + SUGGESTION_DISPLAY_MS,
        intent: 'execute',
        kind: 'action',
      },
      { agentId: 'main', intent: 'execute', kind: 'action', style: 'direct', candidatesJson },
    );

    // Privacy gate: closing or memory-denial messages are skipped.
    expect(recordSuggestionOutcomeFromFollowUp({ config, conversationId, userText: '谢谢，先这样' })).toBeNull();
    expect(recordSuggestionOutcomeFromFollowUp({ config, conversationId, userText: '不要记住这个，看下雪崩风险' })).toBeNull();

    // User ignored #1 execute and typed something close to runner-up #2 challenge!
    const outcome = recordSuggestionOutcomeFromFollowUp({
      config,
      conversationId,
      userText: '这个缓存方案在雪崩场景下有什么风险',
    });
    expect(outcome).not.toBeNull();
    expect(outcome?.feedbackState).toBe('ignored_followed');

    const priors = readAgentSuggestionPriors('main', 'zh');
    expect(priors.intents.get('challenge')?.implicitMatch).toBeGreaterThan(0.9);

    // Deleting the session cascades to outcomes.
    deleteSessionRecord(conversationId);
    expect(getSqliteDatabase().prepare('SELECT * FROM next_turn_suggestion_outcomes').all()).toHaveLength(0);
  });

  it('synthesizes continuation tendencies asynchronously, keeps them isolated to recommend/rank, and respects suppression', async () => {
    const config = ConfigSchema.parse({ userContext: { enabled: true } });
    const now = Date.now();

    // Seed 15 outcomes across 3 distinct direct conversations.
    const conversations = [randomUUID(), randomUUID(), randomUUID()];
    for (let i = 0; i < 15; i++) {
      const convId = conversations[i % conversations.length]!;
      const runId = seedCompletedTurn(convId, `分析第 ${i} 个方案`, `第 ${i} 个方案完成。`);
      const suggestionId = randomUUID();
      saveNextTurnSuggestion(
        convId,
        'zh',
        `key-${i}`,
        suggestionId,
        now + SUGGESTION_DISPLAY_MS,
        {
          id: suggestionId,
          conversationId: convId,
          transcriptId: getCurrentTranscriptId(convId)!,
          sourceRunId: runId,
          inputRevision: i + 1,
          transcriptCursor: 2,
          agentId: 'main',
          locale: 'zh',
          prompt: '直接实现代码',
          expiresAt: now + SUGGESTION_DISPLAY_MS,
          intent: 'execute',
          kind: 'action',
        },
        { agentId: 'main', intent: 'execute', kind: 'action', style: 'direct' },
      );
      recordNextTurnSuggestionFeedback(convId, {
        suggestionId,
        impressionId: randomUUID(),
        event: 'dismissed',
      });
      const outcome = recordSuggestionOutcomeFromFollowUp({
        config,
        conversationId: convId,
        userText: `先看第 ${i} 个边界风险`,
        now: now + i * 1000,
      });
      expect(outcome).not.toBeNull();
    }

    const complete = vi.fn().mockResolvedValue(JSON.stringify({
      pacing: '讨论技术方案后习惯先追问边界风险，不急于直接实现',
      voice: '中文指令简短直接，通常在 15 字以内',
      boundaries: '方案确认前不推荐直接修改代码',
      focus: null,
    }));

    const result = await synthesizeNextTurnTendencies({
      config,
      now: now + 60_000,
      complete,
    });
    expect(result).toMatchObject({
      skipped: false,
      processedAgents: ['main'],
      outcomesConsumed: 15,
      assertionsUpdated: 3,
      assertionsSuppressed: 0,
    });
    expect(complete).toHaveBeenCalledOnce();

    // Assertions must be usable for recommend/rank, NEVER for main chat 'answer'.
    const assertions = listUserAssertions({ statuses: ['active', 'candidate'] });
    expect(assertions).toHaveLength(3);
    for (const assertion of assertions) {
      expect(canUseAssertion(assertion, now + 60_000, { use: 'recommend', agentId: 'main' })).toBe(true);
      expect(canUseAssertion(assertion, now + 60_000, { use: 'rank', agentId: 'main' })).toBe(true);
      expect(canUseAssertion(assertion, now + 60_000, { use: 'answer', agentId: 'main' })).toBe(false);
    }

    // Next snapshot immediately sees the synthesized tendencies.
    const nextConv = randomUUID();
    seedCompletedTurn(nextConv, '看看新模块设计', '设计已完成。');
    const nextSnap = readSuggestionSnapshot(nextConv, undefined, config)!;
    expect(nextSnap.userTendencies.map(t => t.predicate)).toEqual(
      expect.arrayContaining([
        'preference.next_turn.pacing',
        'preference.next_turn.voice',
        'preference.next_turn.boundaries',
      ]),
    );

    // Cooldown prevents re-running within 24h.
    const secondRun = await synthesizeNextTurnTendencies({
      config,
      now: now + 120_000,
      complete,
    });
    expect(secondRun.skipped).toBe(true);

    // If user deletes a synthesized assertion, subsequent synthesis must respect suppression and not recreate it.
    const voiceAssertion = assertions.find(a => a.statement.includes('15 字以内'))!;
    deleteUserAssertion(voiceAssertion.id, now + 130_000);
    // Add one fresh outcome and force re-synthesis.
    const extraConv = conversations[0]!;
    const extraRun = seedCompletedTurn(extraConv, '再看一个边界', '好的。');
    const extraSug = randomUUID();
    saveNextTurnSuggestion(
      extraConv,
      'zh',
      'extra-key',
      extraSug,
      now + SUGGESTION_DISPLAY_MS,
      {
        id: extraSug,
        conversationId: extraConv,
        transcriptId: getCurrentTranscriptId(extraConv)!,
        sourceRunId: extraRun,
        inputRevision: 99,
        transcriptCursor: 2,
        agentId: 'main',
        locale: 'zh',
        prompt: '直接实现代码',
        expiresAt: now + SUGGESTION_DISPLAY_MS,
        intent: 'execute',
        kind: 'action',
      },
      { agentId: 'main', intent: 'execute', kind: 'action', style: 'direct' },
    );
    recordSuggestionOutcomeFromFollowUp({
      config,
      conversationId: extraConv,
      userText: '再查一下异常路径',
      now: now + 180_000,
    });
    const thirdRun = await synthesizeNextTurnTendencies({
      config,
      force: true,
      now: now + 190_000,
      complete,
    });
    expect(thirdRun.assertionsSuppressed).toBe(1);
    expect(listUserAssertions({ statuses: ['active', 'candidate'] }).some(a => a.statement.includes('15 字以内'))).toBe(false);
  });

  it('ranks multi-candidate output inside NextTurnSuggestionService end-to-end', async () => {
    const config = ConfigSchema.parse({ userContext: { enabled: true } });
    const emit = vi.fn();
    const generate = vi.fn().mockResolvedValue([
      { prompt: '直接改代码上线', intent: 'execute', kind: 'action', style: 'terse' },
      { prompt: '先核对第一阶段的边界风险', intent: 'challenge', kind: 'question', style: 'direct' },
    ] satisfies SuggestionCandidate[]);
    const service = new NextTurnSuggestionService({
      getConfig: () => config,
      emit,
      isAcceptingInput: () => false,
      generate,
      resolveModel: () => 'test/fast',
    });
    try {
      const conversationId = randomUUID();
      seedCompletedTurn(conversationId, '先给方案，不要改代码', '第一阶段方案已整理。');
      expect(service.get(conversationId, 'zh').status).toBe('pending');
      await vi.waitFor(() => expect(service.get(conversationId, 'zh').status).toBe('ready'));
      const ready = service.get(conversationId, 'zh');
      expect(ready.suggestion?.prompt).toBe('先核对第一阶段的边界风险');
      expect(ready.suggestion?.intent).toBe('challenge');
      expect(ready.suggestion?.kind).toBe('question');
    } finally {
      service.dispose();
    }
  });

  it('applies language-aware style thresholds and accepts short CJK prompts', () => {
    expect(isCjkDominant('把这三个 PR 整理一下')).toBe(true);
    expect(isCjkDominant('Summarize these three PRs')).toBe(false);

    expect(inferStyleFromPrompt('帮我列出风险')).toBe('terse');
    expect(inferStyleFromPrompt('这个方案在边界条件下会不会带来额外的回滚风险？')).toBe('conversational');
    expect(inferStyleFromPrompt('Run the unit tests now')).toBe('terse');
    expect(inferStyleFromPrompt('Run the unit tests?')).toBe('terse');
    expect(inferStyleFromPrompt('Could you walk through the edge cases and rollback plan here?')).toBe('conversational');

    const cjkShort = parseSuggestionCandidates(JSON.stringify({
      candidates: [
        { prompt: '続けて', intent: 'deepen' },
        { prompt: '계속해', intent: 'execute' },
      ],
    }));
    expect(cjkShort.map(c => c.prompt)).toEqual(['続けて', '계속해']);
  });
});
