import crypto from 'node:crypto';

import { VOICE_DEFAULT_RESUME_GRACE_MS } from '@xopcai/realtime-protocol/voice';

const MAX_BUFFERED_EVENTS = 128;
const MAX_EPOCH = 0xffff;

export interface BufferedVoiceEvent {
  seq: number;
  serialized: string;
}

export interface ResumableVoiceSessionEntry<TSession = unknown> {
  readonly sessionId: string;
  readonly principalId: string;
  readonly conversationId?: string;
  readonly resumeTokenHash: Buffer;
  readonly resumeGraceMs: number;
  connectionEpoch: number;
  eventSeq: number;
  readonly session: TSession;
  readonly onExpire: (reason: string) => Promise<void> | void;
  detachedAt?: number;
  detachTimer?: ReturnType<typeof setTimeout>;
  readonly eventBuffer: BufferedVoiceEvent[];
}

export interface VoiceResumeResult<TSession = unknown> {
  entry: ResumableVoiceSessionEntry<TSession>;
  missedEvents: BufferedVoiceEvent[];
  detachedDurationMs: number;
}

function hashToken(token: string): Buffer {
  return crypto.createHash('sha256').update(token).digest();
}

export function advanceConnectionEpoch(current: number): number {
  const next = (current % MAX_EPOCH) + 1;
  return next < 1 ? 1 : next;
}

/**
 * Holds detached v4 voice sessions for up to `resumeGraceMs` (default 30s)
 * so transient network drops (Wi-Fi <-> 5G, WebSocket hiccups) resume cleanly
 * without redialing the upstream Omni model or re-injecting 24 KB history.
 */
export class VoiceSessionPool<TSession = unknown> {
  private readonly entries = new Map<string, ResumableVoiceSessionEntry<TSession>>();

  register(input: {
    sessionId: string;
    principalId: string;
    conversationId?: string;
    resumeToken: string;
    resumeGraceMs?: number;
    connectionEpoch: number;
    session: TSession;
    onExpire: (reason: string) => Promise<void> | void;
  }): ResumableVoiceSessionEntry<TSession> {
    const entry: ResumableVoiceSessionEntry<TSession> = {
      sessionId: input.sessionId,
      principalId: input.principalId,
      conversationId: input.conversationId,
      resumeTokenHash: hashToken(input.resumeToken),
      resumeGraceMs: input.resumeGraceMs ?? VOICE_DEFAULT_RESUME_GRACE_MS,
      connectionEpoch: input.connectionEpoch,
      eventSeq: 0,
      session: input.session,
      onExpire: input.onExpire,
      eventBuffer: [],
    };
    this.entries.set(input.sessionId, entry);
    return entry;
  }

  get(sessionId: string): ResumableVoiceSessionEntry<TSession> | undefined {
    return this.entries.get(sessionId);
  }

  recordEvent(sessionId: string, seq: number, serialized: string): void {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    entry.eventSeq = Math.max(entry.eventSeq, seq);
    if (entry.eventBuffer.length >= MAX_BUFFERED_EVENTS) {
      entry.eventBuffer.shift();
    }
    entry.eventBuffer.push({ seq, serialized });
  }

  /**
   * Marks a live session as detached and starts the grace window timer.
   * Returns false if the session is not in the pool or already detached.
   */
  detach(sessionId: string, now = Date.now()): boolean {
    const entry = this.entries.get(sessionId);
    if (!entry || entry.detachedAt !== undefined) return false;
    entry.detachedAt = now;
    entry.detachTimer = setTimeout(() => {
      if (this.entries.get(sessionId) !== entry) return;
      this.entries.delete(sessionId);
      entry.detachTimer = undefined;
      void entry.onExpire('resume_timeout');
    }, entry.resumeGraceMs);
    return true;
  }

  /**
   * Checks whether `sessionId` exists and `resumeToken` matches without mutating pool state.
   */
  verifyResume(input: {
    sessionId: string;
    resumeToken: string;
    principalId?: string;
  }): boolean {
    const entry = this.entries.get(input.sessionId);
    if (!entry) return false;
    if (input.principalId !== undefined && entry.principalId !== input.principalId) return false;
    const providedHash = hashToken(input.resumeToken);
    return (
      providedHash.byteLength === entry.resumeTokenHash.byteLength &&
      crypto.timingSafeEqual(providedHash, entry.resumeTokenHash)
    );
  }

  /**
   * Validates `resumeToken`, re-attaches the session, advances `connectionEpoch`,
   * and returns all buffered control events strictly after `lastServerSeq`.
   */
  resume(input: {
    sessionId: string;
    resumeToken: string;
    principalId?: string;
    lastServerSeq: number;
    now?: number;
  }): VoiceResumeResult<TSession> | undefined {
    const entry = this.entries.get(input.sessionId);
    if (!entry) return undefined;
    if (input.principalId !== undefined && entry.principalId !== input.principalId) return undefined;
    const providedHash = hashToken(input.resumeToken);
    if (
      providedHash.byteLength !== entry.resumeTokenHash.byteLength ||
      !crypto.timingSafeEqual(providedHash, entry.resumeTokenHash)
    ) {
      return undefined;
    }
    if (entry.detachTimer) {
      clearTimeout(entry.detachTimer);
      entry.detachTimer = undefined;
    }
    const now = input.now ?? Date.now();
    const detachedDurationMs = entry.detachedAt !== undefined ? Math.max(0, now - entry.detachedAt) : 0;
    entry.detachedAt = undefined;
    entry.connectionEpoch = advanceConnectionEpoch(entry.connectionEpoch);

    const missedEvents = entry.eventBuffer.filter((ev) => ev.seq > input.lastServerSeq);
    return { entry, missedEvents, detachedDurationMs };
  }

  delete(sessionId: string): boolean {
    const entry = this.entries.get(sessionId);
    if (!entry) return false;
    if (entry.detachTimer) {
      clearTimeout(entry.detachTimer);
      entry.detachTimer = undefined;
    }
    return this.entries.delete(sessionId);
  }

  evictPrincipal(principalId: string, reason = 'principal_disconnected'): void {
    for (const [sessionId, entry] of this.entries) {
      if (entry.principalId !== principalId) continue;
      this.delete(sessionId);
      void entry.onExpire(reason);
    }
  }

  clear(reason = 'runtime_closed'): void {
    const snapshot = [...this.entries.values()];
    this.entries.clear();
    for (const entry of snapshot) {
      if (entry.detachTimer) {
        clearTimeout(entry.detachTimer);
        entry.detachTimer = undefined;
      }
      void entry.onExpire(reason);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
