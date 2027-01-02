import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const chat = readFileSync(new URL('../entry/src/main/ets/view/ChatView.ets', import.meta.url), 'utf8');
const composerShared = readFileSync(new URL('../entry/src/main/ets/view/ChatComposerShared.ets', import.meta.url), 'utf8');
const detailSheet = readFileSync(new URL('../entry/src/main/ets/view/ChatMessageDetailSheet.ets', import.meta.url), 'utf8');
const content = readFileSync(new URL('../entry/src/main/ets/view/ChatMessageContent.ets', import.meta.url), 'utf8');
const markdown = readFileSync(new URL('../entry/src/main/ets/view/MarkdownView.ets', import.meta.url), 'utf8');
const media = readFileSync(new URL('../entry/src/main/ets/view/ChatMediaView.ets', import.meta.url), 'utf8');
const generatedMedia = readFileSync(new URL('../entry/src/main/ets/view/GeneratedMediaView.ets', import.meta.url), 'utf8');
const resultCapsule = readFileSync(new URL('../entry/src/main/ets/view/ChatResultCapsule.ets', import.meta.url), 'utf8');

describe('chat message layout parity', () => {
  it('renders user messages as compact right-positioned bubbles with left-aligned text', () => {
    const start = chat.indexOf("if (item.item.role === 'user')");
    const end = chat.indexOf("} else {", start);
    const userLayout = chat.slice(start, end);

    expect(userLayout).toContain(".id('chat-user-bubble-' + item.item.id)");
    expect(userLayout).toContain(".width(this.userBubbleWidth(item.item))");
    expect(userLayout).toContain("maxWidth: CHAT_MESSAGE_MAX_WIDTH");
    expect(userLayout).toContain(".justifyContent(FlexAlign.End)");
    expect(userLayout).toContain(".alignItems(HorizontalAlign.End)");
    expect(userLayout).toContain('.backgroundColor(this.userImageOnly(item.item) ? Color.Transparent : this.colors.chat.bubble)');
    expect(userLayout).toContain('.borderRadius(this.colors.corner(18))');
    expect(userLayout).toContain('top: 11, bottom: 11');
    expect(userLayout).toContain('.padding({ top: this.reactionFor(item.item) ? 14 : 0 })');
    expect(userLayout).toContain(".id('chat-agent-reaction-' + item.item.id)");
    expect(userLayout).toContain('.width(26).height(26)');
    expect(userLayout).toContain('.position({ x: -16, y: -16 }).hitTestBehavior(HitTestMode.None)');
    expect(chat).toContain("if (this.userVoiceOnly(row)) return '132vp'");
    expect(chat).toContain('const displayText = capabilityText(row.text, this.skillLabels).text;');
    expect(chat).toContain('if (imageCount > 0) return chatUserPhotoBubbleWidth(displayText, imageCount, this.userImageOnly(row), measureLineVp);');
    expect(chat).toContain('if (this.userVoiceMessage(row)) return chatTextBubbleWidth(displayText, 180, measureLineVp)');
    expect(chat).toContain('if (payloadCount > 1) return chatTextBubbleWidth(displayText, 264, measureLineVp)');
    expect(chat).toContain('if (payloadCount === 1) return chatTextBubbleWidth(displayText, 220, measureLineVp)');
    expect(chat).toContain('return chatTextBubbleWidth(displayText, 44, measureLineVp)');
    expect(content).toContain(".width(this.row.text ? 148 : '100%')");
    expect(chat).toContain("this.userVoiceOnly(item.item) ? { left: 4, right: 4, top: 0, bottom: 0 }");
    expect(content).toContain('userPhotoMode: true');
  });

  it('uses leading-edge assistant bubbles over the conversation backdrop', () => {
    const start = chat.indexOf("} else if (item.item.role === 'assistant') {");
    const end = chat.indexOf("} else {", start);
    const assistantLayout = chat.slice(start, end);

    expect(assistantLayout).toContain(".id('chat-assistant-card-' + item.item.id)");
    expect(assistantLayout).toContain(".id('chat-assistant-card-' + item.item.id).width(this.assistantBubbleWidth(item.item))");
    expect(assistantLayout).toContain(".constraintSize({ maxWidth: '100%' })");
    expect(assistantLayout).toContain(".width('92%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start)");
    const mediaRows = chat.slice(chat.indexOf('  generatedMediaRows('), chat.indexOf('  @Builder\n  conversation()'));
    expect(mediaRows).toContain('.alignItems(HorizontalAlign.Start)');
    expect(mediaRows).toContain(".width('100%').justifyContent(FlexAlign.Start)");
    expect(mediaRows).not.toContain('HorizontalAlign.End');
    expect(mediaRows).not.toContain('FlexAlign.End');
    expect(generatedMedia).toContain('.constraintSize({ minHeight: 48 }).padding(0)');
    expect(generatedMedia).not.toContain('.height(48).padding(0)');
    expect(generatedMedia).toContain(".constraintSize({ minHeight: 44, maxWidth: '100%' })");
    expect(generatedMedia).toContain('.wordBreak(WordBreak.BREAK_ALL)');
    expect(assistantLayout).toContain('.backgroundColor(this.colors.assistantBubble).borderRadius(this.colors.corner(20))');
    expect(content).toContain(": this.colors.assistantBubble;");
    const workspace = chat.slice(chat.indexOf('  chatWorkspace()'), chat.indexOf('  messageTimeSeparator('));
    expect(workspace).toContain(".width('100%').height('100%').backgroundColor(this.colors.chat.canvas)");
    expect(workspace).not.toContain('.linearGradient(');
    expect(workspace).toContain(".id('chat-status-bar-background').width('100%').height(this.chatTopInset)");
    expect(workspace).not.toContain('.height(this.floatingHeaderHeight).backgroundColor');
    expect(chat).toContain('Repeat<XopcChatRow>(this.presentationRows)');
    expect(chat).not.toContain(".id('chat-assistant-live-card')");
    expect(chat).not.toContain(".id('chat-assistant-running-card')");
    expect(chat).toContain("List({ space: 16, initialIndex: this.initialListIndex(), scroller: this.messagesScroller })");
    expect(chat).toContain(".padding({ left: 16, right: 16 }).cachedCount(3)");
  });

  it('aligns compact deliveries to the leading edge and limits their width', () => {
    expect(media).toContain(".width('100%').alignItems(HorizontalAlign.Start).padding(this.conversationCard");
    expect(resultCapsule).toContain(".width('100%').constraintSize({ maxWidth: 320, minHeight: 44 })");
    expect(resultCapsule).toContain('.alignItems(HorizontalAlign.Start).layoutWeight(1)');
    expect(content).toContain("      }\n      if (this.row.role === 'assistant') {\n        XopcChatResultTail(");
  });

  it('groups references with message text using a compact neutral inset row', () => {
    const reference = content.slice(content.indexOf('  reference(ref: XopcContextRef)'), content.indexOf('\n  build()', content.indexOf('  reference(ref: XopcContextRef)')));
    const composerReference = chat.slice(chat.indexOf("if (this.refs.length)"), chat.indexOf("if (this.attachments.length)", chat.indexOf("if (this.refs.length)")));

    expect(content).toContain('Column({ space: this.showPreview ? 2 : 8 })');
    expect(reference).toContain(".id('chat-reference-' + ref.kind + '-' + ref.sourceId)");
    expect(reference).toContain('.width(\'100%\').height(40)');
    expect(reference).toContain('.fontColor(this.colors.chat.secondary)');
    expect(reference).toContain('.backgroundColor(this.colors.chat.card)');
    expect(reference).not.toContain('.border(');
    expect(reference).not.toContain('.backgroundColor(this.colors.accentSoft)');
    expect(composerReference).toContain(".id('chat-composer-reference-' + ref.kind + '-' + ref.sourceId)");
    expect(composerReference).toContain('.height(36)');
    expect(composerReference).toContain("$r('app.string.chat_remove_reference')");
    expect(composerReference).toContain('.responseRegion({ x: 0, y: -4, width: \'100%\', height: 44 })');
  });

  it('places user references below text and renders images as previewable thumbnails', () => {
    const userStart = content.indexOf("} else if (this.row.role === 'user') {");
    const userEnd = content.indexOf('} else {', userStart);
    const userContent = content.slice(userStart, userEnd);
    const imageStart = content.indexOf('if (this.imageMedia.length)');
    const imageEnd = content.indexOf('if (this.attachmentMedia.length)', imageStart);
    const imageStrip = content.slice(imageStart, imageEnd);

    const text = userContent.indexOf('content: this.previewMarkdown');
    expect(text).toBeGreaterThan(-1);
    expect(userContent.indexOf('ForEach(this.row.refs || []')).toBeGreaterThan(text);
    expect(userContent).toContain('XopcMarkdownView({');
    expect(markdown).toContain("this.alignment === 'center' ? TextAlign.Center : TextAlign.Start");
    expect(markdown).toContain(".width('100%').alignItems(HorizontalAlign.Start)");
    expect(userContent).not.toContain('textAlign(TextAlign.End)');
    expect(content).toContain("if (this.row.role !== 'user')");
    expect(imageStrip).toContain('XopcChatImageGrid({ files: this.imageMedia, gallery: this.galleryMedia');
    expect(imageStrip).not.toContain('ScrollDirection.Horizontal');
    expect(content).toContain(".alignItems(this.row.role === 'user' ? HorizontalAlign.End : HorizontalAlign.Start)");
    expect(content).toContain("if (this.row.role !== 'user')");
    expect(content).toContain("filePreviewKind(file.name, file.mimeType) !== 'image'");
  });

  it('stages attachments as compact WebUI-style chips inside the composer shell', () => {
    const headerStart = chat.indexOf('  composerShellHeader()');
    const headerEnd = chat.indexOf('  composerInputSlot()', headerStart);
    const header = chat.slice(headerStart, headerEnd);
    const stripStart = composerShared.indexOf('export struct XopcChatDraftAttachmentStrip');
    const stripEnd = composerShared.indexOf('export struct XopcChatComposerShell', stripStart);
    const strip = composerShared.slice(stripStart, stripEnd);

    expect(header).toContain('XopcChatDraftAttachmentStrip({');
    expect(header).toContain("idPrefix: 'chat-composer'");
    expect(chat).toContain('header: () => { this.composerShellHeader(); }');
    expect(strip).toContain(".id(this.idPrefix + '-attachments')");
    expect(strip).toContain('scrollable(ScrollDirection.Horizontal)');
    expect(strip).toContain('compact: true,');
    expect(strip).toContain('embedded: true,');
    expect(strip).toContain('compactThumbnail: true,');
    expect(strip).toContain('compactAvailable: true,');
    expect(strip).toContain('compactDisclosure: false,');
    expect(strip).toContain('compactThumbnailWidth: 96,');
    expect(strip).toContain('compactThumbnailHeight: 96,');
    expect(strip).toContain('compactThumbnailContain: false,');
    expect(strip).toContain('compactMetadata: false,');
    expect(strip).not.toContain("-attachment-edit-");
    expect(strip).toContain(".id(this.idPrefix + '-attachment-remove-' + index.toString())");
    expect(strip).toContain(".id(this.idPrefix + '-attachment-' + index.toString()).width(96).height(96)");
    expect(strip).toContain('.margin({ top: 4, right: 4 }).backgroundColor(Color.Black)');
    expect(strip).toContain('.responseRegion({ x: -8, y: -8, width: 44, height: 44 })');
    expect(strip).toContain(".width('100%').height(this.attachments.some((file: XopcChatAttachment): boolean => file.mimeType.startsWith('image/')) ? 114 : 74)");
    expect(strip).toContain('.align(Alignment.TopStart)');
  });

  it('limits historical messages while keeping the latest visible message expanded', () => {
    const assistantStart = chat.indexOf("} else if (item.item.role === 'assistant') {");
    const assistantEnd = chat.indexOf('} else {', assistantStart);
    const assistantLayout = chat.slice(assistantStart, assistantEnd);

    expect(chat).toContain('@Computed get latestMessageId(): string');
    expect(chat).toContain('return latestChatMessageId(this.presentationRows)');
    expect(chat.match(/previewEligible: chatMessagePreviewEligible\(item\.item\.id, this\.latestMessageId, this\.preferences\.collapseLongMessages\)/g)).toHaveLength(2);
    expect(chat).not.toContain('previewEligible: true');
    expect(chat).toContain('.bindSheet($$this.messageDetailOpen, this.messageDetailSheet');
    expect(detailSheet).toContain(".id('chat-message-detail-scroll')");
  });

  it('enables direct in-place text selection for completed assistant messages and opens Telegram-style popover on tap', () => {
    const cardStart = chat.indexOf(".id('chat-assistant-card-' + item.item.id)");
    const cardEnd = chat.indexOf('this.generatedMediaRows({ replyId: item.item.id })', cardStart);
    const assistantCard = chat.slice(cardStart, cardEnd);

    expect(chat).not.toContain('assistantMessageActions(row: XopcChatRow)');
    expect(chat).not.toContain('assistantReplyActions');
    expect(chat).not.toContain('chat-assistant-footer-');
    expect(assistantCard).toContain('this.openMessageMenu(item.item, false)');
    expect(chat).toContain('XopcMessageMenuOverlay({');
    expect(chat).toContain('this.assistantMessageMenu(this.activeMenuRow)');
    expect(assistantCard).toContain('this.assistantStatusStrip(item.item)');
    expect(chat).toMatch(/if \(this\.chat\.runId && row\.live\) \{\s*if \(!this\.assistantConversation && !this\.chat\.stopping\) \{\s*actions\.push\(\{\s*id: 'stop',/);
    expect(chat).toContain("this.messagePopoverQuickButton(");
    expect(chat).toContain("this.messagePopoverListItem(");
  });

  it('uses Ada thinking bubble and removes abort controls in personal assistant chats', () => {
    expect(chat).toContain('XopcAdaThinkingBubble({');
    expect(chat).not.toContain('staged: false,');
    expect(chat).toContain('else if (!this.assistantConversation && this.chat.runId && !this.prompt.prompt && !this.chat.activeSecretRequest && !this.showVoice)');
  });

});
