import { image } from '@kit.ImageKit';
import {
  BrowserLiveQuality,
  BrowserLiveStatus,
  extractDisplayDomain,
} from '../common/browserLiveCoordinate';
import { xopcHaptic } from '../common/haptics';
import { xopcClickEffect, xopcRevealTransition } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { layoutState, XopcLayoutState } from '../service/layoutState';

function browserCardHeading(status: BrowserLiveStatus): string {
  const site = extractDisplayDomain(status.url);
  if (status.privacyPaused && !status.ownControl) return '画面已自动隐藏';
  if (status.outcome === 'stopped' || status.stopped) return '已停止任务';
  if (status.outcome === 'completed') return '已完成';
  if (status.outcome === 'incomplete') return '未完成';
  if (status.approvalPending) return '确认后继续';
  if (status.status === 'human') return site ? ('你正在操作 ' + site) : '你正在操作网页';
  if (status.assistanceStatus === 'queued' || status.assistanceStatus === 'resuming') {
    return '已交还，正在继续处理';
  }
  if (status.status === 'needs_user') {
    const canUseVaultInline = status.assistanceVaultAvailable === true
      && (status.assistanceCategory === 'login' || status.assistanceCategory === 'mfa');
    if (status.mode === 'extension' && !canUseVaultInline) {
      if (status.handoffBrowser === 'embedded') {
        return site ? ('请在电脑浏览器中登录 ' + site) : '请在电脑浏览器中完成操作';
      }
      return site ? ('请在电脑 Chrome 中登录 ' + site) : '请在电脑 Chrome 中登录';
    }
    const category = status.assistanceCategory;
    if (category === 'form') return site ? ('需要你填写 ' + site) : '需要你补充填写';
    if (category === 'payment') return site ? ('到达支付页，请你核对 ' + site) : '到达支付页，请你亲自核对';
    if (category === 'captcha') return site ? ('需要你完成验证 ' + site) : '需要你完成安全验证';
    if (category === 'mfa') return site ? ('需要你完成二次验证 ' + site) : '需要你完成二次验证';
    if (category === 'confirmation') return site ? ('需要你确认操作 ' + site) : '需要你确认操作';
    if (category === 'other') return site ? ('需要你操作 ' + site) : '需要你操作';
    return site ? ('需要你登录 ' + site) : '需要你登录';
  }
  return site ? ('正在处理 ' + site) : '正在处理网页';
}

function browserCardSubtitle(status: BrowserLiveStatus): string {
  const site = extractDisplayDomain(status.url);
  if (status.privacyPaused && !status.ownControl) {
    const owner = status.controlOwner?.trim() || '另一台设备';
    return site ? (owner + '正在操作 ' + site + '…') : (owner + '正在操作…');
  }
  if (status.outcome === 'stopped' || status.stopped) {
    return status.reason?.trim() || '已结束本次网页操作';
  }
  if (status.outcome === 'completed') {
    return status.reason?.trim() || site || '网页任务已完成';
  }
  if (status.status === 'human') {
    return '助手已暂停，完成后可交回';
  }
  if (status.approvalPending) {
    return status.reason?.trim() || site || '等待你的确认';
  }
  if (status.status === 'needs_user' && status.assistanceVaultAvailable === true
    && (status.assistanceCategory === 'login' || status.assistanceCategory === 'mfa')) {
    if (status.reason?.trim()) return status.reason.trim();
    return status.assistanceCategory === 'mfa'
      ? '可直接在手机安全填入验证码，助手不可见内容'
      : '可直接在手机通过密码本安全登录，无需切到浏览器';
  }
  if (status.mode === 'extension' && status.status === 'needs_user') {
    if (status.reason?.trim()) return status.reason.trim();
    if (status.handoffBrowser === 'embedded') {
      return '请在源电脑 xopc 内置浏览器的原标签完成操作，完成后可在此继续';
    }
    return '任务运行在你电脑的 Chrome 中，在电脑登录后这里会自动同步';
  }
  if (status.reason?.trim()) {
    return status.reason.trim();
  }
  if (status.status === 'needs_user') {
    if (status.assistanceCategory === 'form') return '提交后会自动继续原任务';
    if (status.assistanceCategory === 'payment') return '请在网页核对收款方与金额，助手绝不代付';
    return '登录完成后会自动继续原任务';
  }
  if (status.actionLabel?.trim()) {
    return status.actionLabel.trim();
  }
  if (status.mode === 'extension') {
    return site ? ('电脑上的 Chrome · ' + site) : '电脑上的 Chrome';
  }
  return site || '内置浏览器';
}

function browserNeedsUserPrimaryLabel(status: BrowserLiveStatus): string {
  const category = status.assistanceCategory;
  if (category === 'form') return '去填写';
  if (category === 'payment') return '去核对支付';
  if (category === 'captcha' || category === 'mfa' || category === 'confirmation' || category === 'other') {
    return '我来操作';
  }
  return '去登录';
}

function browserNeedsUserSecondaryLabel(status: BrowserLiveStatus): string {
  if (!status.assistanceCategory || status.assistanceCategory === 'login') {
    return '已扫码，继续';
  }
  return '已完成，继续';
}

function browserCardDotColor(status: BrowserLiveStatus, colors: XopcThemeColors): Resource {
  if (status.status === 'needs_user' || status.approvalPending) return colors.attentionForeground;
  if (status.status === 'human') return colors.accent;
  return colors.success;
}

@ComponentV2
export struct XopcChatBrowserActivityCard {
  @Require @Param status: BrowserLiveStatus;
  @Param busy: boolean = false;
  @Param thumbnail?: image.PixelMap = undefined;
  @Param quality: BrowserLiveQuality = 'normal';
  @Event onOpen: () => void = (): void => {};
  @Event onTakeover: () => void = (): void => {};
  @Event onHandback: () => void = (): void => {};
  @Event onStopTask: () => void = (): void => {};
  @Event onVaultSignIn?: () => void = undefined;
  @Local colors: XopcThemeColors = appThemeColors;

  private domainText(): string {
    return extractDisplayDomain(this.status.url);
  }

  private isPrivacyPaused(): boolean {
    return Boolean(this.status.privacyPaused && !this.status.ownControl);
  }

  private isWaiting(): boolean {
    return this.status.status === 'needs_user'
      && this.status.assistanceStatus !== 'queued'
      && this.status.assistanceStatus !== 'resuming';
  }

  private isHuman(): boolean {
    return this.status.status === 'human' && this.status.available && !this.status.stopped;
  }

  private isStopped(): boolean {
    return this.status.outcome === 'stopped' || this.status.stopped === true;
  }

  private isCompleted(): boolean {
    return this.status.outcome === 'completed';
  }

  private needsSourceDevice(): boolean {
    return this.status.mode === 'extension' && this.isWaiting() && !this.canUseInlineVault();
  }

  private canUseInlineVault(): boolean {
    return this.isWaiting()
      && !this.isStopped()
      && !this.isPrivacyPaused()
      && this.status.approvalPending !== true
      && this.status.takeoverPending !== true
      && this.status.assistanceVaultAvailable === true
      && Boolean(this.status.assistanceId)
      && (this.status.assistanceCategory === 'login' || this.status.assistanceCategory === 'mfa')
      && this.onVaultSignIn !== undefined;
  }

  private hasThumbnail(): boolean {
    return Boolean(
      this.status.available
      && this.status.mode === 'managed'
      && !this.isPrivacyPaused()
      && !this.isStopped()
      && this.status.status !== 'ended'
      && this.thumbnail
    );
  }

  private canOpen(): boolean {
    return Boolean(this.status.available && !this.isPrivacyPaused() && this.status.status !== 'ended' && !this.isStopped());
  }

  private canStop(): boolean {
    return Boolean(
      this.status.available
      && this.status.mode === 'managed'
      && this.status.status !== 'ended'
      && !this.isStopped()
      && !this.isPrivacyPaused()
      && this.status.status !== 'human'
      && this.status.approvalPending !== true
    );
  }

  private iconSymbol(): Resource {
    if (this.isStopped()) return $r('sys.symbol.xmark_circle');
    if (this.isCompleted()) return $r('sys.symbol.checkmark_circle');
    if (this.status.approvalPending) return $r('sys.symbol.checkmark_shield_fill');
    if (this.isHuman()) return $r('sys.symbol.mouse');
    if (this.isWaiting()) {
      if (this.status.assistanceCategory === 'form') return $r('sys.symbol.pencil_line');
      return $r('sys.symbol.lock');
    }
    return $r('sys.symbol.link');
  }

  private badgeFill(): Resource {
    if (this.isStopped()) return this.colors.grouped;
    if (this.isCompleted()) return this.colors.successSoft;
    if (this.isWaiting() || this.status.approvalPending) return this.colors.attentionFill;
    return this.colors.accentSoft;
  }

  private badgeTint(): Resource {
    if (this.isStopped()) return this.colors.secondary;
    if (this.isCompleted()) return this.colors.success;
    if (this.isWaiting() || this.status.approvalPending) return this.colors.attentionForeground;
    return this.colors.accent;
  }

  @Builder
  subtleStopButton() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 5 }) {
        Rect()
          .width(8)
          .height(8)
          .radius(1.5)
          .fill(this.colors.danger)
        Text($r('app.string.browser_takeover_stop'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.danger)
      }.alignItems(VerticalAlign.Center)
    }
    .id('browser-banner-stop')
    .height(30)
    .padding({ left: 10, right: 10 })
    .borderRadius(8)
    .backgroundColor(this.colors.dangerSoft)
    .enabled(!this.busy)
    .onClick((): void => { this.onStopTask(); })
  }

  build() {
    if (this.isPrivacyPaused()) {
      Row({ space: 10 }) {
        Stack() {
          Rect().width(32).height(32).radius(10).fill(this.colors.grouped)
          SymbolGlyph($r('sys.symbol.lock'))
            .fontSize(15)
            .fontColor([this.colors.secondary])
        }.width(32).height(32)

        Column({ space: 2 }) {
          Text('画面已自动隐藏')
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(browserCardSubtitle(this.status))
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }
      .id('browser-privacy-paused-card')
      .width('100%')
      .padding(12)
      .borderRadius(this.colors.corner(16))
      .backgroundColor(this.colors.panel)
      .alignItems(VerticalAlign.Center)
    } else {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          Row({ space: 10 }) {
            Stack({ alignContent: Alignment.BottomEnd }) {
              Stack() {
                Rect().width(32).height(32).radius(10).fill(this.badgeFill())
                SymbolGlyph(this.iconSymbol())
                  .fontSize(15)
                  .fontColor([this.badgeTint()])
              }.width(32).height(32)

              if (this.status.available && this.status.status === 'running' && !this.isStopped() && !this.status.approvalPending) {
                Circle()
                  .width(8)
                  .height(8)
                  .fill(browserCardDotColor(this.status, this.colors))
                  .stroke(this.colors.panel)
                  .strokeWidth(1.5)
              }
            }.width(32).height(32)

            Column({ space: 2 }) {
              Text(browserCardHeading(this.status))
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
                .maxLines(this.needsSourceDevice() ? 2 : 1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })

              Text(browserCardSubtitle(this.status))
                .fontSize(12)
                .lineHeight(17)
                .fontColor(this.colors.secondary)
                .maxLines(this.needsSourceDevice() ? 4 : 2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          }
          .layoutWeight(1)
          .alignItems(VerticalAlign.Center)

          if (this.isHuman()) {
            Button({ type: ButtonType.Normal }) {
              Text($r('app.string.browser_takeover_handback'))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.onAccent)
            }
            .id('browser-banner-handback')
            .height(30)
            .padding({ left: 12, right: 12 })
            .borderRadius(8)
            .backgroundColor(this.colors.accent)
            .enabled(!this.busy)
            .onClick((): void => { this.onHandback(); })
          } else if (this.canStop()) {
            this.subtleStopButton()
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)

        if (this.hasThumbnail() && this.thumbnail) {
          Column({ space: 0 }) {
            Row({ space: 6 }) {
              Row({ space: 3 }) {
                Circle().width(5).height(5).fill(this.colors.border)
                Circle().width(5).height(5).fill(this.colors.border)
                Circle().width(5).height(5).fill(this.colors.border)
              }
              Text(this.domainText() || this.status.url || 'Browser')
                .fontSize(10)
                .fontFamily('monospace')
                .fontColor(this.colors.tertiary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
            }
            .width('100%')
            .height(24)
            .padding({ left: 8, right: 8 })
            .backgroundColor(this.colors.surface)
            .alignItems(VerticalAlign.Center)

            Stack({ alignContent: Alignment.TopStart }) {
              Image(this.thumbnail)
                .width('100%')
                .height(this.status.viewport.preset === 'mobile' ? 196 : 156)
                .objectFit(ImageFit.Cover)
                .backgroundColor(this.colors.browserPreviewBackground)

              Row() {
                if (this.status.status === 'running') {
                  Row({ space: 5 }) {
                    Circle()
                      .width(6)
                      .height(6)
                      .fill(this.quality === 'snapshot' ? this.colors.warningForeground : this.colors.success)
                    Text(this.quality === 'snapshot' ? '低频截图' : '实时画面')
                      .fontSize(10)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(Color.White)
                  }
                  .padding({ left: 7, right: 8, top: 3, bottom: 3 })
                  .borderRadius(10)
                  .backgroundColor(this.colors.scrim)
                  .alignItems(VerticalAlign.Center)
                }
                Blank().layoutWeight(1)
                Stack() {
                  Circle().width(24).height(24).fill(this.colors.scrim)
                  SymbolGlyph($r('sys.symbol.arrow_up_left_and_arrow_down_right'))
                    .fontSize(11)
                    .fontColor([Color.White])
                }.width(24).height(24)
              }
              .width('100%')
              .padding({ left: 8, right: 8, top: 8 })
              .alignItems(VerticalAlign.Center)
              .hitTestBehavior(HitTestMode.None)
            }
            .width('100%')
          }
          .width('100%')
          .borderRadius(10)
          .clip(true)
          .backgroundColor(this.colors.surface)
          .onClick((): void => {
            if (this.busy) return;
            if (this.isWaiting() && !this.needsSourceDevice()) this.onTakeover();
            else this.onOpen();
          })
        }

        // Unified horizontal Primary-left / Secondary-right actions
        if (this.canUseInlineVault() && this.onVaultSignIn) {
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Text(this.status.assistanceCategory === 'mfa' ? '安全填入验证码' : '密码本安全登录')
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.onAccent)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .id('browser-banner-vault-action')
            .layoutWeight(1)
            .height(38)
            .padding({ left: 12, right: 12 })
            .borderRadius(10)
            .backgroundColor(this.colors.accent)
            .enabled(!this.busy)
            .onClick((): void => { this.onVaultSignIn?.(); })

            Button({ type: ButtonType.Normal }) {
              Text(this.status.mode === 'extension' ? '已在电脑完成，继续' : '去浏览器操作')
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .id('browser-banner-fallback-action')
            .height(38)
            .padding({ left: 12, right: 12 })
            .borderRadius(10)
            .backgroundColor(this.colors.input)
            .enabled(!this.busy)
            .onClick((): void => {
              if (this.status.mode === 'extension') this.onHandback();
              else this.onTakeover();
            })
          }.width('100%')
        } else if (this.needsSourceDevice() && !this.status.approvalPending) {
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Text('已在电脑完成，继续')
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.onAccent)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .id('browser-banner-extension-handback')
            .layoutWeight(1)
            .height(38)
            .padding({ left: 12, right: 12 })
            .borderRadius(10)
            .backgroundColor(this.colors.accent)
            .enabled(!this.busy)
            .onClick((): void => { this.onHandback(); })

            if (this.canOpen()) {
              Button({ type: ButtonType.Normal }) {
                Text('查看画面')
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .maxLines(1)
              }
              .id('browser-banner-open')
              .height(38)
              .padding({ left: 14, right: 14 })
              .borderRadius(10)
              .backgroundColor(this.colors.input)
              .enabled(!this.busy)
              .onClick((): void => { this.onOpen(); })
            }
          }.width('100%')
        } else if (this.isWaiting() && !this.status.approvalPending && this.canOpen()) {
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Text(browserNeedsUserPrimaryLabel(this.status))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.onAccent)
                .maxLines(1)
            }
            .id('browser-banner-takeover')
            .layoutWeight(1)
            .height(38)
            .padding({ left: 12, right: 12 })
            .borderRadius(10)
            .backgroundColor(this.colors.accent)
            .enabled(!this.busy)
            .onClick((): void => { this.onTakeover(); })

            Button({ type: ButtonType.Normal }) {
              Text(browserNeedsUserSecondaryLabel(this.status))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
                .maxLines(1)
            }
            .id('browser-banner-resume')
            .layoutWeight(1)
            .height(38)
            .padding({ left: 12, right: 12 })
            .borderRadius(10)
            .backgroundColor(this.colors.input)
            .enabled(!this.busy)
            .onClick((): void => { this.onHandback(); })
          }.width('100%')
        } else if (this.canOpen() && !this.hasThumbnail() && !this.isHuman() && !this.status.approvalPending) {
          Button({ type: ButtonType.Normal }) {
            Text('查看画面')
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
          }
          .id('browser-banner-open')
          .width('100%')
          .height(36)
          .borderRadius(10)
          .backgroundColor(this.colors.input)
          .enabled(!this.busy)
          .onClick((): void => { this.onOpen(); })
        }
      }
      .id(this.isWaiting() ? 'browser-takeover-banner' : 'browser-activity-card')
      .width('100%')
      .padding(12)
      .borderRadius(this.colors.corner(16))
      .clip(true)
      .backgroundColor(this.isWaiting() || this.status.approvalPending ? this.colors.attentionFill : this.colors.panel)
    }
  }
}

@ComponentV2
export struct XopcFloatingBrowserBar {
  @Require @Param status: BrowserLiveStatus;
  @Param busy: boolean = false;
  @Event onOpen: () => void = (): void => {};
  @Event onTakeover: () => void = (): void => {};
  @Event onHandback: () => void = (): void => {};
  @Event onStopTask: () => void = (): void => {};
  @Event onVaultSignIn?: () => void = undefined;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;

  private isPrivacyPaused(): boolean {
    return Boolean(this.status.privacyPaused && !this.status.ownControl);
  }

  private isWaiting(): boolean {
    return this.status.status === 'needs_user'
      && this.status.assistanceStatus !== 'queued'
      && this.status.assistanceStatus !== 'resuming';
  }

  private isHuman(): boolean {
    return this.status.status === 'human' && this.status.available && !this.status.stopped;
  }

  private needsSourceDevice(): boolean {
    return this.status.mode === 'extension' && this.isWaiting() && !this.canUseInlineVault();
  }

  private canUseInlineVault(): boolean {
    return this.isWaiting()
      && !(this.status.outcome === 'stopped' || this.status.stopped === true)
      && !this.isPrivacyPaused()
      && this.status.approvalPending !== true
      && this.status.takeoverPending !== true
      && this.status.assistanceVaultAvailable === true
      && Boolean(this.status.assistanceId)
      && (this.status.assistanceCategory === 'login' || this.status.assistanceCategory === 'mfa')
      && this.onVaultSignIn !== undefined;
  }

  private canOpen(): boolean {
    return Boolean(this.status.available && !this.isPrivacyPaused() && this.status.status !== 'ended' && !this.status.stopped);
  }

  private canStop(): boolean {
    return Boolean(
      this.status.available
      && this.status.mode === 'managed'
      && this.status.status !== 'ended'
      && !this.status.stopped
      && !this.isPrivacyPaused()
      && this.status.status !== 'human'
      && this.status.approvalPending !== true
    );
  }

  build() {
    Row({ space: 8 }) {
      Row({ space: 8 }) {
        Circle().width(7).height(7)
          .fill(this.isPrivacyPaused() ? this.colors.secondary : browserCardDotColor(this.status, this.colors))
        Column({ space: 1 }) {
          Text(browserCardHeading(this.status))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(browserCardSubtitle(this.status))
            .fontSize(11)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        if (this.busy || !this.canOpen()) return;
        if (this.isWaiting() && !this.needsSourceDevice()) this.onTakeover();
        else this.onOpen();
      })

      if (this.isHuman()) {
        Button({ type: ButtonType.Normal }) {
          Text($r('app.string.browser_takeover_handback'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
        }
        .height(30)
        .padding({ left: 10, right: 10 })
        .borderRadius(8)
        .backgroundColor(this.colors.accent)
        .clickEffect(xopcClickEffect())
        .enabled(!this.busy)
        .onClick((): void => { xopcHaptic('medium'); this.onHandback(); })
      } else if (this.needsSourceDevice()) {
        Button({ type: ButtonType.Normal }) {
          Text($r('app.string.browser_takeover_continue'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
        }
        .height(30)
        .padding({ left: 10, right: 10 })
        .borderRadius(8)
        .backgroundColor(this.colors.accent)
        .clickEffect(xopcClickEffect())
        .enabled(!this.busy)
        .onClick((): void => { xopcHaptic('light'); this.onHandback(); })
      } else if (this.canOpen() && !this.status.approvalPending) {
        Button({ type: ButtonType.Normal }) {
          Text(this.isWaiting() ? $r('app.string.browser_takeover_action') : $r('app.string.browser_takeover_view'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.isWaiting() ? this.colors.onAccent : this.colors.foreground)
        }
        .height(30)
        .padding({ left: 10, right: 10 })
        .borderRadius(8)
        .backgroundColor(this.isWaiting() ? this.colors.accent : this.colors.input)
        .clickEffect(xopcClickEffect())
        .enabled(!this.busy)
        .onClick((): void => {
          xopcHaptic(this.isWaiting() ? 'medium' : 'light');
          if (this.isWaiting()) this.onTakeover();
          else this.onOpen();
        })
      }

      if (this.canStop()) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 4 }) {
            Rect().width(7).height(7).radius(1.5).fill(this.colors.danger)
            Text($r('app.string.browser_takeover_stop'))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.danger)
          }.alignItems(VerticalAlign.Center)
        }
        .height(30)
        .padding({ left: 9, right: 9 })
        .borderRadius(8)
        .backgroundColor(this.colors.dangerSoft)
        .clickEffect(xopcClickEffect())
        .enabled(!this.busy)
        .onClick((): void => { xopcHaptic('medium'); this.onStopTask(); })
      }
    }
    .id('chat-floating-browser-bar')
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .borderRadius(this.colors.corner(16))
    .backgroundColor(this.isWaiting() || this.status.approvalPending ? this.colors.attentionFill : this.colors.panel)
    .transition(xopcRevealTransition(TransitionEdge.TOP, this.layout.reduceMotion))
    .alignItems(VerticalAlign.Center)
  }
}
