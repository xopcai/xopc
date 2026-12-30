import { XopcPreviewVideo } from './ChatMediaView';
import { xopcToast } from '../common/dialogActions';
import { fileIo as fs, picker } from '@kit.CoreFileKit';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcAigcCreationKind } from '../model/compliance';
import { XopcAigcBadgePill } from './ComplianceDisclosure';
import { formatGeneratedMediaCreditEstimate, generatedMediaTime, isGeneratedMediaInProgress } from '../common/generatedMedia';
import { parseVideoAspectRatio } from '../common/videoPreview';
import { XopcGeneratedMediaCard, XopcGeneratedMediaKind } from '../model/generatedMedia';
import { downloadGeneratedMedia, gatewayMediaPlaybackUrl, generatedMediaContentPath, removeGeneratedMediaFile } from '../service/generatedMediaFile';
import { XopcGeneratedMusicPlayback } from '../service/generatedMusicPlayback';
import { XopcMusicPlayButton, XopcPreviewHeader } from './MusicPlaybackView';

function mediaTitle(card: XopcGeneratedMediaCard, zh: boolean): string {
  return card.item.title || card.item.summary || (card.kind === 'music' ? (zh ? '音乐' : 'Music')
    : card.draft ? (zh ? '视频草稿' : 'Video draft') : (zh ? '视频' : 'Video'));
}

function mediaStatus(card: XopcGeneratedMediaCard, zh: boolean): string {
  switch (card.item.state) {
    case 'queued':
    case 'submitted': return zh ? '排队中' : 'Queued';
    case 'submitting': return zh ? '提交中' : 'Submitting';
    case 'running':
    case 'saving': return zh ? '生成中' : 'Generating';
    case 'failed': return zh ? '生成失败' : 'Generation failed';
    case 'submission_unknown': return zh ? '提交结果待确认' : 'Submission unconfirmed';
    case 'completed': return zh ? '可播放' : 'Ready to play';
    default: return zh ? '待确认' : 'Review required';
  }
}

const GENERATION_WAVEFORM: number[] = [6, 10, 16, 22, 17, 12, 7];
const GENERATION_FRAMES: number[] = [0, 1, 2];

@ComponentV2
struct XopcGeneratedMediaActivity {
  @Require @Param kind: XopcGeneratedMediaKind;
  @Param waiting: boolean = false;
  @Param animate: boolean = false;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local highlighted: boolean = false;

  @Monitor('animate')
  syncMotion(): void { this.highlighted = this.animate; }

  build() {
    Row({ space: this.kind === 'music' ? 3.5 : 3 }) {
      if (this.kind === 'music') {
        ForEach(GENERATION_WAVEFORM, (barHeight: number, index: number) => {
          Column().width(2.5).height(barHeight).borderRadius(2).backgroundColor(this.colors.chat.action)
            .scale({ x: 1, y: !this.animate ? 0.82 : this.highlighted ? 1 : 0.44 })
            .opacity(!this.animate ? 0.65 : this.highlighted ? 0.8 : 0.34)
            .animation({ duration: !this.animate ? 0 : this.waiting ? 1250 : 825, delay: this.animate ? index * 105 : 0,
              iterations: this.animate ? -1 : 1, playMode: PlayMode.Alternate, curve: Curve.EaseInOut })
        }, (barHeight: number): string => barHeight.toString())
      } else {
        ForEach(GENERATION_FRAMES, (frame: number) => {
          Column().width(13).height(10).borderRadius(2).backgroundColor(this.colors.chat.action)
            .opacity(!this.animate ? (frame === 1 ? 0.61 : 0.14) : this.highlighted ? 0.61 : 0.14)
            .animation({ duration: !this.animate ? 0 : this.waiting ? 2250 : 1500, delay: this.animate ? frame * 480 : 0,
              iterations: this.animate ? -1 : 1, playMode: PlayMode.Alternate, curve: Curve.EaseInOut })
        }, (frame: number): string => frame.toString())
      }
    }.width(64).height(34).flexShrink(0).alignItems(VerticalAlign.Center).justifyContent(FlexAlign.Center)
      .borderRadius(this.colors.corner(8)).backgroundColor(this.colors.chat.canvas)
      .hitTestBehavior(HitTestMode.None).accessibilityLevel('no-hide-descendants')
      .onAppear((): void => { this.syncMotion(); })
  }
}

@ComponentV2
export struct XopcGeneratedMediaRow {
  @Require @Param card: XopcGeneratedMediaCard;
  @Param submitting: boolean = false;
  @Param confirmationFailed: boolean = false;
  @Param zh: boolean = false;
  @Param animateActivity: boolean = false;
  @Require @Param music: XopcGeneratedMusicPlayback;
  @Param conversationId: string = '';
  @Local colors: XopcThemeColors = appThemeColors;
  @Event onPlay: () => void = (): void => {};
  @Event onOpen: () => void = (): void => {};
  @Event onMusicAreaChange: () => void = (): void => {};
  @Event onConfirm: () => void = (): void => {};

  @Computed get musicSelected(): boolean {
    return this.card.kind === 'music' && this.music.matches(this.conversationId, this.card.item.id);
  }

  private aigcKind(): XopcAigcCreationKind {
    if (this.card.kind === 'video' && this.card.item.imageName && this.card.item.imageName.trim().length > 0) {
      return 'synthesize';
    }
    return 'generate';
  }

  private cardSubtitle(): string {
    const status = mediaStatus(this.card, this.zh);
    if (this.card.kind === 'video') return status;
    const item = this.card.item;
    const parts: string[] = [status];
    if (item.versionNumber) parts.push(this.zh ? '第 ' + item.versionNumber + ' 版' : 'Version ' + item.versionNumber);
    const duration = this.music.durationFor(this.conversationId, item.id, item.durationMs);
    if (duration > 0) parts.push(generatedMediaTime(duration));
    return parts.join(' · ');
  }

  @Builder
  cardLabel() {
    Row({ space: 10 }) {
      Stack() {
        if (this.card.kind === 'music') {
          Text('♫').fontSize(23).fontColor(this.colors.chat.secondary)
        } else {
          SymbolGlyph($r('sys.symbol.film')).fontSize(21).fontColor([this.colors.chat.secondary])
        }
      }.width(42).height(42).flexShrink(0).borderRadius(this.colors.corner(13)).backgroundColor(this.colors.chat.canvas)
      Column({ space: 3 }) {
        Row({ space: 6 }) {
          Text(mediaTitle(this.card, this.zh)).textAlign(TextAlign.Start)
            .fontSize(16).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          XopcAigcBadgePill({ variant: 'media', kind: this.aigcKind() })
        }.width('100%').alignItems(VerticalAlign.Center)
        Text(this.cardSubtitle()).width('100%').textAlign(TextAlign.Start)
          .fontSize(12)
          .fontColor(this.card.item.state === 'completed' ? this.colors.success : this.colors.chat.secondary)
          .maxLines(this.card.kind === 'video' ? 1 : 2).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
    }.width('100%').constraintSize({ minHeight: 48 }).alignItems(VerticalAlign.Center)
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        if (this.card.item.state === 'completed') {
          Button({ type: ButtonType.Normal }) { this.cardLabel() }
            .id('generated-' + this.card.kind + '-open-' + this.card.item.id).layoutWeight(1)
            .constraintSize({ minHeight: 48 }).padding(0).backgroundColor(Color.Transparent)
            .borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12))
            .accessibilityText($r('app.string.music_expand', mediaTitle(this.card, this.zh)))
            .onClick((): void => { this.onOpen(); })
        } else {
          Column() { this.cardLabel() }.layoutWeight(1)
        }
        if (this.card.item.state === 'completed') {
          if (this.musicSelected) {
            XopcMusicPlayButton({ primary: true, buttonId: 'generated-media-toggle-' + this.card.item.id })
          } else {
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.play_fill')).fontSize(17).fontColor([this.colors.chat.action])
            }.id('generated-media-play-' + this.card.item.id).width(44).height(44).flexShrink(0).padding(0)
              .backgroundColor(this.colors.chat.bubble)
              .accessibilityText($r('app.string.chat_media_play'))
              .onClick((): void => { this.onPlay(); })
          }
        } else if (isGeneratedMediaInProgress(this.card.item)) {
          XopcGeneratedMediaActivity({ kind: this.card.kind,
            waiting: this.card.item.state === 'queued' || this.card.item.state === 'submitted',
            animate: this.animateActivity && !this.card.item.error })
        }
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.card.draft) {
        if (this.card.item.estimatedCreditMicro !== undefined) {
          Text(formatGeneratedMediaCreditEstimate(this.card.item.estimatedCreditMicro, this.zh))
            .width('100%').fontSize(13).fontColor(this.colors.chat.secondary)
        } else if (this.card.item.estimatedCostFen !== undefined) {
          Text((this.zh ? '预估 ¥' : 'Estimated ¥') + (this.card.item.estimatedCostFen / 100).toFixed(2))
            .width('100%').fontSize(13).fontColor(this.colors.chat.secondary)
        }
        Button(this.submitting ? (this.zh ? '正在提交' : 'Submitting') : (this.zh ? '确认生成' : 'Generate video'))
          .id('generated-video-confirm-' + this.card.item.id)
          .constraintSize({ minHeight: 44, maxWidth: '100%' }).fontSize(14)
          .backgroundColor(this.colors.chat.action).fontColor(this.colors.chat.onAction)
          .enabled(this.card.canConfirm && !this.submitting)
          .onClick((): void => { this.onConfirm(); })
        if (!this.card.canConfirm) {
          Text(this.zh ? '请在网关确认视频模型配置后重新准备草稿。' : 'Check the gateway video model and prepare a new draft.')
            .width('100%').fontSize(13).fontColor(this.colors.chat.secondary)
        }
      }
      if (this.card.item.error || this.confirmationFailed) {
        Text(this.confirmationFailed ? (this.zh ? '提交未完成，请检查当前草稿后重试。' : 'Submission failed. Review the current draft and try again.')
          : this.card.item.error).width('100%').fontSize(13).fontColor(this.colors.danger)
          .wordBreak(WordBreak.BREAK_ALL)
      }
    }.id('generated-media-card-' + this.card.item.id).width('100%').constraintSize({ maxWidth: 440 })
      .alignItems(HorizontalAlign.Start).padding(16)
      .backgroundColor(this.card.draft && this.card.canConfirm ? this.colors.attentionFill : this.colors.chat.card)
      .borderRadius(this.colors.corner(18))
      .onAreaChange((): void => { if (this.musicSelected) this.onMusicAreaChange(); })
  }
}

@ComponentV2
export struct XopcGeneratedVideoDrawer {
  @Require @Param card: XopcGeneratedMediaCard;
  @Require @Param conversationId: string;
  @Param zh: boolean = false;
  @Event onClose: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local path: string = '';
  @Local saving: boolean = false;
  @Local loading: boolean = false;
  @Local failed: boolean = false;
  private mounted: boolean = false;
  private request: number = 0;
  private video: VideoController = new VideoController();

  aboutToAppear(): void { this.mounted = true; void this.load(); }
  aboutToDisappear(): void {
    this.mounted = false; this.request++;
    if (this.path) this.video.stop();
    this.path = '';
  }

  private async load(): Promise<void> {
    if (!this.mounted || this.loading) return;
    const request = ++this.request;
    this.loading = true; this.failed = false;
    try {
      const source = await gatewayMediaPlaybackUrl(generatedMediaContentPath('video', this.conversationId, this.card.item.id));
      if (this.mounted && request === this.request) this.path = source;
    } catch (_) {
      if (request === this.request) this.failed = true;
    } finally {
      if (request === this.request) this.loading = false;
    }
  }

  private async saveVideo(): Promise<void> {
    const context = this.getUIContext().getHostContext();
    if (!context || this.saving) return;
    const request = this.request;
    const source = context.cacheDir + '/generated-video-export-' + Date.now() + '.mp4';
    this.saving = true;
    try {
      const name = mediaTitle(this.card, this.zh).replace(/[\\/:*?"<>|]/g, '_').slice(0, 100) || 'video';
      const paths = await new picker.DocumentViewPicker(context).save({ newFileNames: [name + '.mp4'] });
      if (!paths.length || !this.mounted || request !== this.request) return;
      await downloadGeneratedMedia('video', this.conversationId, this.card.item.id, source,
        (): boolean => this.mounted && request === this.request);
      if (!this.mounted || request !== this.request) return;
      const target = await fs.open(paths[0], fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
      try { await fs.copyFile(source, target.fd); } finally { await fs.close(target); }
    } catch (_) {
      if (this.mounted) {
        xopcToast(this.getUIContext(), $r('app.string.chat_media_failed'));
      }
    } finally {
      await removeGeneratedMediaFile(source);
      this.saving = false;
    }
  }

  build() {
    Column() {
      XopcPreviewHeader({ title: mediaTitle(this.card, this.zh), closeId: 'video-player-close', onClose: this.onClose,
        actions: [{ value: $r('app.string.download'), enabled: !this.saving,
          action: (): void => { void this.saveVideo(); } }] })
      Stack() {
        if (this.failed) {
          Column({ space: 8 }) {
            Text(this.zh ? '无法播放这段视频' : 'Unable to play this video').fontColor(this.colors.danger)
            Button($r('app.string.refresh')).height(44).onClick((): void => {
              this.path = '';
              void this.load();
            })
          }
        } else if (this.loading || !this.path) {
          LoadingProgress().width(32).height(32).color(this.colors.chat.action)
        } else {
          this.videoSurface()
        }
      }.width('100%').layoutWeight(1)
    }.id('video-player-drawer').width('100%').height('100%')
      .padding({ top: 12, left: 20, right: 20, bottom: 16 }).alignItems(HorizontalAlign.Center)
  }

  @Builder
  videoSurface() {
    XopcPreviewVideo({ source: this.path, controller: this.video,
      videoId: 'generated-video-player-' + this.card.item.id, autoplay: true,
      ratio: parseVideoAspectRatio(this.card.item.ratio),
      onError: (): void => { this.failed = true; } })
  }
}
