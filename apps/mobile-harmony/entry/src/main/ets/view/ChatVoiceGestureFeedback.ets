import { XOPC_MOTION_MICRO_MS, xopcComposerSpring, xopcMotionDuration, xopcRevealTransition } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcVoiceRecordingDestination } from '../common/voiceRecordingGesture';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { chatVoiceDurationText } from './chatViewHelpers';

const WAVEFORM_INDICES: number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

@ComponentV2
export struct XopcChatVoiceGestureFeedback {
  @Param destination: XopcVoiceRecordingDestination = 'send';
  @Param seconds: number = 0;
  @Param bottomRegionHeight: number = 0;

  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local waveTick: number = 0;
  private waveTimer: number = -1;

  aboutToAppear(): void {
    this.syncWaveTimer();
  }

  aboutToDisappear(): void {
    this.stopWaveTimer();
  }

  @Monitor('layout.reduceMotion', 'layout.foreground')
  onMotionPolicyChange(): void {
    this.syncWaveTimer();
  }

  private syncWaveTimer(): void {
    if (this.layout.reduceMotion || !this.layout.foreground) {
      this.stopWaveTimer();
      return;
    }
    if (this.waveTimer === -1) {
      this.waveTimer = setInterval((): void => {
        this.waveTick = (this.waveTick + 1) % 36;
      }, 90);
    }
  }

  private stopWaveTimer(): void {
    if (this.waveTimer !== -1) {
      clearInterval(this.waveTimer);
      this.waveTimer = -1;
    }
  }

  private barHeight(index: number): number {
    if (this.layout.reduceMotion) return 10;
    const centerBias = 1 - Math.abs((index - 7.5) / 7.5) * 0.42;
    const phase = (this.waveTick / 36) * Math.PI * 2 + (index * 0.65);
    const wave = (Math.sin(phase) * 0.5 + 0.5) * 0.68 + (Math.sin(phase * 2 - index * 0.3) * 0.5 + 0.5) * 0.32;
    return Math.round(5 + wave * centerBias * 17);
  }

  build() {
    Row({ space: 14 }) {
      Stack() {
        SymbolGlyph($r('sys.symbol.xmark')).fontSize(19)
          .fontColor([this.destination === 'cancel' ? this.colors.danger : this.colors.secondary])
      }.id('chat-voice-cancel-target').width(48).height(48).borderRadius(24)
        .backgroundColor(this.destination === 'cancel' ? this.colors.input : Color.Transparent)
        .scale({ x: this.destination === 'cancel' ? 1.12 : 1, y: this.destination === 'cancel' ? 1.12 : 1 })
        .opacity(this.destination === 'text' ? 0.38 : 1)
        .animation(this.layout.reduceMotion
          ? { duration: 0, curve: Curve.Linear }
          : { duration: XOPC_MOTION_MICRO_MS, curve: xopcComposerSpring() })
        .accessibilityText($r('app.string.voice_slide_cancel'))
      Column({ space: 6 }) {
        Row({ space: 3 }) {
          ForEach(WAVEFORM_INDICES, (index: number) => {
            Column() {}
              .width(2.5)
              .height(this.barHeight(index))
              .borderRadius(2)
              .backgroundColor(this.destination === 'cancel' ? this.colors.danger : this.colors.accent)
              .animation({ duration: xopcMotionDuration(80, this.layout.reduceMotion), curve: Curve.EaseOut })
          }, (index: number): string => index.toString())
        }.height(22).alignItems(VerticalAlign.Center)
        Text(chatVoiceDurationText(this.seconds)).fontSize(11).fontWeight(FontWeight.Medium)
          .fontColor(this.destination === 'cancel' ? this.colors.danger : this.colors.secondary)
      }.layoutWeight(1).alignItems(HorizontalAlign.Center)
      Stack() {
        SymbolGlyph($r('sys.symbol.text_alignleft')).fontSize(21)
          .fontColor([this.destination === 'text' ? this.colors.accent : this.colors.secondary])
      }.id('chat-voice-text-target').width(48).height(48).borderRadius(24)
        .backgroundColor(this.destination === 'text' ? this.colors.accentSoft : Color.Transparent)
        .scale({ x: this.destination === 'text' ? 1.12 : 1, y: this.destination === 'text' ? 1.12 : 1 })
        .opacity(this.destination === 'cancel' ? 0.38 : 1)
        .animation(this.layout.reduceMotion
          ? { duration: 0, curve: Curve.Linear }
          : { duration: XOPC_MOTION_MICRO_MS, curve: xopcComposerSpring() })
        .accessibilityText($r('app.string.voice_slide_text'))
    }.id('chat-voice-gesture-feedback').width('82%').constraintSize({ maxWidth: 340 }).height(80)
      .padding({ left: 16, right: 16 }).borderRadius(40)
      .backgroundColor(this.colors.panel)
      .margin({ bottom: this.bottomRegionHeight + 16 })
      .transition(xopcRevealTransition(TransitionEdge.BOTTOM, this.layout.reduceMotion))
      .hitTestBehavior(HitTestMode.None)
  }
}
