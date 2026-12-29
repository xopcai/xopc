import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { ModelThinkingValue } from '@xopcai/gateway-contract';

/** Canonical descending effort ladder used when stepping down thinking for a single recovery retry. */
const THINKING_DESCENDING_LADDER: readonly string[] = [
  'max',
  'xhigh',
  'high',
  'medium',
  'low',
  'minimal',
  'off',
];

/**
 * Returns true when an assistant message hit the output token limit (`stopReason === 'length'`)
 * without emitting any tool call or any non-whitespace visible text (i.e. all output tokens
 * were consumed by internal reasoning / empty generation).
 */
export function isThinkingOnlyLengthTruncation(message: AssistantMessage | undefined): boolean {
  if (!message || message.stopReason !== 'length') return false;
  if (!Array.isArray(message.content)) return true;

  for (const block of message.content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'toolCall') return false;
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0) {
      return false;
    }
  }
  return true;
}

/**
 * Selects the highest model-supported thinking level strictly lower than `current`.
 * Returns `undefined` when thinking is already at or below the lowest supported level.
 */
export function stepDownThinkingLevel(
  current: string | undefined,
  supportedOptions: readonly ModelThinkingValue[],
): ModelThinkingValue | undefined {
  if (!current || current === 'off' || supportedOptions.length === 0) return undefined;

  const supported = new Set<string>(supportedOptions);
  const currentRank = THINKING_DESCENDING_LADDER.indexOf(current);

  if (currentRank === -1) {
    // Unknown effort label: step down to the lowest non-off or off option if available.
    return supported.has('low')
      ? 'low'
      : supported.has('minimal')
        ? 'minimal'
        : supported.has('off')
          ? 'off'
          : undefined;
  }

  for (let i = currentRank + 1; i < THINKING_DESCENDING_LADDER.length; i += 1) {
    const candidate = THINKING_DESCENDING_LADDER[i];
    if (candidate && supported.has(candidate)) {
      return candidate as ModelThinkingValue;
    }
  }
  return undefined;
}
