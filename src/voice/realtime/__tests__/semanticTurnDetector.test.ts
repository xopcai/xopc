import { describe, expect, it } from 'vitest';

import {
  createSemanticTurnPolicy,
  isLikelyBackchannel,
} from '../semanticTurnDetector.js';

describe('SemanticTurnPolicy (Hybrid EOU + Backchannel)', () => {
  it('detects Chinese and English backchannels while protecting stop/correction cues', () => {
    expect(isLikelyBackchannel('嗯嗯', 300)).toBe(true);
    expect(isLikelyBackchannel('好的', 400)).toBe(true);
    expect(isLikelyBackchannel('uh-huh', 350)).toBe(true);
    expect(isLikelyBackchannel('停一下', 300)).toBe(false);
    expect(isLikelyBackchannel('等等', 300)).toBe(false);
    expect(isLikelyBackchannel('stop', 300)).toBe(false);
    expect(isLikelyBackchannel('嗯嗯', 1_200)).toBe(false);
  });

  it('returns backchannel disposition during assistant speech and complete/incomplete otherwise', async () => {
    const policy = createSemanticTurnPolicy();

    const backchannel = await policy.decide({
      text: '嗯，继续',
      silenceDurationMs: 120,
      speechDurationMs: 350,
      isAssistantSpeaking: true,
    });
    expect(backchannel.disposition).toBe('backchannel');
    expect(backchannel.holdMs).toBe(0);

    const incomplete = await policy.decide({
      text: '我想问一下因为昨天那个',
      silenceDurationMs: 180,
      speechDurationMs: 900,
      isAssistantSpeaking: false,
    });
    expect(incomplete.disposition).toBe('incomplete');
    expect(incomplete.holdMs).toBe(1_800);

    const complete = await policy.decide({
      text: '今天北京天气怎么样？',
      silenceDurationMs: 150,
      speechDurationMs: 1_100,
      isAssistantSpeaking: false,
    });
    expect(complete.disposition).toBe('complete');
    expect(complete.holdMs).toBe(80);
  });

  it('uses external daemon evaluator when fast and falls back cleanly on timeout', async () => {
    const fastPolicy = createSemanticTurnPolicy({
      evaluator: {
        async evaluate() {
          return { pEndOfTurn: 0.94, pBackchannel: 0.01, latencyMs: 18 };
        },
      },
    });
    const fast = await fastPolicy.decide({ text: '帮我发一下', silenceDurationMs: 100 });
    expect(fast.source).toBe('semantic');
    expect(fast.disposition).toBe('complete');

    const slowPolicy = createSemanticTurnPolicy({
      timeoutMs: 15,
      evaluator: {
        async evaluate(_ctx, signal) {
          return new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        },
      },
    });
    const fallback = await slowPolicy.decide({ text: '帮我看一下明天的日程吗？', silenceDurationMs: 200 });
    expect(fallback.source).toBe('heuristic');
    expect(fallback.disposition).toBe('complete');
  });
});
