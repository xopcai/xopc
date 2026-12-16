import { xopcConfirmDialog } from '../common/dialogActions';
import { image } from '@kit.ImageKit';
import { BrowserLiveStatus, extractDisplayDomain } from '../common/browserLiveCoordinate';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';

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

  private activityTitle(): Resource | string {
    if (this.status.outcome === 'stopped') return $r('app.string.browser_task_stopped');
    if (this.status.outcome === 'completed') return $r('app.string.browser_task_finished');
    if (this.status.outcome === 'incomplete') return $r('app.string.browser_task_incomplete');
    if (this.status.status === 'needs_user') return $r('app.string.browser_takeover_banner_title');
    if (this.status.status === 'human') return $r('app.string.browser_activity_manual');
    if (this.status.assistanceId) return $r('app.string.browser_activity_resuming');
    if (this.status.actionLabel && this.status.actionLabel.trim().length > 0) {
      return this.status.actionLabel.trim();
    }
    return $r('app.string.browser_activity_running');
  }

  private isWaiting(): boolean {
    return this.status.status === 'needs_user';
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Stack() {
          Circle().width(10).height(10)
            .fill(this.isWaiting() ? this.colors.attentionForeground : this.colors.success)
            .opacity(0.25)
          Circle().width(6).height(6)
            .fill(this.isWaiting() ? this.colors.attentionForeground : this.colors.success)
        }.width(16).height(16)
        Column({ space: 2 }) {
          Text(this.activityTitle())
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.status.mode === 'extension' && this.status.status === 'needs_user') {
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
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)

      if (this.status.available && this.status.mode === 'managed' && !this.status.privacyPaused && this.thumbnail) {
        Stack({ alignContent: Alignment.TopEnd }) {
          Image(this.thumbnail)
            .width('100%')
            .height(this.status.viewport.preset === 'mobile' ? 210 : 170)
            .objectFit(ImageFit.Cover)
            .backgroundColor(this.colors.browserPreviewBackground)
            .onClick((): void => {
              if (this.isWaiting()) this.onTakeover();
              else this.onOpen();
            })
        }
        .width('100%')
        .clip(true)
      }

      if (this.status.available && !this.status.privacyPaused && !(this.status.mode === 'extension' && this.status.status === 'needs_user')) {
        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.mouse')).fontSize(15).fontColor([this.colors.onAccent])
              Text(this.isWaiting() ? $r('app.string.browser_takeover_action') : $r('app.string.browser_live_open'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.onAccent)
            }.alignItems(VerticalAlign.Center)
          }
          .id('browser-banner-takeover')
          .layoutWeight(1)
          .height(36)
          .borderRadius(this.colors.corner(12))
          .clipShape(this.colors.cornerClip(12))
          .backgroundColor(this.colors.accent)
          .enabled(!this.busy)
          .onClick((): void => {
            if (this.isWaiting()) this.onTakeover();
            else this.onOpen();
          })

          if (!this.isWaiting() && this.status.mode === 'managed' && this.status.status === 'running') {
            Button({ type: ButtonType.Normal }) {
              Text($r('app.string.browser_takeover_action'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.foreground)
            }
            .height(36)
            .padding({ left: 12, right: 12 })
            .borderRadius(this.colors.corner(12))
            .clipShape(this.colors.cornerClip(12))
            .backgroundColor(this.colors.surface)
            .enabled(!this.busy)
            .onClick((): void => { this.onTakeover(); })
          }

          if (this.status.mode === 'managed') {
            Button({ type: ButtonType.Normal }) {
              Text($r('app.string.browser_stop_task'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.danger)
            }
            .id('browser-banner-stop')
            .height(36)
            .padding({ left: 12, right: 12 })
            .borderRadius(this.colors.corner(12))
            .clipShape(this.colors.cornerClip(12))
            .backgroundColor(this.colors.panel)
            .enabled(!this.busy)
            .onClick((): void => {
              const target = this.status;
              void xopcConfirmDialog(this.getUIContext(), {
                message: $r('app.string.browser_stop_message'), confirmLabel: $r('app.string.browser_stop_task'), destructive: true
              }).then((ok: boolean): void => {
                if (ok && this.status.browserSessionId === target.browserSessionId && this.status.runId === target.runId) {
                  this.onStopTask();
                }
              });
            })
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 10 })
      }
    }
    .id(this.status.status === 'needs_user' ? 'browser-takeover-banner' : 'browser-activity-card')
    .width('100%')
    .borderRadius(this.colors.corner(16))
    .clip(true)
    .backgroundColor(this.colors.panel)
  }
}
