import { image } from '@kit.ImageKit';
import { BrowserLiveStatus, extractDisplayDomain } from '../common/browserLiveCoordinate';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';

function browserActivityStatusBadge(status: BrowserLiveStatus): string {
  if (status.outcome === 'stopped') return '已停止';
  if (status.outcome === 'completed') return '已完成';
  if (status.outcome === 'incomplete') return '未完成';
  if (status.status === 'needs_user') return '需要操作';
  if (status.status === 'human') return '已接管';
  return '运行中';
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

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Row({ space: 10 }) {
          Stack() {
            Circle().width(32).height(32)
              .fill(this.isWaiting() ? this.colors.attentionFill : this.colors.accentSoft)
            SymbolGlyph($r('sys.symbol.link'))
              .fontSize(15)
              .fontColor([this.isWaiting() ? this.colors.attentionForeground : this.colors.accent])
          }.width(32).height(32)

          Column({ space: 2 }) {
            Row({ space: 6 }) {
              Text('浏览器')
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
                .maxLines(1)
              if (this.status.available && this.status.status !== 'ended') {
                Circle().width(6).height(6)
                  .fill(browserActivityDotColor(this.status, this.colors))
              }
              Text(browserActivityStatusBadge(this.status))
                .fontSize(12)
                .fontColor(this.isWaiting() ? this.colors.attentionForeground : this.colors.secondary)
                .maxLines(1)
            }.alignItems(VerticalAlign.Center)

            if (this.needsSourceDevice()) {
              Text(this.status.handoffBrowser === 'embedded'
                ? $r('app.string.browser_takeover_embedded_hint') : $r('app.string.browser_takeover_extension_hint'))
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            } else if (this.domainText() || this.status.reason) {
              Text(this.domainText() || (this.status.reason ?? ''))
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }
        .layoutWeight(1)
        .alignItems(VerticalAlign.Center)

        if (this.canStop()) {
          Button({ type: ButtonType.Normal }) {
            Text('◉ 停止')
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.danger)
          }
          .id('browser-banner-stop')
          .height(30)
          .padding({ left: 10, right: 10 })
          .borderRadius(15)
          .backgroundColor(this.colors.surface)
          .enabled(!this.busy)
          .onClick((): void => { this.onStopTask(); })
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      if (this.hasThumbnail() && this.thumbnail) {
        Image(this.thumbnail)
          .width('100%')
          .height(this.status.viewport.preset === 'mobile' ? 210 : 170)
          .objectFit(ImageFit.Cover)
          .borderRadius(10)
          .clip(true)
          .backgroundColor(this.colors.browserPreviewBackground)
          .onClick((): void => {
            if (this.busy) return;
            if (this.isWaiting()) this.onTakeover();
            else this.onOpen();
          })
      }

      if (this.canOpen()) {
        Button({ type: ButtonType.Normal }) {
          Text(this.isWaiting() ? $r('app.string.browser_takeover_action') : '打开标签页')
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.isWaiting() ? this.colors.onAccent : this.colors.foreground)
        }
        .id(this.isWaiting() ? 'browser-banner-takeover' : 'browser-banner-open')
        .width('100%')
        .height(38)
        .borderRadius(10)
        .backgroundColor(this.isWaiting() ? this.colors.accent : this.colors.input)
        .enabled(!this.busy)
        .onClick((): void => {
          if (this.isWaiting()) this.onTakeover();
          else this.onOpen();
        })
      }
    }
    .id(this.isWaiting() ? 'browser-takeover-banner' : 'browser-activity-card')
    .width('100%')
    .padding(12)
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

  build() {
    Row({ space: 8 }) {
      Row({ space: 8 }) {
        Circle().width(7).height(7)
          .fill(browserActivityDotColor(this.status, this.colors))
        Column({ space: 1 }) {
          Text(browserActivityStatusBadge(this.status))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.domainText() || this.status.reason) {
            Text(this.domainText() || (this.status.reason ?? ''))
              .fontSize(11)
              .fontColor(this.colors.secondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        if (this.busy || !this.canOpen()) return;
        if (this.isWaiting()) this.onTakeover();
        else this.onOpen();
      })

      if (this.canOpen()) {
        Button({ type: ButtonType.Normal }) {
          Text(this.isWaiting() ? '接管' : '打开')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.isWaiting() ? this.colors.onAccent : this.colors.foreground)
        }
        .height(30)
        .padding({ left: 10, right: 10 })
        .borderRadius(15)
        .backgroundColor(this.isWaiting() ? this.colors.accent : this.colors.input)
        .enabled(!this.busy)
        .onClick((): void => {
          if (this.isWaiting()) this.onTakeover();
          else this.onOpen();
        })
      }

      if (this.canStop()) {
        Button({ type: ButtonType.Normal }) {
          Text('◉ 停止')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.danger)
        }
        .height(30)
        .padding({ left: 10, right: 10 })
        .borderRadius(15)
        .backgroundColor(this.colors.surface)
        .enabled(!this.busy)
        .onClick((): void => { this.onStopTask(); })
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
