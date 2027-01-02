import { common } from '@kit.AbilityKit';
import { agentDisplayName } from '../common/agentPresentation';
import { MAX_ATTACHMENTS } from '../common/attachments';
import {
  CHAT_MESSAGE_MAX_WIDTH,
  chatAssistantBubbleWidth,
  chatHasAssistantCardContent,
  chatStandardUserBubbleWidth,
  chatUserHasImages,
  chatUserImageOnly,
} from '../common/chatBubbleLayout';
import { extractMarkdownCodeBlocks } from '../common/chatDisplay';
import { chatStageStatus } from '../common/chatLiveActivity';
import { chatAnswerText } from '../common/chatRichContent';
import {
  COMPOSER_ADD_ACTION_SIZE_VP,
  COMPOSER_INPUT_MAX,
  COMPOSER_INPUT_MIN,
  ROOT_DOCK_HORIZONTAL_PADDING_VP,
  ROOT_DOCK_KEYBOARD_SPACING_VP,
  ROOT_DOCK_TOP_PADDING_VP,
  composerExpanded,
  composerHasPayload,
} from '../common/composerLayout';
import { xopcConfirmDialog, xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { xopcHaptic } from '../common/haptics';
import { XopcMessageMenuPoint, XopcMessageMenuRect } from '../common/messageMenuPlacement';
import { xopcClickEffect } from '../common/motionTokens';
import {
  formatSideChatRemaining,
  isSideChatExpiringSoon,
  sideChatIsRunning,
  sideChatPillTitle,
  sideChatRemainingMs,
  sideChatSelectionSummary,
  toClarificationModel,
} from '../common/sideChatState';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { userErrorMessage } from '../common/userError';
import {
  XopcChatAgent,
  XopcChatAttachment,
  XopcChatModel,
  XopcChatPreviewSurface,
  XopcChatRow,
} from '../model/chat';
import { chatPreviewSurfaces } from '../common/chatRichUi';
import { XopcClarificationCommand } from '../model/clarification';
import { XopcSideChatView } from '../model/sideChat';
import { pickChatAttachment } from '../service/chatAttachmentPicker';
import { copyChatMessage, saveChatMessage } from '../service/chatMessageActions';
import { pickChatPhoto } from '../service/chatPhotoPicker';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { sideChatStore, XopcSideChatStore } from '../viewmodel/sideChatStore';
import {
  XopcChatComposerSendButton,
  XopcChatComposerShell,
  XopcChatComposerStopButton,
  XopcChatDraftAttachmentStrip,
} from './ChatComposerShared';
import { XopcChatMessageContent } from './ChatMessageContent';
import { ChatPreviewPanel } from './ChatPreviewPanel';
import { XopcChatTextSelectionSheet } from './ChatSelectableText';
import { XopcChatStepsView } from './ChatStepsView';
import { XopcClarificationCard } from './ClarificationCard';
import { XopcSideChatSettingsSheet } from './SideChatSettingsSheet';
import { XopcChatComplianceNotice } from './ComplianceDisclosure';
import { XopcMessageMenuOverlay } from './ui/XopcMessageMenuOverlay';

@ComponentV2
export struct XopcSideChatSheet {
  @Local colors: XopcThemeColors = appThemeColors;
  @Local layout: XopcLayoutState = layoutState;
  @Local store: XopcSideChatStore = sideChatStore;
  @Param sideChatId: string = '';
  @Param parentConversationId: string = '';
  @Param agents: XopcChatAgent[] = [];
  @Param models: XopcChatModel[] = [];
  @Event onCollapse: () => void = (): void => {};
  @Event onQuoteToMainChat: (text: string) => void = (_text: string): void => {};
  @Event onOpenPromotedChat: (conversationId: string) => void = (_conversationId: string): void => {};

  @Local settingsOpen: boolean = false;
  @Local textSelectionOpen: boolean = false;
  @Local openMenuRowId: string = '';
  @Local menuAnchor: XopcMessageMenuRect = { left: 0, top: 0, right: 0, bottom: 0 };
  @Local menuContainerWidth: number = 360;
  @Local menuContainerHeight: number = 720;
  @Local menuViewportTop: number = 52;
  @Local menuViewportBottom: number = 640;
  @Local menuTapPoint: XopcMessageMenuPoint | undefined = undefined;
  private menuTouchRowId: string = '';
  private menuTouchX: number = 0;
  private menuTouchY: number = 0;
  private menuTouchAt: number = 0;
  @Local textSelectionSource: string = '';
  @Local selectionExpanded: boolean = false;
  @Local clarifySubmitting: boolean = false;
  @Local clarifyError: string = '';
  @Local nowMs: number = Date.now();
  @Local recreating: boolean = false;
  @Local composerFocused: boolean = false;
  @Local followBottom: boolean = true;
  private scroller: Scroller = new Scroller();
  private tickTimer: number = -1;
  private scrollTimer: number = -1;

  aboutToAppear(): void {
    this.tickTimer = setInterval((): void => { this.nowMs = Date.now(); }, 30000);
  }

  aboutToDisappear(): void {
    if (this.tickTimer !== -1) {
      clearInterval(this.tickTimer);
      this.tickTimer = -1;
    }
    if (this.scrollTimer !== -1) {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = -1;
    }
  }

  @Computed get isZh(): boolean { return appSettings.effectiveLanguage().startsWith('zh'); }

  @Computed get item(): XopcSideChatView | undefined {
    const _rev = this.store.revision;
    if (_rev < 0 || !this.sideChatId) return undefined;
    return this.store.getItem(this.sideChatId);
  }

  @Computed get siblingItems(): XopcSideChatView[] {
    const _rev = this.store.revision;
    if (_rev < 0) return [];
    return this.store.itemsForParent(this.parentConversationId);
  }

  @Computed get rows(): XopcChatRow[] {
    const _rev = this.store.revision;
    if (_rev < 0 || !this.sideChatId) return [];
    return this.store.rowsFor(this.sideChatId);
  }

  @Computed get draftText(): string {
    const _rev = this.store.revision;
    if (_rev < 0 || !this.sideChatId) return '';
    return this.store.draftFor(this.sideChatId).text;
  }

  @Computed get draftAttachments(): XopcChatAttachment[] {
    const _rev = this.store.revision;
    if (_rev < 0 || !this.sideChatId) return [];
    return this.store.draftFor(this.sideChatId).attachments;
  }

  @Computed get isRunning(): boolean {
    return this.item ? sideChatIsRunning(this.item) : false;
  }

  @Computed get isPromoting(): boolean {
    const _rev = this.store.revision;
    if (_rev < 0 || !this.sideChatId) return false;
    return this.store.isPromoting(this.sideChatId);
  }

  @Computed get isPromoteBusy(): boolean {
    const _rev = this.store.revision;
    if (_rev < 0 || !this.sideChatId) return false;
    return this.store.isBusyForPromote(this.sideChatId);
  }

  @Computed get hasMessages(): boolean {
    const _rev = this.store.revision;
    if (_rev < 0 || !this.sideChatId) return false;
    return this.store.hasMessages(this.sideChatId);
  }

  @Computed get showSavePill(): boolean {
    if (!this.item || !!this.endedReason || !this.hasMessages) return false;
    return !(this.store.isSending(this.sideChatId) && this.item.messageCount === 0);
  }

  @Computed get canSaveNow(): boolean {
    return this.showSavePill && !this.isPromoteBusy && !this.isPromoting;
  }

  @Computed get endedReason(): string {
    const _rev = this.store.revision;
    if (_rev < 0 || !this.sideChatId) return '';
    return this.store.endedReason(this.sideChatId) || '';
  }

  @Computed get showExpiringWarning(): boolean {
    if (!this.item || !!this.endedReason) return false;
    return isSideChatExpiringSoon(this.item, this.nowMs, this.store.clockOffsetMs);
  }

  @Computed get selectionSummary(): string {
    const selections = this.item?.context?.selections || [];
    if (selections.length === 0) return '';
    return sideChatSelectionSummary(selections[0]);
  }

  @Computed get hasPayload(): boolean {
    return composerHasPayload(this.draftText, this.draftAttachments.length, 0);
  }

  @Computed get expandedComposer(): boolean {
    return this.composerFocused || composerExpanded(this.draftText, this.draftAttachments.length, 0, false);
  }

  @Computed get hasLiveRow(): boolean {
    return this.rows.some((row: XopcChatRow): boolean => row.role === 'assistant' && row.live === true);
  }

  @Computed get scrollTailSignature(): string {
    const last = this.rows.length > 0 ? this.rows[this.rows.length - 1] : undefined;
    const textLen = last ? (last.role === 'assistant' ? chatAnswerText(last).length : last.text.length) : 0;
    return this.sideChatId + ':' + this.rows.length.toString() + ':' + (last?.id || '') + ':' + textLen.toString()
      + ':' + (this.isRunning ? '1' : '0');
  }

  @Monitor('scrollTailSignature')
  onTailChanged(): void {
    if (!this.followBottom) return;
    if (this.scrollTimer !== -1) clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout((): void => {
      this.scrollTimer = -1;
      if (this.followBottom) {
        this.scroller.scrollEdge(Edge.Bottom);
      }
    }, 32);
  }

  @Monitor('sideChatId')
  onSideChatSwitched(): void {
    this.followBottom = true;
    this.openMenuRowId = '';
  }

  private activeAgent(): XopcChatAgent | undefined {
    const id = this.item?.config?.agentId || 'main';
    return this.agents.find((entry: XopcChatAgent): boolean => entry.id === id);
  }

  private activeAgentId(): string {
    return this.activeAgent()?.id || this.item?.config?.agentId || 'main';
  }

  private activeAgentAppearance(): string {
    const agent = this.activeAgent();
    if (agent?.avatar?.startsWith('xopc:loopi:')) return agent.avatar.endsWith(':care') ? 'loopi-care' : 'loopi';
    return 'configured';
  }

  private activeAgentFallbackLabel(): string {
    const agent = this.activeAgent();
    if (!agent) return this.activeAgentId();
    const label = agentDisplayName(agent);
    if (typeof label === 'string') return label;
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(label) ?? this.activeAgentId();
  }

  private userBubbleWidth(row: XopcChatRow): string {
    const context = this.getUIContext();
    return chatStandardUserBubbleWidth(
      row,
      row.text,
      (line: string): number => context.px2vp(context.getMeasureUtils().measureText({ textContent: line, fontSize: 16 })),
    );
  }

  private assistantBubbleWidth(row: XopcChatRow): string {
    const context = this.getUIContext();
    return chatAssistantBubbleWidth(
      row,
      (text: string): number => context.getMeasureUtils().measureText({ textContent: text, fontSize: 16 }),
      (px: number): number => context.px2vp(px),
    );
  }

  private dismissKeyboard(): void {
    try {
      this.getUIContext().getFocusController().clearFocus();
    } catch (_) {}
  }

  private async handleSend(): Promise<void> {
    if (!this.sideChatId || !this.hasPayload || this.isPromoting) return;
    this.followBottom = true;
    const sent = await this.store.sendMessage(this.sideChatId);
    if (sent) {
      setTimeout((): void => { this.scroller.scrollEdge(Edge.Bottom); }, 60);
    }
  }

  private async handleAttach(kind: 'photos' | 'document'): Promise<void> {
    if (!this.sideChatId || this.isPromoting || this.draftAttachments.length >= MAX_ATTACHMENTS) return;
    this.dismissKeyboard();
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    if (!context) return;
    try {
      const file = kind === 'photos' ? await pickChatPhoto(context, this.draftAttachments, false)
        : await pickChatAttachment(context, this.draftAttachments);
      if (file) this.store.setDraftAttachments(this.sideChatId, this.draftAttachments.concat([file]));
    } catch (error) {
      xopcToast(this.getUIContext(), userErrorMessage((error as Error).message));
    }
  }

  private async handleClarifyRespond(command: XopcClarificationCommand): Promise<void> {
    const clarify = this.item?.clarification;
    if (!clarify || this.clarifySubmitting) return;
    this.clarifySubmitting = true;
    this.clarifyError = '';
    try {
      await this.store.answerClarification(this.sideChatId, clarify.requestId, command);
    } catch (error) {
      this.clarifyError = (error as Error)?.message || (this.isZh ? '提交失败，请重试' : 'Failed to submit');
    } finally {
      this.clarifySubmitting = false;
    }
  }

  private async handleRecreate(): Promise<void> {
    if (!this.sideChatId || this.recreating) return;
    this.recreating = true;
    try {
      await this.store.recreateFromEnded(this.sideChatId);
    } catch (error) {
      xopcToast(this.getUIContext(), (error as Error)?.message || (this.isZh ? '创建失败' : 'Failed to create'));
    } finally {
      this.recreating = false;
    }
  }

  private async handleRequestPromote(): Promise<void> {
    if (!this.sideChatId || this.isPromoting) return;
    if (this.isPromoteBusy) {
      xopcToast(this.getUIContext(), $r('app.string.side_chat_save_busy'));
      return;
    }
    if (!this.hasMessages) {
      xopcToast(this.getUIContext(), $r('app.string.side_chat_save_empty'));
      return;
    }
    if (this.store.hasDraft(this.sideChatId)) {
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.side_chat_save_draft_title'),
        message: $r('app.string.side_chat_save_draft_desc'),
        confirmLabel: $r('app.string.side_chat_save_draft_action'),
      });
      if (!confirmed) return;
    }
    const conversationId = await this.store.promote(this.sideChatId);
    if (conversationId) {
      xopcToast(this.getUIContext(), $r('app.string.side_chat_saved_title'));
    } else if (!this.store.endedReason(this.sideChatId)) {
      xopcToast(this.getUIContext(), $r('app.string.side_chat_save_failed'));
    }
  }

  @Builder
  private saveAsChatPillOverlay() {
    if (this.showSavePill) {
      Button({ type: ButtonType.Capsule }) {
        Row({ space: 6 }) {
          if (this.isPromoting) {
            LoadingProgress().width(14).height(14).color(this.colors.secondary)
          } else {
            SymbolGlyph($r('sys.symbol.square_and_arrow_down'))
              .fontSize(13)
              .fontColor([this.canSaveNow ? this.colors.foreground : this.colors.secondary])
          }
          Text(this.isPromoting ? $r('app.string.side_chat_saving_chat') : $r('app.string.side_chat_save_short'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.canSaveNow ? this.colors.foreground : this.colors.secondary)
        }.alignItems(VerticalAlign.Center)
      }
      .id('side-chat-save-pill')
      .height(32)
      .padding({ left: 11, right: 11 })
      .margin({ top: 8, right: 12 })
      .backgroundColor(this.colors.panel)
      .opacity(this.canSaveNow ? 1 : 0.65)
      .enabled(!this.isPromoting)
      .clickEffect(xopcClickEffect())
      .accessibilityText($r('app.string.side_chat_save_short'))
      .onClick((): void => { void this.handleRequestPromote(); })
    }
  }

  @Builder
  private switcherMenu() {
    Menu() {
      ForEach(this.siblingItems, (entry: XopcSideChatView, index: number) => {
        MenuItem({ content: sideChatPillTitle(entry, this.isZh, index + 1, 20) })
          .onClick((): void => { this.store.openSheet(entry.id); })
      }, (entry: XopcSideChatView): string => entry.id)
    }
  }

  @Builder
  private sidePopoverQuickBtn(label: ResourceStr, symbol: Resource, onSelect: () => void) {
    Column({ space: 4 }) {
      SymbolGlyph(symbol).fontSize(17).fontColor([this.colors.foreground])
      Text(label).fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
    }
      .layoutWeight(1)
      .padding({ top: 8, bottom: 7, left: 4, right: 4 })
      .alignItems(HorizontalAlign.Center)
      .onClick((): void => {
        this.openMenuRowId = '';
        onSelect();
      })
  }

  @Builder
  private sidePopoverListItem(label: ResourceStr, symbol: Resource, destructive: boolean, onSelect: () => void) {
    Row({ space: 12 }) {
      Text(label).fontSize(14).fontColor(destructive ? this.colors.danger : this.colors.foreground)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
      SymbolGlyph(symbol).fontSize(16).fontColor([destructive ? this.colors.danger : this.colors.secondary])
    }
      .width('100%').constraintSize({ minHeight: 42 }).padding({ left: 14, right: 14, top: 9, bottom: 9 })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        this.openMenuRowId = '';
        onSelect();
      })
  }

  private canOpenSideRowMenu(row: XopcChatRow): boolean {
    if (row.role === 'user') return !!row.text;
    return !!chatAnswerText(row) || (this.isRunning && !this.store.isStopping(this.sideChatId) && !!row.live);
  }

  @Computed get activeMenuRow(): XopcChatRow | undefined {
    if (!this.openMenuRowId) return undefined;
    for (let i = 0; i < this.rows.length; i++) {
      if (this.rows[i].id === this.openMenuRowId) {
        return this.canOpenSideRowMenu(this.rows[i]) ? this.rows[i] : undefined;
      }
    }
    return undefined;
  }

  @Monitor('activeMenuRow')
  onActiveMenuRowChanged(): void {
    if (this.openMenuRowId && !this.activeMenuRow) {
      this.openMenuRowId = '';
    }
  }

  private recordSideMenuTouch(rowId: string, event: TouchEvent): void {
    const touch = event.touches[0];
    if (!touch) return;
    if (event.type === TouchType.Down) {
      this.menuTouchRowId = rowId;
      this.menuTouchX = touch.windowX;
      this.menuTouchY = touch.windowY;
      this.menuTouchAt = Date.now();
    } else if (event.type === TouchType.Move && this.menuTouchRowId === rowId) {
      const dx = touch.windowX - this.menuTouchX;
      const dy = touch.windowY - this.menuTouchY;
      if (Math.hypot(dx, dy) > 10) {
        this.menuTouchRowId = '';
        this.menuTouchAt = 0;
      }
    }
  }

  private estimatedSideMenuHeight(row: XopcChatRow): number {
    if (row.role === 'user') return row.text ? 116 : 64;
    const answer = chatAnswerText(row);
    const hasQuick = !!answer;
    let listCount = answer ? 2 : 0; // select + save
    if (extractMarkdownCodeBlocks(answer)) listCount += 1;
    if (this.isRunning && !this.store.isStopping(this.sideChatId) && row.live) listCount += 1;
    return (hasQuick ? 62 : 0) + listCount * 42 + 12;
  }

  private openSideRowMenu(row: XopcChatRow, fromLongPress: boolean): void {
    if (this.composerFocused) {
      this.composerFocused = false;
      this.getUIContext().getFocusController().clearFocus();
      if (!fromLongPress) return;
    }
    if (!this.canOpenSideRowMenu(row)) return;
    const ui = this.getUIContext();
    const components = ui.getComponentUtils();
    const root = components.getRectangleById('side-chat-root');
    const rootX = ui.px2vp(root.windowOffset.x);
    const rootY = ui.px2vp(root.windowOffset.y);
    const containerW: number = root.size.width > 0 ? ui.px2vp(root.size.width) : 360;
    const containerH: number = root.size.height > 0 ? ui.px2vp(root.size.height) : 720;
    this.menuContainerWidth = containerW > 0 ? containerW : 360;
    this.menuContainerHeight = containerH > 0 ? containerH : 720;

    const viewport = components.getRectangleById('side-chat-scroll-viewport');
    if (viewport.size.height > 0) {
      this.menuViewportTop = ui.px2vp(viewport.windowOffset.y) - rootY;
      this.menuViewportBottom = this.menuViewportTop + ui.px2vp(viewport.size.height);
    } else {
      this.menuViewportTop = 52;
      this.menuViewportBottom = Math.max(180, this.menuContainerHeight - 80);
    }

    const bubbleId = row.role === 'user' ? ('side-chat-user-bubble-' + row.id) : ('side-chat-assistant-card-' + row.id);
    const bubble = components.getRectangleById(bubbleId);
    if (bubble.size.width > 0 && bubble.size.height > 0) {
      const left = ui.px2vp(bubble.windowOffset.x) - rootX;
      const top = ui.px2vp(bubble.windowOffset.y) - rootY;
      this.menuAnchor = {
        left,
        top,
        right: left + ui.px2vp(bubble.size.width),
        bottom: top + ui.px2vp(bubble.size.height),
      };
    } else {
      this.menuAnchor = { left: 0, top: 0, right: 0, bottom: 0 };
    }

    if (this.menuTouchRowId === row.id
      && Date.now() - this.menuTouchAt < 1200
      && (this.menuTouchX > 0 || this.menuTouchY > 0)) {
      this.menuTapPoint = { x: this.menuTouchX - rootX, y: this.menuTouchY - rootY };
    } else {
      this.menuTapPoint = undefined;
    }
    this.menuTouchRowId = '';
    this.menuTouchAt = 0;
    if (fromLongPress) {
      xopcHaptic('light');
    }
    this.openMenuRowId = row.id;
  }

  @Builder
  private activeSideMenuContent() {
    if (this.activeMenuRow) {
      if (this.activeMenuRow.role === 'user') {
        this.userRowMenu(this.activeMenuRow)
      } else {
        this.assistantRowMenu(this.activeMenuRow)
      }
    }
  }

  @Builder
  private userRowMenu(row: XopcChatRow) {
    Column() {
      if (row.text) {
        Row({ space: 2 }) {
          this.sidePopoverQuickBtn($r('app.string.chat_copy'), $r('sys.symbol.doc_plaintext'), (): void => {
            void copyChatMessage(row.text).then((): void => { xopcToast(this.getUIContext(), $r('app.string.chat_copied')); });
          })
        }.width('100%').padding({ left: 6, right: 6, top: 6, bottom: 6 })
        Column().width('calc(100% - 20vp)').height(0.5).backgroundColor(this.colors.border).opacity(0.6)
        this.sidePopoverListItem($r('app.string.chat_select_text'), $r('sys.symbol.doc_text'), false, (): void => {
          this.textSelectionSource = row.text;
          this.textSelectionOpen = true;
        })
      }
    }.width('100%').padding({ bottom: 4 })
  }

  @Builder
  private assistantRowMenu(row: XopcChatRow) {
    Column() {
      if (chatAnswerText(row)) {
        Row({ space: 2 }) {
          this.sidePopoverQuickBtn($r('app.string.chat_copy'), $r('sys.symbol.doc_plaintext'), (): void => {
            const text = chatAnswerText(row);
            if (text) void copyChatMessage(text).then((): void => { xopcToast(this.getUIContext(), $r('app.string.chat_copied')); });
          })
          this.sidePopoverQuickBtn($r('app.string.side_chat_quote_to_main'), $r('sys.symbol.arrowshape_turn_up_left'), (): void => {
            const text = chatAnswerText(row);
            if (text) {
              this.onQuoteToMainChat(text);
              this.onCollapse();
            }
          })
        }.width('100%').padding({ left: 6, right: 6, top: 6, bottom: 6 })
        Column().width('calc(100% - 20vp)').height(0.5).backgroundColor(this.colors.border).opacity(0.6)
        this.sidePopoverListItem($r('app.string.chat_select_text'), $r('sys.symbol.doc_text'), false, (): void => {
          const text = chatAnswerText(row);
          if (text) {
            this.textSelectionSource = text;
            this.textSelectionOpen = true;
          }
        })
        this.sidePopoverListItem($r('app.string.chat_save_note'), $r('sys.symbol.bookmark'), false, (): void => {
          const text = chatAnswerText(row);
          if (text) {
            void saveChatMessage(text).then((): void => {
              xopcToast(this.getUIContext(), $r('app.string.chat_saved_note'));
            }).catch((error: Error): void => {
              xopcToast(this.getUIContext(), userErrorMessage(error.message, 'save'));
            });
          }
        })
        if (extractMarkdownCodeBlocks(chatAnswerText(row))) {
          this.sidePopoverListItem($r('app.string.chat_copy_code'), $r('sys.symbol.doc_plaintext'), false, (): void => {
            const code = extractMarkdownCodeBlocks(chatAnswerText(row));
            if (code) void copyChatMessage(code).then((): void => { xopcToast(this.getUIContext(), $r('app.string.chat_copied')); });
          })
        }
      }
      if (this.isRunning && !this.store.isStopping(this.sideChatId) && row.live) {
        if (chatAnswerText(row)) {
          Column().width('calc(100% - 20vp)').height(0.5).backgroundColor(this.colors.border).opacity(0.6)
        }
        this.sidePopoverListItem($r('app.string.stop'), $r('sys.symbol.xmark_circle'), true, (): void => {
          void this.store.abortRun(this.sideChatId);
        })
      }
    }.width('100%').padding({ bottom: 4 })
  }

  @Builder
  private composerAttachButton() {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r('sys.symbol.plus'))
        .fontSize(22)
        .fontColor([this.colors.light ? this.colors.secondary : this.colors.foreground])
    }.id('side-chat-attach').width(COMPOSER_ADD_ACTION_SIZE_VP).height(COMPOSER_ADD_ACTION_SIZE_VP).padding(0)
      .backgroundColor(Color.Transparent)
      .accessibilityText($r('app.string.add_attachment'))
      .enabled(this.draftAttachments.length < MAX_ATTACHMENTS && !this.store.isSending(this.sideChatId) && !this.isPromoting)
      .bindMenu([
        { value: this.isZh ? '照片' : 'Photos', action: (): void => { void this.handleAttach('photos'); } },
        { value: this.isZh ? '本地文件' : 'Local files', action: (): void => { void this.handleAttach('document'); } },
      ])
  }

  @Builder
  private composerRightActions() {
    Row({ space: 4 }) {
      if (!this.hasPayload && this.isRunning && !this.item?.clarification && !this.isPromoting) {
        XopcChatComposerStopButton({
          buttonId: 'side-chat-stop',
          stopping: this.store.isStopping(this.sideChatId),
          onStop: (): void => { void this.store.abortRun(this.sideChatId); },
        })
      } else {
        XopcChatComposerSendButton({
          buttonId: 'side-chat-send',
          buttonEnabled: this.hasPayload && !this.isPromoting,
          dimmedWhenDisabled: true,
          onSend: (): void => { void this.handleSend(); },
        })
      }
    }
  }

  @Builder
  private composerHeader() {
    if (this.draftAttachments.length > 0) {
      XopcChatDraftAttachmentStrip({
        attachments: this.draftAttachments,
        conversationId: this.sideChatId,
        disabled: this.store.isSending(this.sideChatId),
        idPrefix: 'side-chat-composer',
        onRemove: (idx: number): void => {
          const next = this.draftAttachments.filter((_a: XopcChatAttachment, i: number): boolean => i !== idx);
          this.store.setDraftAttachments(this.sideChatId, next);
        },
      })
    }
  }

  @Builder
  private composerInputSlot() {
    TextArea({
      text: this.draftText,
      placeholder: $r('app.string.side_chat_input_placeholder'),
    })
      .id('side-chat-composer-input')
      .width('100%')
      .constraintSize({
        minHeight: COMPOSER_INPUT_MIN,
        maxHeight: this.expandedComposer ? COMPOSER_INPUT_MAX : COMPOSER_INPUT_MIN,
      })
      .padding({
        left: 4,
        right: 4,
        top: this.expandedComposer ? 5 : 10,
        bottom: this.expandedComposer ? 5 : 10,
      })
      .lineHeight(20)
      .backgroundColor(Color.Transparent)
      .fontSize(16)
      .fontColor(this.colors.foreground)
      .placeholderColor(this.colors.light ? this.colors.tertiary : this.colors.chat.secondary)
      .onEditChange((editing: boolean): void => { this.composerFocused = editing; })
      .onChange((value: string): void => { this.store.setDraftText(this.sideChatId, value); })
  }

  @Builder
  private settingsSheetBuilder() {
    XopcSideChatSettingsSheet({
      sideChatId: this.sideChatId,
      parentConversationId: this.parentConversationId,
      quotaMode: false,
      agents: this.agents,
      models: this.models,
      onClose: (): void => { this.settingsOpen = false; },
      onOpenSideChat: (id: string): void => { this.store.openSheet(id); },
      onPromoted: (_conversationId: string): void => {
        this.settingsOpen = false;
      },
    })
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
    Column() {
      // Top Header: Left collapse | Center title (+ temp badge & optional sibling switcher) | Right Settings button
      Row({ space: 8 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(20).fontColor([this.colors.foreground])
        }.id('side-chat-collapse').width(40).height(40).padding(0).backgroundColor(this.colors.panel)
          .accessibilityText($r('app.string.side_chat_collapse'))
          .clickEffect(xopcClickEffect())
          .onClick((): void => { this.onCollapse(); })

        if (this.siblingItems.length > 1) {
          Row({ space: 6 }) {
            Text(this.item ? sideChatPillTitle(this.item, this.isZh, 1, 14) : $r('app.string.side_chat_title'))
              .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '64%' })
            Text($r('app.string.side_chat_temp_badge'))
              .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(8)
              .backgroundColor(this.colors.panel)
            SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(11).fontColor([this.colors.secondary])
          }.layoutWeight(1).justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
            .bindMenu(this.switcherMenu)
        } else {
          Row({ space: 6 }) {
            Text(this.item ? sideChatPillTitle(this.item, this.isZh, 1, 16) : $r('app.string.side_chat_title'))
              .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '72%' })
            Text($r('app.string.side_chat_temp_badge'))
              .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(8)
              .backgroundColor(this.colors.panel)
          }.layoutWeight(1).justifyContent(FlexAlign.Center).alignItems(VerticalAlign.Center)
        }

        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.gearshape')).fontSize(20).fontColor([this.colors.foreground])
        }.id('side-chat-settings-button').width(40).height(40).padding(0).backgroundColor(this.colors.panel)
          .accessibilityText($r('app.string.side_chat_settings_title'))
          .clickEffect(xopcClickEffect())
          .onClick((): void => { this.settingsOpen = true; })
          .bindSheet($$this.settingsOpen, this.settingsSheetBuilder, xopcSheetOptions('medium', {
            onDisappear: (): void => { this.settingsOpen = false; },
          }))
      }.width('100%').height(52).padding({ left: 12, right: 12 }).alignItems(VerticalAlign.Center)

      Column().width('100%').height(0.5).backgroundColor(this.colors.border)

      // Optional Selection Context Anchor
      if (this.selectionSummary) {
        Column() {
          Row({ space: 6 }) {
            SymbolGlyph($r('sys.symbol.ellipsis_bubble')).fontSize(13).fontColor([this.colors.accent])
            Text(this.selectionSummary)
              .fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
              .maxLines(this.selectionExpanded ? 8 : 1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 8 }).alignItems(VerticalAlign.Top)
            .backgroundColor(this.colors.panel)
            .onClick((): void => { this.selectionExpanded = !this.selectionExpanded; })
          Column().width('100%').height(0.5).backgroundColor(this.colors.border)
        }.width('100%')
      }

      // Message Stream aligned with main chat (XopcChatMessageContent + XopcChatStepsView)
      Scroll(this.scroller) {
        if (this.rows.length === 0 && !this.isRunning && !this.endedReason) {
          Column({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.ellipsis_bubble')).fontSize(32).fontColor([this.colors.tertiary])
            Text($r('app.string.side_chat_title')).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            Text($r('app.string.side_chat_empty_desc')).fontSize(13).fontColor(this.colors.secondary).textAlign(TextAlign.Center)
            Text($r('app.string.side_chat_temp_desc')).fontSize(12).fontColor(this.colors.tertiary).textAlign(TextAlign.Center)
              .constraintSize({ maxWidth: 280 }).lineHeight(18)
          }.width('100%').padding({ top: 72, left: 24, right: 24 }).alignItems(HorizontalAlign.Center)
        } else {
          Column({ space: 16 }) {
            ForEach(this.rows, (row: XopcChatRow) => {
              if (row.role === 'user') {
                Row() {
                  Column() {
                    XopcChatMessageContent({
                      row,
                      conversationId: this.sideChatId,
                      reasoning: 'on',
                      connection: 'connected',
                      showWaiting: false,
                      showFailure: false,
                      textSelectable: false,
                    })
                  }.id('side-chat-user-bubble-' + row.id)
                    .width(this.userBubbleWidth(row))
                    .constraintSize({ minWidth: 44, maxWidth: CHAT_MESSAGE_MAX_WIDTH })
                    .padding(chatUserHasImages(row) ? 0 : { left: 14, right: 14, top: 11, bottom: 11 })
                    .alignItems(HorizontalAlign.Start)
                    .backgroundColor(chatUserImageOnly(row) ? Color.Transparent : this.colors.chat.bubble)
                    .borderRadius(this.colors.corner(18))
                    .scale(this.openMenuRowId === row.id && !this.layout.reduceMotion
                      ? { x: 1.012, y: 1.012 } : { x: 1, y: 1 })
                    .onTouch((event: TouchEvent): void => {
                      this.recordSideMenuTouch(row.id, event);
                    })
                    .onClick((): void => {
                      this.openSideRowMenu(row, false);
                    })
                    .gesture(LongPressGesture({ duration: 350 }).onAction((): void => {
                      this.openSideRowMenu(row, true);
                    }))
                }.width('100%').justifyContent(FlexAlign.End)
              } else if (row.role === 'assistant') {
                Column({ space: 2 }) {
                  if (chatHasAssistantCardContent(row, true)) {
                    Column() {
                      Column() {
                        XopcChatMessageContent({
                          row,
                          conversationId: this.sideChatId,
                          reasoning: 'on',
                          connection: 'connected',
                          showWaiting: false,
                          showFailure: true,
                          excludeChatPreviews: true,
                          textSelectable: false,
                          animateStreaming: row.live === true && this.followBottom && !this.layout.reduceMotion,
                          onReading: (): void => {
                            if (this.isRunning) this.followBottom = false;
                          },
                        })
                      }.id('side-chat-assistant-card-' + row.id)
                        .width(this.assistantBubbleWidth(row))
                        .constraintSize({ maxWidth: '100%' })
                        .alignItems(HorizontalAlign.Start)
                        .padding({ left: 14, right: 14, top: 13, bottom: 13 })
                        .backgroundColor(this.colors.assistantBubble)
                        .borderRadius(this.colors.corner(20))
                        .scale(this.openMenuRowId === row.id && !this.layout.reduceMotion
                          ? { x: 1.012, y: 1.012 } : { x: 1, y: 1 })
                        .onTouch((event: TouchEvent): void => {
                          this.recordSideMenuTouch(row.id, event);
                        })
                        .onClick((): void => {
                          this.openSideRowMenu(row, false);
                        })
                        .gesture(LongPressGesture({ duration: 350 }).onAction((): void => {
                          this.openSideRowMenu(row, true);
                        }))
                    }.width('92%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start)
                  }
                  if (chatPreviewSurfaces(row).length > 0) {
                    Column({ space: 10 }) {
                      Repeat<XopcChatPreviewSurface>(chatPreviewSurfaces(row)).each((previewItem: RepeatItem<XopcChatPreviewSurface>) => {
                        ChatPreviewPanel({ preview: previewItem.item })
                      }).key((preview: XopcChatPreviewSurface): string => preview.id + ':' + preview.sourceHash)
                    }
                    .width('100%')
                    .constraintSize({ maxWidth: 672 })
                    .alignItems(HorizontalAlign.Start)
                    .margin({ top: chatHasAssistantCardContent(row, true) ? 8 : 0 })
                  }
                  if (!this.endedReason && (row.live === true || !!chatStageStatus(row))) {
                    XopcChatStepsView({
                      row,
                      staged: true,
                      paused: row.live === true && !!this.item?.clarification,
                      animateDots: !this.layout.reduceMotion,
                      agentId: this.activeAgentId(),
                      agentAppearance: this.activeAgentAppearance(),
                      agentAvatarReference: this.activeAgent()?.avatar ?? '',
                      agentFallbackLabel: this.activeAgentFallbackLabel(),
                      agentRevision: 0,
                    })
                  }
                }.width('100%').alignItems(HorizontalAlign.Start)
              }
            }, (row: XopcChatRow): string => row.id)
            if (this.isRunning && !this.hasLiveRow && !this.endedReason) {
              XopcChatStepsView({
                row: { id: 'side-live:' + this.sideChatId, role: 'assistant', text: '', live: true },
                staged: true,
                paused: !!this.item?.clarification,
                animateDots: !this.layout.reduceMotion,
                agentId: this.activeAgentId(),
                agentAppearance: this.activeAgentAppearance(),
                agentAvatarReference: this.activeAgent()?.avatar ?? '',
                agentFallbackLabel: this.activeAgentFallbackLabel(),
                agentRevision: 0,
              })
            }
            if (this.store.readingTruncated(this.sideChatId) && !!this.endedReason) {
              Text($r('app.string.side_chat_partial_reading'))
                .fontSize(12).fontColor(this.colors.tertiary).width('100%').textAlign(TextAlign.Center)
            }
          }.width('100%').padding({ left: 16, right: 16, top: this.showSavePill ? 48 : 12, bottom: 16 })
        }
      }.id('side-chat-scroll-viewport').layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
        .overlay(this.saveAsChatPillOverlay(), { align: Alignment.TopEnd })
        .onWillScroll((_xOffset: number, yOffset: number, _state: ScrollState, source: ScrollSource): void => {
          if (source === ScrollSource.DRAG && this.openMenuRowId) {
            this.openMenuRowId = '';
          }
          if (source === ScrollSource.DRAG && yOffset < 0) {
            this.followBottom = false;
          }
        })
        .onScrollEdge((side: Edge): void => {
          if (side === Edge.Bottom) {
            this.followBottom = true;
          }
        })
        .onTouch((event: TouchEvent): void => {
          if (event.type === TouchType.Down && this.composerFocused) {
            this.dismissKeyboard();
          }
        })

      // Expiring soon warning (final 5 min only)
      if (this.showExpiringWarning && this.item) {
        Row({ space: 8 }) {
          Text(formatSideChatRemaining(sideChatRemainingMs(this.item, this.nowMs, this.store.clockOffsetMs), this.isZh))
            .fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
          Button($r('app.string.side_chat_keep_alive'))
            .id('side-chat-warning-extend').height(30).padding({ left: 10, right: 10 })
            .fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft).borderRadius(15)
            .onClick((): void => {
              void this.store.extend(this.sideChatId).then((ok: boolean): void => {
                if (ok) {
                  this.nowMs = Date.now();
                  xopcToast(this.getUIContext(), $r('app.string.side_chat_extended'));
                }
              });
            })
        }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 8 })
          .backgroundColor(this.colors.panel)
      }

      // Inline Clarification / Approval card
      if (this.item?.clarification && !this.endedReason) {
        Column() {
          XopcClarificationCard({
            prompt: toClarificationModel(this.sideChatId, this.item.clarification),
            submitting: this.clarifySubmitting,
            errorMessage: this.clarifyError,
            onRespond: (cmd: XopcClarificationCommand): void => { void this.handleClarifyRespond(cmd); },
          })
        }.width('100%').padding({ left: 12, right: 12, top: 8, bottom: 8 })
      }

      // Error strip
      if (this.store.errorFor(this.sideChatId)) {
        Text(this.store.errorFor(this.sideChatId))
          .fontSize(12).fontColor(this.colors.danger).width('100%')
          .padding({ left: 16, right: 16, top: 6, bottom: 6 })
      }

      // Bottom Area: Promoted Card / Ended Card / Compact Composer
      if (this.endedReason === 'promoted' && this.store.promotedConversationId(this.sideChatId)) {
        Column({ space: 10 }) {
          Text($r('app.string.side_chat_saved_title')).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          Text($r('app.string.side_chat_saved_desc')).fontSize(13).fontColor(this.colors.secondary)
          Button($r('app.string.side_chat_open_saved'))
            .width('100%').height(42).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent).backgroundColor(this.colors.accent).borderRadius(12)
            .onClick((): void => {
              const cid = this.store.promotedConversationId(this.sideChatId);
              this.onCollapse();
              this.onOpenPromotedChat(cid);
            })
        }.width('100%').padding(16).backgroundColor(this.colors.panel)
      } else if (this.endedReason) {
        Column({ space: 10 }) {
          Text(this.endedReason === 'unavailable' ? $r('app.string.side_chat_unavailable_title') : $r('app.string.side_chat_expired_title'))
            .fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          Text(this.endedReason === 'waiting' ? $r('app.string.side_chat_wait_expired_desc') : $r('app.string.side_chat_expired_desc'))
            .fontSize(13).fontColor(this.colors.secondary)
          if (this.draftText.trim().length > 0) {
            Text($r('app.string.side_chat_unsent_draft')).fontSize(12).fontColor(this.colors.tertiary)
            TextArea({ text: this.draftText })
              .width('100%').constraintSize({ minHeight: 56, maxHeight: 110 })
              .fontSize(14).fontColor(this.colors.foreground).backgroundColor(this.colors.input).borderRadius(10)
              .onChange((value: string): void => { this.store.setDraftText(this.sideChatId, value); })
          }
          Button(this.draftText.trim().length > 0 || this.draftAttachments.length > 0
            ? $r('app.string.side_chat_new_with_draft')
            : $r('app.string.side_chat_new'))
            .width('100%').height(42).fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent).backgroundColor(this.colors.accent).borderRadius(12)
            .enabled(!this.recreating)
            .onClick((): void => { void this.handleRecreate(); })
        }.width('100%').padding(16).backgroundColor(this.colors.panel)
      } else {
        Column() {
          XopcChatComposerShell({
            shellId: 'side-chat-composer-shell',
            expanded: this.expandedComposer,
            enforceCompactMinHeight: true,
            header: () => { this.composerHeader(); },
            leading: () => { this.composerAttachButton(); },
            input: () => { this.composerInputSlot(); },
            trailing: () => { this.composerRightActions(); },
          })
          XopcChatComplianceNotice()
        }.width('100%').padding({
          left: ROOT_DOCK_HORIZONTAL_PADDING_VP,
          right: ROOT_DOCK_HORIZONTAL_PADDING_VP,
          top: ROOT_DOCK_TOP_PADDING_VP,
          bottom: this.layout.keyboardVisible ? 2 : 6,
        }).backgroundColor(this.colors.chat.canvas)
      }
      Column().id('side-chat-text-selection-sheet-host').width('100%').height(0)
        .bindSheet($$this.textSelectionOpen, this.textSelectionSheet, xopcSheetOptions('immersive', {
          backgroundColor: this.colors.panel,
          dragBar: false,
        }))
    }.width('100%').height('100%').backgroundColor(this.colors.chat.canvas)
    if (this.activeMenuRow) {
      XopcMessageMenuOverlay({
        anchor: this.menuAnchor,
        containerWidth: this.menuContainerWidth,
        containerHeight: this.menuContainerHeight,
        viewportTop: this.menuViewportTop,
        viewportBottom: this.menuViewportBottom,
        menuWidth: this.activeMenuRow.role === 'user' ? 236 : 248,
        estimatedHeight: this.estimatedSideMenuHeight(this.activeMenuRow),
        alignTrailing: this.activeMenuRow.role === 'user',
        tapPoint: this.menuTapPoint,
        onDismiss: (): void => { this.openMenuRowId = ''; },
        content: (): void => { this.activeSideMenuContent(); },
      })
    }
    }.id('side-chat-root').width('100%').height('100%')
  }

  @Builder
  private textSelectionSheet() {
    XopcChatTextSelectionSheet({
      source: this.textSelectionSource,
      canAskInSideChat: false,
      onClose: (): void => { this.textSelectionOpen = false; },
    })
  }
}
