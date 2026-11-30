import { describe, expect, it, vi } from 'vitest';

import { drainDiscussionSegmentUploadQueue } from '../discussion-segment-upload-queue';
import { PcmSegmentAccumulator } from '../live-pcm-segmenter';

describe('Phase 1 frontend resilience & live continuity', () => {
  it('supports monotonic initialSequence and timelineOffsetMs across continuations/source switches', () => {
    const acc = new PcmSegmentAccumulator(16_000, {
      initialSequence: 12,
      timelineOffsetMs: 60_000,
    });
    const speech = new Float32Array(16_000 * 5).fill(0.2);
    const silence = new Float32Array(16_000 * 1).fill(0);
    const emitted = [...acc.add(speech), ...acc.add(silence)];
    expect(emitted).toHaveLength(1);
    expect(emitted[0].sequence).toBe(12);
    expect(emitted[0].startedAtMs).toBe(60_000);
    expect(emitted[0].endedAtMs).toBe(66_000);
    expect(acc.lastSequence).toBe(12);
  });

  it('prioritizes newest live segment (Live-First) when backlog exceeds threshold under weak network', async () => {
    const queue = [0, 1, 2, 3, 4, 5].map((seq) => ({ sequence: seq }));
    const uploadedOrder: number[] = [];
    const controller = new AbortController();

    await drainDiscussionSegmentUploadQueue(
      { draftId: 'draft-1', discussionId: 'disc-1' },
      {
        list: async () => [...queue],
        upload: async (_id, seg) => {
          uploadedOrder.push(seg.sequence);
          return {
            discussionId: 'disc-1',
            revision: uploadedOrder.length,
            segments: [],
            text: '',
            stats: { uploaded: 0, transcribing: 0, confirmed: 0, failed: 0 },
          };
        },
        remove: async (_draftId, seg) => {
          const idx = queue.findIndex((item) => item.sequence === seg.sequence);
          if (idx >= 0) queue.splice(idx, 1);
        },
      },
      controller.signal,
      { liveFirst: true },
    );

    // With 6 items (> 3), newest items 5, 4, 3 are uploaded first before draining remaining FIFO 0, 1, 2.
    expect(uploadedOrder).toEqual([5, 4, 3, 0, 1, 2]);
  });

  it('wakes immediately on browser online event instead of waiting out full backoff delay', async () => {
    vi.useFakeTimers();
    const fakeWindow = new EventTarget();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
    try {
      const queue = [{ sequence: 0 }];
      let attempts = 0;
      const controller = new AbortController();
      const draining = drainDiscussionSegmentUploadQueue(
        { draftId: 'draft-2', discussionId: 'disc-2' },
        {
          list: async () => [...queue],
          upload: async () => {
            attempts += 1;
            if (attempts === 1) throw new TypeError('Failed to fetch');
            return {
              discussionId: 'disc-2',
              revision: 1,
              segments: [],
              text: 'recovered',
              stats: { uploaded: 0, transcribing: 0, confirmed: 1, failed: 0 },
            };
          },
          remove: async () => {
            queue.length = 0;
          },
        },
        controller.signal,
      );

      await vi.waitFor(() => expect(attempts).toBe(1));
      fakeWindow.dispatchEvent(new Event('online'));
      await draining;
      expect(attempts).toBe(2);
      expect(queue).toHaveLength(0);
    } finally {
      Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true });
      vi.useRealTimers();
    }
  });
});
