import { displaySync } from '@kit.ArkGraphics2D';
import {
  XOPC_MOTION_EXIT_MS,
  XOPC_MOTION_MICRO_MS,
  xopcMotionDuration,
  xopcStandardCurve,
} from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  clampNumber,
  computeUnreadBurstFrame,
  computeUnreadTetherGeometry,
  UNREAD_SWIPE_BURST_MS,
  UNREAD_SWIPE_REBOUND_MS,
  UNREAD_SWIPE_TETHER_SNAP_MS,
  XopcUnreadSwipeState,
} from '../common/unreadSwipeClear';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';

type OverlayAnimMode = 'none' | 'tetherSnap' | 'rebound' | 'burst';

interface RgbChannels {
  r: number;
  g: number;
  b: number;
}

@ComponentV2
export struct XopcUnreadClearOverlay {
  @Param swipeState: XopcUnreadSwipeState = new XopcUnreadSwipeState();
  @Param assistantName: string = 'Ada';
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local private overlayOriginX: number = 0;
  @Local private overlayOriginY: number = 0;
  @Local private overlayWidth: number = 0;
  @Local private overlayHeight: number = 0;

  private canvasSettings: RenderingContextSettings = new RenderingContextSettings(true);
  private canvasContext: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.canvasSettings);
  private canvasReady: boolean = false;
  private frameDriver: displaySync.DisplaySync | null = null;
  private fallbackTimer: number = -1;
  private animMode: OverlayAnimMode = 'none';
  private animStartMs: number = 0;
  private animDurationMs: number = 0;

  aboutToDisappear(): void {
    this.stopFrameDriver();
  }

  @Monitor('swipeState.phase', 'swipeState.tetherSnapped', 'swipeState.thresholdRevision', 'swipeState.burstRevision')
  onPhaseTransition(): void {
    const phase = this.swipeState.phase;
    if (phase === 'burst') {
      const duration = xopcMotionDuration(UNREAD_SWIPE_BURST_MS, this.layout.reduceMotion);
      if (duration <= 0) {
        this.stopFrameDriver();
        this.swipeState.reset();
        this.clearCanvas();
        return;
      }
      this.startFrameAnimation('burst', duration);
      return;
    }
    if (phase === 'rebounding') {
      const duration = xopcMotionDuration(UNREAD_SWIPE_REBOUND_MS, this.layout.reduceMotion);
      if (duration <= 0) {
        this.stopFrameDriver();
        this.swipeState.reset();
        this.clearCanvas();
        return;
      }
      this.startFrameAnimation('rebound', duration);
      return;
    }
    if (phase === 'thresholdReached' && this.swipeState.tetherSnapped && this.swipeState.tetherDecay > 0.001) {
      const duration = xopcMotionDuration(UNREAD_SWIPE_TETHER_SNAP_MS, this.layout.reduceMotion);
      if (duration <= 0) {
        this.stopFrameDriver();
        this.swipeState.stepTetherSnap(1);
        this.drawCanvas();
        return;
      }
      this.startFrameAnimation('tetherSnap', duration);
      return;
    }
    this.stopFrameDriver();
    if (phase === 'idle' || phase === 'pressing') {
      this.clearCanvas();
      this.canvasReady = false;
    } else {
      this.drawCanvas();
    }
  }

  @Monitor('swipeState.renderTick', 'colors.accent', 'colors.light', 'colors.scheme')
  onRenderTick(): void {
    if (!this.swipeState.isOverlayActive()) {
      this.clearCanvas();
      return;
    }
    this.drawCanvas();
  }

  private startFrameAnimation(mode: OverlayAnimMode, durationMs: number): void {
    this.stopFrameDriver();
    this.animMode = mode;
    this.animStartMs = Date.now();
    this.animDurationMs = durationMs;
    this.drawCanvas();
    try {
      const driver = displaySync.create();
      driver.setExpectedFrameRateRange({ expected: 120, min: 60, max: 120 });
      driver.on('frame', (_info: displaySync.IntervalInfo): void => {
        this.onAnimationFrame();
      });
      driver.start();
      this.frameDriver = driver;
    } catch (_) {
      this.fallbackTimer = setInterval((): void => {
        this.onAnimationFrame();
      }, 16);
    }
  }

  private stopFrameDriver(): void {
    this.animMode = 'none';
    if (this.frameDriver) {
      try {
        this.frameDriver.off('frame');
        this.frameDriver.stop();
      } catch (_) {}
      this.frameDriver = null;
    }
    if (this.fallbackTimer !== -1) {
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = -1;
    }
  }

  private onAnimationFrame(): void {
    if (this.animMode === 'none') {
      this.stopFrameDriver();
      return;
    }
    const elapsed = Math.max(0, Date.now() - this.animStartMs);
    const progress = this.animDurationMs > 0 ? clampNumber(elapsed / this.animDurationMs, 0, 1) : 1;
    let done = false;
    if (this.animMode === 'tetherSnap') {
      done = this.swipeState.stepTetherSnap(progress);
    } else if (this.animMode === 'rebound') {
      done = this.swipeState.stepRebound(progress);
    } else if (this.animMode === 'burst') {
      done = this.swipeState.stepBurst(progress);
    }
    this.drawCanvas();
    if (done) {
      this.stopFrameDriver();
      if (!this.swipeState.isOverlayActive()) {
        this.clearCanvas();
      }
    }
  }

  private resolveAccentRgb(): RgbChannels | null {
    try {
      const raw = this.getUIContext().getHostContext()?.resourceManager.getColorSync(this.colors.accent);
      if (raw === undefined) return null;
      const argb = raw >>> 0;
      return {
        r: (argb >> 16) & 0xff,
        g: (argb >> 8) & 0xff,
        b: argb & 0xff,
      };
    } catch (_) {
      return null;
    }
  }

  private rgbaString(rgb: RgbChannels, alpha: number): string {
    const clamped = clampNumber(alpha, 0, 1);
    return 'rgba(' + rgb.r.toString() + ',' + rgb.g.toString() + ',' + rgb.b.toString() + ',' + clamped.toFixed(3) + ')';
  }

  private clearCanvas(): void {
    if (!this.canvasReady) return;
    const width = Math.max(this.overlayWidth, this.canvasContext.width);
    const height = Math.max(this.overlayHeight, this.canvasContext.height);
    if (width > 0 && height > 0) {
      this.canvasContext.clearRect(0, 0, width, height);
    }
  }

  private drawCanvas(): void {
    if (!this.canvasReady) return;
    const ctx = this.canvasContext;
    const width = Math.max(this.overlayWidth, ctx.width);
    const height = Math.max(this.overlayHeight, ctx.height);
    if (width <= 0 || height <= 0) return;
    ctx.clearRect(0, 0, width, height);

    const phase = this.swipeState.phase;
    if (!this.swipeState.isOverlayActive()) return;

    const rgb = this.resolveAccentRgb();
    if (!rgb) return;

    const ox = this.overlayOriginX;
    const oy = this.overlayOriginY;

    if (!this.layout.reduceMotion && this.swipeState.tetherDecay > 0.001 &&
      (phase === 'stretching' || phase === 'thresholdReached' || phase === 'rebounding')) {
      const tether = computeUnreadTetherGeometry(
        { x: this.swipeState.anchorX - ox, y: this.swipeState.anchorY - oy },
        { x: this.swipeState.badgeX - ox, y: this.swipeState.badgeY - oy },
        this.swipeState.tetherDecay,
      );
      if (tether) {
        ctx.fillStyle = this.rgbaString(rgb, 1);
        ctx.beginPath();
        ctx.arc(tether.o1.x, tether.o1.y, tether.r1, 0, Math.PI * 2);
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(tether.a.x, tether.a.y);
        ctx.quadraticCurveTo(tether.control.x, tether.control.y, tether.d.x, tether.d.y);
        ctx.lineTo(tether.c.x, tether.c.y);
        ctx.quadraticCurveTo(tether.control.x, tether.control.y, tether.b.x, tether.b.y);
        ctx.closePath();
        ctx.fill();
      }
    }

    if (phase === 'armed' || phase === 'stretching' || phase === 'thresholdReached') {
      const bx = this.swipeState.badgeX - ox;
      const by = this.swipeState.badgeY - oy;
      const haloRadius = phase === 'thresholdReached' ? 20 : 16;
      const haloAlpha = phase === 'thresholdReached' ? 0.22 : 0.14;
      ctx.fillStyle = this.rgbaString(rgb, haloAlpha);
      ctx.beginPath();
      ctx.arc(bx, by, haloRadius, 0, Math.PI * 2);
      ctx.fill();
    }

    if (!this.layout.reduceMotion && phase === 'burst') {
      const frame = computeUnreadBurstFrame(
        { x: this.swipeState.burstOriginX - ox, y: this.swipeState.burstOriginY - oy },
        this.swipeState.burstProgress,
      );
      if (frame.ring.alpha > 0.005 && frame.ring.lineWidth > 0.05) {
        ctx.beginPath();
        ctx.arc(frame.ring.x, frame.ring.y, frame.ring.radius, 0, Math.PI * 2);
        ctx.lineWidth = frame.ring.lineWidth;
        ctx.strokeStyle = this.rgbaString(rgb, frame.ring.alpha);
        ctx.stroke();
      }
      for (let i = 0; i < frame.droplets.length; i++) {
        const droplet = frame.droplets[i];
        if (droplet.radius > 0.1 && droplet.alpha > 0.005) {
          ctx.beginPath();
          ctx.arc(droplet.x, droplet.y, droplet.radius, 0, Math.PI * 2);
          ctx.fillStyle = this.rgbaString(rgb, droplet.alpha);
          ctx.fill();
        }
      }
    }
  }

  private badgeLabel(): string {
    const count = this.swipeState.badgeCount;
    return count > 99 ? '99+' : count.toString();
  }

  private hintText(): string {
    const isZh = appSettings.effectiveLanguage().startsWith('zh');
    if (this.swipeState.phase !== 'thresholdReached') {
      return isZh ? '上滑清除未读' : 'Swipe up to clear';
    }
    if (this.swipeState.activeTab === 'ada') {
      const trimmed = this.assistantName.trim();
      const name = trimmed.length > 0 ? trimmed : 'Ada';
      return isZh ? '松手清除 ' + name + ' 未读' : 'Release to clear ' + name + ' unread';
    }
    const countText = this.badgeLabel();
    return isZh ? '松手清除 ' + countText + ' 条未读' : 'Release to clear ' + countText + ' unread';
  }

  private showHintCapsule(): boolean {
    const phase = this.swipeState.phase;
    return phase === 'armed' || phase === 'stretching' || phase === 'thresholdReached';
  }

  private showFloatingBadge(): boolean {
    const phase = this.swipeState.phase;
    if (phase === 'armed' || phase === 'stretching' || phase === 'thresholdReached' || phase === 'rebounding') {
      return this.swipeState.badgeCount > 0;
    }
    if (phase === 'burst') {
      const frame = computeUnreadBurstFrame({ x: 0, y: 0 }, this.swipeState.burstProgress);
      return frame.badgeAlpha > 0.02 && this.swipeState.badgeCount > 0;
    }
    return false;
  }

  private floatingBadgeScale(): number {
    if (this.swipeState.phase === 'burst') {
      return computeUnreadBurstFrame({ x: 0, y: 0 }, this.swipeState.burstProgress).badgeScale;
    }
    return this.swipeState.badgeScale;
  }

  private floatingBadgeOpacity(): number {
    if (this.swipeState.phase === 'burst') {
      return computeUnreadBurstFrame({ x: 0, y: 0 }, this.swipeState.burstProgress).badgeAlpha;
    }
    return 1;
  }

  private floatingBadgeX(): number {
    const x = this.swipeState.phase === 'burst' ? this.swipeState.burstOriginX : this.swipeState.badgeX;
    return x - this.overlayOriginX;
  }

  private floatingBadgeY(): number {
    const y = this.swipeState.phase === 'burst' ? this.swipeState.burstOriginY : this.swipeState.badgeY;
    return y - this.overlayOriginY;
  }

  private hintCenterX(): number {
    const raw = this.swipeState.badgeX - this.overlayOriginX;
    const margin = 96;
    const maxX = Math.max(margin, this.overlayWidth - margin);
    return clampNumber(raw, margin, maxX);
  }

  private hintBottomY(): number {
    const baseY = this.swipeState.badgeY - this.overlayOriginY;
    return Math.max(48, baseY - 28 - this.swipeState.stretchProgress * 6);
  }

  build() {
    if (this.swipeState.isOverlayActive()) {
      Stack({ alignContent: Alignment.TopStart }) {
        Canvas(this.canvasContext)
          .id('unread-clear-overlay-canvas')
          .width('100%')
          .height('100%')
          .hitTestBehavior(HitTestMode.None)
          .onReady((): void => {
            this.canvasReady = true;
            this.drawCanvas();
          })

        if (this.showHintCapsule()) {
          Row() {
            Text(this.hintText())
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.swipeState.phase === 'thresholdReached' ? this.colors.accent : this.colors.secondary)
              .maxLines(1)
          }
          .id('unread-clear-hint-capsule')
          .padding({ left: 12, right: 12, top: 6, bottom: 6 })
          .borderRadius(999)
          .backgroundColor(this.swipeState.phase === 'thresholdReached' ? this.colors.accentSoft : this.colors.panel)
          .position({ x: this.hintCenterX(), y: this.hintBottomY() })
          .markAnchor({ x: '50%', y: '100%' })
          .transition(
            TransitionEffect.OPACITY.animation({
              duration: xopcMotionDuration(
                this.swipeState.phase === 'rebounding' ? XOPC_MOTION_EXIT_MS : XOPC_MOTION_MICRO_MS,
                this.layout.reduceMotion,
              ),
              curve: xopcStandardCurve(),
            }),
          )
          .hitTestBehavior(HitTestMode.None)
        }

        if (this.showFloatingBadge()) {
          Text(this.badgeLabel())
            .id('unread-clear-floating-badge')
            .fontSize(10)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .backgroundColor(this.colors.accent)
            .padding({ left: 5, right: 5 })
            .constraintSize({ minWidth: 16, minHeight: 16 })
            .borderRadius(8)
            .textAlign(TextAlign.Center)
            .maxLines(1)
            .scale({ x: this.floatingBadgeScale(), y: this.floatingBadgeScale() })
            .opacity(this.floatingBadgeOpacity())
            .position({ x: this.floatingBadgeX(), y: this.floatingBadgeY() })
            .markAnchor({ x: '50%', y: '50%' })
            .hitTestBehavior(HitTestMode.None)
        }
      }
      // Keep zIndex on the non-interactive Stack. A custom component modifier adds a touchable wrapper.
      .zIndex(80)
      .width('100%')
      .height('100%')
      .hitTestBehavior(HitTestMode.None)
      .accessibilityLevel('no')
      .onAreaChange((_previous: Area, current: Area): void => {
        this.overlayOriginX = Number(current.globalPosition.x ?? 0);
        this.overlayOriginY = Number(current.globalPosition.y ?? 0);
        this.overlayWidth = Number(current.width ?? 0);
        this.overlayHeight = Number(current.height ?? 0);
        this.drawCanvas();
      })
    }
  }
}
