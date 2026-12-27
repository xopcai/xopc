import { formatChatTimeSeparator } from '../common/chatTime';
import {
  XOPC_BUTTON_HEIGHT_SM,
  XOPC_ICON_ROW,
  XOPC_SHEET_PADDING_X,
  xopcCloseIcon,
} from '../common/designTokens';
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
        Column({ space: 2 }) {
          Text($r('app.string.chat_message_detail'))
            .fontSize(17)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.row.timestampMs !== undefined) {
            Text(formatChatTimeSeparator(this.row.timestampMs, this.timestampNowMs, appSettings.effectiveLanguage()))
              .id('chat-message-detail-timestamp')
              .fontSize(12)
              .fontColor(this.colors.tertiary)
              .fontFeature('"tnum" 1')
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Row({ space: 8 }) {
          if (this.row.text) {
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.doc_text')).fontSize(XOPC_ICON_ROW).fontColor([this.colors.secondary])
            }
              .id('chat-message-detail-select-text')
              .width(XOPC_BUTTON_HEIGHT_SM)
              .height(XOPC_BUTTON_HEIGHT_SM)
              .padding(0)
              .backgroundColor(this.colors.input)
              .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
              .accessibilityText($r('app.string.chat_select_text'))
              .onClick((): void => { this.onSelectText(); })
          }
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph(xopcCloseIcon()).fontSize(XOPC_ICON_ROW).fontColor([this.colors.secondary])
          }
            .id('chat-message-detail-close')
            .width(XOPC_BUTTON_HEIGHT_SM)
            .height(XOPC_BUTTON_HEIGHT_SM)
            .padding(0)
            .backgroundColor(this.colors.input)
            .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
            .accessibilityText($r('app.string.chat_close'))
            .onClick((): void => { this.closeSheet(); })
        }.alignItems(VerticalAlign.Center)
      }
        .width('100%')
        .padding({ left: XOPC_SHEET_PADDING_X, right: XOPC_SHEET_PADDING_X, top: 12, bottom: 10 })
        .alignItems(VerticalAlign.Center)
      Row().width('100%').height(0.5).backgroundColor(this.colors.border)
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
        }.width('100%').padding({ left: XOPC_SHEET_PADDING_X, right: XOPC_SHEET_PADDING_X, top: 16, bottom: 28 }).alignItems(HorizontalAlign.Start)
      }.id('chat-message-detail-scroll').layoutWeight(1).width('100%').scrollBar(BarState.Auto)
        .align(Alignment.TopStart).backgroundColor(this.colors.panel)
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
