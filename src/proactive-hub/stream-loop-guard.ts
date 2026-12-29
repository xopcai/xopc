import type { Api, AssistantMessage, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai/compat';

import { createResolvedModelStream } from '../providers/model-call.js';
import { extractAssistantText, getAssistantMessageErrorReason } from '../providers/model-response.js';
import type { AiUsageContext } from '../usage/types.js';

export const LOOP_WINDOW_CHARS = 16_384;
export const LOOP_CHECK_STRIDE_CHARS = 256;
export const LOOP_MIN_PERIOD_CHARS = 32;
export const LOOP_MAX_PERIOD_CHARS = 2_048;
export const LOOP_MIN_REPEATS = 6;
export const LOOP_MIN_COVERED_CHARS = 2_048;

export class RepeatedOutputError extends Error {
  readonly periodChars: number;
  readonly repeats: number;
  readonly accumulatedChars: number;

  constructor(details: { periodChars: number; repeats: number; accumulatedChars: number }) {
    super(`Aborted runaway repeated model output (period=${details.periodChars}, repeats=${details.repeats})`);
    this.name = 'RepeatedOutputError';
    this.periodChars = details.periodChars;
    this.repeats = details.repeats;
    this.accumulatedChars = details.accumulatedChars;
  }
}

/**
 * Rolling-window exact verbatim repetition detector at the pi-ai stream boundary.
 * Catches runaway generation loops (e.g. 60k+ token repeats) early without false positives
 * on punctuation/whitespace padding.
 */
export class VerbatimLoopDetector {
  private buffer = '';
  private charsSinceLastCheck = 0;
  private totalChars = 0;

  push(chunk: string): { periodChars: number; repeats: number; accumulatedChars: number } | null {
    if (!chunk) return null;
    this.totalChars += chunk.length;
    this.charsSinceLastCheck += chunk.length;
    this.buffer += chunk;
    if (this.buffer.length > LOOP_WINDOW_CHARS) {
      this.buffer = this.buffer.slice(-LOOP_WINDOW_CHARS);
    }
    if (this.charsSinceLastCheck < LOOP_CHECK_STRIDE_CHARS) {
      return null;
    }
    this.charsSinceLastCheck = 0;
    return this.detect();
  }

  private detect(): { periodChars: number; repeats: number; accumulatedChars: number } | null {
    const len = this.buffer.length;
    if (len < LOOP_MIN_COVERED_CHARS) return null;

    const maxPeriod = Math.min(LOOP_MAX_PERIOD_CHARS, Math.floor(len / LOOP_MIN_REPEATS));
    for (let period = LOOP_MIN_PERIOD_CHARS; period <= maxPeriod; period += 1) {
      // Quick suffix check before scanning all repeats
      const tailStart = len - period;
      if (this.buffer.charCodeAt(tailStart) !== this.buffer.charCodeAt(tailStart - period)) {
        continue;
      }
      const unit = this.buffer.slice(tailStart);
      if (unit.replace(/[\s\p{P}]+/gu, '').length < 8) {
        continue;
      }
      let repeats = 1;
      let cursor = tailStart - period;
      while (cursor >= 0 && this.buffer.startsWith(unit, cursor)) {
        repeats += 1;
        cursor -= period;
      }
      if (repeats >= LOOP_MIN_REPEATS && repeats * period >= LOOP_MIN_COVERED_CHARS) {
        return { periodChars: period, repeats, accumulatedChars: this.totalChars };
      }
    }
    return null;
  }
}

/**
 * Streams a proactive model call through pi-ai with an inline verbatim loop guard,
 * returning the full AssistantMessage (including any toolCall blocks for multi-turn FactScout).
 */
export async function completeProactiveMessageWithLoopGuard(
  model: Model<Api>,
  context: Context,
  options: SimpleStreamOptions,
  usageContext: AiUsageContext,
): Promise<AssistantMessage> {
  const childController = new AbortController();
  const parentSignal = options.signal;
  const onParentAbort = () => childController.abort(parentSignal?.reason ?? new Error('Aborted'));
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
      throw childController.signal.reason;
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  const detector = new VerbatimLoopDetector();
  let loopError: RepeatedOutputError | undefined;

  try {
    const stream = await createResolvedModelStream(
      model,
      context,
      { ...options, signal: childController.signal },
      undefined,
      usageContext,
    );

    for await (const event of stream) {
      if (event.type === 'text_delta' || event.type === 'thinking_delta') {
        const hit = detector.push(event.delta);
        if (hit) {
          loopError = new RepeatedOutputError(hit);
          childController.abort(loopError);
          break;
        }
      }
    }

    if (loopError) {
      throw loopError;
    }

    const message = await stream.result();
    const errorReason = getAssistantMessageErrorReason(message);
    if (errorReason) throw new Error(errorReason);
    return message;
  } catch (err) {
    if (loopError) throw loopError;
    throw err;
  } finally {
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

/**
 * Streams a proactive model call through pi-ai with an inline verbatim loop guard.
 * Aborts only the child AbortController if runaway repetition is detected.
 */
export async function completeProactiveWithLoopGuard(
  model: Model<Api>,
  context: Context,
  options: SimpleStreamOptions,
  usageContext: AiUsageContext,
): Promise<string> {
  const message = await completeProactiveMessageWithLoopGuard(model, context, options, usageContext);
  return extractAssistantText(message.content);
}

/**
 * Bounded 1-retry RecoverFinalize wrapper: on RepeatedOutputError, grants at most
 * one compact recovery attempt and never refills on a second interrupt.
 */
export async function runWithBoundedLoopRecovery<T>(
  primary: () => Promise<T>,
  recoverFinalize: (err: RepeatedOutputError) => Promise<T>,
): Promise<T> {
  try {
    return await primary();
  } catch (err) {
    if (err instanceof RepeatedOutputError) {
      return await recoverFinalize(err);
    }
    throw err;
  }
}
