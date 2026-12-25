import { XopcChartMarkdownView } from './ChartMarkdownView';
import { XopcMathMarkdownView } from './MathMarkdownView';
import { mayContainMath, mathCandidateCount } from '../common/mathMarkdown';
import { xopcConfirmDialog, xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { xopcHaptic } from '../common/haptics';
import { XOPC_MOTION_EXIT_MS, xopcClickEffect } from '../common/motionTokens';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { common } from '@kit.AbilityKit';
import { i18n } from '@kit.LocalizationKit';
import { markdownLink, XopcMarkdownBlock, XopcMarkdownTableRow, XopcMarkdownCell } from '../common/markdown';
import { XopcMarkdownProjection, XopcMarkdownInlineProjection, XopcMarkdownRenderSpan } from '../common/markdownProjection';
import { copyChatMessage } from '../service/chatMessageActions';
import { XopcChatImageGrid } from './ChatImageGrid';
import { XopcChatMediaView } from './ChatMediaView';
import { XopcHistoryMedia } from '../model/chat';
import { XopcNoteAttachment } from '../model/note';
import { XopcMobileRoute } from '../model/home';
import { noteAttachmentIdFromUri } from '../common/noteDocument';
import { internalMessageLink } from '../common/messageLink';
import { normalizedFileMimeType } from '../common/filePreview';
import { markdownReadingBlocks, markdownBlockGap, markdownPreviewBlocks, markdownPreviewBlockLines,
  isMarkdownGroupedSecondaryImage, markdownImageGroupAt,
  markdownTableWidths, markdownCodeHighlightTokens, markdownTableToTsv, XopcCodeToken, XopcCodeTokenKind,
  MARKDOWN_TABLE_CELL_INSET, MARKDOWN_HORIZONTAL_SCROLL_ID_PREFIX } from '../common/markdownLayout';
import { appSettings } from '../service/settings';
import { markdownCodePreview } from '../common/markdownStreamParser';
import { CHAT_MESSAGE_TAP_SLOP_VP } from '../common/chatSidebarGesture';

@ComponentV2
struct XopcMarkdownInline {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param content: string = '';
  @Param headingLevel: number = 0;
  @Param muted: boolean = false;
  @Param strong: boolean = false;
  @Param alignment: string = 'left';
  @Param compactReading: boolean = false;
  @Param textSelectable: boolean = true;
  @Param lineLimit: number = Infinity;
  @Param streaming: boolean = false;
  @Param allowMath: boolean = true;
  @Event onOpenLink: (href: string) => void = (_href: string): void => {};
  @Event onPreviewTap: () => void = (): void => {};
  @Event onReading: () => void = (): void => {};
  @Local projection: XopcMarkdownInlineProjection = new XopcMarkdownInlineProjection();
  private fadeTimer: number = -1;
  private ready: boolean = false;
  @Local selecting: boolean = false;
  private lineBreaks?: i18n.BreakIterator;
  private acceptsAppendBoundary(previous: string, next: string): boolean {
    if (!previous.length) return false;
    try {
      if (!this.lineBreaks) this.lineBreaks = i18n.getLineInstance('zh-CN');
      this.lineBreaks.setLineBreakText(next);
      return this.lineBreaks.following(previous.length - 1) === previous.length;
    } catch (_) { return false; }
  }
  aboutToAppear(): void { this.syncContent(); this.ready = true; }
  aboutToDisappear(): void { clearTimeout(this.fadeTimer); this.ready = false; }
  @Monitor('content', 'streaming')
  syncContent(): void {
    this.projection.update(this.content, this.streaming && this.ready && !this.selecting,
      (previous: string, next: string): boolean => this.acceptsAppendBoundary(previous, next));
    clearTimeout(this.fadeTimer);
    if (!this.ready || !this.streaming || this.selecting) return;
    this.fadeTimer = setTimeout((): void => {
      this.getUIContext().animateTo({ duration: XOPC_MOTION_EXIT_MS, curve: Curve.EaseOut }, (): void => {
        this.projection.spans.forEach((span: XopcMarkdownRenderSpan): void => { span.fresh = false; });
      });
    }, 16);
  }
  @Computed get textSize(): number {
    if (!this.headingLevel) return 16;
    if (this.compactReading) {
      if (this.headingLevel === 1) return 20;
      if (this.headingLevel === 2) return 18;
      return 16;
    }
    if (this.headingLevel === 1) return 24;
    if (this.headingLevel === 2) return 20;
    if (this.headingLevel === 3) return 18;
    return 16;
  }
  @Computed get textLineHeight(): number {
    if (!this.headingLevel) return 26;
    if (this.compactReading) {
      if (this.headingLevel === 1) return 29;
      if (this.headingLevel === 2) return 27;
      return 26;
    }
    if (this.headingLevel === 1) return 33;
    if (this.headingLevel === 2) return 29;
    if (this.headingLevel === 3) return 27;
    return 26;
  }
  private spanWeight(kind: string): FontWeight {
    if (kind === 'bold' || this.strong) return this.compactReading ? FontWeight.Medium : FontWeight.Bold;
    if (this.headingLevel > 0) return this.compactReading ? FontWeight.Medium : FontWeight.Bold;
    return FontWeight.Normal;
  }
  private async openTarget(href: string): Promise<void> {
    if (internalMessageLink(href)) { this.onOpenLink(href); return; }
    if (!markdownLink(href)) return;
    try {
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.chat_open_link'),
        message: href,
        confirmLabel: $r('app.string.open'),
      });
      if (confirmed) await (this.getUIContext().getHostContext() as common.UIAbilityContext).openLink(href, { appLinkingOnly: false });
    } catch (_) { xopcToast(this.getUIContext(), $r('app.string.chat_link_failed')); }
  }
  build() {
    Column() {
      if (mayContainMath(this.content) && (!Number.isFinite(this.lineLimit) || this.lineLimit <= 0)) {
        XopcMathMarkdownView({ textSelectable: this.textSelectable, content: this.content, streaming: this.streaming, fontSize: this.textSize, mathRenderingAllowed: this.allowMath,
          onOpenLink: (href: string): void => { this.openTarget(href); } })
      } else {
        Text() {
          ForEach(this.projection.spans, (span: XopcMarkdownRenderSpan) => {
            Span(span.leadingText)
              .fontWeight(this.spanWeight(span.kind))
              .fontStyle(span.kind === 'italic' ? FontStyle.Italic : FontStyle.Normal)
              .fontFamily(span.kind === 'code' ? 'monospace' : 'sans-serif')
              .fontColor(span.kind === 'highlight' ? this.colors.highlightFg(span.highlightTone)
                : span.href ? this.colors.accent : this.muted ? this.colors.secondary : this.colors.foreground)
              .textBackgroundStyle(span.kind === 'highlight'
                ? { color: this.colors.highlightBg(span.highlightTone), radius: 4 }
                : span.kind === 'code'
                  ? { color: this.colors.grouped, radius: 4 }
                  : { color: Color.Transparent })
              .decoration({ type: span.href ? TextDecorationType.Underline : span.kind === 'strike' ? TextDecorationType.LineThrough : TextDecorationType.None })
              .onClick((): void => {
                if (span.href) this.openTarget(span.href);
                else this.onPreviewTap();
              })
            if (span.addedText) {
              Span(span.addedText)
                .fontWeight(this.spanWeight(span.kind))
                .fontStyle(span.kind === 'italic' ? FontStyle.Italic : FontStyle.Normal)
                .fontFamily(span.kind === 'code' ? 'monospace' : 'sans-serif')
                .fontColor(span.fresh ? this.colors.secondary
                  : span.kind === 'highlight' ? this.colors.highlightFg(span.highlightTone)
                  : span.href ? this.colors.accent : this.muted ? this.colors.secondary : this.colors.foreground)
                .textBackgroundStyle(span.kind === 'highlight'
                  ? { color: this.colors.highlightBg(span.highlightTone), radius: 4 }
                  : span.kind === 'code'
                    ? { color: this.colors.grouped, radius: 4 }
                    : { color: Color.Transparent })
                .decoration({ type: span.href ? TextDecorationType.Underline : span.kind === 'strike' ? TextDecorationType.LineThrough : TextDecorationType.None })
                .onClick((): void => { if (span.href) this.openTarget(span.href); else this.onPreviewTap(); })
            }
          }, (span: XopcMarkdownRenderSpan): string => span.id)
        }.fontSize(this.textSize)
          .lineHeight(this.textLineHeight)
          .maxLines(Number.isFinite(this.lineLimit) ? this.lineLimit : undefined)
          .textOverflow({ overflow: Number.isFinite(this.lineLimit) ? TextOverflow.Ellipsis : TextOverflow.None })
          .copyOption(this.textSelectable ? CopyOptions.LocalDevice : CopyOptions.None).width('100%')
          .onTextSelectionChange((start: number, end: number): void => {
            this.selecting = start >= 0 && end > start;
            if (this.selecting) {
              this.onReading();
              clearTimeout(this.fadeTimer);
              this.projection.spans.forEach((span: XopcMarkdownRenderSpan): void => { span.fresh = false; });
            }
          })
          .textAlign(this.alignment === 'right' ? TextAlign.End : this.alignment === 'center' ? TextAlign.Center : TextAlign.Start)
          // Text's click recognizer also dispatches clicks to its child spans.
          .onClick((): void => { this.onPreviewTap(); }, Number.isFinite(this.lineLimit) ? CHAT_MESSAGE_TAP_SLOP_VP : -1)
      }
    }.width('100%')
  }
}

@ComponentV2
export struct XopcMarkdownView {
  @Local colors: XopcThemeColors = appThemeColors;
  @Param content: string = '';
  @Param conversationId: string = '';
  @Param compactReading: boolean = false;
  @Param textSelectable: boolean = true;
  @Param previewLineLimit: number = 0;
  @Param inlineNoteImages: boolean = false;
  @Param noteAttachments: XopcNoteAttachment[] = [];
  @Param interactiveTasks: boolean = false;
  @Param collapsibleHeadings: boolean = false;
  @Param streaming: boolean = false;
  @Param noteReaderPrefix: string = '';
  @Param noteReaderTarget: number = -1;
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Event onPreviewTap: () => void = (): void => {};
  @Event onBlockTap: (blockIndex: number) => void = (_blockIndex: number): void => {};
  @Event onToggleTask: (taskIndex: number, checked: boolean) => void = (_taskIndex: number, _checked: boolean): void => {};
  @Event onReading: () => void = (): void => {};
  @Local linkedFile?: XopcHistoryMedia;
  @Local previewRequest: number = 0;
  @Local expandedBlocks: Set<string> = new Set<string>();
  @Local collapsedHeadingIndices: number[] = [];
  @Local projection: XopcMarkdownProjection = new XopcMarkdownProjection();
  @Local tableViewport: number = 0;
  @Local copiedCodeBlockId: string = '';
  @Local copiedTableBlockId: string = '';
  @Local tableSheetRows: XopcMarkdownTableRow[] = [];
  @Local tableSheetOpen: boolean = false;
  @Local tableSheetRotated: boolean = false;
  @Local tableSheetWidth: number = 0;
  @Local tableSheetHeight: number = 0;
  private copiedCodeTimer: number = -1;
  private copiedTableTimer: number = -1;
  private mounted: boolean = false;
  aboutToAppear(): void { this.mounted = true; this.syncContent(); }
  aboutToDisappear(): void {
    this.mounted = false;
    if (this.copiedCodeTimer !== -1) {
      clearTimeout(this.copiedCodeTimer);
      this.copiedCodeTimer = -1;
    }
    if (this.copiedTableTimer !== -1) {
      clearTimeout(this.copiedTableTimer);
      this.copiedTableTimer = -1;
    }
  }
  @Monitor('content')
  syncContent(): void { this.projection.update(this.content); }
  private openInternalLink(href: string): void {
    const target = internalMessageLink(href);
    if (!target) return;
    if (target.kind === 'route') {
      this.onNavigate({ page: target.page, itemId: target.itemId,
        prompt: target.page === 'capability-mcp-setup' ? target.path : undefined }); return;
    }
    const name = target.path.split('/').pop() || target.path;
    this.linkedFile = { id: href, name, uri: '', workspaceRelativePath: target.path,
      type: 'file', mimeType: normalizedFileMimeType(name, ''), size: 0 };
    this.previewRequest++;
  }
  @Computed get blocks(): XopcMarkdownBlock[] {
    const blocks = markdownReadingBlocks(this.projection.blocks);
    return this.previewLineLimit > 0 ? markdownPreviewBlocks(blocks, this.previewLineLimit) : blocks;
  }
  @Computed get mathAllowed(): boolean { return mathCandidateCount(this.content) <= 256; }
  private blockGap(index: number): number {
    if (!this.inlineNoteImages && isMarkdownGroupedSecondaryImage(this.blocks, index)) return 0;
    return this.compactReading ? markdownBlockGap(this.blocks[index], this.blocks[index - 1]) : index > 0 ? 12 : 0;
  }
  private groupedImageFiles(index: number): XopcHistoryMedia[] {
    return markdownImageGroupAt(this.blocks, index).map((block: XopcMarkdownBlock): XopcHistoryMedia => this.imageFile(block));
  }
  private blockLines(index: number): number {
    return markdownPreviewBlockLines(this.blocks, index, this.previewLineLimit);
  }
  private imageFile(block: XopcMarkdownBlock): XopcHistoryMedia {
    const target = internalMessageLink(block.href || '');
    const path = target?.path || '';
    const cleanAlt = (block.text || 'image').replace(/\|thumb$/, '');
    return { id: block.id, name: cleanAlt || 'image', type: 'image',
      mimeType: normalizedFileMimeType(path || block.href || '', 'image/png'), size: 0,
      uri: path ? '' : block.href || '', workspaceRelativePath: path || undefined };
  }
  private isCompactImage(block: XopcMarkdownBlock): boolean {
    return (block.text || '').endsWith('|thumb');
  }
  private attachmentMediaForBlock(block: XopcMarkdownBlock): XopcHistoryMedia {
    const attachmentId = noteAttachmentIdFromUri(block.href || '');
    const matched = this.noteAttachments.find((item: XopcNoteAttachment): boolean => item.id === attachmentId);
    if (matched) {
      return {
        id: matched.id,
        name: matched.fileName || block.text,
        type: matched.type,
        mimeType: matched.mimeType,
        size: matched.size,
        duration: matched.duration,
        uri: block.href || '',
      };
    }
    return {
      id: attachmentId || block.id,
      name: block.text || 'file',
      type: 'file',
      mimeType: normalizedFileMimeType(block.text || '', 'application/octet-stream'),
      size: 0,
      uri: block.href || '',
    };
  }
  private isTaskBlock(block: XopcMarkdownBlock): boolean {
    return block.kind === 'list' && (block.text.startsWith('☐ ') || block.text.startsWith('☑ '));
  }
  private taskIndexForBlock(blockIndex: number): number {
    let count = 0;
    for (let i = 0; i < blockIndex && i < this.blocks.length; i++) {
      if (this.isTaskBlock(this.blocks[i])) count++;
    }
    return count;
  }
  private toggleHeadingCollapse(index: number): void {
    if (this.collapsedHeadingIndices.includes(index)) {
      this.collapsedHeadingIndices = this.collapsedHeadingIndices.filter((item: number): boolean => item !== index);
    } else {
      this.collapsedHeadingIndices = this.collapsedHeadingIndices.concat([index]);
    }
  }
  private isBlockHiddenByCollapse(index: number): boolean {
    if (!this.collapsibleHeadings || !this.collapsedHeadingIndices.length) return false;
    let activeCollapseLevel = 0;
    for (let i = 0; i < index && i < this.blocks.length; i++) {
      const current = this.blocks[i];
      if (current.kind === 'heading') {
        if (activeCollapseLevel > 0 && current.level <= activeCollapseLevel) activeCollapseLevel = 0;
        if (activeCollapseLevel === 0 && this.collapsedHeadingIndices.includes(i)) activeCollapseLevel = current.level;
      }
    }
    if (activeCollapseLevel === 0) return false;
    const target = this.blocks[index];
    if (target.kind === 'heading' && target.level <= activeCollapseLevel) return false;
    return true;
  }
  private calloutFill(calloutKind: string): Resource {
    if (calloutKind === 'TIP') return this.colors.successSoft;
    if (calloutKind === 'WARNING') return this.colors.warningFill;
    if (calloutKind === 'CAUTION') return this.colors.dangerSoft;
    return this.colors.accentSoft;
  }
  private calloutTint(calloutKind: string): Resource {
    if (calloutKind === 'TIP') return this.colors.success;
    if (calloutKind === 'WARNING') return this.colors.warningForeground;
    if (calloutKind === 'CAUTION') return this.colors.danger;
    return this.colors.accent;
  }
  private calloutSymbol(calloutKind: string): Resource {
    if (calloutKind === 'WARNING' || calloutKind === 'CAUTION') return $r('sys.symbol.exclamationmark_triangle');
    return $r('sys.symbol.lightbulb');
  }
  private codeText(block: XopcMarkdownBlock): string { return this.expandedBlocks.has(block.id) ? block.text : markdownCodePreview(block.text); }
  private listMarker(block: XopcMarkdownBlock): string { return block.text.match(/^(?:[•☐☑]|\d+\.)\s+/)?.[0] || ''; }
  private tableRows(block: XopcMarkdownBlock): XopcMarkdownTableRow[] {
    return this.expandedBlocks.has(block.id) ? block.rows || [] : (block.rows || []).slice(0, 40);
  }
  @Computed get tableColumns(): Map<string, number[]> {
    const widths = new Map<string, number[]>();
    if (this.previewLineLimit > 0) return widths;
    const context = this.getUIContext();
    const measure = context.getMeasureUtils();
    for (const block of this.blocks) {
      if (block.kind !== 'table') continue;
      // Track observable tableVersion so in-place cell updates during streaming trigger width recomputation.
      if ((block.tableVersion ?? 0) < 0) continue;
      widths.set(block.id, markdownTableWidths(this.tableRows(block), this.tableViewport,
        (text: string, strong: boolean): number => context.px2vp(measure.measureText({
          textContent: text, fontSize: 16,
          fontWeight: strong ? (this.compactReading ? FontWeight.Medium : FontWeight.Bold) : FontWeight.Normal
        }))));
    }
    return widths;
  }
  private toggleBlock(id: string): void {
    const expanded = new Set<string>(Array.from(this.expandedBlocks));
    if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
    this.expandedBlocks = expanded;
  }

  private codeTokenColor(kind: XopcCodeTokenKind): ResourceColor {
    if (kind === 'comment') return this.colors.tertiary;
    if (kind === 'keyword') return this.colors.danger;
    if (kind === 'string') return this.colors.success;
    if (kind === 'number') return this.colors.accent;
    if (kind === 'type') return this.colors.chat.action;
    return this.colors.foreground;
  }

  private async copyTable(rows: XopcMarkdownTableRow[], blockId: string): Promise<void> {
    try {
      await copyChatMessage(markdownTableToTsv(rows));
      xopcHaptic('success');
      if (this.mounted) {
        this.copiedTableBlockId = blockId;
        if (this.copiedTableTimer !== -1) clearTimeout(this.copiedTableTimer);
        this.copiedTableTimer = setTimeout((): void => {
          this.copiedTableBlockId = '';
          this.copiedTableTimer = -1;
        }, 1500);
      }
      xopcToast(this.getUIContext(), $r('app.string.chat_copied'));
    } catch (_err) {
      xopcToast(this.getUIContext(), $r('app.string.chat_copy_failed'));
    }
  }

  @Builder
  private fullScreenTableSheet() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Button(this.tableSheetRotated
          ? (appSettings.effectiveLanguage().startsWith('zh') ? '竖排' : 'Portrait')
          : (appSettings.effectiveLanguage().startsWith('zh') ? '横看 90°' : 'Rotate 90°'))
          .id('markdown-table-rotate')
          .height(36).backgroundColor(this.colors.grouped).fontColor(this.colors.foreground).fontSize(13)
          .onClick((): void => { xopcHaptic('selection'); this.tableSheetRotated = !this.tableSheetRotated; })
        Blank().layoutWeight(1)
        Button(this.copiedTableBlockId === 'sheet' ? $r('app.string.chat_copied') : $r('app.string.chat_copy'))
          .height(36).backgroundColor(this.colors.grouped)
          .fontColor(this.copiedTableBlockId === 'sheet' ? this.colors.success : this.colors.accent).fontSize(13)
          .onClick((): void => { void this.copyTable(this.tableSheetRows, 'sheet'); })
        Button($r('app.string.chat_close'))
          .height(36).backgroundColor(this.colors.grouped).fontColor(this.colors.foreground).fontSize(13)
          .onClick((): void => { this.tableSheetOpen = false; })
      }.width('100%').padding({ left: 16, right: 16, top: 8 })
      Stack({ alignContent: Alignment.Center }) {
        Scroll() {
          Scroll() {
            Column() {
              ForEach(this.tableSheetRows, (row: XopcMarkdownTableRow) => {
                Row() {
                  ForEach(row.cells, (cell: XopcMarkdownCell) => {
                    XopcMarkdownInline({
                      textSelectable: this.textSelectable,
                      allowMath: this.mathAllowed,
                      content: cell.text,
                      strong: row.header,
                      alignment: cell.align,
                      compactReading: this.compactReading,
                    }).constraintSize({ minWidth: 96, maxWidth: 260 })
                      .padding({ left: 10, right: 10, top: 9, bottom: 9 })
                  }, (cell: XopcMarkdownCell): string => cell.id)
                }.alignItems(VerticalAlign.Top)
                  .backgroundColor(row.header ? this.colors.grouped : this.colors.panel)
                  .margin({ bottom: 2 })
              }, (row: XopcMarkdownTableRow): string => row.id)
            }.padding(12)
          }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto)
        }
        .width(this.tableSheetRotated && this.tableSheetHeight > 0 ? this.tableSheetHeight : '100%')
        .height(this.tableSheetRotated && this.tableSheetWidth > 0 ? this.tableSheetWidth : '100%')
        .scrollable(ScrollDirection.Vertical)
        .rotate({ angle: this.tableSheetRotated ? 90 : 0 })
      }
      .layoutWeight(1)
      .width('100%')
      .clip(true)
      .onAreaChange((_old: Area, area: Area): void => {
        this.tableSheetWidth = Number(area.width);
        this.tableSheetHeight = Number(area.height);
      })
    }.width('100%').height('100%').backgroundColor(this.colors.surface)
  }

  private async copyCode(text: string, blockId: string = ''): Promise<void> {
    try {
      await copyChatMessage(text);
      xopcHaptic('success');
      if (blockId && this.mounted) {
        this.copiedCodeBlockId = blockId;
        if (this.copiedCodeTimer !== -1) {
          clearTimeout(this.copiedCodeTimer);
        }
        this.copiedCodeTimer = setTimeout((): void => {
          this.copiedCodeBlockId = '';
          this.copiedCodeTimer = -1;
        }, 1500);
      }
      xopcToast(this.getUIContext(), $r('app.string.chat_copied'));
    } catch (_) {
      xopcToast(this.getUIContext(), $r('app.string.chat_copy_failed'));
    }
  }

  build() {
    Column() {
      Repeat<XopcMarkdownBlock>(this.blocks).each((item: RepeatItem<XopcMarkdownBlock>) => {
        Column() {
        if (this.isBlockHiddenByCollapse(item.index)) {
          // Hidden under a collapsed heading section.
        } else if (item.item.kind === 'math' && this.previewLineLimit <= 0) {
          XopcMathMarkdownView({ textSelectable: this.textSelectable, content: item.item.text, streaming: this.streaming, mathRenderingAllowed: this.mathAllowed,
            onOpenLink: (href: string): void => { this.openInternalLink(href); } })
          Button($r('app.string.chat_copy_formula')).onClick((): void => { this.copyCode(item.item.text); })
        } else if (this.previewLineLimit > 0) {
          XopcMarkdownInline({ textSelectable: this.textSelectable, allowMath: this.mathAllowed, content: item.item.text, headingLevel: item.item.kind === 'heading' ? item.item.level : 0,
            muted: item.item.kind === 'quote', compactReading: this.compactReading, lineLimit: this.blockLines(item.index),
            onOpenLink: (href: string): void => { this.openInternalLink(href); },
            onPreviewTap: (): void => { this.onPreviewTap(); } })
            .width('100%').padding({ left: item.item.kind === 'quote' ? 12 : item.item.kind === 'list' ? Math.min(item.item.level, 6) * 12 : 0 })
        } else if (item.item.kind === 'image') {
          if (!this.inlineNoteImages && isMarkdownGroupedSecondaryImage(this.blocks, item.index)) {
            // Rendered inside the leading consecutive image stack.
          } else if (!this.inlineNoteImages && markdownImageGroupAt(this.blocks, item.index).length > 1) {
            XopcChatImageGrid({
              files: this.groupedImageFiles(item.index),
              gallery: this.groupedImageFiles(item.index),
              conversationId: this.conversationId,
            })
          } else {
            Column() {
              XopcChatMediaView({ file: this.imageFile(item.item), conversationId: this.conversationId,
                noteInlineImage: this.inlineNoteImages, readingImage: !this.inlineNoteImages })
            }.width(this.isCompactImage(item.item) ? 168 : '100%')
          }
        } else if (item.item.kind === 'attachment') {
          if (this.attachmentMediaForBlock(item.item).type === 'audio') {
            XopcChatMediaView({ file: this.attachmentMediaForBlock(item.item), conversationId: this.conversationId, inlineVoice: true })
              .padding({ left: 8, right: 8 }).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.grouped)
          } else {
            XopcChatMediaView({ file: this.attachmentMediaForBlock(item.item), conversationId: this.conversationId, compact: true, compactAvailable: true })
          }
        } else if (item.item.kind === 'callout') {
          Row({ space: 10 }) {
            Column().width(3).height('100%').borderRadius(2).backgroundColor(this.calloutTint(item.item.calloutKind || 'NOTE'))
            SymbolGlyph(this.calloutSymbol(item.item.calloutKind || 'NOTE')).fontSize(17)
              .fontColor([this.calloutTint(item.item.calloutKind || 'NOTE')]).margin({ top: 3 })
            XopcMarkdownInline({ textSelectable: this.textSelectable, allowMath: this.mathAllowed, content: item.item.text,
              compactReading: this.compactReading,
              streaming: this.streaming && item.index === this.blocks.length - 1,
              onReading: this.onReading,
              onPreviewTap: (): void => { this.onBlockTap(item.index); },
              onOpenLink: (href: string): void => { this.openInternalLink(href); } }).layoutWeight(1)
          }.width('100%').padding({ left: 12, right: 14, top: 12, bottom: 12 })
            .borderRadius(this.colors.corner(14)).backgroundColor(this.calloutFill(item.item.calloutKind || 'NOTE'))
            .alignItems(VerticalAlign.Top)
        }
        else if (item.item.kind === 'rule') {
          Column().width('100%').height(1).backgroundColor(this.colors.border)
            .margin({ top: 8, bottom: 8 })
        }
        else if (item.item.kind === 'code' && item.item.language === 'chart') {
          XopcChartMarkdownView({ content: item.item.text, closed: item.item.closed === true,
            onCopy: (source: string): void => { this.copyCode(source); } })
        }
        else if (item.item.kind === 'code') {
          Column() {
            Row() {
              Text(item.item.language || '').fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
              Button(this.copiedCodeBlockId === item.item.id ? $r('app.string.chat_copied') : $r('app.string.chat_copy'))
                .height(44).backgroundColor(Color.Transparent)
                .fontColor(this.copiedCodeBlockId === item.item.id ? this.colors.success : this.colors.accent)
                .clickEffect(xopcClickEffect())
                .onClick((): void => {
                  void this.copyCode(item.item.text, item.item.id);
                })
            }.width('100%')
            Scroll() {
              if (this.streaming) {
                Text(this.codeText(item.item)).fontFamily('monospace').fontSize(14).lineHeight(22)
                  .fontColor(this.colors.foreground).copyOption(this.textSelectable ? CopyOptions.LocalDevice : CopyOptions.None)
              } else {
                Text() {
                  ForEach(
                    markdownCodeHighlightTokens(this.codeText(item.item)),
                    (token: XopcCodeToken, tokenIndex: number) => {
                      Span(token.text)
                        .fontFamily('monospace')
                        .fontSize(14)
                        .fontColor(this.codeTokenColor(token.kind))
                        .fontWeight(token.kind === 'keyword' ? FontWeight.Medium : FontWeight.Normal)
                    },
                    (_token: XopcCodeToken, tokenIndex: number): string => item.item.id + ':' + tokenIndex.toString(),
                  )
                }.lineHeight(22).copyOption(this.textSelectable ? CopyOptions.LocalDevice : CopyOptions.None)
              }
            }.id(MARKDOWN_HORIZONTAL_SCROLL_ID_PREFIX + item.item.id)
              .width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto)
            if (markdownCodePreview(item.item.text).length < item.item.text.length) {
              Button(this.expandedBlocks.has(item.item.id) ? $r('app.string.chat_collapse_content') : $r('app.string.chat_view_more'))
                .height(44).backgroundColor(Color.Transparent).fontColor(this.colors.accent)
                .onClick((): void => { this.toggleBlock(item.item.id); })
            }
          }.padding(12).width('100%').borderRadius(this.colors.corner(8)).backgroundColor(this.colors.grouped)
        } else if (item.item.kind === 'table') {
          Column() {
            if (!this.streaming && (item.item.rows || []).length > 0) {
              Row({ space: 6 }) {
                Blank().layoutWeight(1)
                Button(this.copiedTableBlockId === item.item.id ? $r('app.string.chat_copied') : $r('app.string.chat_copy'))
                  .id('markdown-table-copy-' + item.item.id)
                  .height(34).backgroundColor(Color.Transparent).fontSize(12)
                  .fontColor(this.copiedTableBlockId === item.item.id ? this.colors.success : this.colors.secondary)
                  .clickEffect(xopcClickEffect())
                  .onClick((): void => { void this.copyTable(item.item.rows || [], item.item.id); })
                Button(appSettings.effectiveLanguage().startsWith('zh') ? '全屏' : 'Expand')
                  .id('markdown-table-expand-' + item.item.id)
                  .height(34).backgroundColor(Color.Transparent).fontSize(12)
                  .fontColor(this.colors.secondary)
                  .clickEffect(xopcClickEffect())
                  .onClick((): void => {
                    xopcHaptic('selection');
                    this.tableSheetRows = item.item.rows || [];
                    this.tableSheetRotated = false;
                    this.tableSheetOpen = true;
                  })
              }.width('100%')
            }
          Scroll() {
            Column() {
              Repeat<XopcMarkdownTableRow>(this.tableRows(item.item)).each((row: RepeatItem<XopcMarkdownTableRow>) => {
                Row() {
                  Repeat<XopcMarkdownCell>(row.item.cells).each((cell: RepeatItem<XopcMarkdownCell>) => {
                    XopcMarkdownInline({ textSelectable: this.textSelectable, allowMath: this.mathAllowed, content: cell.item.text, strong: row.item.header, alignment: cell.item.align,
                      compactReading: this.compactReading,
                      onReading: this.onReading,
                      onOpenLink: (href: string): void => { this.openInternalLink(href); } })
                      .width(this.tableColumns.get(item.item.id)?.[cell.index] ?? 64)
                      .padding({ left: MARKDOWN_TABLE_CELL_INSET, right: MARKDOWN_TABLE_CELL_INSET, top: 8, bottom: 8 })
                  }).key((cell: XopcMarkdownCell): string => cell.id)
                }.width('100%').alignItems(VerticalAlign.Top)
                  .backgroundColor(row.item.header ? this.colors.grouped : this.colors.panel)
                  .margin({ bottom: 4 })
              }).key((row: XopcMarkdownTableRow): string => row.id)
            }.width(this.tableColumns.get(item.item.id)?.reduce((total: number, width: number): number => total + width, 0))
          }.id(MARKDOWN_HORIZONTAL_SCROLL_ID_PREFIX + item.item.id)
            .width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Auto)
          if ((item.item.rows || []).length > 40) {
            Button(this.expandedBlocks.has(item.item.id) ? $r('app.string.chat_collapse_content') : $r('app.string.chat_view_more'))
              .height(44).backgroundColor(Color.Transparent).fontColor(this.colors.accent)
              .onClick((): void => { this.toggleBlock(item.item.id); })
          }
          }.width('100%')
        } else if (item.item.kind === 'list' && this.interactiveTasks && this.isTaskBlock(item.item)) {
          Row({ space: 6 }) {
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph(item.item.text.startsWith('☑ ') ? $r('sys.symbol.checkmark_circle_fill') : $r('sys.symbol.circle'))
                .fontSize(20).fontColor([item.item.text.startsWith('☑ ') ? this.colors.accent : this.colors.tertiary])
            }.width(36).height(36).padding(0).backgroundColor(Color.Transparent)
              .accessibilityText(item.item.text.startsWith('☑ ') ? $r('app.string.complete') : $r('app.string.note_checklist'))
              .onClick((): void => {
                this.onToggleTask(this.taskIndexForBlock(item.index), !item.item.text.startsWith('☑ '));
              })
            XopcMarkdownInline({ textSelectable: this.textSelectable, allowMath: this.mathAllowed,
              content: item.item.text.slice(2),
              muted: item.item.text.startsWith('☑ '),
              compactReading: this.compactReading,
              streaming: this.streaming && item.index === this.blocks.length - 1,
              onReading: this.onReading,
              onPreviewTap: (): void => { this.onBlockTap(item.index); },
              onOpenLink: (href: string): void => { this.openInternalLink(href); } }).layoutWeight(1).margin({ top: 5 })
          }.width('100%').alignItems(VerticalAlign.Top).padding({ left: Math.min(item.item.level, 6) * 14 })
        } else if (item.item.kind === 'list') {
          Row() {
            Text(this.listMarker(item.item)).fontSize(16).lineHeight(26)
              .fontColor(this.colors.foreground)
            XopcMarkdownInline({ textSelectable: this.textSelectable, allowMath: this.mathAllowed, content: item.item.text.slice(this.listMarker(item.item).length),
              compactReading: this.compactReading,
              streaming: this.streaming && item.index === this.blocks.length - 1,
              onReading: this.onReading,
              onPreviewTap: (): void => { this.onBlockTap(item.index); },
              onOpenLink: (href: string): void => { this.openInternalLink(href); } }).layoutWeight(1)
          }.width('100%').alignItems(VerticalAlign.Top).padding({ left: Math.min(item.item.level, 6) * 12 })
        } else if (item.item.kind === 'heading' && this.collapsibleHeadings) {
          Row({ space: 4 }) {
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph(this.collapsedHeadingIndices.includes(item.index) ? $r('sys.symbol.chevron_right') : $r('sys.symbol.chevron_down'))
                .fontSize(13).fontColor([this.colors.tertiary])
            }.width(28).height(28).padding(0).backgroundColor(Color.Transparent)
              .margin({ top: item.item.level === 1 ? 3 : 1 })
              .onClick((): void => { this.toggleHeadingCollapse(item.index); })
            XopcMarkdownInline({ textSelectable: this.textSelectable, allowMath: this.mathAllowed, content: item.item.text, headingLevel: item.item.level,
              compactReading: this.compactReading,
              streaming: this.streaming && item.index === this.blocks.length - 1,
              onReading: this.onReading,
              onPreviewTap: (): void => { this.onBlockTap(item.index); },
              onOpenLink: (href: string): void => { this.openInternalLink(href); } }).layoutWeight(1)
          }.width('100%').alignItems(VerticalAlign.Top)
        } else if (item.item.kind === 'quote') {
          Row({ space: 10 }) {
            Column().width(3).constraintSize({ minHeight: 22 }).borderRadius(2).backgroundColor(this.colors.border)
            XopcMarkdownInline({ textSelectable: this.textSelectable, allowMath: this.mathAllowed, content: item.item.text, muted: true,
              compactReading: this.compactReading,
              streaming: this.streaming && item.index === this.blocks.length - 1,
              onReading: this.onReading,
              onPreviewTap: (): void => { this.onBlockTap(item.index); },
              onOpenLink: (href: string): void => { this.openInternalLink(href); } }).layoutWeight(1)
          }.width('100%').padding({ left: 10, right: 12, top: 8, bottom: 8 })
            .borderRadius(this.colors.corner(10)).backgroundColor(this.colors.grouped).alignItems(VerticalAlign.Top)
        } else { XopcMarkdownInline({ textSelectable: this.textSelectable, allowMath: this.mathAllowed, content: item.item.text, headingLevel: item.item.kind === 'heading' ? item.item.level : 0, muted: item.item.kind === 'quote',
          compactReading: this.compactReading,
          streaming: this.streaming && item.index === this.blocks.length - 1,
          onReading: this.onReading,
          onPreviewTap: (): void => { this.onBlockTap(item.index); },
          onOpenLink: (href: string): void => { this.openInternalLink(href); } }).width('100%').padding({ left: item.item.kind === 'quote' ? 12 : item.item.kind === 'list' ? Math.min(item.item.level, 6) * 12 : 0 }) }
        }.id(this.noteReaderPrefix ? this.noteReaderPrefix + item.index.toString() : '')
          .backgroundColor(this.noteReaderTarget === item.index ? this.colors.accentSoft : Color.Transparent)
          .width('100%').margin({ top: this.isBlockHiddenByCollapse(item.index) ? 0 : this.blockGap(item.index) }).alignItems(HorizontalAlign.Start)
      }).key((block: XopcMarkdownBlock): string => block.id)
      if (this.linkedFile) {
        XopcChatMediaView({ file: this.linkedFile, conversationId: this.conversationId, previewOnly: true, previewRequest: this.previewRequest })
          .height(0)
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
      .onSizeChange((_before: SizeOptions, after: SizeOptions): void => {
        const viewport = Number(after.width ?? 0);
        if (viewport !== this.tableViewport) this.tableViewport = viewport;
      })
      .bindSheet($$this.tableSheetOpen, this.fullScreenTableSheet, xopcSheetOptions('immersive', {
        height: '92%',
        dragBar: true,
        onDisappear: (): void => { this.tableSheetRotated = false; },
      }))
  }
}
