import { chatAttachments } from '../common/chatRichContent';
import {
  COMPOSER_TOOL_SIZE,
  ROOT_COMPOSER_VERTICAL_PADDING_VP,
  ROOT_DOCK_CONTROL_HEIGHT_VP,
} from '../common/composerLayout';
import { XOPC_RADIUS_COMPOSER } from '../common/designTokens';
import { xopcClickEffect, xopcPopTransition } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatAttachment, XopcHistoryMedia } from '../model/chat';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcChatMediaView } from './ChatMediaView';

/** Shared circular send button reused by both main chat and side chat composers. */
@ComponentV2
export struct XopcChatComposerSendButton {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param buttonId: string = 'chat-send';
  @Param buttonEnabled: boolean = false;
  @Param dimmedWhenDisabled: boolean = false;
  @Event onSend: () => void = (): void => {};

  build() {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r('sys.symbol.arrow_up')).fontSize(22).fontColor([this.colors.chat.onAction])
    }.id(this.buttonId).width(COMPOSER_TOOL_SIZE).height(COMPOSER_TOOL_SIZE).padding(0)
      .backgroundColor(this.colors.chat.action)
      .opacity(this.dimmedWhenDisabled && !this.buttonEnabled ? 0.32 : 1)
      .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
      .accessibilityText($r('app.string.send'))
      .enabled(this.buttonEnabled)
      .onClick((): void => { this.onSend(); })
  }
}

/** Shared circular stop/abort button reused by both main chat and side chat composers. */
@ComponentV2
export struct XopcChatComposerStopButton {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Param buttonId: string = 'chat-composer-stop';
  @Param stopping: boolean = false;
  @Event onStop: () => void = (): void => {};

  build() {
    Button({ type: ButtonType.Circle }) {
      Column() {}.width(11).height(11).borderRadius(3).backgroundColor(this.colors.chat.onAction)
    }.id(this.buttonId).width(COMPOSER_TOOL_SIZE).height(COMPOSER_TOOL_SIZE).padding(0)
      .backgroundColor(this.colors.chat.action).opacity(this.stopping ? 0.45 : 1)
      .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
      .clickEffect(xopcClickEffect())
      .transition(xopcPopTransition(this.layout.reduceMotion))
      .enabled(!this.stopping)
      .accessibilityText($r('app.string.stop'))
      .onClick((): void => { this.onStop(); })
  }
}

/** Shared horizontal draft attachment strip (96x96 image thumbnails + file cards) for main chat and side chat. */
@ComponentV2
export struct XopcChatDraftAttachmentStrip {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param attachments: XopcChatAttachment[] = [];
  @Param conversationId: string = '';
  @Param disabled: boolean = false;
  @Param idPrefix: string = 'chat-composer';
  @Event onRemove: (index: number) => void = (_index: number): void => {};

  @Computed get attachmentPreviews(): XopcHistoryMedia[] {
    return this.attachments.map((file: XopcChatAttachment, index: number): XopcHistoryMedia => {
      const media: XopcHistoryMedia = {
        id: 'draft:' + index.toString(),
        name: file.name,
        type: file.type,
        mimeType: file.mimeType,
        size: file.size,
        uri: file.uri || '',
        data: file.data,
        workspaceRelativePath: file.workspaceRelativePath,
      };
      return chatAttachments([media], media.id)[0] || media;
    });
  }

  build() {
    Scroll() {
      Row({ space: 8 }) {
        ForEach(this.attachments, (file: XopcChatAttachment, index: number) => {
          if (file.mimeType.startsWith('image/')) {
            Stack({ alignContent: Alignment.TopEnd }) {
              Column() {
                XopcChatMediaView({
                  file: this.attachmentPreviews[index],
                  conversationId: this.conversationId,
                  draftPreview: true,
                  compact: true,
                  embedded: true,
                  compactThumbnail: true,
                  compactThumbnailWidth: 96,
                  compactThumbnailHeight: 96,
                  compactThumbnailContain: false,
                  compactAvailable: true,
                  compactDisclosure: false,
                  compactMetadata: false,
                })
              }.width('100%').height('100%')
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.xmark')).fontSize(13).fontColor([Color.White])
              }.id(this.idPrefix + '-attachment-remove-' + index.toString()).width(28).height(28).padding(0)
                .margin({ top: 4, right: 4 }).backgroundColor(Color.Black).enabled(!this.disabled)
                .responseRegion({ x: -8, y: -8, width: 44, height: 44 })
                .accessibilityText($r('app.string.remove_attachment'))
                .onClick((): void => { this.onRemove(index); })
            }.id(this.idPrefix + '-attachment-' + index.toString()).width(96).height(96)
              .borderRadius(this.colors.corner(12)).backgroundColor(this.colors.grouped).clip(true)
          } else {
            Row() {
              Column() {
                XopcChatMediaView({
                  file: this.attachmentPreviews[index],
                  conversationId: this.conversationId,
                  draftPreview: true,
                  compact: true,
                  embedded: true,
                  compactThumbnail: true,
                  compactAvailable: true,
                  compactDisclosure: false,
                  compactMetadata: true,
                })
              }.layoutWeight(1)
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.xmark')).fontSize(13).fontColor([this.colors.secondary])
              }.id(this.idPrefix + '-attachment-remove-' + index.toString()).width(36).height(44).padding(0)
                .backgroundColor(Color.Transparent).enabled(!this.disabled)
                .accessibilityText($r('app.string.remove_attachment'))
                .onClick((): void => { this.onRemove(index); })
            }.id(this.idPrefix + '-attachment-' + index.toString()).width(220).height(56)
              .borderRadius(this.colors.corner(10)).backgroundColor(this.colors.grouped).clip(true)
          }
        }, (file: XopcChatAttachment, index: number): string => index.toString() + ':' + file.name + ':' + file.size.toString())
      }.padding({ left: 12, right: 12, top: 10, bottom: 8 })
    }.id(this.idPrefix + '-attachments').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      .width('100%').height(this.attachments.some((file: XopcChatAttachment): boolean => file.mimeType.startsWith('image/')) ? 114 : 74)
      .align(Alignment.TopStart)
  }
}

/** Shared adaptive pill composer shell keeping a single input slot mounted across compact/expanded states. */
@ComponentV2
export struct XopcChatComposerShell {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param shellId: string = 'chat-composer-shell';
  @Param expanded: boolean = false;
  @Param enforceCompactMinHeight: boolean = true;
  @Param compactVerticalPadding: number = ROOT_COMPOSER_VERTICAL_PADDING_VP;
  @Param transparentSurface: boolean = false;
  @Param topMargin: number = 0;
  @Param bottomMargin: number = 0;
  @BuilderParam header: () => void = this.emptySlot;
  @BuilderParam leading: () => void = this.emptySlot;
  @BuilderParam input: () => void = this.emptySlot;
  @BuilderParam trailing: () => void = this.emptySlot;

  @Builder
  private emptySlot() {}

  build() {
    Column() {
      this.header()
      Row({ space: 4 }) {
        if (!this.expanded) {
          this.leading()
        }
        Stack({ alignContent: Alignment.Start }) {
          this.input()
        }.layoutWeight(1)
        if (!this.expanded) {
          this.trailing()
        }
      }.width('100%').padding({
        left: this.expanded ? 12 : 4,
        right: this.expanded ? 12 : 4,
        top: this.expanded ? 8 : this.compactVerticalPadding,
        bottom: this.expanded ? 0 : this.compactVerticalPadding,
      })
      if (this.expanded) {
        Row({ space: 4 }) {
          this.leading()
          Blank().layoutWeight(1)
          this.trailing()
        }.width('100%').padding({ left: 8, right: 8, bottom: 8 })
      }
    }.id(this.shellId).width('100%')
      .constraintSize({ minHeight: this.enforceCompactMinHeight && !this.expanded ? ROOT_DOCK_CONTROL_HEIGHT_VP : 0 })
      .backgroundColor(this.transparentSurface ? Color.Transparent : this.colors.panel)
      .borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER))
      .clip(true)
      .margin({ top: this.topMargin, bottom: this.bottomMargin })
  }
}
