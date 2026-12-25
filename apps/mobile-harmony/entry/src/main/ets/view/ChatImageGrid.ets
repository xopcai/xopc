import {
  chatImageStackLayer,
  computeChatImageStackCardSize,
  visibleChatImageStackIndices,
  wrapChatImageStackIndex,
  XopcChatImageSize,
  XopcChatImageStackLayer,
} from '../common/chatImageViewport';
import { xopcHaptic } from '../common/haptics';
import { XOPC_MOTION_STANDARD_MS, xopcComposerSpring, xopcWithMotion } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcHistoryMedia } from '../model/chat';
import { XopcChatMediaView } from './ChatMediaView';

interface XopcStackVisibleEntry {
  offset: number;
  itemIndex: number;
  file: XopcHistoryMedia;
}

@ComponentV2
export struct XopcChatImageGrid {
  @Param files: XopcHistoryMedia[] = [];
  @Param gallery: XopcHistoryMedia[] = [];
  @Param conversationId: string = '';
  @Param userPhotoMode: boolean = false;
  @Param fillWidth: boolean = true;
  @Param topRadius: number = 12;
  @Param bottomRadius: number = 12;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local gridWidth: number = 274;
  @Local activeIndex: number = 0;
  @Local dragOffsetX: number = 0;

  @Computed get imageGallery(): XopcHistoryMedia[] {
    return this.gallery.length ? this.gallery : this.files;
  }

  @Computed get safeActiveIndex(): number {
    return wrapChatImageStackIndex(this.activeIndex, this.files.length);
  }

  @Computed get cardSize(): XopcChatImageSize {
    return computeChatImageStackCardSize(this.gridWidth, this.userPhotoMode);
  }

  @Computed get visibleEntries(): XopcStackVisibleEntry[] {
    const indices = visibleChatImageStackIndices(this.safeActiveIndex, this.files.length);
    const entries: XopcStackVisibleEntry[] = [];
    for (let i = indices.length - 1; i >= 0; i--) {
      const itemIndex = indices[i];
      entries.push({
        offset: i,
        itemIndex,
        file: this.files[itemIndex],
      });
    }
    return entries;
  }

  private step(direction: number): void {
    if (this.files.length < 2) return;
    xopcHaptic('selection');
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, xopcComposerSpring(), (): void => {
      this.activeIndex = wrapChatImageStackIndex(this.safeActiveIndex + direction, this.files.length);
      this.dragOffsetX = 0;
    });
  }

  @Builder
  collageTile(file: XopcHistoryMedia, width: number, height: number, overflow: number) {
    Column() {
      XopcChatMediaView({
        file,
        conversationId: this.conversationId,
        compact: true,
        embedded: true,
        compactThumbnail: true, compactMetadata: false,
        compactDisclosure: false,
        sharpCorners: true,
        collageOverflowCount: overflow,
        compactThumbnailWidth: width,
        compactThumbnailHeight: height,
        imageGallery: this.imageGallery,
      })
    }
      .width(width)
      .height(height)
      .clip(true)
  }

  @Builder
  stackCard(entry: XopcStackVisibleEntry, layer: XopcChatImageStackLayer) {
    Column() {
      Column() {
        Column() {
          this.collageTile(entry.file, this.cardSize.width - 6, this.cardSize.height - 6, 0)
        }
          .width('100%')
          .height('100%')
          .borderRadius(this.colors.corner(13))
          .clip(true)
      }
        .width('100%')
        .height('100%')
        .padding(2)
        .borderRadius(this.colors.corner(15))
        .backgroundColor(this.colors.panel)
    }
      .width(this.cardSize.width)
      .height(this.cardSize.height)
      .padding(1)
      .borderRadius(this.colors.corner(16))
      .clip(true)
      .backgroundColor(this.colors.border)
      .scale({ x: layer.scale, y: layer.scale })
      .rotate({
        angle: layer.rotate + (entry.offset === 0 ? this.dragOffsetX / 26 : 0),
        centerX: '50%',
        centerY: '80%',
      })
      .translate({
        x: layer.offsetX + (entry.offset === 0 ? this.dragOffsetX : 0),
        y: layer.offsetY,
      })
      .opacity(layer.opacity)
      .zIndex(layer.zIndex)
      .hitTestBehavior(entry.offset === 0 ? HitTestMode.Default : HitTestMode.Block)
      .onClick((): void => {
        if (entry.offset > 0) this.step(1);
      })
      .parallelGesture(
        PanGesture({ direction: PanDirection.Horizontal, distance: 12 })
          .onActionUpdate((event: GestureEvent): void => {
            if (entry.offset === 0 && this.files.length > 1) {
              this.dragOffsetX = event.offsetX;
            }
          })
          .onActionEnd((event: GestureEvent): void => {
            if (entry.offset !== 0 || this.files.length < 2) return;
            if (event.offsetX <= -48 || event.velocityX <= -360) {
              this.step(1);
            } else if (event.offsetX >= 48 || event.velocityX >= 360) {
              this.step(-1);
            } else {
              xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, xopcComposerSpring(), (): void => {
                this.dragOffsetX = 0;
              });
            }
          }),
      )
  }

  build() {
    if (this.files.length === 1) {
      if (this.userPhotoMode) {
        XopcChatMediaView({
          file: this.files[0],
          conversationId: this.conversationId,
          photoBubbleMode: true,
          photoFillWidth: this.fillWidth,
          photoTopRadius: this.topRadius,
          photoBottomRadius: this.bottomRadius,
          imageGallery: this.imageGallery,
        })
      } else {
        XopcChatMediaView({
          file: this.files[0],
          conversationId: this.conversationId,
          readingImage: true,
          imageGallery: this.imageGallery,
        })
      }
    } else if (this.files.length > 1) {
      Column({ space: 6 }) {
        Stack({ alignContent: Alignment.Center }) {
          Stack({ alignContent: Alignment.TopStart }) {
            ForEach(this.visibleEntries, (entry: XopcStackVisibleEntry) => {
              this.stackCard(entry, chatImageStackLayer(entry.offset, this.userPhotoMode))
            }, (entry: XopcStackVisibleEntry): string => (entry.file.id || entry.file.uri) + '#' + entry.itemIndex.toString())
          }
            .width(this.cardSize.width)
            .height(this.cardSize.height)
            .margin({
              left: this.userPhotoMode ? 10 : 12,
              right: this.userPhotoMode ? 34 : 40,
              top: 4,
              bottom: 14,
            })

          Row() {
            Button() {
              SymbolGlyph($r('sys.symbol.chevron_left'))
                .fontSize(15)
                .fontColor([this.colors.foreground])
            }
              .id('chat-image-stack-previous')
              .type(ButtonType.Circle)
              .width(30)
              .height(30)
              .backgroundColor(this.colors.panel)
              .opacity(this.safeActiveIndex > 0 ? 1 : 0.72)
              .accessibilityText($r('app.string.chat_previous_image'))
              .onClick((): void => { this.step(-1); })

            Blank()

            Button() {
              SymbolGlyph($r('sys.symbol.chevron_right'))
                .fontSize(15)
                .fontColor([this.colors.foreground])
            }
              .id('chat-image-stack-next')
              .type(ButtonType.Circle)
              .width(30)
              .height(30)
              .backgroundColor(this.colors.panel)
              .accessibilityText($r('app.string.chat_next_image'))
              .onClick((): void => { this.step(1); })
          }
            .width(this.cardSize.width + (this.userPhotoMode ? 44 : 52))
            .zIndex(40)
        }
          .width(this.cardSize.width + (this.userPhotoMode ? 44 : 52))

        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.picture'))
            .fontSize(13)
            .fontColor([this.colors.secondary])
          Text($r('app.string.chat_image_stack_count', this.files.length))
            .fontSize(12)
            .fontColor(this.colors.secondary)
          Text('· ' + (this.safeActiveIndex + 1).toString() + '/' + this.files.length.toString())
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .opacity(0.75)
            .fontFeature('"tnum" 1')
        }
          .padding({ left: this.userPhotoMode ? 10 : 12 })
      }
        .id('chat-image-grid')
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .onAreaChange((_old: Area, area: Area): void => {
          const measured = Number(area.width);
          if (measured > 0) this.gridWidth = measured;
        })
    }
  }
}
