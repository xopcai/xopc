import { XopcMobileTab } from './mobileTabNavigation';
import { XOPC_MOTION_EMPHASIS_MS } from './motionTokens';

export const UNREAD_SWIPE_ARM_DELAY_MS: number = 220;
export const UNREAD_SWIPE_PRESS_CANCEL_SLOP_VP: number = 10;
export const UNREAD_SWIPE_STRETCH_DEADZONE_VP: number = 4;
export const UNREAD_SWIPE_BREAK_DISTANCE_VP: number = 64;
export const UNREAD_SWIPE_REENTER_DISTANCE_VP: number = 48;
export const UNREAD_SWIPE_MAX_UPWARD_ANGLE_DEG: number = 55;
export const UNREAD_SWIPE_HORIZONTAL_DAMPING: number = 0.32;
export const UNREAD_SWIPE_MAX_HORIZONTAL_OFFSET_VP: number = 26;
export const UNREAD_SWIPE_MAX_VERTICAL_OFFSET_VP: number = 120;
export const UNREAD_SWIPE_TETHER_SNAP_MS: number = 90;
export const UNREAD_SWIPE_REBOUND_MS: number = 260;
export const UNREAD_SWIPE_BURST_MS: number = XOPC_MOTION_EMPHASIS_MS;
export const UNREAD_SWIPE_ARMED_LIFT_VP: number = 6;
export const UNREAD_SWIPE_ANCHOR_MAX_RADIUS_VP: number = 6.0;
export const UNREAD_SWIPE_ANCHOR_MIN_RADIUS_VP: number = 2.2;
export const UNREAD_SWIPE_BADGE_EQUIV_RADIUS_VP: number = 8.0;

export const UNREAD_BURST_ANGLE_JITTER: number[] = [0.11, -0.14, 0.08, -0.16, 0.13, -0.09, 0.15, -0.12];
export const UNREAD_BURST_TRAVEL_RADII: number[] = [28, 22, 33, 24, 30, 21, 34, 26];
export const UNREAD_BURST_BASE_RADII: number[] = [3.0, 2.1, 2.7, 2.3, 3.2, 1.9, 2.8, 2.2];

export type XopcUnreadSwipePhase =
  'idle'
  | 'pressing'
  | 'armed'
  | 'stretching'
  | 'thresholdReached'
  | 'rebounding'
  | 'burst';

export type XopcUnreadSwipeMoveSignal = 'none' | 'cancelled' | 'threshold_entered' | 'threshold_exited';
export type XopcUnreadSwipeEndAction = 'none' | 'tap' | 'rebound' | 'commit';

export interface XopcPoint2D {
  x: number;
  y: number;
}

export interface XopcUnreadTetherGeometry {
  o1: XopcPoint2D;
  o2: XopcPoint2D;
  r1: number;
  r2: number;
  a: XopcPoint2D;
  b: XopcPoint2D;
  c: XopcPoint2D;
  d: XopcPoint2D;
  control: XopcPoint2D;
  distance: number;
}

export interface XopcUnreadBurstDroplet {
  x: number;
  y: number;
  radius: number;
  alpha: number;
}

export interface XopcUnreadBurstRing {
  x: number;
  y: number;
  radius: number;
  lineWidth: number;
  alpha: number;
}

export interface XopcUnreadBurstFrame {
  progress: number;
  badgeScale: number;
  badgeAlpha: number;
  droplets: XopcUnreadBurstDroplet[];
  ring: XopcUnreadBurstRing;
}

export interface XopcUnreadSwipeEndResult {
  action: XopcUnreadSwipeEndAction;
  tab: XopcMobileTab;
  count: number;
}

export function isUnreadClearableTab(tab: XopcMobileTab): boolean {
  return tab === 'conversations' || tab === 'ada';
}

export function clampNumber(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function horizontalDampingVp(dx: number): number {
  return clampNumber(
    dx * UNREAD_SWIPE_HORIZONTAL_DAMPING,
    -UNREAD_SWIPE_MAX_HORIZONTAL_OFFSET_VP,
    UNREAD_SWIPE_MAX_HORIZONTAL_OFFSET_VP,
  );
}

export function verticalDampingVp(upwardDistance: number): number {
  const u = Math.max(0, upwardDistance);
  if (u <= UNREAD_SWIPE_BREAK_DISTANCE_VP) {
    return -(u * 0.82 - (u * u) / 640);
  }
  const offset = -(46.08 + (u - UNREAD_SWIPE_BREAK_DISTANCE_VP) * 0.85);
  return Math.max(-UNREAD_SWIPE_MAX_VERTICAL_OFFSET_VP, offset);
}

export function isWithinUpwardClearCone(dx: number, upwardDistance: number): boolean {
  if (upwardDistance <= 0) return false;
  const maxAbsDx = upwardDistance * Math.tan((UNREAD_SWIPE_MAX_UPWARD_ANGLE_DEG * Math.PI) / 180);
  return Math.abs(dx) <= maxAbsDx;
}

export function computeUnreadTetherGeometry(
  anchor: XopcPoint2D,
  badge: XopcPoint2D,
  decay: number = 1,
): XopcUnreadTetherGeometry | null {
  const clampedDecay = clampNumber(decay, 0, 1);
  if (clampedDecay <= 0.001) return null;
  const dx = badge.x - anchor.x;
  const dy = badge.y - anchor.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return null;
  const progress = clampNumber(dist / UNREAD_SWIPE_BREAK_DISTANCE_VP, 0, 1);
  const r1Base = Math.max(
    UNREAD_SWIPE_ANCHOR_MIN_RADIUS_VP,
    UNREAD_SWIPE_ANCHOR_MAX_RADIUS_VP * (1 - 0.65 * progress),
  );
  const r1 = r1Base * clampedDecay;
  const r2 = UNREAD_SWIPE_BADGE_EQUIV_RADIUS_VP * clampedDecay;
  const theta = Math.atan2(dy, dx);
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const a: XopcPoint2D = { x: anchor.x + r1 * sinT, y: anchor.y - r1 * cosT };
  const b: XopcPoint2D = { x: anchor.x - r1 * sinT, y: anchor.y + r1 * cosT };
  const c: XopcPoint2D = { x: badge.x - r2 * sinT, y: badge.y + r2 * cosT };
  const d: XopcPoint2D = { x: badge.x + r2 * sinT, y: badge.y - r2 * cosT };
  const control: XopcPoint2D = { x: anchor.x + 0.45 * dx, y: anchor.y + 0.45 * dy };
  return {
    o1: { x: anchor.x, y: anchor.y },
    o2: { x: badge.x, y: badge.y },
    r1,
    r2,
    a,
    b,
    c,
    d,
    control,
    distance: dist,
  };
}

export function computeUnreadBurstFrame(center: XopcPoint2D, progress: number): XopcUnreadBurstFrame {
  const t = clampNumber(progress, 0, 1);
  const ease = 1 - Math.pow(1 - t, 3);
  const popPhaseDuration = 110 / UNREAD_SWIPE_BURST_MS;
  const popT = clampNumber(t / popPhaseDuration, 0, 1);
  let badgeScale = 0;
  let badgeAlpha = 0;
  if (popT < 0.35) {
    const up = popT / 0.35;
    badgeScale = 1.18 + (1.32 - 1.18) * up;
    badgeAlpha = 1;
  } else if (popT < 1) {
    const down = (popT - 0.35) / 0.65;
    badgeScale = 1.32 * (1 - down);
    badgeAlpha = 1 - down;
  }

  const droplets: XopcUnreadBurstDroplet[] = [];
  for (let i = 0; i < 8; i++) {
    const angle = (2 * Math.PI * i) / 8 + UNREAD_BURST_ANGLE_JITTER[i];
    const dist = ease * UNREAD_BURST_TRAVEL_RADII[i];
    const radius = Math.max(0, UNREAD_BURST_BASE_RADII[i] * (1 - Math.pow(t, 1.4)));
    const alpha = Math.max(0, 1 - t * t);
    droplets.push({
      x: center.x + dist * Math.cos(angle),
      y: center.y + dist * Math.sin(angle),
      radius,
      alpha,
    });
  }

  const ring: XopcUnreadBurstRing = {
    x: center.x,
    y: center.y,
    radius: 10 + 20 * ease,
    lineWidth: Math.max(0, 1.6 * (1 - t)),
    alpha: Math.max(0, 0.36 * (1 - t)),
  };

  return {
    progress: t,
    badgeScale,
    badgeAlpha,
    droplets,
    ring,
  };
}

function reboundSpringProgress(t: number): number {
  const clamped = clampNumber(t, 0, 1);
  if (clamped <= 0) return 0;
  if (clamped >= 1) return 1;
  const raw = 1 - Math.exp(-6.2 * clamped) * (Math.cos(7.6 * clamped) + 0.45 * Math.sin(7.6 * clamped));
  return raw + (1 - raw) * clamped * clamped;
}

@ObservedV2
export class XopcUnreadSwipeState {
  @Trace phase: XopcUnreadSwipePhase = 'idle';
  @Trace activeTab: XopcMobileTab = '';
  @Trace badgeCount: number = 0;
  @Trace anchorX: number = 0;
  @Trace anchorY: number = 0;
  @Trace badgeX: number = 0;
  @Trace badgeY: number = 0;
  @Trace badgeScale: number = 1;
  @Trace stretchProgress: number = 0;
  @Trace tetherDecay: number = 0;
  @Trace tetherSnapped: boolean = false;
  @Trace burstProgress: number = 0;
  @Trace burstOriginX: number = 0;
  @Trace burstOriginY: number = 0;
  @Trace reboundProgress: number = 0;
  @Trace reboundStartX: number = 0;
  @Trace reboundStartY: number = 0;
  @Trace renderTick: number = 0;
  @Trace armedRevision: number = 0;
  @Trace thresholdRevision: number = 0;
  @Trace burstRevision: number = 0;

  private anchors: Map<string, XopcPoint2D> = new Map<string, XopcPoint2D>();
  private pressStartX: number = 0;
  private pressStartY: number = 0;
  private armedOriginX: number = 0;
  private armedOriginY: number = 0;
  private pressToken: number = 0;
  private reboundStartTetherDecay: number = 0;

  updateAnchor(tab: XopcMobileTab, x: number, y: number): void {
    if (!isUnreadClearableTab(tab)) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.anchors.set(tab, { x, y });
    if (this.activeTab === tab && this.phase === 'pressing') {
      this.anchorX = x;
      this.anchorY = y;
    }
  }

  anchorFor(tab: XopcMobileTab): XopcPoint2D | undefined {
    return this.anchors.get(tab);
  }

  updateLiveUnread(tab: XopcMobileTab, count: number): void {
    if (this.activeTab !== tab) return;
    if (this.phase === 'pressing' || this.phase === 'armed' || this.phase === 'stretching' || this.phase === 'thresholdReached') {
      const normalized = Math.max(0, count);
      if (normalized <= 0) {
        this.reset();
        return;
      }
      this.badgeCount = normalized;
    }
  }

  isDetached(tab: XopcMobileTab): boolean {
    if (this.activeTab !== tab) return false;
    return this.phase === 'armed'
      || this.phase === 'stretching'
      || this.phase === 'thresholdReached'
      || this.phase === 'rebounding'
      || this.phase === 'burst';
  }

  isOverlayActive(): boolean {
    return this.phase === 'armed'
      || this.phase === 'stretching'
      || this.phase === 'thresholdReached'
      || this.phase === 'rebounding'
      || this.phase === 'burst';
  }

  tabIconScale(tab: XopcMobileTab): number {
    if (this.activeTab !== tab) return 1;
    if (this.phase === 'armed') return 0.94;
    if (this.phase === 'stretching') return 0.94 + 0.04 * this.stretchProgress;
    if (this.phase === 'thresholdReached') return 0.98;
    return 1;
  }

  beginPress(tab: XopcMobileTab, count: number, touchX: number, touchY: number): number {
    if (!isUnreadClearableTab(tab) || count <= 0) return 0;
    this.reset();
    const token = ++this.pressToken;
    this.phase = 'pressing';
    this.activeTab = tab;
    this.badgeCount = count;
    this.pressStartX = touchX;
    this.pressStartY = touchY;
    const anchor = this.anchors.get(tab);
    if (anchor) {
      this.anchorX = anchor.x;
      this.anchorY = anchor.y;
    } else {
      this.anchorX = touchX;
      this.anchorY = touchY - 10;
    }
    return token;
  }

  armPress(token: number, touchX?: number, touchY?: number): boolean {
    if (this.phase !== 'pressing' || token !== this.pressToken) return false;
    const anchor = this.anchors.get(this.activeTab);
    if (anchor) {
      this.anchorX = anchor.x;
      this.anchorY = anchor.y;
    } else {
      this.anchorX = touchX !== undefined ? touchX : this.pressStartX;
      this.anchorY = (touchY !== undefined ? touchY : this.pressStartY) - 10;
    }
    this.armedOriginX = touchX !== undefined ? touchX : this.pressStartX;
    this.armedOriginY = touchY !== undefined ? touchY : this.pressStartY;
    this.phase = 'armed';
    this.badgeX = this.anchorX;
    this.badgeY = this.anchorY - UNREAD_SWIPE_ARMED_LIFT_VP;
    this.badgeScale = 1.14;
    this.stretchProgress = 0;
    this.tetherDecay = 0;
    this.tetherSnapped = false;
    this.armedRevision++;
    this.renderTick++;
    return true;
  }

  updateTouchMove(touchX: number, touchY: number): XopcUnreadSwipeMoveSignal {
    if (this.phase === 'pressing') {
      const moved = Math.hypot(touchX - this.pressStartX, touchY - this.pressStartY);
      if (moved > UNREAD_SWIPE_PRESS_CANCEL_SLOP_VP) {
        this.reset();
        return 'cancelled';
      }
      return 'none';
    }
    if (this.phase !== 'armed' && this.phase !== 'stretching' && this.phase !== 'thresholdReached') {
      return 'none';
    }

    const dx = touchX - this.armedOriginX;
    const dy = touchY - this.armedOriginY;
    const upward = Math.max(0, -dy);
    this.badgeX = this.anchorX + horizontalDampingVp(dx);
    this.badgeY = this.anchorY - UNREAD_SWIPE_ARMED_LIFT_VP + verticalDampingVp(upward);
    this.stretchProgress = clampNumber(upward / UNREAD_SWIPE_BREAK_DISTANCE_VP, 0, 1);

    if (this.phase === 'armed') {
      if (dy < -UNREAD_SWIPE_STRETCH_DEADZONE_VP) {
        this.phase = 'stretching';
        this.tetherDecay = 1;
        this.tetherSnapped = false;
      } else {
        this.renderTick++;
        return 'none';
      }
    }

    if (this.phase === 'stretching') {
      if (upward >= UNREAD_SWIPE_BREAK_DISTANCE_VP && isWithinUpwardClearCone(dx, upward)) {
        this.phase = 'thresholdReached';
        if (!this.tetherSnapped) {
          this.tetherSnapped = true;
        } else {
          this.tetherDecay = 0;
        }
        this.badgeScale = 1.18;
        this.thresholdRevision++;
        this.renderTick++;
        return 'threshold_entered';
      }
      if (!this.tetherSnapped) {
        this.tetherDecay = 1;
      } else {
        this.tetherDecay = 0;
      }
      this.badgeScale = 1.14;
      this.renderTick++;
      return 'none';
    }

    if (upward < UNREAD_SWIPE_REENTER_DISTANCE_VP || !isWithinUpwardClearCone(dx, upward)) {
      this.phase = 'stretching';
      this.tetherDecay = this.tetherSnapped ? 0 : 1;
      this.badgeScale = 1.14;
      this.renderTick++;
      return 'threshold_exited';
    }

    this.renderTick++;
    return 'none';
  }

  endTouch(reduceMotion: boolean = false): XopcUnreadSwipeEndResult {
    const tab = this.activeTab;
    const count = this.badgeCount;

    if (this.phase === 'pressing') {
      this.reset();
      return { action: 'tap', tab, count };
    }

    if (this.phase === 'armed' || this.phase === 'stretching') {
      if (reduceMotion) {
        this.reset();
      } else {
        this.phase = 'rebounding';
        this.reboundStartX = this.badgeX;
        this.reboundStartY = this.badgeY;
        this.reboundStartTetherDecay = this.tetherDecay;
        this.reboundProgress = 0;
        this.renderTick++;
      }
      return { action: 'rebound', tab, count };
    }

    if (this.phase === 'thresholdReached') {
      this.burstRevision++;
      if (reduceMotion) {
        this.reset();
      } else {
        this.phase = 'burst';
        this.burstOriginX = this.badgeX;
        this.burstOriginY = this.badgeY;
        this.burstProgress = 0;
        this.tetherDecay = 0;
        this.renderTick++;
      }
      return { action: 'commit', tab, count };
    }

    return { action: 'none', tab: '', count: 0 };
  }

  stepTetherSnap(progress: number): boolean {
    if (this.phase !== 'thresholdReached' || !this.tetherSnapped) return true;
    const t = clampNumber(progress, 0, 1);
    this.tetherDecay = 1 - t;
    this.renderTick++;
    return t >= 1;
  }

  stepRebound(progress: number): boolean {
    if (this.phase !== 'rebounding') return true;
    const t = clampNumber(progress, 0, 1);
    const spring = reboundSpringProgress(t);
    this.badgeX = this.reboundStartX + (this.anchorX - this.reboundStartX) * spring;
    this.badgeY = this.reboundStartY + (this.anchorY - this.reboundStartY) * spring;
    this.badgeScale = 1.14 + (1.0 - 1.14) * t;
    this.tetherDecay = this.reboundStartTetherDecay * Math.max(0, 1 - t * 1.6);
    this.reboundProgress = t;
    this.renderTick++;
    if (t >= 1) {
      this.reset();
      return true;
    }
    return false;
  }

  stepBurst(progress: number): boolean {
    if (this.phase !== 'burst') return true;
    const t = clampNumber(progress, 0, 1);
    this.burstProgress = t;
    this.renderTick++;
    if (t >= 1) {
      this.reset();
      return true;
    }
    return false;
  }

  reset(): void {
    this.pressToken++;
    this.phase = 'idle';
    this.activeTab = '';
    this.badgeCount = 0;
    this.badgeScale = 1;
    this.stretchProgress = 0;
    this.tetherDecay = 0;
    this.tetherSnapped = false;
    this.burstProgress = 0;
    this.reboundProgress = 0;
    this.reboundStartTetherDecay = 0;
    this.renderTick++;
  }
}
