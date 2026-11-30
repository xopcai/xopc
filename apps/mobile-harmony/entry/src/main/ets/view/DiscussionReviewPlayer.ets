import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { xopcFormatCaptureTime } from '../common/discussionAudio';
import { discussionReviewPlayback, XopcDiscussionReviewPlayback } from '../service/discussionReviewPlayback';

/** Minimalist floating mini audio control capsule shown only while note audio playback is active. */
@ComponentV2
export struct XopcDiscussionReviewPlayer {
  @Param noteId: string = '';
  @Local colors: XopcThemeColors = appThemeColors;
  @Local playback: XopcDiscussionReviewPlayback = discussionReviewPlayback;
  @Monitor('noteId')
  onNoteChanged(): void { if (this.playback.noteId !== this.noteId) void this.playback.stop(); }
  aboutToDisappear(): void { if (this.playback.noteId === this.noteId) void this.playback.stop(); }

  private totalMs(): number {
    if (this.playback.sourceEndMs > this.playback.sourceStartMs) {
      return this.playback.sourceEndMs - this.playback.sourceStartMs;
    }
    return Math.max(0, Math.round(this.playback.player.duration * 1000));
  }

  private progressRatio(): number {
    const total = this.totalMs();
    if (total <= 0) return 0;
    const elapsed = Math.max(0, this.playback.player.position * 1000);
    return Math.max(0, Math.min(1, elapsed / total));
  }

  private timeLabel(): string {
    const current = this.playback.sourceStartMs + Math.round(this.playback.player.position * 1000);
    const end = this.playback.sourceEndMs > 0
      ? this.playback.sourceEndMs
      : Math.round(this.playback.player.duration * 1000);
    if (end > 0) return xopcFormatCaptureTime(current) + ' / ' + xopcFormatCaptureTime(end);
    return xopcFormatCaptureTime(current);
  }

  build() {
    if (this.playback.noteId === this.noteId) {
      Row({ space: 10 }) {
        Button({ type: ButtonType.Circle }) {
          if (this.playback.loading) {
            LoadingProgress().width(16).height(16).color(this.colors.accent)
          } else {
            SymbolGlyph(this.playback.player.state === 'playing' ? $r('sys.symbol.pause_fill') : $r('sys.symbol.play_fill'))
              .fontSize(15).fontColor([this.colors.accent])
          }
        }.id('note-mini-audio-toggle').width(36).height(36).padding(0).backgroundColor(this.colors.accentSoft)
          .enabled(!this.playback.loading).clickEffect(xopcClickEffect())
          .accessibilityText(this.playback.player.state === 'playing' ? $r('app.string.pause') : $r('app.string.resume'))
          .onClick((): void => { void this.playback.player.toggle(); })

        Column({ space: 4 }) {
          Row({ space: 6 }) {
            Text(this.timeLabel())
              .fontSize(12).fontFamily('monospace').fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            if (this.playback.loading) {
              Text($r('app.string.discussion_clip_loading')).fontSize(11).fontColor(this.colors.secondary).maxLines(1)
            } else if (this.playback.error || this.playback.player.error) {
              Text($r('app.string.discussion_audio_unavailable')).fontSize(11).fontColor(this.colors.danger).maxLines(1)
            }
          }.width('100%')
          Stack({ alignContent: Alignment.Start }) {
            Row().width('100%').height(3).borderRadius(2).backgroundColor(this.colors.input)
            Row().width(Math.round(this.progressRatio() * 100).toString() + '%').height(3).borderRadius(2).backgroundColor(this.colors.accent)
          }.width('100%')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(13).fontColor([this.colors.secondary])
        }.id('note-mini-audio-close').width(32).height(32).padding(0).backgroundColor(this.colors.grouped)
          .clickEffect(xopcClickEffect()).accessibilityText($r('app.string.close'))
          .onClick((): void => { void this.playback.stop(); })
      }.id('note-mini-audio-capsule').width('100%').height(50).padding({ left: 8, right: 8 })
        .backgroundColor(this.colors.panel).backgroundBlurStyle(BlurStyle.Thin)
        .borderRadius(25).alignItems(VerticalAlign.Center)
    }
  }
}
