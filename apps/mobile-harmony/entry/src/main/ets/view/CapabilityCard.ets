import { appThemeColors, XopcThemeColors } from '../common/themePalette';

export const CAPABILITY_CARD_GAP: number = 14;
export const CAPABILITY_CARD_HEIGHT: number = 76;
export const CAPABILITY_CARD_CORNER: number = 18;
export const CAPABILITY_CARD_PADDING: Padding = { left: 14, right: 14, top: 12, bottom: 12 };

@ComponentV2
export struct XopcCapabilityCardText {
  @Param title: ResourceStr = '';
  @Param description: ResourceStr = '';
  @Param badgeText: ResourceStr = '';
  @Param badgeTone: string = '';
  @Local colors: XopcThemeColors = appThemeColors;

  private badgeFg(): Resource {
    if (this.badgeTone === 'ready') return this.colors.success;
    if (this.badgeTone === 'warning') return this.colors.warningForeground;
    return this.colors.secondary;
  }

  private badgeBg(): Resource {
    if (this.badgeTone === 'ready') return this.colors.successSoft;
    if (this.badgeTone === 'warning') return this.colors.warningFill;
    return this.colors.grouped;
  }

  build() {
    Column({ space: 4 }) {
      Row({ space: 6 }) {
        Text(this.title).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        if (this.badgeText) {
          Text(this.badgeText)
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.badgeFg())
            .backgroundColor(this.badgeBg())
            .borderRadius(999)
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .maxLines(1)
        }
      }.width('100%').alignItems(VerticalAlign.Center)
      if (this.description) Text(this.description).fontSize(13).lineHeight(18).fontColor(this.colors.secondary)
        .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
    }.alignItems(HorizontalAlign.Start).width('100%')
  }
}
