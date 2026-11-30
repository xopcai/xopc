import { xopcSheetOptions } from '../common/dialogActions';
import { xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { loadConversationMcpState, XopcConversationMcpCard } from '../repository/capabilitiesRepository';
import { capabilityDrawerHeight, XopcCapabilityPanelView } from './CapabilityPanelView';

@ComponentV2
export struct XopcConversationMcpAction {
  @Param conversationId: string = '';
  @Param activeRun: boolean = false;
  @Param shown: boolean = false;
  @Local colors: XopcThemeColors = appThemeColors;
  @Local available: boolean = false;
  @Local card?: XopcConversationMcpCard;
  @Local panelOpen: boolean = false;
  @Local panelExpanded: boolean = false;
  @Local panelConversationId: string = '';
  private generation: number = 0;

  aboutToAppear(): void { void this.refresh(); }
  aboutToDisappear(): void { this.generation++; }

  @Monitor('conversationId', 'shown')
  reset(): void {
    this.generation++;
    this.available = false;
    this.card = undefined;
    this.panelOpen = false;
    void this.refresh();
  }

  @Monitor('activeRun')
  async refresh(): Promise<void> {
    const revision = ++this.generation;
    if (!this.shown || !this.conversationId || this.activeRun) return;
    try {
      const state = await loadConversationMcpState(this.conversationId);
      if (revision === this.generation) {
        this.available = state.available;
        this.card = state.inlineCard;
      }
    } catch (_) {
      if (revision === this.generation) {
        this.available = false;
        this.card = undefined;
      }
    }
  }

  private openSetupSheet(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.panelConversationId = this.conversationId;
    this.panelExpanded = false;
    this.panelOpen = true;
  }

  @Builder
  panel() {
    XopcCapabilityPanelView({ category: 'connections', itemId: 'conversation:' + this.panelConversationId,
      itemName: this.card?.title ||
        (this.getUIContext().getHostContext()?.resourceManager.getStringSync($r('app.string.capability_mcp_continue').id) ?? ''),
      onExpandedChange: (expanded: boolean): void => { this.panelExpanded = expanded; },
      onClose: (): void => { this.panelOpen = false; } })
  }

  build() {
    Column() {
      if (this.available) {
        if (this.card) {
          Row({ space: 12 }) {
            SymbolGlyph(this.card.tone === 'success' ? $r('sys.symbol.checkmark_circle') : $r('sys.symbol.link'))
              .fontSize(20)
              .fontColor([this.card.tone === 'success' ? this.colors.success : this.colors.accent])
            Column({ space: 2 }) {
              Text(this.card.title)
                .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              if (this.card.subtitle) {
                Text(this.card.subtitle)
                  .fontSize(12).fontColor(this.colors.secondary)
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              }
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Button(this.card.actionLabel)
              .id('chat-mcp-setup')
              .height(34)
              .fontSize(13)
              .padding({ left: 14, right: 14 })
              .backgroundColor(this.colors.accent)
              .fontColor(this.colors.onAccent)
              .borderRadius(17)
              .clickEffect(xopcClickEffect())
              .onClick((): void => { this.openSetupSheet(); })
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .backgroundColor(this.colors.panel)
          .borderRadius(this.colors.corner(16))
        } else {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.link')).fontSize(17).fontColor([this.colors.chat.action])
              Text($r('app.string.capability_mcp_continue')).fontColor(this.colors.chat.action).fontSize(14)
            }
          }.id('chat-mcp-setup-fallback').height(44).backgroundColor(this.colors.accentSoft)
            .borderRadius(this.colors.corner(14)).clipShape(this.colors.cornerClip(14)).clickEffect(xopcClickEffect())
            .onClick((): void => { this.openSetupSheet(); })
        }
      }
    }.width('100%').margin({ bottom: this.available ? 8 : 0 })
      .bindSheet($$this.panelOpen, this.panel, xopcSheetOptions('large', {
        height: capabilityDrawerHeight(this.panelExpanded),
        backgroundColor: this.colors.surface,
        onDisappear: (): void => { void this.refresh(); },
      }))
  }
}
