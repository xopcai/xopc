import {
  CHAT_SCROLL_CATCH_UP_DISTANCE_PX,
  CHAT_SCROLL_CATCH_UP_TRIGGER_PX,
  CHAT_SCROLL_CATCH_UP_VELOCITY_VIEWPORTS_PER_SECOND,
  CHAT_SCROLL_SPRING,
  getGlobalAnimationSpeed,
  resolveScaledDuration,
} from '@/lib/motion';
import { resetChatReadingAnchor } from './chat-virtual-scroll';

/**
 * Cursor / VS Code chat–style scroll geometry.
 * One threshold: near-bottom = auto-follow the transcript tail.
 */
export const CHAT_SCROLL_NEAR_BOTTOM_PX = 96;

export function chatScrollDistanceFromBottom(el: HTMLElement): number {
  return el.scrollHeight - el.scrollTop - el.clientHeight;
}

/** True when the viewport is close enough to the tail to keep auto-following. */
export function isNearChatBottom(
  el: HTMLElement,
  thresholdPx = CHAT_SCROLL_NEAR_BOTTOM_PX,
): boolean {
  return chatScrollDistanceFromBottom(el) <= thresholdPx;
}

/** Scroll container to the transcript tail (instant, no animation). */
export function scrollChatToEnd(el: HTMLElement): void {
  if (Math.abs(chatScrollDistanceFromBottom(el)) > 0.5) el.scrollTop = el.scrollHeight;
}

/** Locate the reading anchor with logarithmic layout reads, even in long threads. */
export function chatTimelineAnchorIndex(root: HTMLElement): number {
  const rows = root.querySelectorAll<HTMLElement>('[data-chat-message-index]');
  if (!rows.length) return 0;
  const rect = root.getBoundingClientRect();
  const anchorY = rect.top + Math.min(180, rect.height * 0.35);
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (rows[mid].getBoundingClientRect().top <= anchorY) low = mid;
    else high = mid - 1;
  }
  const index = Number.parseInt(rows[low].dataset.chatMessageIndex ?? '', 10);
  return Number.isFinite(index) ? index : 0;
}

export function chatScrollBehavior(): ScrollBehavior {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

export function chatScrollTopInset(root: HTMLElement, extraPx = 16): number {
  const scrollPaddingTop = typeof window.getComputedStyle === 'function'
    ? Number.parseFloat(window.getComputedStyle(root).scrollPaddingTop) || 0
    : 0;
  return scrollPaddingTop + extraPx;
}

const FAST_JUMP_MAX_GLIDE_PX = 140;
const FAST_JUMP_MIN_DURATION_MS = 110;
const FAST_JUMP_MAX_DURATION_MS = 160;
const JUMP_CANCEL_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Snap near the target immediately for long jumps, then glide the final ~140px
 * in ~140ms so timeline navigation feels instant while keeping a subtle sense of motion.
 */
export function fastScrollChatTo(
  root: HTMLElement,
  targetTop: number,
  options?: {
    maxGlidePx?: number;
    entryDirection?: -1 | 1;
    onFinish?: () => void;
  },
): () => void {
  const maxTop = root.scrollHeight > root.clientHeight
    ? root.scrollHeight - root.clientHeight
    : Math.max(0, targetTop);
  const clampedTarget = Math.min(maxTop, Math.max(0, targetTop));
  const finishInstantly = () => {
    if (typeof root.scrollTo === 'function') {
      root.scrollTo({ top: clampedTarget, behavior: 'auto' });
    } else {
      root.scrollTop = clampedTarget;
    }
    resetChatReadingAnchor(root);
    options?.onFinish?.();
    return () => {};
  };

  if (chatScrollBehavior() === 'auto' || typeof window.requestAnimationFrame !== 'function') {
    return finishInstantly();
  }

  const maxGlide = Math.max(24, options?.maxGlidePx ?? FAST_JUMP_MAX_GLIDE_PX);
  const rawDelta = clampedTarget - root.scrollTop;
  let startTop: number;
  if (Math.abs(rawDelta) <= 1) {
    if (!options?.entryDirection) return finishInstantly();
    // After an instant virtual jump, offset slightly in the travel direction for a brief landing glide.
    startTop = Math.min(maxTop, Math.max(0, clampedTarget - options.entryDirection * maxGlide));
    if (Math.abs(clampedTarget - startTop) <= 1) return finishInstantly();
    root.scrollTop = startTop;
    resetChatReadingAnchor(root);
  } else if (Math.abs(rawDelta) > maxGlide) {
    startTop = Math.min(maxTop, Math.max(0, clampedTarget - Math.sign(rawDelta) * maxGlide));
    root.scrollTop = startTop;
    resetChatReadingAnchor(root);
  } else {
    startTop = root.scrollTop;
  }

  const distance = clampedTarget - startTop;
  const speed = getGlobalAnimationSpeed();
  const duration = Math.round(
    resolveScaledDuration(
      FAST_JUMP_MIN_DURATION_MS
        + Math.min(1, Math.abs(distance) / maxGlide) * (FAST_JUMP_MAX_DURATION_MS - FAST_JUMP_MIN_DURATION_MS),
      speed,
    ),
  );
  const startTime = performance.now();
  let frame = 0;
  let stopped = false;

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    if (frame) {
      window.cancelAnimationFrame(frame);
      frame = 0;
    }
    for (const eventName of JUMP_CANCEL_EVENTS) {
      root.removeEventListener?.(eventName, cancelOnInput);
    }
  };

  const cancelOnInput = () => {
    cleanup();
    options?.onFinish?.();
  };

  for (const eventName of JUMP_CANCEL_EVENTS) {
    root.addEventListener?.(eventName, cancelOnInput, { passive: true });
  }

  const step = (now: number) => {
    if (stopped) return;
    const progress = Math.min(1, Math.max(0, (now - startTime) / duration));
    const eased = 1 - (1 - progress) ** 3;
    if (progress >= 1) {
      cleanup();
      if (typeof root.scrollTo === 'function') {
        root.scrollTo({ top: clampedTarget, behavior: 'auto' });
      } else {
        root.scrollTop = clampedTarget;
      }
      resetChatReadingAnchor(root);
      options?.onFinish?.();
      return;
    }
    root.scrollTop = startTop + distance * eased;
    resetChatReadingAnchor(root);
    frame = window.requestAnimationFrame(step);
  };

  frame = window.requestAnimationFrame(step);
  return cleanup;
}

/**
 * Smoothly catches up to the transcript bottom with critically-damped spring physics.
 * When far above the tail (`> 5000px`), teleports to `3000px` above the bottom first
 * and launches the spring with `2 viewports/s` downward momentum so long-list return
 * feels immediate yet physically grounded.
 */
export function scrollChatToBottomWithMomentum(
  root: HTMLElement,
  options?: {
    onFinish?: () => void;
  },
): () => void {
  const getMaxTop = () => Math.max(0, root.scrollHeight - root.clientHeight);
  const initialMaxTop = getMaxTop();
  const rawDistance = initialMaxTop - root.scrollTop;

  const finishInstantly = () => {
    const endTop = getMaxTop();
    if (typeof root.scrollTo === 'function') {
      root.scrollTo({ top: endTop, behavior: 'auto' });
    } else {
      root.scrollTop = endTop;
    }
    options?.onFinish?.();
    return () => {};
  };

  if (rawDistance <= 1 || chatScrollBehavior() === 'auto' || typeof window.requestAnimationFrame !== 'function') {
    return finishInstantly();
  }

  const speed = getGlobalAnimationSpeed();
  let startTop = root.scrollTop;
  let initialVelocity = 0;
  if (rawDistance > CHAT_SCROLL_CATCH_UP_TRIGGER_PX) {
    startTop = Math.max(0, initialMaxTop - CHAT_SCROLL_CATCH_UP_DISTANCE_PX);
    root.scrollTop = startTop;
    initialVelocity =
      CHAT_SCROLL_CATCH_UP_VELOCITY_VIEWPORTS_PER_SECOND * Math.max(320, root.clientHeight) * speed;
  }

  const omega = Math.sqrt(CHAT_SCROLL_SPRING.stiffness / CHAT_SCROLL_SPRING.mass) * speed;
  const startDistance = Math.max(0, initialMaxTop - startTop);
  const startTime = performance.now();
  let frame = 0;
  let stopped = false;

  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    if (frame) {
      window.cancelAnimationFrame(frame);
      frame = 0;
    }
    for (const eventName of JUMP_CANCEL_EVENTS) {
      root.removeEventListener?.(eventName, cancelOnInput);
    }
  };

  const cancelOnInput = () => {
    cleanup();
    options?.onFinish?.();
  };

  for (const eventName of JUMP_CANCEL_EVENTS) {
    root.addEventListener?.(eventName, cancelOnInput, { passive: true });
  }

  const step = (now: number) => {
    if (stopped) return;
    const t = Math.max(0, (now - startTime) / 1000);
    const currentMaxTop = getMaxTop();
    // Critically damped spring u'' + 2ωu' + ω²u = 0 with u(0) = d, u'(0) = -v0:
    // u(t) = (d + (ω·d - v0)·t) * e^(-ωt)
    const decay = Math.exp(-omega * t);
    const remaining = Math.max(0, (startDistance + (omega * startDistance - initialVelocity) * t) * decay);
    if (remaining <= 0.75 || t > 3 / Math.max(speed, 0.1)) {
      cleanup();
      if (typeof root.scrollTo === 'function') {
        root.scrollTo({ top: currentMaxTop, behavior: 'auto' });
      } else {
        root.scrollTop = currentMaxTop;
      }
      options?.onFinish?.();
      return;
    }
    root.scrollTop = Math.min(currentMaxTop, Math.max(0, currentMaxTop - remaining));
    frame = window.requestAnimationFrame(step);
  };

  frame = window.requestAnimationFrame(step);
  return cleanup;
}
