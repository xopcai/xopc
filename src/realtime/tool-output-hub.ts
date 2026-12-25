export const TOOL_OUTPUT_FRAME_INTERVAL_MS = 100;
export const TOOL_OUTPUT_REPLACE_INTERVAL_MS = 500;
export const TOOL_OUTPUT_MAX_APPEND_CHARS = 16 * 1024;
export const MAX_LIVE_TOOLS = 64;
export const MAX_FINISHED_TOOLS = 16;
const MAX_FINISHED_RUNS = 256;
const MAX_EVICTED_FINISHED_KEYS = 1024;
export const TOOL_OUTPUT_TAIL_CHARS = 64 * 1024;
export const MAX_FINAL_SOURCE_CHARS = TOOL_OUTPUT_TAIL_CHARS * 4;

const ESC = '\u001b';
const MAX_PENDING_ESCAPE = 64;
const STRING_SEQUENCE_INTRODUCERS = new Set(['P', 'X', '^', '_', ']']);

export interface ToolOutputTarget {
  runId: string;
  toolCallId: string;
}

export interface ToolOutputFrame {
  kind: 'replace' | 'append';
  text: string;
  truncated: boolean;
  running: boolean;
  toolCallId: string;
  runId: string;
}

export interface ToolOutputFinishInput extends ToolOutputTarget {
  finalOutput?: string;
  truncated?: boolean;
  isError?: boolean;
}

interface TailState {
  text: string;
  truncated: boolean;
  pendingEsc: string;
}

interface SettledState {
  text: string;
  truncated: boolean;
}

interface Subscriber {
  readonly target: ToolOutputTarget;
  readonly key: string;
  readonly onFrame: (frame: ToolOutputFrame) => void;
  pendingAppend: string;
  needsReplace: boolean;
  overflowed: boolean;
  settled?: SettledState;
  lastFrameAt?: number;
  throttleMs: number;
  timer?: ReturnType<typeof setTimeout>;
  microtaskQueued: boolean;
  closed: boolean;
}

function targetKey(target: ToolOutputTarget): string {
  return `${target.runId}\u0000${target.toolCallId}`;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function splitTrailingIncomplete(input: string): { complete: string; pendingEsc: string } {
  if (input.length === 0) return { complete: '', pendingEsc: '' };

  const scanStart = Math.max(0, input.length - MAX_PENDING_ESCAPE);
  const escIndex = input.lastIndexOf(ESC);
  if (escIndex >= scanStart) {
    const fragment = input.slice(escIndex);
    if (fragment.length === 1) {
      return { complete: input.slice(0, escIndex), pendingEsc: fragment };
    }
    const introducer = fragment[1]!;
    if (introducer === '[') {
      let terminated = false;
      for (let i = 2; i < fragment.length; i += 1) {
        const code = fragment.charCodeAt(i);
        if (code >= 0x40 && code <= 0x7e) {
          terminated = true;
          break;
        }
      }
      if (!terminated) {
        return { complete: input.slice(0, escIndex), pendingEsc: fragment };
      }
    } else if (STRING_SEQUENCE_INTRODUCERS.has(introducer)) {
      const belIndex = fragment.indexOf('\u0007', 2);
      const stIndex = fragment.indexOf(`${ESC}\\`, 2);
      if (belIndex === -1 && stIndex === -1) {
        return { complete: input.slice(0, escIndex), pendingEsc: fragment };
      }
    }
  }

  const lastCode = input.charCodeAt(input.length - 1);
  if (isHighSurrogate(lastCode)) {
    return {
      complete: input.slice(0, input.length - 1),
      pendingEsc: input.slice(-1),
    };
  }

  return { complete: input, pendingEsc: '' };
}

function styleAt(text: string, index: number): { start: number; prefix: string } {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  let prefix = '';
  let cursor = lineStart;
  while (cursor < index) {
    const found = text.indexOf(`${ESC}[`, cursor);
    if (found === -1 || found >= index) break;
    let end = -1;
    for (let i = found + 2; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      if (code >= 0x40 && code <= 0x7e) {
        end = i;
        break;
      }
    }
    if (end === -1) {
      // Unterminated CSI spanning across `index`: advance past it if bounded, or stop.
      break;
    }
    const seq = text.slice(found, end + 1);
    if (end >= index) {
      return { start: end + 1, prefix: seq.endsWith('m') && seq !== `${ESC}[m` && seq !== `${ESC}[0m` ? seq : '' };
    }
    if (seq.endsWith('m')) {
      prefix = seq === `${ESC}[m` || seq === `${ESC}[0m` ? '' : seq;
    }
    cursor = end + 1;
  }
  return { start: index, prefix };
}

export function tailOutputText(
  text: string,
  maxChars: number = TOOL_OUTPUT_TAIL_CHARS,
): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  let start = text.length - maxChars;
  const newline = text.indexOf('\n', start);
  if (newline !== -1 && newline - start < maxChars / 4) {
    start = newline + 1;
    if (start < text.length && isLowSurrogate(text.charCodeAt(start))) {
      start += 1;
    }
    return { text: text.slice(start), truncated: true };
  }

  const style = styleAt(text, start);
  start = style.start;
  if (start < text.length && isLowSurrogate(text.charCodeAt(start))) {
    start += 1;
  }
  const sliced = text.slice(start);
  if (style.prefix && style.prefix.length + sliced.length <= maxChars) {
    return { text: style.prefix + sliced, truncated: true };
  }
  return { text: sliced, truncated: true };
}

function finalOutputTail(output: string | undefined): SettledState {
  if (output === undefined) return { text: '', truncated: false };
  let source = output;
  let truncatedBySource = false;
  if (output.length > MAX_FINAL_SOURCE_CHARS) {
    source = output.slice(output.length - MAX_FINAL_SOURCE_CHARS);
    const newline = source.indexOf('\n');
    if (newline !== -1 && newline + 1 < source.length) {
      source = source.slice(newline + 1);
    } else if (source.length > 0 && isLowSurrogate(source.charCodeAt(0))) {
      source = source.slice(1);
    }
    truncatedBySource = source.length !== output.length;
  }
  const normalized = tailOutputText(source, TOOL_OUTPUT_TAIL_CHARS);
  return {
    text: normalized.text,
    truncated: normalized.truncated || truncatedBySource,
  };
}

function setBounded<V>(
  map: Map<string, V>,
  key: string,
  value: V,
  max: number,
  onEvict?: (evictedKey: string, evictedValue: V) => void,
): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= max) return;
  const oldest = map.keys().next();
  if (oldest.done) return;
  const oldestValue = map.get(oldest.value)!;
  map.delete(oldest.value);
  onEvict?.(oldest.value, oldestValue);
}

/**
 * In-memory bypass hub for high-frequency streaming tool output.
 * Buffers bounded 64 KiB tails per active tool call and delivers coalesced,
 * throttled frames only to active on-demand subscribers.
 */
export class ToolOutputHub {
  private readonly tails = new Map<string, TailState>();
  private readonly finished = new Map<string, SettledState>();
  private readonly finishedRuns = new Map<string, true>();
  private readonly evictedFinishedKeys = new Map<string, true>();
  private readonly subscribers = new Map<string, Set<Subscriber>>();
  private readonly liveKeysByRun = new Map<string, Set<string>>();
  private closed = false;

  append(input: ToolOutputTarget & { chunk: string }): void {
    if (this.closed || input.chunk.length === 0) return;

    const key = targetKey(input);
    this.evictedFinishedKeys.delete(key);
    this.finishedRuns.delete(input.runId);
    const prev = this.tails.get(key) ?? { text: '', truncated: false, pendingEsc: '' };
    const { complete, pendingEsc } = splitTrailingIncomplete(prev.pendingEsc + input.chunk);
    const combined = prev.text + complete;
    const sliced = tailOutputText(combined, TOOL_OUTPUT_TAIL_CHARS);
    const nextTail: TailState = {
      text: sliced.text,
      truncated: prev.truncated || sliced.truncated,
      pendingEsc,
    };

    setBounded(this.tails, key, nextTail, MAX_LIVE_TOOLS, (evictedKey) => {
      this.removeLiveKeyFromRun(evictedKey);
      for (const subscriber of this.subscribers.get(evictedKey) ?? []) {
        subscriber.needsReplace = true;
        subscriber.pendingAppend = '';
        this.scheduleFlush(subscriber);
      }
    });

    let runKeys = this.liveKeysByRun.get(input.runId);
    if (!runKeys) {
      runKeys = new Set();
      this.liveKeysByRun.set(input.runId, runKeys);
    }
    runKeys.add(key);

    if (complete.length === 0) return;

    for (const subscriber of this.subscribers.get(key) ?? []) {
      if (subscriber.closed || subscriber.settled) continue;
      if (!subscriber.needsReplace) {
        subscriber.pendingAppend += complete;
        if (subscriber.pendingAppend.length > TOOL_OUTPUT_MAX_APPEND_CHARS) {
          subscriber.needsReplace = true;
          subscriber.overflowed = true;
          subscriber.pendingAppend = '';
        }
      }
      this.scheduleFlush(subscriber);
    }
  }

  finish(input: ToolOutputFinishInput): void {
    if (this.closed) return;
    const key = targetKey(input);
    this.evictedFinishedKeys.delete(key);
    const live = this.tails.get(key);
    this.tails.delete(key);
    this.removeLiveKeyFromRun(key, input.runId);

    const settled: SettledState = input.finalOutput !== undefined
      ? finalOutputTail(input.finalOutput)
      : live
        ? { text: live.text, truncated: live.truncated || input.truncated === true }
        : this.finished.get(key) ?? { text: '', truncated: input.truncated === true };

    if (input.truncated === true && !settled.truncated) {
      settled.truncated = true;
    }

    setBounded(this.finished, key, settled, MAX_FINISHED_TOOLS, (evictedKey) => {
      setBounded(this.evictedFinishedKeys, evictedKey, true, MAX_EVICTED_FINISHED_KEYS);
    });

    for (const subscriber of this.subscribers.get(key) ?? []) {
      if (subscriber.closed) continue;
      subscriber.settled = settled;
      subscriber.needsReplace = true;
      subscriber.pendingAppend = '';
      this.scheduleFlush(subscriber);
    }
  }

  finishRun(runId: string): void {
    if (this.closed) return;
    setBounded(this.finishedRuns, runId, true, MAX_FINISHED_RUNS);
    const liveKeys = this.liveKeysByRun.get(runId);
    if (liveKeys) {
      for (const key of [...liveKeys]) {
        const sep = key.indexOf('\u0000');
        const toolCallId = sep === -1 ? '' : key.slice(sep + 1);
        if (toolCallId) {
          this.finish({ runId, toolCallId });
        }
      }
      this.liveKeysByRun.delete(runId);
    }

    // Also settle any subscriber that attached to this run before chunks arrived.
    for (const keySubscribers of this.subscribers.values()) {
      for (const subscriber of keySubscribers) {
        if (subscriber.closed || subscriber.settled || subscriber.target.runId !== runId) continue;
        const retained = this.finished.get(subscriber.key);
        subscriber.settled = retained ?? { text: '', truncated: false };
        subscriber.needsReplace = true;
        subscriber.pendingAppend = '';
        this.scheduleFlush(subscriber);
      }
    }
  }

  subscribe(target: ToolOutputTarget, onFrame: (frame: ToolOutputFrame) => void): () => void {
    if (this.closed) {
      return () => {};
    }

    const key = targetKey(target);
    const settled =
      this.finished.get(key)
      ?? (!this.tails.has(key) && (this.finishedRuns.has(target.runId) || this.evictedFinishedKeys.has(key))
        ? { text: '', truncated: false }
        : undefined);
    const subscriber: Subscriber = {
      target,
      key,
      onFrame,
      pendingAppend: '',
      needsReplace: true,
      overflowed: false,
      settled,
      throttleMs: TOOL_OUTPUT_FRAME_INTERVAL_MS,
      microtaskQueued: false,
      closed: false,
    };

    let keySubscribers = this.subscribers.get(key);
    if (!keySubscribers) {
      keySubscribers = new Set();
      this.subscribers.set(key, keySubscribers);
    }
    keySubscribers.add(subscriber);

    this.scheduleFlush(subscriber);

    return () => {
      this.removeSubscriber(subscriber);
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;

    for (const [key, keySubscribers] of this.subscribers) {
      const live = this.tails.get(key);
      const retained = this.finished.get(key);
      for (const subscriber of [...keySubscribers]) {
        if (subscriber.closed) continue;
        const settled = subscriber.settled ?? retained ?? (live ? { text: live.text, truncated: live.truncated } : { text: '', truncated: false });
        this.clearSubscriberTimers(subscriber);
        subscriber.closed = true;
        try {
          subscriber.onFrame({
            kind: 'replace',
            text: settled.text,
            truncated: settled.truncated,
            running: false,
            toolCallId: subscriber.target.toolCallId,
            runId: subscriber.target.runId,
          });
        } catch {
          // Ignore listener errors during shutdown.
        }
      }
    }

    this.subscribers.clear();
    this.tails.clear();
    this.finished.clear();
    this.finishedRuns.clear();
    this.evictedFinishedKeys.clear();
    this.liveKeysByRun.clear();
  }

  private removeLiveKeyFromRun(key: string, explicitRunId?: string): void {
    const runId = explicitRunId ?? key.slice(0, Math.max(0, key.indexOf('\u0000')));
    const runKeys = this.liveKeysByRun.get(runId);
    if (!runKeys) return;
    runKeys.delete(key);
    if (runKeys.size === 0) {
      this.liveKeysByRun.delete(runId);
    }
  }

  private clearSubscriberTimers(subscriber: Subscriber): void {
    if (subscriber.timer !== undefined) {
      clearTimeout(subscriber.timer);
      subscriber.timer = undefined;
    }
  }

  private removeSubscriber(subscriber: Subscriber): void {
    if (subscriber.closed) return;
    subscriber.closed = true;
    this.clearSubscriberTimers(subscriber);
    const keySubscribers = this.subscribers.get(subscriber.key);
    if (!keySubscribers) return;
    keySubscribers.delete(subscriber);
    if (keySubscribers.size === 0) {
      this.subscribers.delete(subscriber.key);
    }
  }

  private scheduleFlush(subscriber: Subscriber): void {
    if (subscriber.closed || subscriber.timer !== undefined || subscriber.microtaskQueued) {
      return;
    }
    const now = Date.now();
    const elapsed = subscriber.lastFrameAt === undefined ? subscriber.throttleMs : now - subscriber.lastFrameAt;
    if (elapsed >= subscriber.throttleMs) {
      subscriber.microtaskQueued = true;
      queueMicrotask(() => {
        subscriber.microtaskQueued = false;
        this.flushSubscriber(subscriber);
      });
      return;
    }
    const waitMs = Math.max(1, subscriber.throttleMs - elapsed);
    subscriber.timer = setTimeout(() => {
      subscriber.timer = undefined;
      this.flushSubscriber(subscriber);
    }, waitMs);
    subscriber.timer.unref?.();
  }

  private flushSubscriber(subscriber: Subscriber): void {
    if (subscriber.closed) return;

    const { target, key } = subscriber;
    const now = Date.now();
    const elapsed = subscriber.lastFrameAt === undefined ? subscriber.throttleMs : now - subscriber.lastFrameAt;
    if (elapsed < subscriber.throttleMs) {
      this.scheduleFlush(subscriber);
      return;
    }

    if (subscriber.settled !== undefined) {
      const settled = subscriber.settled;
      this.removeSubscriber(subscriber);
      try {
        subscriber.onFrame({
          kind: 'replace',
          text: settled.text,
          truncated: settled.truncated,
          running: false,
          toolCallId: target.toolCallId,
          runId: target.runId,
        });
      } catch {
        // Ignore listener errors after settlement.
      }
      return;
    }

    const tail = this.tails.get(key) ?? this.finished.get(key);
    if (subscriber.needsReplace) {
      const overflowed = subscriber.overflowed;
      subscriber.needsReplace = false;
      subscriber.overflowed = false;
      subscriber.pendingAppend = '';
      subscriber.lastFrameAt = now;
      subscriber.throttleMs = overflowed
        ? TOOL_OUTPUT_REPLACE_INTERVAL_MS
        : TOOL_OUTPUT_FRAME_INTERVAL_MS;
      try {
        subscriber.onFrame({
          kind: 'replace',
          text: tail?.text ?? '',
          truncated: tail?.truncated ?? false,
          running: true,
          toolCallId: target.toolCallId,
          runId: target.runId,
        });
      } catch {
        this.removeSubscriber(subscriber);
      }
      return;
    }

    if (subscriber.pendingAppend.length === 0) {
      return;
    }

    const text = subscriber.pendingAppend;
    subscriber.pendingAppend = '';
    subscriber.lastFrameAt = now;
    subscriber.throttleMs = TOOL_OUTPUT_FRAME_INTERVAL_MS;
    try {
      subscriber.onFrame({
        kind: 'append',
        text,
        truncated: tail?.truncated ?? false,
        running: true,
        toolCallId: target.toolCallId,
        runId: target.runId,
      });
    } catch {
      this.removeSubscriber(subscriber);
    }
  }
}
