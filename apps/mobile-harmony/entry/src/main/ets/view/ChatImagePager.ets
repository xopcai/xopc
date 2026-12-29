import { image } from '@kit.ImageKit';
import { XopcHistoryMedia } from '../model/chat';
import { readChatMedia } from '../service/chatMedia';
import { decodeSvgImageSource } from '../service/svgImageLoader';
import { imageZoomOffset, boundedImageOffset } from '../common/chatImageViewport';
import { xopcComposerSpring, xopcWithMotion } from '../common/motionTokens';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';

@ComponentV2
export struct XopcChatImageThumbnail {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param file: XopcHistoryMedia = { id: '', name: '', type: '', mimeType: '', size: 0, uri: '' };
  @Param conversationId: string = '';
  @Param maxPixelSize: number = 240;
  @Local picture?: image.PixelMap;
  @Local svgSource: string = '';
  private generation: number = 0;
  private loading: boolean = false;

  aboutToAppear(): void { void this.load(); }
  aboutToDisappear(): void { this.release(); }

  @Monitor('file', 'conversationId')
  onSourceChange(): void {
    this.release();
    void this.load();
  }

  private release(): void {
    this.generation++;
    this.picture?.release();
    this.picture = undefined;
    this.svgSource = '';
    this.loading = false;
  }

  private async load(): Promise<void> {
    if (this.picture || this.svgSource || this.loading || !this.file.uri) return;
    const context = this.getUIContext().getHostContext();
    if (!context) return;
    const generation = ++this.generation;
    this.loading = true;
    try {
      const bytes = await readChatMedia(this.file, this.conversationId, context);
      if (generation !== this.generation) return;
      const svg = decodeSvgImageSource(bytes);
      if (svg) {
        this.svgSource = svg.dataUri;
        return;
      }
      const source = image.createImageSource(bytes);
      try {
        const info = await source.getImageInfo();
        const maxDim = Math.max(1, info.size.width, info.size.height);
        const ratio = Math.min(1, this.maxPixelSize / maxDim);
        const picture = await source.createPixelMap({
          desiredSize: {
            width: Math.max(1, Math.round(info.size.width * ratio)),
            height: Math.max(1, Math.round(info.size.height * ratio)),
          },
        });
        if (generation !== this.generation) {
          await picture.release();
          return;
        }
        this.picture = picture;
      } finally {
        await source.release();
      }
    } catch (_err) {
      // Fall back silently to placeholder tile.
    } finally {
      if (generation === this.generation) this.loading = false;
    }
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.picture || this.svgSource) {
        Image(this.picture ? this.picture : this.svgSource).width('100%').height('100%').objectFit(ImageFit.Cover)
      } else {
        SymbolGlyph($r('sys.symbol.picture')).fontSize(18).fontColor([this.colors.secondary])
      }
    }.width('100%').height('100%').backgroundColor(this.colors.grouped)
  }
}

@ComponentV2
export struct XopcChatImagePager {
  @Param files: XopcHistoryMedia[] = [];
  @Param conversationId: string = '';
  @Param selectedIndex: number = 0;
  @Param requestedZoom: number = 1;
  @Event onSelect: (index: number) => void = (_index: number): void => {};
  @Event onZoom: (zoom: number) => void = (_zoom: number): void => {};
  @Event onDismiss: () => void = (): void => {};
  @Local dismissDragging: boolean = false;
  build() {
    Swiper() {
      ForEach(this.files, (file: XopcHistoryMedia, index: number) => {
        XopcChatImagePage({ file, conversationId: this.conversationId, active: index === this.selectedIndex,
          prefetch: Math.abs(index - this.selectedIndex) <= 1, requestedZoom: this.requestedZoom,
          onZoom: (zoom: number): void => { if (index === this.selectedIndex) this.onZoom(zoom); },
          onDismissDraggingChange: (dragging: boolean): void => {
            if (index === this.selectedIndex) this.dismissDragging = dragging;
          },
          onDismiss: (): void => { this.dismissDragging = false; this.onDismiss(); } })
      }, (file: XopcHistoryMedia): string => file.id || file.uri)
    }.id('chat-image-pager').index(this.selectedIndex).loop(false).indicator(false).cachedCount(1)
      .disableSwipe(this.requestedZoom > 1.01 || this.dismissDragging).duration(250).width('100%').height('100%')
      .onChange((index: number): void => { this.dismissDragging = false; this.onSelect(index); })
  }
}

@ComponentV2
struct XopcChatImagePage {
  @Local layout: XopcLayoutState = layoutState;
  @Param file: XopcHistoryMedia = { id: '', name: '', type: '', mimeType: '', size: 0, uri: '' };
  @Param conversationId: string = '';
  @Param active: boolean = false;
  @Param prefetch: boolean = false;
  @Param requestedZoom: number = 1;
  @Event onZoom: (zoom: number) => void = (_zoom: number): void => {};
  @Event onDismissDraggingChange: (dragging: boolean) => void = (_dragging: boolean): void => {};
  @Event onDismiss: () => void = (): void => {};
  @Local picture?: image.PixelMap;
  @Local svgSource: string = '';
  @Local failed: boolean = false;
  @Local pictureRatio: number = 1;
  @Local zoom: number = 1;
  @Local imageOffsetX: number = 0;
  @Local imageOffsetY: number = 0;
  @Local dismissOffsetY: number = 0;
  @Local viewportWidth: number = 1;
  @Local viewportHeight: number = 1;
  private generation: number = 0;
  private loading: boolean = false;
  private pinchZoom: number = 1;
  private startOffsetX: number = 0;
  private startOffsetY: number = 0;
  private pinchX: number = 0;
  private pinchY: number = 0;
  private verticalDismissLocked: boolean = false;
  private horizontalSwipeRejected: boolean = false;
  aboutToAppear(): void { if (this.prefetch) this.load(); }
  aboutToDisappear(): void { this.release(); }
  @Monitor('prefetch')
  onPrefetch(): void { if (this.prefetch) this.load(); else this.release(); }
  @Monitor('active')
  onActive(): void {
    this.zoom = 1; this.imageOffsetX = 0; this.imageOffsetY = 0;
    this.dismissOffsetY = 0; this.verticalDismissLocked = false; this.horizontalSwipeRejected = false;
    this.onDismissDraggingChange(false);
  }
  @Monitor('requestedZoom')
  onZoomRequest(): void {
    if (!this.active || this.zoom === this.requestedZoom) return;
    const ratio = this.requestedZoom / this.zoom;
    this.imageOffsetX *= ratio; this.imageOffsetY *= ratio; this.zoom = this.requestedZoom;
    this.clampImageOffset();
  }
  private release(): void { this.generation++; this.picture?.release(); this.picture = undefined; this.svgSource = ''; this.loading = false; }
  private async load(): Promise<void> {
    if (this.picture || this.svgSource || this.loading) return;
    const context = this.getUIContext().getHostContext(); if (!context) return;
    const generation = ++this.generation; this.loading = true; this.failed = false;
    try {
      const bytes = await readChatMedia(this.file, this.conversationId, context);
      if (generation !== this.generation) return;
      const svg = decodeSvgImageSource(bytes);
      if (svg) {
        this.pictureRatio = svg.ratio;
        this.svgSource = svg.dataUri;
        return;
      }
      const source = image.createImageSource(bytes);
      try {
        const info = await source.getImageInfo();
        const ratio = Math.min(1, 4096 / Math.max(info.size.width, info.size.height),
          Math.sqrt(4 * 1024 * 1024 / (info.size.width * info.size.height)));
        const picture = await source.createPixelMap({ desiredSize: {
          width: Math.max(1, Math.round(info.size.width * ratio)), height: Math.max(1, Math.round(info.size.height * ratio)) } });
        if (generation !== this.generation) { await picture.release(); return; }
        this.pictureRatio = info.size.width / info.size.height; this.picture = picture;
      } finally { await source.release(); }
    } catch (_) { if (generation === this.generation) this.failed = true; }
    finally { if (generation === this.generation) this.loading = false; }
  }
  private clampImageOffset(): void {
    const fittedWidth = Math.min(this.viewportWidth, this.viewportHeight * this.pictureRatio);
    this.imageOffsetX = boundedImageOffset(this.imageOffsetX, fittedWidth, this.viewportWidth, this.zoom);
    this.imageOffsetY = boundedImageOffset(this.imageOffsetY, fittedWidth / this.pictureRatio, this.viewportHeight, this.zoom);
  }
  private resetDismissDrag(): void {
    this.verticalDismissLocked = false;
    this.horizontalSwipeRejected = false;
    this.onDismissDraggingChange(false);
    if (this.dismissOffsetY > 0) {
      xopcWithMotion(this.getUIContext(), 200, xopcComposerSpring(), (): void => {
        this.dismissOffsetY = 0;
      }, undefined, this.layout.reduceMotion);
    }
  }
  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.picture || this.svgSource) {
        Image(this.picture ? this.picture : this.svgSource).id('chat-gallery-image-' + this.file.id).width('100%').height('100%').objectFit(ImageFit.Contain)
          .scale({
            x: this.zoom * Math.max(0.88, 1 - this.dismissOffsetY / 1200),
            y: this.zoom * Math.max(0.88, 1 - this.dismissOffsetY / 1200),
          })
          .translate({ x: this.imageOffsetX, y: this.imageOffsetY + this.dismissOffsetY })
          .opacity(Math.max(0.45, 1 - this.dismissOffsetY / 420))
      } else if (this.failed) {
        Button($r('app.string.refresh')).onClick((): void => { this.load(); })
      } else { LoadingProgress().width(28).height(28).color(appThemeColors.secondary) }
    }.width('100%').height('100%').clip(true)
      .onAreaChange((_old: Area, area: Area): void => {
        this.viewportWidth = Number(area.width); this.viewportHeight = Number(area.height); this.clampImageOffset();
      })
      .gesture(GestureGroup(GestureMode.Exclusive,
        PinchGesture({ fingers: 2 }).onActionStart((event: GestureEvent): void => {
          this.resetDismissDrag();
          this.pinchZoom = this.zoom; this.startOffsetX = this.imageOffsetX; this.startOffsetY = this.imageOffsetY;
          this.pinchX = event.pinchCenterX - this.viewportWidth / 2; this.pinchY = event.pinchCenterY - this.viewportHeight / 2;
        }).onActionUpdate((event: GestureEvent): void => {
          this.zoom = Math.max(1, Math.min(3, this.pinchZoom * event.scale));
          this.imageOffsetX = imageZoomOffset(this.pinchX, this.startOffsetX, this.pinchZoom, this.zoom)
            + event.pinchCenterX - this.viewportWidth / 2 - this.pinchX;
          this.imageOffsetY = imageZoomOffset(this.pinchY, this.startOffsetY, this.pinchZoom, this.zoom)
            + event.pinchCenterY - this.viewportHeight / 2 - this.pinchY;
          this.clampImageOffset(); this.onZoom(this.zoom);
        }),
        TapGesture({ count: 2 }).onAction((event: GestureEvent): void => {
          const finger = event.fingerList[0];
          const nextZoom = this.zoom > 1 ? 1 : 2;
          let nextX = 0;
          let nextY = 0;
          if (nextZoom > 1 && finger) {
            nextX = this.viewportWidth / 2 - finger.localX;
            nextY = this.viewportHeight / 2 - finger.localY;
          }
          xopcWithMotion(this.getUIContext(), 220, xopcComposerSpring(), (): void => {
            this.zoom = nextZoom;
            this.imageOffsetX = nextX;
            this.imageOffsetY = nextY;
            this.clampImageOffset();
          }, undefined, this.layout.reduceMotion);
          this.onZoom(nextZoom);
        })))
      .parallelGesture(PanGesture({ fingers: 1, direction: PanDirection.All, distance: 10 })
        .onActionStart((): void => {
          this.startOffsetX = this.imageOffsetX; this.startOffsetY = this.imageOffsetY;
          this.verticalDismissLocked = false; this.horizontalSwipeRejected = false;
        })
        .onActionUpdate((event: GestureEvent): void => {
          if (this.zoom > 1.01) {
            this.imageOffsetX = this.startOffsetX + event.offsetX; this.imageOffsetY = this.startOffsetY + event.offsetY;
            this.clampImageOffset();
          } else if (!this.horizontalSwipeRejected) {
            if (!this.verticalDismissLocked) {
              if (event.offsetY > 0 && event.offsetY > Math.abs(event.offsetX) * 1.35) {
                this.verticalDismissLocked = true;
                this.onDismissDraggingChange(true);
              } else if (Math.abs(event.offsetX) > 10 || event.offsetY < -6) {
                this.horizontalSwipeRejected = true;
                return;
              } else {
                return;
              }
            }
            this.dismissOffsetY = Math.max(0, event.offsetY);
          }
        })
        .onActionEnd((): void => {
          if (this.verticalDismissLocked && this.dismissOffsetY > 110) {
            this.verticalDismissLocked = false;
            this.horizontalSwipeRejected = false;
            this.dismissOffsetY = 0;
            this.onDismissDraggingChange(false);
            this.onDismiss();
          } else {
            this.resetDismissDrag();
          }
        })
        .onActionCancel((): void => {
          this.resetDismissDrag();
        }))
  }
}
