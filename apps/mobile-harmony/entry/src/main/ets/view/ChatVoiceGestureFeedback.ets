import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcVoiceRecordingDestination } from '../common/voiceRecordingGesture';
import { chatVoiceDurationText } from './chatViewHelpers';

@ComponentV2
export struct XopcChatVoiceGestureFeedback {
  @Param destination: XopcVoiceRecordingDestination = 'send';
  @Param seconds: number = 0;
  @Param bottomRegionHeight: number = 0;

  @Local colors: XopcThemeColors = appThemeColors;

  build() {
    Row({ space: 16 }) {
      Stack() {
        SymbolGlyph($r('sys.symbol.xmark')).fontSize(19)
          .fontColor([this.destination === 'cancel' ? this.colors.danger : this.colors.secondary])
      }.id('chat-voice-cancel-target').width(48).height(48).borderRadius(24)
        .backgroundColor(this.destination === 'cancel' ? this.colors.input : Color.Transparent)
        .opacity(this.destination === 'text' ? 0.4 : 1)
        .accessibilityText($r('app.string.voice_slide_cancel'))
      Column({ space: 4 }) {
        SymbolGlyph($r('sys.symbol.waveform')).fontSize(25).fontColor([this.colors.accent])
        Text(chatVoiceDurationText(this.seconds)).fontSize(11).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.secondary)
      }.layoutWeight(1).alignItems(HorizontalAlign.Center)
      Stack() {
        SymbolGlyph($r('sys.symbol.text_alignleft')).fontSize(21)
          .fontColor([this.destination === 'text' ? this.colors.accent : this.colors.secondary])
      }.id('chat-voice-text-target').width(48).height(48).borderRadius(24)
        .backgroundColor(this.destination === 'text' ? this.colors.accentSoft : Color.Transparent)
        .opacity(this.destination === 'cancel' ? 0.4 : 1)
        .accessibilityText($r('app.string.voice_slide_text'))
    }.id('chat-voice-gesture-feedback').width('82%').constraintSize({ maxWidth: 340 }).height(80)
      .padding({ left: 16, right: 16 }).borderRadius(40)
      .backgroundColor(this.colors.panel)
      .margin({ bottom: this.bottomRegionHeight + 16 })
      .hitTestBehavior(HitTestMode.None)
  }
}
