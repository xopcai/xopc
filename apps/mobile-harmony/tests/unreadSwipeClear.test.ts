import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@kit.ArkUI', () => ({
  curves: {
    cubicBezierCurve: () => ({ curve: 'bezier' }),
    interpolatingSpring: () => ({ curve: 'spring' }),
  },
}));

vi.hoisted(() => {
  Object.assign(globalThis, {
    ObservedV2: (value: unknown) => value,
    Trace: () => undefined,
  });
});

import { XOPC_MOTION_EMPHASIS_MS } from '../entry/src/main/ets/common/motionTokens.ets';
import {
  computeUnreadBurstFrame,
  computeUnreadTetherGeometry,
  horizontalDampingVp,
  isUnreadClearableTab,
  isWithinUpwardClearCone,
  UNREAD_BURST_ANGLE_JITTER,
  UNREAD_BURST_BASE_RADII,
  UNREAD_BURST_TRAVEL_RADII,
  UNREAD_SWIPE_ARM_DELAY_MS,
  UNREAD_SWIPE_BREAK_DISTANCE_VP,
  UNREAD_SWIPE_BURST_MS,
  UNREAD_SWIPE_HORIZONTAL_DAMPING,
  UNREAD_SWIPE_MAX_UPWARD_ANGLE_DEG,
  UNREAD_SWIPE_PRESS_CANCEL_SLOP_VP,
  UNREAD_SWIPE_REENTER_DISTANCE_VP,
  UNREAD_SWIPE_STRETCH_DEADZONE_VP,
  UNREAD_SWIPE_TETHER_SNAP_MS,
  verticalDampingVp,
  XopcUnreadSwipeState,
} from '../entry/src/main/ets/common/unreadSwipeClear.ets';

describe('HarmonyOS unread swipe-clear geometry & state machine', () => {
  it('matches cross-platform constants and damping formulas', () => {
    expect(UNREAD_SWIPE_ARM_DELAY_MS).toBe(220);
    expect(UNREAD_SWIPE_PRESS_CANCEL_SLOP_VP).toBe(10);
    expect(UNREAD_SWIPE_STRETCH_DEADZONE_VP).toBe(4);
    expect(UNREAD_SWIPE_BREAK_DISTANCE_VP).toBe(64);
    expect(UNREAD_SWIPE_REENTER_DISTANCE_VP).toBe(48);
    expect(UNREAD_SWIPE_MAX_UPWARD_ANGLE_DEG).toBe(55);
    expect(UNREAD_SWIPE_HORIZONTAL_DAMPING).toBe(0.32);
    expect(UNREAD_SWIPE_TETHER_SNAP_MS).toBe(90);
    expect(UNREAD_SWIPE_BURST_MS).toBe(XOPC_MOTION_EMPHASIS_MS);
    expect(UNREAD_SWIPE_BURST_MS).toBe(280);

    // Horizontal damping: 0.32x clamped to [-26, 26]
    expect(horizontalDampingVp(0)).toBe(0);
    expect(horizontalDampingVp(25)).toBeCloseTo(8, 6);
    expect(horizontalDampingVp(200)).toBe(26);
    expect(horizontalDampingVp(-200)).toBe(-26);

    // Vertical rubber-band damping: continuous at u = 64 (-46.08) and clamped at -120
    expect(verticalDampingVp(0)).toBeCloseTo(0, 6);
    expect(verticalDampingVp(-20)).toBeCloseTo(0, 6);
    expect(verticalDampingVp(32)).toBeCloseTo(-(32 * 0.82 - (32 * 32) / 640), 6);
    expect(verticalDampingVp(64)).toBeCloseTo(-46.08, 6);
    expect(verticalDampingVp(84)).toBeCloseTo(-(46.08 + 20 * 0.85), 6);
    expect(verticalDampingVp(500)).toBe(-120);
  });

  it('enforces the upward ±55 degree clear cone', () => {
    expect(isWithinUpwardClearCone(0, 64)).toBe(true);
    expect(isWithinUpwardClearCone(0, 0)).toBe(false);
    expect(isWithinUpwardClearCone(0, -10)).toBe(false);
    const limitAt64 = 64 * Math.tan((55 * Math.PI) / 180);
    expect(isWithinUpwardClearCone(limitAt64 - 0.5, 64)).toBe(true);
    expect(isWithinUpwardClearCone(-(limitAt64 - 0.5), 64)).toBe(true);
    expect(isWithinUpwardClearCone(limitAt64 + 0.5, 64)).toBe(false);
  });

  it('computes symmetric quadratic Bezier tether geometry and shrinks anchor radius', () => {
    expect(computeUnreadTetherGeometry({ x: 100, y: 700 }, { x: 100, y: 700 }, 1)).toBeNull();
    expect(computeUnreadTetherGeometry({ x: 100, y: 700 }, { x: 100, y: 650 }, 0)).toBeNull();

    const mid = computeUnreadTetherGeometry({ x: 100, y: 700 }, { x: 100, y: 668 }, 1)!;
    expect(mid.distance).toBeCloseTo(32, 6);
    expect(mid.r1).toBeCloseTo(6.0 * (1 - 0.65 * 0.5), 6);
    expect(mid.r2).toBeCloseTo(8.0, 6);
    expect(mid.control.x).toBeCloseTo(100, 6);
    expect(mid.control.y).toBeCloseTo(700 + 0.45 * -32, 6);
    // Vertical upward pull: tangents sit symmetrically on left/right of x = 100
    expect(mid.a.x).toBeCloseTo(100 - mid.r1, 6);
    expect(mid.b.x).toBeCloseTo(100 + mid.r1, 6);
    expect(mid.d.x).toBeCloseTo(100 - mid.r2, 6);
    expect(mid.c.x).toBeCloseTo(100 + mid.r2, 6);

    const stretched = computeUnreadTetherGeometry({ x: 100, y: 700 }, { x: 100, y: 620 }, 1)!;
    expect(stretched.r1).toBeCloseTo(2.2, 6);

    const decayed = computeUnreadTetherGeometry({ x: 100, y: 700 }, { x: 100, y: 636 }, 0.5)!;
    expect(decayed.r1).toBeCloseTo(2.2 * 0.5, 6);
    expect(decayed.r2).toBeCloseTo(4.0, 6);
  });

  it('interpolates 8 deterministic droplets and 1 soft ring for burst frames', () => {
    expect(UNREAD_BURST_TRAVEL_RADII).toEqual([28, 22, 33, 24, 30, 21, 34, 26]);
    expect(UNREAD_BURST_BASE_RADII).toEqual([3.0, 2.1, 2.7, 2.3, 3.2, 1.9, 2.8, 2.2]);

    const start = computeUnreadBurstFrame({ x: 120, y: 580 }, 0);
    expect(start.droplets).toHaveLength(8);
    expect(start.badgeScale).toBeCloseTo(1.18, 6);
    expect(start.badgeAlpha).toBeCloseTo(1, 6);
    expect(start.ring.radius).toBeCloseTo(10, 6);
    expect(start.ring.lineWidth).toBeCloseTo(1.6, 6);
    expect(start.ring.alpha).toBeCloseTo(0.36, 6);
    for (let i = 0; i < 8; i++) {
      expect(start.droplets[i].x).toBeCloseTo(120, 6);
      expect(start.droplets[i].y).toBeCloseTo(580, 6);
      expect(start.droplets[i].radius).toBeCloseTo(UNREAD_BURST_BASE_RADII[i], 6);
      expect(start.droplets[i].alpha).toBeCloseTo(1, 6);
    }

    const half = computeUnreadBurstFrame({ x: 120, y: 580 }, 0.5);
    const easeHalf = 1 - Math.pow(0.5, 3);
    expect(half.ring.radius).toBeCloseTo(10 + 20 * easeHalf, 6);
    expect(half.ring.lineWidth).toBeCloseTo(0.8, 6);
    expect(half.ring.alpha).toBeCloseTo(0.18, 6);
    expect(half.badgeAlpha).toBe(0);
    for (let i = 0; i < 8; i++) {
      const angle = (2 * Math.PI * i) / 8 + UNREAD_BURST_ANGLE_JITTER[i];
      const expectedDist = easeHalf * UNREAD_BURST_TRAVEL_RADII[i];
      expect(half.droplets[i].x).toBeCloseTo(120 + expectedDist * Math.cos(angle), 6);
      expect(half.droplets[i].y).toBeCloseTo(580 + expectedDist * Math.sin(angle), 6);
      expect(half.droplets[i].radius).toBeCloseTo(UNREAD_BURST_BASE_RADII[i] * (1 - Math.pow(0.5, 1.4)), 6);
      expect(half.droplets[i].alpha).toBeCloseTo(0.75, 6);
    }

    const end = computeUnreadBurstFrame({ x: 120, y: 580 }, 1);
    expect(end.ring.radius).toBeCloseTo(30, 6);
    expect(end.ring.lineWidth).toBe(0);
    expect(end.ring.alpha).toBe(0);
    for (const droplet of end.droplets) {
      expect(droplet.radius).toBe(0);
      expect(droplet.alpha).toBe(0);
    }
  });

  it('only allows conversations and ada tabs with unread > 0', () => {
    expect(isUnreadClearableTab('conversations')).toBe(true);
    expect(isUnreadClearableTab('ada')).toBe(true);
    expect(isUnreadClearableTab('workbench')).toBe(false);
    expect(isUnreadClearableTab('more')).toBe(false);

    const state = new XopcUnreadSwipeState();
    expect(state.beginPress('workbench', 5, 200, 760)).toBe(0);
    expect(state.beginPress('conversations', 0, 100, 760)).toBe(0);
    expect(state.phase).toBe('idle');
  });

  it('handles short taps and slop cancellation before arming', () => {
    const state = new XopcUnreadSwipeState();
    state.updateAnchor('conversations', 88, 752);

    const tapToken = state.beginPress('conversations', 3, 80, 760);
    expect(tapToken).toBeGreaterThan(0);
    expect(state.phase).toBe('pressing');
    expect(state.isOverlayActive()).toBe(false);
    const tapResult = state.endTouch(false);
    expect(tapResult).toEqual({ action: 'tap', tab: 'conversations', count: 3 });
    expect(state.phase).toBe('idle');
    expect(state.armPress(tapToken)).toBe(false);

    const slopToken = state.beginPress('conversations', 3, 80, 760);
    expect(state.updateTouchMove(85, 760)).toBe('none');
    expect(state.updateTouchMove(95, 760)).toBe('cancelled');
    expect(state.phase).toBe('idle');
    expect(state.armPress(slopToken)).toBe(false);
  });

  it('drives arm -> stretch -> hysteresis threshold -> commit -> burst lifecycle', () => {
    const state = new XopcUnreadSwipeState();
    state.updateAnchor('conversations', 88, 752);

    const token = state.beginPress('conversations', 4, 80, 760);
    expect(state.armPress(token, 80, 760)).toBe(true);
    expect(state.phase).toBe('armed');
    expect(state.isOverlayActive()).toBe(true);
    expect(state.isDetached('conversations')).toBe(true);
    expect(state.tabIconScale('conversations')).toBeCloseTo(0.94, 6);
    expect(state.badgeY).toBeCloseTo(746, 6);

    // Deadzone (3vp) keeps armed
    expect(state.updateTouchMove(80, 757)).toBe('none');
    expect(state.phase).toBe('armed');

    // Past deadzone (30vp up) enters stretching
    expect(state.updateTouchMove(80, 730)).toBe('none');
    expect(state.phase).toBe('stretching');
    expect(state.tetherDecay).toBe(1);

    // Live unread arrives mid-drag
    state.updateLiveUnread('conversations', 6);
    expect(state.badgeCount).toBe(6);

    // Cross break threshold (64vp up)
    expect(state.updateTouchMove(80, 696)).toBe('threshold_entered');
    expect(state.phase).toBe('thresholdReached');
    expect(state.tetherSnapped).toBe(true);
    expect(state.stepTetherSnap(0.5)).toBe(false);
    expect(state.tetherDecay).toBeCloseTo(0.5, 6);
    expect(state.stepTetherSnap(1)).toBe(true);
    expect(state.tetherDecay).toBe(0);

    // Hysteresis band: pulling back to 52vp stays thresholdReached
    expect(state.updateTouchMove(80, 708)).toBe('none');
    expect(state.phase).toBe('thresholdReached');

    // Below 48vp reenter distance exits back to stretching without flashing broken tether back
    expect(state.updateTouchMove(80, 713)).toBe('threshold_exited');
    expect(state.phase).toBe('stretching');
    expect(state.tetherSnapped).toBe(true);
    expect(state.tetherDecay).toBe(0);

    // Swipe back above 64vp and release -> commits and enters burst (badge stays detached during burst)
    expect(state.updateTouchMove(80, 690)).toBe('threshold_entered');
    const commit = state.endTouch(false);
    expect(commit).toEqual({ action: 'commit', tab: 'conversations', count: 6 });
    expect(state.phase).toBe('burst');
    expect(state.isOverlayActive()).toBe(true);
    expect(state.isDetached('conversations')).toBe(true);
    expect(state.stepBurst(0.5)).toBe(false);
    expect(state.burstProgress).toBe(0.5);
    expect(state.stepBurst(1)).toBe(true);
    expect(state.phase).toBe('idle');
    expect(state.isOverlayActive()).toBe(false);
  });

  it('rebounds smoothly on cancel release and respects reduceMotion', () => {
    const state = new XopcUnreadSwipeState();
    state.updateAnchor('ada', 160, 752);

    const token = state.beginPress('ada', 2, 160, 760);
    state.armPress(token, 160, 760);
    state.updateTouchMove(160, 725);
    expect(state.phase).toBe('stretching');

    const rebound = state.endTouch(false);
    expect(rebound).toEqual({ action: 'rebound', tab: 'ada', count: 2 });
    expect(state.phase).toBe('rebounding');
    expect(state.stepRebound(0.5)).toBe(false);
    expect(state.stepRebound(1)).toBe(true);
    expect(state.phase).toBe('idle');

    // With reduceMotion = true, commit immediately resets without burst phase
    const token2 = state.beginPress('ada', 2, 160, 760);
    state.armPress(token2, 160, 760);
    state.updateTouchMove(160, 690);
    const reducedCommit = state.endTouch(true);
    expect(reducedCommit).toEqual({ action: 'commit', tab: 'ada', count: 2 });
    expect(state.phase).toBe('idle');
  });

  it('keeps the full-screen overlay out of the idle hit path and avoids a touchable ArkUI wrapper', () => {
    const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');
    const overlay = readFileSync(new URL('../entry/src/main/ets/view/UnreadClearOverlay.ets', import.meta.url), 'utf8');

    expect(home).not.toMatch(/XopcUnreadClearOverlay\(\{[^}]*\}\)\s*\./);
    expect(overlay).toMatch(/if \(this\.swipeState\.isOverlayActive\(\)\) \{\s*Stack\(/);
    expect(overlay).toMatch(/\.zIndex\(80\)[^{}]*\.hitTestBehavior\(HitTestMode\.None\)/);
  });

  it('wires FloatingTabBar, UnreadClearOverlay, and HomeView cleanly without violating guard rails', () => {
    const tabBar = readFileSync(new URL('../entry/src/main/ets/view/FloatingTabBar.ets', import.meta.url), 'utf8');
    const overlay = readFileSync(new URL('../entry/src/main/ets/view/UnreadClearOverlay.ets', import.meta.url), 'utf8');
    const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');

    expect(tabBar).toContain('onLongPressTab');
    expect(tabBar).toContain('onClearUnread');
    expect(tabBar).toContain('swipeState');
    expect(overlay).toContain('XopcUnreadClearOverlay');
    expect(overlay).toContain('HitTestMode.None');
    expect(overlay).toContain('quadraticCurveTo');
    // Guard against ArkUI V2 @Builder pass-by-value freezing tab badge counts after unread clears.
    expect(tabBar).toContain('if (this.badgeCountForTab(tab) > 0)');
    expect(tabBar).toContain('Text(this.badgeText(this.badgeCountForTab(tab)))');
    expect(tabBar).not.toMatch(/this\.(?:tabBadge|iconTabContent|iconTab)\([^)]*this\.(?:conversationsUnread|assistantUnread|pendingAttention)/);
    expect(overlay).not.toMatch(/['"]#[0-9a-fA-F]{6,8}['"]/);
    expect(home).toContain('XopcUnreadClearOverlay(');
    expect(home).toContain('handleClearTabUnread(');
    expect(home).toContain('markAssistantAllRead()');
  });
});
