import { formatChatTimeSeparator } from '../common/chatTime';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatRow } from '../model/chat';
import { appSettings } from '../service/settings';
import { SEGMENTED_PAGE_TAP_SLOP_VP, XopcSegmentedTabs } from './SegmentedTabs';
import {
  chatMessageSearchCategoryLabel,
  chatMessageSearchContent,
  chatMessageSearchMatches,
} from './chatViewHelpers';

@ComponentV2
export struct XopcChatMessageSearchSheet {
  @Param rows: XopcChatRow[] = [];
  @Param skillLabels: Map<string, string> = new Map<string, string>();
  @Param timestampNowMs: number = 0;
  @Param hasOlder: boolean = false;
  @Param loading: boolean = false;
  @Param topInset: number = 0;
  @Event onSelectRow: (row: XopcChatRow) => void = (): void => {};
  @Event onLoadOlder: () => void = (): void => {};
  @Event onClose: () => void = (): void => {};

  @Local query: string = '';
  @Local category: string = 'messages';
  private searchInput: TextInputController = new TextInputController();
  private alive: boolean = true;
  private focusTimer: number = -1;

  @Local colors: XopcThemeColors = appThemeColors;

  aboutToDisappear(): void {
    this.alive = false;
    if (this.focusTimer !== -1) clearTimeout(this.focusTimer);
    this.focusTimer = -1;
    this.searchInput.stopEditing();
  }

  private close(): void {
    this.alive = false;
    if (this.focusTimer !== -1) clearTimeout(this.focusTimer);
    this.focusTimer = -1;
    this.searchInput.stopEditing();
    this.onClose();
  }

  private categoryLabel(key: string): string {
    return chatMessageSearchCategoryLabel(key, appSettings.effectiveLanguage().startsWith('zh'));
  }

  build() {
    Column() {
      List({ space: 12 }) {
        ForEach(
          this.rows.filter((row: XopcChatRow): boolean =>
            chatMessageSearchMatches(row, this.category, this.query, this.skillLabels)),
          (row: XopcChatRow) => {
            ListItem() {
              Column({ space: 6 }) {
                Text(chatMessageSearchContent(row, this.category, this.skillLabels))
                  .fontSize(16).fontColor(this.colors.foreground)
                  .maxLines(4).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                if (row.timestampMs !== undefined) {
                  Text(formatChatTimeSeparator(row.timestampMs, this.timestampNowMs, appSettings.effectiveLanguage()))
                    .id('chat-search-time-' + row.id)
                    .fontSize(12)
                    .fontColor(this.colors.tertiary)
                    .fontFeature('"tnum" 1')
                    .maxLines(1)
                }
              }
              .padding(16)
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .backgroundColor(this.colors.panel)
              .borderRadius(this.colors.corner(16))
              .clipShape(this.colors.cornerClip(16))
              .onClick((): void => {
                this.close();
                this.onSelectRow(row);
              }, SEGMENTED_PAGE_TAP_SLOP_VP)
            }
          },
          (row: XopcChatRow): string => row.id,
        )
        if (this.query.trim() && !this.rows.some((row: XopcChatRow): boolean =>
          chatMessageSearchMatches(row, this.category, this.query, this.skillLabels))) {
          ListItem() {
            Text(appSettings.effectiveLanguage().startsWith('zh') ? '没有找到相关内容' : 'No results')
              .fontSize(14).fontColor(this.colors.secondary)
          }
        }
        if (this.hasOlder && (this.query.trim() || this.category !== 'messages')) {
          ListItem() {
            Button($r('app.string.older_messages')).height(44).backgroundColor(Color.Transparent)
              .fontColor(this.colors.accent).enabled(!this.loading)
              .onClick((): void => { this.onLoadOlder(); })
          }
        }
      }.layoutWeight(1).width('100%').padding(20)
      Column({ space: 10 }) {
        XopcSegmentedTabs({
          options: [
            { key: 'messages', label: this.categoryLabel('messages'), testId: 'chat-search-category-messages' },
            { key: 'files', label: this.categoryLabel('files'), testId: 'chat-search-category-files' },
            { key: 'links', label: this.categoryLabel('links'), testId: 'chat-search-category-links' },
            { key: 'images', label: this.categoryLabel('images'), testId: 'chat-search-category-images' },
          ],
          selectedKey: this.category,
          swipeToSelect: true,
          onSelect: (key: string): void => {
            this.category = key;
            this.getUIContext().getFocusController().requestFocus('chat-message-search-input');
          },
        })
        Row({ space: 10 }) {
          Row({ space: 10 }) {
            SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(20).fontColor([this.colors.secondary])
            TextInput({ text: this.query, placeholder: $r('app.string.search'), controller: this.searchInput })
              .id('chat-message-search-input').layoutWeight(1).height(48).fontSize(16)
              .backgroundColor(Color.Transparent).fontColor(this.colors.foreground)
              .placeholderColor(this.colors.tertiary)
              .padding(0).defaultFocus(true)
              .onChange((text: string): void => { this.query = text.slice(0, 500); })
          }.layoutWeight(1).padding({ left: 16, right: 16 }).height(48)
            .backgroundColor(this.colors.input).borderRadius(this.colors.corner(24))
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([this.colors.foreground])
          }.id('chat-search-close').width(48).height(48).padding(0).backgroundColor(this.colors.panel)
            .accessibilityText($r('app.string.chat_close')).onClick((): void => { this.close(); })
        }.width('100%')
      }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 8 })
    }
    .id('chat-message-search-screen')
    .width('100%').height('100%')
    .padding({ top: this.topInset })
    .backgroundColor(this.colors.surface)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
    .onAppear((): void => {
      if (this.focusTimer !== -1) clearTimeout(this.focusTimer);
      this.focusTimer = setTimeout((): void => {
        this.focusTimer = -1;
        if (this.alive) this.getUIContext().getFocusController().requestFocus('chat-message-search-input');
      }, 50);
    })
  }
}
