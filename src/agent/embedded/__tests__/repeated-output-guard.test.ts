import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type Model,
} from '@earendil-works/pi-ai';
import { describe, expect, it, vi } from 'vitest';

import {
  guardStreamAgainstRepeatedOutput,
  REPEATED_OUTPUT_ERROR_PREFIX,
  RepeatedOutputDetector,
} from '../repeated-output-guard.js';

const TEST_MODEL: Model<Api> = {
  id: 'test-model',
  name: 'Test Model',
  api: 'openai-completions',
  provider: 'openai',
  baseUrl: 'https://api.example.test/v1',
  reasoning: true,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 8_192,
};

describe('RepeatedOutputDetector', () => {
  it('triggers on sustained repetitive prose loops', () => {
    const detector = new RepeatedOutputDetector();
    const sentence = 'Checking the repository configuration and verifying all build artifacts carefully. ';
    let match = null;
    for (let i = 0; i < 40; i += 1) {
      match = detector.push(sentence);
      if (match) break;
    }
    expect(match).not.toBeNull();
    expect(match!.period).toBe(sentence.length);
    expect(match!.repeats).toBeGreaterThanOrEqual(6);
    expect(match!.repeatedChars).toBeGreaterThanOrEqual(2048);
  });

  it('does not false-positive on repetitive formatting dividers or whitespace', () => {
    const detector = new RepeatedOutputDetector();
    const separator = '| --- | --- | --- | --- | --- | --- | --- | --- |\n';
    for (let i = 0; i < 100; i += 1) {
      expect(detector.push(separator)).toBeNull();
    }
    const dashes = '-'.repeat(4000);
    expect(detector.push(dashes)).toBeNull();
  });

  it('does not trigger on normal varied technical output', () => {
    const detector = new RepeatedOutputDetector();
    for (let i = 0; i < 120; i += 1) {
      expect(
        detector.push(`Step ${i}: updated module_${i}.ts with hash ${(i * 2654435761).toString(16)}\n`),
      ).toBeNull();
    }
  });
});

describe('guardStreamAgainstRepeatedOutput', () => {
  it('aborts upstream and terminates stream with error when text_delta loops', async () => {
    const upstream = createAssistantMessageEventStream();
    const abortController = new AbortController();
    const onDetected = vi.fn();
    const guarded = guardStreamAgainstRepeatedOutput(upstream, {
      model: TEST_MODEL,
      abortController,
      onDetected,
    });

    const unit = 'Let me check this file again before making any final edits to the workspace. ';
    const partial: AssistantMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: '' }],
      api: TEST_MODEL.api,
      provider: TEST_MODEL.provider,
      model: TEST_MODEL.id,
      usage: {
        input: 10,
        output: 500,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 510,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.now(),
    };

    for (let i = 0; i < 45; i += 1) {
      upstream.push({ type: 'text_delta', contentIndex: 0, delta: unit, partial });
    }
    upstream.end(partial);

    const events = [];
    for await (const ev of guarded) {
      events.push(ev);
    }
    const final = await guarded.result();

    expect(abortController.signal.aborted).toBe(true);
    expect(onDetected).toHaveBeenCalledTimes(1);
    expect(onDetected.mock.calls[0]?.[0]?.channel).toBe('text');
    expect(final.stopReason).toBe('error');
    expect(final.errorMessage).toContain(REPEATED_OUTPUT_ERROR_PREFIX);
    expect(events.at(-1)?.type).toBe('error');
  });

  it('also catches repetitive thinking_delta loops independently from text', async () => {
    const upstream = createAssistantMessageEventStream();
    const abortController = new AbortController();
    const onDetected = vi.fn();
    const guarded = guardStreamAgainstRepeatedOutput(upstream, {
      model: TEST_MODEL,
      abortController,
      onDetected,
    });

    const unit = 'Wait, I should double-check whether the parameter schema matches the input type. ';
    const partial: AssistantMessage = {
      role: 'assistant',
      content: [{ type: 'thinking', thinking: '' }],
      api: TEST_MODEL.api,
      provider: TEST_MODEL.provider,
      model: TEST_MODEL.id,
      usage: {
        input: 10,
        output: 500,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 510,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.now(),
    };

    for (let i = 0; i < 45; i += 1) {
      upstream.push({ type: 'thinking_delta', contentIndex: 0, delta: unit, partial });
    }
    upstream.end(partial);

    for await (const _ev of guarded) {
      // drain
    }
    const final = await guarded.result();

    expect(abortController.signal.aborted).toBe(true);
    expect(onDetected).toHaveBeenCalledTimes(1);
    expect(onDetected.mock.calls[0]?.[0]?.channel).toBe('thinking');
    expect(final.stopReason).toBe('error');
    expect(final.errorMessage).toContain('repetitive thinking loop');
  });
});
