import { common } from '@kit.AbilityKit';
import { xopcConfirmDialog } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { xopcFormatCaptureTime } from '../common/noteRecordingAudio';
import { formatRecordingTimestampRef } from '../common/notePresentation';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { userErrorMessage } from '../common/userError';
import { XopcNoteRecording, XopcNoteRecordingSegment } from '../model/noteRecording';
import { noteRecordingCapture, XopcNoteRecordingCapture } from '../service/noteRecordingCapture';
import { noteRecordingPlayback, XopcNoteRecordingPlayback } from '../service/noteRecordingPlayback';
import { appSettings } from '../service/settings';
import {
  buildPostRecordingSuggestions,
  XopcNoteRecordingViewModel,
  XopcPostRecordingSuggestion,
} from '../viewmodel/noteRecordingViewModel';
import { XopcEmptyHint, XopcSheetHeader } from './MobileComponents';

/** Inline live recording bar rendered directly on the unified note canvas while capturing a clip. */
@ComponentV2
export struct XopcNoteLiveRecordingBar {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local capture: XopcNoteRecordingCapture = noteRecordingCapture;
  @Param noteId: string = '';
  @Param showTimestampAction: boolean = false;
  @Event onInsertTimestamp: (refText: string) => void = (_refText: string): void => {};

  private levelWidth(factor: number): number {
    return Math.max(4, Math.min(20, Math.round(4 + this.capture.level * 16 * factor)));
  }

  private emitTimestampRef(): void {
    const isZh = appSettings.effectiveLanguage().startsWith('zh');
    const refText = formatRecordingTimestampRef(Math.max(1, this.capture.clipIndex), this.capture.elapsedMs, isZh);
    this.onInsertTimestamp(refText);
  }

  build() {
    if (this.capture.isRecordingNote(this.noteId)) {
      Column({ space: 10 }) {
        Row({ space: 10 }) {
          Row({ space: 6 }) {
            Circle()
              .width(8).height(8)
              .fill(this.capture.phase === 'paused' ? this.colors.secondary : this.colors.danger)
            Text(this.capture.phase === 'finishing'
              ? $r('app.string.note_recording_saving')
              : this.capture.phase === 'paused'
                ? $r('app.string.note_recording_paused')
                : this.capture.phase === 'error'
                  ? $r('app.string.note_recording_save_failed')
                  : $r('app.string.note_recording_clip_label', Math.max(1, this.capture.clipIndex)))
              .fontSize(13).fontWeight(FontWeight.Medium)
              .fontColor(this.capture.phase === 'error' ? this.colors.danger : this.colors.foreground)
          }.alignItems(VerticalAlign.Center)

          if (this.capture.phase === 'recording') {
            Row({ space: 2 }) {
              Row() {}.width(3).height(this.levelWidth(0.7)).borderRadius(2).backgroundColor(this.colors.danger)
              Row() {}.width(3).height(this.levelWidth(1.0)).borderRadius(2).backgroundColor(this.colors.danger)
              Row() {}.width(3).height(this.levelWidth(0.8)).borderRadius(2).backgroundColor(this.colors.danger)
            }.height(20).alignItems(VerticalAlign.Center)
          }

          Blank().layoutWeight(1)

          Text(xopcFormatCaptureTime(this.capture.elapsedMs))
            .id('note-recording-timer')
            .fontSize(13).fontFamily('monospace').fontWeight(FontWeight.Medium)
            .fontColor(this.colors.secondary)
        }.width('100%').alignItems(VerticalAlign.Center)

        if (this.capture.liveTranscript.trim()) {
          Text(this.capture.liveTranscript.trim())
            .id('note-recording-live-transcript')
            .fontSize(13).lineHeight(19).fontColor(this.colors.secondary)
            .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        } else if (this.capture.phase === 'recording') {
          Text(this.capture.liveReconnecting
            ? $r('app.string.note_recording_live_reconnecting')
            : this.capture.liveActive
              ? $r('app.string.note_recording_listening_live')
              : $r('app.string.note_recording_recording_audio'))
            .fontSize(12).fontColor(this.colors.tertiary).width('100%')
        }

        if (this.capture.phase === 'error') {
          Text($r('app.string.note_recording_saved_local_hint'))
            .fontSize(12).lineHeight(18).fontColor(this.colors.warningForeground)
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .borderRadius(this.colors.corner(10))
            .backgroundColor(this.colors.warningFill)
            .width('100%')
          if (this.capture.error) {
            Text(userErrorMessage(this.capture.error, 'save')).fontSize(12).fontColor(this.colors.danger).width('100%')
          }
          Row({ space: 8 }) {
            Button($r('app.string.retry'), { type: ButtonType.Normal })
              .id('note-recording-retry').layoutWeight(1).height(36).fontSize(13).fontWeight(FontWeight.Medium)
              .borderRadius(18).backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { void this.capture.retryFinish(); })
            Button($r('app.string.note_recording_discard'), { type: ButtonType.Normal })
              .id('note-recording-discard').layoutWeight(1).height(36).fontSize(13).fontWeight(FontWeight.Medium)
              .borderRadius(18).backgroundColor(this.colors.input).fontColor(this.colors.secondary)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { void this.capture.cancel(); })
          }.width('100%')
        } else {
          Row({ space: 8 }) {
            Button($r('app.string.cancel'), { type: ButtonType.Normal })
              .id('note-recording-cancel').height(36).padding({ left: 14, right: 14 })
              .fontSize(13).fontWeight(FontWeight.Medium).borderRadius(18)
              .backgroundColor(this.colors.input).fontColor(this.colors.secondary)
              .enabled(this.capture.phase !== 'finishing')
              .clickEffect(xopcClickEffect())
              .onClick((): void => { void this.capture.cancel(); })
            Button(this.capture.phase === 'paused' ? $r('app.string.note_recording_resume') : $r('app.string.note_recording_pause'),
              { type: ButtonType.Normal })
              .id('note-recording-pause-toggle').height(36).padding({ left: 14, right: 14 })
              .fontSize(13).fontWeight(FontWeight.Medium).borderRadius(18)
              .backgroundColor(this.colors.input).fontColor(this.colors.foreground)
              .enabled(this.capture.phase === 'recording' || this.capture.phase === 'paused')
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.capture.togglePause(); })
            if (this.showTimestampAction && (this.capture.phase === 'recording' || this.capture.phase === 'paused')) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 4 }) {
                  SymbolGlyph($r('sys.symbol.clock')).fontSize(13).fontColor([this.colors.accent])
                  Text($r('app.string.note_recording_mark_time')).fontSize(13).fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent)
                }.alignItems(VerticalAlign.Center)
              }
              .id('note-recording-insert-timestamp').height(36).padding({ left: 12, right: 12 })
              .borderRadius(18).backgroundColor(this.colors.accentSoft)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.emitTimestampRef(); })
            }
            Blank().layoutWeight(1)
            Button($r('app.string.note_recording_finish'), { type: ButtonType.Normal })
              .id('note-recording-stop').height(36).padding({ left: 18, right: 18 })
              .fontSize(13).fontWeight(FontWeight.Medium).borderRadius(18)
              .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
              .enabled(this.capture.phase === 'recording' || this.capture.phase === 'paused')
              .clickEffect(xopcClickEffect())
              .onClick((): void => { void this.capture.stop(); })
          }.width('100%').alignItems(VerticalAlign.Center)
        }
      }
      .id('note-live-recording-bar')
      .width('100%')
      .padding(14)
      .borderRadius(this.colors.corner(16))
      .backgroundColor(this.colors.panel)
      .alignItems(HorizontalAlign.Start)
    }
  }
}

/** Compact multi-clip audio pill strip + transcript trigger + calm post-recording AI suggestion strip. */
@ComponentV2
export struct XopcNoteRecordingsStrip {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local playback: XopcNoteRecordingPlayback = noteRecordingPlayback;
  @Local capture: XopcNoteRecordingCapture = noteRecordingCapture;
  @Require @Param recordingsModel: XopcNoteRecordingViewModel;
  @Param noteId: string = '';
  @Event onOpenTranscript: () => void = (): void => {};
  @Event onStartRecording: () => void = (): void => {};
  @Event onAskAiWithPrompt: (prompt: string) => void = (_prompt: string): void => {};

  private clipDurationLabel(recording: XopcNoteRecording): string {
    if (this.playback.isActive(recording.id) && this.playback.player.position > 0) {
      return xopcFormatCaptureTime(Math.round(this.playback.player.position * 1000))
        + ' / ' + xopcFormatCaptureTime(recording.durationMs);
    }
    return xopcFormatCaptureTime(recording.durationMs);
  }

  private suggestionLabel(item: XopcPostRecordingSuggestion): Resource {
    if (item.labelKey === 'summarize') return $r('app.string.note_recording_suggest_summarize');
    if (item.labelKey === 'extract_tasks') return $r('app.string.note_recording_suggest_tasks');
    if (item.labelKey === 'merge_note') return $r('app.string.note_recording_suggest_merge');
    return $r('app.string.note_recording_suggest_ask');
  }

  private isZh(): boolean {
    return appSettings.effectiveLanguage().startsWith('zh');
  }

  private toggleClipPlayback(recording: XopcNoteRecording): void {
    const context = this.getUIContext().getHostContext() as common.Context;
    void this.playback.togglePlay(context, recording);
  }

  private canPlayClip(recording: XopcNoteRecording): boolean {
    return recording.status === 'ready' && Boolean(recording.audioAttachmentId || recording.audioUrl);
  }

  build() {
    if (this.recordingsModel.recordings.length > 0) {
      Column({ space: 10 }) {
        // Compact audio clip pill(s) + transcript trigger + append clip button
        Scroll() {
          Row({ space: 8 }) {
            ForEach(this.recordingsModel.recordings, (recording: XopcNoteRecording) => {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  SymbolGlyph(this.playback.isPlaying(recording.id)
                    ? $r('sys.symbol.pause_fill')
                    : $r('sys.symbol.play_fill'))
                    .fontSize(11)
                    .fontColor([this.playback.isActive(recording.id) ? this.colors.onAccent : this.colors.accent])
                  Text($r('app.string.note_recording_clip_label', recording.clipIndex))
                    .fontSize(12).fontWeight(FontWeight.Medium)
                    .fontColor(this.playback.isActive(recording.id) ? this.colors.onAccent : this.colors.foreground)
                  Text(this.clipDurationLabel(recording))
                    .fontSize(11).fontFamily('monospace')
                    .fontColor(this.playback.isActive(recording.id) ? this.colors.onAccent : this.colors.secondary)
                }.alignItems(VerticalAlign.Center)
              }
              .id('note-recording-pill-' + recording.id)
              .height(32).padding({ left: 11, right: 11 }).borderRadius(16)
              .backgroundColor(this.playback.isActive(recording.id) ? this.colors.accent : this.colors.panel)
              .enabled(this.canPlayClip(recording) && (!this.playback.loading || !this.playback.isActive(recording.id)))
              .opacity(this.canPlayClip(recording) ? 1 : 0.55)
              .clickEffect(xopcClickEffect())
              .onClick((): void => {
                if (this.canPlayClip(recording)) this.toggleClipPlayback(recording);
              })
            }, (recording: XopcNoteRecording): string =>
              recording.id + ':' + recording.status + ':' + recording.durationMs.toString())

            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                SymbolGlyph($r('sys.symbol.doc_plaintext')).fontSize(12).fontColor([this.colors.secondary])
                Text($r('app.string.note_recording_transcript')).fontSize(12).fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.secondary)
              }.alignItems(VerticalAlign.Center)
            }
            .id('note-recording-open-transcript')
            .height(32).padding({ left: 11, right: 11 }).borderRadius(16)
            .backgroundColor(this.colors.grouped)
            .clickEffect(xopcClickEffect())
            .onClick((): void => { this.onOpenTranscript(); })

            if (!this.capture.active) {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.mic')).fontSize(14).fontColor([this.colors.secondary])
              }
              .id('note-recording-append-clip')
              .width(32).height(32).padding(0)
              .backgroundColor(this.colors.grouped)
              .accessibilityText($r('app.string.note_recording_append'))
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.onStartRecording(); })
            }
          }.alignItems(VerticalAlign.Center)
        }
        .width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)

        if (this.playback.noteId === this.noteId && this.playback.error) {
          Text(userErrorMessage(this.playback.error, 'generic'))
            .fontSize(12).fontColor(this.colors.danger).width('100%')
        }

        // Calm post-recording suggestion strip wired into note AI chat
        if (this.recordingsModel.postRecordingClip) {
          Column({ space: 8 }) {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.star')).fontSize(13).fontColor([this.colors.accent])
              Text($r('app.string.note_recording_post_hint', this.recordingsModel.postRecordingClip.clipIndex))
                .fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.xmark')).fontSize(12).fontColor([this.colors.tertiary])
              }
              .id('note-recording-suggestion-dismiss')
              .width(26).height(26).padding(0).backgroundColor(Color.Transparent)
              .accessibilityText($r('app.string.cancel'))
              .onClick((): void => { this.recordingsModel.dismissSuggestions(); })
            }.width('100%').alignItems(VerticalAlign.Center)

            Scroll() {
              Row({ space: 8 }) {
                ForEach(buildPostRecordingSuggestions(this.isZh()), (item: XopcPostRecordingSuggestion) => {
                  Button(this.suggestionLabel(item), { type: ButtonType.Normal })
                    .id('note-recording-suggest-' + item.id)
                    .height(30).padding({ left: 12, right: 12 }).borderRadius(15)
                    .fontSize(12).fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent)
                    .backgroundColor(this.colors.accentSoft)
                    .clickEffect(xopcClickEffect())
                    .onClick((): void => {
                      this.recordingsModel.dismissSuggestions();
                      this.onAskAiWithPrompt(item.prompt);
                    })
                }, (item: XopcPostRecordingSuggestion): string => item.id)
              }
            }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
          }
          .id('note-recording-suggestion-strip')
          .width('100%')
          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
          .borderRadius(this.colors.corner(14))
          .backgroundColor(this.colors.panel)
          .alignItems(HorizontalAlign.Start)
        }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }
  }
}

/** Grouped raw transcript sheet showing all clips 1..N with playback and clip deletion. */
@ComponentV2
export struct XopcNoteTranscriptSheet {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local playback: XopcNoteRecordingPlayback = noteRecordingPlayback;
  @Require @Param recordingsModel: XopcNoteRecordingViewModel;
  @Event onClose: () => void = (): void => {};
  @Event onAskAi: (prompt: string) => void = (_prompt: string): void => {};

  private async confirmDeleteClip(recording: XopcNoteRecording): Promise<void> {
    const confirmed = await xopcConfirmDialog(this.getUIContext(), {
      title: $r('app.string.delete'),
      message: $r('app.string.note_recording_delete_confirm', recording.clipIndex),
      confirmLabel: $r('app.string.delete'),
      destructive: true,
    });
    if (!confirmed) return;
    if (this.playback.isActive(recording.id)) await this.playback.stop();
    await this.recordingsModel.deleteRecording(recording.id);
  }

  private canPlay(recording: XopcNoteRecording): boolean {
    return recording.status === 'ready' && Boolean(recording.audioAttachmentId || recording.audioUrl);
  }

  private togglePlay(recording: XopcNoteRecording): void {
    if (!this.canPlay(recording)) return;
    const context = this.getUIContext().getHostContext() as common.Context;
    void this.playback.togglePlay(context, recording);
  }

  @Builder
  clipGroup(recording: XopcNoteRecording) {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            SymbolGlyph(this.playback.isPlaying(recording.id)
              ? $r('sys.symbol.pause_fill')
              : $r('sys.symbol.play_fill'))
              .fontSize(12).fontColor([this.colors.accent])
            Text($r('app.string.note_recording_clip_label', recording.clipIndex))
              .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            Text(xopcFormatCaptureTime(recording.durationMs))
              .fontSize(12).fontFamily('monospace').fontColor(this.colors.secondary)
          }.alignItems(VerticalAlign.Center)
        }
        .id('transcript-play-' + recording.id)
        .height(32).padding({ left: 10, right: 10 }).borderRadius(16)
        .backgroundColor(this.colors.accentSoft)
        .enabled(this.canPlay(recording))
        .opacity(this.canPlay(recording) ? 1 : 0.55)
        .clickEffect(xopcClickEffect())
        .onClick((): void => { this.togglePlay(recording); })

        Blank().layoutWeight(1)

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.trash')).fontSize(15).fontColor([this.colors.tertiary])
        }
        .id('transcript-delete-' + recording.id)
        .width(34).height(34).padding(0).backgroundColor(Color.Transparent)
        .enabled(this.recordingsModel.deletingId !== recording.id)
        .accessibilityText($r('app.string.delete'))
        .clickEffect(xopcClickEffect())
        .onClick((): void => { void this.confirmDeleteClip(recording); })
      }.width('100%').alignItems(VerticalAlign.Center)

      if (recording.segments.length > 0) {
        Column({ space: 8 }) {
          ForEach(recording.segments, (segment: XopcNoteRecordingSegment) => {
            Row({ space: 8 }) {
              Text(xopcFormatCaptureTime(segment.startedAtMs))
                .fontSize(11).fontFamily('monospace').fontColor(this.colors.tertiary)
                .padding({ top: 3 })
              Column({ space: 2 }) {
                if (segment.speakerLabel) {
                  Text(segment.speakerLabel).fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                }
                Text(segment.text).fontSize(14).lineHeight(21).fontColor(this.colors.foreground).width('100%')
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            }.width('100%').alignItems(VerticalAlign.Top)
          }, (segment: XopcNoteRecordingSegment): string => recording.id + ':' + segment.sequence.toString())
        }.width('100%').alignItems(HorizontalAlign.Start)
      } else if (recording.transcriptText.trim()) {
        Text(recording.transcriptText.trim())
          .fontSize(14).lineHeight(22).fontColor(this.colors.foreground).width('100%')
      } else {
        Text($r('app.string.note_recording_transcript_empty'))
          .fontSize(13).fontColor(this.colors.tertiary).width('100%')
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(this.colors.corner(14))
    .backgroundColor(this.colors.panel)
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column() {
      XopcSheetHeader({ heading: $r('app.string.note_recording_transcript'), onClose: this.onClose })
      Column({ space: 12 }) {
        if (this.recordingsModel.error) {
          Text(userErrorMessage(this.recordingsModel.error, 'collection'))
            .fontSize(13).fontColor(this.colors.danger).width('100%')
        }
        if (!this.recordingsModel.recordings.length) {
          XopcEmptyHint({ message: $r('app.string.note_recording_transcript_empty'), centered: true })
        } else {
          List({ space: 12 }) {
            ForEach(this.recordingsModel.recordings, (recording: XopcNoteRecording) => {
              ListItem() { this.clipGroup(recording) }
            }, (recording: XopcNoteRecording): string =>
              recording.id + ':' + recording.updatedAt.toString() + ':' + recording.segments.length.toString())
          }.layoutWeight(1).width('100%').scrollBar(BarState.Off)

          Button($r('app.string.note_recording_ask_ai_button'), { type: ButtonType.Normal })
            .id('transcript-ask-ai')
            .width('100%').height(44).borderRadius(22)
            .fontSize(14).fontWeight(FontWeight.Medium)
            .backgroundColor(this.colors.accentSoft).fontColor(this.colors.accent)
            .clickEffect(xopcClickEffect())
            .onClick((): void => {
              this.onClose();
              this.onAskAi('');
            })
        }
      }.width('100%').layoutWeight(1).padding({ left: 20, right: 20, top: 4, bottom: 20 }).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').backgroundColor(this.colors.surface).alignItems(HorizontalAlign.Start)
  }
}
