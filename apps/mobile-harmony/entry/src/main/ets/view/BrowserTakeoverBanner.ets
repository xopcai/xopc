import { xopcConfirmDialog } from '../common/dialogActions';
import { image } from '@kit.ImageKit';
import { BrowserLiveStatus, extractDisplayDomain } from '../common/browserLiveCoordinate';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';

function browserActivityTitle(status: BrowserLiveStatus): Resource | string {
  if (status.outcome === 'stopped') return $r('app.string.browser_task_stopped');
  if (status.outcome === 'completed') return $r('app.string.browser_task_finished');
  if (status.outcome === 'incomplete') return $r('app.string.browser_task_incomplete');
  if (status.status === 'needs_user') return $r('app.string.browser_takeover_banner_title');
  if (status.status === 'human') return $r('app.string.browser_activity_manual');
  if (status.assistanceId) return $r('app.string.browser_activity_resuming');
  if (status.actionLabel && status.actionLabel.trim().length > 0) {
    return status.actionLabel.trim();
  }
  return $r('app.string.browser_activity_running');
}

function browserActivityDotColor(status: BrowserLiveStatus, colors: XopcThemeColors): Resource {
  if (status.status === 'needs_user') return colors.attentionForeground;
  if (status.status === 'human') return colors.accent;
  return colors.success;
}

@ComponentV2
export struct XopcChatBrowserActivityCard {
  @Require @Param status: BrowserLiveStatus;
  @Param busy: boolean = false;
  @Param thumbnail?: image.PixelMap = undefined;
  @Event onOpen: () => void = (): void => {};
  @Event onTakeover: () => void = (): void => {};
  @Event onStopTask: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;

  private domainText(): string {
    return extractDisplayDomain(this.status.url);
  }

  private isWaiting(): boolean {
    return this.status.status === 'needs_user';
  }

  private needsSourceDevice(): boolean {
    return this.status.mode === 'extension' && this.isWaiting();
  }

  private hasThumbnail(): boolean {
    return Boolean(this.status.available && this.status.mode === 'managed' && !this.status.privacyPaused && this.thumbnail);
  }

  private canOpen(): boolean {
    return Boolean(this.status.available && !this.status.privacyPaused && !this.needsSourceDevice());
  }

  private canStop(): boolean {
    return Boolean(this.status.available && this.status.mode === 'managed' && this.status.status !== 'ended');
  }

  private confirmStopTask(): void {
    const target = this.status;
    void xopcConfirmDialog(this.getUIContext(), {
      message: $r('app.string.browser_stop_message'),
      confirmLabel: $r('app.string.browser_stop_task'),
      destructive: true,
    }).then((ok: boolean): void => {
      if (ok && this.status.browserSessionId === target.browserSessionId && this.status.runId === target.runId) {
        this.onStopTask();
      }
    });
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Row({ space: 8 }) {
          Stack() {
            Circle().width(10).height(10)
              .fill(browserActivityDotColor(this.status, this.colors))
              .opacity(0.25)
            Circle().width(6).height(6)
              .fill(browserActivityDotColor(this.status, this.colors))
          }.width(16).height(16)
          Column({ space: 2 }) {
            Text(browserActivityTitle(this.status))
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (this.needsSourceDevice()) {
              Text(this.status.handoffBrowser === 'embedded'
                ? $r('app.string.browser_takeover_embedded_hint') : $r('app.string.browser_takeover_extension_hint'))
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            } else if (this.status.reason || this.domainText()) {
              Text(this.status.reason || this.domainText())
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          if (!this.hasThumbnail() && !this.isWaiting() && this.canOpen()) {
            Text('↗')
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.secondary)
          }
        }
        .layoutWeight(1)
        .alignItems(VerticalAlign.Center)
        .onClick((): void => {
          if (!this.busy && !this.hasThumbnail() && !this.isWaiting() && this.canOpen()) {
            this.onOpen();
          }
        })

        if (this.canStop()) {
          Button({ type: ButtonType.Normal }) {
            Text($r('app.string.browser_stop_task'))
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.danger)
          }
          .id('browser-banner-stop')
          .height(30)
          .padding({ left: 10, right: 10 })
          .borderRadius(this.colors.corner(10))
          .clipShape(this.colors.cornerClip(10))
          .backgroundColor(this.colors.surface)
          .enabled(!this.busy)
          .onClick((): void => { this.confirmStopTask(); })
        }
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)

      if (this.hasThumbnail() && this.thumbnail) {
        Stack({ alignContent: Alignment.TopEnd }) {
          Image(this.thumbnail)
            .width('100%')
            .height(this.status.viewport.preset === 'mobile' ? 210 : 170)
            .objectFit(ImageFit.Cover)
            .backgroundColor(this.colors.browserPreviewBackground)
            .onClick((): void => {
              if (this.busy) return;
              if (this.isWaiting()) this.onTakeover();
              else this.onOpen();
            })
          Text('↗')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .margin({ top: 8, right: 8 })
            .borderRadius(12)
            .backgroundColor(this.colors.scrim)
            .hitTestBehavior(HitTestMode.None)
        }
        .width('100%')
        .clip(true)
      }

      if (this.isWaiting() && this.canOpen()) {
        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.mouse')).fontSize(15).fontColor([this.colors.onAccent])
              Text($r('app.string.browser_takeover_action'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.onAccent)
            }.alignItems(VerticalAlign.Center)
          }
          .id('browser-banner-takeover')
          .height(34)
          .padding({ left: 14, right: 14 })
          .borderRadius(this.colors.corner(12))
          .clipShape(this.colors.cornerClip(12))
          .backgroundColor(this.colors.accent)
          .enabled(!this.busy)
          .onClick((): void => { this.onTakeover(); })
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 10 })
      }
    }
    .id(this.isWaiting() ? 'browser-takeover-banner' : 'browser-activity-card')
    .width('100%')
    .borderRadius(this.colors.corner(16))
    .clip(true)
    .backgroundColor(this.isWaiting() ? this.colors.attentionFill : this.colors.panel)
  }
}

@ComponentV2
export struct XopcFloatingBrowserBar {
  @Require @Param status: BrowserLiveStatus;
  @Param busy: boolean = false;
  @Event onOpen: () => void = (): void => {};
  @Event onTakeover: () => void = (): void => {};
  @Event onStopTask: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;

  private domainText(): string {
    return extractDisplayDomain(this.status.url);
  }

  private isWaiting(): boolean {
    return this.status.status === 'needs_user';
  }

  private needsSourceDevice(): boolean {
    return this.status.mode === 'extension' && this.isWaiting();
  }

  private canOpen(): boolean {
    return Boolean(this.status.available && !this.status.privacyPaused && !this.needsSourceDevice());
  }

  private canStop(): boolean {
    return Boolean(this.status.available && this.status.mode === 'managed' && this.status.status !== 'ended');
  }

  private confirmStopTask(): void {
    const target = this.status;
    void xopcConfirmDialog(this.getUIContext(), {
      message: $r('app.string.browser_stop_message'),
      confirmLabel: $r('app.string.browser_stop_task'),
      destructive: true,
    }).then((ok: boolean): void => {
      if (ok && this.status.browserSessionId === target.browserSessionId && this.status.runId === target.runId) {
        this.onStopTask();
      }
    });
  }

  build() {
    Row({ space: 8 }) {
      Row({ space: 8 }) {
        Stack() {
          Circle().width(10).height(10)
            .fill(browserActivityDotColor(this.status, this.colors))
            .opacity(0.25)
          Circle().width(6).height(6)
            .fill(browserActivityDotColor(this.status, this.colors))
        }.width(16).height(16)
        Column({ space: 1 }) {
          Text(browserActivityTitle(this.status))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.status.reason || this.domainText()) {
            Text(this.status.reason || this.domainText())
              .fontSize(11)
              .fontColor(this.colors.secondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (!this.isWaiting() && this.canOpen()) {
          Text('↗')
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
        }
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        if (this.busy || !this.canOpen()) return;
        if (this.isWaiting()) this.onTakeover();
        else this.onOpen();
      })

      if (this.isWaiting() && this.canOpen()) {
        Button({ type: ButtonType.Normal }) {
          Text($r('app.string.browser_takeover_action'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
        }
        .height(30)
        .padding({ left: 10, right: 10 })
        .borderRadius(this.colors.corner(10))
        .clipShape(this.colors.cornerClip(10))
        .backgroundColor(this.colors.accent)
        .enabled(!this.busy)
        .onClick((): void => { this.onTakeover(); })
      }

      if (this.canStop()) {
        Button({ type: ButtonType.Normal }) {
          Text($r('app.string.browser_stop_task'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.danger)
        }
        .height(30)
        .padding({ left: 10, right: 10 })
        .borderRadius(this.colors.corner(10))
        .clipShape(this.colors.cornerClip(10))
        .backgroundColor(this.colors.surface)
        .enabled(!this.busy)
        .onClick((): void => { this.confirmStopTask(); })
      }
    }
    .id('chat-floating-browser-bar')
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .borderRadius(this.colors.corner(16))
    .backgroundColor(this.isWaiting() ? this.colors.attentionFill : this.colors.panel)
    .alignItems(VerticalAlign.Center)
  }
}
