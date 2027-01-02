import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcTaskStripIconKind, XopcTaskStripTone } from '../common/chatTaskStrip';

@ComponentV2
export struct XopcChatTaskStrip {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param title: string = '';
  @Param statusText: string = '';
  @Param iconKind: XopcTaskStripIconKind = 'clock';
  @Param detailText: string = '';
  @Param tone: XopcTaskStripTone = 'accent';
  @Param canOpen: boolean = true;
  @Param entryId: string = '';
  @Event onOpen: () => void = (): void => {};

  private toneColor(): Resource {
    if (this.tone === 'success') return this.colors.success;
    if (this.tone === 'warning') return this.colors.warningForeground;
    if (this.tone === 'danger') return this.colors.danger;
    return this.colors.chat.action;
  }

  private statusSymbol(): Resource {
    if (this.iconKind === 'check') return $r('sys.symbol.checkmark_circle_fill');
    if (this.iconKind === 'info') return $r('sys.symbol.exclamationmark_circle');
    if (this.iconKind === 'alert') return $r('sys.symbol.exclamationmark_triangle');
    if (this.iconKind === 'list') return $r('sys.symbol.checkmark_circle');
    return $r('sys.symbol.clock');
  }

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 10 }) {
        Column()
          .width(3)
          .height(32)
          .borderRadius(999)
          .flexShrink(0)
          .backgroundColor(this.toneColor())
        Column({ space: 3 }) {
          Text(this.title)
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .width('100%')
            .textAlign(TextAlign.Start)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Row({ space: 4 }) {
            SymbolGlyph(this.statusSymbol())
              .fontSize(12)
              .fontColor([this.toneColor()])
              .flexShrink(0)
            Text(this.statusText)
              .fontSize(12)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.toneColor())
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (this.detailText.length > 0) {
              Text('·')
                .fontSize(12)
                .fontColor(this.colors.tertiary)
                .flexShrink(0)
              Text(this.detailText)
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        if (this.canOpen) {
          Stack() {
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(12)
              .fontColor([this.colors.secondary])
          }
          .width(24)
          .height(24)
          .borderRadius(999)
          .backgroundColor(this.colors.panel)
          .flexShrink(0)
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 44 })
      .padding({ left: 10, right: 10, top: 9, bottom: 9 })
      .alignItems(VerticalAlign.Center)
    }
    .id(this.entryId)
    .width('100%')
    .constraintSize({ maxWidth: 320, minHeight: 44 })
    .padding(0)
    .backgroundColor(this.colors.surface)
    .borderRadius(this.colors.corner(12))
    .clipShape(this.colors.cornerClip(12))
    .enabled(this.canOpen)
    .accessibilityText(this.title)
    .onClick((): void => { this.onOpen(); })
  }
}

@ComponentV2
export struct XopcChatResultCapsule {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param title: string = '';
  @Param subtitle: ResourceStr = '';
  @Param symbol: Resource = $r('sys.symbol.doc_plaintext');
  @Param canOpen: boolean = true;
  @Param successful: boolean = false;
  @Param entryId: string = '';
  @Event onOpen: () => void = (): void => {};

  build() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 10 }) {
        Stack() {
          SymbolGlyph(this.symbol).fontSize(17).fontColor([this.canOpen ? this.colors.chat.action : this.colors.secondary])
        }.width(34).height(34).borderRadius(this.colors.corner(9)).flexShrink(0)
          .backgroundColor(this.colors.light && this.canOpen ? this.colors.accentSoft : Color.Transparent)
        Column({ space: 2 }) {
          Text(this.title).fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .width('100%').textAlign(TextAlign.Start).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.subtitle) {
            Text(this.subtitle).fontSize(12).fontColor(this.successful ? this.colors.success : this.colors.chat.secondary)
              .width('100%').textAlign(TextAlign.Start).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        if (this.canOpen) {
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([this.colors.chat.secondary]).flexShrink(0)
        }
      }.width('100%').constraintSize({ minHeight: 44 }).padding({ left: 12, right: 12, top: 8, bottom: 8 })
    }.id(this.entryId).width('100%').constraintSize({ maxWidth: 320, minHeight: 44 }).padding(0)
      .backgroundColor(this.colors.surface).borderRadius(this.colors.corner(12)).clipShape(this.colors.cornerClip(12)).enabled(this.canOpen)
      .accessibilityText(this.title).onClick((): void => { this.onOpen(); })
  }
}
