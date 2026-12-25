import {
  aspectRatioForViewport,
  extractDisplayDomain,
  snapPipCorner,
} from '../common/browserLiveCoordinate';
import { xopcHaptic } from '../common/haptics';
import { XOPC_MOTION_STANDARD_MS, xopcClickEffect, xopcFadeTransition, xopcSnapSpring, xopcWithMotion } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcBrowserLiveController } from '../service/browserLiveAccess';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcBrowserLiveWebSurface } from './BrowserLiveWebSurface';
import { StageRect, XopcBrowserTakeoverWorkbench } from './BrowserTakeoverWorkbench';

const MINI_MARGIN_VP: number = 12;
const MINI_CHROME_HEIGHT_VP: number = 34;

interface SurfaceFrameRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

@ComponentV2
export struct XopcBrowserLiveHost {
  @Require @Param live: XopcBrowserLiveController;
  @Param viewportWidth: number = 0;
  @Param viewportHeight: number = 0;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local pipX: number = -1;
  @Local pipY: number = -1;
  @Local takeoverStageRect: StageRect = { x: 0, y: 0, width: 0, height: 0 };
  @Local takeoverPulse: boolean = false;

  private dragStartX: number = 0;
  private dragStartY: number = 0;
  private takeoverPulseTimer: number = -1;

  aboutToDisappear(): void {
    if (this.takeoverPulseTimer !== -1) {
      clearTimeout(this.takeoverPulseTimer);
      this.takeoverPulseTimer = -1;
    }
  }

  private pulseWatchTakeover(): void {
    xopcHaptic('light');
    if (this.layout.reduceMotion) return;
    if (this.takeoverPulseTimer !== -1) clearTimeout(this.takeoverPulseTimer);
    xopcWithMotion(this.getUIContext(), 180, xopcSnapSpring(), (): void => {
      this.takeoverPulse = true;
    }, undefined, this.layout.reduceMotion);
    this.takeoverPulseTimer = setTimeout((): void => {
      this.takeoverPulseTimer = -1;
      xopcWithMotion(this.getUIContext(), 180, xopcSnapSpring(), (): void => {
        this.takeoverPulse = false;
      }, undefined, this.layout.reduceMotion);
    }, 260);
  }

  @Computed get topInsetVp(): number {
    return this.getUIContext().px2vp(this.layout.systemTopInsetPx);
  }

  @Computed get bottomInsetVp(): number {
    return this.getUIContext().px2vp(this.layout.systemBottomInsetPx);
  }

  @Computed get isDesktopPreset(): boolean {
    return this.live.status?.viewport.preset === 'desktop';
  }

  @Computed get miniVideoWidth(): number {
    if (this.viewportWidth <= 0) return 124;
    if (this.isDesktopPreset) {
      return Math.min(224, Math.max(168, Math.round(this.viewportWidth * 0.56)));
    }
    return Math.min(132, Math.max(106, Math.round(this.viewportWidth * 0.31)));
  }

  @Computed get miniVideoHeight(): number {
    const ratio = this.isDesktopPreset
      ? 16 / 9
      : aspectRatioForViewport(this.live.status?.viewport, this.live.videoWidth, this.live.videoHeight);
    const safeRatio = ratio > 0.25 && ratio < 4 ? ratio : (this.isDesktopPreset ? 16 / 9 : 9 / 19.5);
    const rawHeight = Math.round(this.miniVideoWidth / safeRatio);
    return Math.max(88, Math.min(256, rawHeight));
  }

  @Computed get miniCardHeight(): number {
    return this.miniVideoHeight + MINI_CHROME_HEIGHT_VP;
  }

  @Computed get resolvedPipX(): number {
    const maxX = Math.max(MINI_MARGIN_VP, this.viewportWidth - this.miniVideoWidth - MINI_MARGIN_VP);
    if (this.pipX < 0) return maxX;
    return Math.max(MINI_MARGIN_VP, Math.min(maxX, this.pipX));
  }

  @Computed get resolvedPipY(): number {
    const minY = Math.max(MINI_MARGIN_VP, this.topInsetVp + 56);
    const maxY = Math.max(minY, this.viewportHeight - this.bottomInsetVp - this.miniCardHeight - 76);
    if (this.pipY < 0) return maxY;
    return Math.max(minY, Math.min(maxY, this.pipY));
  }

  @Computed get watchMediaRect(): SurfaceFrameRect {
    const topBarH = this.topInsetVp + 62;
    const bottomBarH = Math.max(92, this.bottomInsetVp + 84);
    const availW = Math.max(120, this.viewportWidth - 28);
    const availH = Math.max(140, this.viewportHeight - topBarH - bottomBarH);
    const ratio = this.isDesktopPreset
      ? 16 / 9
      : aspectRatioForViewport(this.live.status?.viewport, this.live.videoWidth, this.live.videoHeight);
    const safeRatio = ratio > 0.25 && ratio < 4 ? ratio : (this.isDesktopPreset ? 16 / 9 : 9 / 19.5);
    let targetW = availW;
    let targetH = targetW / safeRatio;
    if (targetH > availH) {
      targetH = availH;
      targetW = targetH * safeRatio;
    }
    return {
      x: Math.round((this.viewportWidth - targetW) / 2),
      y: Math.round(topBarH + (availH - targetH) / 2),
      width: Math.round(targetW),
      height: Math.round(targetH)
    };
  }

  @Computed get mediaRect(): SurfaceFrameRect {
    if (this.live.displayMode === 'mini') {
      return {
        x: this.resolvedPipX,
        y: this.resolvedPipY,
        width: this.miniVideoWidth,
        height: this.miniVideoHeight
      };
    }
    if (this.live.displayMode === 'watch') {
      return this.watchMediaRect;
    }
    if (this.takeoverStageRect.width > 0 && this.takeoverStageRect.height > 0) {
      return {
        x: this.takeoverStageRect.x,
        y: this.takeoverStageRect.y,
        width: this.takeoverStageRect.width,
        height: this.takeoverStageRect.height
      };
    }
    const fallbackTop = this.topInsetVp + 54;
    const fallbackBottom = Math.max(64, this.bottomInsetVp + 60);
    return {
      x: 0,
      y: fallbackTop,
      width: Math.max(1, this.viewportWidth),
      height: Math.max(1, this.viewportHeight - fallbackTop - fallbackBottom)
    };
  }

  private domainLabel(): string {
    const url = this.live.status?.url ?? '';
    return extractDisplayDomain(url) || this.live.status?.title || '';
  }

  private statusLabel(): Resource {
    const st = this.live.status?.status;
    if (st === 'needs_user') return $r('app.string.browser_status_needs_user');
    if (st === 'human') return $r('app.string.browser_status_human');
    return $r('app.string.browser_status_running');
  }

  private isNeedsUser(): boolean {
    return this.live.status?.status === 'needs_user';
  }

  @Builder
  miniOverlayChrome() {
    Column() {
      Row({ space: 4 }) {
        Circle()
          .width(7)
          .height(7)
          .fill(this.isNeedsUser() ? this.colors.attentionForeground : this.colors.success)
        Blank().layoutWeight(1)
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.arrow_up_left_and_arrow_down_right')).fontSize(12).fontColor([Color.White])
        }
        .id('browser-mini-expand')
        .width(24).height(24).padding(0).backgroundColor(Color.Black).opacity(0.65)
        .accessibilityText($r('app.string.browser_expand_watch'))
        .onClick((): void => { this.live.expandToWatch(); })

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(12).fontColor([Color.White])
        }
        .id('browser-mini-close')
        .width(24).height(24).padding(0).backgroundColor(Color.Black).opacity(0.65)
        .accessibilityText($r('app.string.browser_close_live'))
        .onClick((): void => { this.live.close(); })
      }
      .width('100%')
      .padding({ left: 8, right: 6, top: 6 })
      .alignItems(VerticalAlign.Center)

      Blank()
        .width('100%')
        .layoutWeight(1)
        .onClick((): void => { this.live.expandToWatch(); })

      Button({ type: ButtonType.Normal }) {
        Row({ space: 4 }) {
          SymbolGlyph($r('sys.symbol.mouse')).fontSize(12)
            .fontColor([this.isNeedsUser() ? this.colors.attentionForeground : this.colors.onAccent])
          Text($r('app.string.browser_takeover_action'))
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.isNeedsUser() ? this.colors.attentionForeground : this.colors.onAccent)
            .maxLines(1)
        }.alignItems(VerticalAlign.Center)
      }
      .id('browser-mini-takeover')
      .enabled(this.live.hasControlFrame && this.live.busyAction === '')
      .width('100%')
      .height(MINI_CHROME_HEIGHT_VP)
      .borderRadius({ bottomLeft: 14, bottomRight: 14 })
      .backgroundColor(this.isNeedsUser() ? this.colors.attentionFill : this.colors.accent)
      .clickEffect(xopcClickEffect())
      .onClick((): void => {
        if (this.live.conversationId) {
          xopcHaptic('medium');
          void this.live.startTakeover(this.live.conversationId);
        }
      })
    }
    .id('browser-live-mini-card')
    .width(this.miniVideoWidth)
    .height(this.miniCardHeight)
    .position({ x: this.resolvedPipX, y: this.resolvedPipY })
    .borderRadius(14)
    .clip(true)
    .transition(xopcFadeTransition(180, this.layout.reduceMotion))
    .priorityGesture(
      PanGesture({ fingers: 1, direction: PanDirection.All, distance: 6 })
        .onActionStart((): void => {
          this.dragStartX = this.resolvedPipX;
          this.dragStartY = this.resolvedPipY;
        })
        .onActionUpdate((event: GestureEvent): void => {
          const maxX = Math.max(MINI_MARGIN_VP, this.viewportWidth - this.miniVideoWidth - MINI_MARGIN_VP);
          const minY = Math.max(MINI_MARGIN_VP, this.topInsetVp + 44);
          const maxY = Math.max(minY, this.viewportHeight - this.bottomInsetVp - this.miniCardHeight - 16);
          this.pipX = Math.max(MINI_MARGIN_VP, Math.min(maxX, this.dragStartX + event.offsetX));
          this.pipY = Math.max(minY, Math.min(maxY, this.dragStartY + event.offsetY));
        })
        .onActionEnd((): void => {
          const snapped = snapPipCorner(
            this.resolvedPipX,
            this.resolvedPipY,
            this.miniVideoWidth,
            this.miniCardHeight,
            this.viewportWidth,
            this.viewportHeight,
            this.topInsetVp + 44,
            this.bottomInsetVp + 64,
            MINI_MARGIN_VP
          );
          xopcHaptic('selection');
          xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, xopcSnapSpring(), (): void => {
            this.pipX = snapped.x;
            this.pipY = snapped.y;
          }, undefined, this.layout.reduceMotion);
        })
    )
  }

  @Builder
  watchOverlayChrome() {
    Column() {
      Row({ space: 8 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(18).fontColor([this.colors.foreground])
        }
        .id('browser-watch-minimize')
        .width(38).height(38).padding(0).backgroundColor(this.colors.panel)
        .accessibilityText($r('app.string.browser_minimize_pip'))
        .onClick((): void => { this.live.minimizeToPip(); })

        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Circle()
              .width(7)
              .height(7)
              .fill(this.isNeedsUser() ? this.colors.attentionForeground : this.colors.success)
            Text(this.statusLabel())
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
          }.alignItems(VerticalAlign.Center)
          if (this.domainLabel()) {
            Text(this.domainLabel())
              .fontSize(11)
              .fontColor(this.colors.secondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(16).fontColor([this.colors.foreground])
        }
        .id('browser-watch-close')
        .width(38).height(38).padding(0).backgroundColor(this.colors.panel)
        .accessibilityText($r('app.string.browser_close_live'))
        .onClick((): void => { this.live.close(); })
      }
      .width('100%')
      .padding({ top: this.topInsetVp + 10, left: 16, right: 16, bottom: 8 })
      .alignItems(VerticalAlign.Center)

      Column() {}
        .width('100%')
        .layoutWeight(1)
        .backgroundColor(Color.Transparent)
        .gesture(TapGesture({ count: 2 }).onAction((): void => {
          this.pulseWatchTakeover();
        }))

      Column({ space: 10 }) {
        if (this.isNeedsUser() && this.live.status?.reason) {
          Text(this.live.status.reason)
            .fontSize(12)
            .fontColor(this.colors.attentionForeground)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.Center)
            .width('100%')
        }
        Row({ space: 10 }) {
          if (this.live.status?.mode === 'extension' && this.isNeedsUser()) {
            Button({ type: ButtonType.Normal }) {
              Text('已在电脑完成，继续')
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.onAccent)
            }
            .id('browser-watch-extension-handback')
            .layoutWeight(1)
            .height(44)
            .borderRadius(this.colors.corner(12))
            .backgroundColor(this.colors.accent)
            .enabled(this.live.busyAction === '')
            .onClick((): void => {
              if (this.live.conversationId) {
                void this.live.resumeFromCard(this.live.conversationId, this.live.status);
              }
            })
          } else {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                SymbolGlyph($r('sys.symbol.mouse')).fontSize(16)
                  .fontColor([this.colors.onAccent])
                Text($r('app.string.browser_takeover_action'))
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.onAccent)
              }.alignItems(VerticalAlign.Center)
            }
            .id('browser-watch-takeover')
            .layoutWeight(1)
            .height(44)
            .borderRadius(this.colors.corner(12))
            .backgroundColor(this.colors.accent)
            .scale({
              x: this.takeoverPulse && !this.layout.reduceMotion ? 1.06 : 1,
              y: this.takeoverPulse && !this.layout.reduceMotion ? 1.06 : 1,
            })
            .clickEffect(xopcClickEffect())
            .enabled(this.live.hasControlFrame && this.live.busyAction === '' && (this.live.status?.interactive ?? true))
            .onClick((): void => {
              if (this.live.conversationId) {
                void this.live.startTakeover(this.live.conversationId);
              }
            })
          }

          Button({ type: ButtonType.Normal }) {
            Text($r('app.string.browser_minimize_pip'))
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
          }
          .id('browser-watch-pip-btn')
          .height(44)
          .padding({ left: 16, right: 16 })
          .borderRadius(this.colors.corner(12))
          .backgroundColor(this.colors.panel)
          .onClick((): void => { this.live.minimizeToPip(); })
        }.width('100%')
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 10, bottom: Math.max(16, this.bottomInsetVp + 12) })
    }
    .id('browser-live-watch-overlay')
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
  }

  @Builder
  backgroundPrivacyShieldOverlay() {
    Column() {
      Row() {
        Blank().layoutWeight(1)
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(16).fontColor([this.colors.foreground])
        }
        .id('browser-bg-shield-close')
        .width(38).height(38).padding(0).backgroundColor(this.colors.panel)
        .accessibilityText($r('app.string.browser_close_live'))
        .onClick((): void => { this.live.dismissBackgroundShield(); })
      }
      .width('100%')
      .padding({ top: this.topInsetVp + 10, left: 16, right: 16 })

      Column({ space: 14 }) {
        Column() {
          SymbolGlyph($r('sys.symbol.lock')).fontSize(28).fontColor([this.colors.accent])
        }
        .width(60)
        .height(60)
        .borderRadius(30)
        .backgroundColor(this.colors.accentSoft)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)

        Text('应用已切到后台')
          .fontSize(18)
          .fontWeight(FontWeight.Bold)
          .fontColor(this.colors.foreground)
          .textAlign(TextAlign.Center)

        Text('系统已自动模糊画面、开启防截屏保护并暂停输入控制，防止切换应用时泄露密码。')
          .fontSize(13)
          .lineHeight(20)
          .fontColor(this.colors.secondary)
          .textAlign(TextAlign.Center)
          .width('100%')
          .constraintSize({ maxWidth: 300 })

        Column({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text('回到前台继续操作')
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.onAccent)
          }
          .id('browser-bg-shield-resume')
          .width('100%')
          .constraintSize({ maxWidth: 280 })
          .height(44)
          .borderRadius(this.colors.corner(12))
          .backgroundColor(this.colors.accent)
          .enabled(this.live.busyAction === '')
          .onClick((): void => { void this.live.resumeFromBackgroundShield(); })

          Button({ type: ButtonType.Normal }) {
            Text('返回对话')
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
          }
          .id('browser-bg-shield-dismiss')
          .width('100%')
          .constraintSize({ maxWidth: 280 })
          .height(42)
          .borderRadius(this.colors.corner(12))
          .backgroundColor(this.colors.panel)
          .onClick((): void => { this.live.dismissBackgroundShield(); })
        }
        .width('100%')
        .alignItems(HorizontalAlign.Center)
        .padding({ top: 6 })
      }
      .width('100%')
      .layoutWeight(1)
      .padding({ left: 24, right: 24, bottom: Math.max(24, this.bottomInsetVp + 24) })
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
    }
    .id('browser-background-privacy-shield')
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors.surface)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  build() {
    if (this.live.displayMode !== 'closed') {
      Stack({ alignContent: Alignment.TopStart }) {
        // 1. Backdrop behind the persistent media surface for watch / takeover
        if (this.live.displayMode === 'watch') {
          Column()
            .width('100%')
            .height('100%')
            .backgroundColor(this.colors.surface)
            .opacity(0.96)
            .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        } else if (this.live.displayMode === 'takeover') {
          Column()
            .width('100%')
            .height('100%')
            .backgroundColor(Color.Black)
            .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        }

        // 2. Single persistent H.264 WebRTC + JPEG snapshot media surface preserved across all modes
        Stack({ alignContent: Alignment.Center }) {
          Stack() {
            XopcBrowserLiveWebSurface({ live: this.live })
            if (this.live.showSnapshotFallback && this.live.snapshotPixelMap && !this.live.backgroundPrivacyShield) {
              Image(this.live.snapshotPixelMap)
                .width('100%')
                .height('100%')
                .objectFit(ImageFit.Contain)
                .backgroundColor(Color.Black)
                .hitTestBehavior(HitTestMode.None)
            }
          }
          .width('100%')
          .height('100%')
          .opacity(this.live.backgroundPrivacyShield ? 0 : 1)
          .scale({
            x: this.live.displayMode === 'takeover' ? this.live.zoomScale : 1,
            y: this.live.displayMode === 'takeover' ? this.live.zoomScale : 1
          })
          .translate({
            x: this.live.displayMode === 'takeover' ? this.live.panOffsetX : 0,
            y: this.live.displayMode === 'takeover' ? this.live.panOffsetY : 0
          })

          if (this.live.privacyPaused) {
            Column({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.lock')).fontSize(26).fontColor([this.colors.secondary])
              Text($r('app.string.browser_privacy_paused'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
              if (this.live.privacyOwner) {
                Text(this.live.privacyOwner)
                  .fontSize(11)
                  .fontColor(this.colors.secondary)
              }
            }
            .width('100%')
            .height('100%')
            .justifyContent(FlexAlign.Center)
            .alignItems(HorizontalAlign.Center)
            .backgroundColor(this.colors.panel)
          } else if (!this.live.webrtcPlaying && !this.live.snapshotPixelMap && !this.live.backgroundPrivacyShield) {
            Column({ space: 8 }) {
              if (!this.live.previewUnavailable) {
                LoadingProgress().width(24).height(24).color(this.colors.secondary)
              }
              if (this.live.displayMode !== 'mini' || this.live.previewUnavailable) {
                Text(this.live.previewUnavailable ? $r('app.string.browser_preview_unavailable') : $r('app.string.browser_connecting'))
                  .fontSize(12)
                  .fontColor(this.colors.secondary)
                  .textAlign(TextAlign.Center)
              }
            }
            .width('100%')
            .height('100%')
            .justifyContent(FlexAlign.Center)
            .alignItems(HorizontalAlign.Center)
          }
        }
        .position({ x: this.mediaRect.x, y: this.mediaRect.y })
        .width(this.mediaRect.width)
        .height(this.mediaRect.height)
        .backgroundColor(Color.Black)
        .borderRadius(this.live.displayMode === 'mini'
          ? { topLeft: 14, topRight: 14 }
          : this.live.displayMode === 'watch' ? 16 : 0)
        .clip(true)
        .hitTestBehavior(HitTestMode.None)

        // 3. Mode-specific interactive chrome & gesture canvas above the persistent surface
        if (this.live.backgroundPrivacyShield) {
          this.backgroundPrivacyShieldOverlay()
        } else if (this.live.displayMode === 'mini') {
          this.miniOverlayChrome()
        } else if (this.live.displayMode === 'watch') {
          this.watchOverlayChrome()
        } else if (this.live.displayMode === 'takeover') {
          XopcBrowserTakeoverWorkbench({
            live: this.live,
            topInset: this.topInsetVp,
            bottomInset: this.bottomInsetVp,
            onStageAreaChange: (rect: StageRect): void => {
              if (
                rect.x !== this.takeoverStageRect.x
                || rect.y !== this.takeoverStageRect.y
                || rect.width !== this.takeoverStageRect.width
                || rect.height !== this.takeoverStageRect.height
              ) {
                this.takeoverStageRect = rect;
              }
            }
          })
        }
      }
      .id('browser-live-host')
      .width('100%')
      .height('100%')
      .hitTestBehavior(this.live.displayMode === 'mini' && !this.live.backgroundPrivacyShield ? HitTestMode.None : HitTestMode.Default)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
      .zIndex(70)
    }
  }
}
