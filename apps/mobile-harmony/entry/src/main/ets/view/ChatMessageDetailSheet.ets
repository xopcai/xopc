import { formatChatTimeSeparator } from '../common/chatTime';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatRow } from '../model/chat';
import { XopcChatSchedule, XopcChatSchedulePrefill } from '../model/chatSchedule';
import { XopcMobileRoute } from '../model/home';
import { appSettings } from '../service/settings';
import { XopcChatMessageContent } from './ChatMessageContent';

@ComponentV2
export struct XopcChatMessageDetailSheet {
  @Param row: XopcChatRow = { id: '', role: 'assistant', text: '' };
  @Param conversationId: string = '';
  @Param skillLabels: Map<string, string> = new Map<string, string>();
  @Param reasoning: string = 'on';
  @Param timestampNowMs: number = 0;
  @Param activeSchedule: XopcChatSchedule | null = null;
  @Param draftSchedule: XopcChatSchedule | null = null;
  @Param scheduleLoaded: boolean = false;
  @Param scheduleBusy: boolean = false;
  @Event onActivateSchedule: (scheduleId: string) => void = (): void => {};
  @Event onEditSchedule: (prefill: XopcChatSchedulePrefill) => void = (): void => {};
  @Event onCancelSchedule: (scheduleId: string) => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (): void => {};
  @Event onFillDraft: (text: string) => void = (): void => {};
  @Event onJumpToMessage: (messageId: string) => void = (_messageId: string): void => {};
  @Event onSelectText: () => void = (): void => {};
  @Event onClose: () => void = (): void => {};

  @Local contentReady: boolean = false;
  private readyTimer: number = -1;
  private alive: boolean = true;
  private closing: boolean = false;

  @Local colors: XopcThemeColors = appThemeColors;

  aboutToDisappear(): void {
    this.alive = false;
    this.closing = true;
    if (this.readyTimer !== -1) clearTimeout(this.readyTimer);
    this.readyTimer = -1;
    this.contentReady = false;
  }

  private closeSheet(): void {
    this.closing = true;
    if (this.readyTimer !== -1) clearTimeout(this.readyTimer);
    this.readyTimer = -1;
    this.onClose();
  }

  build() {
    Column() {
      Row({ space: 12 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(20).fontColor([this.colors.foreground])
        }.id('chat-message-detail-close').width(44).height(44).padding(0).backgroundColor(this.colors.input)
          .accessibilityText($r('app.string.chat_close')).onClick((): void => { this.closeSheet(); })
        Column({ space: 2 }) {
          Text($r('app.string.chat_message_detail')).fontSize(20).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
          Row({ space: 6 }) {
            Text(this.row.role === 'user' ? $r('app.string.chat_user_message') : $r('app.string.chat_ai_response'))
              .fontSize(12).fontColor(this.colors.secondary)
            if (this.row.timestampMs !== undefined) {
              Text('·').fontSize(12).fontColor(this.colors.tertiary)
              Text(formatChatTimeSeparator(this.row.timestampMs, this.timestampNowMs, appSettings.effectiveLanguage()))
                .id('chat-message-detail-timestamp')
                .fontSize(12)
                .fontColor(this.colors.tertiary)
                .fontFeature('"tnum" 1')
            }
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (this.row.text) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.doc_text')).fontSize(18).fontColor([this.colors.foreground])
          }.id('chat-message-detail-select-text').width(44).height(44).padding(0).backgroundColor(this.colors.input)
            .accessibilityText($r('app.string.chat_select_text')).onClick((): void => { this.onSelectText(); })
        }
      }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 12 }).alignItems(VerticalAlign.Center)
      Scroll() {
        Column() {
          if (this.contentReady) {
            XopcChatMessageContent({
              skillLabels: this.skillLabels,
              row: this.row,
              conversationId: this.conversationId,
              textSelectable: true,
              reasoning: this.reasoning,
              activeSchedule: this.activeSchedule,
              draftSchedule: this.draftSchedule,
              scheduleLoaded: this.scheduleLoaded,
              scheduleBusy: this.scheduleBusy,
              onActivateSchedule: (scheduleId: string): void => { this.onActivateSchedule(scheduleId); },
              onEditSchedule: (prefill: XopcChatSchedulePrefill): void => { this.onEditSchedule(prefill); },
              onCancelSchedule: (scheduleId: string): void => { this.onCancelSchedule(scheduleId); },
              onNavigate: (route: XopcMobileRoute): void => { this.onNavigate(route); },
              onFillDraft: (text: string): void => { this.onFillDraft(text); },
              onJumpToMessage: (messageId: string): void => { this.onJumpToMessage(messageId); },
            })
          }
        }.width('100%').padding({ left: 16, right: 16, top: 20, bottom: 32 }).alignItems(HorizontalAlign.Start)
      }.id('chat-message-detail-scroll').layoutWeight(1).width('100%').scrollBar(BarState.Auto)
        .align(Alignment.TopStart).backgroundColor(this.colors.surface)
    }.id('chat-message-detail').width('100%').height('100%').backgroundColor(this.colors.panel)
      .onAppear((): void => {
        this.closing = false;
        if (this.readyTimer !== -1) clearTimeout(this.readyTimer);
        this.readyTimer = setTimeout((): void => {
          this.readyTimer = -1;
          if (this.alive && !this.closing) this.contentReady = true;
        }, 0);
      })
  }
}
