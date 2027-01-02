import { capabilityText } from '../common/capabilityText';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcChatRow, XopcArtifact, XopcChatBlock, XopcHistoryMedia, XopcReviewFinding, XopcContextRef, XopcMessageReplyTo } from '../model/chat';
import { XopcChatSchedule, XopcChatSchedulePrefill } from '../model/chatSchedule';
import { XopcMobileRoute } from '../model/home';
import { XopcMarkdownView } from './MarkdownView';
import { XopcAdaptiveStreamPacer } from '../common/chatStreamBuffer';
import { XopcChatMenuTouch, XopcChatSelectableText } from './ChatSelectableText';
import { XopcChatStepsView } from './ChatStepsView';
import { XopcChatImageGrid } from './ChatImageGrid';
import { XopcChatMediaView } from './ChatMediaView';
import { XopcChatResultTail } from './ChatResultTail';
import { XopcVoiceCallSummaryCard } from './VoiceCallSummaryCard';
import { chatAnswerText, chatAnswerStarted, chatIsAnswerBlock, artifactMedia } from '../common/chatRichContent';
import { filePreviewKind } from '../common/filePreview';
import { chatMessageNeedsPreview, chatMessagePreviewLines } from '../common/chatMessagePreview';
import { CHAT_MESSAGE_TAP_SLOP_VP } from '../common/chatSidebarGesture';
import {
  CHAT_USER_MEDIA_INSET_VP,
  CHAT_USER_MULTI_PHOTO_VERTICAL_PADDING_VP,
} from '../common/chatImageViewport';

@ComponentV2
export struct XopcChatMessageContent {
  @Param animateStreaming: boolean = false;
  @Event onReading: () => void = (): void => {};
  @Local colors: XopcThemeColors = appThemeColors;
  @Param row: XopcChatRow = { id: '', role: 'assistant', text: '' };
  @Param skillLabels: Map<string, string> = new Map<string, string>();
  @Param conversationId: string = '';
  @Param reasoning: string = 'on';
  @Param connection: string = 'connected';
  @Param showWaiting: boolean = true;
  @Param showFailure: boolean = true;
  @Param textSelectable: boolean = false;
  @Param inlineSelectionEnabled: boolean = false;
  @Param canReply: boolean = false;
  @Param previewEligible: boolean = false;
  @Param selectingText: boolean = false;
  @Param selectionOrigin: XopcChatMenuTouch = { rowId: '', x: 0, y: 0 };
  @Param canAskInSideChat: boolean = false;
  @Event onAskInSideChat: (text: string) => void = (_text: string): void => {};
  @Event onInlineSelectionChange: (segmentId: string, selectedText: string) => void =
    (_segmentId: string, _selectedText: string): void => {};
  @Event onInlineReply: () => void = (): void => {};
  @Event onInlineMoreActions: () => void = (): void => {};
  @Event onInlineTapBubble: () => void = (): void => {};
  @Event onEndSelection: () => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Event onFillDraft: (text: string) => void = (_text: string): void => {};
  @Event onShowMore: (row: XopcChatRow) => void = (_row: XopcChatRow): void => {};
  @Event onJumpToMessage: (messageId: string) => void = (_messageId: string): void => {};
  @Param activeSchedule: XopcChatSchedule | null = null;
  @Param draftSchedule: XopcChatSchedule | null = null;
  @Param scheduleLoaded: boolean = false;
  @Param scheduleBusy: boolean = false;
  @Param excludeChatPreviews: boolean = false;
  @Event onActivateSchedule: (scheduleId: string) => void = (_scheduleId: string): void => {};
  @Event onEditSchedule: (prefill: XopcChatSchedulePrefill) => void = (_prefill: XopcChatSchedulePrefill): void => {};
  @Event onCancelSchedule: (scheduleId: string) => void = (_scheduleId: string): void => {};
  @Computed get showPreview(): boolean { return this.previewEligible && chatMessageNeedsPreview(this.row); }
  @Computed get previewMarkdown(): string { return this.row.role === 'user' ? capabilityText(this.row.text, this.skillLabels).text : chatAnswerText(this.row); }
  @Computed get previewLines(): number { return chatMessagePreviewLines(this.row); }
  @Computed get visibleMedia(): XopcHistoryMedia[] {
    const artifacts = this.row.outcome?.deliverables || [];
    return (this.row.media || []).filter((file: XopcHistoryMedia): boolean => !artifacts.some((artifact): boolean => artifact.availability === 'available' && !!artifact.uri && artifact.uri === file.uri));
  }
  @Local mediaExpanded: boolean = false;
  @Computed get audioMedia(): XopcHistoryMedia[] {
    return this.visibleMedia.filter((file: XopcHistoryMedia): boolean => filePreviewKind(file.name, file.mimeType) === 'audio');
  }
  @Computed get fileMedia(): XopcHistoryMedia[] {
    return this.visibleMedia.filter((file: XopcHistoryMedia): boolean => filePreviewKind(file.name, file.mimeType) !== 'audio');
  }
  @Computed get imageMedia(): XopcHistoryMedia[] {
    return this.fileMedia.filter((file: XopcHistoryMedia): boolean => filePreviewKind(file.name, file.mimeType) === 'image');
  }
  @Computed get galleryMedia(): XopcHistoryMedia[] {
    const artifacts = (this.row.outcome?.deliverables || []).filter((item: XopcArtifact): boolean => item.availability === 'available'
      && !!(item.uri || item.workspaceRelativePath) && (item.kind === 'image' || item.mimeType?.startsWith('image/') === true))
      .map((item: XopcArtifact): XopcHistoryMedia => artifactMedia(item));
    return this.imageMedia.concat(artifacts);
  }
  @Computed get attachmentMedia(): XopcHistoryMedia[] {
    return this.fileMedia.filter((file: XopcHistoryMedia): boolean => filePreviewKind(file.name, file.mimeType) !== 'image');
  }
  @Computed get hasUserImages(): boolean {
    return this.row.role === 'user' && this.imageMedia.length > 0;
  }
  @Computed get hasUserBodyBelowImages(): boolean {
    return this.hasUserImages && (
      !!this.previewMarkdown || (this.row.refs?.length || 0) > 0 || this.audioMedia.length > 0 || this.attachmentMedia.length > 0
    );
  }
  @Computed get userImageOnly(): boolean {
    return this.hasUserImages && !this.row.replyTo && !this.hasUserBodyBelowImages;
  }
  @Computed get userSingleStandalonePhoto(): boolean {
    return this.userImageOnly && this.imageMedia.length === 1;
  }
  @Computed get displayedMedia(): XopcHistoryMedia[] { return this.mediaExpanded ? this.attachmentMedia : this.attachmentMedia.slice(0, 3); }
  @Computed get body(): XopcChatBlock[] {
    return (this.row.blocks || []).filter((block: XopcChatBlock): boolean =>
      block.kind === 'review' || chatIsAnswerBlock(block, !!this.row.live));
  }
  @Computed get hasProgress(): boolean {
    return !!this.row.live || !!this.row.executionActivity
      || (this.row.blocks || []).some((block: XopcChatBlock): boolean =>
        (block.kind === 'text' && block.presentation === 'narration') || block.kind === 'thinking'
          || block.kind === 'tool' || block.kind === 'plan' || block.kind === 'diff')
      || (this.row.toolCalls || []).length > 0 || (this.row.activityTools || []).length > 0;
  }

  private previewFadeColor(alpha: string): string {
    const background = this.row.role === 'user' ? this.colors.chat.bubble : this.colors.assistantBubble;
    const color = this.getUIContext().getHostContext()?.resourceManager.getColorSync(background) ?? 0xFFFFFFFF;
    return '#' + alpha + (color >>> 0).toString(16).padStart(8, '0').slice(2);
  }

  @Builder
  replyQuoteCard(replyTo: XopcMessageReplyTo) {
    Row({ space: 8 }) {
      Column() {}
        .width(3)
        .height(30)
        .borderRadius(1.5)
        .backgroundColor(this.colors.accent)
        .accessibilityLevel('no')
      Column({ space: 2 }) {
        Row({ space: 4 }) {
          SymbolGlyph($r('sys.symbol.arrowshape_turn_up_left'))
            .fontSize(11)
            .fontColor([this.colors.chat.secondary])
            .opacity(0.8)
            .accessibilityLevel('no')
          Text(replyTo.role === 'user'
            ? $r('app.string.chat_reply_you')
            : (replyTo.authorName || $r('app.string.chat_reply_assistant')))
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.chat.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        Text(replyTo.preview || replyTo.mediaSummary || $r('app.string.chat_reply_unavailable'))
          .fontSize(12)
          .fontColor(this.colors.tertiary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
    }
    .id('chat-message-reply-quote-' + this.row.id)
    .width('100%')
    .padding({ left: 8, right: 10, top: 7, bottom: 7 })
    .borderRadius(this.colors.corner(11))
    .clipShape(this.colors.cornerClip(11))
    .backgroundColor(this.colors.chat.card)
    .alignItems(VerticalAlign.Center)
    .accessibilityText($r('app.string.chat_reply_jump'))
    .onClick((): void => {
      if (!replyTo.unavailable && replyTo.messageId) {
        this.onJumpToMessage(replyTo.messageId);
      }
    }, CHAT_MESSAGE_TAP_SLOP_VP)
  }

  @Builder
  reference(ref: XopcContextRef) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        SymbolGlyph(ref.kind === 'task' ? $r('sys.symbol.checkmark_circle') : $r('sys.symbol.doc_text'))
          .fontSize(15).fontColor([this.colors.chat.secondary])
        Text(ref.title || ref.sourceId).fontSize(13).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.chat.secondary).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(12).fontColor([this.colors.chat.secondary])
      }.width('100%').height('100%').alignItems(VerticalAlign.Center)
    }.id('chat-reference-' + ref.kind + '-' + ref.sourceId).width('100%').height(40)
      .padding({ left: 10, right: 8 }).borderRadius(this.colors.corner(10)).clipShape(this.colors.cornerClip(10)).backgroundColor(this.colors.chat.card)
      .onClick((): void => {
        this.onNavigate({ page: ref.kind === 'task' ? 'tasks' : ref.kind === 'user_assertion' ? 'about-you' : 'notes', itemId: ref.sourceId });
      })
  }

  build() {
    if (this.hasUserImages) {
      Column({ space: 0 }) {
        if (this.row.replyTo && !this.selectingText) {
          Column() {
            this.replyQuoteCard(this.row.replyTo)
          }
            .width('100%')
            .padding({ left: 12, right: 12, top: 10, bottom: 8 })
        }
        Column() {
          XopcChatImageGrid({
            files: this.imageMedia,
            gallery: this.galleryMedia,
            conversationId: this.conversationId,
            userPhotoMode: true,
            fillWidth: !this.userSingleStandalonePhoto,
            topRadius: this.userImageOnly ? 18 : (this.row.replyTo ? 0 : 18),
            bottomRadius: this.userImageOnly ? 18 : (this.hasUserBodyBelowImages ? 0 : 18),
          })
        }
          .width('100%')
          .padding((this.userImageOnly || this.imageMedia.length === 1) ? 0 : {
            left: CHAT_USER_MEDIA_INSET_VP,
            right: CHAT_USER_MEDIA_INSET_VP,
            top: this.row.replyTo ? 0 : CHAT_USER_MULTI_PHOTO_VERTICAL_PADDING_VP,
            bottom: this.hasUserBodyBelowImages ? 0 : CHAT_USER_MULTI_PHOTO_VERTICAL_PADDING_VP,
          })
        if (this.hasUserBodyBelowImages) {
          if (this.imageMedia.length === 1) {
            Column() {}
              .width('100%')
              .height(0.5)
              .backgroundColor(this.colors.border)
              .opacity(0.6)
              .accessibilityLevel('no')
          }
          Column({ space: this.showPreview ? 2 : 8 }) {
            if (this.selectingText) {
              XopcChatSelectableText({ source: this.previewMarkdown, rowId: this.row.id,
                origin: this.selectionOrigin, canAskInSideChat: this.canAskInSideChat,
                onAskInSideChat: this.onAskInSideChat, onEndSelection: this.onEndSelection })
            } else if (this.showPreview) {
              Stack({ alignContent: Alignment.Bottom }) {
                XopcMarkdownView({ textSelectable: this.textSelectable, content: this.previewMarkdown, conversationId: this.conversationId, compactReading: true,
                  previewLineLimit: this.previewLines, onNavigate: this.onNavigate,
                  onPreviewTap: (): void => { this.onShowMore(this.row); } })
                Column() {}.width('100%').height(48)
                  .linearGradient({ direction: GradientDirection.Bottom,
                    colors: [[this.previewFadeColor('00'), 0], [this.previewFadeColor('FF'), 1]] })
                  .hitTestBehavior(HitTestMode.None).accessibilityLevel('no')
              }.id('chat-message-preview-' + this.row.id).width('100%')
                .accessibilityText($r('app.string.chat_message_detail'))
                .onClick((): void => { this.onShowMore(this.row); }, CHAT_MESSAGE_TAP_SLOP_VP)
            } else {
              if (this.previewMarkdown) {
                XopcMarkdownView({ textSelectable: this.textSelectable, content: this.previewMarkdown,
                  conversationId: this.conversationId, compactReading: true, onNavigate: this.onNavigate })
              }
              ForEach(this.row.refs || [], (ref: XopcContextRef) => {
                this.reference(ref)
              }, (ref: XopcContextRef): string => ref.kind + ':' + ref.sourceId)
              Repeat<XopcHistoryMedia>(this.audioMedia).each((item: RepeatItem<XopcHistoryMedia>) => {
                Row() {
                  Column() {
                    XopcChatMediaView({ file: item.item, conversationId: this.conversationId, inlineVoice: true })
                  }.width(this.row.text ? 148 : '100%')
                }.width('100%').justifyContent(FlexAlign.Start)
              }).key((file: XopcHistoryMedia): string => file.id || file.uri)
              if (this.attachmentMedia.length) {
                Repeat<XopcHistoryMedia>(this.displayedMedia).each((item: RepeatItem<XopcHistoryMedia>) => {
                  XopcChatMediaView({ file: item.item, conversationId: this.conversationId, compact: true, conversationCard: true, imageGallery: this.galleryMedia })
                }).key((file: XopcHistoryMedia): string => file.id || file.uri)
                if (this.attachmentMedia.length > 3) {
                  Button(this.mediaExpanded ? $r('app.string.chat_fewer_attachments')
                    : $r('app.string.chat_more_attachments', this.attachmentMedia.length - 3)).height(44).fontSize(13)
                    .backgroundColor(Color.Transparent).fontColor(this.colors.chat.action)
                    .onClick((): void => { this.mediaExpanded = !this.mediaExpanded; })
                }
              }
            }
          }
            .width('100%')
            .alignItems(HorizontalAlign.End)
            .padding({ left: 14, right: 14, top: 10, bottom: 11 })
        }
      }.width('100%').alignItems(HorizontalAlign.End)
    } else {
    Column({ space: this.showPreview ? 2 : 8 }) {
      if (this.row.role === 'assistant' && this.row.live && this.showWaiting && !chatAnswerStarted(this.row)) {
        XopcChatStepsView({ row: this.row,
          animateDots: this.connection === 'connected' && this.animateStreaming })
      }
      if (this.showFailure && this.row.outcome?.status === 'failed') {
        Text($r('app.string.chat_response_failed')).fontSize(13).fontColor(this.colors.danger)
      }
      if (this.row.role === 'user' && this.row.replyTo && !this.selectingText) {
        this.replyQuoteCard(this.row.replyTo)
      }
      if (this.selectingText) {
        XopcChatSelectableText({ source: this.previewMarkdown, rowId: this.row.id,
          origin: this.selectionOrigin, canAskInSideChat: this.canAskInSideChat,
          onAskInSideChat: this.onAskInSideChat, onEndSelection: this.onEndSelection })
      } else if (this.showPreview) {
        Stack({ alignContent: Alignment.Bottom }) {
          XopcMarkdownView({ textSelectable: this.textSelectable, content: this.previewMarkdown, conversationId: this.conversationId, compactReading: true,
            previewLineLimit: this.previewLines, onNavigate: this.onNavigate,
            onPreviewTap: (): void => { this.onShowMore(this.row); } })
          Column() {}.width('100%').height(48)
            .linearGradient({ direction: GradientDirection.Bottom,
              colors: [[this.previewFadeColor('00'), 0], [this.previewFadeColor('FF'), 1]] })
            .hitTestBehavior(HitTestMode.None).accessibilityLevel('no')
        }.id('chat-message-preview-' + this.row.id).width('100%')
          .accessibilityText($r('app.string.chat_message_detail'))
          .onClick((): void => { this.onShowMore(this.row); }, CHAT_MESSAGE_TAP_SLOP_VP)
      } else {
        if (this.row.role !== 'user') {
          ForEach(this.row.refs || [], (ref: XopcContextRef) => {
            this.reference(ref)
          }, (ref: XopcContextRef): string => ref.kind + ':' + ref.sourceId)
        }
        if (this.row.role === 'assistant') {
          if (this.row.voiceCallSummary) {
            XopcVoiceCallSummaryCard({
              summary: this.row.voiceCallSummary,
              onOpenTask: (taskId: string): void => {
                this.onNavigate({ page: 'task-chat', itemId: taskId });
              },
            })
          } else {
          Repeat<XopcChatBlock>(this.body).each((item: RepeatItem<XopcChatBlock>) => {
            if (item.item.kind === 'text' && item.item.text) {
              XopcChatAnswerView({
                textSelectable: this.textSelectable,
                inlineSelectionEnabled: this.inlineSelectionEnabled && !this.row.live,
                canAskInSideChat: this.canAskInSideChat,
                canReply: this.canReply,
                content: item.item.text,
                conversationId: this.conversationId,
                reveal: this.animateStreaming && !item.item.conversationSurface,
                liveStreaming: this.animateStreaming && item.item.conversationSurface === true,
                onReading: this.onReading,
                onNavigate: this.onNavigate,
                onInlineSelectionChange: this.onInlineSelectionChange,
                onInlineAskInSideChat: this.onAskInSideChat,
                onInlineReply: this.onInlineReply,
                onInlineMoreActions: this.onInlineMoreActions,
                onInlineTapBubble: this.onInlineTapBubble,
              })
            } else if (item.item.review) {
              Column({ space: 10 }) {
                Text($r('app.string.chat_review')).fontSize(16).fontWeight(FontWeight.Bold).fontColor(this.colors.foreground)
                Text(item.item.review.overallCorrectness === 'patch is incorrect' ? $r('app.string.chat_review_incorrect')
                  : item.item.review.overallCorrectness === 'patch is correct' ? $r('app.string.chat_review_correct') : $r('app.string.chat_review_unknown'))
                  .fontSize(12).fontColor(this.colors.chat.secondary)
                if (item.item.review.summary) { XopcMarkdownView({ textSelectable: this.textSelectable, content: item.item.review.summary, conversationId: this.conversationId,
                  compactReading: true, onNavigate: this.onNavigate }) }
                ForEach(item.item.review.findings || [], (finding: XopcReviewFinding, index: number) => {
                  Column({ space: 6 }) {
                    Text('P' + finding.priority + ' · ' + finding.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
                    if (finding.filePath) { Text(finding.filePath + (finding.lineStart ? ':' + finding.lineStart : '')).fontSize(12).fontFamily('monospace').fontColor(this.colors.chat.secondary).copyOption(this.textSelectable ? CopyOptions.LocalDevice : CopyOptions.None) }
                    XopcMarkdownView({ textSelectable: this.textSelectable, content: finding.body, conversationId: this.conversationId, compactReading: true,
                      onNavigate: this.onNavigate })
                  }.width('100%').padding(10).borderRadius(this.colors.corner(8)).backgroundColor(this.colors.grouped).alignItems(HorizontalAlign.Start)
                }, (finding: XopcReviewFinding, index: number): string => index + ':' + finding.title)
                if (item.item.review.overallExplanation) { XopcMarkdownView({ textSelectable: this.textSelectable, content: item.item.review.overallExplanation,
                  conversationId: this.conversationId, compactReading: true, onNavigate: this.onNavigate }) }
              }.id('chat-review-' + item.item.id).width('100%').padding(12).borderRadius(this.colors.corner(12))
                .backgroundColor(this.colors.grouped).alignItems(HorizontalAlign.Start)
            }
          }).key((block: XopcChatBlock): string => block.id)
          if (!this.body.length && !this.row.blocks && this.row.text) { XopcMarkdownView({ textSelectable: this.textSelectable, content: this.row.text,
            streaming: this.animateStreaming,
            onReading: this.onReading,
            conversationId: this.conversationId, compactReading: true, onNavigate: this.onNavigate }) }
          }
        } else if (this.row.role === 'user') {
          if (this.previewMarkdown) {
            XopcMarkdownView({ textSelectable: this.textSelectable, content: this.previewMarkdown,
              conversationId: this.conversationId, compactReading: true, onNavigate: this.onNavigate })
          }
          ForEach(this.row.refs || [], (ref: XopcContextRef) => {
            this.reference(ref)
          }, (ref: XopcContextRef): string => ref.kind + ':' + ref.sourceId)
        } else {
          Text(this.row.text).fontSize(13).fontColor(this.colors.chat.secondary).copyOption(this.textSelectable ? CopyOptions.LocalDevice : CopyOptions.None)
        }
        Repeat<XopcHistoryMedia>(this.audioMedia).each((item: RepeatItem<XopcHistoryMedia>) => {
          if (this.row.role === 'user') {
            Row() {
              Column() {
                XopcChatMediaView({ file: item.item, conversationId: this.conversationId, inlineVoice: true })
              }.width(this.row.text ? 148 : '100%')
            }.width('100%').justifyContent(FlexAlign.Start)
          } else {
            XopcChatMediaView({ file: item.item, conversationId: this.conversationId, conversationCard: true })
          }
        }).key((file: XopcHistoryMedia): string => file.id || file.uri)
        if (this.imageMedia.length) {
          XopcChatImageGrid({ files: this.imageMedia, gallery: this.galleryMedia, conversationId: this.conversationId })
        }
        if (this.attachmentMedia.length) {
          if (this.row.role !== 'user') {
            Text($r('app.string.chat_attachments_heading')).fontSize(12).fontWeight(FontWeight.Medium)
              .fontColor(this.colors.chat.secondary)
          }
          Repeat<XopcHistoryMedia>(this.displayedMedia).each((item: RepeatItem<XopcHistoryMedia>) => {
            XopcChatMediaView({ file: item.item, conversationId: this.conversationId, compact: true, conversationCard: true, imageGallery: this.galleryMedia })
          }).key((file: XopcHistoryMedia): string => file.id || file.uri)
          if (this.attachmentMedia.length > 3) {
            Button(this.mediaExpanded ? $r('app.string.chat_fewer_attachments')
              : $r('app.string.chat_more_attachments', this.attachmentMedia.length - 3)).height(44).fontSize(13)
              .backgroundColor(Color.Transparent).fontColor(this.colors.chat.action)
              .onClick((): void => { this.mediaExpanded = !this.mediaExpanded; })
          }
        }
      }
      if (this.row.role === 'assistant') {
        XopcChatResultTail({ row: this.row, conversationId: this.conversationId, messageImageGallery: this.galleryMedia,
          activeSchedule: this.activeSchedule, draftSchedule: this.draftSchedule,
          scheduleLoaded: this.scheduleLoaded, scheduleBusy: this.scheduleBusy,
          excludeChatPreviews: this.excludeChatPreviews, skillLabels: this.skillLabels,
          onActivateSchedule: this.onActivateSchedule, onEditSchedule: this.onEditSchedule, onCancelSchedule: this.onCancelSchedule,
          onNavigate: this.onNavigate, onFillDraft: this.onFillDraft })
      }
    }.width('100%').alignItems(this.row.role === 'user' ? HorizontalAlign.End : HorizontalAlign.Start)
    }
  }
}

@ComponentV2
struct XopcChatAnswerView {
  @Param content: string = '';
  @Param conversationId: string = '';
  @Param reveal: boolean = false;
  @Param liveStreaming: boolean = false;
  @Param textSelectable: boolean = false;
  @Param inlineSelectionEnabled: boolean = false;
  @Param canAskInSideChat: boolean = false;
  @Param canReply: boolean = false;
  @Event onReading: () => void = (): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Event onInlineSelectionChange: (segmentId: string, selectedText: string) => void =
    (_segmentId: string, _selectedText: string): void => {};
  @Event onInlineAskInSideChat: (snippet: string) => void = (_snippet: string): void => {};
  @Event onInlineReply: () => void = (): void => {};
  @Event onInlineMoreActions: () => void = (): void => {};
  @Event onInlineTapBubble: () => void = (): void => {};
  @Local displayedText: string = '';
  private pacer: XopcAdaptiveStreamPacer = new XopcAdaptiveStreamPacer(0);
  private revealTimer: number = -1;
  private targetText: string = '';
  private engaged: boolean = false;
  private initialized: boolean = false;
  aboutToAppear(): void { this.syncAnswer(true); }
  @Monitor('content', 'reveal', 'liveStreaming') onContentChange(): void { this.syncAnswer(false); }
  aboutToDisappear(): void { clearTimeout(this.revealTimer); this.revealTimer = -1; }
  private clearTimer(): void {
    if (this.revealTimer !== -1) {
      clearTimeout(this.revealTimer);
      this.revealTimer = -1;
    }
  }
  private syncAnswer(initial: boolean): void {
    const now = Date.now();
    this.targetText = this.content;
    if (initial || !this.initialized) {
      this.initialized = true;
      this.clearTimer();
      this.engaged = this.liveStreaming || this.reveal;
      const opening = XopcAdaptiveStreamPacer.initialDisplayLength(this.content, this.liveStreaming, this.reveal);
      this.pacer.reset(this.content.length);
      this.displayedText = opening >= this.content.length ? this.content : this.content.slice(0, opening);
      if (this.displayedText.length < this.targetText.length) this.scheduleStep();
      return;
    }
    if (this.liveStreaming || this.reveal) this.engaged = true;
    if (!this.engaged || (this.displayedText && !this.content.startsWith(this.displayedText))) {
      this.clearTimer();
      this.pacer.reset(this.content.length);
      this.displayedText = this.content;
      if (!this.liveStreaming && !this.reveal) this.engaged = false;
      return;
    }
    this.pacer.observe(this.content.length, now);
    if (this.displayedText.length < this.targetText.length) {
      this.scheduleStep();
    } else if (!this.liveStreaming && !this.reveal) {
      this.engaged = false;
    }
  }
  private scheduleStep(): void {
    if (this.revealTimer !== -1 || this.displayedText.length >= this.targetText.length) return;
    const intervalMs = XopcAdaptiveStreamPacer.commitIntervalMs(this.targetText);
    this.revealTimer = setTimeout((): void => {
      this.revealTimer = -1;
      if (!this.targetText.startsWith(this.displayedText)) {
        this.pacer.reset(this.targetText.length);
        this.displayedText = this.targetText;
        if (!this.liveStreaming && !this.reveal) this.engaged = false;
        return;
      }
      const next = this.pacer.nextLength(
        this.displayedText.length, this.targetText, Date.now(), !this.liveStreaming);
      if (next !== this.displayedText.length) {
        this.displayedText = next >= this.targetText.length ? this.targetText : this.targetText.slice(0, next);
      }
      if (this.displayedText.length < this.targetText.length) {
        this.scheduleStep();
      } else if (!this.liveStreaming && !this.reveal) {
        this.engaged = false;
      }
    }, intervalMs);
  }
  build() {
    XopcMarkdownView({
      textSelectable: this.textSelectable || this.inlineSelectionEnabled,
      inlineSelectionEnabled: this.inlineSelectionEnabled,
      canAskInSideChat: this.canAskInSideChat,
      canReply: this.canReply,
      content: this.displayedText,
      conversationId: this.conversationId,
      compactReading: true,
      streaming: this.liveStreaming || this.displayedText.length < this.content.length,
      onReading: this.onReading,
      onNavigate: this.onNavigate,
      onInlineSelectionChange: this.onInlineSelectionChange,
      onInlineAskInSideChat: this.onInlineAskInSideChat,
      onInlineReply: this.onInlineReply,
      onInlineMoreActions: this.onInlineMoreActions,
      onInlineTapBubble: this.onInlineTapBubble,
    })
  }
}
