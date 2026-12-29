import type { AssistantMessage } from '@earendil-works/pi-ai';
import { describe, expect, it } from 'vitest';

import {
  isThinkingOnlyLengthTruncation,
  stepDownThinkingLevel,
} from '../thinking-recovery.js';

function makeAssistantMessage(
  stopReason: AssistantMessage['stopReason'],
  content: AssistantMessage['content'],
): AssistantMessage {
  return {
    role: 'assistant',
    content,
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    usage: {
      input: 100,
      output: 4096,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 4196,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
}

describe('thinking-recovery', () => {
  it('detects length truncation when only thinking or empty text was produced', () => {
    expect(isThinkingOnlyLengthTruncation(makeAssistantMessage('length', [
      { type: 'thinking', thinking: 'long reasoning chain...' },
    ]))).toBe(true);

    expect(isThinkingOnlyLengthTruncation(makeAssistantMessage('length', [
      { type: 'thinking', thinking: 'reasoning...' },
      { type: 'text', text: '   \n\t  ' },
    ]))).toBe(true);

    expect(isThinkingOnlyLengthTruncation(makeAssistantMessage('length', []))).toBe(true);
  });

  it('returns false when visible text, a tool call, or a non-length stopReason is present', () => {
    expect(isThinkingOnlyLengthTruncation(makeAssistantMessage('length', [
      { type: 'thinking', thinking: 'reasoning...' },
      { type: 'text', text: 'Here is the answer so far' },
    ]))).toBe(false);

    expect(isThinkingOnlyLengthTruncation(makeAssistantMessage('length', [
      { type: 'toolCall', id: 'tc1', name: 'read_file', arguments: { path: 'a.ts' } },
    ]))).toBe(false);

    expect(isThinkingOnlyLengthTruncation(makeAssistantMessage('stop', [
      { type: 'thinking', thinking: 'only thinking but stopped normally' },
    ]))).toBe(false);
  });

  it('steps down thinking along the descending ladder within model-supported options', () => {
    const full = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const;
    expect(stepDownThinkingLevel('xhigh', full)).toBe('high');
    expect(stepDownThinkingLevel('high', full)).toBe('medium');
    expect(stepDownThinkingLevel('medium', full)).toBe('low');
    expect(stepDownThinkingLevel('low', full)).toBe('minimal');
    expect(stepDownThinkingLevel('minimal', full)).toBe('off');
    expect(stepDownThinkingLevel('off', full)).toBeUndefined();

    // Toggle-only model
    expect(stepDownThinkingLevel('high', ['off', 'high'])).toBe('off');
    // Fixed-only reasoning model
    expect(stepDownThinkingLevel('high', ['high'])).toBeUndefined();
  });
});
