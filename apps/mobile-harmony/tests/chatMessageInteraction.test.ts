import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHAT_MESSAGE_TAP_SLOP_VP, CHAT_SIDEBAR_PAN_DISTANCE_VP } from '../entry/src/main/ets/common/chatSidebarGesture.ets';

const content = readFileSync(new URL('../entry/src/main/ets/view/ChatMessageContent.ets', import.meta.url), 'utf8');
const chat = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
const dialogActions = readFileSync(new URL('../entry/src/main/ets/common/dialogActions.ets', import.meta.url), 'utf8');
const detailSheet = readFileSync(new URL('../entry/src/main/ets/view/ChatMessageDetailSheet.ets', import.meta.url), 'utf8');
const selection = readFileSync(new URL('../entry/src/main/ets/view/ChatSelectableText.ets', import.meta.url), 'utf8');
const markdown = readFileSync(new URL('../entry/src/main/ets/view/MarkdownView.ets', import.meta.url), 'utf8');

describe('chat message interactions', () => {
  it('anchors message details to the top of the scroll viewport, including short responses', () => {
    expect(chat).toContain('XopcChatMessageDetailSheet(');
    expect(detailSheet).toContain(".id('chat-message-detail-scroll').layoutWeight(1).width('100%').scrollBar(BarState.Auto)\n        .align(Alignment.TopStart)");
    expect(detailSheet).not.toContain('FlexAlign.Center');
    expect(detailSheet).not.toContain('Alignment.Center');
  });
  it('opens full user and assistant messages from the faded previews and bubbles', () => {
    const preview = content.slice(content.indexOf('} else if (this.showPreview)'), content.indexOf("if (this.row.role !== 'user')"));
    expect(preview).toContain('direction: GradientDirection.Bottom');
    expect(preview).toContain(".id('chat-message-preview-' + this.row.id)");
    expect(preview).toContain(".accessibilityText($r('app.string.chat_message_detail'))");
    expect(preview).toContain('.onClick((): void => { this.onShowMore(this.row); }, CHAT_MESSAGE_TAP_SLOP_VP)');
    expect(preview).not.toContain("$r('app.string.chat_view_more')");
    for (const bubble of ['chat-user-bubble-', 'chat-assistant-card-']) {
      const card = chat.slice(chat.indexOf(`.id('${bubble}'`), chat.indexOf('.bindContextMenu', chat.indexOf(`.id('${bubble}'`)));
      expect(card).toContain('chatMessagePreviewEligible(item.item.id, this.latestMessageId, this.preferences.collapseLongMessages)');
      expect(card).toContain('&& chatMessageNeedsPreview(item.item))');
      expect(card).toContain('this.openMessageDetail(item.item);');
      expect(card).toContain('}, CHAT_MESSAGE_TAP_SLOP_VP)');
    }
  });

  it('rejects taps on preview text and bubbles before the parallel sidebar pan starts', () => {
    expect(CHAT_MESSAGE_TAP_SLOP_VP).toBeLessThan(CHAT_SIDEBAR_PAN_DISTANCE_VP);
    expect(chat).toContain('direction: PanDirection.Right, distance: CHAT_SIDEBAR_PAN_DISTANCE_VP');
    expect(markdown).toMatch(/\.onClick\(\(\): void => \{\s*if \(Date\.now\(\) - this\.lastSpanHandledAt < 120\) return;\s*this\.onPreviewTap\(\);\s*\}, Number\.isFinite\(this\.lineLimit\) \? CHAT_MESSAGE_TAP_SLOP_VP : -1\)/);
  });

  it('keeps the inline expand controls for long code blocks and tables', () => {
    const expand = /Button\(this\.expandedBlocks\.has\(block\.id\) \? \$r\('app.string.chat_collapse_content'\) : \$r\('app.string.chat_view_more'\)\)/g;
    expect(markdown.match(expand)).toHaveLength(2);
    expect(markdown).toContain('if (markdownCodePreview(block.text).length < block.text.length)');
    expect(markdown).toContain('if ((block.rows || []).length > 40)');
  });

  it('enables direct in-place text selection on completed assistant messages with Telegram-style tap/long-press popover', () => {
    expect(chat).not.toContain('assistantMessageActions(');
    expect(chat).not.toContain('chat-assistant-footer-');
    expect(chat).toContain('inlineSelectionEnabled: this.usesDirectInlineSelection(item.item)');
    expect(chat).toContain('onInlineTapBubble: (): void => { this.openMessageMenu(item.item, false); }');
    expect(chat).toContain('this.assistantStatusStrip(item.item)');
    expect(chat).toContain(".id('chat-speaking-pill-' + row.id)");
    expect(chat).toContain('XopcMessageMenuOverlay({');
    expect(chat).toContain('this.userMessageMenu(this.activeMenuRow)');
    expect(chat).toContain('this.assistantMessageMenu(this.activeMenuRow)');
    expect(chat).toContain('LongPressGesture({ duration: 350 })');
    expect(dialogActions).toContain('hapticFeedbackMode: HapticFeedbackMode.ENABLED');
    for (const id of ['copy', 'select', 'save', 'read', 'detail', 'regenerate', 'copy-code']) {
      expect(chat).toContain(`id: '${id}'`);
    }
    expect(chat).not.toContain("id: 'execution'");
    expect(chat).toContain("'chat-assistant-menu-'");
    expect(chat).toMatch(/if \(action === 'select'\) \{[\s\S]*?this\.openTextSelection\(/);
    expect(chat).toContain("else if (action === 'detail') this.openMessageDetail(row);");
    expect(chat).toContain('XopcChatTextSelectionSheet({');
    expect(selection).toContain('this.controller.setTextSelection(range.start, range.end, { menuPolicy: MenuPolicy.HIDE })');
    expect(selection).toContain('TextMenuItemId.SELECT_ALL');
    expect(selection).toContain('shareSelectedChatText');
    expect(selection).toContain('copyChatMessage(text)');
    expect(markdown).toContain('struct XopcMarkdownProseGroup');
    expect(markdown).toContain('.editMenuOptions(this.inlineEditMenu())');
    expect(markdown).toContain('this.hadSelectionAtTouchDown || this.selEnd > this.selStart');
    expect(markdown).toContain('this.onTapBubble();');
    expect(chat).toContain('|| !!this.inlineMoreMenuRowId || this.panelOpen || this.voiceHeld');
    expect(chat).toContain('|| !!this.inlineMoreMenuRowId || this.textSelectionOpen');
    expect(chat).toContain('if (this.swipeRowId || this.messageScrollFromUser || this.voiceHeld) return;');
    const menuActions = chat.slice(chat.indexOf('  private assistantMenuActions(row: XopcChatRow)'), chat.indexOf('  private openMemoryReferences('));
    expect(menuActions).toContain('return actions.filter((item: XopcChatMessageMenuAction): boolean => item.enabled);');
    expect(menuActions).not.toContain('enabled: !this.');
    expect(menuActions).not.toContain("enabled: this.reader.state !== 'loading'");
    expect(detailSheet).toContain('textSelectable: true');
    expect(content).toContain('@Param textSelectable: boolean = false;');
    expect(markdown).toContain('.copyOption(this.textSelectable ? CopyOptions.LocalDevice : CopyOptions.None)');
  });

  it('uses shared compact Markdown line and block spacing in chat', () => {
    expect(markdown).toContain('.lineHeight(this.textLineHeight)');
    expect(markdown).toContain('this.compactReading ? markdownBlockGap(');
    expect(content).toContain('compactReading: true');
    expect(markdown).toContain('@Param compactReading: boolean = false;');
    expect(markdown).toContain('markdownBlockGap(this.blocks[index], this.blocks[index - 1])');
    expect(content).toContain('previewLineLimit: this.previewLines');
    expect(markdown).toContain('if (!this.headingLevel) return 26;');
  });

  it('compresses AI markdown headings into a calm three-level mobile hierarchy', () => {
    expect(markdown).toContain('if (this.headingLevel === 1) return 20;');
    expect(markdown).toContain('if (this.headingLevel === 2) return 18;');
    expect(markdown).toContain("if (kind === 'bold' || this.strong) return this.compactReading ? FontWeight.Medium : FontWeight.Bold;");
    expect(markdown).toContain('return this.compactReading ? FontWeight.Medium : FontWeight.Bold;');
    expect(markdown).toContain('.fontWeight(this.spanWeight(span.kind))');
    expect(markdown).not.toContain('Math.max(17, 28 - this.headingLevel * 2)');
    expect(markdown).not.toContain("span.kind === 'bold' || this.headingLevel > 0 || this.strong");
  });

  it('closes the floating message menu before running user menu actions so editing raises the keyboard', () => {
    const userMenu = chat.slice(chat.indexOf('  private userPopoverQuickActions(row: XopcChatRow)'), chat.indexOf('  private beginMessageMenu()'));
    expect(userMenu).toContain("id: 'copy'");
    expect(userMenu).toContain("id: 'edit'");
    expect(userMenu).toContain('this.pendingUserMenuAction = action.id;');
    expect(userMenu).toContain("this.inlineMoreMenuRowId = '';");
    expect(userMenu).toContain('this.finishUserMenu(row);');
    expect(userMenu).not.toContain('this.messageAction(');
    const fill = chat.slice(chat.indexOf('  private fillMessageDraft('), chat.indexOf('  private isLatestUser('));
    expect(fill).toContain('this.editor.stopEditing();');
    expect(fill).toContain('this.getUIContext().getFocusController().clearFocus();');
    expect(fill).toContain('this.focusComposerOnMount = true; this.focusMountedComposer();');
    const composer = chat.slice(chat.indexOf('  composerInputSlot()'), chat.indexOf('  skeleton()'));
    expect(composer).toContain(".id('chat-composer')");
    expect(composer).toContain('.enableKeyboardOnFocus(true)');
  });

  it('renders the latest-message editing banner inside the opaque composer shell', () => {
    const headerStart = chat.indexOf('  composerShellHeader()');
    const headerEnd = chat.indexOf('  composerInputSlot()', headerStart);
    const header = chat.slice(headerStart, headerEnd);
    const collarEnd = chat.indexOf(".id('chat-context-collar')");
    const shellStart = chat.indexOf("shellId: 'chat-composer-shell'");
    expect(shellStart).toBeGreaterThan(collarEnd);
    expect(chat).toContain('header: () => { this.composerShellHeader(); }');
    const banner = header.slice(header.indexOf('if (this.editingTurnId)'), header.indexOf('if (this.attachments.length)'));
    expect(banner).toContain(".id('chat-editing-banner')");
    expect(banner).toContain("$r('app.string.chat_editing_latest')");
    expect(banner).toContain(".id('chat-edit-cancel')");
    expect(banner).toContain('this.cancelEditing()');
  });
});
