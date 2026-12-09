import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcComputerTakeover } from '../service/computerTakeover';
import { layoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { XopcBrowserLiveWebSurface } from './BrowserLiveWebSurface';

@ComponentV2
export struct XopcComputerTakeoverView {
  @Require @Param takeover: XopcComputerTakeover;
  @Local colors: XopcThemeColors = appThemeColors;

  private chinese(): boolean { return appSettings.effectiveLanguage().startsWith('zh'); }

  private status(): string {
    const zh = this.chinese();
    if (this.takeover.phase === 'requesting') return zh ? '请在桌面确认接管' : 'Approve takeover on the desktop';
    if (this.takeover.phase === 'connecting') return zh ? '正在连接桌面窗口' : 'Connecting to the desktop window';
    if (this.takeover.phase === 'returning') return zh ? '正在交还给智能体' : 'Returning control to the agent';
    if (this.takeover.phase === 'active') return this.takeover.clickRefused
      ? (zh ? '点击未执行，请检查桌面窗口是否可见' : 'Click refused. Check that the desktop window is visible.')
      : (zh ? '点按画面操作桌面窗口' : 'Tap the video to control the desktop window');
    if (this.takeover.reason === 'denied') return zh ? '桌面未批准接管' : 'Desktop takeover was declined';
    if (this.takeover.reason === 'busy') return zh ? '桌面正在处理另一项接管' : 'Another desktop takeover is in progress';
    if (this.takeover.reason === 'unavailable') return zh ? '当前没有可接管的电脑窗口' : 'No desktop window is available for takeover';
    return zh ? '桌面接管连接已结束' : 'Desktop takeover has ended';
  }

  build() {
    Column() {
      Row({ space: 12 }) {
        Button(this.chinese() ? '关闭' : 'Close').id('computer-takeover-close')
          .onClick((): void => { this.takeover.close(); })
        Text(this.chinese() ? '电脑窗口' : 'Desktop window').fontSize(16).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground).layoutWeight(1)
        if (this.takeover.phase === 'active') {
          Button(this.chinese() ? '交还给智能体' : 'Return to agent').id('computer-takeover-return')
            .onClick((): void => { this.takeover.returnToAgent(); })
        }
      }.width('100%').padding(16)
      Stack() {
        if (['connecting', 'active', 'returning'].includes(this.takeover.phase)) {
          XopcBrowserLiveWebSurface({ live: this.takeover, allowTakeoverInput: true })
        }
        if (this.takeover.phase === 'requesting' || this.takeover.phase === 'error') {
          Text(this.status()).fontSize(16).fontColor(this.colors.foreground)
        }
      }.width('100%').layoutWeight(1)
      if (['connecting', 'active', 'returning'].includes(this.takeover.phase)) {
        Text(this.status()).fontSize(13).fontColor(this.colors.secondary).padding(16)
      }
    }.id('computer-takeover-view').width('100%').height('100%').backgroundColor(this.colors.surface)
      .padding({ top: this.getUIContext().px2vp(layoutState.systemTopInsetPx), bottom: 16 })
  }
}
