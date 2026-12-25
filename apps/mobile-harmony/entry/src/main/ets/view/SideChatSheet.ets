import { common } from '@kit.AbilityKit';
import { agentDisplayName } from '../common/agentPresentation';
import { MAX_ATTACHMENTS } from '../common/attachments';
import {
  CHAT_MESSAGE_MAX_WIDTH,
  chatPlainAssistantBubbleText,
  chatTextBubbleWidth,
  chatUserPhotoBubbleWidth,
} from '../common/chatBubbleLayout';
import { extractMarkdownCodeBlocks } from '../common/chatDisplay';
import { chatStageStatus } from '../common/chatLiveActivity';
import { chatAnswerStarted, chatAnswerText, chatDeliveries } from '../common/chatRichContent';
import {
  COMPOSER_ADD_ACTION_SIZE_VP,
  COMPOSER_INPUT_MAX,
  COMPOSER_INPUT_MIN,
  COMPOSER_TOOL_SIZE,
  ROOT_COMPOSER_VERTICAL_PADDING_VP,
  ROOT_DOCK_CONTROL_HEIGHT_VP,
  ROOT_DOCK_HORIZONTAL_PADDING_VP,
  ROOT_DOCK_KEYBOARD_SPACING_VP,
  ROOT_DOCK_TOP_PADDING_VP,
  composerExpanded,
  composerHasPayload,
} from '../common/composerLayout';
import { XOPC_RADIUS_COMPOSER } from '../common/designTokens';
import { xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { filePreviewKind } from '../common/filePreview';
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
  XopcChatBlock,
  XopcChatModel,
  XopcChatRow,
  XopcHistoryMedia,
} from '../model/chat';
import { XopcClarificationCommand } from '../model/clarification';
import { XopcSideChatView } from '../model/sideChat';
import { pickChatAttachment } from '../service/chatAttachmentPicker';
import { copyChatMessage, saveChatMessage } from '../service/chatMessageActions';
import { pickChatPhoto } from '../service/chatPhotoPicker';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { appSettings } from '../service/settings';
import { sideChatStore, XopcSideChatStore } from '../viewmodel/sideChatStore';
import { XopcChatMessageContent } from './ChatMessageContent';
import { XopcChatTextSelectionSheet } from './ChatSelectableText';
import { XopcChatStepsView } from './ChatStepsView';
import { XopcClarificationCard } from './ClarificationCard';
import { XopcSideChatSettingsSheet } from './SideChatSettingsSheet';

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

  private userImageCount(row: XopcChatRow): number {
    return (row.media || []).filter((file: XopcHistoryMedia): boolean =>
      filePreviewKind(file.name, file.mimeType) === 'image').length;
  }

  private userHasImages(row: XopcChatRow): boolean {
    return this.userImageCount(row) > 0;
  }

  private userImageOnly(row: XopcChatRow): boolean {
    const media = row.media || [];
    const imageCount = this.userImageCount(row);
    return imageCount > 0 && imageCount === media.length && !row.text && !row.replyTo && !(row.refs?.length || 0);
  }

  private userBubbleWidth(row: XopcChatRow): string {
    const imageCount = this.userImageCount(row);
    if (imageCount > 0) return chatUserPhotoBubbleWidth(row.text, imageCount, this.userImageOnly(row));
    const payloadCount = (row.media?.length || 0) + (row.refs?.length || 0);
    if (payloadCount > 1) return chatTextBubbleWidth(row.text, 264);
    if (payloadCount === 1) return chatTextBubbleWidth(row.text, 220);
    return chatTextBubbleWidth(row.text, 44);
  }

  private assistantBubbleWidth(row: XopcChatRow): string {
    const text = chatPlainAssistantBubbleText(row);
    if (!text) return '100%';
    const context = this.getUIContext();
    const measured = context.getMeasureUtils().measureText({ textContent: text, fontSize: 16 });
    return Math.max(44, Math.ceil(context.px2vp(measured)) + 30) + 'vp';
  }

  private hasAssistantCardContent(row: XopcChatRow): boolean {
    return chatAnswerStarted(row)
      || (row.media || []).length > 0
      || (row.refs || []).length > 0
      || (!row.live && (chatDeliveries(row).length > 0 || (row.outcome?.deliverables || []).length > 0))
      || row.outcome?.status === 'failed'
      || (row.blocks || []).some((block: XopcChatBlock): boolean => block.kind === 'review');
  }

  private dismissKeyboard(): void {
    try {
      this.getUIContext().getFocusController().clearFocus();
    } catch (_) {}
  }

  private async handleSend(): Promise<void> {
    if (!this.sideChatId || !this.hasPayload) return;
    this.followBottom = true;
    const sent = await this.store.sendMessage(this.sideChatId);
    if (sent) {
      setTimeout((): void => { this.scroller.scrollEdge(Edge.Bottom); }, 60);
    }
  }

  private async handleAttach(kind: 'photos' | 'document'): Promise<void> {
    if (!this.sideChatId || this.draftAttachments.length >= MAX_ATTACHMENTS) return;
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
  private userRowMenu(row: XopcChatRow) {
    Menu() {
      if (row.text) {
        MenuItem({ content: $r('app.string.chat_copy') }).onClick((): void => {
          void copyChatMessage(row.text).then((): void => { xopcToast(this.getUIContext(), $r('app.string.chat_copied')); });
        })
        MenuItem({ content: $r('app.string.chat_select_text') }).onClick((): void => {
          this.textSelectionSource = row.text;
          this.textSelectionOpen = true;
        })
      }
    }
  }

  @Builder
  private assistantRowMenu(row: XopcChatRow) {
    Menu() {
      if (this.isRunning && row.live) {
        MenuItem({ content: $r('app.string.stop') })
          .enabled(!this.store.isStopping(this.sideChatId))
          .onClick((): void => {
            void this.store.abortRun(this.sideChatId);
          })
      }
      MenuItem({ content: $r('app.string.chat_copy') }).onClick((): void => {
        const text = chatAnswerText(row);
        if (text) void copyChatMessage(text).then((): void => { xopcToast(this.getUIContext(), $r('app.string.chat_copied')); });
      })
      MenuItem({ content: $r('app.string.chat_select_text') }).onClick((): void => {
        const text = chatAnswerText(row);
        if (text) {
          this.textSelectionSource = text;
          this.textSelectionOpen = true;
        }
      })
      MenuItem({ content: $r('app.string.side_chat_quote_to_main') }).onClick((): void => {
        const text = chatAnswerText(row);
        if (text) {
          this.onQuoteToMainChat(text);
          this.onCollapse();
        }
      })
      MenuItem({ content: $r('app.string.chat_save_note') }).onClick((): void => {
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
        MenuItem({ content: $r('app.string.chat_copy_code') }).onClick((): void => {
          const code = extractMarkdownCodeBlocks(chatAnswerText(row));
          if (code) void copyChatMessage(code).then((): void => { xopcToast(this.getUIContext(), $r('app.string.chat_copied')); });
        })
      }
    }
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
      .enabled(this.draftAttachments.length < MAX_ATTACHMENTS && !this.store.isSending(this.sideChatId))
      .bindMenu([
        { value: this.isZh ? '照片' : 'Photos', action: (): void => { void this.handleAttach('photos'); } },
        { value: this.isZh ? '本地文件' : 'Local files', action: (): void => { void this.handleAttach('document'); } },
      ])
  }

  @Builder
  private composerRightActions() {
    Row({ space: 4 }) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.arrow_up')).fontSize(22).fontColor([this.colors.chat.onAction])
      }.id('side-chat-send').width(COMPOSER_TOOL_SIZE).height(COMPOSER_TOOL_SIZE).padding(0)
        .backgroundColor(this.colors.chat.action)
        .opacity(this.hasPayload ? 1 : 0.32)
        .enabled(this.hasPayload)
        .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
        .accessibilityText($r('app.string.send'))
        .onClick((): void => { void this.handleSend(); })
    }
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
      onPromoted: (conversationId: string): void => {
        this.settingsOpen = false;
        this.onCollapse();
        this.onOpenPromotedChat(conversationId);
      },
    })
  }

  build() {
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
                    .padding(this.userHasImages(row) ? 0 : { left: 14, right: 14, top: 11, bottom: 11 })
                    .alignItems(HorizontalAlign.Start)
                    .backgroundColor(this.userImageOnly(row) ? Color.Transparent : this.colors.chat.bubble)
                    .borderRadius(this.colors.corner(18))
                    .bindContextMenu(row.text ? this.userRowMenu(row) : undefined, ResponseType.LongPress)
                }.width('100%').justifyContent(FlexAlign.End)
              } else if (row.role === 'assistant') {
                Column({ space: 2 }) {
                  if (this.hasAssistantCardContent(row)) {
                    Column() {
                      Column() {
                        XopcChatMessageContent({
                          row,
                          conversationId: this.sideChatId,
                          reasoning: 'on',
                          connection: 'connected',
                          showWaiting: false,
                          showFailure: true,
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
                        .bindContextMenu(this.assistantRowMenu(row), ResponseType.LongPress)
                    }.width('92%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start)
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
                      canStop: this.isRunning && row.live === true,
                      stopping: this.store.isStopping(this.sideChatId),
                      onStop: (): void => { void this.store.abortRun(this.sideChatId); },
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
                canStop: true,
                stopping: this.store.isStopping(this.sideChatId),
                onStop: (): void => { void this.store.abortRun(this.sideChatId); },
              })
            }
            if (this.store.readingTruncated(this.sideChatId) && !!this.endedReason) {
              Text($r('app.string.side_chat_partial_reading'))
                .fontSize(12).fontColor(this.colors.tertiary).width('100%').textAlign(TextAlign.Center)
            }
          }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 16 })
        }
      }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
        .onWillScroll((_xOffset: number, yOffset: number, _state: ScrollState, source: ScrollSource): void => {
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
          Column() {
            if (this.draftAttachments.length > 0) {
              Scroll() {
                Row({ space: 6 }) {
                  ForEach(this.draftAttachments, (att: XopcChatAttachment, idx: number) => {
                    Row({ space: 4 }) {
                      Text(att.name || 'File').fontSize(12).fontColor(this.colors.foreground).maxLines(1)
                        .constraintSize({ maxWidth: 120 }).textOverflow({ overflow: TextOverflow.Ellipsis })
                      SymbolGlyph($r('sys.symbol.xmark')).fontSize(11).fontColor([this.colors.secondary])
                        .onClick((): void => {
                          const next = this.draftAttachments.filter((_a: XopcChatAttachment, i: number): boolean => i !== idx);
                          this.store.setDraftAttachments(this.sideChatId, next);
                        })
                    }.padding({ left: 10, right: 8, top: 5, bottom: 5 }).borderRadius(12).backgroundColor(this.colors.input)
                  }, (att: XopcChatAttachment, idx: number): string => (att.name || 'att') + '-' + idx.toString())
                }
              }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
                .padding({ left: 12, right: 12, top: 10, bottom: 4 })
            }
            Row({ space: 4 }) {
              if (!this.expandedComposer) {
                this.composerAttachButton()
              }
              Stack({ alignContent: Alignment.Start }) {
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
              }.layoutWeight(1)
              if (!this.expandedComposer) {
                this.composerRightActions()
              }
            }.width('100%').padding({
              left: this.expandedComposer ? 12 : 4,
              right: this.expandedComposer ? 12 : 4,
              top: this.expandedComposer ? 8 : ROOT_COMPOSER_VERTICAL_PADDING_VP,
              bottom: this.expandedComposer ? 0 : ROOT_COMPOSER_VERTICAL_PADDING_VP,
            })
            if (this.expandedComposer) {
              Row({ space: 4 }) {
                this.composerAttachButton()
                Blank().layoutWeight(1)
                this.composerRightActions()
              }.width('100%').padding({ left: 8, right: 8, bottom: 8 })
            }
          }.id('side-chat-composer-shell').width('100%')
            .constraintSize({ minHeight: !this.expandedComposer ? ROOT_DOCK_CONTROL_HEIGHT_VP : 0 })
            .backgroundColor(this.colors.panel)
            .borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER))
            .clip(true)
        }.width('100%').padding({
          left: ROOT_DOCK_HORIZONTAL_PADDING_VP,
          right: ROOT_DOCK_HORIZONTAL_PADDING_VP,
          top: ROOT_DOCK_TOP_PADDING_VP,
          bottom: this.layout.keyboardVisible ? ROOT_DOCK_KEYBOARD_SPACING_VP : ROOT_DOCK_KEYBOARD_SPACING_VP + 8,
        }).backgroundColor(this.colors.chat.canvas)
      }
      Column().id('side-chat-text-selection-sheet-host').width('100%').height(0)
        .bindSheet($$this.textSelectionOpen, this.textSelectionSheet, xopcSheetOptions('immersive', {
          backgroundColor: this.colors.panel,
          dragBar: false,
        }))
    }.width('100%').height('100%').backgroundColor(this.colors.chat.canvas)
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
