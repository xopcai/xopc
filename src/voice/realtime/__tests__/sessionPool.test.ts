import { afterEach, describe, expect, it, vi } from 'vitest';

import { VoiceSessionPool } from '../sessionPool.js';

describe('VoiceSessionPool', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('buffers events while detached, resumes within grace window, advances epoch, and replays missed events', () => {
    vi.useFakeTimers();
    const pool = new VoiceSessionPool<{ id: string }>();
    const onExpire = vi.fn();
    pool.register({
      sessionId: 'sess-1',
      principalId: 'owner',
      conversationId: 'conv-1',
      resumeToken: 'r'.repeat(32),
      resumeGraceMs: 30_000,
      connectionEpoch: 5,
      session: { id: 'sess-1' },
      onExpire,
    });

    pool.recordEvent('sess-1', 1, '{"seq":1}');
    pool.recordEvent('sess-1', 2, '{"seq":2}');
    expect(pool.detach('sess-1', 1_000)).toBe(true);
    pool.recordEvent('sess-1', 3, '{"seq":3}');
    pool.recordEvent('sess-1', 4, '{"seq":4}');

    vi.advanceTimersByTime(5_000);
    // Reject wrong token
    expect(pool.resume({ sessionId: 'sess-1', resumeToken: 'x'.repeat(32), lastServerSeq: 2, now: 6_000 })).toBeUndefined();

    // Accept valid token
    const resumed = pool.resume({ sessionId: 'sess-1', resumeToken: 'r'.repeat(32), lastServerSeq: 2, now: 6_000 });
    expect(resumed).toBeDefined();
    expect(resumed!.entry.connectionEpoch).toBe(6);
    expect(resumed!.detachedDurationMs).toBe(5_000);
    expect(resumed!.missedEvents.map((e) => e.seq)).toEqual([3, 4]);

    // Timer must have been cleared so advancing past 30s does not expire the resumed session
    vi.advanceTimersByTime(60_000);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('expires detached sessions after grace window', () => {
    vi.useFakeTimers();
    const pool = new VoiceSessionPool<{ id: string }>();
    const onExpire = vi.fn();
    pool.register({
      sessionId: 'sess-2',
      principalId: 'owner',
      resumeToken: 'r'.repeat(32),
      resumeGraceMs: 30_000,
      connectionEpoch: 1,
      session: { id: 'sess-2' },
      onExpire,
    });
    pool.detach('sess-2');
    vi.advanceTimersByTime(30_001);
    expect(onExpire).toHaveBeenCalledWith('resume_timeout');
    expect(pool.size).toBe(0);
  });
});
