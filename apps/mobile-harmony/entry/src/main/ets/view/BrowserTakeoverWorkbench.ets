import { authenticateBrowserVaultBiometric } from '../common/biometricGate';
import { xopcMoreIcon } from '../common/designTokens';
import { xopcHaptic } from '../common/haptics';
import { XOPC_MOTION_STANDARD_MS, xopcClickEffect, xopcPopTransition, xopcSnapSpring, xopcWithMotion } from '../common/motionTokens';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { BrowserVaultButton } from './BrowserVaultButton';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  BrowserLiveSurfaceTransform,
  BrowserTabSummary,
  extractDisplayDomain,
  mapTouchToNormalizedViewport,
  NormalizedPoint,
} from '../common/browserLiveCoordinate';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import {
  browserLiveAccess,
  BrowserKeyEvent,
  BrowserNavigateEvent,
  BrowserPointerEvent,
  BrowserTabEvent,
  BrowserTextEvent,
  BrowserVaultLogin,
  BrowserWheelEvent,
  XopcBrowserLiveController,
} from '../service/browserLiveAccess';

const RETICLE_OFFSET_VP: number = 48;
const MOVE_THROTTLE_MS: number = 16;
const WHEEL_THROTTLE_MS: number = 24;
const IME_SENTINEL: string = '\u200B';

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
  @Local layout: XopcLayoutState = layoutState;
  @Local stageWidth: number = 0;
  @Local stageHeight: number = 0;
  @Local imeDraft: string = IME_SENTINEL;
  @Local vaultNotice?: Resource = undefined;
  @Local vaultNoticeText: string = '';
  @Local vaultNoticeError: boolean = false;
  @Local preloadedVaultLogins: BrowserVaultLogin[] = [];
  @Local quickFillBusy: boolean = false;
  @Local editingAddress: boolean = false;
  @Local addressDraft: string = '';
  @Local copiedUrl: boolean = false;
  @Local toolsMenuOpen: boolean = false;
  @Local vaultOpenTrigger: number = 0;
  @Local otpDraft: string = '';
  @Local reticleVisible: boolean = false;
  @Local reticleX: number = 0;
  @Local reticleY: number = 0;
  @Local tapRingVisible: boolean = false;
  @Local tapRingX: number = 0;
  @Local tapRingY: number = 0;

  private imeController: TextInputController = new TextInputController();
  private tapRingTimer: number = -1;
  private quickFillExpiryTimer: number = -1;
  private pinchStartScale: number = 1;
  private panStartOffsetX: number = 0;
  private panStartOffsetY: number = 0;
  private panLastOffsetX: number = 0;
  private panLastOffsetY: number = 0;
  private wheelAnchor?: NormalizedPoint;
  private lastMoveSentAt: number = 0;
  private lastWheelSentAt: number = 0;
  private dragActive: boolean = false;
  private lastPreloadedLease: string = '';

  aboutToAppear(): void {
    void this.preloadVaultLogins();
  }

  aboutToDisappear(): void {
    clearTimeout(this.tapRingTimer);
    this.tapRingTimer = -1;
    this.clearQuickFillTimer();
    this.imeDraft = IME_SENTINEL;
    this.imeController.stopEditing();
  }

  private clearQuickFillTimer(): void {
    if (this.quickFillExpiryTimer !== -1) {
      clearInterval(this.quickFillExpiryTimer);
      this.quickFillExpiryTimer = -1;
    }
  }

  private showVaultResourceNotice(notice: Resource | undefined, isError: boolean = false): void {
    this.clearQuickFillTimer();
    this.vaultNoticeText = '';
    this.vaultNoticeError = isError;
    this.vaultNotice = notice;
  }

  private showVaultTextError(message: string): void {
    this.clearQuickFillTimer();
    this.vaultNotice = undefined;
    this.vaultNoticeError = true;
    this.vaultNoticeText = message;
  }

  private openVaultSheet(): void {
    this.imeController.stopEditing();
    this.live.dismissKeyboard();
    this.vaultOpenTrigger += 1;
  }

  @Monitor('live.status')
  onStatusChanged(): void {
    void this.preloadVaultLogins();
  }

  private async preloadVaultLogins(): Promise<void> {
    const st = this.live.status;
    if (!st?.ownControl || !st.vaultOrigin || st.controlEpoch <= 0) {
      this.lastPreloadedLease = '';
      this.preloadedVaultLogins = [];
      return;
    }
    const leaseKey = this.live.conversationId + ':' + st.controlEpoch + ':' + st.vaultOrigin;
    if (leaseKey === this.lastPreloadedLease) {
      return;
    }
    this.lastPreloadedLease = leaseKey;
    try {
      const logins = await browserLiveAccess.vaultLogins(
        this.live.conversationId,
        this.live.clientId(),
        st.controlEpoch,
        st.vaultOrigin
      );
      if (this.lastPreloadedLease === leaseKey) {
        this.preloadedVaultLogins = logins;
      }
    } catch (_) {
      if (this.lastPreloadedLease === leaseKey) {
        this.lastPreloadedLease = '';
        this.preloadedVaultLogins = [];
      }
    }
  }

  private hasQuickFillLogins(): boolean {
    const st = this.live.status;
    return Boolean(st?.ownControl && st.vaultOrigin && st.controlEpoch > 0 && this.preloadedVaultLogins.length > 0);
  }

  private quickFillIsOtp(): boolean {
    return this.live.focus?.autocomplete === 'one-time-code'
      && this.preloadedVaultLogins.some((item: BrowserVaultLogin): boolean => item.hasTotp);
  }

  private quickFillPrimaryLogin(): BrowserVaultLogin | undefined {
    if (this.preloadedVaultLogins.length === 0) return undefined;
    if (this.quickFillIsOtp()) {
      return this.preloadedVaultLogins.find((item: BrowserVaultLogin): boolean => item.hasTotp);
    }
    return this.preloadedVaultLogins[0];
  }

  private quickFillVaultLabel(): string {
    const primary = this.quickFillPrimaryLogin();
    if (!primary) return '';
    if (this.quickFillIsOtp()) {
      return '快捷填入 2FA 动态码';
    }
    return '快捷填入 ' + primary.usernameHint;
  }

  private async triggerQuickVaultFill(): Promise<void> {
    const st = this.live.status;
    if (!st?.ownControl || !st.vaultOrigin || this.quickFillBusy) return;
    const isOtp = this.quickFillIsOtp();
    const target = this.quickFillPrimaryLogin();
    if (!target) {
      this.openVaultSheet();
      return;
    }
    this.quickFillBusy = true;
    try {
      const auth = await authenticateBrowserVaultBiometric(
        isOtp ? '验证身份以填入 2FA 动态码' : '验证身份以填入账号密码'
      );
      if (auth.status !== 'authenticated') {
        if (auth.status === 'failed') {
          this.showVaultTextError(auth.message || '身份验证失败，未填入账号信息');
        }
        return;
      }
      const start = Date.now();
      const res = await browserLiveAccess.vaultFill(
        this.live.conversationId,
        this.live.clientId(),
        st.controlEpoch,
        target.id,
        isOtp
      );
      if (isOtp) {
        if (!res.filled) {
          this.showVaultResourceNotice($r('app.string.browser_vault_missing_code'), true);
          return;
        }
        const end = start + (res.remainingSeconds ?? 30) * 1000;
        this.clearQuickFillTimer();
        const tick = (): void => {
          const seconds = Math.ceil((end - Date.now()) / 1000);
          if (seconds <= 0) {
            this.clearQuickFillTimer();
          }
          this.vaultNoticeText = '';
          this.vaultNoticeError = seconds <= 0;
          this.vaultNotice = seconds > 0
            ? $r('app.string.browser_vault_code', seconds)
            : $r('app.string.browser_vault_expired');
        };
        this.quickFillExpiryTimer = setInterval(tick, 1000);
        tick();
      } else {
        if (!res.filledPassword && !res.filledUsername) {
          this.showVaultResourceNotice($r('app.string.browser_vault_missing'), true);
        } else {
          this.showVaultResourceNotice(
            res.filledPassword && res.filledUsername
              ? $r('app.string.browser_vault_filled')
              : res.filledUsername
                ? $r('app.string.browser_vault_user')
                : $r('app.string.browser_vault_password'),
            false
          );
        }
      }
    } catch (err) {
      const msg = (err as Error).message;
      if (msg && msg !== 'VAULT_UNAVAILABLE') {
        this.showVaultTextError(msg);
      } else {
        this.showVaultResourceNotice($r('app.string.browser_vault_error'), true);
      }
    } finally {
      this.quickFillBusy = false;
    }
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

  private toggleQuickZoom(): void {
    if (this.live.zoomScale > 1.05) {
      this.live.resetZoom();
    } else {
      this.live.updateTransform(1.5, 0, 0, this.stageWidth, this.stageHeight);
    }
  }

  private quickZoomLabel(): string {
    if (this.live.zoomScale <= 1.05) return '1×';
    const rounded = Math.round(this.live.zoomScale * 10) / 10;
    return rounded + '×';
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

  private sendNavigateGoto(url: string): void {
    const trimmed = url.trim();
    if (!trimmed) return;
    const target = trimmed.indexOf('://') >= 0 ? trimmed : ('https://' + trimmed);
    const navEvent: BrowserNavigateEvent = { kind: 'navigate', action: 'goto', url: target.slice(0, 2048) };
    this.live.sendInteractiveInput(navEvent);
  }

  private sendTab(action: 'activate' | 'close', tabId: string): void {
    const tabEvent: BrowserTabEvent = { kind: 'tab', action, tabId };
    this.live.sendInteractiveInput(tabEvent);
  }

  private sendKey(key: string): void {
    const keyEvent: BrowserKeyEvent = { kind: 'key', key };
    this.live.sendInteractiveInput(keyEvent);
  }

  private handleSentinelImeChange(value: string): void {
    if (value === IME_SENTINEL) {
      return;
    }
    if (value.length < IME_SENTINEL.length) {
      this.sendKey('Backspace');
      this.imeDraft = IME_SENTINEL;
      return;
    }
    const committed = value.split(IME_SENTINEL).join('');
    this.imeDraft = IME_SENTINEL;
    if (committed.length > 0) {
      const textEvent: BrowserTextEvent = { kind: 'text', text: committed.slice(0, 1024) };
      this.live.sendInteractiveInput(textEvent);
    }
  }

  private async copyCurrentUrl(): Promise<void> {
    const url = this.live.status?.url ?? '';
    if (!url) return;
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
      await pasteboard.getSystemPasteboard().setData(data);
      this.copiedUrl = true;
      setTimeout((): void => { this.copiedUrl = false; }, 1500);
    } catch (_) {}
  }

  private tabLabel(tab: BrowserTabSummary): string {
    const domain = extractDisplayDomain(tab.url);
    if (domain) return domain.replace(/^www\./, '');
    return tab.title.trim() || 'Browser';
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
    Column({ space: 0 }) {
      // Playbook Top Action Header: 由你操作中 + 已开启防截屏保护 | subtle Stop | Primary 交给助手 | ×
      Row({ space: 6 }) {
        Column({ space: 1 }) {
          Row({ space: 6 }) {
            Circle().width(7).height(7).fill(this.colors.accent)
            Text('由你操作中')
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
          }.alignItems(VerticalAlign.Center)
          Text(this.copiedUrl ? '已复制链接' : ('已开启防截屏保护' + (this.domainLabel() ? (' · ' + this.domainLabel()) : '')))
            .fontSize(11)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .onClick((): void => { void this.copyCurrentUrl(); })

        Button({ type: ButtonType.Normal }) {
          Row({ space: 4 }) {
            Rect().width(7).height(7).radius(1.5).fill(this.colors.danger)
            Text($r('app.string.browser_takeover_stop'))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.danger)
          }.alignItems(VerticalAlign.Center)
        }
        .id('browser-takeover-stop')
        .height(32)
        .padding({ left: 10, right: 10 })
        .borderRadius(10)
        .backgroundColor(this.colors.dangerSoft)
        .clickEffect(xopcClickEffect())
        .enabled(this.live.busyAction === '' && !!this.live.status?.browserSessionId)
        .onClick((): void => {
          const id = this.live.conversationId;
          const target = this.live.status;
          if (target?.browserSessionId) {
            xopcHaptic('medium');
            void this.live.stopTask(id, target);
          }
        })

        Button({ type: ButtonType.Normal }) {
          Text(this.live.busyAction === 'handback'
            ? $r('app.string.browser_takeover_handing_back')
            : ((this.live.looksResolved || this.live.status?.looksResolved === true)
              ? '已完成，交还助手'
              : $r('app.string.browser_takeover_handback')))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
        }
        .id('browser-takeover-handback')
        .height(32)
        .padding({ left: 12, right: 12 })
        .borderRadius(10)
        .backgroundColor((this.live.looksResolved || this.live.status?.looksResolved === true)
          ? this.colors.success
          : this.colors.accent)
        .clickEffect(xopcClickEffect())
        .enabled(this.live.busyAction === '')
        .onClick((): void => {
          xopcHaptic('medium');
          void this.live.completeHandback();
        })

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(13).fontColor([this.colors.secondary])
        }
        .id('browser-takeover-pause')
        .width(30).height(30).padding(0).backgroundColor(this.colors.panel)
        .clickEffect(xopcClickEffect())
        .enabled(this.live.busyAction === '')
        .opacity(this.live.busyAction !== '' ? 0.4 : 1)
        .onClick((): void => {
          xopcHaptic('selection');
          void this.live.pauseTakeover('watch');
        })
      }
      .width('100%')
      .padding({ top: this.topInset + 8, bottom: 6, left: 12, right: 12 })
      .backgroundColor(this.colors.surface)
      .alignItems(VerticalAlign.Center)

      // Quick OTP input bar for MFA / verification code takeover
      if (this.live.status?.assistanceCategory === 'mfa'
        || this.live.status?.assistanceFormHints?.hasOtpInput === true
        || this.live.focus?.autocomplete === 'one-time-code') {
        Row({ space: 8 }) {
          TextInput({ text: this.otpDraft, placeholder: '输入短信 / 动态验证码' })
            .layoutWeight(1)
            .height(34)
            .fontSize(13)
            .type(InputType.Number)
            .backgroundColor(this.colors.panel)
            .borderRadius(8)
            .padding({ left: 10, right: 10 })
            .onChange((val: string): void => {
              this.otpDraft = val.slice(0, 32);
            })
            .onSubmit((): void => {
              const code = this.otpDraft.trim();
              if (code.length > 0) {
                const evt: BrowserTextEvent = { kind: 'text', text: code };
                this.live.sendInteractiveInput(evt);
                this.otpDraft = '';
              }
            })
          Button('填入', { type: ButtonType.Normal })
            .height(32)
            .padding({ left: 12, right: 12 })
            .borderRadius(8)
            .fontSize(12)
            .fontColor(this.colors.onAccent)
            .backgroundColor(this.colors.accent)
            .enabled(this.otpDraft.trim().length > 0)
            .onClick((): void => {
              const code = this.otpDraft.trim();
              if (code.length > 0) {
                const evt: BrowserTextEvent = { kind: 'text', text: code };
                this.live.sendInteractiveInput(evt);
                this.otpDraft = '';
                xopcHaptic('medium');
              }
            })
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 4, bottom: 6 })
        .backgroundColor(this.colors.surface)
        .alignItems(VerticalAlign.Center)
      }

      // Compact Multi-Tab Strip
      if ((this.live.status?.tabs?.length ?? 0) > 0) {
        Scroll() {
          Row({ space: 6 }) {
            ForEach(this.live.status?.tabs ?? [], (tab: BrowserTabSummary) => {
              Row({ space: 6 }) {
                Text(this.tabLabel(tab))
                  .fontSize(11)
                  .fontWeight(tab.active ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor(tab.active ? this.colors.accent : this.colors.secondary)
                  .maxLines(1)
                  .onClick((): void => { this.sendTab('activate', tab.id); })
                if ((this.live.status?.tabs?.length ?? 0) > 1) {
                  Text('×')
                    .fontSize(12)
                    .fontColor(this.colors.secondary)
                    .onClick((): void => { this.sendTab('close', tab.id); })
                }
              }
              .padding({ left: 10, right: 10, top: 4, bottom: 4 })
              .borderRadius(14)
              .backgroundColor(tab.active ? this.colors.accentSoft : this.colors.panel)
            }, (tab: BrowserTabSummary): string => tab.id)
          }
          .padding({ left: 12, right: 12, top: 4, bottom: 4 })
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .width('100%')
        .backgroundColor(this.colors.surface)
      }

      // Address Bar Row: Back, Reload, Editable URL, Vault Badge, Overflow Tools
      Row({ space: 6 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.arrow_left')).fontSize(16).fontColor([this.colors.foreground])
        }
        .id('browser-takeover-back')
        .width(34).height(34).padding(0).backgroundColor(this.colors.panel)
        .accessibilityText($r('app.string.browser_nav_back'))
        .onClick((): void => { this.sendNavigate('back'); })

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(15).fontColor([this.colors.foreground])
        }
        .id('browser-takeover-reload')
        .width(34).height(34).padding(0).backgroundColor(this.colors.panel)
        .accessibilityText($r('app.string.browser_nav_reload'))
        .onClick((): void => { this.sendNavigate('reload'); })

        if (this.editingAddress) {
          Row({ space: 4 }) {
            TextInput({ text: this.addressDraft, placeholder: '输入网址...' })
              .id('browser-takeover-address-input')
              .layoutWeight(1)
              .height(34)
              .fontSize(12)
              .fontColor(this.colors.foreground)
              .backgroundColor(Color.Transparent)
              .enterKeyType(EnterKeyType.Go)
              .onChange((v: string): void => { this.addressDraft = v; })
              .onSubmit((): void => {
                this.sendNavigateGoto(this.addressDraft);
                this.editingAddress = false;
              })
            Text('✕')
              .fontSize(13)
              .fontColor(this.colors.secondary)
              .padding({ right: 6 })
              .onClick((): void => { this.editingAddress = false; })
          }
          .layoutWeight(1)
          .height(34)
          .padding({ left: 8, right: 4 })
          .borderRadius(17)
          .backgroundColor(this.colors.input)
          .alignItems(VerticalAlign.Center)
        } else {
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
          .onClick((): void => {
            this.addressDraft = this.live.status?.url ?? '';
            this.editingAddress = true;
            this.imeController.stopEditing();
            this.live.dismissKeyboard();
            setTimeout((): void => {
              try {
                this.getUIContext().getFocusController().requestFocus('browser-takeover-address-input');
              } catch (_) {}
            }, 40);
          })
        }

        if (!this.editingAddress) {
          Button({ type: ButtonType.Normal }) {
            Text(this.isMobilePreset() ? '桌面版' : '手机版')
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor(!this.isMobilePreset() ? this.colors.accent : this.colors.foreground)
              .maxLines(1)
          }
          .id('browser-takeover-viewport')
          .height(32)
          .padding({ left: 8, right: 8 })
          .borderRadius(10)
          .backgroundColor(!this.isMobilePreset() ? this.colors.accentSoft : this.colors.panel)
          .enabled(this.live.busyAction === '')
          .onClick((): void => { void this.live.toggleViewportPreset(); })

          Button({ type: ButtonType.Normal }) {
            Text(this.quickZoomLabel())
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.live.zoomScale > 1.05 ? this.colors.accent : this.colors.foreground)
              .maxLines(1)
          }
          .id('browser-takeover-zoom')
          .height(32)
          .padding({ left: 8, right: 8 })
          .borderRadius(10)
          .backgroundColor(this.live.zoomScale > 1.05 ? this.colors.accentSoft : this.colors.panel)
          .onClick((): void => { this.toggleQuickZoom(); })
        }

        BrowserVaultButton({
          live: this.live,
          matchedCount: this.preloadedVaultLogins.length,
          openTrigger: this.vaultOpenTrigger,
          onOpen: (): void => {
            this.imeController.stopEditing();
            this.live.dismissKeyboard();
          },
          onNotice: (notice?: Resource): void => {
            this.clearQuickFillTimer();
            this.vaultNoticeText = '';
            this.vaultNoticeError = false;
            this.vaultNotice = notice;
          },
          onSaved: (entry: BrowserVaultLogin): void => {
            this.preloadedVaultLogins = [entry, ...this.preloadedVaultLogins];
          }
        })

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(xopcMoreIcon()).fontSize(17).fontColor([this.colors.foreground])
        }
        .width(32).height(32).padding(0).backgroundColor(this.toolsMenuOpen ? this.colors.accentSoft : this.colors.panel)
        .onClick((): void => { this.toolsMenuOpen = !this.toolsMenuOpen; })
      }
      .width('100%')
      .padding({ top: 4, bottom: 6, left: 10, right: 10 })
      .backgroundColor(this.colors.surface)
      .alignItems(VerticalAlign.Center)

      if (this.toolsMenuOpen) {
        Row({ space: 8 }) {
          Button(this.live.keyboardOpen ? '收起键盘' : '呼出键盘', { type: ButtonType.Normal })
            .height(32).padding({ left: 10, right: 10 }).borderRadius(16)
            .backgroundColor(this.live.keyboardOpen ? this.colors.accent : this.colors.panel)
            .fontColor(this.live.keyboardOpen ? this.colors.onAccent : this.colors.foreground).fontSize(12)
            .onClick((): void => {
              this.toolsMenuOpen = false;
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
          Button(this.live.dragSliderMode ? '退出滑块拖拽' : '滑块拖拽模式', { type: ButtonType.Normal })
            .height(32).padding({ left: 10, right: 10 }).borderRadius(16)
            .backgroundColor(this.live.dragSliderMode ? this.colors.accent : this.colors.panel)
            .fontColor(this.live.dragSliderMode ? this.colors.onAccent : this.colors.foreground).fontSize(12)
            .onClick((): void => {
              this.toolsMenuOpen = false;
              this.live.dragSliderMode = !this.live.dragSliderMode;
              if (this.live.dragSliderMode) {
                this.imeController.stopEditing();
                this.live.dismissKeyboard();
              }
            })
        }
        .width('100%')
        .padding({ left: 12, right: 12, bottom: 6 })
        .backgroundColor(this.colors.surface)
      }
    }
    .width('100%')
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
    // Seamless real-time sentinel IME host + compact Keyboard Accessory Bar with 1-Tap Vault Fill
    Column({ space: 0 }) {
      TextInput({
        text: this.imeDraft,
        controller: this.imeController
      })
        .id('browser-takeover-ime-input')
        .width(1)
        .height(1)
        .opacity(0.01)
        .type(this.resolveInputType())
        .enterKeyType(EnterKeyType.Send)
        .onChange((value: string): void => {
          this.handleSentinelImeChange(value);
        })
        .onSubmit((): void => {
          this.sendKey('Enter');
        })

      Scroll() {
        Row({ space: 6 }) {
          if (this.hasQuickFillLogins()) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 4 }) {
                SymbolGlyph($r('sys.symbol.lock')).fontSize(12).fontColor([this.colors.onAccent])
                Text(this.quickFillVaultLabel())
                  .fontSize(12)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.onAccent)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .constraintSize({ maxWidth: 180 })
              }.alignItems(VerticalAlign.Center)
            }
            .id('browser-ime-quick-fill')
            .height(30)
            .padding({ left: 10, right: 10 })
            .borderRadius(15)
            .backgroundColor(this.colors.accent)
            .enabled(!this.quickFillBusy)
            .onClick((): void => { void this.triggerQuickVaultFill(); })

            Button({ type: ButtonType.Normal }) {
              Text('更多账号')
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
            }
            .id('browser-ime-more-accounts')
            .height(30)
            .padding({ left: 10, right: 10 })
            .borderRadius(15)
            .backgroundColor(this.colors.input)
            .onClick((): void => { this.openVaultSheet(); })
          }
          this.quickKeyButton('Tab', 'browser-key-tab', (): void => { this.sendKey('Tab'); })
          this.quickKeyButton('⌫', 'browser-key-backspace', (): void => { this.sendKey('Backspace'); })
          this.quickKeyButton($r('app.string.browser_key_enter'), 'browser-key-enter', (): void => { this.sendKey('Enter'); })
          this.quickKeyButton($r('app.string.browser_key_paste'), 'browser-key-paste', (): void => { void this.pasteFromClipboard(); })
          this.quickKeyButton($r('app.string.browser_key_hide'), 'browser-key-hide', (): void => {
            this.imeController.stopEditing();
            this.live.dismissKeyboard();
          })
        }
        .padding({ left: 12, right: 12, top: 6, bottom: Math.max(6, this.bottomInset) })
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .width('100%')
    }
    .width('100%')
    .backgroundColor(this.colors.panel)
  }

  @Builder
  quickFillBar() {
    Row({ space: 8 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.lock')).fontSize(12).fontColor([this.colors.onAccent])
          Text(this.quickFillVaultLabel())
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }.alignItems(VerticalAlign.Center)
      }
      .id('browser-quick-fill-primary')
      .layoutWeight(1)
      .height(34)
      .padding({ left: 12, right: 12 })
      .borderRadius(17)
      .backgroundColor(this.colors.accent)
      .enabled(!this.quickFillBusy)
      .onClick((): void => { void this.triggerQuickVaultFill(); })

      Button({ type: ButtonType.Normal }) {
        Text('更多账号')
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
      }
      .id('browser-quick-fill-more')
      .height(34)
      .padding({ left: 12, right: 12 })
      .borderRadius(17)
      .backgroundColor(this.colors.input)
      .onClick((): void => { this.openVaultSheet(); })
    }
    .id('browser-takeover-quick-fill-bar')
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: Math.max(8, this.bottomInset) })
    .backgroundColor(this.colors.panel)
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
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.slider_horizontal_2')).fontSize(13).fontColor([this.colors.onAccent])
            Text($r('app.string.browser_drag_slider_hint'))
              .fontSize(12)
              .fontColor(this.colors.onAccent)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: 220 })
            Button({ type: ButtonType.Normal }) {
              Text($r('app.string.browser_takeover_done'))
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.accent)
            }
            .id('browser-slider-done')
            .height(24)
            .padding({ left: 10, right: 10 })
            .borderRadius(12)
            .backgroundColor(this.colors.onAccent)
            .onClick((): void => {
              this.dragActive = false;
              this.reticleVisible = false;
              this.live.dragSliderMode = false;
            })
          }
          .padding({ left: 12, right: 8, top: 5, bottom: 5 })
          .borderRadius(18)
          .backgroundColor(this.colors.accent)
          .opacity(0.95)
          .position({ x: 12, y: 10 })
          .transition(xopcPopTransition(this.layout.reduceMotion))
          .alignItems(VerticalAlign.Center)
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
          .clickEffect(xopcClickEffect())
          .transition(xopcPopTransition(this.layout.reduceMotion))
          .position({ x: Math.max(12, this.stageWidth - 68), y: 10 })
          .onClick((): void => {
            xopcHaptic('selection');
            xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, xopcSnapSpring(), (): void => {
              this.live.resetZoom();
            }, undefined, this.layout.reduceMotion);
          })
        }

        if (this.tapRingVisible) {
          Circle()
            .width(30)
            .height(30)
            .fill(this.colors.accentSoft)
            .stroke(this.colors.accent)
            .strokeWidth(2)
            .position({ x: this.tapRingX - 15, y: this.tapRingY - 15 })
            .transition(xopcPopTransition(this.layout.reduceMotion))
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
      } else if (this.hasQuickFillLogins()) {
        this.quickFillBar()
      }

      if (this.vaultNotice || this.vaultNoticeText) {
        Row({ space: 8 }) {
          if (this.vaultNoticeText) {
            Text(this.vaultNoticeText)
              .fontSize(13)
              .fontColor(this.vaultNoticeError ? this.colors.danger : this.colors.foreground)
              .layoutWeight(1)
          } else if (this.vaultNotice) {
            Text(this.vaultNotice)
              .fontSize(13)
              .fontColor(this.vaultNoticeError ? this.colors.danger : this.colors.foreground)
              .layoutWeight(1)
          }
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(11)
              .fontColor([this.vaultNoticeError ? this.colors.danger : this.colors.secondary])
          }
          .width(22).height(22).padding(0).backgroundColor(Color.Transparent)
          .onClick((): void => {
            this.clearQuickFillTimer();
            this.vaultNotice = undefined;
            this.vaultNoticeText = '';
            this.vaultNoticeError = false;
          })
        }
        .padding({ left: 12, right: 10, top: 6, bottom: Math.max(8, this.bottomInset) })
        .width('100%')
        .backgroundColor(this.vaultNoticeError ? this.colors.dangerSoft : this.colors.surface)
        .alignItems(VerticalAlign.Center)
      }
    }
    .id('browser-takeover-workbench')
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
  }
}
