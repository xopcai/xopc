import { describe, expect, it, vi } from 'vitest';

import {
  CHAT_SCROLL_NEAR_BOTTOM_PX,
  chatScrollDistanceFromBottom,
  chatTimelineAnchorIndex,
  fastScrollChatTo,
  isNearChatBottom,
  scrollChatToBottomWithMomentum,
  scrollChatToEnd,
} from '@/features/chat/scroll/chat-scroll-geometry';

function mockScrollEl(params: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): HTMLElement {
  return params as unknown as HTMLElement;
}

describe('chat-scroll-geometry', () => {
  it('isNearChatBottom within threshold', () => {
    const near = mockScrollEl({ scrollTop: 100, scrollHeight: 200, clientHeight: 96 });
    expect(chatScrollDistanceFromBottom(near)).toBe(4);
    expect(isNearChatBottom(near)).toBe(true);

    const far = mockScrollEl({ scrollTop: 0, scrollHeight: 200, clientHeight: 96 });
    expect(isNearChatBottom(far)).toBe(false);
  });

  it('uses a generous follow threshold like Cursor chat', () => {
    expect(CHAT_SCROLL_NEAR_BOTTOM_PX).toBeGreaterThanOrEqual(24);
  });

  it('scrollChatToEnd sets scrollTop to scrollHeight', () => {
    const el = mockScrollEl({ scrollTop: 0, scrollHeight: 1200, clientHeight: 600 });
    scrollChatToEnd(el);
    expect(el.scrollTop).toBe(1200);
  });
});

describe('timeline reading anchor', () => {
  it('finds the correct row in long history with bounded layout reads', () => {
    let reads = 0;
    const rows = Array.from({ length: 1024 }, (_, index) => ({
      dataset: { chatMessageIndex: String(index + 10) },
      getBoundingClientRect: () => { reads++; return { top: index * 100 - 80000 }; },
    }));
    const root = {
      querySelectorAll: () => rows,
      getBoundingClientRect: () => ({ top: 0, height: 600 }),
    } as unknown as HTMLElement;
    expect(chatTimelineAnchorIndex(root)).toBe(811);
    expect(reads).toBeLessThanOrEqual(11);
    root.querySelectorAll = (() => []) as unknown as HTMLElement['querySelectorAll'];
    expect(chatTimelineAnchorIndex(root)).toBe(0);
  });
});

describe('fastScrollChatTo', () => {
  it('snaps near the target immediately on long jumps and glides smoothly to completion in ~160ms', () => {
    let now = 1000;
    const frames: Array<(t: number) => void> = [];
    const scrollTo = vi.fn(({ top }: { top: number }) => { el.scrollTop = top; });
    const listeners = new Map<string, Set<EventListener>>();
    const el = {
      scrollTop: 5000,
      scrollHeight: 6000,
      clientHeight: 600,
      scrollTo,
      addEventListener: (name: string, fn: EventListener) => {
        const set = listeners.get(name) ?? new Set();
        set.add(fn);
        listeners.set(name, set);
      },
      removeEventListener: (name: string, fn: EventListener) => {
        listeners.get(name)?.delete(fn);
      },
    } as unknown as HTMLElement;

    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: (cb: (t: number) => void) => {
        frames.push(cb);
        return frames.length;
      },
      cancelAnimationFrame: vi.fn(),
    });

    try {
      const onFinish = vi.fn();
      fastScrollChatTo(el, 800, { onFinish });
      // Long upward jump (5000 -> 800) snaps immediately within 140px of 800.
      expect(el.scrollTop).toBe(940);
      expect(onFinish).not.toHaveBeenCalled();

      // Mid-glide (~80ms)
      now = 1080;
      frames.shift()!(now);
      expect(el.scrollTop).toBeLessThan(940);
      expect(el.scrollTop).toBeGreaterThan(800);

      // Completed (~160ms)
      now = 1160;
      frames.shift()!(now);
      expect(el.scrollTop).toBe(800);
      expect(scrollTo).toHaveBeenCalledWith({ top: 800, behavior: 'auto' });
      expect(onFinish).toHaveBeenCalledOnce();
    } finally {
      nowSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('cancels the glide immediately on user wheel input', () => {
    let now = 500;
    const cancelAnimationFrame = vi.fn();
    const listeners = new Map<string, Set<EventListener>>();
    const el = {
      scrollTop: 1000,
      scrollHeight: 4000,
      clientHeight: 600,
      scrollTo: vi.fn(),
      addEventListener: (name: string, fn: EventListener) => {
        const set = listeners.get(name) ?? new Set();
        set.add(fn);
        listeners.set(name, set);
      },
      removeEventListener: (name: string, fn: EventListener) => {
        listeners.get(name)?.delete(fn);
      },
    } as unknown as HTMLElement;

    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: () => 42,
      cancelAnimationFrame,
    });

    try {
      const onFinish = vi.fn();
      fastScrollChatTo(el, 400, { onFinish });
      for (const handler of listeners.get('wheel') ?? []) {
        handler(new Event('wheel'));
      }
      expect(cancelAnimationFrame).toHaveBeenCalledWith(42);
      expect(onFinish).toHaveBeenCalledOnce();
    } finally {
      nowSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('scrollChatToBottomWithMomentum', () => {
  it('teleports to 3000px above bottom when distance exceeds 5000px, then springs smoothly to tail', () => {
    let now = 1000;
    const frames: Array<(t: number) => void> = [];
    const scrollTo = vi.fn(({ top }: { top: number }) => { el.scrollTop = top; });
    const el = {
      scrollTop: 500,
      scrollHeight: 12_600,
      clientHeight: 600,
      scrollTo,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLElement;

    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: (cb: (t: number) => void) => {
        frames.push(cb);
        return frames.length;
      },
      cancelAnimationFrame: vi.fn(),
    });

    try {
      const onFinish = vi.fn();
      scrollChatToBottomWithMomentum(el, { onFinish });
      // maxTop = 12000, rawDistance = 11500 > 5000 -> teleports to 12000 - 3000 = 9000.
      expect(el.scrollTop).toBe(9000);
      expect(onFinish).not.toHaveBeenCalled();

      // Advance 60ms: should advance monotonically toward 12000.
      now = 1060;
      frames.shift()!(now);
      expect(el.scrollTop).toBeGreaterThan(9000);
      expect(el.scrollTop).toBeLessThan(12_000);

      // Advance to settle (~800ms).
      now = 1800;
      frames.shift()!(now);
      expect(el.scrollTop).toBe(12_000);
      expect(scrollTo).toHaveBeenCalledWith({ top: 12_000, behavior: 'auto' });
      expect(onFinish).toHaveBeenCalledOnce();
    } finally {
      nowSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('cancels immediately on user wheel interaction', () => {
    const cancelAnimationFrame = vi.fn();
    const listeners = new Map<string, Set<EventListener>>();
    const el = {
      scrollTop: 0,
      scrollHeight: 4000,
      clientHeight: 600,
      scrollTo: vi.fn(),
      addEventListener: (name: string, fn: EventListener) => {
        const set = listeners.get(name) ?? new Set();
        set.add(fn);
        listeners.set(name, set);
      },
      removeEventListener: (name: string, fn: EventListener) => {
        listeners.get(name)?.delete(fn);
      },
    } as unknown as HTMLElement;

    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: () => 99,
      cancelAnimationFrame,
    });

    try {
      const onFinish = vi.fn();
      scrollChatToBottomWithMomentum(el, { onFinish });
      for (const handler of listeners.get('wheel') ?? []) {
        handler(new Event('wheel'));
      }
      expect(cancelAnimationFrame).toHaveBeenCalledWith(99);
      expect(onFinish).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
