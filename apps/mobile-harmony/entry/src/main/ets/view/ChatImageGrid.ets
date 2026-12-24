import {
  CHAT_IMAGE_COLLAGE_GAP_VP,
  CHAT_IMAGE_MAX_VISIBLE,
  chatCollageOverflowCount,
  computeChatCollagePlan,
  XopcChatCollagePlan,
  XopcChatCollageRow,
} from '../common/chatImageViewport';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcHistoryMedia } from '../model/chat';
import { XopcChatMediaView } from './ChatMediaView';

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

  @Computed get visibleFiles(): XopcHistoryMedia[] {
    return this.files.slice(0, CHAT_IMAGE_MAX_VISIBLE);
  }

  @Computed get overflowCount(): number {
    return chatCollageOverflowCount(this.files.length);
  }

  @Computed get plan(): XopcChatCollagePlan {
    return computeChatCollagePlan(this.files.length, this.gridWidth, CHAT_IMAGE_COLLAGE_GAP_VP);
  }

  @Computed get imageGallery(): XopcHistoryMedia[] {
    return this.gallery.length ? this.gallery : this.files;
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
      Column({ space: CHAT_IMAGE_COLLAGE_GAP_VP }) {
        if (this.plan.asymmetricThree) {
          Row({ space: CHAT_IMAGE_COLLAGE_GAP_VP }) {
            this.collageTile(this.visibleFiles[0], this.plan.leftWidth, this.plan.totalHeight, 0)
            Column({ space: CHAT_IMAGE_COLLAGE_GAP_VP }) {
              this.collageTile(this.visibleFiles[1], this.plan.rightWidth, this.plan.rightTileHeight, 0)
              this.collageTile(this.visibleFiles[2], this.plan.rightWidth, this.plan.rightTileHeight, 0)
            }
              .width(this.plan.rightWidth)
          }
            .width('100%')
        } else {
          ForEach(this.plan.rows, (row: XopcChatCollageRow, rowIndex: number) => {
            Row({ space: CHAT_IMAGE_COLLAGE_GAP_VP }) {
              ForEach(this.visibleFiles.slice(row.startIndex, row.startIndex + row.count), (file: XopcHistoryMedia, colIndex: number) => {
                this.collageTile(
                  file,
                  row.tileWidth,
                  row.tileHeight,
                  (row.startIndex + colIndex === this.visibleFiles.length - 1 && this.overflowCount > 0) ? this.overflowCount : 0,
                )
              }, (file: XopcHistoryMedia, colIndex: number): string => (file.id || file.uri) + '#' + rowIndex + ':' + colIndex)
            }
              .width('100%')
          }, (row: XopcChatCollageRow, rowIndex: number): string => 'row-' + rowIndex + '-' + row.count)
        }
      }
        .id('chat-image-grid')
        .width('100%')
        .borderRadius({
          topLeft: this.colors.corner(this.topRadius),
          topRight: this.colors.corner(this.topRadius),
          bottomLeft: this.colors.corner(this.bottomRadius),
          bottomRight: this.colors.corner(this.bottomRadius),
        })
        .clip(true)
        .onAreaChange((_old: Area, area: Area): void => {
          const measured = Number(area.width);
          if (measured > 0) this.gridWidth = measured;
        })
    }
  }
}
