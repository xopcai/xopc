import { XopcStreamPayload } from '../model/chat';

class XopcBufferedChatDelta {
  messageId?: string;
  offset: number;
  textSurface?: string;
  chunks: string[] = [];
  length: number = 0;
  constructor(messageId: string | undefined, offset: number, textSurface?: string) {
    this.messageId = messageId; this.offset = offset; this.textSurface = textSurface;
  }
}

/** Offsets track received text, independently of the last UI commit. */
export class XopcChatStreamBuffer {
  private pending: Map<string, XopcBufferedChatDelta> = new Map<string, XopcBufferedChatDelta>();

  append(segment: string, displayedText: string, payload: XopcStreamPayload): string {
    const buffered = this.pending.get(segment);
    const displayedLength = displayedText.length;
    const receivedLength = displayedLength + (buffered?.length || 0);
    const offset = payload.offset ?? receivedLength;
    if (offset < 0 || offset > receivedLength) return 'gap';
    if (!payload.delta) return 'replay';
    const overlap = Math.min(receivedLength - offset, payload.delta.length);
    if (overlap > 0) {
      const prefixLength = Math.max(0, Math.min(overlap, displayedLength - offset));
      if (prefixLength && displayedText.slice(offset, offset + prefixLength) !== payload.delta.slice(0, prefixLength)) return 'gap';
      if (overlap > prefixLength && buffered) {
        const start = Math.max(0, offset - displayedLength);
        if (buffered.chunks.join('').slice(start, start + overlap - prefixLength) !== payload.delta.slice(prefixLength, overlap)) return 'gap';
      }
    }
    const delta = payload.delta.slice(overlap);
    if (!delta) return 'replay';
    const target = buffered || new XopcBufferedChatDelta(payload.messageId, displayedLength, payload.textSurface);
    if (payload.textSurface) target.textSurface = payload.textSurface;
    target.chunks.push(delta); target.length += delta.length;
    this.pending.set(segment, target);
    return 'accepted';
  }

  drain(): XopcStreamPayload[] {
    const batch = Array.from(this.pending.values()).map((pending: XopcBufferedChatDelta): XopcStreamPayload => ({
      messageId: pending.messageId, offset: pending.offset, delta: pending.chunks.join(''),
      textSurface: pending.textSurface }));
    this.pending.clear();
    return batch;
  }
}

/** Smooths uneven LLM/network delta bursts into a steady, grapheme-safe reveal cadence. */
export class XopcAdaptiveStreamPacer {
  static readonly SNAPSHOT_BYPASS_THRESHOLD: number = 240;
  static readonly OPENING_REVEAL_CHARS: number = 4;

  private targetLength: number;
  private lastArrivalMs: number = -1;
  private lastDrainMs: number = -1;
  private arrivalRate: number = 36;
  private outputRate: number = 36;
  private carry: number = 0;

  constructor(initialLength: number = 0) {
    this.targetLength = Math.max(0, initialLength);
  }

  reset(length: number): void {
    this.targetLength = Math.max(0, length);
    this.lastArrivalMs = -1;
    this.lastDrainMs = -1;
    this.arrivalRate = 36;
    this.outputRate = 36;
    this.carry = 0;
  }

  observe(nextLength: number, nowMs: number): void {
    const clamped = Math.max(0, nextLength);
    if (clamped < this.targetLength) {
      this.reset(clamped);
      return;
    }
    const added = clamped - this.targetLength;
    if (added <= 0) return;
    if (this.lastArrivalMs >= 0) {
      const elapsedMs = Math.max(16, nowMs - this.lastArrivalMs);
      const sample = Math.min(360, added * 1000 / elapsedMs);
      this.arrivalRate = Math.max(20, this.arrivalRate * 0.85 + sample * 0.15);
    }
    this.targetLength = clamped;
    this.lastArrivalMs = nowMs;
    if (this.lastDrainMs < 0) this.lastDrainMs = nowMs;
  }

  nextLength(displayedLength: number, text: string, nowMs: number, streamEnded: boolean): number {
    const target = text.length;
    const displayed = Math.max(0, Math.min(displayedLength, target));
    const backlog = target - displayed;
    if (backlog <= 0) {
      this.lastDrainMs = -1;
      this.carry = 0;
      return target;
    }

    const rawElapsed = this.lastDrainMs >= 0 ? nowMs - this.lastDrainMs : 24;
    const elapsedMs = rawElapsed > 80 ? 24 : Math.min(48, Math.max(12, rawElapsed));
    this.lastDrainMs = nowMs;

    const targetRate = streamEnded
      ? Math.max(56, this.arrivalRate * 1.25, backlog / 0.22)
      : Math.max(32, this.arrivalRate, backlog / 0.36);
    const tauMs = streamEnded ? 70 : 120;
    this.outputRate += (targetRate - this.outputRate) * (1 - Math.exp(-elapsedMs / tauMs));

    const credit = this.carry + this.outputRate * (elapsedMs / 1000);
    let step = Math.floor(credit);
    if (step < 1 && elapsedMs >= 24) step = 1;
    const candidate = Math.min(target, displayed + step);
    const next = XopcAdaptiveStreamPacer.graphemeBoundary(text, candidate, displayed);
    this.carry = Math.max(0, credit - (next - displayed));
    if (next >= target) {
      this.lastDrainMs = -1;
      this.carry = 0;
    }
    return next;
  }

  static initialDisplayLength(text: string, isLiveConversation: boolean, revealAnswer: boolean): number {
    if (!text.length) return 0;
    const shouldOpenGradually = isLiveConversation
      ? text.length <= XopcAdaptiveStreamPacer.SNAPSHOT_BYPASS_THRESHOLD
      : revealAnswer;
    if (!shouldOpenGradually) return text.length;
    return XopcAdaptiveStreamPacer.graphemeBoundary(
      text, Math.min(text.length, XopcAdaptiveStreamPacer.OPENING_REVEAL_CHARS), 0);
  }

  static graphemeBoundary(text: string, desired: number, floorIndex: number = 0): number {
    if (desired <= 0) return 0;
    if (desired >= text.length) return text.length;
    let end = Math.max(floorIndex, desired);
    while (end < text.length) {
      const prev = text.charCodeAt(end - 1);
      const curr = text.charCodeAt(end);
      // Avoid splitting UTF-16 surrogate pairs, ZWJ emoji sequences, variation selectors, or combining marks.
      const splitSurrogate = prev >= 0xD800 && prev <= 0xDBFF && curr >= 0xDC00 && curr <= 0xDFFF;
      const combining = (curr >= 0x0300 && curr <= 0x036F) || (curr >= 0xFE00 && curr <= 0xFE0F)
        || curr === 0x200D || prev === 0x200D;
      if (!splitSurrogate && !combining) break;
      end++;
    }
    return Math.min(text.length, end);
  }

  static commitIntervalMs(text: string): number {
    const tail = text.length > 4096 ? text.slice(text.length - 4096) : text;
    let fenceCount = 0;
    let hasTableSeparator = false;
    const lines = tail.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        fenceCount++;
      } else if (!hasTableSeparator && trimmed.includes('|') && trimmed.includes('---')
        && /^[|\-:\s]+$/.test(trimmed)) {
        hasTableSeparator = true;
      }
    }
    if (hasTableSeparator) return 56;
    if (fenceCount % 2 === 1 || text.length >= 4096) return 40;
    return 24;
  }
}
