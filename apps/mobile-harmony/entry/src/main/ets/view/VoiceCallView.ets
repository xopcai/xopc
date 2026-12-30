import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { XopcAigcBadgePill } from './ComplianceDisclosure';
import { fileIo as fs, fileUri } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { XopcClarificationCard } from './ClarificationCard';
import { XopcClarificationCommand } from '../model/clarification';
import {
  XopcVoiceArtifact,
  XopcVoicePendingApproval,
} from '../model/voice';
import { attachmentMime } from '../common/attachments';
import { xopcToast } from '../common/dialogActions';
import { xopcClickEffect, xopcFadeTransition, xopcMotionDuration } from '../common/motionTokens';
import { appThemeColors, xopcRoundedClip, XopcThemeColors } from '../common/themePalette';
import { optimizeImageForUpload } from '../service/imageUploadOptimizer';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcVoiceCall } from '../service/voiceCall';
import { userErrorMessage } from '../common/userError';
import { XopcFloatingAudioCard, XopcFloatingAudioPosition } from './FloatingAudioCard';

const XOPC_VOICE_IMAGE_MAX_RAW_BYTES: number = 92 * 1024;
const XOPC_VOICE_IMAGE_TARGET_BYTES: number = 80 * 1024;

interface XopcVoiceDockControl {
  label: Resource;
  symbol: Resource;
  controlId: string;
  inverted: boolean;
  available: boolean;
  badgeCount?: number;
  badgeUrgent?: boolean;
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
  @Local orbPhase: number = 0;
  @Local pureVoice: boolean = false;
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
  }

  @Monitor('call.userText', 'call.assistantText')
  onTranscriptChange(): void {
    if (
      this.call.phase === 'idle' ||
      !this.call.expanded ||
      this.pureVoice ||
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
        !this.pureVoice &&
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
      this.orbPhase = 0;
      return;
    }
    if (this.pulseTimer === -1) {
      this.pulseTimer = setInterval((): void => {
        if (this.shouldPulseOrb()) {
          this.orbPhase = (this.orbPhase + 1) % 4;
        }
      }, 900);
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

  private isOrbInactive(): boolean {
    return this.call.phase === 'paused' || this.call.muted || this.call.held;
  }

  private orbHaloScale(): number {
    if (this.layout.reduceMotion || this.isOrbInactive()) return 1;
    const expanded = this.orbPhase === 1 || this.orbPhase === 2;
    return expanded ? (this.isOrbEnergetic() ? 1.15 : 1.07) : 0.96;
  }

  private orbMidScale(): number {
    if (this.layout.reduceMotion || this.isOrbInactive()) return 1;
    const expanded = this.orbPhase === 2 || this.orbPhase === 3;
    return expanded ? (this.isOrbEnergetic() ? 1.09 : 1.04) : 0.97;
  }

  private orbCoreScale(): number {
    if (this.layout.reduceMotion || this.isOrbInactive()) return 1;
    return this.orbPhase % 2 === 1 ? (this.isOrbEnergetic() ? 1.05 : 1.02) : 0.98;
  }

  private orbDriftX(): number {
    if (this.layout.reduceMotion || this.isOrbInactive()) return 0;
    const offsets: number[] = [-6, 5, 7, -4];
    return offsets[this.orbPhase] ?? 0;
  }

  private orbDriftY(): number {
    if (this.layout.reduceMotion || this.isOrbInactive()) return 0;
    const offsets: number[] = [-5, -7, 6, 4];
    return offsets[this.orbPhase] ?? 0;
  }

  private hasHighPriorityOverlay(): boolean {
    return !!(
      this.call.clarification ||
      this.call.pendingApprovals.length > 0 ||
      this.call.artifacts.length > 0
    );
  }

  private latestArtifact(): XopcVoiceArtifact | undefined {
    const count = this.call.artifacts.length;
    return count > 0 ? this.call.artifacts[count - 1] : undefined;
  }

  private elapsed(): string {
    const seconds = Math.max(0, Math.floor(this.call.activeDurationMs(this.now) / 1000));
    const mins = Math.floor(seconds / 60).toString().padStart(2, '0');
    const secs = (seconds % 60).toString().padStart(2, '0');
    return `${mins}:${secs}`;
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

  private statusHint(): Resource | undefined {
    if (this.call.phase === 'connected' && this.call.held) return $r('app.string.voice_call_held_hint');
    if (this.call.phase === 'connected' && this.call.muted) return $r('app.string.voice_call_muted_hint');
    if (this.call.phase === 'paused') return $r('app.string.voice_call_paused_hint');
    if (this.call.phase === 'connected' && this.call.responseStage === 'speaking') {
      return $r('app.string.voice_call_speaking_hint');
    }
    if (this.call.phase === 'connected') return $r('app.string.voice_call_listening_hint');
    return undefined;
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

  private chatBadgeCount(): number {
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

  private orbRotateA(): number {
    if (this.layout.reduceMotion || this.isOrbInactive()) return 0;
    const angles: number[] = [0, 35, 85, 140];
    return angles[this.orbPhase] ?? 0;
  }

  private orbRotateB(): number {
    if (this.layout.reduceMotion || this.isOrbInactive()) return 0;
    const angles: number[] = [20, -30, -90, -145];
    return angles[this.orbPhase] ?? 0;
  }

  @Builder
  fluidOrb(diameter: number) {
    Stack() {
      // Soft atmospheric mist halo
      Circle()
        .width(diameter)
        .height(diameter)
        .fill(this.isOrbInactive() ? this.colors.input : this.colors.accentSoft)
        .opacity(this.isOrbEnergetic() ? 0.84 : 0.56)
        .scale({ x: this.orbHaloScale(), y: this.orbHaloScale() })
        .animation({ duration: xopcMotionDuration(900, this.layout.reduceMotion), curve: Curve.EaseInOut })

      // Organic counter-rotating fluid lobe A
      Ellipse()
        .width(diameter * 0.78)
        .height(diameter * 0.68)
        .fill(this.isOrbInactive() ? this.colors.secondary : this.colors.accent)
        .opacity(this.isOrbInactive() ? 0.16 : (this.isOrbEnergetic() ? 0.34 : 0.20))
        .translate({ x: this.orbDriftX() * (diameter / 200), y: this.orbDriftY() * (diameter / 200) })
        .rotate({ angle: this.orbRotateA() })
        .scale({ x: this.orbMidScale(), y: this.orbMidScale() })
        .animation({ duration: xopcMotionDuration(900, this.layout.reduceMotion), curve: Curve.EaseInOut })

      // Organic counter-rotating fluid lobe B
      Ellipse()
        .width(diameter * 0.68)
        .height(diameter * 0.76)
        .fill(this.isOrbInactive() ? this.colors.input : this.colors.accent)
        .opacity(this.isOrbInactive() ? 0.86 : (this.isOrbEnergetic() ? 0.88 : 0.76))
        .rotate({ angle: this.orbRotateB() })
        .scale({ x: this.orbCoreScale(), y: this.orbCoreScale() })
        .animation({ duration: xopcMotionDuration(850, this.layout.reduceMotion), curve: Curve.EaseInOut })

      // Sculpted luminous core
      Circle()
        .width(diameter * 0.58)
        .height(diameter * 0.58)
        .fill(this.isOrbInactive() ? this.colors.input : this.colors.accent)
        .opacity(this.isOrbInactive() ? 0.90 : 0.82)
        .scale({ x: this.orbCoreScale(), y: this.orbCoreScale() })
        .animation({ duration: xopcMotionDuration(850, this.layout.reduceMotion), curve: Curve.EaseInOut })

      // Calibrated specular highlight (stays luminous in both Light and Dark mode)
      Circle()
        .width(diameter * 0.34)
        .height(diameter * 0.34)
        .fill(Color.White)
        .opacity(this.isOrbInactive() ? 0.18 : 0.36)
        .translate({ x: -diameter * 0.09, y: -diameter * 0.10 })

      // Crisp state glyph only when muted or held
      if (this.call.held || this.call.muted) {
        SymbolGlyph(this.call.held ? $r('sys.symbol.pause_fill') : $r('sys.symbol.mic_slash_fill'))
          .fontSize(Math.max(16, Math.round(diameter * 0.21)))
          .fontColor([this.colors.secondary])
      }
    }
    .width(diameter)
    .height(diameter)
  }

  @Builder
  dockButton($$: XopcVoiceDockControl) {
    Column({ space: 6 }) {
      Stack({ alignContent: Alignment.TopEnd }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($$.symbol)
            .fontSize(21)
            .fontColor([$$.inverted ? this.colors.panel : this.colors.foreground])
        }
        .id($$.controlId)
        .width(54)
        .height(54)
        .padding(0)
        .backgroundColor($$.inverted ? this.colors.foreground : this.colors.input)
        .enabled($$.available)
        .opacity($$.available ? 1 : 0.42)
        .clickEffect(xopcClickEffect())
        .accessibilityText($$.label)
        .accessibilitySelected($$.inverted)
        .onClick((): void => { $$.action(); })

        if (($$.badgeCount ?? 0) > 0) {
          Text(Math.min($$.badgeCount ?? 0, 99).toString())
            .fontSize(10)
            .fontWeight(FontWeight.Bold)
            .fontColor($$.badgeUrgent ? Color.White : this.colors.onAccent)
            .padding({ left: 5, right: 5, top: 1, bottom: 1 })
            .backgroundColor($$.badgeUrgent ? this.colors.danger : this.colors.accent)
            .borderRadius(999)
            .offset({ x: 3, y: -2 })
        }
      }
      Text($$.label)
        .fontSize(11)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.secondary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .layoutWeight(1)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  approvalCard(approval: XopcVoicePendingApproval) {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text(this.riskLabel(approval.riskLevel))
          .fontSize(11)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.riskForeground(approval.riskLevel))
          .padding({ left: 9, right: 9, top: 3, bottom: 3 })
          .backgroundColor(this.riskBackground(approval.riskLevel))
          .borderRadius(999)
        Text(approval.operation)
          .fontSize(11)
          .fontColor(this.colors.tertiary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
          .textAlign(TextAlign.End)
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
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }

      if (approval.target || approval.impact) {
        Column({ space: 4 }) {
          if (approval.target) {
            Text(approval.target)
              .fontSize(12)
              .fontColor(this.colors.foreground)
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
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 8, bottom: 8 })
        .backgroundColor(this.colors.input)
        .borderRadius(this.colors.corner(12))
      }

      Text(
        this.call.requiresButtonApproval(approval)
          ? $r('app.string.voice_call_button_confirm_required')
          : $r('app.string.voice_call_voice_confirm_hint'),
      )
        .fontSize(11)
        .fontColor(this.call.requiresButtonApproval(approval) ? this.colors.danger : this.colors.secondary)
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .backgroundColor(this.call.requiresButtonApproval(approval) ? this.colors.dangerSoft : this.colors.input)
        .borderRadius(this.colors.corner(10))
        .width('100%')

      Row({ space: 10 }) {
        Button($r('app.string.voice_call_deny'))
          .id('voice-approval-deny-' + approval.requestId)
          .layoutWeight(1)
          .height(40)
          .backgroundColor(this.colors.input)
          .fontColor(this.colors.foreground)
          .borderRadius(this.colors.corner(12))
          .onClick((): void => {
            this.call.submitApprovalDecision(approval.requestId, 'reject', 'tap');
          })
        Button($r('app.string.voice_call_approve'))
          .id('voice-approval-approve-' + approval.requestId)
          .layoutWeight(1.25)
          .height(40)
          .backgroundColor(approval.riskLevel === 'high' ? this.colors.danger : this.colors.accent)
          .fontColor(approval.riskLevel === 'high' ? Color.White : this.colors.onAccent)
          .borderRadius(this.colors.corner(12))
          .onClick((): void => {
            this.call.submitApprovalDecision(approval.requestId, 'approve', 'tap');
          })
      }.width('100%')
    }
    .width('100%')
    .padding(16)
    .backgroundColor(this.colors.panel)
    .borderRadius(this.colors.corner(20))
  }

  @Builder
  floatingArtifactCard(artifact: XopcVoiceArtifact) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.doc_plaintext')).fontSize(12).fontColor([this.colors.accent])
          Text(artifact.kind)
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
        }
        .padding({ left: 8, right: 8, top: 3, bottom: 3 })
        .backgroundColor(this.colors.accentSoft)
        .borderRadius(999)
        Blank()
        Text($r('app.string.voice_call_view_in_chat'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.accent)
      }.width('100%')

      Text(artifact.title || artifact.kind)
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.foreground)
        .width('100%')
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })

      if (artifact.preview) {
        Text(artifact.preview)
          .fontSize(13)
          .lineHeight(19)
          .fontColor(this.colors.secondary)
          .width('100%')
          .maxLines(4)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .padding({ left: 11, right: 11, top: 9, bottom: 9 })
          .backgroundColor(this.colors.surface)
          .borderRadius(this.colors.corner(12))
      }
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.colors.panel)
    .borderRadius(this.colors.corner(18))
    .clickEffect(xopcClickEffect())
    .onClick((): void => {
      this.call.expanded = false;
    })
  }

  @Builder
  miniControls() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 10 }) {
        Stack() {
          Circle().width(34).height(34)
            .fill(this.isOrbInactive() ? this.colors.input : this.colors.accentSoft)
          Circle().width(22).height(22)
            .fill(this.isOrbInactive() ? this.colors.secondary : this.colors.accent)
            .opacity(this.isOrbInactive() ? 0.55 : 0.92)
          Circle().width(10).height(10)
            .fill(Color.White)
            .opacity(this.isOrbInactive() ? 0.16 : 0.36)
            .translate({ x: -3, y: -3 })
        }.width(34).height(34).accessibilityLevel('no')

        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Text(this.call.name || $r('app.string.voice_call_title'))
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.foreground)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            Text(this.elapsed())
              .fontSize(11)
              .fontColor(this.colors.tertiary)
              .maxLines(1)
              .flexShrink(0)
          }.width('100%')
          Text(this.status())
            .fontSize(11)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%')
    }
    .id('voice-call-mini-open')
    .layoutWeight(1)
    .height(44)
    .padding({ left: 4, right: 4 })
    .backgroundColor(Color.Transparent)
    .borderRadius(22)
    .clipShape(xopcRoundedClip(22))
    .accessibilityDescription($r('app.string.voice_call_return'))
    .onClick((): void => { this.call.expanded = true; })

    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(this.call.muted ? $r('sys.symbol.mic_slash_fill') : $r('sys.symbol.mic'))
        .fontSize(16)
        .fontColor([this.call.muted ? this.colors.panel : this.colors.foreground])
    }
    .id('voice-call-mini-mute')
    .width(34)
    .height(34)
    .padding(0)
    .backgroundColor(this.call.muted ? this.colors.foreground : this.colors.input)
    .enabled(this.call.phase === 'connected')
    .responseRegion({ x: -5, y: -5, width: 44, height: 44 })
    .accessibilityText($r('app.string.voice_call_mute'))
    .accessibilitySelected(this.call.muted)
    .onClick((): void => { this.call.setMuted(!this.call.muted); })

    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r('sys.symbol.phone'))
        .fontSize(16)
        .fontColor([Color.White])
        .rotate({ angle: 135 })
    }
    .id('voice-call-mini-end')
    .width(34)
    .height(34)
    .padding(0)
    .backgroundColor(this.colors.danger)
    .margin({ right: 6 })
    .responseRegion({ x: -5, y: -5, width: 44, height: 44 })
    .accessibilityText($r('app.string.voice_call_end'))
    .onClick((): void => { this.call.end(); })
  }

  build() {
    if (this.call.phase !== 'idle') {
      if (this.call.expanded) {
        Column() {
          // Floating transparent top bar: symmetric 88vp left/right slots for true optical centering
          Row() {
            Row() {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.chevron_down'))
                  .fontSize(20)
                  .fontColor([this.colors.foreground])
              }
              .id('voice-call-minimize')
              .width(40)
              .height(40)
              .padding(0)
              .backgroundColor(this.colors.panel)
              .clickEffect(xopcClickEffect())
              .accessibilityText($r('app.string.voice_call_chat'))
              .onClick((): void => { this.call.expanded = false; })
            }
            .width(88)
            .justifyContent(FlexAlign.Start)

            Column({ space: 2 }) {
              Row({ space: 6 }) {
                Circle()
                  .width(6)
                  .height(6)
                  .fill(this.call.error ? this.colors.danger : (this.isOrbInactive() ? this.colors.tertiary : this.colors.accent))
                Text(this.call.name || $r('app.string.voice_call_title'))
                  .fontSize(15)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
              Row({ space: 5 }) {
                Text(this.elapsed())
                  .fontSize(12)
                  .fontColor(this.colors.tertiary)
                Text('·')
                  .fontSize(12)
                  .fontColor(this.colors.tertiary)
                Text(this.routeLabel())
                  .fontSize(12)
                  .fontColor(this.colors.tertiary)
              }
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Center)
            .padding({ left: 6, right: 6 })

            Row({ space: 8 }) {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.ellipsis_bubble'))
                  .fontSize(18)
                  .fontColor([this.pureVoice ? this.colors.secondary : this.colors.accent])
              }
              .id('voice-call-caption-toggle')
              .width(40)
              .height(40)
              .padding(0)
              .backgroundColor(this.pureVoice ? this.colors.panel : this.colors.accentSoft)
              .clickEffect(xopcClickEffect())
              .accessibilityText($r('app.string.voice_call_captions_toggle'))
              .onClick((): void => { this.pureVoice = !this.pureVoice; })

              Button({ type: ButtonType.Circle }) {
                SymbolGlyph(this.call.speaker ? $r('sys.symbol.speaker_wave_2_fill') : $r('sys.symbol.speaker_wave_2'))
                  .fontSize(18)
                  .fontColor([this.call.speaker ? this.colors.accent : this.colors.foreground])
              }
              .id('voice-call-route-indicator')
              .width(40)
              .height(40)
              .padding(0)
              .backgroundColor(this.call.speaker ? this.colors.accentSoft : this.colors.panel)
              .enabled(this.call.phase === 'connected')
              .opacity(this.call.phase === 'connected' ? 1 : 0.42)
              .clickEffect(xopcClickEffect())
              .accessibilityText($r('app.string.voice_call_speaker'))
              .onClick((): void => { this.call.setSpeaker(!this.call.speaker); })
            }
            .width(88)
            .justifyContent(FlexAlign.End)
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)

          XopcAigcBadgePill({ variant: 'voice' })
            .margin({ top: 6 })

          if (this.call.phase === 'connected' && this.call.networkQuality !== 'good') {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.exclamationmark_triangle'))
                .fontSize(13)
                .fontColor([this.call.networkQuality === 'critical' ? this.colors.danger : this.colors.warningForeground])
              Text(this.call.networkQuality === 'critical'
                ? $r('app.string.voice_call_network_critical')
                : $r('app.string.voice_call_network_degraded'))
                .fontSize(12)
                .fontColor(this.call.networkQuality === 'critical' ? this.colors.danger : this.colors.warningForeground)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .id('voice-call-network-banner')
            .padding({ left: 12, right: 12, top: 6, bottom: 6 })
            .backgroundColor(this.call.networkQuality === 'critical' ? this.colors.dangerSoft : this.colors.warningFill)
            .borderRadius(999)
            .margin({ top: 10 })
          }

          // Adaptive Center Stage: Compact orb when high-priority cards float; spacious orb otherwise
          if (this.hasHighPriorityOverlay()) {
            // Compact live orb header pill so high-priority cards own the screen
            Row({ space: 12 }) {
              this.fluidOrb(50)
              Column({ space: 2 }) {
                Text(this.status())
                  .fontSize(15)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.call.phase === 'paused' && this.call.error ? this.colors.danger : this.colors.foreground)
                if (this.call.activity) {
                  Text(this.call.activity)
                    .fontSize(12)
                    .fontColor(this.colors.accent)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                } else if (this.statusHint()) {
                  Text(this.statusHint()!)
                    .fontSize(12)
                    .fontColor(this.colors.tertiary)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start)
            }
            .width('100%')
            .padding({ left: 12, right: 14, top: 10, bottom: 10 })
            .backgroundColor(this.colors.panel)
            .borderRadius(this.colors.corner(20))
            .margin({ top: 14 })

            Scroll() {
              Column({ space: 12 }) {
                if (this.call.error) {
                  Text(this.errorMessage())
                    .fontSize(12)
                    .fontColor(this.colors.danger)
                    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
                    .backgroundColor(this.colors.dangerSoft)
                    .borderRadius(this.colors.corner(12))
                    .width('100%')
                }
                if (this.call.clarification) {
                  XopcClarificationCard({
                    prompt: this.call.clarification,
                    submitting: this.call.clarificationBusy,
                    errorMessage: this.call.error,
                    onRespond: (command: XopcClarificationCommand): void => { this.call.submitClarification(command); },
                  })
                } else if (this.call.pendingApprovals.length > 0) {
                  this.approvalCard(this.call.pendingApprovals[0])
                } else if (this.latestArtifact()) {
                  this.floatingArtifactCard(this.latestArtifact()!)
                }
              }
              .width('100%')
              .padding({ top: 12, bottom: 8 })
            }
            .layoutWeight(1)
            .width('100%')
            .scrollBar(BarState.Off)
            .edgeEffect(EdgeEffect.Spring)
          } else {
            // Standard or Pure Acoustic Mode
            Column() {
              Blank().layoutWeight(this.pureVoice ? 1 : 0.7)

              this.fluidOrb(this.pureVoice ? 228 : 196)

              Text(this.status())
                .fontSize(18)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.call.phase === 'paused' && this.call.error ? this.colors.danger : this.colors.foreground)
                .margin({ top: 14 })

              if (this.statusHint()) {
                Text(this.statusHint()!)
                  .fontSize(13)
                  .fontColor(this.colors.tertiary)
                  .textAlign(TextAlign.Center)
                  .width('84%')
                  .margin({ top: 5 })
              }

              if (this.call.activity) {
                Row({ space: 6 }) {
                  SymbolGlyph($r('sys.symbol.bolt')).fontSize(12).fontColor([this.colors.accent])
                  Text(this.call.activity)
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.colors.accent)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }
                .id('voice-call-activity')
                .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                .backgroundColor(this.colors.accentSoft)
                .borderRadius(999)
                .margin({ top: 10 })
              }

              if (this.call.error) {
                Text(this.errorMessage())
                  .fontSize(12)
                  .fontColor(this.colors.danger)
                  .textAlign(TextAlign.Center)
                  .padding({ left: 12, right: 12, top: 7, bottom: 7 })
                  .backgroundColor(this.colors.dangerSoft)
                  .borderRadius(this.colors.corner(12))
                  .width('88%')
                  .margin({ top: 10 })
              }

              Blank().layoutWeight(1)

              // Live Captions right on main screen (tap to switch seamlessly into full chat stream)
              if (!this.pureVoice && (this.call.userText || this.call.assistantText)) {
                Scroll(this.transcriptScroller) {
                  Column({ space: 10 }) {
                    if (this.call.userText) {
                      Column({ space: 2 }) {
                        Text($r('app.string.voice_call_you'))
                          .fontSize(11)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.tertiary)
                          .width('100%')
                        Text(this.call.userText)
                          .fontSize(14)
                          .lineHeight(20)
                          .fontColor(this.colors.secondary)
                          .width('100%')
                      }.width('100%')
                    }
                    if (this.call.assistantText) {
                      Column({ space: 2 }) {
                        Text(this.call.name || $r('app.string.voice_call_title'))
                          .fontSize(11)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.colors.accent)
                          .width('100%')
                        Text(this.call.assistantText)
                          .fontSize(15)
                          .lineHeight(22)
                          .fontColor(this.colors.foreground)
                          .width('100%')
                      }.width('100%')
                    }
                  }
                  .width('100%')
                  .padding({ left: 4, right: 4, top: 6, bottom: 6 })
                }
                .id('voice-call-transcript')
                .width('100%')
                .constraintSize({ maxHeight: 168 })
                .margin({ bottom: 8 })
                .scrollBar(BarState.Off)
                .edgeEffect(EdgeEffect.Spring)
                .onClick((): void => { this.call.expanded = false; })
              }
            }
            .layoutWeight(1)
            .width('100%')
            .alignItems(HorizontalAlign.Center)
          }

          // Contextual Action Slot (only appears when needed: unhold / reconnect / interrupt / cancel task)
          if (this.call.phase === 'connected' && this.call.held) {
            Button($r('app.string.voice_call_unhold'))
              .id('voice-call-unhold')
              .height(38)
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .padding({ left: 20, right: 20 })
              .backgroundColor(this.colors.accent)
              .fontColor(this.colors.onAccent)
              .borderRadius(999)
              .margin({ top: 6, bottom: 12 })
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.call.setHeld(false); })
          } else if (this.call.phase === 'paused') {
            Button($r('app.string.voice_call_retry'))
              .id('voice-call-retry')
              .height(38)
              .fontSize(13)
              .fontWeight(FontWeight.Medium)
              .padding({ left: 20, right: 20 })
              .backgroundColor(this.colors.accent)
              .fontColor(this.colors.onAccent)
              .borderRadius(999)
              .margin({ top: 6, bottom: 12 })
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.call.resume(); })
          } else if (this.call.responseId || this.call.taskId) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                SymbolGlyph($r('sys.symbol.stop_circle_fill'))
                  .fontSize(14)
                  .fontColor([this.colors.foreground])
                Text(this.call.taskId
                  ? (this.call.taskCancelling ? $r('app.string.voice_call_cancelling_task') : $r('app.string.voice_call_cancel_task'))
                  : $r('app.string.voice_call_stop_reply_short'))
                  .fontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.foreground)
              }
            }
            .id('voice-call-action-button')
            .height(36)
            .padding({ left: 16, right: 16 })
            .backgroundColor(this.colors.panel)
            .borderRadius(999)
            .margin({ top: 6, bottom: 12 })
            .enabled(!(this.call.taskId && this.call.taskCancelling))
            .clickEffect(xopcClickEffect())
            .onClick((): void => { if (this.call.taskId) this.call.cancelTask(); else this.call.stopReply(); })
          }

          // Bottom 4-Button Floating Dock: Photo · Mute · Chat Stream · Hangup (zero duplicate speaker, zero workspace drawer)
          Row({ space: 8 }) {
            this.dockButton({
              label: $r('app.string.voice_call_send_image'),
              controlId: 'voice-call-send-image',
              symbol: $r('sys.symbol.picture'),
              inverted: false,
              available: this.call.phase === 'connected' && !this.pickingImage,
              action: (): void => { void this.pickAndSendImage(); },
            })
            this.dockButton({
              label: this.call.muted ? $r('app.string.voice_call_muted') : $r('app.string.voice_call_mute'),
              controlId: 'voice-call-mute',
              symbol: this.call.muted ? $r('sys.symbol.mic_slash_fill') : $r('sys.symbol.mic'),
              inverted: this.call.muted,
              available: this.call.phase === 'connected',
              action: (): void => { this.call.setMuted(!this.call.muted); },
            })
            this.dockButton({
              label: $r('app.string.voice_call_chat'),
              controlId: 'voice-call-chat',
              symbol: $r('sys.symbol.message'),
              inverted: false,
              available: this.call.phase !== 'idle',
              badgeCount: this.chatBadgeCount(),
              badgeUrgent: this.call.pendingApprovals.length > 0,
              action: (): void => { this.call.expanded = false; },
            })
            Column({ space: 6 }) {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.phone'))
                  .fontSize(22)
                  .fontColor([Color.White])
                  .rotate({ angle: 135 })
              }
              .id('voice-call-end')
              .width(54)
              .height(54)
              .padding(0)
              .backgroundColor(this.colors.danger)
              .clickEffect(xopcClickEffect())
              .accessibilityText($r('app.string.voice_call_end'))
              .onClick((): void => { this.call.end(); })
              Text($r('app.string.voice_call_hangup'))
                .fontSize(11)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.danger)
                .maxLines(1)
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Center)
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
          .backgroundColor(this.colors.panel)
          .borderRadius(32)
          .margin({ bottom: 20 })
        }
        .width('100%')
        .height('100%')
        .padding({ top: 14, left: 16, right: 16 })
        .backgroundColor(this.colors.surface)
        .transition(xopcFadeTransition(180, this.layout.reduceMotion))
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
        .zIndex(60)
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
