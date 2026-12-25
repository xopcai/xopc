import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcSessionHandoffFromMeta, XopcSessionHandoffLinkMeta } from '../model/chat';
import { appSettings } from '../service/settings';

@ComponentV2
export struct XopcChatHandoffIncomingBanner {
  @Param handoffFrom?: XopcSessionHandoffFromMeta = undefined;
  @Param agentLabel: string = '';
  @Param showPreview: boolean = false;
  @Event onOpenSource: (conversationId: string) => void = (): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  private headlineText(): string {
    const from = this.handoffFrom;
    if (!from) return '';
    const zh = appSettings.effectiveLanguage().startsWith('zh');
    if ((from.selectedCount ?? 0) > 0) {
      return zh
        ? `已承接来自 ${this.agentLabel} 的 ${from.selectedCount} 条上下文`
        : `Carried ${from.selectedCount} turns from ${this.agentLabel}`;
    }
    const name = from.name?.trim();
    if (name) {
      return zh
        ? `承接自 ${this.agentLabel} · ${name}`
        : `Context carried over from ${this.agentLabel} · ${name}`;
    }
    return zh
      ? `承接自 ${this.agentLabel} 的对话上下文`
      : `Context carried over from ${this.agentLabel}`;
  }

  build() {
    if (this.handoffFrom) {
      Column({ space: 6 }) {
        Row({ space: 10 }) {
          Text(this.headlineText())
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .lineHeight(18)
            .fontColor(this.colors.foreground)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          Button(appSettings.effectiveLanguage().startsWith('zh') ? '查看原对话' : 'Original chat')
            .height(30)
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .backgroundColor(Color.Transparent)
            .padding({ left: 8, right: 4 })
            .onClick((): void => {
              const sourceId = this.handoffFrom?.conversationId || '';
              if (sourceId) this.onOpenSource(sourceId);
            })
        }.width('100%')
        if (this.showPreview && this.handoffFrom.contextPreview?.trim()) {
          Text(this.handoffFrom.contextPreview.trim())
            .fontSize(12)
            .lineHeight(17)
            .fontColor(this.colors.secondary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
      }
      .id('chat-handoff-incoming-banner')
      .width('100%')
      .padding({ left: 12, right: 8, top: 8, bottom: 8 })
      .borderRadius(this.colors.corner(12))
      .backgroundColor(this.colors.chat.card)
    }
  }
}

@ComponentV2
export struct XopcChatHandoffOutgoingBanner {
  @Param latestHandoff?: XopcSessionHandoffLinkMeta = undefined;
  @Param targetAgentLabel: string = '';
  @Event onOpenSession: (conversationId: string) => void = (): void => {};

  @Local colors: XopcThemeColors = appThemeColors;

  build() {
    if (this.latestHandoff) {
      Row({ space: 10 }) {
        Text(appSettings.effectiveLanguage().startsWith('zh')
          ? `已携上下文转交至 ${this.targetAgentLabel} 继续推进`
          : `Continued with ${this.targetAgentLabel} in a linked session`)
          .fontSize(12)
          .lineHeight(18)
          .fontColor(this.colors.secondary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Button(appSettings.effectiveLanguage().startsWith('zh') ? '打开会话' : 'Open session')
          .height(30)
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.accent)
          .backgroundColor(Color.Transparent)
          .padding({ left: 8, right: 4 })
          .onClick((): void => {
            const id = this.latestHandoff?.conversationId || '';
            if (id) this.onOpenSession(id);
          })
      }
      .id('chat-handoff-outgoing-banner')
      .width('100%')
      .padding({ left: 12, right: 8, top: 8, bottom: 8 })
      .margin({ top: 10 })
      .borderRadius(this.colors.corner(12))
      .backgroundColor(this.colors.chat.card)
    }
  }
}
