import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { fileIo as fs, fileUri } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { XopcClarificationCard } from './ClarificationCard';
import { XopcClarificationCommand } from '../model/clarification';
import {
  XopcVoiceArtifact,
  XopcVoicePendingApproval,
  XopcVoiceSentAttachment,
  XopcVoiceTranscriptEntry,
} from '../model/voice';
import { attachmentMime } from '../common/attachments';
import { xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { xopcHaptic } from '../common/haptics';
import { xopcClickEffect, xopcFadeTransition, xopcMotionDuration } from '../common/motionTokens';
import { appThemeColors, xopcRoundedClip, XopcThemeColors } from '../common/themePalette';
import { optimizeImageForUpload } from '../service/imageUploadOptimizer';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcVoiceCall } from '../service/voiceCall';
import { userErrorMessage } from '../common/userError';
import { XopcFloatingAudioCard, XopcFloatingAudioPosition } from './FloatingAudioCard';
import { XopcSheetHeader } from './MobileComponents';

const XOPC_VOICE_IMAGE_MAX_RAW_BYTES: number = 92 * 1024;
const XOPC_VOICE_IMAGE_TARGET_BYTES: number = 80 * 1024;

interface XopcVoiceCallControl {
  label: Resource;
  symbol: Resource;
  controlId: string;
  active: boolean;
  available: boolean;
  action: () => void;
}

@ComponentV2
export struct XopcVoiceCallView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Require @Param call: XopcVoiceCall;
  @Param viewportWidth: number = 0;
  @Param viewportHeight: number = 0;
  @Local miniPosition: XopcFloatingAudioPosition = new XopcFloatingAudioPosition();
  @Local now: number = Date.now();
  @Local orbPulse: boolean = false;
  @Local drawerOpen: boolean = false;
  @Local pickingImage: boolean = false;
  private timer: number = -1;
  private pulseTimer: number = -1;
  private transcriptScrollTimer: number = -1;
  private transcriptScroller: Scroller = new Scroller();

  aboutToAppear(): void {
    this.timer = setInterval((): void => { this.now = Date.now(); }, 1000);
    this.syncPulseTimer();
  }

  aboutToDisappear(): void {
    clearInterval(this.timer);
    this.timer = -1;
    this.stopPulseTimer();
    this.clearTranscriptScrollTimer();
  }

  @Monitor('layout.reduceMotion', 'layout.foreground', 'call.phase', 'call.expanded', 'call.muted', 'call.held')
  onPulseEligibilityChange(): void {
    this.syncPulseTimer();
    if (this.call.phase === 'idle' || !this.call.expanded) {
      this.drawerOpen = false;
    }
  }

  @Monitor('call.userText', 'call.assistantText')
  onTranscriptChange(): void {
    if (
      this.call.phase === 'idle' ||
      !this.call.expanded ||
      this.call.clarification ||
      this.call.pendingApprovals.length > 0 ||
      (!this.call.assistantText && !this.call.userText)
    ) {
      this.clearTranscriptScrollTimer();
      return;
    }
    if (this.transcriptScrollTimer !== -1) return;
    this.transcriptScrollTimer = setTimeout((): void => {
      this.transcriptScrollTimer = -1;
      if (
        this.call.phase !== 'idle' &&
        this.call.expanded &&
        !this.call.clarification &&
        this.call.pendingApprovals.length === 0 &&
        (this.call.assistantText || this.call.userText)
      ) {
        this.transcriptScroller.scrollEdge(Edge.Bottom);
      }
    }, 32);
  }

  private clearTranscriptScrollTimer(): void {
    if (this.transcriptScrollTimer !== -1) {
      clearTimeout(this.transcriptScrollTimer);
      this.transcriptScrollTimer = -1;
    }
  }

  private shouldPulseOrb(): boolean {
    return (
      !this.layout.reduceMotion &&
      this.layout.foreground &&
      this.call.phase !== 'idle' &&
      this.call.phase !== 'paused' &&
      this.call.expanded &&
      !this.call.muted &&
      !this.call.held
    );
  }

  private syncPulseTimer(): void {
    if (!this.shouldPulseOrb()) {
      this.stopPulseTimer();
      this.orbPulse = false;
      return;
    }
    if (this.pulseTimer === -1) {
      this.pulseTimer = setInterval((): void => {
        if (this.shouldPulseOrb()) {
          this.orbPulse = !this.orbPulse;
        }
      }, 1100);
    }
  }

  private stopPulseTimer(): void {
    if (this.pulseTimer !== -1) {
      clearInterval(this.pulseTimer);
      this.pulseTimer = -1;
    }
  }

  private isOrbEnergetic(): boolean {
    return (
      this.call.phase === 'connected' &&
      !this.call.muted &&
      !this.call.held &&
      (this.call.responseStage === 'speaking' || !!this.call.activity || !!this.call.responseId)
    );
  }

  private orbOuterScale(): number {
    if (this.layout.reduceMotion || this.call.phase === 'paused' || this.call.muted || this.call.held) return 1;
    return this.orbPulse ? (this.isOrbEnergetic() ? 1.16 : 1.07) : 0.96;
  }

  private orbInnerScale(): number {
    if (this.layout.reduceMotion || this.call.phase === 'paused' || this.call.muted || this.call.held) return 1;
    return this.orbPulse ? (this.isOrbEnergetic() ? 1.10 : 1.04) : 0.98;
  }

  private elapsed(): string {
    const seconds = Math.max(0, Math.floor(this.call.activeDurationMs(this.now) / 1000));
    return Math.floor(seconds / 60).toString() + ':' + (seconds % 60 < 10 ? '0' : '') + (seconds % 60).toString();
  }

  private status(): Resource {
    if (this.call.phase === 'connecting') return $r('app.string.voice_call_connecting');
    if (this.call.phase === 'recovering') return $r('app.string.voice_call_recovering');
    if (this.call.phase === 'paused') return $r('app.string.voice_call_paused');
    if (this.call.phase === 'ending') return $r('app.string.voice_call_paused');
    if (this.call.held) return $r('app.string.voice_call_held');
    if (this.call.muted) return $r('app.string.voice_call_muted');
    if (this.call.responseStage === 'speaking') return $r('app.string.voice_call_speaking');
    if (this.call.activity) return $r('app.string.voice_call_working');
    if (this.call.responseId) return $r('app.string.voice_call_thinking');
    return $r('app.string.voice_call_listening');
  }

  private routeLabel(): Resource {
    if (this.call.route === 'speaker') return $r('app.string.voice_call_route_speaker');
    if (this.call.route === 'earpiece') return $r('app.string.voice_call_route_earpiece');
    if (this.call.route === 'bluetooth') return $r('app.string.voice_call_route_bluetooth');
    if (this.call.route === 'headset') return $r('app.string.voice_call_route_headset');
    return $r('app.string.voice_call_route_system');
  }

  private errorMessage(): ResourceStr {
    const code = this.call.error;
    if (code === 'NO_RESPONSE_AUDIO') return $r('app.string.voice_call_text_only');
    if (code === 'VOICE_DISABLED') return $r('app.string.voice_call_error_disabled');
    if (code === 'PROVIDER_UNAVAILABLE') return $r('app.string.voice_call_error_provider_unavailable');
    if (code === 'SESSION_PREPARING') return $r('app.string.voice_call_error_session_preparing');
    if (code === 'SESSION_CONFLICT') return $r('app.string.voice_call_error_session_conflict');
    if (code === 'TIME_LIMIT') return $r('app.string.voice_call_error_time_limit');
    if (code === 'AUDIO_INTERRUPTED' || code === 'CAPTURE_INTERRUPTED') return $r('app.string.voice_call_error_audio_interrupted');
    if (code === 'CAPTURE_FAILED') return $r('app.string.voice_call_error_capture_failed');
    if (code === 'PLAYBACK_FAILED') return $r('app.string.voice_call_error_playback_failed');
    if (code === 'AUDIO_UNAVAILABLE') return $r('app.string.voice_call_error_audio_unavailable');
    if (code === 'background') return $r('app.string.voice_call_error_background');
    if (code === 'VOICE_CONFIRM_NOT_ALLOWED') return $r('app.string.voice_call_error_voice_confirm_blocked');
    if (code === 'ATTACHMENT_TOO_LARGE') return $r('app.string.voice_call_error_attachment_too_large');
    if (this.call.phase === 'connected') {
      if (['INPUT_DROPPED', 'INPUT_BACKPRESSURE', 'EMPTY_UTTERANCE'].includes(code)) {
        return $r('app.string.voice_call_repeat_input');
      }
      if (code === 'RESPONSE_FAILED') return $r('app.string.voice_call_reply_interrupted');
      if (code === 'ROUTE_CHANGE_FAILED') return $r('app.string.voice_call_route_failed');
    }
    return userErrorMessage(code, 'generic');
  }

  private workspaceBadgeCount(): number {
    return this.call.pendingApprovals.length + this.call.artifacts.length;
  }

  private riskLabel(riskLevel: string): Resource {
    if (riskLevel === 'high') return $r('app.string.voice_call_risk_high');
    if (riskLevel === 'low') return $r('app.string.voice_call_risk_low');
    return $r('app.string.voice_call_risk_medium');
  }

  private riskBackground(riskLevel: string): Resource {
    if (riskLevel === 'high') return this.colors.dangerSoft;
    if (riskLevel === 'low') return this.colors.successSoft;
    return this.colors.warningFill;
  }

  private riskForeground(riskLevel: string): Resource {
    if (riskLevel === 'high') return this.colors.danger;
    if (riskLevel === 'low') return this.colors.success;
    return this.colors.warningForeground;
  }

  private async pickAndSendImage(): Promise<void> {
    if (this.pickingImage || this.call.phase !== 'connected') return;
    this.pickingImage = true;
    try {
      const picker = new photoAccessHelper.PhotoViewPicker();
      const result = await picker.select({
        MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE,
        maxSelectNumber: 1,
      });
      const uri = result.photoUris.length > 0 ? result.photoUris[0] : '';
      if (!uri) return;
      const name = new fileUri.FileUri(uri).name || 'photo.jpg';
      const rawMime = attachmentMime(name);
      const file = await fs.open(uri, fs.OpenMode.READ_ONLY);
      let rawBytes: ArrayBuffer;
      try {
        const size = (await fs.stat(file.fd)).size;
        if (!Number.isSafeInteger(size) || size <= 0) {
          xopcToast(this.getUIContext(), $r('app.string.voice_call_image_failed'));
          return;
        }
        rawBytes = new ArrayBuffer(size);
        const readLen = await fs.read(file.fd, rawBytes);
        if (readLen !== size) {
          xopcToast(this.getUIContext(), $r('app.string.voice_call_image_failed'));
          return;
        }
      } finally {
        await fs.close(file);
      }

      const prepared = await optimizeImageForUpload(
        rawBytes,
        name,
        rawMime,
        XOPC_VOICE_IMAGE_MAX_RAW_BYTES,
        XOPC_VOICE_IMAGE_TARGET_BYTES,
        1024,
        60 * 1024,
      );
      if (prepared.data.byteLength > XOPC_VOICE_IMAGE_MAX_RAW_BYTES) {
        xopcToast(this.getUIContext(), $r('app.string.voice_call_image_too_large'));
        return;
      }
      const encoded = await new util.Base64Helper().encodeToString(new Uint8Array(prepared.data));
      const sent = this.call.sendMultimodalAttachment(prepared.mimeType, encoded, undefined, 'image');
      if (sent) {
        xopcToast(this.getUIContext(), $r('app.string.voice_call_image_sent'));
      } else {
        xopcToast(this.getUIContext(), $r('app.string.voice_call_image_failed'));
      }
    } catch (_error) {
      xopcToast(this.getUIContext(), $r('app.string.voice_call_image_failed'));
    } finally {
      this.pickingImage = false;
    }
  }

  @Builder
  control($$: XopcVoiceCallControl) {
    Column({ space: 7 }) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($$.symbol).fontSize(22).fontColor([$$.active ? this.colors.onAccent : this.colors.foreground])
      }.id($$.controlId).width(52).height(52).padding(0)
        .backgroundColor($$.active ? this.colors.accent : this.colors.input)
        .enabled($$.available).accessibilityText($$.label).accessibilitySelected($$.active)
        .onClick((): void => { $$.action(); })
      Text($$.label).fontSize(11).fontColor($$.active ? this.colors.accent : this.colors.secondary)
        .fontWeight($$.active ? FontWeight.Medium : FontWeight.Regular)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.width(64)
  }

  @Builder
  approvalCard(approval: XopcVoicePendingApproval) {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text($r('app.string.voice_call_approval'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.attentionForeground)
          .layoutWeight(1)
        Text(this.riskLabel(approval.riskLevel))
          .fontSize(11)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.riskForeground(approval.riskLevel))
          .padding({ left: 8, right: 8, top: 3, bottom: 3 })
          .backgroundColor(this.riskBackground(approval.riskLevel))
          .borderRadius(this.colors.corner(10))
      }.width('100%')

      Text(approval.title || approval.operation)
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.foreground)
        .width('100%')

      if (approval.summary) {
        Text(approval.summary)
          .fontSize(13)
          .fontColor(this.colors.secondary)
          .width('100%')
          .maxLines(4)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }

      if (approval.target) {
        Text(approval.target)
          .fontSize(12)
          .fontColor(this.colors.tertiary)
          .width('100%')
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }

      if (approval.impact) {
        Text(approval.impact)
          .fontSize(12)
          .fontColor(this.colors.warningForeground)
          .width('100%')
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }

      Text(
        this.call.requiresButtonApproval(approval)
          ? $r('app.string.voice_call_button_confirm_required')
          : $r('app.string.voice_call_voice_confirm_hint'),
      )
        .fontSize(11)
        .fontColor(this.call.requiresButtonApproval(approval) ? this.colors.danger : this.colors.secondary)
        .width('100%')

      Row({ space: 8 }) {
        Button($r('app.string.voice_call_approve'))
          .id('voice-approval-approve-' + approval.requestId)
          .layoutWeight(1)
          .height(38)
          .backgroundColor(approval.riskLevel === 'high' ? this.colors.danger : this.colors.accent)
          .fontColor(approval.riskLevel === 'high' ? Color.White : this.colors.onAccent)
          .onClick((): void => {
            xopcHaptic('medium');
            this.call.submitApprovalDecision(approval.requestId, 'approve', 'tap');
          })
        Button($r('app.string.voice_call_deny'))
          .id('voice-approval-deny-' + approval.requestId)
          .layoutWeight(1)
          .height(38)
          .backgroundColor(this.colors.input)
          .fontColor(this.colors.foreground)
          .onClick((): void => {
            xopcHaptic('selection');
            this.call.submitApprovalDecision(approval.requestId, 'reject', 'tap');
          })
      }.width('100%')
    }
      .width('100%')
      .padding(14)
      .backgroundColor(this.colors.attentionFill)
      .borderRadius(this.colors.corner(18))
  }

  @Builder
  artifactCard(artifact: XopcVoiceArtifact) {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Text(artifact.title || artifact.kind)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(artifact.kind)
          .fontSize(11)
          .fontColor(this.colors.accent)
          .padding({ left: 8, right: 8, top: 2, bottom: 2 })
          .backgroundColor(this.colors.accentSoft)
          .borderRadius(this.colors.corner(8))
      }.width('100%')
      if (artifact.preview) {
        Text(artifact.preview)
          .fontSize(13)
          .fontColor(this.colors.secondary)
          .width('100%')
          .maxLines(5)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      if (artifact.openUri || artifact.url) {
        Text(artifact.openUri || artifact.url || '')
          .fontSize(11)
          .fontColor(this.colors.tertiary)
          .width('100%')
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
    }
      .width('100%')
      .padding(12)
      .backgroundColor(this.colors.input)
      .borderRadius(this.colors.corner(14))
  }

  @Builder
  workspaceDrawer() {
    Column() {
      XopcSheetHeader({
        heading: $r('app.string.voice_call_workspace_title'),
        onClose: (): void => { this.drawerOpen = false; },
      })
      Scroll() {
        Column({ space: 14 }) {
          if (
            this.call.pendingApprovals.length === 0 &&
            this.call.artifacts.length === 0 &&
            this.call.sentAttachments.length === 0 &&
            this.call.transcriptHistory.length === 0
          ) {
            Text($r('app.string.voice_call_workspace_empty'))
              .fontSize(14)
              .fontColor(this.colors.secondary)
              .textAlign(TextAlign.Center)
              .width('100%')
              .padding({ top: 36, bottom: 36, left: 16, right: 16 })
          }

          if (this.call.pendingApprovals.length > 0) {
            Column({ space: 8 }) {
              Text($r('app.string.voice_call_workspace_approvals'))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .width('100%')
              ForEach(
                this.call.pendingApprovals,
                (item: XopcVoicePendingApproval): void => {
                  this.approvalCard(item);
                },
                (item: XopcVoicePendingApproval): string => item.requestId,
              )
            }.width('100%')
          }

          if (this.call.artifacts.length > 0) {
            Column({ space: 8 }) {
              Text($r('app.string.voice_call_workspace_artifacts'))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .width('100%')
              ForEach(
                this.call.artifacts,
                (item: XopcVoiceArtifact): void => {
                  this.artifactCard(item);
                },
                (item: XopcVoiceArtifact): string => item.artifactId,
              )
            }.width('100%')
          }

          if (this.call.sentAttachments.length > 0) {
            Column({ space: 6 }) {
              Text($r('app.string.voice_call_attachments_sent'))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .width('100%')
              ForEach(
                this.call.sentAttachments,
                (item: XopcVoiceSentAttachment): void => {
                  Row({ space: 8 }) {
                    SymbolGlyph($r('sys.symbol.picture')).fontSize(14).fontColor([this.colors.accent])
                    Text(item.caption || item.mimeType)
                      .fontSize(13)
                      .fontColor(this.colors.foreground)
                      .layoutWeight(1)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                    .width('100%')
                    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
                    .backgroundColor(this.colors.input)
                    .borderRadius(this.colors.corner(12))
                },
                (item: XopcVoiceSentAttachment): string => item.attachmentId,
              )
            }.width('100%')
          }

          if (this.call.transcriptHistory.length > 0) {
            Column({ space: 8 }) {
              Text($r('app.string.voice_call_workspace_transcripts'))
                .fontSize(12)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.secondary)
                .width('100%')
              ForEach(
                this.call.transcriptHistory,
                (entry: XopcVoiceTranscriptEntry): void => {
                  Column({ space: 2 }) {
                    Text(entry.role === 'user' ? $r('app.string.voice_call_you') : (this.call.name || $r('app.string.voice_call_title')))
                      .fontSize(11)
                      .fontColor(entry.role === 'user' ? this.colors.tertiary : this.colors.accent)
                      .width('100%')
                    Text(entry.text)
                      .fontSize(14)
                      .fontColor(entry.role === 'user' ? this.colors.secondary : this.colors.foreground)
                      .width('100%')
                  }
                    .width('100%')
                    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
                    .backgroundColor(entry.role === 'user' ? this.colors.input : this.colors.grouped)
                    .borderRadius(this.colors.corner(14))
                },
                (entry: XopcVoiceTranscriptEntry): string => entry.id,
              )
            }.width('100%')
          }
        }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 28 })
      }.layoutWeight(1).width('100%').scrollBar(BarState.Auto).edgeEffect(EdgeEffect.Spring)
    }.width('100%').height('100%').backgroundColor(this.colors.panel)
  }

  @Builder
  intervention() {
    if (this.call.clarification) {
      XopcClarificationCard({
        prompt: this.call.clarification,
        submitting: this.call.clarificationBusy,
        errorMessage: this.call.error,
        onRespond: (command: XopcClarificationCommand): void => { this.call.submitClarification(command); },
      })
    } else if (this.call.pendingApprovals.length > 0) {
      this.approvalCard(this.call.pendingApprovals[0])
    }
  }

  @Builder miniControls() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        Stack() {
          SymbolGlyph($r('sys.symbol.phone')).fontSize(16).fontColor([this.colors.accent])
        }.width(32).height(32).borderRadius(16).backgroundColor(this.colors.accentSoft).accessibilityLevel('no')
        Column({ space: 2 }) {
          Text(this.call.name || $r('app.string.voice_call_title')).fontSize(13).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          Row({ space: 6 }) {
            Text(this.status()).fontSize(11).fontColor(this.colors.secondary).maxLines(1).flexShrink(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.elapsed()).fontSize(11).fontColor(this.colors.secondary).maxLines(1).flexShrink(0)
          }.width('100%')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%')
    }.id('voice-call-mini-open').layoutWeight(1).height(44).padding({ left: 4, right: 4 }).backgroundColor(Color.Transparent)
      .borderRadius(22).clipShape(xopcRoundedClip(22))
      .accessibilityDescription($r('app.string.voice_call_return')).onClick((): void => { this.call.expanded = true; })
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(this.call.muted ? $r('sys.symbol.mic_slash_fill') : $r('sys.symbol.mic'))
        .fontSize(16).fontColor([this.call.muted ? this.colors.onAccent : this.colors.foreground])
    }.id('voice-call-mini-mute').width(32).height(32).padding(0)
      .backgroundColor(this.call.muted ? this.colors.accent : this.colors.input)
      .enabled(this.call.phase === 'connected')
      .responseRegion({ x: -6, y: -6, width: 44, height: 44 })
      .accessibilityText($r('app.string.voice_call_mute')).accessibilitySelected(this.call.muted)
      .onClick((): void => { xopcHaptic('selection'); this.call.setMuted(!this.call.muted); })
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r('sys.symbol.phone')).fontSize(17).fontColor([Color.White]).rotate({ angle: 135 })
    }.id('voice-call-mini-end').width(32).height(32).padding(0).backgroundColor(this.colors.danger)
      .margin({ right: 6 }).responseRegion({ x: -6, y: -6, width: 44, height: 44 })
      .accessibilityText($r('app.string.voice_call_end')).onClick((): void => { this.call.end(); })
  }

  build() {
    if (this.call.phase !== 'idle') {
      if (this.call.expanded) {
        Column() {
          Row() {
            Button() { SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(22).fontColor([this.colors.foreground]) }
              .width(42).height(42).padding(0).backgroundColor(this.colors.input).borderRadius(21)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { xopcHaptic('selection'); this.call.expanded = false; })
            Blank()
            Row({ space: 6 }) {
              Row({ space: 4 }) {
                SymbolGlyph(this.call.route === 'speaker' ? $r('sys.symbol.speaker_wave_2') : $r('sys.symbol.waveform'))
                  .fontSize(12).fontColor([this.colors.secondary])
                Text(this.routeLabel()).fontSize(12).fontColor(this.colors.secondary)
              }.id('voice-call-route-indicator')
                .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                .backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  SymbolGlyph($r('sys.symbol.square_grid_2x2')).fontSize(12).fontColor([this.colors.accent])
                  Text($r('app.string.voice_call_workspace')).fontSize(12).fontColor(this.colors.foreground)
                  if (this.workspaceBadgeCount() > 0) {
                    Text(this.workspaceBadgeCount().toString())
                      .fontSize(10)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.colors.onAccent)
                      .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                      .backgroundColor(this.colors.accent)
                      .borderRadius(8)
                  }
                }
              }.id('voice-call-workspace-pill')
                .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                .backgroundColor(this.colors.input)
                .borderRadius(this.colors.corner(14))
                .onClick((): void => { xopcHaptic('selection'); this.drawerOpen = true; })
            }
          }.width('100%')
          if (this.call.phase === 'connected' && this.call.networkQuality !== 'good') {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.exclamationmark_triangle')).fontSize(13)
                .fontColor([this.call.networkQuality === 'critical' ? this.colors.danger : this.colors.warningForeground])
              Text(this.call.networkQuality === 'critical'
                ? $r('app.string.voice_call_network_critical')
                : $r('app.string.voice_call_network_degraded'))
                .fontSize(12)
                .fontColor(this.call.networkQuality === 'critical' ? this.colors.danger : this.colors.warningForeground)
                .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.id('voice-call-network-banner')
              .padding({ left: 12, right: 12, top: 6, bottom: 6 })
              .backgroundColor(this.call.networkQuality === 'critical' ? this.colors.dangerSoft : this.colors.warningFill)
              .borderRadius(this.colors.corner(14))
              .margin({ top: 10 })
          }
          Blank()
          Stack() {
            Circle().width(184).height(184)
              .fill(this.call.muted || this.call.held || this.call.phase === 'paused' ? this.colors.input : this.colors.accentSoft)
              .opacity(this.isOrbEnergetic() ? 0.65 : 0.42)
              .scale({ x: this.orbOuterScale(), y: this.orbOuterScale() })
              .animation({ duration: xopcMotionDuration(950, this.layout.reduceMotion), curve: Curve.EaseInOut })
            Circle().width(146).height(146)
              .fill(this.call.muted || this.call.held || this.call.phase === 'paused' ? this.colors.secondary : this.colors.accent)
              .opacity(this.isOrbEnergetic() ? 0.22 : 0.13)
              .scale({ x: this.orbInnerScale(), y: this.orbInnerScale() })
              .animation({ duration: xopcMotionDuration(950, this.layout.reduceMotion), curve: Curve.EaseInOut })
            Circle().width(114).height(114).fill(this.call.held ? this.colors.input : this.colors.accentSoft)
            SymbolGlyph(this.call.held
              ? $r('sys.symbol.pause_fill')
              : (this.call.muted ? $r('sys.symbol.mic_slash_fill') : $r('sys.symbol.waveform')))
              .fontSize(54)
              .fontColor([this.call.muted || this.call.held || this.call.phase === 'paused' ? this.colors.secondary : this.colors.accent])
          }.width(204).height(204)
          Text(this.call.name || $r('app.string.voice_call_title')).fontSize(25).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground).margin({ top: 18 })
          Text(this.status()).fontSize(15).fontColor(this.call.phase === 'paused' && this.call.error ? this.colors.danger : this.colors.secondary).margin({ top: 8 })
          if (this.call.activity) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.bolt')).fontSize(12).fontColor([this.colors.accent])
              Text(this.call.activity).fontSize(12).fontColor(this.colors.foreground)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.id('voice-call-activity')
              .padding({ left: 10, right: 10, top: 5, bottom: 5 })
              .backgroundColor(this.colors.accentSoft).borderRadius(this.colors.corner(12))
              .margin({ top: 8 })
          }
          if (this.call.phase === 'connected' && this.call.held) {
            Text($r('app.string.voice_call_held_hint')).fontSize(12).fontColor(this.colors.secondary).textAlign(TextAlign.Center).width('84%').margin({ top: 4 })
          } else if (this.call.phase === 'connected' && this.call.muted) {
            Text($r('app.string.voice_call_muted_hint')).fontSize(12).fontColor(this.colors.secondary).margin({ top: 4 })
          } else if (this.call.phase === 'paused') {
            Text($r('app.string.voice_call_paused_hint')).fontSize(12).fontColor(this.colors.secondary).textAlign(TextAlign.Center).width('84%').margin({ top: 4 })
          }
          Text(this.elapsed()).fontSize(13).fontColor(this.colors.tertiary).margin({ top: 5 })
          if (this.call.error) {
            Text(this.errorMessage()).fontSize(12).fontColor(this.colors.danger).textAlign(TextAlign.Center).width('86%').margin({ top: 8 })
          }
          if (this.call.clarification || this.call.pendingApprovals.length > 0) {
            Column() { this.intervention() }.width('100%').padding({ left: 18, right: 18, top: 20 })
          } else if (this.call.assistantText || this.call.userText) {
            Scroll(this.transcriptScroller) {
              Column({ space: 8 }) {
                if (this.call.userText) {
                  Column({ space: 2 }) {
                    Text($r('app.string.voice_call_you')).fontSize(11).fontColor(this.colors.tertiary).width('100%')
                    Text(this.call.userText).fontSize(14).fontColor(this.colors.secondary).width('100%')
                  }.width('100%').padding({ left: 12, right: 12, top: 8, bottom: 8 })
                    .backgroundColor(this.colors.input).borderRadius(this.colors.corner(14))
                }
                if (this.call.assistantText) {
                  Column({ space: 2 }) {
                    Text(this.call.name || $r('app.string.voice_call_title')).fontSize(11).fontColor(this.colors.accent).width('100%')
                    Text(this.call.assistantText).fontSize(14).fontColor(this.colors.foreground).width('100%')
                  }.width('100%').padding({ left: 12, right: 12, top: 8, bottom: 8 })
                    .backgroundColor(this.colors.panel).borderRadius(this.colors.corner(14))
                }
              }.width('100%')
            }.id('voice-call-transcript')
              .width('90%').constraintSize({ maxHeight: 168 }).margin({ top: 16 })
              .scrollBar(BarState.Auto).edgeEffect(EdgeEffect.Spring)
          }
          Blank()
          if (this.call.phase === 'connected' && this.call.held) {
            Button($r('app.string.voice_call_unhold'))
              .id('voice-call-unhold')
              .height(38).fontSize(13).fontWeight(FontWeight.Medium)
              .padding({ left: 20, right: 20 })
              .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
              .borderRadius(this.colors.corner(19))
              .margin({ bottom: 20 })
              .clickEffect(xopcClickEffect())
              .onClick((): void => { xopcHaptic('selection'); this.call.setHeld(false); })
          } else if (this.call.responseId || this.call.taskId) {
            Button(this.call.taskId
              ? (this.call.taskCancelling ? $r('app.string.voice_call_cancelling_task') : $r('app.string.voice_call_cancel_task'))
              : $r('app.string.voice_call_stop_reply'))
              .id('voice-call-action-button')
              .height(38).fontSize(13).backgroundColor(this.colors.input).fontColor(this.colors.foreground).margin({ bottom: 20 })
              .enabled(!(this.call.taskId && this.call.taskCancelling))
              .onClick((): void => { if (this.call.taskId) this.call.cancelTask(); else this.call.stopReply(); })
          }
          Row({ space: 6 }) {
            this.control({
              label: $r('app.string.voice_call_mute'),
              controlId: 'voice-call-mute',
              symbol: this.call.muted ? $r('sys.symbol.mic_slash_fill') : $r('sys.symbol.mic'),
              active: this.call.muted,
              available: this.call.phase === 'connected',
              action: (): void => { xopcHaptic('selection'); this.call.setMuted(!this.call.muted); },
            })
            this.control({
              label: $r('app.string.voice_call_speaker'),
              controlId: 'voice-call-speaker',
              symbol: $r('sys.symbol.speaker_wave_2'),
              active: this.call.speaker,
              available: this.call.phase === 'connected',
              action: (): void => { xopcHaptic('selection'); this.call.setSpeaker(!this.call.speaker); },
            })
            this.control({
              label: $r('app.string.voice_call_send_image'),
              controlId: 'voice-call-send-image',
              symbol: $r('sys.symbol.picture'),
              active: this.pickingImage,
              available: this.call.phase === 'connected' && !this.pickingImage,
              action: (): void => { xopcHaptic('selection'); void this.pickAndSendImage(); },
            })
            if (this.call.phase === 'paused') {
              this.control({
                label: $r('app.string.voice_call_retry'),
                controlId: 'voice-call-retry',
                symbol: $r('sys.symbol.arrow_clockwise'),
                active: false,
                available: true,
                action: (): void => { xopcHaptic('light'); this.call.resume(); },
              })
            } else {
              this.control({
                label: $r('app.string.voice_call_workspace'),
                controlId: 'voice-call-workspace',
                symbol: $r('sys.symbol.square_grid_2x2'),
                active: this.drawerOpen,
                available: this.call.phase !== 'idle',
                action: (): void => { xopcHaptic('selection'); this.drawerOpen = !this.drawerOpen; },
              })
            }
            Column({ space: 7 }) {
              Button({ type: ButtonType.Circle }) { SymbolGlyph($r('sys.symbol.xmark')).fontSize(22).fontColor([Color.White]) }
                .id('voice-call-end')
                .width(52).height(52).padding(0).backgroundColor(this.colors.danger)
                .clickEffect(xopcClickEffect())
                .onClick((): void => { xopcHaptic('medium'); this.call.end(); })
              Text($r('app.string.voice_call_end')).fontSize(11).fontColor(this.colors.secondary)
            }.width(64)
          }.width('100%').justifyContent(FlexAlign.Center).padding({ bottom: 26 })
        }.width('100%').height('100%').padding({ top: 16, left: 16, right: 16 }).backgroundColor(this.colors.surface)
          .transition(xopcFadeTransition(180, this.layout.reduceMotion))
          .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM]).zIndex(60)
          .bindSheet($$this.drawerOpen, this.workspaceDrawer(), xopcSheetOptions('large', {
            onDisappear: (): void => { this.drawerOpen = false; },
          }))
      } else {
        XopcFloatingAudioCard({
          cardId: 'voice-call-mini',
          viewportWidth: this.viewportWidth,
          viewportHeight: this.viewportHeight,
          topClearance: 58,
          bottomClearance: 52,
          dragPosition: this.miniPosition,
          content: () => { this.miniControls(); },
        })
          .transition(xopcFadeTransition(180, this.layout.reduceMotion))
          .zIndex(60)
      }
    }
  }
}
