import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { markdownBlocks, markdownSpans, XopcMarkdownBlock, XopcMarkdownCell, XopcMarkdownSpan,
  XopcMarkdownTableRow } from '../common/markdown';
import { xopcToast } from '../common/dialogActions';
import { shareSelectedChatText } from '../service/chatMediaShare';
import { copyChatMessage } from '../service/chatMessageActions';
import { appSettings } from '../service/settings';
import {
  canExpandSelectionToParagraph,
  computeAnchoredSelectionRange,
  computeProseParagraphRangesFromText,
  enclosingProseRange,
  XopcProseRange,
} from '../common/markdownSelection';

export interface XopcChatMenuTouch {
  rowId: string;
  x: number;
  y: number;
}

interface XopcSelectionSpan {
  id: string;
  text: string;
  kind: string;
  heading: number;
}

function buildSelectionSpans(source: string): XopcSelectionSpan[] {
  const result: XopcSelectionSpan[] = [];
  const blocks = markdownBlocks(source).filter((block: XopcMarkdownBlock): boolean => block.kind !== 'rule');
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (index > 0) result.push({ id: index + '-line', text: '\n', kind: 'text', heading: 0 });
    const text = block.kind === 'table'
      ? (block.rows ?? []).map((row: XopcMarkdownTableRow): string =>
        row.cells.map((cell: XopcMarkdownCell): string => cell.text).join('  ')).join('\n')
      : block.text;
    const spans: XopcMarkdownSpan[] = ['code', 'math', 'image'].includes(block.kind)
      ? [{ id: '0', text, kind: block.kind }] : markdownSpans(text);
    for (const span of spans) {
      result.push({ id: index + '-' + span.id, text: span.text, kind: span.kind,
        heading: block.kind === 'heading' ? block.level : 0 });
    }
  }
  if (!result.some((span: XopcSelectionSpan): boolean => !!span.text.trim())) {
    return [{ id: 'source', text: source, kind: 'text', heading: 0 }];
  }
  return result;
}

@ComponentV2
export struct XopcChatTextSelectionSheet {
  @Param source: string = '';
  @Param anchorFraction: number = -1;
  @Param canAskInSideChat: boolean = false;
  @Event onAskInSideChat: (text: string) => void = (_text: string): void => {};
  @Event onClose: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Local selStart: number = 0;
  @Local selEnd: number = 0;
  private didInitSelection: boolean = false;
  private initTimer: number = -1;
  private controller: TextController = new TextController();

  aboutToDisappear(): void {
    if (this.initTimer !== -1) {
      clearTimeout(this.initTimer);
      this.initTimer = -1;
    }
  }

  @Computed get isZh(): boolean {
    return appSettings.effectiveLanguage().startsWith('zh');
  }

  @Computed get spans(): XopcSelectionSpan[] {
    return buildSelectionSpans(this.source);
  }

  @Computed get documentText(): string {
    return this.spans.map((span: XopcSelectionSpan): string => span.text).join('');
  }

  @Computed get paragraphRanges(): XopcProseRange[] {
    return computeProseParagraphRangesFromText(this.documentText);
  }

  @Computed get canExpandParagraph(): boolean {
    return canExpandSelectionToParagraph(this.paragraphRanges, this.selStart, this.selEnd);
  }

  @Computed get selectedText(): string {
    const doc = this.documentText;
    const start = Math.max(0, Math.min(this.selStart, doc.length));
    const end = Math.max(start, Math.min(this.selEnd, doc.length));
    return end > start ? doc.slice(start, end) : '';
  }

  @Computed get hasSelection(): boolean {
    return this.selectedText.length > 0;
  }

  @Computed get isAllSelected(): boolean {
    const total = this.documentText.length;
    return total > 0 && this.selStart === 0 && this.selEnd === total;
  }

  private activeText(): string {
    return this.hasSelection ? this.selectedText : this.documentText;
  }

  private subtitleText(): string {
    if (this.hasSelection) {
      const count = this.selectedText.length;
      return this.isZh ? ('已选 ' + count.toString() + ' 字') : (count.toString() + ' selected');
    }
    return this.isZh ? '拖动或长按文字选择' : 'Drag handles or long-press to select';
  }

  private scheduleInitialSelection(): void {
    if (this.didInitSelection || !this.documentText.trim()) return;
    this.didInitSelection = true;
    const anchor = this.anchorFraction >= 0 ? this.anchorFraction : undefined;
    const range = computeAnchoredSelectionRange(this.documentText, this.paragraphRanges, anchor);
    if (!range || range.end <= range.start) return;
    if (this.initTimer !== -1) clearTimeout(this.initTimer);
    this.initTimer = setTimeout((): void => {
      this.initTimer = -1;
      try {
        this.controller.setTextSelection(range.start, range.end, { menuPolicy: MenuPolicy.HIDE });
        this.selStart = range.start;
        this.selEnd = range.end;
      } catch (_) {}
    }, 120);
  }

  private expandToParagraph(): void {
    const expanded = enclosingProseRange(this.paragraphRanges, this.selStart, this.selEnd);
    if (!expanded) return;
    try {
      this.controller.setTextSelection(expanded.start, expanded.end, { menuPolicy: MenuPolicy.HIDE });
    } catch (_) {}
    this.selStart = expanded.start;
    this.selEnd = expanded.end;
  }

  private toggleSelectAll(): void {
    const total = this.documentText.length;
    if (total <= 0) return;
    if (this.isAllSelected) {
      try {
        this.controller.setTextSelection(0, 0, { menuPolicy: MenuPolicy.HIDE });
      } catch (_) {}
      this.selStart = 0;
      this.selEnd = 0;
    } else {
      try {
        this.controller.setTextSelection(0, total, { menuPolicy: MenuPolicy.HIDE });
      } catch (_) {}
      this.selStart = 0;
      this.selEnd = total;
    }
  }

  private async copyAndClose(text: string): Promise<void> {
    if (!text) return;
    try {
      await copyChatMessage(text);
      xopcToast(this.getUIContext(), $r('app.string.chat_copied'));
    } catch (_) {}
    this.onClose();
  }

  private selectionMenu(): EditMenuOptions {
    const shareId = TextMenuItemId.of('xopc-share-text');
    const sideChatId = TextMenuItemId.of('xopc-ask-side-chat');
    return {
      onCreateMenu: (items: TextMenuItem[]): TextMenuItem[] => {
        const actions = items.filter((item: TextMenuItem): boolean =>
          item.id.equals(TextMenuItemId.COPY) || item.id.equals(TextMenuItemId.SELECT_ALL) || item.id.equals(TextMenuItemId.SHARE));
        if (this.canAskInSideChat) {
          actions.push({ content: $r('app.string.side_chat_ask_action'), id: sideChatId });
        }
        if (!actions.some((item: TextMenuItem): boolean => item.id.equals(TextMenuItemId.SHARE))) {
          actions.push({ content: $r('app.string.chat_share'), id: shareId });
        }
        return actions;
      },
      onMenuItemClick: (item: TextMenuItem, range: TextRange): boolean => {
        const snippet = this.documentText.slice(range.start ?? 0, range.end);
        if (item.id.equals(TextMenuItemId.COPY)) {
          void this.copyAndClose(snippet || this.activeText());
          return true;
        }
        if (item.id.equals(sideChatId)) {
          const trimmed = snippet.trim();
          if (trimmed) this.onAskInSideChat(trimmed);
          this.onClose();
          return true;
        }
        if (!item.id.equals(shareId)) return false;
        void shareSelectedChatText(this.getUIContext(), snippet || this.activeText());
        return true;
      }
    };
  }

  build() {
    Column() {
      Row({ space: 12 }) {
        Column({ space: 2 }) {
          Text($r('app.string.chat_select_text'))
            .fontSize(18)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground)
          Text(this.subtitleText())
            .fontSize(12)
            .fontColor(this.colors.secondary)
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([this.colors.foreground])
        }
          .id('chat-select-text-close')
          .width(40)
          .height(40)
          .padding(0)
          .backgroundColor(this.colors.input)
          .accessibilityText($r('app.string.chat_close'))
          .onClick((): void => { this.onClose(); })
      }
        .width('100%')
        .padding({ left: 16, right: 16, top: 14, bottom: 12 })
        .alignItems(VerticalAlign.Center)

      Scroll() {
        Column() {
          Text(undefined, { controller: this.controller }) {
            ForEach(this.spans, (span: XopcSelectionSpan) => {
              Span(span.text)
                .fontSize(span.heading === 1 ? 20 : span.heading === 2 ? 18 : 16)
                .fontWeight(span.heading > 0 || span.kind === 'bold' ? FontWeight.Medium : FontWeight.Normal)
                .fontStyle(span.kind === 'italic' ? FontStyle.Italic : FontStyle.Normal)
                .fontFamily(span.kind === 'code' ? 'monospace' : 'sans-serif')
                .decoration({ type: span.kind === 'strike' ? TextDecorationType.LineThrough
                  : span.kind === 'link' ? TextDecorationType.Underline : TextDecorationType.None })
            }, (span: XopcSelectionSpan): string => span.id)
          }
            .id('chat-sheet-text-selection')
            .fontSize(16)
            .lineHeight(27)
            .fontColor(this.colors.foreground)
            .width('100%')
            .textAlign(TextAlign.Start)
            .copyOption(CopyOptions.LocalDevice)
            .editMenuOptions(this.selectionMenu())
            .onAreaChange((_previous: Area, _current: Area): void => { this.scheduleInitialSelection(); })
            .onTextSelectionChange((start: number, end: number): void => {
              if (start >= 0 && end > start) {
                this.selStart = start;
                this.selEnd = end;
              } else {
                this.selStart = 0;
                this.selEnd = 0;
              }
            })
        }
          .width('100%')
          .padding({ left: 18, right: 18, top: 18, bottom: 32 })
          .alignItems(HorizontalAlign.Start)
      }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Auto)
        .align(Alignment.TopStart)
        .backgroundColor(this.colors.surface)

      Row({ space: 8 }) {
        if (this.canExpandParagraph) {
          Button(this.isZh ? '选此段' : 'Paragraph')
            .id('chat-select-text-paragraph')
            .height(40)
            .fontSize(14)
            .fontColor(this.colors.foreground)
            .backgroundColor(this.colors.input)
            .borderRadius(this.colors.corner(12))
            .padding({ left: 10, right: 10 })
            .onClick((): void => { this.expandToParagraph(); })
        }

        Button(this.isAllSelected ? (this.isZh ? '取消全选' : 'Clear') : (this.isZh ? '全选' : 'All'))
          .id('chat-select-text-toggle-all')
          .height(40)
          .fontSize(14)
          .fontColor(this.colors.foreground)
          .backgroundColor(this.colors.input)
          .borderRadius(this.colors.corner(12))
          .padding({ left: 12, right: 12 })
          .onClick((): void => { this.toggleSelectAll(); })

        if (this.canAskInSideChat) {
          Button({ type: ButtonType.Normal }) {
            SymbolGlyph($r('sys.symbol.ellipsis_bubble')).fontSize(18).fontColor([this.colors.foreground])
          }
            .id('chat-select-text-side-chat')
            .width(40)
            .height(40)
            .padding(0)
            .backgroundColor(this.colors.input)
            .borderRadius(this.colors.corner(12))
            .accessibilityText($r('app.string.side_chat_ask_action'))
            .onClick((): void => {
              const snippet = this.activeText().trim();
              if (snippet) this.onAskInSideChat(snippet);
              this.onClose();
            })
        }

        Button({ type: ButtonType.Normal }) {
          SymbolGlyph($r('sys.symbol.share')).fontSize(18).fontColor([this.colors.foreground])
        }
          .id('chat-select-text-share')
          .width(40)
          .height(40)
          .padding(0)
          .backgroundColor(this.colors.input)
          .borderRadius(this.colors.corner(12))
          .accessibilityText($r('app.string.chat_share'))
          .onClick((): void => {
            void shareSelectedChatText(this.getUIContext(), this.activeText());
          })

        Blank()

        Button(this.hasSelection ? (this.isZh ? '复制所选' : 'Copy') : (this.isZh ? '复制全文' : 'Copy all'))
          .id('chat-select-text-copy')
          .height(40)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.chat.onAction)
          .backgroundColor(this.colors.chat.action)
          .borderRadius(this.colors.corner(12))
          .padding({ left: 16, right: 16 })
          .onClick((): void => { void this.copyAndClose(this.activeText()); })
      }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 16 })
        .backgroundColor(this.colors.panel)
        .alignItems(VerticalAlign.Center)
    }
      .id('chat-text-selection-sheet')
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors.panel)
  }
}

@ComponentV2
export struct XopcChatSelectableText {
  @Param source: string = '';
  @Param rowId: string = '';
  @Param origin: XopcChatMenuTouch = { rowId: '', x: 0, y: 0 };
  @Param canAskInSideChat: boolean = false;
  @Event onAskInSideChat: (text: string) => void = (_text: string): void => {};
  @Event onEndSelection: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  private controller: TextController = new TextController();

  @Computed get spans(): XopcSelectionSpan[] {
    return buildSelectionSpans(this.source);
  }

  build() {
    Text(undefined, { controller: this.controller }) {
      ForEach(this.spans, (span: XopcSelectionSpan) => {
        Span(span.text)
          .fontSize(span.heading === 1 ? 20 : span.heading === 2 ? 18 : 16)
          .fontWeight(span.heading > 0 || span.kind === 'bold' ? FontWeight.Medium : FontWeight.Normal)
          .fontStyle(span.kind === 'italic' ? FontStyle.Italic : FontStyle.Normal)
          .fontFamily(span.kind === 'code' ? 'monospace' : 'sans-serif')
          .decoration({ type: span.kind === 'strike' ? TextDecorationType.LineThrough
            : span.kind === 'link' ? TextDecorationType.Underline : TextDecorationType.None })
      }, (span: XopcSelectionSpan): string => span.id)
    }.id('chat-legacy-inline-selection').fontSize(16).lineHeight(26).fontColor(this.colors.foreground)
      .width('100%').textAlign(TextAlign.Start).copyOption(CopyOptions.LocalDevice)
  }
}
