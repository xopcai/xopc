import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type Model,
} from '@earendil-works/pi-ai';

export interface RepeatedOutputDetectorConfig {
  /** Ring buffer size in UTF-16 code units (default: 16384). */
  ringCapacity?: number;
  /** Minimum new characters between periodic scans (default: 256). */
  checkInterval?: number;
  /** Anchor length at the tail used to infer candidate period (default: 64). */
  anchorLength?: number;
  /** Minimum total repeated suffix length before triggering (default: 2048). */
  minRepeatedChars?: number;
  /** Minimum full repetitions of the detected period (default: 6). */
  minRepeats?: number;
  /** Minimum alphanumeric/CJK characters inside one period to ignore formatting dividers (default: 16). */
  minPeriodAlnum?: number;
  /** Minimum distinct characters inside one period to ignore repetitive punctuation/padding (default: 8). */
  minPeriodDistinct?: number;
}

export interface RepeatedOutputMatch {
  period: number;
  repeats: number;
  repeatedChars: number;
}

const DEFAULT_RING_CAPACITY = 16_384;
const DEFAULT_CHECK_INTERVAL = 256;
const DEFAULT_ANCHOR_LENGTH = 64;
const DEFAULT_MIN_REPEATED_CHARS = 2_048;
const DEFAULT_MIN_REPEATS = 6;
const DEFAULT_MIN_PERIOD_ALNUM = 16;
const DEFAULT_MIN_PERIOD_DISTINCT = 8;

const UNICODE_ALNUM_RE = /[\p{L}\p{N}]/u;

/**
 * Bounded circular-buffer detector for degenerate repetitive model output loops.
 *
 * Scans periodically using a trailing anchor so steady-state streaming stays O(1)
 * amortized per chunk while reliably catching both short and multi-line repetition
 * cycles without false-positiving on markdown rules, tables, or indentation.
 */
export class RepeatedOutputDetector {
  private readonly capacity: number;
  private readonly checkInterval: number;
  private readonly anchorLength: number;
  private readonly minRepeatedChars: number;
  private readonly minRepeats: number;
  private readonly minPeriodAlnum: number;
  private readonly minPeriodDistinct: number;

  private readonly ring: Uint16Array;
  private head = 0;
  private length = 0;
  private sinceLastCheck = 0;
  private detected: RepeatedOutputMatch | null = null;

  constructor(config?: RepeatedOutputDetectorConfig) {
    this.capacity = Math.max(1_024, config?.ringCapacity ?? DEFAULT_RING_CAPACITY);
    this.checkInterval = Math.max(32, config?.checkInterval ?? DEFAULT_CHECK_INTERVAL);
    this.anchorLength = Math.max(16, config?.anchorLength ?? DEFAULT_ANCHOR_LENGTH);
    this.minRepeatedChars = Math.min(
      this.capacity,
      Math.max(this.anchorLength * 2, config?.minRepeatedChars ?? DEFAULT_MIN_REPEATED_CHARS),
    );
    this.minRepeats = Math.max(3, config?.minRepeats ?? DEFAULT_MIN_REPEATS);
    this.minPeriodAlnum = Math.max(1, config?.minPeriodAlnum ?? DEFAULT_MIN_PERIOD_ALNUM);
    this.minPeriodDistinct = Math.max(2, config?.minPeriodDistinct ?? DEFAULT_MIN_PERIOD_DISTINCT);
    this.ring = new Uint16Array(this.capacity);
  }

  /** Append streamed delta text and return match details once a repetition loop is confirmed. */
  push(delta: string): RepeatedOutputMatch | null {
    if (this.detected) return this.detected;
    if (!delta) return null;

    let offset = 0;
    while (offset < delta.length) {
      const remainingUntilCheck = Math.max(1, this.checkInterval - this.sinceLastCheck);
      const step = Math.min(delta.length - offset, remainingUntilCheck);
      for (let i = 0; i < step; i += 1) {
        this.ring[this.head] = delta.charCodeAt(offset + i);
        this.head = (this.head + 1) % this.capacity;
      }
      this.length = Math.min(this.capacity, this.length + step);
      this.sinceLastCheck += step;
      offset += step;

      if (this.sinceLastCheck >= this.checkInterval) {
        this.sinceLastCheck = 0;
        const match = this.scan();
        if (match) {
          this.detected = match;
          return match;
        }
      }
    }
    return null;
  }

  private charAtTailOffset(offsetFromEnd: number): number {
    // offsetFromEnd = 1 is the most recently written character.
    const idx = (this.head - offsetFromEnd + this.capacity) % this.capacity;
    return this.ring[idx]!;
  }

  private matchesTailAnchorAt(period: number): boolean {
    for (let i = 1; i <= this.anchorLength; i += 1) {
      if (this.charAtTailOffset(i) !== this.charAtTailOffset(i + period)) {
        return false;
      }
    }
    return true;
  }

  private hasSufficientPeriodComplexity(period: number): boolean {
    let alnumCount = 0;
    const distinct = new Set<number>();
    for (let i = 1; i <= period; i += 1) {
      const code = this.charAtTailOffset(i);
      distinct.add(code);
      if (
        (code >= 48 && code <= 57) // 0-9
        || (code >= 65 && code <= 90) // A-Z
        || (code >= 97 && code <= 122) // a-z
        || (code >= 0x00C0 && UNICODE_ALNUM_RE.test(String.fromCharCode(code)))
      ) {
        alnumCount += 1;
      }
      if (alnumCount >= this.minPeriodAlnum && distinct.size >= this.minPeriodDistinct) {
        return true;
      }
    }
    return false;
  }

  private scan(): RepeatedOutputMatch | null {
    if (this.length < this.minRepeatedChars) return null;

    // Maximum candidate period that can repeat at least `minRepeats` times inside the buffered suffix.
    const maxPeriod = Math.floor(this.length / this.minRepeats);
    if (maxPeriod < 1) return null;

    const tailChar = this.charAtTailOffset(1);
    const tailPrevChar = this.charAtTailOffset(2);
    const tailAnchorStart = this.charAtTailOffset(this.anchorLength);

    for (let period = 1; period <= maxPeriod; period += 1) {
      // Fast 3-point pre-check before comparing the full anchor.
      if (
        this.charAtTailOffset(1 + period) !== tailChar
        || this.charAtTailOffset(2 + period) !== tailPrevChar
        || this.charAtTailOffset(this.anchorLength + period) !== tailAnchorStart
      ) {
        continue;
      }
      if (!this.matchesTailAnchorAt(period)) continue;

      const requiredChars = Math.max(this.minRepeatedChars, period * this.minRepeats);
      if (requiredChars > this.length) continue;

      let verified = true;
      for (let i = this.anchorLength + 1; i <= requiredChars - period; i += 1) {
        if (this.charAtTailOffset(i) !== this.charAtTailOffset(i + period)) {
          verified = false;
          break;
        }
      }
      if (!verified) continue;
      if (!this.hasSufficientPeriodComplexity(period)) continue;

      // Measure full repeated run inside the ring buffer for diagnostics.
      let totalPeriodic = requiredChars;
      while (
        totalPeriodic + 1 <= this.length
        && this.charAtTailOffset(totalPeriodic + 1 - period) === this.charAtTailOffset(totalPeriodic + 1)
      ) {
        totalPeriodic += 1;
      }

      return {
        period,
        repeats: Math.floor(totalPeriodic / period),
        repeatedChars: totalPeriodic,
      };
    }

    return null;
  }
}

export const REPEATED_OUTPUT_ERROR_PREFIX = 'repeated_output_detected';

export interface GuardStreamAgainstRepeatedOutputOptions {
  model: Model<Api>;
  abortController: AbortController;
  detectorConfig?: RepeatedOutputDetectorConfig;
  onDetected?: (info: RepeatedOutputMatch & { channel: 'text' | 'thinking' }) => void;
}

function buildRepeatedOutputErrorMessage(
  model: Model<Api>,
  channel: 'text' | 'thinking',
  match: RepeatedOutputMatch,
  partial?: AssistantMessage,
): AssistantMessage {
  const errorMessage = `${REPEATED_OUTPUT_ERROR_PREFIX}: Model entered a repetitive ${channel} loop (${match.repeats}x ${match.period}-char cycle, ${match.repeatedChars} repeated chars) and the stream was stopped.`;
  return {
    role: 'assistant',
    content: partial?.content ? [...partial.content] : [],
    api: partial?.api ?? model.api,
    provider: partial?.provider ?? model.provider,
    model: partial?.model ?? model.id,
    usage: partial?.usage ?? {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'error',
    errorMessage,
    timestamp: partial?.timestamp ?? Date.now(),
  };
}

/**
 * Wraps an `AssistantMessageEventStream` to abort runaway repetitive text or thinking loops
 * before they exhaust the output token window.
 */
export function guardStreamAgainstRepeatedOutput(
  upstream: AssistantMessageEventStream,
  options: GuardStreamAgainstRepeatedOutputOptions,
): AssistantMessageEventStream {
  const guarded = createAssistantMessageEventStream();
  const textDetector = new RepeatedOutputDetector(options.detectorConfig);
  const thinkingDetector = new RepeatedOutputDetector(options.detectorConfig);

  void (async () => {
    let lastPartial: AssistantMessage | undefined;
    try {
      for await (const event of upstream) {
        if ('partial' in event && event.partial) {
          lastPartial = event.partial;
        }
        if (event.type === 'text_delta' || event.type === 'thinking_delta') {
          const channel = event.type === 'text_delta' ? 'text' : 'thinking';
          const detector = channel === 'text' ? textDetector : thinkingDetector;
          const match = detector.push(event.delta);
          if (match) {
            options.onDetected?.({ ...match, channel });
            const errorMessage = buildRepeatedOutputErrorMessage(options.model, channel, match, lastPartial);
            options.abortController.abort(new Error(errorMessage.errorMessage));
            guarded.push({ type: 'error', reason: 'error', error: errorMessage });
            guarded.end(errorMessage);
            return;
          }
        }
        guarded.push(event as AssistantMessageEvent);
      }
      const finalMessage = await upstream.result();
      guarded.end(finalMessage);
    } catch (error) {
      const em = error instanceof Error ? error.message : String(error);
      const fallbackError: AssistantMessage = {
        role: 'assistant',
        content: lastPartial?.content ? [...lastPartial.content] : [],
        api: lastPartial?.api ?? options.model.api,
        provider: lastPartial?.provider ?? options.model.provider,
        model: lastPartial?.model ?? options.model.id,
        usage: lastPartial?.usage ?? {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'error',
        errorMessage: em,
        timestamp: lastPartial?.timestamp ?? Date.now(),
      };
      guarded.push({ type: 'error', reason: 'error', error: fallbackError });
      guarded.end(fallbackError);
    }
  })();

  return guarded;
}
