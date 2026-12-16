import { xopcConfirmDialog } from '../common/dialogActions';
import { BrowserVaultButton } from './BrowserVaultButton';
import { pasteboard } from '@kit.BasicServicesKit';
import { window } from '@kit.ArkUI';
import {
  BrowserLiveSurfaceTransform,
  extractDisplayDomain,
  mapTouchToNormalizedViewport,
  NormalizedPoint,
} from '../common/browserLiveCoordinate';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  BrowserKeyEvent,
  BrowserNavigateEvent,
  BrowserPointerEvent,
  BrowserTextEvent,
  BrowserWheelEvent,
  XopcBrowserLiveController,
} from '../service/browserLiveAccess';

const RETICLE_OFFSET_VP: number = 48;
const MOVE_THROTTLE_MS: number = 16;
const WHEEL_THROTTLE_MS: number = 24;

export interface StageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

@ComponentV2
export struct XopcBrowserTakeoverWorkbench {
  @Require @Param live: XopcBrowserLiveController;
  @Param topInset: number = 0;
  @Param bottomInset: number = 0;
  @Event onStageAreaChange: (rect: StageRect) => void = (_rect: StageRect): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local stageWidth: number = 0;
  @Local stageHeight: number = 0;
  @Local imeDraft: string = '';
  @Local vaultNotice?: Resource = undefined;
  @Local reticleVisible: boolean = false;
  @Local reticleX: number = 0;
  @Local reticleY: number = 0;
  @Local tapRingVisible: boolean = false;
  @Local tapRingX: number = 0;
  @Local tapRingY: number = 0;

  private imeController: TextInputController = new TextInputController();
  private tapRingTimer: number = -1;
  private pinchStartScale: number = 1;
  private panStartOffsetX: number = 0;
  private panStartOffsetY: number = 0;
  private panLastOffsetX: number = 0;
  private panLastOffsetY: number = 0;
  private wheelAnchor?: NormalizedPoint;
  private lastMoveSentAt: number = 0;
  private lastWheelSentAt: number = 0;
  private dragActive: boolean = false;

  aboutToAppear(): void {
    this.setWindowPrivacy(true);
  }

  aboutToDisappear(): void {
    clearTimeout(this.tapRingTimer);
    this.tapRingTimer = -1;
    this.imeDraft = '';
    this.imeController.stopEditing();
    this.setWindowPrivacy(false);
  }

  @Monitor('live.focusPulseRevision')
  onFocusPulse(): void {
    if (this.live.displayMode === 'takeover' && this.live.keyboardOpen && this.live.focus?.editable) {
      setTimeout((): void => {
        try {
          this.getUIContext().getFocusController().requestFocus('browser-takeover-ime-input');
        } catch (_) {}
      }, 60);
    }
  }

  private setWindowPrivacy(enabled: boolean): void {
    try {
      const hostContext = this.getUIContext().getHostContext();
      if (!hostContext) return;
      void window.getLastWindow(hostContext).then((win: window.Window): void => {
        void win.setWindowPrivacyMode(enabled).catch((): void => {});
      }).catch((): void => {});
    } catch (_) {}
  }

  private currentTransform(): BrowserLiveSurfaceTransform {
    return {
      scale: this.live.zoomScale,
      offsetX: this.live.panOffsetX,
      offsetY: this.live.panOffsetY
    };
  }

  private currentInputMode(): 'touch' | 'mouse' {
    return this.live.status?.viewport.preset === 'desktop' ? 'mouse' : 'touch';
  }

  private mapPoint(localX: number, localY: number, clampToEdges: boolean): NormalizedPoint | undefined {
    return mapTouchToNormalizedViewport(
      localX,
      localY,
      this.stageWidth,
      this.stageHeight,
      this.live.contentWidth,
      this.live.contentHeight,
      this.currentTransform(),
      clampToEdges
    );
  }

  private showTapRing(x: number, y: number): void {
    this.tapRingX = x;
    this.tapRingY = y;
    this.tapRingVisible = true;
    clearTimeout(this.tapRingTimer);
    this.tapRingTimer = setTimeout((): void => {
      this.tapRingVisible = false;
    }, 260);
  }

  private handleSingleTap(event: GestureEvent): void {
    if (!event.fingerList || event.fingerList.length === 0) return;
    const finger = event.fingerList[0];
    const point = this.mapPoint(finger.localX, finger.localY, false);
    if (!point) return;
    this.showTapRing(finger.localX, finger.localY);
    const pointer: BrowserPointerEvent = {
      kind: 'pointer',
      phase: 'click',
      x: point.x,
      y: point.y,
      button: 'left',
      inputMode: this.currentInputMode()
    };
    this.live.sendInteractiveInput(pointer);
  }

  private handleDoubleTap(): void {
    if (this.live.dragSliderMode) return;
    if (this.live.zoomScale > 1.05) {
      this.live.resetZoom();
    } else {
      this.live.updateTransform(2.0, 0, 0, this.stageWidth, this.stageHeight);
    }
  }

  private handlePanStart(event: GestureEvent): void {
    this.panLastOffsetX = event.offsetX;
    this.panLastOffsetY = event.offsetY;
    if (this.live.dragSliderMode) {
      if (!event.fingerList || event.fingerList.length === 0) return;
      const finger = event.fingerList[0];
      const targetX = finger.localX;
      const targetY = Math.max(0, finger.localY - RETICLE_OFFSET_VP);
      const point = this.mapPoint(targetX, targetY, true);
      if (!point) return;
      this.dragActive = true;
      this.reticleX = targetX;
      this.reticleY = targetY;
      this.reticleVisible = true;
      this.lastMoveSentAt = Date.now();
      const downEvent: BrowserPointerEvent = {
        kind: 'pointer',
        phase: 'down',
        x: point.x,
        y: point.y,
        button: 'left',
        inputMode: this.currentInputMode()
      };
      this.live.sendInteractiveInput(downEvent);
      return;
    }
    if (this.live.zoomScale > 1.01) {
      this.panStartOffsetX = this.live.panOffsetX;
      this.panStartOffsetY = this.live.panOffsetY;
      return;
    }
    if (event.fingerList && event.fingerList.length > 0) {
      const finger = event.fingerList[0];
      this.wheelAnchor = this.mapPoint(finger.localX, finger.localY, true);
    } else {
      this.wheelAnchor = { x: 0.5, y: 0.5 };
    }
    this.lastWheelSentAt = 0;
  }

  private handlePanUpdate(event: GestureEvent): void {
    if (this.dragActive && this.live.dragSliderMode) {
      if (!event.fingerList || event.fingerList.length === 0) return;
      const finger = event.fingerList[0];
      const targetX = Math.max(0, Math.min(this.stageWidth, finger.localX));
      const targetY = Math.max(0, Math.min(this.stageHeight, finger.localY - RETICLE_OFFSET_VP));
      this.reticleX = targetX;
      this.reticleY = targetY;
      const now = Date.now();
      if (now - this.lastMoveSentAt < MOVE_THROTTLE_MS) return;
      this.lastMoveSentAt = now;
      const point = this.mapPoint(targetX, targetY, true);
      if (!point) return;
      const moveEvent: BrowserPointerEvent = {
        kind: 'pointer',
        phase: 'move',
        x: point.x,
        y: point.y,
        button: 'left',
        inputMode: this.currentInputMode()
      };
      this.live.sendInteractiveInput(moveEvent);
      return;
    }
    if (this.live.zoomScale > 1.01) {
      this.live.updateTransform(
        this.live.zoomScale,
        this.panStartOffsetX + event.offsetX,
        this.panStartOffsetY + event.offsetY,
        this.stageWidth,
        this.stageHeight
      );
      return;
    }
    const dx = event.offsetX - this.panLastOffsetX;
    const dy = event.offsetY - this.panLastOffsetY;
    const now = Date.now();
    if (now - this.lastWheelSentAt < WHEEL_THROTTLE_MS) return;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    this.lastWheelSentAt = now;
    this.panLastOffsetX = event.offsetX;
    this.panLastOffsetY = event.offsetY;
    const anchor = this.wheelAnchor ?? { x: 0.5, y: 0.5 };
    const wheelEvent: BrowserWheelEvent = {
      kind: 'wheel',
      x: anchor.x,
      y: anchor.y,
      deltaX: Math.max(-2000, Math.min(2000, Math.round(-dx * 2.2))),
      deltaY: Math.max(-2000, Math.min(2000, Math.round(-dy * 2.2)))
    };
    this.live.sendInteractiveInput(wheelEvent);
  }

  private handlePanEnd(event: GestureEvent, cancelled: boolean): void {
    if (this.dragActive) {
      this.dragActive = false;
      this.reticleVisible = false;
      const targetX = event.fingerList && event.fingerList.length > 0
        ? Math.max(0, Math.min(this.stageWidth, event.fingerList[0].localX))
        : this.reticleX;
      const targetY = event.fingerList && event.fingerList.length > 0
        ? Math.max(0, Math.min(this.stageHeight, event.fingerList[0].localY - RETICLE_OFFSET_VP))
        : this.reticleY;
      const point = this.mapPoint(targetX, targetY, true) ?? { x: 0.5, y: 0.5 };
      const endEvent: BrowserPointerEvent = {
        kind: 'pointer',
        phase: cancelled ? 'cancel' : 'up',
        x: point.x,
        y: point.y,
        button: 'left',
        inputMode: this.currentInputMode()
      };
      this.live.sendInteractiveInput(endEvent);
    }
    this.wheelAnchor = undefined;
  }

  private sendNavigate(action: 'back' | 'forward' | 'reload'): void {
    const navEvent: BrowserNavigateEvent = { kind: 'navigate', action };
    this.live.sendInteractiveInput(navEvent);
  }

  private sendKey(key: string): void {
    const keyEvent: BrowserKeyEvent = { kind: 'key', key };
    this.live.sendInteractiveInput(keyEvent);
  }

  private commitImeText(alsoSendEnter: boolean): void {
    const text = this.imeDraft;
    this.imeDraft = '';
    if (text.length > 0) {
      const textEvent: BrowserTextEvent = { kind: 'text', text: text.slice(0, 1024) };
      this.live.sendInteractiveInput(textEvent);
    }
    if (alsoSendEnter) {
      this.sendKey('Enter');
    }
  }

  private async pasteFromClipboard(): Promise<void> {
    try {
      const data = await pasteboard.getSystemPasteboard().getData();
      const text = data.getPrimaryText();
      if (text && text.length > 0) {
        const textEvent: BrowserTextEvent = { kind: 'text', text: text.slice(0, 1024) };
        this.live.sendInteractiveInput(textEvent);
      }
    } catch (_) {
      // Ignore clipboard access denial.
    }
  }

  private resolveInputType(): InputType {
    const inputType = this.live.focus?.inputType;
    if (inputType === 'password') return InputType.Password;
    if (inputType === 'email') return InputType.Email;
    if (inputType === 'tel') return InputType.PhoneNumber;
    if (inputType === 'number') return InputType.Number;
    return InputType.Normal;
  }

  private isHttpsUrl(): boolean {
    return (this.live.status?.url ?? '').startsWith('https://');
  }

  private domainLabel(): string {
    const url = this.live.status?.url ?? '';
    return extractDisplayDomain(url) || this.live.status?.title || '';
  }

  private isMobilePreset(): boolean {
    return (this.live.status?.viewport.preset ?? 'mobile') === 'mobile';
  }

  @Builder
  topBar() {
    Row({ space: 6 }) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.arrow_left')).fontSize(18).fontColor([this.colors.foreground])
      }
      .id('browser-takeover-back')
      .width(36).height(36).padding(0).backgroundColor(this.colors.panel)
      .accessibilityText($r('app.string.browser_nav_back'))
      .onClick((): void => { this.sendNavigate('back'); })

      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(17).fontColor([this.colors.foreground])
      }
      .id('browser-takeover-reload')
      .width(36).height(36).padding(0).backgroundColor(this.colors.panel)
      .accessibilityText($r('app.string.browser_nav_reload'))
      .onClick((): void => { this.sendNavigate('reload'); })

      Row({ space: 5 }) {
        SymbolGlyph(this.isHttpsUrl() ? $r('sys.symbol.lock') : $r('sys.symbol.link'))
          .fontSize(12)
          .fontColor([this.isHttpsUrl() ? this.colors.success : this.colors.secondary])
        Text(this.domainLabel() || $r('app.string.browser_live_title'))
          .fontSize(12)
          .fontColor(this.colors.foreground)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      }
      .layoutWeight(1)
      .height(34)
      .padding({ left: 10, right: 10 })
      .borderRadius(17)
      .backgroundColor(this.colors.input)
      .alignItems(VerticalAlign.Center)

      Button({ type: ButtonType.Normal }) {
        Text($r('app.string.browser_pause_takeover'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
      }
      .id('browser-takeover-pause')
      .height(34)
      .padding({ left: 10, right: 10 })
      .borderRadius(17)
      .backgroundColor(this.colors.panel)
      .enabled(this.live.busyAction === '')
      .onClick((): void => { void this.live.pauseTakeover('watch'); })

      Button({ type: ButtonType.Normal }) {
        Text($r('app.string.browser_stop_short'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.danger)
      }
      .id('browser-takeover-stop')
      .height(34)
      .padding({ left: 10, right: 10 })
      .borderRadius(17)
      .backgroundColor(this.colors.panel)
      .enabled(this.live.busyAction === '' && !!this.live.status?.browserSessionId)
      .onClick((): void => {
        const id = this.live.conversationId;
        const target = this.live.status;
        void xopcConfirmDialog(this.getUIContext(), {
          message: $r('app.string.browser_stop_message'), confirmLabel: $r('app.string.browser_stop_task'), destructive: true
        }).then((ok: boolean): void => {
          if (ok && id === this.live.conversationId && target?.browserSessionId &&
            target.browserSessionId === this.live.status?.browserSessionId && target.runId === this.live.status?.runId &&
            target.assistanceId === this.live.status?.assistanceId) {
            void this.live.stopTask(id, target);
          }
        });
      })
    }
    .width('100%')
    .padding({ top: this.topInset + 8, bottom: 8, left: 12, right: 12 })
    .backgroundColor(this.colors.surface)
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  quickKeyButton(label: ResourceStr, id: string, action: () => void) {
    Button({ type: ButtonType.Normal }) {
      Text(label).fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
    }
    .id(id)
    .height(30)
    .padding({ left: 10, right: 10 })
    .borderRadius(this.colors.corner(8))
    .backgroundColor(this.colors.input)
    .onClick((): void => { action(); })
  }

  @Builder
  imeBar() {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        TextInput({
          text: this.imeDraft,
          placeholder: $r('app.string.browser_ime_placeholder'),
          controller: this.imeController
        })
          .id('browser-takeover-ime-input')
          .layoutWeight(1)
          .height(38)
          .fontSize(14)
          .fontColor(this.colors.foreground)
          .placeholderColor(this.colors.tertiary)
          .backgroundColor(this.colors.input)
          .borderRadius(this.colors.corner(10))
          .padding({ left: 12, right: 12 })
          .type(this.resolveInputType())
          .enterKeyType(EnterKeyType.Send)
          .onChange((value: string): void => {
            this.imeDraft = value;
          })
          .onSubmit((): void => {
            this.commitImeText(true);
          })

        Button({ type: ButtonType.Normal }) {
          Text($r('app.string.browser_ime_send'))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
        }
        .id('browser-takeover-ime-send')
        .height(38)
        .padding({ left: 12, right: 12 })
        .borderRadius(this.colors.corner(10))
        .backgroundColor(this.colors.accent)
        .enabled(this.imeDraft.length > 0)
        .onClick((): void => { this.commitImeText(false); })
      }.width('100%')

      Row({ space: 6 }) {
        this.quickKeyButton('Tab', 'browser-key-tab', (): void => { this.sendKey('Tab'); })
        this.quickKeyButton('⌫', 'browser-key-backspace', (): void => { this.sendKey('Backspace'); })
        this.quickKeyButton($r('app.string.browser_key_enter'), 'browser-key-enter', (): void => { this.commitImeText(true); })
        this.quickKeyButton($r('app.string.browser_key_paste'), 'browser-key-paste', (): void => { void this.pasteFromClipboard(); })
        Blank().layoutWeight(1)
        this.quickKeyButton($r('app.string.browser_key_hide'), 'browser-key-hide', (): void => {
          this.imeController.stopEditing();
          this.live.dismissKeyboard();
        })
      }.width('100%')
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .backgroundColor(this.colors.panel)
  }

  @Builder
  bottomBar() {
    Row({ space: 6 }) {
      Button({ type: ButtonType.Normal }) {
        Column({ space: 2 }) {
          SymbolGlyph(this.isMobilePreset() ? $r('sys.symbol.phone') : $r('sys.symbol.desktop'))
            .fontSize(16)
            .fontColor([this.colors.foreground])
          Text(this.isMobilePreset() ? $r('app.string.browser_viewport_mobile') : $r('app.string.browser_viewport_desktop'))
            .fontSize(10)
            .fontColor(this.colors.secondary)
            .maxLines(1)
        }.alignItems(HorizontalAlign.Center)
      }
      .id('browser-takeover-viewport')
      .height(44)
      .padding({ left: 10, right: 10 })
      .borderRadius(this.colors.corner(12))
      .backgroundColor(this.colors.panel)
      .enabled(this.live.busyAction === '')
      .onClick((): void => { void this.live.toggleViewportPreset(); })

      Button({ type: ButtonType.Normal }) {
        Column({ space: 2 }) {
          SymbolGlyph($r('sys.symbol.slider_horizontal_2'))
            .fontSize(16)
            .fontColor([this.live.dragSliderMode ? this.colors.onAccent : this.colors.foreground])
          Text($r('app.string.browser_drag_slider'))
            .fontSize(10)
            .fontColor(this.live.dragSliderMode ? this.colors.onAccent : this.colors.secondary)
            .maxLines(1)
        }.alignItems(HorizontalAlign.Center)
      }
      .id('browser-takeover-drag')
      .height(44)
      .padding({ left: 10, right: 10 })
      .borderRadius(this.colors.corner(12))
      .backgroundColor(this.live.dragSliderMode ? this.colors.accent : this.colors.panel)
      .onClick((): void => {
        this.live.dragSliderMode = !this.live.dragSliderMode;
        if (this.live.dragSliderMode) {
          this.imeController.stopEditing();
          this.live.dismissKeyboard();
        }
      })

      Button({ type: ButtonType.Normal }) {
        Column({ space: 2 }) {
          SymbolGlyph($r('sys.symbol.keyboard'))
            .fontSize(16)
            .fontColor([this.live.keyboardOpen ? this.colors.onAccent : this.colors.foreground])
          Text($r('app.string.browser_keyboard_toggle'))
            .fontSize(10)
            .fontColor(this.live.keyboardOpen ? this.colors.onAccent : this.colors.secondary)
            .maxLines(1)
        }.alignItems(HorizontalAlign.Center)
      }
      .id('browser-takeover-keyboard')
      .height(44)
      .padding({ left: 10, right: 10 })
      .borderRadius(this.colors.corner(12))
      .backgroundColor(this.live.keyboardOpen ? this.colors.accent : this.colors.panel)
      .onClick((): void => {
        if (this.live.keyboardOpen) {
          this.imeController.stopEditing();
          this.live.dismissKeyboard();
        } else {
          this.live.openKeyboardManually();
          setTimeout((): void => {
            try {
              this.getUIContext().getFocusController().requestFocus('browser-takeover-ime-input');
            } catch (_) {}
          }, 60);
        }
      })

    }
    .width('100%')
    .justifyContent(FlexAlign.SpaceEvenly)
    .padding({ top: 6, left: 12, right: 12 })
    .backgroundColor(this.colors.surface)
    Row({ space: 8 }) {
      BrowserVaultButton({
        live: this.live,
        onOpen: (): void => {
          this.imeController.stopEditing();
          this.live.dismissKeyboard();
        },
        onNotice: (notice?: Resource): void => { this.vaultNotice = notice; }
      })
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.checkmark_circle_fill')).fontSize(16).fontColor([this.colors.onAccent])
          Text($r('app.string.browser_complete_handback'))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .maxLines(1)
        }.alignItems(VerticalAlign.Center)
      }
      .id('browser-takeover-handback')
      .layoutWeight(1)
      .height(44)
      .borderRadius(this.colors.corner(12))
      .backgroundColor(this.colors.accent)
      .enabled(this.live.busyAction === '')
      .onClick((): void => { void this.live.completeHandback(); })
    }
    .width('100%')
    .padding({ top: 8, bottom: Math.max(10, this.bottomInset + 6), left: 12, right: 12 })
    .backgroundColor(this.colors.surface)
    .alignItems(VerticalAlign.Center)
  }

  build() {
    Column() {
      this.topBar()

      if (this.live.errorMessage) {
        Row({ space: 8 }) {
          SymbolGlyph($r('sys.symbol.exclamationmark_triangle')).fontSize(14).fontColor([this.colors.attentionForeground])
          Text(this.live.errorMessage)
            .fontSize(12)
            .fontColor(this.colors.attentionForeground)
            .maxLines(2)
            .layoutWeight(1)
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(12).fontColor([this.colors.attentionForeground])
          }
          .width(24).height(24).padding(0).backgroundColor(Color.Transparent)
          .onClick((): void => { this.live.errorMessage = ''; })
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 6, bottom: 6 })
        .backgroundColor(this.colors.attentionFill)
      }

      // Transparent native ArkUI gesture canvas aligned 1:1 over the persistent media surface
      Stack({ alignContent: Alignment.TopStart }) {
        if (this.live.dragSliderMode) {
          Row({ space: 6 }) {
            SymbolGlyph($r('sys.symbol.slider_horizontal_2')).fontSize(13).fontColor([this.colors.onAccent])
            Text($r('app.string.browser_drag_slider_hint'))
              .fontSize(12)
              .fontColor(this.colors.onAccent)
          }
          .padding({ left: 12, right: 12, top: 6, bottom: 6 })
          .borderRadius(16)
          .backgroundColor(this.colors.accent)
          .opacity(0.92)
          .position({ x: 12, y: 10 })
          .hitTestBehavior(HitTestMode.None)
        }

        if (this.live.zoomScale > 1.05) {
          Button({ type: ButtonType.Normal }) {
            Text(this.live.zoomScale.toFixed(1) + 'x')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
          }
          .id('browser-takeover-zoom-reset')
          .height(28)
          .padding({ left: 10, right: 10 })
          .borderRadius(14)
          .backgroundColor(this.colors.panel)
          .opacity(0.92)
          .position({ x: Math.max(12, this.stageWidth - 68), y: 10 })
          .onClick((): void => { this.live.resetZoom(); })
        }

        if (this.tapRingVisible) {
          Circle()
            .width(30)
            .height(30)
            .fill(this.colors.accentSoft)
            .stroke(this.colors.accent)
            .strokeWidth(2)
            .position({ x: this.tapRingX - 15, y: this.tapRingY - 15 })
            .hitTestBehavior(HitTestMode.None)
        }

        if (this.reticleVisible) {
          Stack() {
            Circle().width(32).height(32).fill(this.colors.accentSoft).stroke(this.colors.accent).strokeWidth(2)
            Circle().width(6).height(6).fill(this.colors.accent)
          }
          .width(32)
          .height(32)
          .position({ x: this.reticleX - 16, y: this.reticleY - 16 })
          .hitTestBehavior(HitTestMode.None)
        }
      }
      .id('browser-takeover-stage')
      .width('100%')
      .layoutWeight(1)
      .backgroundColor(Color.Transparent)
      .clip(true)
      .onAreaChange((_previous: Area, current: Area): void => {
        const w = Number(current.width);
        const h = Number(current.height);
        const posX = Number(current.position.x ?? 0);
        const posY = Number(current.position.y ?? 0);
        this.stageWidth = w;
        this.stageHeight = h;
        const rect: StageRect = { x: posX, y: posY, width: w, height: h };
        this.onStageAreaChange(rect);
      })
      .gesture(
        GestureGroup(GestureMode.Exclusive,
          PinchGesture({ fingers: 2 })
            .onActionStart((): void => {
              this.pinchStartScale = this.live.zoomScale;
            })
            .onActionUpdate((event: GestureEvent): void => {
              const nextScale = this.pinchStartScale * event.scale;
              this.live.updateTransform(
                nextScale,
                this.live.panOffsetX,
                this.live.panOffsetY,
                this.stageWidth,
                this.stageHeight
              );
            }),
          PanGesture({ fingers: 1, direction: PanDirection.All, distance: 4 })
            .onActionStart((event: GestureEvent): void => { this.handlePanStart(event); })
            .onActionUpdate((event: GestureEvent): void => { this.handlePanUpdate(event); })
            .onActionEnd((event: GestureEvent): void => { this.handlePanEnd(event, false); })
            .onActionCancel((event: GestureEvent): void => { this.handlePanEnd(event, true); }),
          TapGesture({ count: 2 })
            .onAction((): void => { this.handleDoubleTap(); }),
          TapGesture({ count: 1 })
            .onAction((event: GestureEvent): void => { this.handleSingleTap(event); })
        )
      )

      if (this.live.keyboardOpen) {
        this.imeBar()
      }

      if (this.vaultNotice) {
        Text(this.vaultNotice).fontSize(13).fontColor(this.colors.foreground).padding(6)
          .width('100%').backgroundColor(this.colors.surface)
      }
      this.bottomBar()
    }
    .id('browser-takeover-workbench')
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
  }
}
