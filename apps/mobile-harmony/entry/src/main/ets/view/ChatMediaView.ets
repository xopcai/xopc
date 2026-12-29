import { xopcConfirmDialog, xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { XopcPreviewHeader } from './MusicPlaybackView';
import { XopcChatResultCapsule } from './ChatResultCapsule';
import { XopcChatImagePager, XopcChatImageThumbnail } from './ChatImagePager';
import { appThemeColors, xopcRoundedClip, XopcThemeColors } from '../common/themePalette';
import { userErrorMessage } from '../common/userError';
import { image } from '@kit.ImageKit';
import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { webview } from '@kit.ArkWeb';
import { XopcHistoryMedia } from '../model/chat';
import { XopcMobileRoute } from '../model/home';
import { chatAttachmentPlaybackUrl, clearChatMediaCache, openChatMedia, readChatMedia, saveChatMedia } from '../service/chatMedia';
import { decodeSvgImageSource } from '../service/svgImageLoader';
import { XopcFileDocumentViewModel } from '../viewmodel/fileDocumentViewModel';
import { XopcChatMediaPlayback, XopcChatMediaPlaybackOptions } from '../service/chatMediaPlayback';
import { chatMediaShareRequest, createChatMediaShare, shareChatLink, shareReachabilityText } from '../service/chatMediaShare';
import { copyChatMessage } from '../service/chatMessageActions';
import { appSettings } from '../service/settings';
import { XopcMarkdownView } from './MarkdownView';
import { filePreviewKind, htmlPreviewTextLimit, normalizedFileMimeType, previewTextLimit, safeHtmlPreview, XopcFilePreviewKind } from '../common/filePreview';
import { generatedMediaTime } from '../common/generatedMedia';
import { xopcFormatCaptureTime } from '../common/noteRecordingAudio';
import { clampVideoTime, fittedVideoFrame, XopcVideoFrameSize } from '../common/videoPreview';
import {
  computeNoteInlineImageHeight,
  computeReadingImageHeight,
  computeReadingImageWidth,
  computeSingleChatImageSize,
  getCachedChatImageMetrics,
  prefersTopCropForChatPhoto,
  rememberChatImageMetrics,
  XopcChatImageSize,
} from '../common/chatImageViewport';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { xopcLinkTransport } from '../service/xopcLinkNative';

@ComponentV2
export struct XopcPreviewVideo {
  @Require @Param source: string;
  @Require @Param controller: VideoController;
  @Param ratio: number = 0;
  @Param autoplay: boolean = false;
  @Param videoId: string = 'preview-video';
  @Event onError: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local playing: boolean = false;
  @Local completed: boolean = false;
  @Local muted: boolean = false;
  @Local fullscreen: boolean = false;
  @Local guardedFullscreen: boolean = false;
  @Local duration: number = 0;
  @Local currentTime: number = 0;
  @Local scrub: number = -1;
  @Local stageWidth: number = 0;
  @Local stageHeight: number = 0;
  @Local fullscreenStageWidth: number = 0;
  @Local fullscreenStageHeight: number = 0;
  @Local detectedRatio: number = 0;
  @Local layout: XopcLayoutState = layoutState;
  private guardedPlayer: XopcChatMediaPlayback = new XopcChatMediaPlayback();
  private surface: XComponentController = new XComponentController();
  private fullscreenSurface: XComponentController = new XComponentController();
  private surfaceId: string = '';

  @Computed get guarded(): boolean { return xopcLinkTransport.ownsProxyOrigin(this.source); }

  aboutToDisappear(): void {
    this.surfaceId = '';
    void this.guardedPlayer.stop();
  }

  @Monitor('source')
  onSourceChanged(): void {
    this.playing = false;
    this.completed = false;
    this.fullscreen = false;
    this.guardedFullscreen = false;
    this.duration = 0;
    this.currentTime = 0;
    this.scrub = -1;
    this.detectedRatio = 0;
    if (this.guarded && this.surfaceId) this.openGuardedVideo();
  }

  private openGuardedVideo(): void {
    if (!this.surfaceId || !this.guarded) return;
    const options: XopcChatMediaPlaybackOptions = {
      surfaceId: this.surfaceId,
      onState: (state: string): void => {
        this.playing = state === 'playing';
        this.completed = state === 'completed';
        if (this.completed) this.currentTime = this.duration;
        if (state === 'prepared') this.guardedPlayer.setMuted(this.muted);
        if (state === 'error') this.onError();
      },
      onPosition: (seconds: number): void => { this.currentTime = seconds; },
      onVideoSize: (videoWidth: number, videoHeight: number): void => {
        if (videoWidth > 0 && videoHeight > 0) this.detectedRatio = videoWidth / videoHeight;
      }
    };
    void this.guardedPlayer.openUrl(this.source, this.autoplay, (seconds: number): void => {
      this.duration = Math.max(0, seconds);
    }, options);
  }

  @Computed get displayPosition(): number {
    const raw = this.scrub < 0 ? this.currentTime : this.scrub;
    return clampVideoTime(raw, this.duration);
  }

  @Computed get videoFrame(): XopcVideoFrameSize | undefined {
    return fittedVideoFrame(this.stageWidth, this.stageHeight, this.detectedRatio || this.ratio);
  }

  @Computed get videoWidth(): Length {
    return this.videoFrame ? this.videoFrame.width : '100%';
  }

  @Computed get videoHeight(): Length {
    return this.videoFrame ? this.videoFrame.height : '100%';
  }

  @Computed get fullscreenVideoFrame(): XopcVideoFrameSize | undefined {
    return fittedVideoFrame(this.fullscreenStageWidth, this.fullscreenStageHeight, this.detectedRatio || this.ratio);
  }

  @Computed get fullscreenVideoWidth(): Length {
    return this.fullscreenVideoFrame ? this.fullscreenVideoFrame.width : '100%';
  }

  @Computed get fullscreenVideoHeight(): Length {
    return this.fullscreenVideoFrame ? this.fullscreenVideoFrame.height : '100%';
  }

  private togglePlayback(): void {
    if (this.guarded) {
      if (this.completed) this.guardedPlayer.seek(0);
      void this.guardedPlayer.toggle();
      return;
    }
    if (this.playing) {
      this.controller.pause();
      return;
    }
    if (this.completed) {
      this.completed = false;
      this.currentTime = 0;
      this.controller.setCurrentTime(0, SeekMode.Accurate);
    }
    this.controller.start();
  }

  private seekTo(value: number): void {
    const target = clampVideoTime(value, this.duration);
    this.currentTime = target;
    if (this.duration > 0 && target < this.duration) this.completed = false;
    if (this.guarded) this.guardedPlayer.seek(target);
    else this.controller.setCurrentTime(target, SeekMode.Accurate);
  }

  @Builder
  guardedVideoCover() {
    Column({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        XComponent({ id: this.videoId + '-fullscreen-surface', type: XComponentType.TEXTURE, controller: this.fullscreenSurface })
          .width(this.fullscreenVideoWidth).height(this.fullscreenVideoHeight)
          .onLoad((): void => { this.guardedPlayer.setVideoSurface(this.fullscreenSurface.getXComponentSurfaceId()); })
          .onClick((): void => { this.togglePlayback(); })
      }.width('100%').layoutWeight(1)
        .onAreaChange((_old: Area, area: Area): void => {
          this.fullscreenStageWidth = Number(area.width) || 0;
          this.fullscreenStageHeight = Number(area.height) || 0;
        })
      this.videoControls(true)
    }.width('100%').height('100%')
      .padding({ top: this.getUIContext().px2vp(this.layout.systemTopInsetPx), bottom: 16 })
      .backgroundColor(Color.Black)
  }

  @Builder
  videoControls(cover: boolean) {
    Column({ space: 6 }) {
      Row({ space: 10 }) {
        Text(generatedMediaTime(this.displayPosition))
          .fontSize(12).fontColor(this.colors.secondary).constraintSize({ minWidth: 36 }).textAlign(TextAlign.Start)
        Slider({ value: this.displayPosition, min: 0, max: Math.max(1, this.duration), step: 1 })
          .id(this.videoId + (cover ? '-fullscreen-progress' : '-progress')).layoutWeight(1).height(28).trackThickness(4).blockSize({ width: 14, height: 14 })
          .trackColor(this.colors.border).selectedColor(this.colors.chat.action).blockColor(this.colors.chat.action)
          .enabled(this.duration > 0)
          .accessibilityText($r('app.string.music_progress'))
          .onChange((value: number, mode: SliderChangeMode): void => {
            if (mode === SliderChangeMode.Begin || mode === SliderChangeMode.Moving) this.scrub = value;
            if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) { this.seekTo(value); this.scrub = -1; }
          })
        Text(this.duration > 0 ? generatedMediaTime(this.duration) : '–:–')
          .fontSize(12).fontColor(this.colors.secondary).constraintSize({ minWidth: 36 }).textAlign(TextAlign.End)
      }.width('100%').alignItems(VerticalAlign.Center)

      Row() {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph(this.playing ? $r('sys.symbol.pause_fill') : $r('sys.symbol.play_fill'))
            .fontSize(18).fontColor([this.colors.chat.onAction])
        }.id(this.videoId + (cover ? '-cover-toggle' : '-toggle')).width(44).height(44).padding(0)
          .backgroundColor(this.colors.chat.action)
          .accessibilityText(this.playing ? $r('app.string.pause') : $r('app.string.chat_media_play'))
          .onClick((): void => { this.togglePlayback(); })

        Blank().layoutWeight(1)

        Row({ space: 4 }) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph(this.muted ? $r('sys.symbol.speaker_slash') : $r('sys.symbol.speaker_wave_2'))
              .fontSize(18).fontColor([this.colors.foreground])
          }.id(this.videoId + (cover ? '-cover-mute' : '-mute')).width(44).height(44).padding(0)
            .backgroundColor(Color.Transparent)
            .accessibilityText(this.muted ? $r('app.string.video_unmute') : $r('app.string.video_mute'))
            .onClick((): void => {
              this.muted = !this.muted;
              if (this.guarded) this.guardedPlayer.setMuted(this.muted);
            })

          Button({ type: ButtonType.Circle }) {
            SymbolGlyph(cover ? $r('sys.symbol.xmark') : $r('sys.symbol.arrow_up_left_and_arrow_down_right'))
              .fontSize(18).fontColor([this.colors.foreground])
          }.id(this.videoId + (cover ? '-cover-fullscreen' : '-fullscreen')).width(44).height(44).padding(0)
            .backgroundColor(Color.Transparent)
            .enabled(!this.guarded || this.duration > 0)
            .accessibilityText(cover ? $r('app.string.close') : $r('app.string.video_fullscreen'))
            .onClick((): void => {
              if (this.guarded) this.guardedFullscreen = !cover;
              else this.controller.requestFullscreen(true);
            })
        }
      }.width('100%').alignItems(VerticalAlign.Center)
    }.id(this.videoId + (cover ? '-cover-controls' : '-controls')).width('100%').constraintSize({ maxWidth: 480 })
      .padding({ left: 14, right: 14, top: 10, bottom: 10 })
      .backgroundColor(this.colors.chat.card).borderRadius(this.colors.corner(18))
  }

  build() {
    Column({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.guarded) {
          XComponent({ id: this.videoId + '-surface', type: XComponentType.TEXTURE, controller: this.surface })
            .id(this.videoId)
            .width(this.videoWidth).height(this.videoHeight)
            .constraintSize({ maxWidth: '100%', maxHeight: '100%' })
            .borderRadius(this.colors.corner(16)).clip(true)
            .onLoad((): void => {
              this.surfaceId = this.surface.getXComponentSurfaceId();
              this.openGuardedVideo();
            })
            .onDestroy((): void => {
              this.surfaceId = '';
              void this.guardedPlayer.stop();
            })
            .onClick((): void => { this.togglePlayback(); })
        } else {
          Video({ src: this.source, controller: this.controller, posterOptions: { showFirstFrame: true } })
            .id(this.videoId)
            .width(this.videoWidth)
            .height(this.videoHeight)
            .constraintSize({ maxWidth: '100%', maxHeight: '100%' })
            .autoPlay(this.autoplay)
            .muted(this.muted)
            .controls(this.fullscreen)
            .objectFit(ImageFit.Contain)
            .borderRadius(this.colors.corner(16))
            .clip(true)
            .onClick((): void => {
              if (!this.fullscreen) this.togglePlayback();
            })
            .onPrepared((event: PreparedInfo): void => {
              this.duration = Math.max(0, event.duration);
            })
            .onStart((): void => {
              this.playing = true;
              this.completed = false;
            })
            .onPause((): void => {
              this.playing = false;
            })
            .onStop((): void => {
              this.playing = false;
              this.currentTime = 0;
            })
            .onFinish((): void => {
              this.playing = false;
              this.completed = true;
              if (this.duration > 0) this.currentTime = this.duration;
            })
            .onUpdate((event: PlaybackInfo): void => {
              if (this.scrub < 0) this.currentTime = clampVideoTime(event.time, this.duration);
            })
            .onSeeked((event: PlaybackInfo): void => {
              this.currentTime = clampVideoTime(event.time, this.duration);
            })
            .onFullscreenChange((event: FullscreenInfo): void => {
              this.fullscreen = event.fullscreen;
            })
            .onError((): void => { this.onError(); })
        }
      }.width('100%').layoutWeight(1)
        .onAreaChange((_previous: Area, current: Area): void => {
          this.stageWidth = Number(current.width);
          this.stageHeight = Number(current.height);
        })

      this.videoControls(false)
    }.width('100%').height('100%').alignItems(HorizontalAlign.Center)
      .bindContentCover(this.guardedFullscreen, this.guardedVideoCover, {
        onWillDismiss: (_action: DismissContentCoverAction): void => { this.guardedFullscreen = false; },
        onDisappear: (): void => { this.guardedPlayer.setVideoSurface(this.surfaceId); }
      })
  }
}

@ComponentV2
export struct XopcChatMediaView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param file: XopcHistoryMedia = { id: '', name: '', type: '', mimeType: '', size: 0, uri: '' };
  @Param conversationId: string = '';
  @Param draftPreview: boolean = false;
  @Param compact: boolean = false;
  @Param conversationCard: boolean = false;
  @Param embedded: boolean = false;
  @Param noteInlineImage: boolean = false;
  @Param readingImage: boolean = false;
  @Param photoBubbleMode: boolean = false;
  @Param photoFillWidth: boolean = true;
  @Param photoTopRadius: number = 15;
  @Param photoBottomRadius: number = 15;
  @Param sharpCorners: boolean = false;
  @Param collageOverflowCount: number = 0;
  @Param compactThumbnail: boolean = false;
  @Param compactAvailable: boolean = false;
  @Param resultCapsule: boolean = false;
  @Param showLibraryActions: boolean = true;
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Param compactDisclosure: boolean = true;
  @Param compactMetadata: boolean = true;
  @Param compactThumbnailWidth: number = 0;
  @Param compactThumbnailHeight: number = 0;
  @Param compactThumbnailContain: boolean = false;
  @Param inlineVoice: boolean = false;
  @Param noteRecordingLabel: ResourceStr = '';
  @Param previewOnly: boolean = false;
  @Param inlinePreview: boolean = false;
  @Event onPreviewClosed: () => void = (): void => {};
  @Local document: XopcFileDocumentViewModel = new XopcFileDocumentViewModel();
  @Param previewRequest: number = 0;
  @Param imageGallery: XopcHistoryMedia[] = [];
  @Local picture?: image.PixelMap;
  @Local svgSource: string = '';
  @Local pictureRatio: number = 1;
  @Local pictureWidth: number = 320;
  @Local hasPictureMetrics: boolean = false;
  @Local readingAvailableWidth: number = 320;
  @Computed get compactCardRadius(): number {
    return this.embedded ? 0 : this.conversationCard ? 18 : 10;
  }
  @Computed get readingWidth(): number {
    return computeReadingImageWidth(this.readingAvailableWidth, this.pictureWidth, this.pictureRatio);
  }
  @Computed get photoBubbleSize(): XopcChatImageSize {
    return computeSingleChatImageSize(
      this.readingAvailableWidth,
      (this.picture || this.svgSource || this.hasPictureMetrics) ? this.pictureRatio : 0,
      this.photoFillWidth,
    );
  }
  @Computed get photoTopCrop(): boolean {
    return (!!this.picture || !!this.svgSource || this.hasPictureMetrics) && prefersTopCropForChatPhoto(this.pictureRatio);
  }
  @Local expanded: boolean = false;
  @Local error: string = '';
  @Local busy: boolean = false;
  @Local previewText: string = '';
  @Local htmlLoading: boolean = false;
  @Local htmlError: boolean = false;
  @Local playbackPath: string = '';
  @Local audioPlayer: XopcChatMediaPlayback = new XopcChatMediaPlayback();
  @Local audioScrub: number = -1;
  @Local zoom: number = 1;
  @Local galleryFile?: XopcHistoryMedia;
  private resetImageTransform(): void { this.zoom = 1; }
  private changeZoom(next: number): void { this.zoom = next; }
  private controller: VideoController = new VideoController();
  private webController: webview.WebviewController = new webview.WebviewController();
  private allowInitialHtmlNavigation: boolean = false;
  private htmlDataLoaded: boolean = false;
  private generation: number = 0;
  private attempted: boolean = false;
  private failedAction: string = 'preview';
  private sourceIdentity: string = '';
  private hydratePictureMetrics(key: string): void {
    const cached = getCachedChatImageMetrics(key);
    if (cached) {
      this.pictureWidth = cached.width;
      this.pictureRatio = cached.ratio;
      this.hasPictureMetrics = true;
    } else {
      this.pictureWidth = 320;
      this.pictureRatio = 1;
      this.hasPictureMetrics = false;
    }
  }
  private shouldEagerLoadImage(): boolean {
    return !this.previewOnly && !this.inlinePreview && !this.inlineVoice && !this.resultCapsule
      && this.previewKind() === 'image' && (!this.compact || this.compactThumbnail);
  }
  aboutToAppear(): void {
    const key = this.sourceKey();
    this.sourceIdentity = key;
    this.hydratePictureMetrics(key);
    if (this.previewOnly || this.inlinePreview) { this.openPreview(); }
    else if (this.resultCapsule) {
      if (this.showLibraryActions) void this.document.inspect(this.file, this.conversationId);
    } else if (this.shouldEagerLoadImage()) {
      void this.load();
    }
  }
  @Monitor('previewRequest')
  onPreviewRequest(): void {
    if (!this.previewOnly) return;
    if (this.sourceKey() !== this.sourceIdentity) {
      this.reset();
      this.sourceIdentity = this.sourceKey();
      this.hydratePictureMetrics(this.sourceIdentity);
    }
    this.openPreview();
  }
  aboutToDisappear(): void { try { this.webController.stop(); } catch (_) {} this.reset(); }
  @Monitor('file', 'conversationId')
  onSourceChange(): void {
    const key = this.sourceKey(); if (key === this.sourceIdentity) return;
    this.reset(); this.sourceIdentity = key;
    this.hydratePictureMetrics(key);
    if (this.previewOnly || this.inlinePreview) this.openPreview();
    else if (this.resultCapsule) {
      if (this.showLibraryActions) void this.document.inspect(this.file, this.conversationId);
    }
    else if (!this.compact || (this.compactThumbnail && this.previewKind() === 'image')) this.load();
  }
  private activeFile(): XopcHistoryMedia { return this.galleryFile || this.file; }
  private mediaKey(file: XopcHistoryMedia): string {
    return file.id || file.uri || file.workspaceRelativePath || (file.name + ':' + file.size);
  }
  private galleryIndex(): number {
    const key = this.mediaKey(this.activeFile());
    return this.imageGallery.findIndex((file: XopcHistoryMedia): boolean => this.mediaKey(file) === key);
  }
  private canNavigateGallery(): boolean { return this.previewKind() === 'image' && this.imageGallery.length > 1; }
  private sourceKey(): string {
    const file = this.activeFile();
    return this.conversationId + ':' + file.uri + ':' + (file.workspaceRelativePath || '') + ':' + file.mimeType;
  }
  private activateInitialGalleryFile(): void {
    if (this.previewKind() !== 'image' || !this.imageGallery.length || this.galleryFile) return;
    const key = this.mediaKey(this.file);
    const index = this.imageGallery.findIndex((file: XopcHistoryMedia): boolean => this.mediaKey(file) === key);
    if (index >= 0) this.galleryFile = this.imageGallery[index];
  }
  private async navigateGallery(offset: number): Promise<void> {
    const current = this.galleryIndex();
    const next = current + offset;
    if (current < 0 || next < 0 || next >= this.imageGallery.length || this.busy) return;
    this.selectGallery(next);
  }
  private selectGallery(index: number): void {
    if (index < 0 || index >= this.imageGallery.length) return;
    this.galleryFile = this.imageGallery[index]; this.zoom = 1;
    this.sourceIdentity = this.sourceKey();
    if (!this.draftPreview) this.document.inspect(this.activeFile(), this.conversationId);
  }

  private reset(): void {
    this.document.reset();
    this.generation++; this.picture?.release(); this.picture = undefined; this.svgSource = ''; this.busy = false;
    this.pictureWidth = 320; this.pictureRatio = 1; this.hasPictureMetrics = false;
    this.previewText = ''; this.expanded = false; this.attempted = false; this.resetImageTransform(); this.error = '';
    this.htmlLoading = false; this.htmlError = false;
    this.allowInitialHtmlNavigation = false;
    this.htmlDataLoaded = false;
    this.clearPlayback();
  }
  private async clearPlayback(): Promise<void> {
    try { this.controller.stop(); } catch (_) {}
    const path = this.playbackPath; this.playbackPath = '';
    this.audioScrub = -1;
    await this.audioPlayer.stop();
    if (path && !/^https?:\/\//i.test(path)) { try { await fs.unlink(path); } catch (_) {} }
  }
  private restoreOriginalFile(): void {
    if (!this.galleryFile) return;
    this.galleryFile = undefined; this.zoom = 1;
    this.sourceIdentity = this.sourceKey();
  }

  private async openPreview(): Promise<void> {
    if (this.busy) return;
    const context = this.getUIContext().getHostContext(); if (!context) return;
    this.activateInitialGalleryFile();
    this.expanded = !this.inlinePreview;
    if (this.activeFile().uri.startsWith('xopc-file:') || this.activeFile().workspaceRelativePath) this.previewText = '';
    if (!this.draftPreview && !this.inlinePreview) this.document.inspect(this.activeFile(), this.conversationId);
    this.failedAction = 'preview';
    const kind = this.previewKind();
    if (kind === 'binary') { this.previewText = this.activeFile().extractedText || ''; return; }
    if (kind === 'html') {
      this.htmlError = false; this.htmlLoading = true; this.htmlDataLoaded = false;
      if (this.previewText) return;
    }
    if (kind === 'image') { this.zoom = 1; return; }
    this.sourceIdentity = this.sourceKey();
    const generation = ++this.generation; this.busy = true; this.error = '';
    try {
      if (kind === 'audio' || kind === 'video') {
        await this.clearPlayback();
        if (generation !== this.generation) return;
        const url = await chatAttachmentPlaybackUrl(this.activeFile(), this.conversationId);
        if (generation !== this.generation) return;
        if (url) {
          this.playbackPath = url;
          if (kind === 'audio') await this.audioPlayer.openUrl(url);
          return;
        }
      }
      const bytes = await readChatMedia(this.activeFile(), this.conversationId, context);
      if (generation !== this.generation) return;
      if (kind === 'audio' || kind === 'video') {
        const path = context.cacheDir + '/chat-media-' + util.generateRandomUUID() + (kind === 'audio' ? '.audio' : '.video');
        try {
          const output = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY);
          try { if (await fs.write(output.fd, bytes) !== bytes.byteLength) throw new Error('INCOMPLETE_MEDIA'); }
          finally { await fs.close(output); }
        } catch (error) { try { await fs.unlink(path); } catch (_) {} throw new Error((error as Error).message); }
        if (generation !== this.generation) { await fs.unlink(path); return; }
        this.playbackPath = path;
        if (kind === 'audio') await this.audioPlayer.open(path, bytes.byteLength);
      } else {
        const decoded = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(bytes));
        this.previewText = kind === 'html' ? htmlPreviewTextLimit(decoded) : previewTextLimit(decoded);
        if (kind === 'html') {
          if (!this.previewText) { this.htmlLoading = false; this.htmlError = true; }
        }
      }
      if (generation === this.generation && kind !== 'html' && !this.inlinePreview) this.expanded = true;
    } catch (error) {
      if (generation === this.generation) {
        this.error = (error as Error).message;
        if (kind === 'html') { this.htmlLoading = false; this.htmlError = true; }
      }
    }
    finally { if (generation === this.generation) this.busy = false; }
  }
  private previewKind(): XopcFilePreviewKind {
    const file = this.activeFile();
    return filePreviewKind(file.name, file.mimeType);
  }
  private async canLeaveEditor(): Promise<boolean> {
    if (this.document.busy) return false;
    if (!this.document.dirty()) return true;
    return await xopcConfirmDialog(this.getUIContext(), {
      message: $r('app.string.discard_changes'),
      destructive: true,
    });
  }
  private async closePreview(): Promise<void> {
    if (await this.canLeaveEditor()) { this.document.cancelEdit(); this.expanded = false; }
  }
  private async dismissPreview(action: DismissSheetAction): Promise<void> {
    if (await this.canLeaveEditor()) { this.document.cancelEdit(); action.dismiss(); }
  }
  private async cancelEditing(): Promise<void> {
    if (await this.canLeaveEditor()) this.document.cancelEdit();
  }
  private async saveEditing(): Promise<void> {
    if (!await this.document.save()) return;
    clearChatMediaCache();
    this.previewText = this.previewKind() === 'html' ? htmlPreviewTextLimit(this.document.savedContent)
      : previewTextLimit(this.document.savedContent);
    this.htmlDataLoaded = false; this.htmlLoading = this.previewKind() === 'html'; this.htmlError = false;
  }

  private loadHtmlData(): void {
    if (this.htmlDataLoaded || !this.previewText) return;
    try {
      const bytes = new util.TextEncoder().encodeInto(safeHtmlPreview(this.previewText));
      const encoded = new util.Base64Helper().encodeToStringSync(bytes);
      this.allowInitialHtmlNavigation = true;
      this.htmlDataLoaded = true;
      this.webController.loadData(encoded, 'text/html', 'base64');
    } catch (error) {
      this.allowInitialHtmlNavigation = false; this.htmlDataLoaded = false;
      this.error = (error as Error).message; this.htmlLoading = false; this.htmlError = true;
    }
  }
  private previewable(): boolean {
    const file = this.activeFile();
    return !!(file.uri || file.workspaceRelativePath || file.extractedText);
  }
  private transferable(): boolean {
    const file = this.activeFile();
    return !!(file.uri || file.workspaceRelativePath);
  }
  private shareable(): boolean { return chatMediaShareRequest(this.activeFile(), this.conversationId) !== undefined; }
  private mediaSymbol(): Resource {
    const kind = this.previewKind();
    if (kind === 'image') return $r('sys.symbol.picture');
    if (kind === 'audio') return $r('sys.symbol.waveform');
    if (kind === 'video') return $r('sys.symbol.film');
    return $r('sys.symbol.doc');
  }
  private fileSizeLabel(): string {
    const size = this.activeFile().size;
    if (size <= 0) return '';
    if (size < 1024) return size.toString() + ' B';
    if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
    if (size < 1024 * 1024 * 1024) return (size / (1024 * 1024)).toFixed(1) + ' MB';
    return (size / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  }
  private fileDetailsLabel(): string {
    const file = this.activeFile();
    const mime = normalizedFileMimeType(file.name, file.mimeType);
    const size = this.fileSizeLabel();
    return size ? mime + ' · ' + size : mime;
  }
  private timeLabel(seconds: number): string {
    const time = Math.max(0, Math.floor(seconds));
    return Math.floor(time / 60) + ':' + String(time % 60).padStart(2, '0');
  }
  private inlineAudioDuration(): number { return this.audioPlayer.duration || this.activeFile().duration || 0; }
  private async toggleInlineAudio(): Promise<void> {
    if (this.busy) return;
    if (this.playbackPath && !this.audioPlayer.error) {
      await this.audioPlayer.toggle();
      return;
    }
    const context = this.getUIContext().getHostContext();
    if (!context || !this.previewable()) return;
    const generation = ++this.generation;
    this.busy = true; this.error = ''; this.sourceIdentity = this.sourceKey();
    try {
      if (this.playbackPath) await this.clearPlayback();
      if (generation !== this.generation) return;
      const url = await chatAttachmentPlaybackUrl(this.activeFile(), this.conversationId);
      if (generation !== this.generation) return;
      if (url) {
        this.playbackPath = url;
        await this.audioPlayer.openUrl(url, true);
        return;
      }
      const bytes = await readChatMedia(this.activeFile(), this.conversationId, context);
      if (generation !== this.generation) return;
      const path = context.cacheDir + '/chat-voice-' + util.generateRandomUUID() + '.audio';
      try {
        const output = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY);
        try { if (await fs.write(output.fd, bytes) !== bytes.byteLength) throw new Error('INCOMPLETE_MEDIA'); }
        finally { await fs.close(output); }
      } catch (error) { try { await fs.unlink(path); } catch (_) {} throw error as Error; }
      if (generation !== this.generation) { await fs.unlink(path); return; }
      this.playbackPath = path;
      await this.audioPlayer.open(path, bytes.byteLength, true);
    } catch (error) {
      if (generation === this.generation) {
        this.error = (error as Error).message;
        xopcToast(this.getUIContext(), $r('app.string.chat_media_failed'));
      }
    } finally { if (generation === this.generation) this.busy = false; }
  }
  private async prefetchHtml(): Promise<void> {
    if (this.attempted || this.previewText || this.previewKind() !== 'html') return;
    const context = this.getUIContext().getHostContext(); if (!context) return;
    const generation = this.generation; this.attempted = true; this.sourceIdentity = this.sourceKey();
    try {
      const bytes = await readChatMedia(this.activeFile(), this.conversationId, context);
      if (generation !== this.generation) return;
      const decoded = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(bytes));
      this.previewText = htmlPreviewTextLimit(decoded);
    } catch (_) { if (generation === this.generation) this.attempted = false; }
  }
  private async load(): Promise<void> {
    if (this.busy || this.picture || this.svgSource || this.previewKind() !== 'image') return;
    const generation = ++this.generation; this.busy = true; this.error = ''; this.attempted = true; this.sourceIdentity = this.sourceKey();
    try {
      const context = this.getUIContext().getHostContext(); if (!context) return;
      const bytes = await readChatMedia(this.activeFile(), this.conversationId, context);
      if (generation !== this.generation) return;
      const svg = decodeSvgImageSource(bytes);
      if (svg) {
        const metrics = rememberChatImageMetrics(this.sourceIdentity, svg.width, svg.height);
        this.pictureWidth = svg.width;
        this.pictureRatio = metrics ? metrics.ratio : svg.ratio;
        this.hasPictureMetrics = !!metrics;
        this.svgSource = svg.dataUri;
        return;
      }
      const source = image.createImageSource(bytes);
      try {
        const info = await source.getImageInfo();
        if (generation !== this.generation) return;
        const metrics = rememberChatImageMetrics(this.sourceIdentity, info.size.width, info.size.height);
        this.pictureWidth = info.size.width;
        this.pictureRatio = metrics ? metrics.ratio : info.size.width / Math.max(1, info.size.height);
        this.hasPictureMetrics = !!metrics;
        const thumbnailExtent = Math.max(this.compactThumbnailWidth || 48, this.compactThumbnailHeight || 48);
        const maxDimension = this.compactThumbnail
          ? Math.min(1024, Math.max(256, thumbnailExtent * 3))
          : this.photoBubbleMode ? 1440 : 1024;
        const scale = Math.min(1, maxDimension / Math.max(info.size.width, info.size.height));
        const picture = await source.createPixelMap({ desiredSize: { width: Math.max(1, Math.round(info.size.width * scale)), height: Math.max(1, Math.round(info.size.height * scale)) } });
        if (generation !== this.generation) { await picture.release(); return; }
        this.picture = picture;
      } finally { await source.release(); }
    } catch (error) { if (generation === this.generation) this.error = (error as Error).message; }
    finally { if (generation === this.generation) this.busy = false; }
  }
  private async save(): Promise<void> {
    const context = this.getUIContext().getHostContext(); if (!context || this.busy) return;
    this.busy = true; this.error = ''; this.failedAction = 'save';
    const generation = this.generation;
    try { await saveChatMedia(context, this.activeFile(), this.conversationId); }
    catch (error) { if (generation === this.generation) this.error = (error as Error).message; }
    finally { if (generation === this.generation) this.busy = false; }
  }
  private async openWithSystem(): Promise<void> {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    if (!context || this.busy || !this.transferable()) return;
    this.busy = true; this.error = ''; this.failedAction = 'open';
    const generation = this.generation;
    try { await openChatMedia(context, this.activeFile(), this.conversationId); }
    catch (error) {
      if (generation === this.generation) {
        this.error = (error as Error).message;
        xopcToast(this.getUIContext(), $r('app.string.chat_open_file_failed'));
      }
    } finally { if (generation === this.generation) this.busy = false; }
  }
  private async share(): Promise<void> {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    if (!context || this.busy || !this.shareable()) return;
    const generation = this.generation;
    this.busy = true; this.error = ''; this.failedAction = 'share';
    try {
      const payload = await createChatMediaShare(this.activeFile(), this.conversationId);
      if (generation !== this.generation) return;
      const result = await this.getUIContext().getPromptAction().showDialog({ title: payload.share.title,
        message: payload.share.shareUrl + '\n\n' + shareReachabilityText(payload.share, appSettings.effectiveLanguage().startsWith('zh')),
        buttons: [{ text: $r('app.string.cancel'), color: this.colors.secondary },
          { text: $r('app.string.chat_copy_link'), color: this.colors.secondary },
          { text: $r('app.string.chat_system_share'), color: this.colors.accent }] });
      if (generation !== this.generation) return;
      if (result.index === 1) {
        await copyChatMessage(payload.share.shareUrl);
        xopcToast(this.getUIContext(), $r('app.string.chat_link_copied'));
      } else if (result.index === 2) await shareChatLink(context, payload.share);
    }
    catch (error) { if (generation === this.generation) this.error = (error as Error).message; }
    finally { if (generation === this.generation) this.busy = false; }
  }
  @Computed get mediaSecondaryColor(): Resource {
    return this.conversationCard ? this.colors.chat.secondary : this.colors.secondary;
  }

  private inlineVoiceBars(): number[] {
    const seed = (this.file.id || '') + ':' + (this.file.name || '') + ':' + this.file.size.toString();
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    const bars: number[] = [];
    for (let i = 0; i < 20; i++) {
      const sample = ((hash >>> (i % 24)) & 0xFF) / 255;
      const wave = Math.abs(Math.sin(i * 0.55 + sample * Math.PI));
      bars.push(Math.min(0.96, Math.max(0.24, 0.24 + wave * 0.72)));
    }
    return bars;
  }

  private isVoiceBarActive(index: number, total: number): boolean {
    const duration = this.audioPlayer.duration;
    if (duration <= 0) return false;
    const position = this.audioScrub >= 0 ? this.audioScrub : this.audioPlayer.position;
    if (position <= 0) return false;
    const ratio = Math.min(1, Math.max(0, position / duration));
    return index <= Math.floor(ratio * total);
  }

  private inlineVoiceSecondsLabel(): string {
    const total = this.inlineAudioDuration();
    if (total <= 0) return '';
    if (this.audioPlayer.state === 'playing' && this.audioPlayer.duration > 0) {
      const pos = this.audioScrub >= 0 ? this.audioScrub : this.audioPlayer.position;
      const remaining = Math.max(0, this.audioPlayer.duration - pos);
      return Math.max(1, Math.ceil(remaining)).toString() + '″';
    }
    return Math.max(1, Math.ceil(total)).toString() + '″';
  }

  @Builder
  audioProgress() {
    Slider({ value: clampVideoTime(this.audioScrub < 0 ? this.audioPlayer.position : this.audioScrub, Math.max(1, this.audioPlayer.duration)),
      min: 0, max: Math.max(1, this.audioPlayer.duration), step: 1 })
      .id('chat-audio-progress-' + this.activeFile().id).width('100%')
      .trackColor(this.colors.active)
      .selectedColor(this.colors.accent)
      .blockColor(this.colors.accent)
      .accessibilityText($r('app.string.music_progress'))
      .onChange((seconds: number, mode: SliderChangeMode): void => {
        if (mode === SliderChangeMode.Begin || mode === SliderChangeMode.Moving) this.audioScrub = seconds;
        if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) {
          this.audioPlayer.seek(seconds);
          this.audioScrub = -1;
        }
      })
  }

  @Builder
  noteRecordingContent() {
    Row({ space: 10 }) {
      Row() {
        if (this.busy || this.audioPlayer.state === 'loading') {
          LoadingProgress().width(17).height(17).color(this.colors.accent)
        } else {
          SymbolGlyph(this.error || this.audioPlayer.error ? $r('sys.symbol.arrow_clockwise') :
            this.audioPlayer.state === 'playing' ? $r('sys.symbol.pause_fill') : $r('sys.symbol.play_fill'))
            .fontSize(17).fontColor([this.colors.accent])
        }
      }.width(36).height(36).justifyContent(FlexAlign.Center)
        .borderRadius(this.colors.corner(18)).backgroundColor(this.colors.accentSoft)
      Column({ space: 4 }) {
        Text(this.noteRecordingLabel).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.error || this.audioPlayer.error) {
          Text($r('app.string.chat_media_failed')).fontSize(12).fontColor(this.colors.danger).width('100%')
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      if (this.inlineAudioDuration() > 0) {
        Text((this.audioPlayer.position > 0 ? xopcFormatCaptureTime(this.audioPlayer.position * 1000) + ' / ' : '') +
          xopcFormatCaptureTime(this.inlineAudioDuration() * 1000)).fontSize(12).fontFamily('monospace')
          .fontColor(this.colors.secondary)
      }
    }.width('100%').padding({ left: 4, right: 6, top: 10, bottom: 10 })
  }

  build() {
    Column({ space: 8 }) {
      if (this.inlinePreview) { this.preview() }
      else if (!this.previewOnly) {
      if (this.inlineVoice && this.previewKind() === 'audio') {
        Button({ type: ButtonType.Normal }) {
          if (this.noteRecordingLabel) {
            this.noteRecordingContent()
          } else {
            Row({ space: 8 }) {
              if (this.busy || this.audioPlayer.state === 'loading') {
                LoadingProgress().width(20).height(20).color(this.colors.foreground)
              } else {
                SymbolGlyph(this.audioPlayer.state === 'playing' ? $r('sys.symbol.stop_circle_fill') : $r('sys.symbol.speaker_wave_2'))
                  .fontSize(24).fontColor([this.error || this.audioPlayer.error ? this.colors.danger : this.colors.foreground])
              }
              Row({ space: 2 }) {
                ForEach(this.inlineVoiceBars(), (amp: number, barIdx: number) => {
                  Column() {}
                    .layoutWeight(1)
                    .height(Math.max(4, Math.round(24 * amp)))
                    .borderRadius(2)
                    .backgroundColor(this.isVoiceBarActive(barIdx, 20) ? this.colors.chat.action : this.mediaSecondaryColor)
                    .opacity(this.isVoiceBarActive(barIdx, 20) ? 1 : 0.45)
                }, (_amp: number, barIdx: number): string => this.file.id + ':' + barIdx.toString())
              }.layoutWeight(1).height(28).alignItems(VerticalAlign.Center)
              if (this.inlineAudioDuration() > 0) {
                Text(this.inlineVoiceSecondsLabel())
                  .fontSize(13).fontColor(this.mediaSecondaryColor).fontFeature('"tnum" 1')
              }
            }.width('100%').height(48).padding({ left: 10, right: 10 }).justifyContent(FlexAlign.Start)
              .alignItems(VerticalAlign.Center)
          }
        }.id('chat-inline-voice-' + this.file.id).width('100%').constraintSize({ minHeight: 48 }).padding(0)
          .borderRadius(this.colors.corner(12)).clip(true)
          .backgroundColor(Color.Transparent).enabled(!this.busy && this.previewable())
          .accessibilityText(this.noteRecordingLabel && (this.error || this.audioPlayer.error) ? $r('app.string.retry') :
            this.audioPlayer.state === 'playing' ? $r('app.string.pause') : $r('app.string.chat_media_play'))
          .onClick((): void => { this.toggleInlineAudio(); })
        if (this.audioPlayer.duration > 0) this.audioProgress()
      } else if (this.compact && this.resultCapsule) {
        if (this.showLibraryActions && this.document.resource?.kind === 'file') {
          Button($r('app.string.file_view_in_library'), { type: ButtonType.Normal }).height(44).padding({ left: 8, right: 8 })
            .borderRadius(this.colors.corner(8))
            .fontSize(13).fontColor(this.colors.secondary).backgroundColor(Color.Transparent)
            .onClick((): void => {
              if (this.document.resource) this.onNavigate({ page: 'files', itemId: this.document.resource.id });
            })
        }
        XopcChatResultCapsule({ title: this.file.name || this.file.type,
          subtitle: this.file.size > 0 ? $r('app.string.chat_artifact_available_size', this.fileSizeLabel())
            : $r('app.string.chat_artifact_available'), successful: true, symbol: this.mediaSymbol(),
          canOpen: !this.busy && this.previewable(), entryId: 'chat-preview-' + this.file.id,
          onOpen: (): void => { this.openPreview(); } })
      } else if (this.compact) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 10 }) {
            if (this.compactThumbnail && this.previewKind() === 'image') {
              Stack({ alignContent: Alignment.Center }) {
                if (this.picture || this.svgSource) {
                  Image(this.picture ? this.picture : this.svgSource).id('chat-compact-thumbnail-' + this.file.id)
                    .width(this.compactThumbnailWidth || (this.compactMetadata ? 36 : 48))
                    .height(this.compactThumbnailHeight || (this.compactMetadata ? 36 : 48))
                    .objectFit(this.compactThumbnailContain ? ImageFit.Contain : ImageFit.Cover)
                    .borderRadius(this.sharpCorners ? 0 : this.colors.corner(8)).accessibilityText(this.file.name)
                } else {
                  Stack({ alignContent: Alignment.Center }) {
                    if (this.busy) {
                      LoadingProgress().width(18).height(18).color(this.mediaSecondaryColor)
                    } else {
                      SymbolGlyph($r('sys.symbol.picture')).fontSize(19).fontColor([this.mediaSecondaryColor])
                    }
                  }.id('chat-compact-thumbnail-placeholder-' + this.file.id)
                    .width(this.compactThumbnailWidth || (this.compactMetadata ? 36 : 48))
                    .height(this.compactThumbnailHeight || (this.compactMetadata ? 36 : 48))
                    .borderRadius(this.sharpCorners ? 0 : this.colors.corner(8)).backgroundColor(this.colors.grouped)
                }
                if (this.collageOverflowCount > 0) {
                  Stack({ alignContent: Alignment.Center }) {
                    Text('+' + this.collageOverflowCount.toString())
                      .fontSize(18)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(Color.White)
                  }
                    .width(this.compactThumbnailWidth || (this.compactMetadata ? 36 : 48))
                    .height(this.compactThumbnailHeight || (this.compactMetadata ? 36 : 48))
                    .backgroundColor(this.colors.scrim)
                }
              }
                .width(this.compactThumbnailWidth || (this.compactMetadata ? 36 : 48))
                .height(this.compactThumbnailHeight || (this.compactMetadata ? 36 : 48))
            } else {
              SymbolGlyph(this.mediaSymbol()).fontSize(20).fontColor([this.mediaSecondaryColor])
            }
            if (this.compactMetadata) {
              Column({ space: 2 }) {
                Text(this.file.name || this.file.type).fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                if (this.compactAvailable) {
                  Text(this.draftPreview ? this.fileSizeLabel() : this.file.size > 0
                    ? $r('app.string.chat_artifact_available_size', this.fileSizeLabel())
                    : $r('app.string.chat_artifact_available')).fontSize(11).fontColor(this.mediaSecondaryColor).maxLines(1)
                }
              }
              .layoutWeight(1).alignItems(HorizontalAlign.Start)
            }
            if (this.compactDisclosure) {
              SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(15).fontColor([this.conversationCard ? this.colors.chat.secondary : this.colors.tertiary])
            }
          }.width('100%').constraintSize({ minHeight: this.compactThumbnailHeight > 0
            ? this.compactThumbnailHeight + (this.compactMetadata ? 8 : 0) : this.compactThumbnail ? 56 : 48 })
            .padding({ left: this.compactMetadata ? 12 : this.compactThumbnail ? 0 : 4,
              right: this.compactMetadata ? 12 : this.compactThumbnail ? 0 : 4 })
        }.id('chat-preview-' + this.file.id).width('100%').padding(0)
          .backgroundColor(this.embedded ? Color.Transparent : this.conversationCard ? this.colors.chat.card : this.colors.input)
          .borderRadius(this.compactCardRadius).clipShape(xopcRoundedClip(this.compactCardRadius))
          .enabled(!this.busy && this.previewable())
          .accessibilityText($r('app.string.chat_preview_file', this.file.name)).onClick((): void => { this.openPreview(); })
      } else if (this.photoBubbleMode) {
        Column() {
          if (this.picture || this.svgSource) {
            if (this.photoTopCrop) {
              Stack({ alignContent: Alignment.Top }) {
                Image(this.picture ? this.picture : this.svgSource)
                  .width(this.photoBubbleSize.width)
                  .height(Math.max(this.photoBubbleSize.height, this.photoBubbleSize.width / Math.max(0.1, this.pictureRatio)))
                  .objectFit(ImageFit.Cover)
              }
                .width(this.photoBubbleSize.width)
                .height(this.photoBubbleSize.height)
                .borderRadius({
                  topLeft: this.colors.corner(this.photoTopRadius),
                  topRight: this.colors.corner(this.photoTopRadius),
                  bottomLeft: this.colors.corner(this.photoBottomRadius),
                  bottomRight: this.colors.corner(this.photoBottomRadius),
                })
                .clip(true)
                .id('chat-image-' + this.file.id)
                .accessibilityText(this.file.name)
                .onClick((): void => { this.openPreview(); })
            } else {
              Image(this.picture ? this.picture : this.svgSource)
                .width(this.photoBubbleSize.width)
                .height(this.photoBubbleSize.height)
                .objectFit(ImageFit.Cover)
                .borderRadius({
                  topLeft: this.colors.corner(this.photoTopRadius),
                  topRight: this.colors.corner(this.photoTopRadius),
                  bottomLeft: this.colors.corner(this.photoBottomRadius),
                  bottomRight: this.colors.corner(this.photoBottomRadius),
                })
                .clip(true)
                .id('chat-image-' + this.file.id)
                .accessibilityText(this.file.name)
                .onClick((): void => { this.openPreview(); })
            }
          } else if (this.error) {
            Column({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.picture')).fontSize(22).fontColor([this.mediaSecondaryColor])
              Text(this.file.name).fontSize(12).fontColor(this.mediaSecondaryColor).maxLines(2)
              Button($r('app.string.retry')).height(44).onClick((): void => { this.load(); })
            }
              .width(this.photoBubbleSize.width)
              .height(this.photoBubbleSize.height)
              .padding(12)
              .justifyContent(FlexAlign.Center)
              .alignItems(HorizontalAlign.Center)
              .backgroundColor(this.colors.grouped)
              .borderRadius({
                topLeft: this.colors.corner(this.photoTopRadius),
                topRight: this.colors.corner(this.photoTopRadius),
                bottomLeft: this.colors.corner(this.photoBottomRadius),
                bottomRight: this.colors.corner(this.photoBottomRadius),
              })
          } else {
            Stack({ alignContent: Alignment.Center }) {
              LoadingProgress().width(22).height(22).color(this.mediaSecondaryColor)
            }
              .width(this.photoBubbleSize.width)
              .height(this.photoBubbleSize.height)
              .backgroundColor(this.colors.grouped)
              .borderRadius({
                topLeft: this.colors.corner(this.photoTopRadius),
                topRight: this.colors.corner(this.photoTopRadius),
                bottomLeft: this.colors.corner(this.photoBottomRadius),
                bottomRight: this.colors.corner(this.photoBottomRadius),
              })
              .accessibilityText($r('app.string.chat_media_loading'))
          }
        }
          .width('100%')
          .alignItems(this.photoFillWidth ? HorizontalAlign.Start : HorizontalAlign.End)
      } else if (this.picture || this.svgSource) {
        Image(this.picture ? this.picture : this.svgSource).width(this.readingImage ? this.readingWidth : this.draftPreview ? 120 : '100%')
          .constraintSize({ maxWidth: '100%' })
          .height(this.readingImage ? this.readingWidth / Math.max(0.01, this.pictureRatio) : this.noteInlineImage ? Math.max(220, Math.min(420, 320 / Math.max(0.2, this.pictureRatio))) : this.draftPreview ? 100 : 200)
          .objectFit(this.noteInlineImage ? ImageFit.Cover : ImageFit.Contain).borderRadius(this.colors.corner(12))
          .id('chat-image-' + this.file.id).accessibilityText(this.file.name).onClick((): void => { this.openPreview(); })
      } else if (this.readingImage && this.error) {
        Column({ space: 8 }) {
          Text(this.file.name).fontSize(13).fontColor(this.mediaSecondaryColor).maxLines(2)
          Button($r('app.string.retry')).height(44).onClick((): void => { this.load(); })
        }.width(320).constraintSize({ maxWidth: '100%' }).height(180).padding(12)
          .alignItems(HorizontalAlign.Start).backgroundColor(this.colors.grouped).borderRadius(this.colors.corner(10))
      } else if (this.file.mimeType.startsWith('image/') && !this.error) {
        Column() {}
          .width(this.readingImage ? (this.hasPictureMetrics ? this.readingWidth : 320) : '100%')
          .constraintSize({ maxWidth: '100%' })
          .height(this.readingImage
            ? computeReadingImageHeight(this.readingAvailableWidth, this.pictureWidth, this.pictureRatio, this.hasPictureMetrics)
            : this.noteInlineImage
              ? computeNoteInlineImageHeight(this.pictureRatio, this.hasPictureMetrics)
              : 160)
          .borderRadius(this.colors.corner(10)).backgroundColor(this.colors.grouped)
          .accessibilityText($r('app.string.chat_media_loading'))
      }
      if (!this.inlineVoice && !this.compact && !this.noteInlineImage && !this.readingImage && !this.photoBubbleMode) {
        Row({ space: 8 }) {
          Text(this.file.name || this.file.type).fontSize(13).fontColor(this.mediaSecondaryColor).layoutWeight(1).maxLines(2)
          if (this.previewable()) {
            Button($r('app.string.chat_preview')).height(44).fontSize(12).fontColor(this.conversationCard ? this.colors.chat.action : this.colors.accent).backgroundColor(Color.Transparent)
              .id('chat-preview-' + this.file.id).enabled(!this.busy && !!(this.file.uri || this.file.workspaceRelativePath)).onClick((): void => { this.openPreview(); })
          }
          if (!this.draftPreview) {
            if (this.shareable()) {
              Button($r('app.string.chat_share')).height(44).fontSize(12).backgroundColor(Color.Transparent).fontColor(this.mediaSecondaryColor)
                .enabled(!this.busy).onClick((): void => { this.share(); })
            }
            Button($r('app.string.download')).height(44).fontSize(12).backgroundColor(Color.Transparent).fontColor(this.mediaSecondaryColor)
              .enabled(!this.busy && !!(this.file.uri || this.file.workspaceRelativePath)).onClick((): void => { this.save(); })
          }
        }.width('100%')
        if (this.error) {
          Text(this.error === 'INVALID_MEDIA_OR_TOO_LARGE' ? $r('app.string.chat_media_too_large') : $r('app.string.chat_media_failed')).fontSize(12).fontColor(this.colors.danger)
          Button($r('app.string.refresh')).backgroundColor(this.colors.grouped).fontColor(this.mediaSecondaryColor).onClick((): void => {
            if (this.failedAction === 'save') this.save(); else if (this.failedAction === 'share') this.share();
            else if (this.failedAction === 'open') this.openWithSystem(); else this.openPreview();
          })
        }
      }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(this.conversationCard && !this.compact ? 16 : 0)
      .borderRadius(this.conversationCard && !this.compact ? 18 : 0)
      .backgroundColor(this.conversationCard && !this.compact ? this.colors.chat.card : Color.Transparent).onAreaChange((_old: Area, area: Area): void => {
      if (this.readingImage || this.photoBubbleMode) {
        const measured = Number(area.width);
        if (measured > 0) this.readingAvailableWidth = Math.max(1, Math.min(320, measured));
      }
    }).onVisibleAreaChange([0.1], (visible: boolean): void => {
      if (!visible || this.previewOnly || this.inlinePreview || this.inlineVoice || this.attempted ||
        (this.resultCapsule && !this.showLibraryActions)) return;
      if (this.compact && this.previewKind() === 'html') this.prefetchHtml();
      else if (!this.compact || this.compactThumbnail) this.load();
    })
      .bindSheet($$this.expanded, this.preview, xopcSheetOptions('immersive', {
        height: '95%',
        dragBar: true,
        onWillDismiss: (action: DismissSheetAction): void => { this.dismissPreview(action); },
        onDisappear: (): void => {
          try { this.webController.stop(); } catch (_) {}
          if (this.busy) { this.generation++; this.busy = false; }
          this.htmlLoading = false; this.htmlError = false; this.htmlDataLoaded = false; this.clearPlayback();
          this.restoreOriginalFile();
          if (!this.resultCapsule || !this.showLibraryActions) this.document.reset();
          this.onPreviewClosed();
        },
      }))
  }
  private previewActions(): MenuElement[] {
    const actions: MenuElement[] = [];
    if (this.document.canEdit()) {
      actions.push({ value: $r('app.string.edit'), enabled: !this.busy && !this.document.busy,
        action: (): void => { this.document.beginEdit(); } });
    }
    if (this.shareable()) {
      actions.push({ value: $r('app.string.chat_share'), enabled: !this.busy, action: (): void => { this.share(); } });
    }
    actions.push({ value: $r('app.string.download'), enabled: !this.busy && this.transferable(),
      action: (): void => { this.save(); } });
    return actions;
  }

  @Builder
  preview() {
    Column({ space: 12 }) {
      if (!this.inlinePreview) {
        XopcPreviewHeader({ title: this.activeFile().name, closeId: 'chat-media-close',
          actions: this.document.editing ? [] : this.previewActions(),
          onClose: (): void => { if (!this.document.busy) this.closePreview(); } })
        if (this.document.editing) {
          Row() {
            Button($r('app.string.cancel')).height(44).backgroundColor(Color.Transparent).fontColor(this.colors.secondary)
              .enabled(!this.document.busy).onClick((): void => { this.cancelEditing(); })
            Button($r('app.string.save')).id('file-preview-save').height(44).backgroundColor(Color.Transparent).fontColor(this.colors.accent)
              .enabled(!this.document.busy && this.document.dirty()).onClick((): void => { this.saveEditing(); })
          }.width('100%').justifyContent(FlexAlign.End)
        }
      }
      if (this.error || this.audioPlayer.error) {
        Text($r('app.string.chat_media_failed')).fontSize(13).fontColor(this.colors.danger)
        if (!this.document.editing) {
          Button($r('app.string.refresh')).height(44).enabled(!this.busy)
            .backgroundColor(this.colors.input).fontColor(this.colors.foreground).onClick((): void => { this.openPreview(); })
        }
      }
      if (this.document.error) { Text(userErrorMessage(this.document.error, 'media')).fontSize(13)
        .fontColor(this.colors.danger).padding({ left: 16, right: 16 }) }
      if (this.document.busy) { LoadingProgress().width(24).height(24).color(this.colors.secondary) }
      if (this.document.editing) {
        TextArea({ text: this.document.content }).id('file-preview-editor').width('100%').layoutWeight(1)
          .fontFamily('monospace').fontSize(14).fontColor(this.colors.foreground).backgroundColor(this.colors.panel)
          .padding(16).enabled(!this.document.busy)
          .onChange((content: string): void => { this.document.content = content; })
      } else if (this.busy && this.previewKind() !== 'html' && !this.picture && !this.svgSource) {
        Column() {}.width('100%').layoutWeight(1).borderRadius(this.colors.corner(12)).backgroundColor(this.colors.grouped)
      } else if (this.previewKind() === 'image') {
        Column() {
          XopcChatImagePager({ files: this.imageGallery.length ? this.imageGallery : [this.file],
            conversationId: this.conversationId, selectedIndex: Math.max(0, this.galleryIndex()), requestedZoom: this.zoom,
            onSelect: (index: number): void => { this.selectGallery(index); },
            onZoom: (zoom: number): void => { this.zoom = zoom; },
            onDismiss: (): void => { this.closePreview(); } })
        }.width('100%').layoutWeight(1)
        if (this.canNavigateGallery() && this.zoom <= 1.01) {
          Scroll() {
            Row({ space: 8 }) {
              ForEach(this.imageGallery, (thumbFile: XopcHistoryMedia, thumbIdx: number) => {
                Column() {
                  Column() {
                    XopcChatImageThumbnail({
                      file: thumbFile,
                      conversationId: this.conversationId,
                      maxPixelSize: 160,
                    }).hitTestBehavior(HitTestMode.None)
                  }.width('100%').height('100%').borderRadius(this.colors.corner(8)).clip(true)
                }
                .id('chat-media-thumb-' + thumbIdx.toString())
                .width(44).height(44)
                .padding(thumbIdx === this.galleryIndex() ? 2 : 0)
                .backgroundColor(thumbIdx === this.galleryIndex() ? this.colors.chat.action : Color.Transparent)
                .borderRadius(this.colors.corner(10))
                .clip(true)
                .onClick((): void => { this.selectGallery(thumbIdx); })
              }, (thumbFile: XopcHistoryMedia, thumbIdx: number): string => (thumbFile.id || thumbFile.uri) + '#' + thumbIdx.toString())
            }.padding({ left: 16, right: 16 })
          }.id('chat-media-thumbnail-strip').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
            .width('100%').height(48)
        }
        Row({ space: 8 }) {
          if (this.canNavigateGallery()) {
            Button() { SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(20).fontColor([this.colors.secondary]) }
              .id('chat-media-previous-image').width(44).height(44).padding(0).backgroundColor(this.colors.grouped)
              .enabled(this.galleryIndex() > 0 && !this.busy).accessibilityText($r('app.string.chat_previous_image'))
              .onClick((): void => { this.navigateGallery(-1); })
            Text((this.galleryIndex() + 1).toString() + ' / ' + this.imageGallery.length.toString())
              .fontSize(13).fontColor(this.colors.secondary).fontFeature('"tnum" 1')
              .constraintSize({ minWidth: 52 }).textAlign(TextAlign.Center)
            Button() { SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(20).fontColor([this.colors.secondary]) }
              .id('chat-media-next-image').width(44).height(44).padding(0).backgroundColor(this.colors.grouped)
              .enabled(this.galleryIndex() >= 0 && this.galleryIndex() < this.imageGallery.length - 1 && !this.busy)
              .accessibilityText($r('app.string.chat_next_image')).onClick((): void => { this.navigateGallery(1); })
          }
          Button('−').width(44).height(44).backgroundColor(this.colors.grouped).fontColor(this.colors.secondary).onClick((): void => { this.changeZoom(Math.max(1, this.zoom - 0.5)); })
          Button('+').width(44).height(44).backgroundColor(this.colors.grouped).fontColor(this.colors.secondary).onClick((): void => { this.changeZoom(Math.min(3, this.zoom + 0.5)); })
        }
      } else if (this.playbackPath && this.previewKind() === 'audio' && !this.error && !this.audioPlayer.error) {
        Row({ space: 12 }) {
          Button(this.audioPlayer.state === 'playing' ? $r('app.string.pause') : $r('app.string.chat_media_play'))
            .id(this.audioPlayer.state === 'playing' ? 'chat-media-pause' : 'chat-media-play').height(44)
            .backgroundColor(this.colors.grouped).fontColor(this.colors.secondary)
            .enabled(['prepared', 'playing', 'paused', 'completed'].includes(this.audioPlayer.state))
            .onClick((): void => { this.audioPlayer.toggle(); })
          Text(this.timeLabel(this.audioPlayer.position)).id('chat-media-position').fontSize(14).fontColor(this.colors.secondary)
          if (this.audioPlayer.duration > 0) {
            Text('/ ' + this.timeLabel(this.audioPlayer.duration)).id('chat-media-duration').fontSize(14).fontColor(this.colors.secondary)
          }
        }.width('100%')
        if (this.audioPlayer.duration > 0) this.audioProgress()
      } else if (this.playbackPath && !this.error) {
        Stack({ alignContent: Alignment.Center }) {
          XopcPreviewVideo({ source: this.playbackPath, controller: this.controller,
            onError: (): void => { this.error = 'MEDIA_PLAYBACK_FAILED'; } })
        }.width('100%').layoutWeight(1)
      } else if (this.previewKind() === 'markdown') {
        Scroll() { XopcMarkdownView({ content: this.previewText, conversationId: this.conversationId }) }
          .id('chat-media-markdown-scroll').layoutWeight(1).width('100%').align(Alignment.TopStart)
      } else if (this.previewKind() === 'html') {
        Stack({ alignContent: Alignment.Center }) {
          if (this.previewText) {
            Web({ src: 'about:blank', controller: this.webController }).width('100%').height('100%')
              .javaScriptAccess(true).domStorageAccess(false).fileAccess(false).imageAccess(true).mixedMode(MixedMode.None)
              .horizontalScrollBarAccess(false).verticalScrollBarAccess(false)
              .onPageEnd((event: OnPageEndEvent): void => {
                if (!this.htmlDataLoaded && event.url === 'about:blank') { this.loadHtmlData(); return; }
                // The bootstrap page must not become a Back destination for a file preview.
                if (this.htmlDataLoaded && event.url !== 'about:blank') {
                  try { this.webController.clearHistory(); } catch (_) {}
                }
                this.htmlLoading = false;
              })
              .onErrorReceive((event: OnErrorReceiveEvent): void => {
                if (event.request.isMainFrame()) { this.htmlLoading = false; this.htmlError = true; }
              })
              .onLoadIntercept((event: OnLoadInterceptEvent): boolean => {
                const url = event.data.getRequestUrl();
                if (event.data.isMainFrame() && this.allowInitialHtmlNavigation && url.startsWith('data:text/')) {
                  this.allowInitialHtmlNavigation = false;
                  return false;
                }
                if (url.startsWith('#') || url.startsWith('about:blank#') || (url.startsWith('data:text/html') && url.includes('#'))) {
                  return false;
                }
                return event.data.isMainFrame() && !!url && url !== 'about:blank';
              })
          }
          if (this.htmlLoading) { LoadingProgress().width(24).height(24).color(this.colors.secondary) }
          if ((!this.previewText && !this.htmlLoading) || this.htmlError) {
            Column({ space: 12 }) {
              Text(this.activeFile().name || this.activeFile().type).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                .maxLines(2).textAlign(TextAlign.Center)
              Text($r('app.string.chat_html_unavailable')).fontSize(14).fontColor(this.colors.secondary).textAlign(TextAlign.Center)
              Button($r('app.string.chat_open_with_app')).height(44).backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                .width('100%').enabled(!this.busy && this.transferable()).onClick((): void => { this.openWithSystem(); })
              Button($r('app.string.download')).height(44).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
                .width('100%').enabled(!this.busy && this.transferable()).onClick((): void => { this.save(); })
            }.width(300).padding(20).borderRadius(this.colors.corner(12)).backgroundColor(this.colors.grouped)
          }
        }.layoutWeight(1).width('100%')
      } else if (this.previewKind() === 'binary') {
        Column({ space: 12 }) {
          Column({ space: 8 }) {
            SymbolGlyph(this.mediaSymbol()).fontSize(36).fontColor([this.colors.secondary])
            Text(this.activeFile().name || this.activeFile().type).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              .maxLines(2).textAlign(TextAlign.Center).width('100%')
            Text(this.fileDetailsLabel()).fontSize(12).fontColor(this.colors.secondary).maxLines(1)
            Text(this.previewText ? $r('app.string.chat_preview_unsupported_text') : $r('app.string.chat_preview_unsupported'))
              .fontSize(13).lineHeight(19).textAlign(TextAlign.Center).fontColor(this.colors.secondary).width('100%')
            Row({ space: 8 }) {
              Button($r('app.string.chat_open_with_app')).height(44).layoutWeight(1).backgroundColor(this.colors.accent)
                .fontColor(this.colors.onAccent).enabled(!this.busy && this.transferable()).onClick((): void => { this.openWithSystem(); })
              Button($r('app.string.download')).height(44).layoutWeight(1).backgroundColor(this.colors.grouped)
                .fontColor(this.colors.foreground).enabled(!this.busy && this.transferable()).onClick((): void => { this.save(); })
            }.width('100%')
          }.width('100%').padding(16).borderRadius(this.colors.corner(12)).backgroundColor(this.colors.input)
          if (this.previewText) {
            Scroll() { Text(this.previewText).id('chat-media-extracted-text').fontSize(14).fontFamily('monospace')
              .fontColor(this.colors.foreground).copyOption(CopyOptions.InApp).width('100%').textAlign(TextAlign.Start) }
              .layoutWeight(1).width('100%').align(Alignment.TopStart)
          }
        }.layoutWeight(1).width('100%')
      } else {
        Scroll() { Text(this.previewText).id('chat-media-text').fontSize(14).fontFamily('monospace')
          .fontColor(this.colors.foreground).copyOption(CopyOptions.InApp).width('100%').textAlign(TextAlign.Start) }
          .id('chat-media-text-scroll').layoutWeight(1).width('100%').align(Alignment.TopStart)
      }
    }.id('chat-media-preview').width('100%').height('100%')
      .padding(this.previewKind() === 'html' ? { top: 16 } : 16)
  }
}
