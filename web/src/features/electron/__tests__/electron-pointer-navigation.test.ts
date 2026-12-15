// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createElectronPointerNavigationController,
  MOUSE_BUTTON_FALLBACK_DELAY_MS,
  SWIPE_IDLE_RESET_MS,
  SWIPE_POST_TRIGGER_COOLDOWN_MS,
  type SwipeNavigationFeedback,
} from '@/features/electron/electron-pointer-navigation';

function makeWheelEvent(init: Partial<WheelEventInit> & { target?: EventTarget } = {}): WheelEvent {
  const { target, ...wheelInit } = init;
  const event = new WheelEvent('wheel', {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    cancelable: true,
    ...wheelInit,
  });
  if (target) {
    Object.defineProperty(event, 'target', { value: target, configurable: true });
  }
  return event;
}

function makeMouseEvent(type: 'mousedown' | 'mouseup', button: number): MouseEvent {
  return new MouseEvent(type, { button, cancelable: true });
}

describe('createElectronPointerNavigationController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('triggers back and forward on macOS two-finger horizontal wheel swipes and suppresses momentum', () => {
    const onNavigate = vi.fn();
    const feedback: Array<SwipeNavigationFeedback | null> = [];
    const controller = createElectronPointerNavigationController({
      platform: 'darwin',
      canNavigate: () => true,
      onNavigate,
      onSwipeFeedback: (next) => feedback.push(next),
    });

    // Smooth two-finger swipe right (deltaX < 0) -> back (-1)
    controller.handleWheel(makeWheelEvent({ deltaX: -20, deltaY: 0 }));
    controller.handleWheel(makeWheelEvent({ deltaX: -36, deltaY: 1 }));
    controller.handleWheel(makeWheelEvent({ deltaX: -44, deltaY: 0 }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenLastCalledWith(-1);
    expect(feedback.some((f) => f?.direction === -1 && !f.committed)).toBe(true);
    expect(feedback.some((f) => f?.direction === -1 && f.committed)).toBe(true);

    // Trailing macOS inertial momentum events must not trigger a second back navigation.
    for (const dx of [-32, -24, -18, -14, -10, -8, -4]) {
      vi.advanceTimersByTime(16);
      controller.handleWheel(makeWheelEvent({ deltaX: dx, deltaY: 0 }));
    }
    expect(onNavigate).toHaveBeenCalledTimes(1);

    // Wait for gesture idle reset + cooldown, then swipe left (deltaX > 0) -> forward (1).
    vi.advanceTimersByTime(SWIPE_IDLE_RESET_MS + SWIPE_POST_TRIGGER_COOLDOWN_MS);
    controller.handleWheel(makeWheelEvent({ deltaX: 30, deltaY: 0 }));
    controller.handleWheel(makeWheelEvent({ deltaX: 36, deltaY: 0 }));
    controller.handleWheel(makeWheelEvent({ deltaX: 36, deltaY: 0 }));
    expect(onNavigate).toHaveBeenCalledTimes(2);
    expect(onNavigate).toHaveBeenLastCalledWith(1);

    controller.dispose();
  });

  it('ignores single discrete horizontal wheel ticks, vertical scrolling, and modifier-held wheel events', () => {
    const onNavigate = vi.fn();
    const controller = createElectronPointerNavigationController({
      platform: 'darwin',
      canNavigate: () => true,
      onNavigate,
    });

    // Single mouse tilt-wheel notch is clamped below threshold.
    controller.handleWheel(makeWheelEvent({ deltaX: -120, deltaY: 0 }));
    expect(onNavigate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SWIPE_IDLE_RESET_MS + 10);

    // Vertical scroll with slight horizontal drift must stay suppressed for the whole burst.
    controller.handleWheel(makeWheelEvent({ deltaX: -8, deltaY: 20 }));
    controller.handleWheel(makeWheelEvent({ deltaX: -45, deltaY: 0 }));
    controller.handleWheel(makeWheelEvent({ deltaX: -45, deltaY: 0 }));
    controller.handleWheel(makeWheelEvent({ deltaX: -45, deltaY: 0 }));
    expect(onNavigate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SWIPE_IDLE_RESET_MS + 10);

    // Shift+Wheel or Ctrl+Wheel (pinch zoom) must never navigate.
    controller.handleWheel(makeWheelEvent({ deltaX: -45, shiftKey: true }));
    controller.handleWheel(makeWheelEvent({ deltaX: -45, shiftKey: true }));
    controller.handleWheel(makeWheelEvent({ deltaX: -45, shiftKey: true }));
    expect(onNavigate).not.toHaveBeenCalled();

    controller.dispose();
  });

  it('does not hijack horizontal scrolling inside a scrollable ancestor until already at the scroll edge', () => {
    const onNavigate = vi.fn();
    const controller = createElectronPointerNavigationController({
      platform: 'darwin',
      canNavigate: () => true,
      onNavigate,
    });

    const scroller = document.createElement('div');
    scroller.style.overflowX = 'auto';
    Object.defineProperty(scroller, 'clientWidth', { value: 200, configurable: true });
    Object.defineProperty(scroller, 'scrollWidth', { value: 600, configurable: true });
    scroller.scrollLeft = 80;
    const child = document.createElement('span');
    scroller.appendChild(child);
    document.body.appendChild(scroller);

    try {
      // Mid-scroll container: suppresses the entire burst even after scrollLeft reaches 0.
      controller.handleWheel(makeWheelEvent({ deltaX: -40, target: child }));
      scroller.scrollLeft = 0;
      controller.handleWheel(makeWheelEvent({ deltaX: -40, target: child }));
      controller.handleWheel(makeWheelEvent({ deltaX: -40, target: child }));
      expect(onNavigate).not.toHaveBeenCalled();

      // After idle pause, starting a new swipe at scrollLeft === 0 navigates back.
      vi.advanceTimersByTime(SWIPE_IDLE_RESET_MS + 10);
      controller.handleWheel(makeWheelEvent({ deltaX: -40, target: child }));
      controller.handleWheel(makeWheelEvent({ deltaX: -40, target: child }));
      controller.handleWheel(makeWheelEvent({ deltaX: -40, target: child }));
      expect(onNavigate).toHaveBeenCalledTimes(1);
      expect(onNavigate).toHaveBeenCalledWith(-1);
    } finally {
      scroller.remove();
      controller.dispose();
    }
  });

  it('cancels swipe without navigating when user pulls back before threshold or history is unavailable', () => {
    const onNavigate = vi.fn();
    let canGoBack = true;
    const feedback: Array<SwipeNavigationFeedback | null> = [];
    const controller = createElectronPointerNavigationController({
      platform: 'darwin',
      canNavigate: (delta) => (delta < 0 ? canGoBack : false),
      onNavigate,
      onSwipeFeedback: (next) => feedback.push(next),
    });

    // Swipe partially then pull back.
    controller.handleWheel(makeWheelEvent({ deltaX: -30 }));
    controller.handleWheel(makeWheelEvent({ deltaX: 35 }));
    controller.handleWheel(makeWheelEvent({ deltaX: -48 }));
    controller.handleWheel(makeWheelEvent({ deltaX: -48 }));
    expect(onNavigate).not.toHaveBeenCalled();
    expect(feedback.at(-1)).toBeNull();

    vi.advanceTimersByTime(SWIPE_IDLE_RESET_MS + 10);
    canGoBack = false;
    controller.handleWheel(makeWheelEvent({ deltaX: -48 }));
    controller.handleWheel(makeWheelEvent({ deltaX: -48 }));
    controller.handleWheel(makeWheelEvent({ deltaX: -48 }));
    expect(onNavigate).not.toHaveBeenCalled();

    controller.dispose();
  });

  it('handles mouse side buttons immediately on macOS', () => {
    const onNavigate = vi.fn();
    const controller = createElectronPointerNavigationController({
      platform: 'darwin',
      canNavigate: () => true,
      onNavigate,
    });

    const down = makeMouseEvent('mousedown', 3);
    controller.handleMouseDown(down);
    expect(down.defaultPrevented).toBe(true);

    const upBack = makeMouseEvent('mouseup', 3);
    controller.handleMouseUp(upBack);
    expect(upBack.defaultPrevented).toBe(true);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenLastCalledWith(-1);

    controller.handleMouseUp(makeMouseEvent('mouseup', 4));
    expect(onNavigate).toHaveBeenCalledTimes(2);
    expect(onNavigate).toHaveBeenLastCalledWith(1);

    controller.dispose();
  });

  it('deduplicates Windows/Linux mouse side buttons with app-command in either order and falls back when app-command is absent', () => {
    const onNavigate = vi.fn();
    const controller = createElectronPointerNavigationController({
      platform: 'win32',
      canNavigate: () => true,
      onNavigate,
    });

    // Case 1: mouseup arrives first, then app-command arrives 5ms later -> single navigation.
    controller.handleMouseUp(makeMouseEvent('mouseup', 3));
    vi.advanceTimersByTime(5);
    controller.handleExternalNavigation(-1);
    vi.advanceTimersByTime(MOUSE_BUTTON_FALLBACK_DELAY_MS + 20);
    expect(onNavigate).toHaveBeenCalledTimes(1);

    // Case 2: app-command arrives first, then mouseup arrives 5ms later -> single navigation.
    vi.advanceTimersByTime(100);
    controller.handleExternalNavigation(1);
    vi.advanceTimersByTime(5);
    controller.handleMouseUp(makeMouseEvent('mouseup', 4));
    vi.advanceTimersByTime(MOUSE_BUTTON_FALLBACK_DELAY_MS + 20);
    expect(onNavigate).toHaveBeenCalledTimes(2);
    expect(onNavigate).toHaveBeenLastCalledWith(1);

    // Case 3: mouseup arrives without app-command (e.g. Wayland/custom driver) -> fallback fires.
    vi.advanceTimersByTime(100);
    controller.handleMouseUp(makeMouseEvent('mouseup', 3));
    expect(onNavigate).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(MOUSE_BUTTON_FALLBACK_DELAY_MS);
    expect(onNavigate).toHaveBeenCalledTimes(3);
    expect(onNavigate).toHaveBeenLastCalledWith(-1);

    controller.dispose();
  });
});
