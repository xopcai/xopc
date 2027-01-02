import { CompanionJobsButton } from './CompanionJobs';
import { capabilityText, capabilityDisplayOffset, capabilityWireOffset, editCapabilityText, XopcCapabilityText } from '../common/capabilityText';
import { loadDesktopChatTarget, reselectDesktopChatTarget, XopcDesktopChatTarget } from '../repository/deviceConnectionsRepository';
import { XopcConversationShare } from './ConversationShare';
import { LengthMetrics, SymbolGlyphModifier } from '@kit.ArkUI';
import { vibrator } from '@kit.SensorServiceKit';
import { xopcConfirmDialog, xopcContextMenuOptions, xopcHandoffDialog, xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { xopcHaptic } from '../common/haptics';
import { XopcMessageMenuPoint, XopcMessageMenuRect } from '../common/messageMenuPlacement';
import { XopcMessageMenuOverlay } from './ui/XopcMessageMenuOverlay';
import { XOPC_MOTION_EXIT_MS, XOPC_MOTION_MICRO_MS, XOPC_MOTION_STANDARD_MS, xopcClickEffect, xopcComposerSpring, xopcFadeTransition, xopcFloatingMenuTransition, xopcMotionDuration, xopcPopTransition, xopcSnapSpring, xopcStandardCurve, xopcWithMotion } from '../common/motionTokens';
import { XopcTaskChatHeader } from './TaskChatHeader';
import { XopcWorkspaceItem } from '../model/workspace';
import { XopcWorkspaceRepository } from '../repository/workspaceRepository';
import { XopcChatRenderKeys } from '../common/chatRenderKeys';
import type { XopcAgentReaction } from '../model/chat';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { userErrorMessage } from '../common/userError';
import { voiceInputErrorMessage } from '../common/voiceInputError';
import { XopcTransientNotice } from '../common/transientNotice';
import { chatDraftIntake, XopcChatDraftIntake } from '../service/chatDraftIntake';
import { XopcChatViewModel } from '../viewmodel/chatViewModel';
import { cloudRuntimeModel } from '../viewmodel/cloudRuntimeViewModel';
import { connectionModel } from '../viewmodel/connectionViewModel';
import { XopcConversationMcpAction } from './ConversationMcpAction';
import { XopcChatRow, XopcChatAttachment, XopcChatBlock, XopcChatPreviewSurface, XopcComposerReplyTarget, XopcContextRef, XopcReferenceItem,
  XopcHistoryMedia, XopcChatAgent, XopcHostDirectory,
  XopcSecretRequestView, XopcSecretSubmission, XopcSessionItem } from '../model/chat';
import { XopcChatMessageContent } from './ChatMessageContent';
import { ChatPreviewPanel } from './ChatPreviewPanel';
import { chatPreviewSurfaces } from '../common/chatRichUi';
import { XopcAdaThinkingBubble, XopcChatStepsView } from './ChatStepsView';
import { chatHasRunningTool, chatStageStatus } from '../common/chatLiveActivity';
import { CHAT_ACTION_PANEL_CLOSE_MS, CHAT_ACTION_PANEL_OPEN_MS, XopcChatActionPanel } from './ChatActionPanel';
import { newSessionPreferences } from '../service/newSessionPreferences';
import { chatAnswerText, chatAnswerStarted } from '../common/chatRichContent';
import { formatScheduleCadence, formatScheduleStatusLabel } from '../common/chatScheduleHelpers';
import { XopcChatSchedulePrefill } from '../model/chatSchedule';
import { XopcChatScheduleViewModel } from '../viewmodel/chatScheduleViewModel';
import { XopcChatScheduleDock } from './ChatScheduleDock';
import { XopcChatScheduleSheet } from './ChatScheduleSheet';
import { extractMarkdownCodeBlocks } from '../common/chatDisplay';
import {
  XopcChatComposerSendButton,
  XopcChatComposerShell,
  XopcChatComposerStopButton,
  XopcChatDraftAttachmentStrip,
} from './ChatComposerShared';
import { XopcGeneratedMediaRow, XopcGeneratedVideoDrawer } from './GeneratedMediaView';
import { generatedMusicPlayback, XopcGeneratedMusicPlayback } from '../service/generatedMusicPlayback';
import { XopcMusicTrack } from '../model/musicPlayback';
import { XopcMusicMiniPlayer } from './MusicPlaybackView';
import { XopcGeneratedMediaViewModel } from '../viewmodel/generatedMediaViewModel';
import { XopcGeneratedMediaCard } from '../model/generatedMedia';
import { generatedMediaByReply } from '../common/generatedMedia';
import { chatSpeechReplies } from '../common/chatAutoRead';
import { common } from '@kit.AbilityKit';
import { voiceCapture, XopcVoiceCapture } from '../service/voiceCapture';
import { appSettings, XopcSettings } from '../service/settings';
import { pickChatAttachment, readChatAttachment } from '../service/chatAttachmentPicker';
import { XopcChatOptions } from './ChatOptions';
import { XopcChatOptionsViewModel } from '../viewmodel/chatOptionsViewModel';
import { XopcMobileRoute } from '../model/home';
import { XopcChatWelcome } from './ChatWelcome';
import { XopcChatStarterDeck } from './ChatStarterDeck';
import {
  XopcStarterCard,
  XopcStarterContextBinding,
  XopcStarterDeckState,
  XopcStarterFeedbackAction,
  XopcStarterGreeting,
} from '../model/chatStarters';
import { chatStartersService } from '../service/chatStartersService';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { XopcChatContext } from './ChatContext';
import { XopcChatContextViewModel } from '../viewmodel/chatContextViewModel';
import { MAX_ATTACHMENTS, validateAttachmentSize } from '../common/attachments';
import { copyChatMessage, saveChatMessage } from '../service/chatMessageActions';
import { XopcChatMenuTouch, XopcChatTextSelectionSheet } from './ChatSelectableText';
import { shareSelectedChatText } from '../service/chatMediaShare';
import { pickChatPhoto, pickChatPhotoUris } from '../service/chatPhotoPicker';
import { XopcChatPromptViewModel } from '../viewmodel/chatPromptViewModel';
import { XopcConnectionWaitViewModel } from '../viewmodel/connectionWaitViewModel';
import { XopcChatPrompt } from './ChatPrompt';
import { XopcSecretRequestCard } from './SecretRequestCard';
import { XopcBrowserInputCard, XopcBrowserTakeoverCard } from './BrowserInteractionCards';
import { XopcBrowserInputFormView, XopcBrowserTakeoverView } from '../model/browserInteraction';
import { BrowserLiveStatus } from '../common/browserLiveCoordinate';
import { BrowserTakeoverLifecycleEvent, browserLiveController, XopcBrowserLiveController } from '../service/browserLiveAccess';
import { XopcChatConnectionWait } from './ChatConnectionWait';
import { chatReadAloud, XopcChatReadAloud } from '../service/chatReadAloud';
import { chatSessionCache } from '../service/chatSessionCache';
import { XopcChatDrafts } from '../service/chatDrafts';
import { gatewaySession } from '../service/gatewaySession';
import { XopcChatPaletteViewModel } from '../viewmodel/chatPaletteViewModel';
import { XopcPaletteItem } from '../common/composerTokens';
import { COMPOSER_ADD_ACTION_SIZE_VP, COMPOSER_INPUT_MIN, COMPOSER_INPUT_MAX, COMPOSER_TOOL_SIZE,
  ROOT_COMPOSER_VERTICAL_PADDING_VP,
  ROOT_DOCK_HORIZONTAL_PADDING_VP, ROOT_DOCK_KEYBOARD_SPACING_VP, ROOT_DOCK_TOP_PADDING_VP,
  composerExpanded, composerHasPayload } from '../common/composerLayout';
import { XopcChatDraft } from '../service/chatDrafts';
import { shareIntake } from '../service/shareIntake';
import { voiceCall, XopcVoiceCall } from '../service/voiceCall';
import { resolveVoiceRecordingDestination, XopcVoiceRecordingDestination } from '../common/voiceRecordingGesture';
import { seedChatMediaCache } from '../service/chatMedia';
import { advanceAssistantAudio, latestAssistantAudio, XopcAssistantAudioState } from '../common/assistantAudioAutoplay';
import { assistantAudioAutoplay } from '../service/assistantAudioAutoplay';
import { chatMessageNeedsPreview, chatMessagePreviewEligible, latestChatMessageId } from '../common/chatMessagePreview';
import {
  CHAT_MESSAGE_MAX_WIDTH,
  chatAssistantBubbleWidth,
  chatHasAssistantCardContent,
  chatTextBubbleWidth,
  chatUserHasImages,
  chatUserImageCount,
  chatUserImageOnly,
  chatUserPhotoBubbleWidth,
  chatUserReplyBubbleWidth,
} from '../common/chatBubbleLayout';
import { CHAT_MESSAGE_TAP_SLOP_VP, CHAT_SIDEBAR_PAN_DISTANCE_VP, CHAT_SIDEBAR_PAN_TAG,
  canStartChatSidebarPan } from '../common/chatSidebarGesture';
import {
  SWIPE_REPLY_PAN_TAG,
  SWIPE_REPLY_SLOP_VP,
  SwipeReplyArmState,
  buildComposerReplyTarget,
  canStartSwipeToReplyPan,
  computeSwipeReplyBadgeOffsetY,
  findPresentationRowIndexByReplyId,
  isQuotableChatRow,
  stepSwipeToReply,
} from '../common/swipeToReply';
import { MARKDOWN_HORIZONTAL_SCROLL_ID_PREFIX } from '../common/markdownLayout';
import { chatPresentationRows } from '../common/chatPresentation';
import { chatTimeSeparatorLabel } from '../common/chatTime';
import { XOPC_DOCK_FADE_HEIGHT_VP, XopcAnimatedChatSkeleton, XopcBrandLoading, XopcListSkeleton, XopcSheetHeader, xopcDockGradient } from './MobileComponents';
import { XopcMemoryReceipt, XopcTurnExecutionContextResponse, XopcTurnMemoryReference } from '../model/userUnderstanding';
import { XopcAssistantRecord, XopcAssistantReadTarget, XopcAssistantUnreadSnapshot } from '../model/assistant';
import { XopcAssistantAvatar } from './AssistantAvatar';
import { XopcAssistantChatActivity } from './AssistantChatActivity';
import { agentDisplayName, agentExternalRuntimeBadge } from '../common/agentPresentation';
import {
  chatContextStrip,
  chatHeaderIdentity,
  chatModelSubtitleParts,
  XopcChatContextStrip,
  XopcChatHeaderIdentity,
  XopcChatHeaderModelParts,
} from '../common/chatHeaderPresentation';
import { FLOATING_TAB_BAR_COMPOSER_GAP_VP } from '../common/mobileTabNavigation';
import {
  formatQuoteForMainChat,
  sideChatIsRunning,
  sideChatNeedsAttention,
  sideChatPillTitle,
} from '../common/sideChatState';
import { XopcSideChatSelection, XopcSideChatView } from '../model/sideChat';
import { sideChatStore, XopcSideChatStore } from '../viewmodel/sideChatStore';
import { XopcSideChatSettingsSheet } from './SideChatSettingsSheet';
import {
  AssistantIdeaItem,
  AssistantIdeaSlotSession,
  PendingAssistantIdeaAction,
  assistantIdeaCaretOffset,
  assistantIdeaHasSlots,
  assistantIdeaInitialSlotIndex,
  assistantIdeaReplaceSlot,
} from '../common/assistantIdeas';
import { XopcAssistantIdeasCollar, XopcAssistantIdeasSheet } from './AssistantIdeasViews';
import { XopcSideChatSheet } from './SideChatSheet';
import { XopcChatComplianceNotice } from './ComplianceDisclosure';
import { complianceStore } from '../service/complianceStore';
import {
  XopcChatContextStripBar,
  XopcDesktopTargetCollarChip,
  XopcDraftQuickSetupCollarChips,
  XopcTaskDetailsCollarChip,
} from './ChatCollarChips';
import { XopcChatHandoffIncomingBanner, XopcChatHandoffOutgoingBanner } from './ChatHandoffBanners';
import { XopcChatImageEditorSheet } from './ChatImageEditorSheet';
import { XopcChatMessageDetailSheet } from './ChatMessageDetailSheet';
import { XopcChatMessageSearchSheet } from './ChatMessageSearchSheet';
import { XopcChatVoiceGestureFeedback } from './ChatVoiceGestureFeedback';
import {
  chatVoiceDurationText,
  chatVoiceHoldHint,
  XopcChatMessageMenuAction,
  XopcChatReadingAnchor,
  XopcGeneratedMediaReply,
} from './chatViewHelpers';

const chatReadingAnchors: Map<string, XopcChatReadingAnchor> = new Map<string, XopcChatReadingAnchor>();
let readAloudOwnerSequence: number = 0;

@ComponentV2
export struct XopcChatView {
  @Local generatedMedia: XopcGeneratedMediaViewModel = new XopcGeneratedMediaViewModel();
  @Local browserLive: XopcBrowserLiveController = browserLiveController;
  @Local sideChats: XopcSideChatStore = sideChatStore;
  @Local generatedVideo?: XopcGeneratedMediaCard;
  @Local generatedVideoOpen: boolean = false;
  @Local pinPlayingMusic: boolean = false;
  @Local generatedMusic: XopcGeneratedMusicPlayback = generatedMusicPlayback;
  @Local adaIdeasSheetOpen: boolean = false;
  @Local activeIdeaSlotSession?: AssistantIdeaSlotSession = undefined;
  private pendingAssistantIdeaAction?: PendingAssistantIdeaAction = undefined;
  private removeTakeoverLifecycleListener?: () => void;
  private locatedMusicRevision: number = 0;
  private generatedPlaybackScope: string = '';
  @Computed get generatedMediaGroups(): Map<string, XopcGeneratedMediaCard[]> {
    const cards = this.generatedMedia.cards;
    if (!cards.length) return new Map<string, XopcGeneratedMediaCard[]>();
    return generatedMediaByReply(cards, this.presentationRows, this.assistantConversation);
  }
  @Computed get generatedMediaChinese(): boolean { return appSettings.effectiveLanguage().startsWith('zh'); }
  @Monitor('generatedMusic.sourceRevision', 'generatedMediaGroups', 'chat.selectedId', 'activePage')
  locateMusicSource(): void {
    const revision = this.generatedMusic.sourceRevision;
    const track = this.generatedMusic.track;
    if (!this.activePage || !track || this.chat.selectedId !== track.conversationId
      || revision === this.locatedMusicRevision) return;
    for (const row of this.generatedMediaGroups.keys()) {
      const cards = this.generatedMediaGroups.get(row);
      if (!cards?.some((card: XopcGeneratedMediaCard): boolean => card.item.id === track.id)) continue;
      const index = row ? this.presentationRows.findIndex((entry: XopcChatRow): boolean => entry.id === row)
        : this.presentationRows.length;
      if (index < 0) return;
      this.locatedMusicRevision = revision;
      this.pauseAutomaticScroll();
      this.messagesScroller.scrollToIndex(index + this.leadingListItems(), false, row ? ScrollAlign.START : ScrollAlign.END);
      return;
    }
  }
  @Computed get showMusicMiniPlayer(): boolean {
    const track = this.generatedMusic.track;
    return this.activePage && !!track && (track.conversationId !== this.chat.selectedId ||
      !this.generatedMedia.cards.some((card: XopcGeneratedMediaCard): boolean => card.item.id === track.id));
  }
  @Computed get activeBrowserStatus(): BrowserLiveStatus | undefined {
    const _rev = this.browserLive.statusRevision;
    if (_rev < 0) return undefined;
    return this.browserLive.statusFor(this.chat.selectedId);
  }
  @Local colors: XopcThemeColors = appThemeColors;
  @Local preferences: XopcSettings = appSettings;
  @Param requestedId: string = '';
  @Param taskId: string = '';
  @Event onTaskClose: () => void = (): void => {};
  @Param requestRevision: number = 0;
  @Param focusRevision: number = 0;
  @Param intakeRevision: number = 0;
  @Param intakeText: string = '';
  @Param activePage: boolean = true;
  @Param embedded: boolean = false;
  @Param automationSetup: boolean = false;
  @Param projectChat: boolean = false;
  @Event onProjectClose: () => void = (): void => {};
  @Param sessionChat: boolean = false;
  @Param rootChat: boolean = false;
  @Event onSessionClose: () => void = (): void => {};
  @Param bottomChromeInset: number = 0;
  @Param scrollToLatestRevision: number = 0;
  @Event onOverlayActiveChange: (active: boolean) => void = (_active: boolean): void => {};
  @Param scopedProjectName: string = '';
  @Param assistant: XopcAssistantRecord | null = null;
  @Local searchOpen: boolean = false;
  @Computed get chatTopInset(): number {
    return this.embedded ? 0 : this.getUIContext().px2vp(this.layout.systemTopInsetPx);
  }
  @Computed get assistantConversation(): boolean {
    return !this.sessionChat && this.assistant?.state === 'ready' && this.chat.selectedId === this.assistant.conversationId;
  }
  @Local floatingHeaderHeight: number = 0;
  @Local connectionBannerHeight: number = 0;
  @Computed get networkNotice(): string {
    if (connectionModel.activeIsCloud && (cloudRuntimeModel.isWaking || cloudRuntimeModel.insufficientCredits || cloudRuntimeModel.inviteRequired)) return '';
    if (this.hasConnectionIssue()) return '';
    if (this.chat.connection === 'connected') {
      return !this.chat.loading && (this.chat.cachedHistory || this.hasChatConnectionError) ? 'sync' : '';
    }
    if (!this.chat.connectionNotice) return '';
    if (this.chat.connection === 'network_offline') return 'offline';
    return this.chat.connectionNotice === 'retry' ? 'retry' : 'progress';
  }
  @Computed get hasChatConnectionError(): boolean {
    return !!this.chat.connectionError && this.chat.error === this.chat.connectionError;
  }
  @Computed get showConnectionBanner(): boolean {
    return this.hasConnectionIssue() || (!!this.chat.error && !this.hasChatConnectionError);
  }
  @Event onOpenSidebar: () => void = (): void => {};
  @Param sidebarSwipeWidth: number = 0;
  @Param sidebarSwipeEnabled: boolean = false;
  @Event onSidebarDragStart: (offsetX: number) => void = (_offsetX: number): void => {};
  @Event onSidebarDragUpdate: (offsetX: number) => void = (_offsetX: number): void => {};
  @Event onSidebarDragEnd: (offsetX: number, velocityX: number) => void = (_offsetX: number, _velocityX: number): void => {};
  @Event onSidebarDragCancel: () => void = (): void => {};
  @Event onNewOrdinaryChat: () => void = (): void => {};
  @Event onOpenAssistant: () => void = (): void => {};
  @Event onLocalChatCreated: (id: string) => void = (_id: string): void => {};
  @Event onConversationUnavailable: (id: string) => void = (_id: string): void => {};
  @Computed get chatHeaderHeight(): number {
    if (this.taskId) return 72 + this.chatTopInset;
    return this.embedded ? 0 : this.floatingHeaderHeight;
  }
  @Computed get overlayHeaderHeight(): number {
    return this.showConnectionBanner ? 0 : this.chatHeaderHeight;
  }
  @Local stickyMusicHeight: number = 0;
  @Computed get messageHeaderClearance(): number {
    return this.pinPlayingMusic ? Math.max(this.overlayHeaderHeight, this.chatHeaderHeight) + 4 + this.stickyMusicHeight
      : this.overlayHeaderHeight;
  }
  @Event onConversationChange: (id: string) => void = (_id: string): void => {};
  @Param assistantUnread: XopcAssistantUnreadSnapshot | null = null;
  @Event onAssistantReadTargetChange: (target?: XopcAssistantReadTarget) => void =
    (_target?: XopcAssistantReadTarget): void => {};
  @Param sessionUnread: XopcAssistantUnreadSnapshot | null = null;
  @Event onSessionReadTargetChange: (target?: XopcAssistantReadTarget) => void =
    (_target?: XopcAssistantReadTarget): void => {};
  @Event onNavigate: (route: XopcMobileRoute) => void = (_route: XopcMobileRoute): void => {};
  @Local chat: XopcChatViewModel = new XopcChatViewModel();
  @Local options: XopcChatOptionsViewModel = new XopcChatOptionsViewModel();
  @Local context: XopcChatContextViewModel = new XopcChatContextViewModel();
  @Local prompt: XopcChatPromptViewModel = new XopcChatPromptViewModel();
  @Local connectionWait: XopcConnectionWaitViewModel = new XopcConnectionWaitViewModel();
  @Local scheduleVm: XopcChatScheduleViewModel = new XopcChatScheduleViewModel();
  @Local scheduleSheetOpen: boolean = false;
  @Local scheduleSheetTab: string = 'config';
  @Local scheduleSheetPrefill?: XopcChatSchedulePrefill = undefined;
  @Local starterDeckState: XopcStarterDeckState = 'collapsed';
  @Local starterCards: XopcStarterCard[] = [];
  @Local starterGreeting?: XopcStarterGreeting = undefined;
  @Local focusedStarterCard?: XopcStarterCard = undefined;
  @Local starterRefreshing: boolean = false;
  @Local starterBusyCardId: string = '';
  private starterLoadGeneration: number = 0;
  @Local memoryRefsSheetOpen: boolean = false;
  @Local memoryRefsTurnId: string = '';
  @Local memoryRefsLoading: boolean = false;
  @Local memoryRefsError: string = '';
  @Local memoryRefs: XopcTurnMemoryReference[] = [];
  @Local memoryRefsHiddenIds: string[] = [];
  @Local memoryRefsMarkedIds: string[] = [];
  @Local memoryRefsBusyId: string = '';
  @Local memoryRefsActionError: string = '';
  @Local revertedMemoryIds: string[] = [];
  @Local revertingMemoryId: string = '';
  @Local taskDetailItem?: XopcWorkspaceItem = undefined;
  @Local taskActionBusy: boolean = false;
  private taskWorkspaceRepository: XopcWorkspaceRepository = new XopcWorkspaceRepository();
  private taskRefreshTimer: number = -1;
  private taskDetailGeneration: number = 0;

  @Computed get proactiveStarterEligible(): boolean {
    return !this.assistantConversation && !this.taskId && !this.embedded && !this.automationSetup
      && !this.chat.loading && !this.chat.rows.length && !this.chat.liveRow && !this.chat.runId
      && !this.generatedMediaGroups.size && !this.chat.answeredSecretRequests.length
      && !this.chat.browserInputForms.length && !this.chat.browserTakeovers.length;
  }

  @Computed get starterProjectId(): string {
    return this.context.summary?.work.project?.id || this.chat.projectId || '';
  }

  @Computed get starterProjectName(): string {
    return this.context.summary?.work.project?.title || this.scopedProjectName || '';
  }

  @Computed get starterOverlayVisible(): boolean {
    return this.proactiveStarterEligible && this.starterDeckState !== 'collapsed'
      && (this.starterDeckState === 'expanded' || !!this.focusedStarterCard);
  }

  @Computed get starterComposerActive(): boolean {
    return this.composerFocused || this.draft.trim().length > 0 || this.draftComposing
      || this.attachments.length > 0 || this.refs.length > 0;
  }

  @Computed get focusedStarterBinding(): XopcStarterContextBinding | undefined {
    return this.starterOverlayVisible && this.starterDeckState === 'focused'
      ? this.focusedStarterCard?.contextBinding
      : undefined;
  }

  @Monitor('activePage', 'proactiveStarterEligible', 'starterProjectId', 'preferences.language', 'chat.connection')
  onStarterScopeChange(): void {
    if (!this.proactiveStarterEligible) {
      this.starterDeckState = 'collapsed';
      this.focusedStarterCard = undefined;
      return;
    }
    if (!this.activePage || this.disposed) return;
    void this.loadStarters(false);
  }

  private async loadStarters(forceRefresh: boolean): Promise<void> {
    const generation = ++this.starterLoadGeneration;
    const language = appSettings.effectiveLanguage();
    const projectId = this.starterProjectId;
    if (!forceRefresh) {
      const cached = chatStartersService.cached(language, projectId);
      if (cached) {
        this.starterGreeting = cached.greeting;
        this.starterCards = cached.cards;
      } else {
        this.starterCards = [];
        this.focusedStarterCard = undefined;
        this.starterDeckState = 'collapsed';
      }
    }
    if (this.chat.connection !== 'connected' && !forceRefresh) return;
    if (forceRefresh) this.starterRefreshing = true;
    try {
      const fresh = await chatStartersService.load(language, projectId);
      if (generation !== this.starterLoadGeneration || this.disposed) return;
      this.starterGreeting = fresh.greeting;
      this.starterCards = fresh.cards;
      if (this.focusedStarterCard && !fresh.cards.some((item: XopcStarterCard): boolean => item.id === this.focusedStarterCard?.id)) {
        this.focusedStarterCard = undefined;
        this.starterDeckState = fresh.cards.length > 0 ? 'expanded' : 'collapsed';
      } else if (this.starterDeckState !== 'collapsed' && fresh.cards.length === 0) {
        this.starterDeckState = 'collapsed';
      }
    } catch (_) {
      if (forceRefresh && generation === this.starterLoadGeneration && !this.disposed) {
        xopcToast(this.getUIContext(), $r('app.string.chat_starter_action_failed'));
      }
    } finally {
      if (generation === this.starterLoadGeneration) this.starterRefreshing = false;
    }
  }

  private starterOverlayTransition(): TransitionEffect {
    if (this.layout.reduceMotion) return TransitionEffect.IDENTITY;
    return TransitionEffect.asymmetric(
      TransitionEffect.OPACITY.combine(TransitionEffect.scale({ x: 0.98, y: 0.98 }))
        .animation({ duration: XOPC_MOTION_STANDARD_MS, curve: xopcStandardCurve() }),
      TransitionEffect.OPACITY
        .animation({ duration: XOPC_MOTION_EXIT_MS, curve: xopcStandardCurve() }),
    );
  }

  private expandStarterDeck(): void {
    if (!this.starterCards.length) return;
    this.dismissComposer();
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, xopcStandardCurve(), (): void => {
      this.starterDeckState = 'expanded';
    }, undefined, !this.visible || this.layout.reduceMotion);
  }

  private collapseStarterDeck(): void {
    this.dismissComposer();
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_EXIT_MS, xopcStandardCurve(), (): void => {
      this.starterDeckState = 'collapsed';
      this.focusedStarterCard = undefined;
    }, undefined, !this.visible || this.layout.reduceMotion);
  }

  private focusStarterCard(card: XopcStarterCard): void {
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, xopcStandardCurve(), (): void => {
      this.focusedStarterCard = card;
      this.starterDeckState = 'focused';
    }, undefined, !this.visible || this.layout.reduceMotion);
    void this.fillProductDraft(card.prefillPrompt);
  }

  private exitFocusedStarter(): void {
    const prefill = this.focusedStarterCard?.prefillPrompt ?? '';
    if (prefill && this.draft === prefill) {
      this.draft = '';
      this.cursor = 0;
      this.saveDraft();
    }
    this.dismissComposer();
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, xopcStandardCurve(), (): void => {
      this.focusedStarterCard = undefined;
      this.starterDeckState = this.starterCards.length > 0 ? 'expanded' : 'collapsed';
    }, undefined, !this.visible || this.layout.reduceMotion);
  }

  private completeFocusedStarterOnSend(): void {
    const focusedStarter = this.starterDeckState === 'focused' ? this.focusedStarterCard : undefined;
    if (!focusedStarter) return;
    const starterLanguage = appSettings.effectiveLanguage();
    const starterProjectId = this.starterProjectId;
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_EXIT_MS, xopcStandardCurve(), (): void => {
      this.starterCards = this.starterCards.filter((item: XopcStarterCard): boolean => item.id !== focusedStarter.id);
      this.focusedStarterCard = undefined;
      this.starterDeckState = 'collapsed';
    }, undefined, !this.visible || this.layout.reduceMotion);
    void chatStartersService.submitFeedback(focusedStarter, 'discussed', starterLanguage, starterProjectId)
      .catch((): void => {});
  }

  private removeStarterCardOptimistic(cardId: string): void {
    const removingFocused = this.focusedStarterCard?.id === cardId;
    if (removingFocused && this.draft === this.focusedStarterCard?.prefillPrompt) {
      this.draft = '';
      this.cursor = 0;
      this.saveDraft();
    }
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_EXIT_MS, xopcStandardCurve(), (): void => {
      this.starterCards = this.starterCards.filter((item: XopcStarterCard): boolean => item.id !== cardId);
      if (removingFocused) {
        this.focusedStarterCard = undefined;
        this.starterDeckState = this.starterCards.length > 0 ? 'expanded' : 'collapsed';
      } else if (this.starterCards.length === 0) {
        this.starterDeckState = 'collapsed';
      }
    }, undefined, !this.visible || this.layout.reduceMotion);
  }

  private async handleStarterFeedback(card: XopcStarterCard, action: XopcStarterFeedbackAction): Promise<void> {
    const previous = this.starterCards.slice();
    const language = appSettings.effectiveLanguage();
    const projectId = this.starterProjectId;
    this.removeStarterCardOptimistic(card.id);
    try {
      await chatStartersService.submitFeedback(card, action, language, projectId);
      if (!this.disposed) {
        xopcToast(
          this.getUIContext(),
          action === 'snoozed' ? $r('app.string.chat_starter_feedback_snoozed')
            : action === 'less_like_this' ? $r('app.string.chat_starter_feedback_less')
              : $r('app.string.chat_starter_feedback_done'),
        );
      }
    } catch (_) {
      if (!this.disposed) {
        this.starterCards = previous;
        xopcToast(this.getUIContext(), $r('app.string.chat_starter_action_failed'));
      }
    }
  }

  private async handleStarterBackgroundAction(card: XopcStarterCard): Promise<void> {
    if (this.starterBusyCardId) return;
    this.starterBusyCardId = card.id;
    try {
      await chatStartersService.runBackgroundAction(card, appSettings.effectiveLanguage(), this.starterProjectId);
      if (!this.disposed) {
        this.removeStarterCardOptimistic(card.id);
        xopcToast(this.getUIContext(), $r('app.string.chat_starter_background_started'));
      }
    } catch (_) {
      if (!this.disposed) {
        xopcToast(this.getUIContext(), $r('app.string.chat_starter_action_failed'));
      }
    } finally {
      if (this.starterBusyCardId === card.id) this.starterBusyCardId = '';
    }
  }

  @Builder
  private starterContextCollarChip(binding: XopcStarterContextBinding) {
    Row({ space: 6 }) {
      SymbolGlyph(binding.projectName ? $r('sys.symbol.folder') : $r('sys.symbol.doc_text'))
        .fontSize(13)
        .fontColor([this.colors.chat.action])
        .accessibilityLevel('no')
      Text(binding.projectName && binding.evidenceCount > 0
        ? $r('app.string.chat_starter_context_project_sources', binding.projectName, binding.evidenceCount)
        : binding.projectName ? binding.projectName
          : $r('app.string.chat_starter_context_sources', binding.evidenceCount))
        .fontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.chat.action)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: 200 })
    }
      .id('chat-starter-context-chip')
      .constraintSize({ minHeight: 32 })
      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
      .borderRadius(16)
      .backgroundColor(this.colors.accentSoft)
      .alignItems(VerticalAlign.Center)
  }
  @Computed get canManageSchedule(): boolean {
    return !this.chat.localDraft && !!this.chat.selectedId && !this.automationSetup && !this.embedded;
  }
  @Local refs: XopcContextRef[] = [];
  @Local panelOpen: boolean = false;
  @Local sheetOpen: boolean = false;
  @Local sheetMode: string = 'actions';
  @Local referenceKind: string = 'note';
  @Local draft: string = '';
  @Local draftComposing: boolean = false;
  @Local editingTurnId: string = '';
  @Local replyTo?: XopcComposerReplyTarget = undefined;
  @Local swipeRowId: string = '';
  @Local swipeOffsetX: number = 0;
  @Local swipeBadgeOpacity: number = 0;
  @Local swipeBadgeScale: number = 0.55;
  @Local swipeBadgeOffsetY: number = 0;
  @Local swipeArmed: boolean = false;
  private swipeState: SwipeReplyArmState = 'idle';
  private swipeOriginDx: number = 0;
  @Local highlightedMessageId: string = '';
  @Local highlightPulseOn: boolean = false;
  private highlightTimers: number[] = [];
  @Local showVoice: boolean = false;
  @Local voiceHeld: boolean = false;
  @Local voiceFinishing: boolean = false;
  @Local voiceRetryDestination: XopcVoiceRecordingDestination = 'send';
  @Local voiceDestination: XopcVoiceRecordingDestination = 'send';
  @Computed get expandedComposer(): boolean {
    return (this.rootChat && this.composerFocused && !this.showVoice) ||
      composerExpanded(this.draft, this.attachments.length, this.refs.length, !!this.palette.range);
  }
  @Computed get nextTurnEligible(): boolean {
    return this.activePage && this.layout.foreground && !this.panelOpen && !this.sheetOpen
      && !this.restoringDraft && !this.chat.loading && !this.chat.cachedHistory && !this.chat.localDraft
      && this.chat.connection === 'connected' && !this.chat.sending && !this.chat.runId && !!this.chat.transcriptId
      && this.draft.length === 0 && !this.draftComposing && !this.attachments.length && !this.refs.length
      && !this.pickingAttachment && !this.showVoice && this.voice.state === 'idle'
      && !this.editingTurnId && !this.replyTo
      && !this.prompt.prompt && !this.chat.activeSecretRequest && !this.connectionWait.snapshot?.wait;
  }
  @Computed get nextTurnLocale(): string { return appSettings.effectiveLanguage().startsWith('zh') ? 'zh' : 'en'; }
  @Computed get nextTurnPrompt(): string {
    const item = this.chat.nextTurnSuggestion;
    const latest = this.presentationRows.length > 0 ? this.presentationRows[this.presentationRows.length - 1] : undefined;
    return !!latest && latest.role === 'assistant' && this.nextTurnEligible && !!item
      && item.conversationId === this.chat.selectedId
      && item.transcriptId === this.chat.transcriptId && item.locale === this.nextTurnLocale ? item.prompt : '';
  }
  @Computed get hasPayload(): boolean { return composerHasPayload(this.draft, this.attachments.length, this.refs.length); }
  @Computed get sheetHeight(): number {
    if (this.sheetMode === 'project') {
      return this.context.loading ? 300 : Math.min(620, Math.max(240, 132 + (this.context.projects.length + 1) * 68));
    }
    if (this.sheetMode === 'environment') {
      return this.context.environment?.worktreeUnavailableReason ? 336 : 272;
    }
    if (this.sheetMode === 'context') {
      if (this.context.loading || !this.context.summary) return 300;
      let rows = 1 + Math.min(this.context.summary.sources.length, 5);
      if (this.context.summary.environment) rows++;
      const sourceHeader = this.context.summary.sources.length || this.context.summary.sourcesHasMore ? 28 : 0;
      const moreRow = this.context.summary.sourcesHasMore ? 24 : 0;
      return Math.min(620, Math.max(300, 220 + rows * 68 + sourceHeader + moreRow));
    }
    if (this.sheetMode === 'directory') {
      const directories = this.context.directories?.entries.filter((item: XopcHostDirectory): boolean => item.isDirectory).length ?? 0;
      const controls = this.context.directories ? 3 : 1;
      return Math.min(620, Math.max(300, 140 + (directories + controls) * 56));
    }
    if (this.sheetMode === 'actions') return 448;
    if (this.sheetMode === 'thinking') return Math.min(620, Math.max(280, 136 + (this.options.selectedModel()?.thinking?.options.length || 1) * 60));
    if (this.sheetMode === 'preparation') return 260;
    return 620;
  }
  @Local voice: XopcVoiceCapture = voiceCapture;
  @Local reader: XopcChatReadAloud = chatReadAloud;
  @Local readAloudMenuOpen: boolean = false;
  @Local composerError: string = '';
  private composerNotice: XopcTransientNotice = new XopcTransientNotice((message: string): void => { this.composerError = message; });
  @Local call: XopcVoiceCall = voiceCall;
  @Local attachments: XopcChatAttachment[] = [];
  @Local draftIntake: XopcChatDraftIntake = chatDraftIntake;
  @Local pickingAttachment: boolean = false;
  @Local imageEditorOpen: boolean = false;
  @Local imageEditorIndex: number = -1;
  @Local messageDetailOpen: boolean = false;
  @Local messageDetailRow: XopcChatRow = { id: '', role: 'assistant', text: '' };
  @Local textSelectionOpen: boolean = false;
  @Local textSelectionSource: string = '';
  @Local textSelectionMessageId: string = '';
  @Local textSelectionCanSideChat: boolean = false;
  @Local selectingMessageId: string = '';
  @Local inlineSelectingRowId: string = '';
  @Local inlineSelectingSegmentId: string = '';
  @Local inlineSelectedCount: number = 0;
  @Local copiedMessageId: string = '';
  @Local inlineMoreMenuRowId: string = '';
  @Local messageMenuAnchor: XopcMessageMenuRect = { left: 0, top: 0, right: 0, bottom: 0 };
  @Local messageMenuContainerWidth: number = 360;
  @Local messageMenuContainerHeight: number = 780;
  @Local messageMenuViewportTop: number = 0;
  @Local messageMenuViewportBottom: number = 780;
  @Local messageMenuTapPoint: XopcMessageMenuPoint | undefined = undefined;
  private lastComposerDismissedAt: number = 0;
  private lastBubbleChildHandledAt: number = 0;
  private copiedMessageTimer: number = -1;
  private pendingUserMenuAction: string = '';
  private pendingAssistantMenuAction: string = '';
  private assistantMenuTouch: XopcChatMenuTouch = { rowId: '', x: 0, y: 0 };
  private messageMenuTouchAt: number = 0;
  @Local selectionOrigin: XopcChatMenuTouch = { rowId: '', x: 0, y: 0 };

  @Computed get activeMenuRow(): XopcChatRow | undefined {
    if (!this.inlineMoreMenuRowId) return undefined;
    for (let i = 0; i < this.presentationRows.length; i++) {
      if (this.presentationRows[i].id === this.inlineMoreMenuRowId) return this.presentationRows[i];
    }
    return undefined;
  }
  @Computed get canOpenSideChat(): boolean {
    return !this.embedded && !this.assistantConversation && !!this.chat.selectedId && !this.chat.localDraft;
  }

  @Computed get sessionSideChats(): XopcSideChatView[] {
    const _rev = this.sideChats.revision;
    if (_rev < 0 || !this.canOpenSideChat) return [];
    return this.sideChats.itemsForParent(this.chat.selectedId);
  }

  @Computed get sideChatSheetVisible(): boolean {
    const _rev = this.sideChats.revision;
    if (_rev < 0 || !this.activePage || !this.canOpenSideChat) return false;
    if (!this.sideChats.sheetOpen || !this.sideChats.openId) return false;
    const item = this.sideChats.getItem(this.sideChats.openId);
    return !item || !item.parentConversationId || item.parentConversationId === this.chat.selectedId;
  }

  @Computed get sideChatQuotaVisible(): boolean {
    return this.activePage && this.canOpenSideChat && this.sideChats.quotaSheetOpen;
  }

  private async launchNewSideChat(selections?: XopcSideChatSelection[]): Promise<void> {
    if (!this.canOpenSideChat) return;
    this.dismissComposer();
    try {
      await this.sideChats.createAndOpen(this.chat.selectedId, selections);
    } catch (error) {
      xopcToast(this.getUIContext(), userErrorMessage((error as Error)?.message || ''));
    }
  }

  private async deleteSideChatQuick(id: string): Promise<void> {
    const item = this.sideChats.getItem(id);
    const running = item ? sideChatIsRunning(item) : false;
    if (!this.sideChats.isEmpty(id)) {
      const ok = await xopcConfirmDialog(this.getUIContext(), {
        title: running ? $r('app.string.side_chat_stop_delete_title') : $r('app.string.side_chat_delete_confirm_title'),
        message: running ? $r('app.string.side_chat_stop_delete_desc') : $r('app.string.side_chat_delete_confirm_desc'),
        confirmLabel: running ? $r('app.string.side_chat_stop_delete_action') : $r('app.string.side_chat_delete_action'),
        destructive: true,
      });
      if (!ok) return;
    }
    await this.sideChats.dispose(id);
  }

  @Builder
  private sideChatCollarMenu(entry: XopcSideChatView) {
    Menu() {
      MenuItem({ content: $r('app.string.side_chat_title') }).onClick((): void => { this.sideChats.openSheet(entry.id); })
      if (!sideChatIsRunning(entry) && !this.sideChats.endedReason(entry.id) && entry.messageCount > 0) {
        MenuItem({ content: $r('app.string.side_chat_save_as_chat') }).onClick((): void => {
          void this.sideChats.promote(entry.id).then((cid: string | undefined): void => {
            if (cid) {
              xopcToast(this.getUIContext(), $r('app.string.side_chat_saved_title'));
              this.openLinkedConversation(cid);
            }
          });
        })
      }
      MenuItem({ content: $r('app.string.side_chat_delete_action') }).onClick((): void => {
        void this.deleteSideChatQuick(entry.id);
      })
    }
  }

  @Builder
  private sideChatCollarChip(entry: XopcSideChatView, index: number) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 6 }) {
        if (sideChatNeedsAttention(entry)) {
          Circle().width(6).height(6).fill(this.colors.attentionForeground)
        } else if (sideChatIsRunning(entry) || this.sideChats.isUnread(entry.id)) {
          Circle().width(6).height(6).fill(this.colors.accent)
        } else {
          SymbolGlyph($r('sys.symbol.ellipsis_bubble')).fontSize(13).fontColor([this.colors.secondary])
            .accessibilityLevel('no')
        }
        Text(sideChatPillTitle(entry, this.generatedMediaChinese, index + 1, 10))
          .fontSize(12).fontWeight(FontWeight.Medium)
          .fontColor(sideChatNeedsAttention(entry) ? this.colors.attentionForeground
            : sideChatIsRunning(entry) ? this.colors.chat.action
              : this.sideChats.endedReason(entry.id) ? this.colors.tertiary : this.colors.foreground)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: 120 })
      }.alignItems(VerticalAlign.Center)
    }
    .id('chat-side-chat-chip-' + entry.id)
    .constraintSize({ minHeight: 32 })
    .padding({ left: 10, right: 10, top: 6, bottom: 6 })
    .borderRadius(16).clip(true)
    .backgroundColor(sideChatNeedsAttention(entry) ? this.colors.attentionFill
      : sideChatIsRunning(entry) ? this.colors.accentSoft : this.colors.panel)
    .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
    .hitTestBehavior(HitTestMode.Default)
    .bindContextMenu(this.sideChatCollarMenu(entry), ResponseType.LongPress, xopcContextMenuOptions())
    .onClick((): void => { this.dismissComposer(); this.sideChats.openSheet(entry.id); })
  }

  @Builder
  private sideChatSheetBuilder() {
    XopcSideChatSheet({
      sideChatId: this.sideChats.openId,
      parentConversationId: this.chat.selectedId,
      agents: this.options.agents,
      models: this.options.models,
      onCollapse: (): void => { this.sideChats.collapseSheet(); },
      onQuoteToMainChat: (text: string): void => {
        void this.fillProductDraft(formatQuoteForMainChat(text, this.draft));
      },
      onOpenPromotedChat: (conversationId: string): void => {
        this.openLinkedConversation(conversationId);
      },
    })
  }

  @Builder
  private sideChatQuotaSheetBuilder() {
    XopcSideChatSettingsSheet({
      sideChatId: '',
      parentConversationId: this.chat.selectedId,
      quotaMode: true,
      agents: this.options.agents,
      models: this.options.models,
      onClose: (): void => { this.sideChats.closeQuotaSheet(); },
      onOpenSideChat: (id: string): void => {
        this.sideChats.closeQuotaSheet();
        this.sideChats.openSheet(id);
      },
      onPromoted: (conversationId: string): void => {
        this.sideChats.closeQuotaSheet();
        this.openLinkedConversation(conversationId);
      },
    })
  }

  private assistantMenuActions(row: XopcChatRow): XopcChatMessageMenuAction[] {
    const actions: XopcChatMessageMenuAction[] = [];
    const answer = chatAnswerText(row);
    if (this.chat.runId && row.live) {
      if (!this.assistantConversation) {
        actions.push({
          id: 'stop',
          label: $r('app.string.stop'),
          symbol: $r('sys.symbol.xmark_circle'),
          enabled: !this.chat.stopping,
        });
      }
      if (answer) {
        actions.push({ id: 'copy', label: $r('app.string.chat_copy'), symbol: $r('sys.symbol.doc_plaintext'), enabled: true });
        actions.push({ id: 'select', label: $r('app.string.chat_select_text'), symbol: $r('sys.symbol.doc_text'), enabled: true });
      }
      return actions;
    }
    if (isQuotableChatRow(row)) {
      actions.push({ id: 'reply', label: $r('app.string.chat_reply'), symbol: $r('sys.symbol.arrowshape_turn_up_left'), enabled: true });
    }
    if (answer) {
      actions.push({ id: 'copy', label: $r('app.string.chat_copy'), symbol: $r('sys.symbol.doc_plaintext'), enabled: true });
      actions.push({ id: 'select', label: $r('app.string.chat_select_text'), symbol: $r('sys.symbol.doc_text'), enabled: true });
      if (this.canOpenSideChat) {
        actions.push({ id: 'side-chat', label: $r('app.string.side_chat_ask_action'), symbol: $r('sys.symbol.ellipsis_bubble'), enabled: !this.sideChats.creating });
      }
    }
    if (!this.chat.runId && !this.chat.sending) {
      actions.push({ id: 'regenerate', label: $r('app.string.chat_regenerate'), symbol: $r('sys.symbol.arrow_clockwise'), enabled: true });
    }
    if (answer) {
      if (!(row.media || []).some((file: XopcHistoryMedia): boolean => file.mimeType.startsWith('audio/'))) {
        actions.push({ id: 'read', label: this.reader.sourceId === row.id && this.reader.state === 'playing'
          ? $r('app.string.pause') : this.reader.sourceId === row.id && this.reader.state === 'paused'
          ? $r('app.string.resume') : $r('app.string.chat_read_aloud'), symbol: $r('sys.symbol.speaker_wave_2'),
          enabled: this.reader.state !== 'loading' });
      }
      actions.push({ id: 'share', label: $r('app.string.chat_share'), symbol: $r('sys.symbol.share'), enabled: true });
      actions.push({ id: 'save', label: $r('app.string.chat_save_note'), symbol: $r('sys.symbol.bookmark'), enabled: !this.savingNote });
    }
    actions.push({ id: 'detail', label: $r('app.string.chat_message_detail'), symbol: $r('sys.symbol.doc_text'), enabled: true });
    if (!row.live && row.turnId) {
      actions.push({ id: 'memory-refs', label: $r('app.string.chat_memory_references'), symbol: $r('sys.symbol.doc_plaintext'), enabled: true });
    }
    if (extractMarkdownCodeBlocks(answer)) actions.push({ id: 'copy-code', label: $r('app.string.chat_copy_code'), symbol: $r('sys.symbol.doc_plaintext'), enabled: true });
    return actions;
  }

  private openMemoryReferences(turnId: string): void {
    this.memoryRefsTurnId = turnId;
    this.memoryRefs = [];
    this.memoryRefsHiddenIds = [];
    this.memoryRefsMarkedIds = [];
    this.memoryRefsBusyId = '';
    this.memoryRefsError = '';
    this.memoryRefsActionError = '';
    this.memoryRefsSheetOpen = true;
    void this.loadMemoryReferences(turnId);
  }

  private async loadMemoryReferences(turnId: string): Promise<void> {
    if (!turnId) return;
    this.memoryRefsLoading = true;
    this.memoryRefsError = '';
    try {
      const respText = await gatewaySession.request('/api/turns/' + encodeURIComponent(turnId) + '/execution-context');
      if (this.memoryRefsTurnId !== turnId) return;
      const parsed = JSON.parse(respText) as XopcTurnExecutionContextResponse;
      const items = Array.isArray(parsed.resolvedItems) ? parsed.resolvedItems : [];
      this.memoryRefs = items.filter((item: XopcTurnMemoryReference): boolean => item.included !== false);
    } catch (error) {
      if (this.memoryRefsTurnId === turnId) {
        this.memoryRefsError = (error as Error).message;
      }
    } finally {
      if (this.memoryRefsTurnId === turnId) {
        this.memoryRefsLoading = false;
      }
    }
  }

  private async markMemoryReferenceIrrelevant(ref: XopcTurnMemoryReference): Promise<void> {
    if (!ref.docId || this.memoryRefsBusyId) return;
    this.memoryRefsBusyId = ref.objectId;
    this.memoryRefsActionError = '';
    try {
      const payload: Record<string, string> = {
        'docId': ref.docId,
        'feedback': 'irrelevant',
      };
      if (ref.entryKey) payload['entryKey'] = ref.entryKey;
      if (this.memoryRefsTurnId) payload['turnId'] = this.memoryRefsTurnId;
      await gatewaySession.request('/api/memory/feedback', 'POST', JSON.stringify(payload));
      if (!this.memoryRefsMarkedIds.includes(ref.objectId)) {
        this.memoryRefsMarkedIds = this.memoryRefsMarkedIds.concat([ref.objectId]);
      }
    } catch (_error) {
      this.memoryRefsActionError = 'feedback';
    } finally {
      if (this.memoryRefsBusyId === ref.objectId) this.memoryRefsBusyId = '';
    }
  }

  private async forgetMemoryReference(ref: XopcTurnMemoryReference): Promise<void> {
    if (!ref.docId || !ref.entryKey || this.memoryRefsBusyId) return;
    this.memoryRefsBusyId = ref.objectId;
    this.memoryRefsActionError = '';
    try {
      await gatewaySession.request(
        '/api/memory/docs/' + encodeURIComponent(ref.docId) + '/patch',
        'POST',
        JSON.stringify({ 'action': 'remove', 'entryKey': ref.entryKey }),
      );
      if (!this.memoryRefsHiddenIds.includes(ref.objectId)) {
        this.memoryRefsHiddenIds = this.memoryRefsHiddenIds.concat([ref.objectId]);
      }
    } catch (_error) {
      this.memoryRefsActionError = 'forget';
    } finally {
      if (this.memoryRefsBusyId === ref.objectId) this.memoryRefsBusyId = '';
    }
  }

  private async undoMemoryReceipt(revisionId: string): Promise<void> {
    if (!revisionId || this.revertingMemoryId) return;
    this.revertingMemoryId = revisionId;
    try {
      await gatewaySession.request('/api/memory/revisions/' + encodeURIComponent(revisionId) + '/revert', 'POST');
      if (!this.revertedMemoryIds.includes(revisionId)) {
        this.revertedMemoryIds = this.revertedMemoryIds.concat([revisionId]);
      }
    } catch (_error) {
      xopcToast(this.getUIContext(), $r('app.string.chat_memory_receipt_undo_failed'));
    } finally {
      if (this.revertingMemoryId === revisionId) this.revertingMemoryId = '';
    }
  }

  @Builder
  private memoryReceiptPills(row: XopcChatRow) {
    if (row.memoryReceipts && row.memoryReceipts.length > 0) {
      Column({ space: 6 }) {
        ForEach(row.memoryReceipts, (receipt: XopcMemoryReceipt) => {
          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text(receipt.docTitle || $r('app.string.chat_memory_receipt_saved'))
                .fontSize(11).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(receipt.newContent || receipt.summary)
                .fontSize(12).lineHeight(17).fontColor(this.colors.foreground)
                .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            Button($r('app.string.chat_memory_refs_view')).height(28).fontSize(11)
              .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
              .borderRadius(this.colors.corner(14))
              .onClick((): void => {
                this.navigateChatRoute({ page: 'about-you', itemId: receipt.docId });
              })
            if (receipt.revisionId) {
              if (this.revertedMemoryIds.includes(receipt.revisionId)) {
                Text($r('app.string.chat_memory_receipt_reverted')).fontSize(11).fontColor(this.colors.tertiary)
              } else {
                Button($r('app.string.memory_undo')).height(28).fontSize(11)
                  .fontColor(this.colors.secondary).backgroundColor(this.colors.input)
                  .borderRadius(this.colors.corner(14))
                  .enabled(this.revertingMemoryId !== receipt.revisionId)
                  .onClick((): void => {
                    if (receipt.revisionId) void this.undoMemoryReceipt(receipt.revisionId);
                  })
              }
            }
          }.width('100%').padding({ left: 12, right: 10, top: 8, bottom: 8 })
            .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.panel)
        }, (receipt: XopcMemoryReceipt): string => receipt.revisionId || (receipt.docId + ':' + receipt.summary))
      }.width('92%').constraintSize({ maxWidth: 640 }).margin({ bottom: 4 })
    }
  }

  @Builder
  private memoryReferencesSheet() {
    Column({ space: 12 }) {
      XopcSheetHeader({
        heading: $r('app.string.chat_memory_refs_title'),
        onClose: (): void => { this.memoryRefsSheetOpen = false; }
      })
      if (this.memoryRefsActionError) {
        Text(this.memoryRefsActionError === 'forget'
          ? $r('app.string.chat_memory_forget_failed')
          : $r('app.string.chat_memory_feedback_failed'))
          .fontSize(13).fontColor(this.colors.danger).width('100%').padding({ left: 20, right: 20 })
      }
      Scroll() {
        Column({ space: 10 }) {
          if (this.memoryRefsLoading) {
            XopcListSkeleton()
          } else if (this.memoryRefsError) {
            Column({ space: 10 }) {
              Text(userErrorMessage(this.memoryRefsError, 'collection')).fontSize(14).fontColor(this.colors.secondary)
              Button($r('app.string.refresh')).height(38)
                .backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
                .borderRadius(this.colors.corner(18))
                .onClick((): void => { void this.loadMemoryReferences(this.memoryRefsTurnId); })
            }.width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.input)
              .alignItems(HorizontalAlign.Center)
          } else if (this.memoryRefs.filter((item: XopcTurnMemoryReference): boolean => !this.memoryRefsHiddenIds.includes(item.objectId)).length === 0) {
            Text($r('app.string.chat_memory_refs_empty')).fontSize(14).lineHeight(21).fontColor(this.colors.secondary)
              .width('100%').padding(16).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.input)
          } else {
            ForEach(
              this.memoryRefs.filter((item: XopcTurnMemoryReference): boolean => !this.memoryRefsHiddenIds.includes(item.objectId)),
              (ref: XopcTurnMemoryReference) => {
                Column({ space: 8 }) {
                  Row({ space: 8 }) {
                    Text(ref.docTitle || ref.sourceLabel || ref.objectType)
                      .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
                    if (ref.sectionTitle) {
                      Text(ref.sectionTitle).fontSize(12).fontColor(this.colors.secondary)
                        .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                    }
                  }.width('100%')
                  Text(ref.content).fontSize(14).lineHeight(20).fontColor(this.colors.foreground).width('100%')
                  Row({ space: 8 }) {
                    if (ref.docId) {
                      Button($r('app.string.chat_memory_refs_view')).height(30).fontSize(12)
                        .fontColor(this.colors.accent).backgroundColor(this.colors.accentSoft)
                        .borderRadius(this.colors.corner(14))
                        .onClick((): void => {
                          this.memoryRefsSheetOpen = false;
                          this.navigateChatRoute({ page: 'about-you', itemId: ref.docId ?? '' });
                        })
                    }
                    if (ref.docId) {
                      if (this.memoryRefsMarkedIds.includes(ref.objectId)) {
                        Text($r('app.string.chat_memory_refs_marked_irrelevant')).fontSize(12).fontColor(this.colors.tertiary)
                      } else {
                        Button($r('app.string.chat_memory_refs_irrelevant')).height(30).fontSize(12)
                          .fontColor(this.colors.secondary).backgroundColor(this.colors.panel)
                          .borderRadius(this.colors.corner(14))
                          .enabled(this.memoryRefsBusyId !== ref.objectId)
                          .onClick((): void => { void this.markMemoryReferenceIrrelevant(ref); })
                      }
                    }
                    if (ref.docId && ref.entryKey) {
                      Button($r('app.string.chat_memory_refs_forget')).height(30).fontSize(12)
                        .fontColor(this.colors.danger).backgroundColor(this.colors.dangerSoft)
                        .borderRadius(this.colors.corner(14))
                        .enabled(this.memoryRefsBusyId !== ref.objectId)
                        .onClick((): void => { void this.forgetMemoryReference(ref); })
                    }
                  }.width('100%')
                }.width('100%').padding(14).borderRadius(this.colors.corner(14)).backgroundColor(this.colors.input)
                  .alignItems(HorizontalAlign.Start)
              },
              (ref: XopcTurnMemoryReference): string => ref.objectId,
            )
          }
        }.width('100%').padding({ left: 20, right: 20, bottom: 24 })
      }.width('100%').layoutWeight(1).align(Alignment.TopStart).scrollBar(BarState.Off)
    }.width('100%').height('100%').backgroundColor(this.colors.panel)
  }
  @Computed get latestMessageId(): string {
    return latestChatMessageId(this.presentationRows);
  }
  @Local timestampNowMs: number = Date.now();
  // Only the last persisted row can merge with a live reply.
  @Computed get presentationPrefix(): XopcChatRow[] {
    return chatPresentationRows(this.chat.rows.slice(0, -1), undefined, '');
  }
  @Computed get presentationRows(): XopcChatRow[] {
    const tail = chatPresentationRows(this.chat.rows.slice(-1), this.chat.liveRow || this.chat.liveActivityRow, this.chat.runId);
    return this.presentationPrefix.concat(tail);
  }
  private reactionFor(row: XopcChatRow): XopcAgentReaction | undefined {
    if (!this.assistantConversation || !this.chat.reactionsAllowed
      || (this.chat.reactionsAvailable ?? this.assistant?.messageReactionsAvailable) !== true) return undefined;
    const live = this.chat.liveReaction;
    if (live && live.transcriptId === this.chat.transcriptId &&
      (live.clientMessageId === row.id || live.entryId === row.transcriptEntryId)) return live;
    return row.agentReaction;
  }
  private reactionDuration(row: XopcChatRow): number {
    const reaction = this.reactionFor(row);
    return reaction && this.chat.animatedReactionEntry === reaction.entryId && this.chat.runId === reaction.runId
      && Date.now() - reaction.createdAtMs < 1500 && this.atBottom && this.activePage && this.layout.foreground
      && !this.layout.reduceMotion ? 260 : 0;
  }
  @Local atBottom: boolean = true;
  @Local showJumpBottom: boolean = false;
  @Local unseenReplyCount: number = 0;
  private lastObservedConversationId: string = '';
  private lastObservedAssistantRowId: string = '';
  private scrolledTowardLatest: boolean = false;
  private jumpingToBottom: boolean = false;
  @Local bottomRegionHeight: number = 0;
  private messageViewportHeight: number = 0;
  private messageViewportWidth: number = 0;
  private messageViewportLeftX: number = 0;
  @Local savingNote: boolean = false;
  @Local restoringDraft: boolean = false;
  @Local palette: XopcChatPaletteViewModel = new XopcChatPaletteViewModel();
  @Local layout: XopcLayoutState = layoutState;
  private cursor: number = 0;
  private drafts: XopcChatDrafts = new XopcChatDrafts();
  private draftScope: string = '';
  private intakeReceipts: string[] = [];
  private voiceStartX: number = 0;
  private voiceStartY: number = 0;
  private voicePointerId: number = -1;
  private voiceHoldGeneration: number = 0;
  private draftGeneration: number = 0;
  private draftTimer: number = -1;
  private intakeTimer: number = -1;
  private disposed: boolean = false;
  private visible: boolean = false;
  private optionsId: string = '';
  private editor: TextAreaController = new TextAreaController();
  private focusComposerOnMount: boolean = false;
  private pendingCaretOffset: number = -1;
  private appliedFocusRevision: number = 0;
  private composerFocusAttempts: number = 0;
  private composerFocusTimer: number = -1;
  private renderKeys: XopcChatRenderKeys = new XopcChatRenderKeys();
  private messagesScroller: Scroller = new Scroller();
  private scrollTimer: number = -1;
  private messageScrollFromUser: boolean = false;
  private firstVisible: number = 0;
  @Local loadingOlder: boolean = false;
  @Local olderFailed: boolean = false;
  private initialScrollPending: boolean = true;
  private initialScrollAttempts: number = 0;
  @Local timelineConcealed: boolean = true;
  private olderGeneration: number = 0;
  private readAloudOwner: number = ++readAloudOwnerSequence;
  private assistantAudioState?: XopcAssistantAudioState;

  @Computed get continuousReadSelected(): boolean {
    return this.reader.owner === this.readAloudOwner && this.reader.continuousEnabled;
  }

  private canToggleContinuousRead(): boolean {
    return this.activePage && !this.disposed && !this.chat.loading && !!this.chat.selectedId &&
      (this.continuousReadSelected || (!this.chat.cachedHistory && (this.chat.localDraft || !!this.chat.transcriptId)));
  }

  @Monitor('chat.rows', 'chat.runId', 'chat.selectedId', 'chat.transcriptId', 'chat.loading', 'chat.cachedHistory',
    'activePage', 'voice.state', 'call.phase', 'generatedMusic.player.state', 'generatedMusic.loading', 'generatedVideoOpen')
  onAutoReadChange(): void {
    if (!this.activePage || this.disposed || this.chat.loading || !this.chat.selectedId) {
      this.reader.leaveForeground(this.readAloudOwner);
      return;
    }
    const playbackAllowed = !this.chat.cachedHistory && this.voice.state === 'idle' && this.call.phase === 'idle'
      && !this.generatedMusic.loading && this.generatedMusic.player.state !== 'playing' && !this.generatedVideoOpen;
    const context = this.getUIContext().getHostContext();
    const profile = gatewaySession.currentProfile();
    if (context && profile) {
      this.reader.showConversation(this.readAloudOwner, context, JSON.stringify([profile.gatewayId, profile.deviceId]),
        this.chat.selectedId, this.chat.transcriptId ?? '', chatSpeechReplies(this.chat.rows, this.chat.runId),
        appSettings.effectiveLanguage(), playbackAllowed, this.chat.rows);
    }
  }

  @Monitor('chat.rows', 'chat.runId', 'chat.selectedId', 'chat.loading', 'activePage', 'voice.state', 'call.phase', 'reader.state', 'generatedMusic.track', 'generatedMusic.player.state', 'generatedMusic.loading', 'generatedVideoOpen')
  onAssistantAudioChange(): void {
    const enabled = this.activePage && !this.disposed && !this.chat.loading && !!this.chat.selectedId
      && this.voice.state === 'idle' && this.call.phase === 'idle'
      && this.reader.state === 'idle'
      && !this.generatedMusic.loading && this.generatedMusic.player.state !== 'playing' && !this.generatedVideoOpen;
    const next = advanceAssistantAudio(this.assistantAudioState, this.chat.selectedId, enabled, !!this.chat.runId,
      latestAssistantAudio(this.chat.rows, this.chat.selectedId));
    this.assistantAudioState = next.state;
    if (!enabled) { assistantAudioAutoplay.interrupt(); return; }
    const context = this.getUIContext().getHostContext();
    if (next.candidate && context) assistantAudioAutoplay.enqueue(context, next.candidate);
  }

  @Local skillLabels: Map<string, string> = new Map<string, string>();
  @Computed get draftPresentation(): XopcCapabilityText { return capabilityText(this.draft, this.skillLabels, true); }
  private draftChange?: TextChangeOptions;

  private appliedRequestRevision: number = -1;
  private appliedIntakeRevision: number = -1;

  private applyPalette(item: XopcPaletteItem): void {
    const range = this.palette.range; if (!range || this.restoringDraft) return;
    if (item.kind === 'note') {
      if (!item.sourceId || !item.version) return;
      if (!this.refs.some((ref: XopcContextRef): boolean => ref.kind === 'note' && ref.sourceId === item.sourceId)) {
        if (this.refs.length >= 5) { xopcToast(this.getUIContext(), $r('app.string.chat_ref_limit')); return; }
        this.refs = this.refs.concat([{ kind: 'note', sourceId: item.sourceId, expectedVersion: item.version, title: item.name }]);
      }
    }
    if (item.kind === 'skill') this.skillLabels.set(item.id.slice('skill:'.length), item.name);
    this.draft = this.draft.slice(0, range.start) + item.token + this.draft.slice(range.end);
    this.cursor = range.start + item.token.length; this.palette.close(); this.editor.caretPosition(capabilityDisplayOffset(this.draftPresentation, this.cursor));
  }

  private saveDraft(): void {
    if (this.restoringDraft || !this.draftScope) return;
    this.drafts.save(this.draftScope, { text: this.draft, refs: this.refs, files: this.attachments, intakeReceipts: this.intakeReceipts, replyTo: this.replyTo })
      .catch((_error: Error): void => { if (this.visible) this.chat.error = 'DRAFT_SAVE_FAILED'; });
  }
  @Monitor('nextTurnEligible', 'nextTurnLocale', 'chat.selectedId', 'chat.transcriptId', 'chat.agentId',
    'chat.suggestionRevision', 'options.modelId')
  onNextTurnTarget(): void { this.chat.observeNextTurnSuggestion(this.nextTurnEligible ? this.nextTurnLocale : ''); }

  private async sendNextTurnSuggestion(): Promise<void> {
    const item = this.chat.nextTurnSuggestion;
    if (!this.nextTurnPrompt || !item || this.restoringDraft || this.pickingAttachment
      || this.chat.connection !== 'connected' || this.chat.cachedHistory
      || this.options.loading || this.options.saving || !this.options.modelId
      || this.draft.length > 0 || this.attachments.length > 0 || this.refs.length > 0 || !!this.editingTurnId || !!this.replyTo) return;
    const text = this.chat.acceptNextTurnSuggestion(item.id);
    if (!text) return;
    const id = this.chat.selectedId;
    this.editor.stopEditing();
    this.composerFocused = false;
    const sent = await this.chat.send(text, [], [], (): void => {
      if (this.focusedStarterCard) this.completeFocusedStarterOnSend();
      this.followAfterSend();
      this.palette.close(); this.setPanel(false);
    });
    if (sent && this.visible && id === this.chat.selectedId) this.options.refreshPreparation();
  }

  @Monitor('draft', 'refs', 'attachments', 'replyTo')
  onDraftChange(): void {
    this.voice.dismissError(); this.reader.dismissError(); this.composerNotice.clear();
    clearTimeout(this.draftTimer);
    if (!this.disposed && !this.restoringDraft) this.draftTimer = setTimeout((): void => { this.saveDraft(); }, 300);
  }
  @Computed get selectedConversationId(): string { return this.chat.selectedId; }
  @Monitor('selectedConversationId')
  onDraftTargetChange(): void { void this.restoreDraft(); }

  private async restoreDraft(): Promise<void> {
    const profile = gatewaySession.currentProfile();
    const scope = JSON.stringify([profile?.gatewayId || '', profile?.deviceId || '', this.chat.selectedId]);
    if (!this.chat.selectedId || scope === this.draftScope) return;
    clearTimeout(this.draftTimer); this.saveDraft();
    this.resetMessagePosition(true); this.palette.close();
    this.olderGeneration++; this.loadingOlder = false; this.olderFailed = false; this.firstVisible = 0;
    const generation = ++this.draftGeneration;
    this.restoringDraft = true; this.draftScope = scope; this.intakeReceipts = []; this.draftComposing = false; this.draft = ''; this.refs = []; this.attachments = [];
    this.editingTurnId = '';
    this.replyTo = undefined;
    this.resetSwipeReplyImmediate();
    this.clearJumpHighlightTimers();
    this.highlightedMessageId = '';
    this.highlightPulseOn = false;
    this.starterDeckState = 'collapsed';
    this.focusedStarterCard = undefined;
    try {
      const saved = await this.drafts.read(scope);
      if (generation !== this.draftGeneration) return;
      if (saved) { this.draft = saved.text; this.refs = saved.refs; this.attachments = saved.files; this.intakeReceipts = saved.intakeReceipts ?? []; this.replyTo = saved.replyTo; }
    } catch (_error) { if (generation === this.draftGeneration) this.chat.error = 'DRAFT_RESTORE_FAILED'; }
    finally { if (generation === this.draftGeneration) { this.restoringDraft = false; this.applyShareIntake(); } }
  }

  @Monitor('intakeRevision', 'chat.selectedId', 'restoringDraft')
  applyShareIntake(): void {
    if (this.appliedIntakeRevision === this.intakeRevision) return;
    const profile = gatewaySession.currentProfile();
    const targetScope = JSON.stringify([profile?.gatewayId || '', profile?.deviceId || '', this.chat.selectedId]);
    if (this.intakeText && (this.restoringDraft || !this.chat.selectedId || this.chat.selectedId !== this.requestedId
      || this.draftScope !== targetScope)) {
      clearTimeout(this.intakeTimer);
      this.intakeTimer = setTimeout((): void => { if (!this.disposed) this.applyShareIntake(); }, 50);
      return;
    }
    if (this.restoringDraft || !this.chat.selectedId) return;
    clearTimeout(this.intakeTimer);
    let value = shareIntake.consumeChat(this.chat.selectedId);
    if (!value && this.chat.selectedId === this.requestedId) value = this.intakeText;
    if (!value) return;
    this.appliedIntakeRevision = this.intakeRevision; this.draft = value; this.cursor = value.length;
    this.focusComposerOnMount = true; this.focusMountedComposer();
  }

  @Monitor('chat.rows', 'chat.liveRow', 'chat.liveActivityRow', 'chat.runId', 'chat.streaming', 'chat.thinking', 'chat.tool', 'chat.loading', 'generatedMediaGroups', 'activePage')
  onMessageChange(): void {
    this.syncMessageScroll(false);
  }
  private syncMessageScroll(immediate: boolean): void {
    this.renderKeys.update(this.chat.selectedId, this.chat.rows, this.chat.liveRow);
    this.trackUnseenAssistantReply();
    this.updateJumpButton();
    if (!this.visible || !this.activePage || (!this.atBottom && !this.initialScrollPending)
      || this.loadingOlder || (this.chat.loading && !this.chat.cachedHistory)) return;
    if (this.scrollTimer !== -1) return;
    const conversationId = this.chat.selectedId;
    const delayMs = immediate || (this.initialScrollPending && this.initialScrollAttempts === 0) ? 0 : 16;
    this.scrollTimer = setTimeout((): void => {
      this.scrollTimer = -1;
      if (this.visible && this.activePage && conversationId === this.chat.selectedId && !this.loadingOlder && !this.messageScrollFromUser) {
        if (this.initialScrollPending) {
          const saved = chatReadingAnchors.get(this.readingScope());
          const index = saved ? this.messageIndex(saved.rowId) : -1;
          if (saved && index >= 0) {
            this.initialScrollPending = false;
            this.timelineConcealed = false;
            this.atBottom = false;
            this.messagesScroller.scrollToIndex(index, false, ScrollAlign.START, { extraOffset: LengthMetrics.vp(-saved.offset) });
            return;
          }
          // Virtual rows above the viewport need an explicit index before edge alignment is reliable.
          const last = this.presentationRows.length + this.leadingListItems();
          this.messagesScroller.scrollToIndex(last, false, ScrollAlign.END);
          this.initialScrollAttempts++;
          this.initialScrollPending = !this.messagesScroller.isAtEnd() && this.initialScrollAttempts < 4;
          if (this.initialScrollPending) this.onMessageChange();
          else this.timelineConcealed = false;
        } else if (this.atBottom) this.messagesScroller.scrollEdge(Edge.Bottom);
      }
    }, delayMs);
  }
  private leadingListItems(): number {
    return ((!this.assistantConversation && this.chat.handoffFrom) ? 1 : 0) + (this.chat.hasOlder ? 1 : 0);
  }
  private initialListIndex(): number {
    const saved = chatReadingAnchors.get(this.readingScope());
    const index = saved ? this.messageIndex(saved.rowId) : -1;
    if (saved && index >= 0) return index;
    return this.presentationRows.length + this.leadingListItems();
  }
  private messageIndex(id: string): number {
    const index = this.presentationRows.findIndex((row: XopcChatRow): boolean => row.id === id || row.sourceIds?.includes(id) === true);
    return index < 0 ? index : index + this.leadingListItems();
  }
  private readingScope(): string {
    return this.chat.transcriptId ? JSON.stringify([this.draftScope, this.chat.transcriptId]) : '';
  }
  private saveReadingPosition(): void {
    const scope = this.readingScope();
    if (!scope) return;
    if (this.atBottom) { chatReadingAnchors.delete(scope); return; }
    const header = this.leadingListItems();
    const index = Math.max(this.firstVisible, header);
    const row = this.presentationRows[index - header];
    if (!row) return;
    const y = this.messagesScroller.getItemRect(index).y;
    chatReadingAnchors.delete(scope);
    chatReadingAnchors.set(scope, { rowId: row.id, offset: y - this.messageHeaderClearance });
    if (chatReadingAnchors.size > 50) {
      for (const oldest of chatReadingAnchors.keys()) { chatReadingAnchors.delete(oldest); break; }
    }
  }
  private isLatestVisible(): boolean {
    if (this.messagesScroller.isAtEnd()) return true;
    const footer = this.messagesScroller.getItemRect(this.presentationRows.length + this.leadingListItems());
    return footer.height > 0 && footer.y + footer.height <= this.messageViewportHeight + 24;
  }
  private trackUnseenAssistantReply(): void {
    const selectedId = this.chat.selectedId || '';
    if (selectedId !== this.lastObservedConversationId) {
      this.lastObservedConversationId = selectedId;
      this.lastObservedAssistantRowId = '';
      this.unseenReplyCount = 0;
    }
    if (this.chat.loading || this.loadingOlder) return;
    const rows: XopcChatRow[] = this.chat.rows ?? [];
    let latestAssistantId = '';
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].role === 'assistant') {
        latestAssistantId = rows[i].id;
        break;
      }
    }
    if (this.lastObservedAssistantRowId && latestAssistantId && latestAssistantId !== this.lastObservedAssistantRowId
      && !this.atBottom && !this.initialScrollPending) {
      this.unseenReplyCount = Math.min(99, this.unseenReplyCount + 1);
      this.showJumpBottom = true;
    }
    if (latestAssistantId) {
      this.lastObservedAssistantRowId = latestAssistantId;
    }
  }
  private updateJumpButton(): void {
    if (!this.visible || !this.messageViewportHeight || this.initialScrollPending) return;
    if (this.atBottom || this.isLatestVisible()) {
      this.scrolledTowardLatest = false;
      this.showJumpBottom = false;
      this.unseenReplyCount = 0;
      return;
    }
    this.showJumpBottom = this.scrolledTowardLatest === true;
    if (this.unseenReplyCount > 0) this.showJumpBottom = true;
  }
  private pauseAutomaticScroll(): void {
    this.atBottom = false;
    this.initialScrollPending = false;
    this.timelineConcealed = false;
    clearTimeout(this.scrollTimer);
    this.scrollTimer = -1;
  }
  private resetMessagePosition(conceal: boolean = false): void {
    clearTimeout(this.scrollTimer); this.scrollTimer = -1; this.messageScrollFromUser = false;
    this.jumpingToBottom = false;
    this.initialScrollPending = true; this.initialScrollAttempts = 0;
    this.timelineConcealed = conceal;
    this.atBottom = true; this.scrolledTowardLatest = false; this.showJumpBottom = false;
    this.unseenReplyCount = 0;
    // A pending prepend may still update rows, but must not restore an obsolete reading anchor.
    this.olderGeneration++; this.loadingOlder = false; this.olderFailed = false;
  }
  @Monitor('bottomRegionHeight', 'messageHeaderClearance')
  onMessageLayoutChange(): void {
    this.updateJumpButton();
    if (!this.visible || !this.atBottom || this.loadingOlder || this.chat.loading) return;
    if (this.initialScrollPending) { this.onMessageChange(); return; }
    clearTimeout(this.scrollTimer);
    const conversationId = this.chat.selectedId;
    this.scrollTimer = setTimeout((): void => {
      this.scrollTimer = -1;
      if (!this.visible || !this.atBottom || this.loadingOlder || conversationId !== this.chat.selectedId) return;
      if (this.messagesScroller.isAtEnd()) return;
      const last = this.presentationRows.length + this.leadingListItems();
      // Keyboard avoidance already animates the viewport; do not launch a competing scroll animation.
      this.messagesScroller.scrollToIndex(last, false, ScrollAlign.END);
    }, 0);
  }
  private onMessageViewportChange(previous: Area, current: Area): void {
    this.messageViewportHeight = Number(current.height);
    this.messageViewportWidth = Number(current.width);
    this.messageViewportLeftX = Number(current.globalPosition?.x ?? 0);
    // Keyboard resize changes the viewport without changing any message rows.
    if (Number(previous.height) !== Number(current.height) || Number(previous.width) !== Number(current.width)) {
      this.onMessageLayoutChange();
    }
  }
  private followAfterSend(): void {
    clearTimeout(this.scrollTimer);
    this.scrollTimer = -1;
    this.messageScrollFromUser = false;
    this.jumpingToBottom = false;
    this.scrolledTowardLatest = false;
    this.showJumpBottom = false;
    this.unseenReplyCount = 0;
    this.olderGeneration++;
    this.loadingOlder = false;
    this.olderFailed = false;
    const alreadyPinnedAtBottom = this.atBottom && !this.initialScrollPending && !this.timelineConcealed;
    this.atBottom = true;
    this.timelineConcealed = false;
    if (!alreadyPinnedAtBottom) {
      this.initialScrollPending = true;
      this.initialScrollAttempts = 0;
    }
    this.saveReadingPosition();
    this.syncMessageScroll(true);
  }
  private onMessageRowLayoutChange(rowId: string, previous: Area, current: Area): void {
    if (Number(previous.height) !== Number(current.height) &&
      rowId === this.presentationRows[this.presentationRows.length - 1]?.id) this.onMessageChange();
  }
  private onMessageScrollSource(source: ScrollSource): void {
    this.messageScrollFromUser = source === ScrollSource.DRAG || source === ScrollSource.FLING
      || source === ScrollSource.OTHER_USER_INPUT || source === ScrollSource.SCROLL_BAR || source === ScrollSource.SCROLL_BAR_FLING;
    if (this.messageScrollFromUser && this.inlineMoreMenuRowId) {
      this.inlineMoreMenuRowId = '';
    }
  }
  private onMessageScroll(offset: number, state: ScrollState): void {
    if (this.messageScrollFromUser) this.jumpingToBottom = false;
    if (this.messageScrollFromUser && offset !== 0) {
      this.pauseAutomaticScroll();
    }
    if (!this.messageScrollFromUser
      || this.loadingOlder || (this.chat.loading && !this.chat.cachedHistory) || state === ScrollState.Idle) return;
    if (offset !== 0) this.scrolledTowardLatest = offset > 0;
    this.atBottom = offset > 0 && this.isLatestVisible();
    this.updateJumpButton();
    if (offset < 0 && this.messagesScroller.currentOffset().yOffset < 960 && !this.olderFailed) this.loadOlder();
  }
  private async loadOlder(): Promise<void> {
    if (this.loadingOlder || !this.chat.hasOlder || this.chat.loading || this.initialScrollPending) return;
    this.pauseAutomaticScroll();
    this.scrolledTowardLatest = false;
    this.showJumpBottom = false;
    this.loadingOlder = true;
    this.olderFailed = false;
    const conversationId = this.chat.selectedId;
    const generation = ++this.olderGeneration;
    let anchor: string | undefined;
    let anchorOffset = 0;
    const previousRows = this.chat.rows;
    await this.chat.loadHistory(true, (): void => {
      const headerCount = ((!this.assistantConversation && this.chat.handoffFrom) ? 1 : 0) + (this.chat.hasOlder ? 1 : 0);
      const anchorIndex = Math.max(headerCount, this.firstVisible);
      anchor = this.presentationRows[anchorIndex - headerCount]?.id;
      try { anchorOffset = this.messagesScroller.getItemRect(anchorIndex).y - this.messageHeaderClearance; } catch (_) {}
    });
    if (!this.visible || generation !== this.olderGeneration || conversationId !== this.chat.selectedId) return;
    this.olderFailed = previousRows === this.chat.rows && !!this.chat.error;
    if (anchor && this.visible) {
      const index = this.presentationRows.findIndex((row: XopcChatRow): boolean => row.id === anchor || (!!anchor && !!row.sourceIds?.includes(anchor)));
      setTimeout((): void => {
        if (generation !== this.olderGeneration) return;
        if (this.visible && conversationId === this.chat.selectedId && index >= 0) {
          const headerCount = ((!this.assistantConversation && this.chat.handoffFrom) ? 1 : 0) + (this.chat.hasOlder ? 1 : 0);
          this.messagesScroller.scrollToIndex(index + headerCount, false, ScrollAlign.START,
            { extraOffset: LengthMetrics.vp(-anchorOffset) });
        }
        this.loadingOlder = false;
      }, 30);
    } else {
      this.loadingOlder = false;
    }
  }
  @Monitor('chat.loading', 'chat.rows', 'activePage')
  warmOlderHistory(): void {
    if (this.activePage && !this.disposed) this.chat.prefetchOlder();
  }
  private async messageAction(action: string, row: XopcChatRow): Promise<void> {
    const conversationId = this.chat.selectedId;
    const generation = this.draftGeneration;
    this.composerNotice.clear();
    try {
      if (action === 'copy') {
        await copyChatMessage(row.role === 'assistant' ? chatAnswerText(row) : capabilityText(row.text, this.skillLabels).text); xopcToast(this.getUIContext(), $r('app.string.chat_copied'));
      } else if (action === 'copy-code') {
        await copyChatMessage(extractMarkdownCodeBlocks(chatAnswerText(row))); xopcToast(this.getUIContext(), $r('app.string.chat_copied'));
      } else if (action === 'reply') { this.beginReplyToRow(row, true); }
      else if (action === 'edit') { this.fillMessageDraft(row); }
      else if (action === 'read') {
        if (this.reader.sourceId === row.id && this.reader.state === 'loading') return;
        if (this.reader.sourceId === row.id && ['playing', 'paused'].includes(this.reader.state)) await this.reader.toggle();
        else {
          const reply = chatSpeechReplies([row], this.chat.runId)[0];
          if (reply) {
            await this.voice.cancel();
            if (!this.visible || this.disposed || conversationId !== this.chat.selectedId || generation !== this.draftGeneration) return;
            this.generatedVideoOpen = false;
            await this.generatedMusic.pause();
            if (!this.visible || this.disposed || conversationId !== this.chat.selectedId || generation !== this.draftGeneration) return;
            this.onAutoReadChange();
            await this.reader.readFrom(this.readAloudOwner, reply);
          }
        }
      }
      else if (action === 'save' && !this.savingNote) {
        this.savingNote = true; await saveChatMessage(chatAnswerText(row));
        xopcToast(this.getUIContext(), $r('app.string.chat_saved_note'));
      } else if (action === 'regenerate' && !this.chat.runId) {
        let index = this.chat.rows.findIndex((item: XopcChatRow): boolean => item.id === row.id) - 1;
        while (index >= 0 && this.chat.rows[index].role !== 'user') index--;
        if (index >= 0) {
          const source = this.chat.rows[index];
          const files: XopcChatAttachment[] = (source.media || []).map((file): XopcChatAttachment => ({ type: file.type, name: file.name, mimeType: file.mimeType, size: file.size, data: '', uri: file.uri }));
          await this.chat.send(source.text, files, source.refs || []); this.options.refreshPreparation();
        }
      }
    } catch (error) {
      if (this.visible && !this.disposed && conversationId === this.chat.selectedId && generation === this.draftGeneration) {
        this.composerNotice.show((error as Error).message);
      }
    }
    finally { this.savingNote = false; }
  }

  private fillMessageDraft(row: XopcChatRow): void {
    this.editingTurnId = !this.chat.runId && this.isLatestUser(row) ? row.turnId || '' : '';
    this.replyTo = undefined;
    this.draft = row.text;
    this.attachments = (row.media || []).map((file: XopcHistoryMedia): XopcChatAttachment => ({
      type: file.type, name: file.name, mimeType: file.mimeType, size: file.size, data: file.data || '', uri: file.uri,
      workspaceRelativePath: file.workspaceRelativePath, duration: file.duration
    }));
    this.refs = (row.refs || []).slice();
    this.showVoice = false; this.setPanel(false); this.cursor = this.draft.length;
    this.editor.stopEditing();
    this.getUIContext().getFocusController().clearFocus();
    this.composerFocusAttempts = 0;
    this.focusComposerOnMount = true; this.focusMountedComposer(); this.saveDraft();
  }

  private isLatestUser(row: XopcChatRow): boolean {
    for (let index = this.presentationRows.length - 1; index >= 0; index--) {
      if (this.presentationRows[index].role === 'user') return this.presentationRows[index].id === row.id;
    }
    return false;
  }

  private cancelEditing(): void {
    this.editingTurnId = ''; this.draft = ''; this.attachments = []; this.refs = [];
    this.saveDraft();
  }
  private async fillProductDraft(text: string): Promise<void> {
    if (this.restoringDraft || !this.visible) return;
    const conversationId = this.chat.selectedId;
    await this.voice.cancel();
    if (conversationId !== this.chat.selectedId || this.disposed || !this.visible || this.restoringDraft) return;
    this.showVoice = false; this.setPanel(false); this.draft = text; this.cursor = text.length;
    this.focusComposerOnMount = true; this.focusMountedComposer();
  }

  private userVoiceMessage(row: XopcChatRow): boolean {
    const media = row.media || [];
    return !(row.refs?.length || 0) && media.length === 1
      && media.every((file: XopcHistoryMedia): boolean => file.mimeType.startsWith('audio/'));
  }

  private userVoiceOnly(row: XopcChatRow): boolean {
    return !row.text && !row.replyTo && this.userVoiceMessage(row);
  }

  private userImageCount(row: XopcChatRow): number {
    return chatUserImageCount(row);
  }

  private userHasImages(row: XopcChatRow): boolean {
    return chatUserHasImages(row);
  }

  private userImageOnly(row: XopcChatRow): boolean {
    return chatUserImageOnly(row);
  }

  private measureChatTextLineVp(line: string): number {
    const context = this.getUIContext();
    return context.px2vp(context.getMeasureUtils().measureText({ textContent: line, fontSize: 16 }));
  }

  private userBubbleWidth(row: XopcChatRow): string {
    if (this.userVoiceOnly(row)) return '132vp';
    const displayText = capabilityText(row.text, this.skillLabels).text;
    const measureLineVp = (line: string): number => this.measureChatTextLineVp(line);
    const imageCount = this.userImageCount(row);
    if (imageCount > 0) return chatUserPhotoBubbleWidth(displayText, imageCount, this.userImageOnly(row), measureLineVp);
    const payloadCount = (row.media?.length || 0) + (row.refs?.length || 0);
    if (row.replyTo) return chatUserReplyBubbleWidth(displayText, payloadCount, measureLineVp);
    if (this.userVoiceMessage(row)) return chatTextBubbleWidth(displayText, 180, measureLineVp);
    if (payloadCount > 1) return chatTextBubbleWidth(displayText, 264, measureLineVp);
    if (payloadCount === 1) return chatTextBubbleWidth(displayText, 220, measureLineVp);
    return chatTextBubbleWidth(displayText, 44, measureLineVp);
  }

  private assistantAuthorNameForReply(): string {
    if (this.assistantConversation) {
      return this.assistant?.displayName?.trim() || 'Ada';
    }
    return this.currentChatAgentNameText().trim();
  }

  private replyAuthorLabel(role: 'user' | 'assistant', authorName?: string): string {
    const rm = this.getUIContext().getHostContext()?.resourceManager;
    if (role === 'user') {
      try {
        return rm?.getStringSync($r('app.string.chat_reply_you').id) ?? (this.generatedMediaChinese ? '你' : 'You');
      } catch (_) {
        return this.generatedMediaChinese ? '你' : 'You';
      }
    }
    if (authorName && authorName.trim()) return authorName.trim();
    try {
      return rm?.getStringSync($r('app.string.chat_reply_assistant').id) ?? (this.generatedMediaChinese ? '助手' : 'Assistant');
    } catch (_) {
      return this.generatedMediaChinese ? '助手' : 'Assistant';
    }
  }

  private beginReplyToRow(row: XopcChatRow, fromMenu: boolean = false): void {
    const displayText = row.role === 'assistant'
      ? chatAnswerText(row)
      : capabilityText(row.text, this.skillLabels).text;
    const target = buildComposerReplyTarget(row, displayText, this.assistantAuthorNameForReply());
    if (!target) return;
    const canFocusImmediately = !fromMenu && !this.showVoice && !this.panelOpen && !this.sheetOpen;
    this.editingTurnId = '';
    this.showVoice = false;
    this.setPanel(false);
    this.replyTo = target;
    if (fromMenu) {
      this.editor.stopEditing();
      this.getUIContext().getFocusController().clearFocus();
    }
    this.composerFocusAttempts = 0;
    this.focusComposerOnMount = true;
    if (canFocusImmediately && this.tryFocusComposerNow()) {
      this.saveDraft();
      return;
    }
    this.focusMountedComposer();
    this.saveDraft();
  }

  private clearReplyTo(): void {
    if (!this.replyTo) return;
    this.replyTo = undefined;
    this.saveDraft();
  }

  private triggerSwipeReplyHaptic(): void {
    const fallback = (): void => {
      try {
        vibrator.startVibration({ type: 'time', duration: 12 }, { id: 0, usage: 'touch' }).catch((): void => {});
      } catch (_) {
        // Ignore on devices or emulators without vibrator support.
      }
    };
    try {
      if (vibrator.isSupportEffectSync('haptic.effect.sharp')) {
        vibrator.startVibration(
          { type: 'preset', effectId: 'haptic.effect.sharp', count: 1, intensity: 70 },
          { id: 0, usage: 'touch' },
        ).catch((): void => { fallback(); });
        return;
      }
    } catch (_) {
      // Fall back to timed pulse below.
    }
    fallback();
  }

  private resetSwipeReplyImmediate(): void {
    this.swipeState = 'idle';
    this.swipeOriginDx = 0;
    this.swipeRowId = '';
    this.swipeOffsetX = 0;
    this.swipeBadgeOpacity = 0;
    this.swipeBadgeScale = 0.55;
    this.swipeBadgeOffsetY = 0;
    this.swipeArmed = false;
  }

  private reboundSwipeReply(): void {
    this.swipeState = 'idle';
    this.swipeOriginDx = 0;
    this.swipeArmed = false;
    const releasingRowId = this.swipeRowId;
    if (!releasingRowId) return;
    if (this.layout.reduceMotion) {
      this.resetSwipeReplyImmediate();
      return;
    }
    this.getUIContext().animateTo({
      curve: xopcSnapSpring(),
      onFinish: (): void => {
        if (this.swipeRowId === releasingRowId && this.swipeOffsetX === 0) {
          this.swipeRowId = '';
          this.swipeBadgeOffsetY = 0;
        }
      },
    }, (): void => {
      this.swipeOffsetX = 0;
      this.swipeBadgeOpacity = 0;
      this.swipeBadgeScale = 0.55;
    });
  }

  private applySwipeReplyStep(rawDx: number): void {
    const adjustedDx = Math.min(0, rawDx - this.swipeOriginDx);
    const step = stepSwipeToReply(this.swipeState, adjustedDx, this.layout.reduceMotion);
    this.swipeState = step.state;
    this.swipeOffsetX = step.offsetX;
    this.swipeBadgeOpacity = step.badgeOpacity;
    this.swipeBadgeScale = step.badgeScale;
    this.swipeArmed = step.state === 'armed';
    if (step.shouldTriggerHaptic) {
      this.triggerSwipeReplyHaptic();
    }
  }

  private startSwipeReply(row: XopcChatRow, event: GestureEvent): void {
    if (this.inlineMoreMenuRowId) this.inlineMoreMenuRowId = '';
    const finger = event.fingerList?.[0];
    const rowHeight = Number(event.target?.area?.height ?? 0);
    const touchY = finger ? Number(finger.localY) : undefined;
    this.swipeRowId = row.id;
    this.swipeState = 'idle';
    this.swipeOriginDx = Math.max(-SWIPE_REPLY_SLOP_VP, Math.min(0, event.offsetX));
    this.swipeBadgeOffsetY = computeSwipeReplyBadgeOffsetY(rowHeight, touchY);
    this.applySwipeReplyStep(event.offsetX);
  }

  private updateSwipeReply(row: XopcChatRow, rawDx: number): void {
    if (this.swipeRowId !== row.id) return;
    this.applySwipeReplyStep(rawDx);
  }

  private endSwipeReply(row: XopcChatRow): void {
    if (this.swipeRowId !== row.id) return;
    const shouldCommit = this.swipeState === 'armed';
    this.reboundSwipeReply();
    if (shouldCommit) {
      this.beginReplyToRow(row, false);
    }
  }

  private cancelSwipeReply(): void {
    if (!this.swipeRowId) return;
    this.reboundSwipeReply();
  }

  private judgeSwipeReplyPan(row: XopcChatRow, event: PanGestureEvent, recognizers: GestureRecognizer[]): GestureJudgeResult {
    const finger = event.fingerInfos?.[0] ?? event.fingerList[0];
    const viewportWidth = this.messageViewportWidth > 0 ? this.messageViewportWidth : this.sidebarSwipeWidth;
    if (!finger || event.source !== SourceType.TouchScreen || !this.activePage
      || !!this.selectingMessageId || !!this.inlineSelectingRowId || !!this.inlineMoreMenuRowId || this.panelOpen || this.voiceHeld
      || !isQuotableChatRow(row)
      || !canStartSwipeToReplyPan(
        finger.globalX - event.offsetX - this.messageViewportLeftX,
        viewportWidth,
        event.offsetX,
        event.offsetY,
      )) {
      return GestureJudgeResult.REJECT;
    }
    for (const recognizer of recognizers) {
      if (!recognizer.isBuiltIn() || recognizer.getType() !== GestureControl.GestureType.PAN_GESTURE) continue;
      const target = recognizer.getEventTargetInfo();
      if (target instanceof ScrollableTargetInfo
        && target.getId().startsWith(MARKDOWN_HORIZONTAL_SCROLL_ID_PREFIX)
        && !target.isEnd()) {
        return GestureJudgeResult.REJECT;
      }
    }
    return GestureJudgeResult.CONTINUE;
  }

  private clearJumpHighlightTimers(): void {
    for (let i = 0; i < this.highlightTimers.length; i++) {
      clearTimeout(this.highlightTimers[i]);
    }
    this.highlightTimers = [];
  }

  private pulseQuotedTarget(rowId: string): void {
    this.clearJumpHighlightTimers();
    this.highlightedMessageId = rowId;
    if (this.layout.reduceMotion) {
      this.highlightPulseOn = true;
      const timer = setTimeout((): void => {
        if (this.highlightedMessageId === rowId) {
          this.highlightPulseOn = false;
          this.highlightedMessageId = '';
        }
      }, 1300);
      this.highlightTimers.push(timer);
      return;
    }
    this.highlightPulseOn = false;
    const tIn = setTimeout((): void => {
      if (this.disposed || this.highlightedMessageId !== rowId) return;
      xopcWithMotion(this.getUIContext(), 220, xopcStandardCurve(), (): void => {
        this.highlightPulseOn = true;
      }, undefined, this.layout.reduceMotion);
    }, 120);
    const tOut = setTimeout((): void => {
      if (this.disposed || this.highlightedMessageId !== rowId) return;
      xopcWithMotion(this.getUIContext(), 420, Curve.EaseOut, (): void => {
        this.highlightPulseOn = false;
      }, (): void => {
        if (this.highlightedMessageId === rowId && !this.highlightPulseOn) {
          this.highlightedMessageId = '';
        }
      }, this.layout.reduceMotion);
    }, 900);
    this.highlightTimers.push(tIn, tOut);
  }

  private jumpToQuotedMessage(messageId: string): void {
    this.lastBubbleChildHandledAt = Date.now();
    this.inlineMoreMenuRowId = '';
    const idx = findPresentationRowIndexByReplyId(this.presentationRows, messageId);
    if (idx < 0) {
      xopcToast(this.getUIContext(), $r('app.string.chat_reply_not_loaded'));
      return;
    }
    const targetRow = this.presentationRows[idx];
    this.pauseAutomaticScroll();
    this.messagesScroller.scrollToIndex(idx + this.leadingListItems(), !this.layout.reduceMotion, ScrollAlign.CENTER);
    this.pulseQuotedTarget(targetRow.id);
  }

  private assistantBubbleWidth(row: XopcChatRow): string {
    const context = this.getUIContext();
    return chatAssistantBubbleWidth(
      row,
      (text: string): number => context.getMeasureUtils().measureText({ textContent: text, fontSize: 16 }),
      (px: number): number => context.px2vp(px),
    );
  }

  private openMessageDetail(row: XopcChatRow): void {
    this.messageDetailRow = row;
    this.messageDetailOpen = true;
  }

  private navigateChatRoute(route: XopcMobileRoute): void {
    this.lastBubbleChildHandledAt = Date.now();
    this.inlineMoreMenuRowId = '';
    if (route.page === 'tasks' && route.itemId) this.onNavigate({ page: 'task-chat', itemId: route.itemId });
    else this.onNavigate(route);
  }

  private navigateFromMessageDetail(route: XopcMobileRoute): void {
    this.messageDetailOpen = false;
    this.navigateChatRoute(route);
  }

  private fillDraftFromMessageDetail(text: string): void {
    this.messageDetailOpen = false;
    this.fillProductDraft(text);
  }

  private openImageEditor(index: number): void {
    if (this.chat.sending || index < 0 || index >= this.attachments.length) return;
    const file = this.attachments[index];
    if (!file.mimeType.startsWith('image/') || !file.data) return;
    this.imageEditorIndex = index;
    this.imageEditorOpen = true;
  }

  private handleImageEditorApplied(index: number, edited: XopcChatAttachment): void {
    this.attachments = this.attachments.map(
      (file: XopcChatAttachment, i: number): XopcChatAttachment => i === index ? edited : file,
    );
  }

  private cachedAgentIdForConversation(id: string): string {
    if (this.chat.selectedId === id && this.chat.agentId) return this.chat.agentId;
    const profile = gatewaySession.currentProfile();
    if (!profile?.gatewayId || !profile.deviceId) return '';
    const page = chatSessionCache.peek(profile.gatewayId, profile.deviceId);
    const matched = page?.items.find((item: XopcSessionItem): boolean => item.key === id);
    return matched?.agentId ?? '';
  }

  aboutToAppear(): void {
    this.visible = this.activePage;
    if (this.visible) { this.bindBack(); }
    this.appliedRequestRevision = this.requestRevision;
    this.chat.taskId = this.taskId;
    this.chat.start(this.requestedId, this.onConversationUnavailable, this.activePage);
    if (this.requestedId) {
      this.options.hydrateFromCache(this.requestedId, this.cachedAgentIdForConversation(this.requestedId));
      this.scheduleVm.start(this.requestedId);
    }
    this.syncBrowserLiveObservation();
    this.removeTakeoverLifecycleListener?.();
    this.removeTakeoverLifecycleListener = this.browserLive.addTakeoverLifecycleListener(
      (
        event: BrowserTakeoverLifecycleEvent,
        conversationId: string,
        assistanceId?: string,
        synced?: boolean,
        takeover?: XopcBrowserTakeoverView,
      ): void => {
        if (conversationId !== this.chat.selectedId) return;
        if (takeover) {
          this.chat.applySyncedBrowserTakeover(takeover);
          return;
        }
        if (synced === true) return;
        const clientId = this.browserLive.clientId();
        if (event === 'paused') {
          void this.chat.notifyTakeoverPaused(conversationId, clientId, assistanceId);
        } else if (event === 'completed') {
          void this.chat.notifyTakeoverCompleted(conversationId, clientId, assistanceId);
        }
      },
    );
    if (this.activePage && this.layout.foreground) void this.sideChats.syncAll();
    this.onStarterScopeChange();
    if (this.taskId && this.activePage) this.startTaskRefresh();
    void complianceStore.refresh();
  }

  private startTaskRefresh(): void {
    if (!this.taskId || this.disposed) return;
    void this.refreshTaskDetail();
    if (this.taskRefreshTimer === -1) {
      this.taskRefreshTimer = setInterval((): void => {
        if (this.taskId && this.activePage && this.layout.foreground && !this.disposed) {
          void this.refreshTaskDetail();
        }
      }, 8000);
    }
  }

  private stopTaskRefresh(): void {
    if (this.taskRefreshTimer !== -1) {
      clearInterval(this.taskRefreshTimer);
      this.taskRefreshTimer = -1;
    }
    this.taskDetailGeneration++;
  }

  private async refreshTaskDetail(): Promise<void> {
    if (!this.taskId || this.disposed) return;
    const generation = ++this.taskDetailGeneration;
    try {
      const item = await this.taskWorkspaceRepository.detail('tasks', this.taskId);
      if (generation === this.taskDetailGeneration && !this.disposed) {
        this.taskDetailItem = item;
      }
    } catch (_error) {
      // Task detail page provides explicit retry when offline.
    }
  }

  private async handleTaskAction(action: string): Promise<void> {
    if (!this.taskId || this.taskActionBusy || this.disposed) return;
    let item = this.taskDetailItem;
    if (!item) {
      await this.refreshTaskDetail();
      item = this.taskDetailItem;
    }
    if (!item) return;
    if (action === 'cancel' || action === 'cancel_task') {
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        title: $r('app.string.task_cancel'),
        message: $r('app.string.task_cancel_help'),
        confirmLabel: $r('app.string.task_cancel'),
        destructive: true,
      });
      if (!confirmed || this.disposed) return;
    }
    this.taskActionBusy = true;
    try {
      if (action === 'retry') {
        await this.taskWorkspaceRepository.retryTask(this.taskId);
      } else {
        await this.taskWorkspaceRepository.action('tasks', item, action, '', this.taskWorkspaceRepository.uuid());
      }
      await this.refreshTaskDetail();
      if (this.chat.selectedId) {
        void this.context.load(this.chat.selectedId);
      }
    } catch (error) {
      xopcToast(this.getUIContext(), userErrorMessage((error as Error).message, 'collection'));
    } finally {
      this.taskActionBusy = false;
    }
  }
  private syncBrowserLiveObservation(): void {
    const convId = this.chat.selectedId || this.requestedId;
    const active = this.visible && this.activePage && this.layout.foreground && !this.disposed;
    const running = Boolean(this.chat.runId || this.chat.sending);
    this.browserLive.setObservedConversation(convId, active, running);
  }
  private bindBack(): void {
    layoutState.dismissChatOverlay = (): boolean => this.activePage && !this.disposed && this.dismissOverlay();
    shareIntake.liveDraftScope = (): string => !this.activePage || this.restoringDraft || this.disposed ? '' : this.draftScope;
    shareIntake.readLiveDraft = (): XopcChatDraft => ({ text: this.draft, files: this.attachments, refs: this.refs, intakeReceipts: this.intakeReceipts, replyTo: this.replyTo });
    shareIntake.applyLiveDraft = (draft: XopcChatDraft): void => {
      this.draft = draft.text; this.attachments = draft.files; this.intakeReceipts = draft.intakeReceipts ?? []; this.replyTo = draft.replyTo; this.cursor = this.draft.length;
    };
  }
  @Monitor('scrollToLatestRevision')
  onScrollToLatestRequest(): void {
    if (this.scrollToLatestRevision > 0 && this.activePage && !this.disposed) {
      this.resetMessagePosition();
      this.saveReadingPosition();
      this.onMessageChange();
    }
  }
  @Monitor('searchOpen', 'generatedVideoOpen', 'activePage')
  onOverlayStateChange(): void {
    this.onOverlayActiveChange(this.activePage && (this.searchOpen || this.generatedVideoOpen));
  }
  private dismissOverlay(): boolean {
    if (this.inlineMoreMenuRowId) { this.inlineMoreMenuRowId = ''; return true; }
    if (this.starterOverlayVisible) {
      if (this.starterDeckState === 'focused') this.exitFocusedStarter();
      else this.collapseStarterDeck();
      return true;
    }
    if (this.selectingMessageId) { this.selectingMessageId = ''; return true; }
    if (this.searchOpen) { this.closeMessageSearch(); return true; }
    if (this.panelOpen) { this.setPanel(false); return true; }
    return false;
  }
  private setPanel(open: boolean): void {
    if (this.panelOpen === open) return;
    if (open) {
      this.palette.close();
      this.editor.stopEditing();
      this.getUIContext().getFocusController().clearFocus();
    }
    xopcWithMotion(this.getUIContext(), open ? CHAT_ACTION_PANEL_OPEN_MS : CHAT_ACTION_PANEL_CLOSE_MS,
      open ? Curve.EaseOut : Curve.EaseInOut, (): void => {
      this.panelOpen = open;
    }, undefined, !this.visible || this.layout.reduceMotion);
  }
  private dismissComposer(): void {
    clearTimeout(this.composerFocusTimer);
    this.focusComposerOnMount = false;
    this.composerFocused = false;
    this.setPanel(false);
    this.palette.close();
    this.editor.stopEditing();
    this.getUIContext().getFocusController().clearFocus();
  }
  private openSheet(mode: string): void { this.palette.close(); this.editor.stopEditing(); this.composerFocused = false; this.setPanel(false); this.sheetMode = mode; this.sheetOpen = true; }
  @Local composerFocused: boolean = false;
  @Local desktopChatTarget?: XopcDesktopChatTarget;
  @Local desktopReselecting: boolean = false;
  private desktopTargetTimer: number = -1;
  private desktopTargetEpoch: number = 0;
  private desktopTargetConversationId: string = '';

  private observeDesktopTarget(): void {
    clearTimeout(this.desktopTargetTimer);
    const id = this.chat.selectedId;
    if (!id || this.embedded || this.taskId) {
      this.desktopTargetConversationId = '';
      this.desktopChatTarget = undefined;
      this.desktopTargetEpoch++;
      return;
    }
    if (this.desktopTargetConversationId !== id) {
      this.desktopTargetConversationId = id;
      this.desktopChatTarget = undefined;
    }
    const epoch = ++this.desktopTargetEpoch;
    if (this.activePage) {
      void this.refreshDesktopTarget(id, epoch);
    }
  }

  private async refreshDesktopTarget(id: string, epoch: number): Promise<void> {
    try {
      const target = await loadDesktopChatTarget(id);
      if (epoch !== this.desktopTargetEpoch || !this.activePage) return;
      this.desktopChatTarget = target;
      if (target) this.desktopTargetTimer = setTimeout((): void => { void this.refreshDesktopTarget(id, epoch); }, 5000);
    } catch (_error) {}
  }

  private async selectDesktopAgain(): Promise<void> {
    const endpoint = this.desktopChatTarget?.reselectEndpointId;
    if (!endpoint || this.desktopReselecting) return;
    const id = this.chat.selectedId;
    const epoch = this.desktopTargetEpoch;
    this.desktopReselecting = true;
    try { await reselectDesktopChatTarget(id, endpoint); }
    catch (_error) {}
    finally {
      this.desktopReselecting = false;
      if (epoch === this.desktopTargetEpoch) this.observeDesktopTarget();
    }
  }

  private desktopTargetLabel(): Resource {
    const target = this.desktopChatTarget;
    const name = target?.deviceName ?? '';
    if (target?.deviceState === 'reselect') return $r('app.string.device_execution_reselect', name);
    if (target?.deviceState === 'offline') return $r('app.string.device_execution_offline', name);
    if (target?.deviceState === 'authorization_required') return $r('app.string.device_execution_authorization', name);
    return $r('app.string.device_execution_target', name);
  }

  @Monitor('selectedConversationId', 'activePage')
  onSelectedConversation(): void {
    this.observeDesktopTarget();
    if (this.activePage && this.chat.selectedId) this.onConversationChange(this.chat.selectedId);
    this.rememberLastPersistedConversationIfEligible();
  }

  @Monitor('chat.selectedId', 'chat.localDraft', 'chat.transcriptId', 'chat.title', 'chat.agentId', 'chat.projectId')
  onPersistedConversationStateChange(): void {
    this.rememberLastPersistedConversationIfEligible();
  }

  private rememberLastPersistedConversationIfEligible(): void {
    if (!this.activePage || this.assistantConversation || this.automationSetup || !!this.taskId || this.embedded) return;
    if (!this.chat.selectedId || this.chat.localDraft || !this.chat.transcriptId) return;
    const gatewayId = gatewaySession.currentProfile()?.gatewayId;
    if (!gatewayId) return;
    void newSessionPreferences.rememberLastConversation(gatewayId, {
      id: this.chat.selectedId,
      title: this.chat.title || undefined,
      agentId: this.chat.agentId || this.options.agentId || undefined,
      projectId: this.context.summary?.work.project?.id || this.chat.projectId || undefined,
    });
  }

  @Monitor('assistantConversation', 'chat.selectedId', 'chat.transcriptId', 'chat.loading', 'chat.cachedHistory', 'chat.error',
    'chat.historyLastSeq', 'activePage', 'searchOpen')
  onAssistantReadViewChange(): void {
    this.onAssistantReadTargetChange(this.assistantReadTarget());
    this.onSessionReadTargetChange(this.sessionReadTarget());
  }

  private assistantReadTarget(): XopcAssistantReadTarget | undefined {
    if (!this.activePage || !this.assistantConversation || this.chat.loading || this.chat.cachedHistory ||
      !!this.chat.error || this.searchOpen || !this.chat.transcriptId) return undefined;
    return { conversationId: this.chat.selectedId, transcriptId: this.chat.transcriptId, lastSeq: this.chat.historyLastSeq };
  }

  private sessionReadTarget(): XopcAssistantReadTarget | undefined {
    if (!this.activePage || this.assistantConversation || !this.chat.selectedId || this.chat.loading || this.chat.cachedHistory ||
      !!this.chat.error || this.searchOpen || !this.chat.transcriptId) return undefined;
    return { conversationId: this.chat.selectedId, transcriptId: this.chat.transcriptId, lastSeq: this.chat.historyLastSeq };
  }

  @Monitor('assistantUnread', 'sessionUnread')
  onAssistantUnreadSnapshot(): void {
    const unread = this.assistantUnread;
    const target = this.assistantReadTarget();
    if (unread && unread.unreadCount > 0 && target?.conversationId === unread.conversationId &&
      (target.transcriptId !== unread.transcriptId || target.lastSeq < unread.lastSeq)) {
      void this.chat.loadHistory(false);
      return;
    }
    const sessionUnread = this.sessionUnread;
    const sessionTarget = this.sessionReadTarget();
    if (sessionUnread && sessionUnread.unreadCount > 0 && sessionTarget?.conversationId === sessionUnread.conversationId &&
      (sessionTarget.transcriptId !== sessionUnread.transcriptId || sessionTarget.lastSeq < sessionUnread.lastSeq)) {
      void this.chat.loadHistory(false);
    }
  }
  @Monitor('chat.selectedId', 'chat.transcriptId', 'chat.runId', 'chat.cachedHistory', 'chat.musicJobsRevision',
    'activePage', 'layout.foreground')
  onGeneratedMediaScopeChange(): void {
    const id = this.chat.selectedId;
    const profile = gatewaySession.currentProfile();
    const scope = profile?.gatewayId && profile.deviceId && id && this.chat.transcriptId
      ? JSON.stringify([profile.gatewayId, profile.deviceId, id, this.chat.transcriptId]) : '';
    if (!this.activePage || !this.layout.foreground || this.generatedPlaybackScope !== scope) {
      this.generatedVideoOpen = false;
    }
    this.generatedPlaybackScope = scope;
    this.generatedMedia.observe(id, scope, this.chat.transcriptId ?? '', this.activePage
      && this.layout.foreground && !this.chat.cachedHistory, !!this.chat.runId);
  }
  @Monitor('chat.loading', 'chat.agentId')
  onHistoryReady(): void {
    if (this.visible && !this.chat.loading && this.chat.selectedId) {
      void this.connectionWait.refresh();
      void this.scheduleVm.refresh();
    }
    const id = this.chat.selectedId + ':' + this.chat.agentId;
    if (this.visible && !this.chat.loading && this.chat.selectedId && this.optionsId !== id) {
      this.optionsId = id; this.options.load(this.chat.selectedId, this.chat.agentId, appSettings.effectiveLanguage());
      this.context.load(this.chat.selectedId); this.prompt.start(this.chat.selectedId);
      this.scheduleVm.start(this.chat.selectedId);
      this.rememberCurrentOrdinarySessionContext();
    } else if (this.visible && !this.chat.loading && this.chat.selectedId && this.optionsId === id
      && !this.options.loading && (!!this.options.error || !this.options.modelId.trim())) {
      void this.options.load(this.chat.selectedId, this.chat.agentId, appSettings.effectiveLanguage());
    }
  }
  @Monitor('context.summary')
  onContextSummaryReady(): void {
    if (this.visible && !this.chat.loading && this.chat.selectedId && this.context.summary) {
      this.rememberCurrentOrdinarySessionContext();
    }
  }
  @Monitor('chat.auxiliaryRevision')
  onAuxiliaryState(): void { if (this.visible) { this.options.refreshPreparation(); this.prompt.refresh(); void this.connectionWait.refresh(); void this.scheduleVm.refresh(); } }
  @Monitor('chat.selectedId')
  onConnectionWaitTarget(): void {
    this.readAloudMenuOpen = false;
    this.selectingMessageId = '';
    this.inlineSelectingRowId = '';
    this.inlineSelectingSegmentId = '';
    this.inlineSelectedCount = 0;
    this.inlineMoreMenuRowId = '';
    this.voice.dismissError(); this.composerNotice.clear();
    this.connectionWait.start(this.chat.selectedId);
    this.scheduleVm.start(this.chat.selectedId);
    this.syncBrowserLiveObservation();
    if (!this.visible || !this.layout.foreground) {
      this.connectionWait.pause();
      this.scheduleVm.pause();
    }
  }
  @Monitor('chat.runId', 'chat.connection', 'chat.sending')
  onConnectionWaitRun(): void {
    if (this.visible && !this.chat.loading) {
      void this.connectionWait.refresh();
    }
    this.syncBrowserLiveObservation();
    if (this.visible && !this.chat.loading && this.chat.connection === 'connected' && this.chat.selectedId
      && !this.options.loading && (!!this.options.error || !this.options.modelId.trim())) {
      void this.options.load(this.chat.selectedId, this.chat.agentId, appSettings.effectiveLanguage());
    }
  }
  @Monitor('layout.foreground')
  onConnectionWaitForeground(): void {
    if (this.layout.foreground) this.timestampNowMs = Date.now();
    this.sideChats.onForegroundChanged(this.layout.foreground);
    if (this.layout.foreground && this.activePage) { this.chat.resume(); this.connectionWait.onReturn(); this.scheduleVm.resume(); if (this.taskId) this.startTaskRefresh(); }
    else { this.chat.pause(); this.connectionWait.pause(); this.scheduleVm.pause(); this.stopTaskRefresh(); }
    this.syncBrowserLiveObservation();
    if (this.activePage && this.layout.foreground) {
      void this.sideChats.syncAll();
      this.onStarterScopeChange();
    }
  }
  @Monitor('activePage')
  onActivityChange(): void {
    if (!this.activePage) { this.composerNotice.clear(); this.selectingMessageId = ''; this.inlineSelectingRowId = ''; this.inlineSelectingSegmentId = ''; this.inlineSelectedCount = 0; this.inlineMoreMenuRowId = ''; this.resetSwipeReplyImmediate(); }
    this.visible = this.activePage;
    if (!this.activePage) { clearTimeout(this.scrollTimer); this.scrollTimer = -1; }
    if (!this.activePage) { clearTimeout(this.composerFocusTimer); this.focusComposerOnMount = false; this.saveDraft(); this.palette.close(); this.voiceHeld = false; this.voiceDestination = 'send'; this.voice.cancel(); this.setPanel(false); this.sheetOpen = false; this.scheduleSheetOpen = false; this.options.pause(); this.prompt.pause(); this.connectionWait.pause(); this.scheduleVm.pause(); this.stopTaskRefresh(); this.chat.deactivate(); }
    else { this.bindBack(); this.chat.activate(); this.onHistoryReady(); this.onMessageChange(); this.options.resume(); this.prompt.resume(); if (this.layout.foreground) { this.connectionWait.onReturn(); this.scheduleVm.resume(); void this.sideChats.syncAll(); if (this.taskId) this.startTaskRefresh(); } }
    this.syncBrowserLiveObservation();
  }
  @Monitor('requestRevision', 'chat.sending', 'activePage')
  onTargetChange(): void {
    if (this.disposed || !this.activePage || !this.requestedId ||
      this.appliedRequestRevision === this.requestRevision || this.chat.sending) return;
    this.appliedRequestRevision = this.requestRevision;
    if (this.requestedId === this.chat.selectedId) return;
    this.chat.taskId = this.taskId;
    this.dismissComposer(); this.sheetOpen = false; this.scheduleSheetOpen = false; this.scheduleSheetPrefill = undefined;
    if (this.canOpenSideChat && this.sideChats.sheetOpen) this.sideChats.collapseSheet();
    this.pendingCaretOffset = -1;
    this.resetMessagePosition(true);
    this.saveDraft(); this.voiceHeld = false; this.voiceDestination = 'send'; this.voice.cancel(); this.reader.leaveForeground(this.readAloudOwner); this.showVoice = false;
    this.options.dispose(); this.context.dispose(); this.prompt.dispose(); this.scheduleVm.dispose();
    this.options = new XopcChatOptionsViewModel(); this.context = new XopcChatContextViewModel();
    this.prompt = new XopcChatPromptViewModel(); this.scheduleVm = new XopcChatScheduleViewModel(); this.optionsId = '';
    this.olderGeneration++; this.loadingOlder = false; this.olderFailed = false; this.firstVisible = 0;
    this.options.hydrateFromCache(this.requestedId, this.cachedAgentIdForConversation(this.requestedId));
    this.scheduleVm.start(this.requestedId);
    this.chat.open(this.requestedId);
  }
  @Monitor('focusRevision', 'chat.selectedId', 'restoringDraft', 'activePage')
  onFocusRequest(): void {
    if (!this.focusRevision || this.appliedFocusRevision === this.focusRevision || !this.activePage
      || this.restoringDraft || this.chat.selectedId !== this.requestedId) return;
    this.appliedFocusRevision = this.focusRevision;
    this.focusComposerOnMount = true;
    this.focusMountedComposer();
  }
  aboutToDisappear(): void { this.removeTakeoverLifecycleListener?.(); this.removeTakeoverLifecycleListener = undefined; this.stopTaskRefresh(); this.resetSwipeReplyImmediate(); this.clearJumpHighlightTimers(); if (this.copiedMessageTimer !== -1) { clearTimeout(this.copiedMessageTimer); this.copiedMessageTimer = -1; } if (this.sideChatSheetVisible) this.sideChats.collapseSheet(); if (this.sideChatQuotaVisible) this.sideChats.closeQuotaSheet(); clearTimeout(this.desktopTargetTimer); this.desktopTargetEpoch++; this.generatedMedia.stop(); this.composerNotice.clear(); this.visible = false; this.disposed = true; this.browserLive.setObservedConversation('', false, false); clearTimeout(this.composerFocusTimer); clearTimeout(this.intakeTimer); clearTimeout(this.scrollTimer); this.scrollTimer = -1; clearTimeout(this.draftTimer); this.saveDraft(); this.draftGeneration++; this.palette.dispose(); this.setPanel(false); this.prompt.dispose(); this.connectionWait.dispose(); this.scheduleVm.dispose(); this.context.dispose(); this.options.dispose(); this.chat.dispose(); this.voiceHeld = false; this.voiceDestination = 'send'; this.voice.cancel(); this.reader.leaveForeground(this.readAloudOwner); this.attachments = []; }

  private openScheduleSheet(tab: string = 'config', prefill?: XopcChatSchedulePrefill): void {
    if (!this.canManageSchedule) return;
    this.dismissComposer();
    this.sheetOpen = false;
    this.scheduleSheetTab = tab;
    this.scheduleSheetPrefill = prefill;
    this.scheduleSheetOpen = true;
    void this.scheduleVm.refresh();
  }

  private scheduleOptionsSummary(): ResourceStr {
    const lang = appSettings.effectiveLanguage();
    if (this.scheduleVm.draft) {
      return formatScheduleStatusLabel(this.scheduleVm.draft.status, this.scheduleVm.draft.mode, lang)
        + ' · ' + formatScheduleCadence(this.scheduleVm.draft.schedule, lang);
    }
    if (this.scheduleVm.schedule) {
      return formatScheduleStatusLabel(this.scheduleVm.schedule.status, this.scheduleVm.schedule.mode, lang)
        + ' · ' + formatScheduleCadence(this.scheduleVm.schedule.schedule, lang);
    }
    return '';
  }

  private async activateScheduleFromUi(scheduleId?: string): Promise<void> {
    const ok = await this.scheduleVm.activateDraft(scheduleId);
    if (ok) {
      xopcToast(this.getUIContext(), $r('app.string.chat_schedule_enabled_toast'));
    } else if (this.scheduleVm.error) {
      xopcToast(this.getUIContext(), this.scheduleVm.error);
    }
  }

  private async cancelScheduleFromUi(scheduleId?: string): Promise<void> {
    const ok = await this.scheduleVm.cancelDraft(scheduleId);
    if (ok) {
      xopcToast(this.getUIContext(), $r('app.string.chat_schedule_draft_cancelled_toast'));
    } else if (this.scheduleVm.error) {
      xopcToast(this.getUIContext(), this.scheduleVm.error);
    }
  }

  private canHandoffConversation(): boolean {
    if (this.assistantConversation || this.automationSetup || !!this.taskId) return false;
    if (!this.chat.selectedId || this.chat.localDraft) return false;
    return this.chat.rows.some((row: XopcChatRow): boolean => row.role === 'user' || row.role === 'assistant');
  }

  private resolveAgentDisplayLabel(agentId: string, fallback?: string): string {
    const matched = this.options.agents.find((agent: XopcChatAgent): boolean => agent.id === agentId);
    if (matched) {
      const display = agentDisplayName(matched);
      if (typeof display === 'string') return display;
      try {
        const resolved = this.getUIContext().getHostContext()?.resourceManager.getStringSync(display.id);
        if (resolved) return resolved;
      } catch (_) {}
      if (matched.name?.trim()) return matched.name.trim();
    }
    const trimmed = fallback?.trim() || '';
    return trimmed || agentId;
  }

  private openLinkedConversation(conversationId: string): void {
    if (!conversationId || conversationId === this.chat.selectedId) return;
    this.saveDraft();
    this.dismissComposer();
    this.onLocalChatCreated(conversationId);
    void this.chat.open(conversationId);
  }

  private rememberCurrentOrdinarySessionContext(explicitAgentId?: string, explicitProjectId?: string | null): void {
    if (this.assistantConversation || this.automationSetup || !!this.taskId) return;
    const gatewayId = gatewaySession.currentProfile()?.gatewayId;
    if (!gatewayId) return;
    const agent = explicitAgentId ?? (this.chat.agentId || this.options.agentId);
    if (agent && agent.trim()) {
      void newSessionPreferences.rememberSelectedAgent(gatewayId, agent);
    }
    const project = explicitProjectId !== undefined
      ? explicitProjectId
      : (this.context.summary?.work.project?.id || this.chat.projectId || null);
    void newSessionPreferences.rememberLastChatScope(gatewayId, project);
  }

  private async switchAgent(agentId: string): Promise<void> {
    if (this.chat.loading || this.chat.handoffSubmitting || this.restoringDraft) return;
    this.sheetOpen = false;
    this.dismissComposer();

    const currentAgentId = this.options.agentId || this.chat.agentId || 'main';
    if (this.canHandoffConversation() && agentId !== currentAgentId) {
      const zh = appSettings.effectiveLanguage().startsWith('zh');
      const targetAgent = this.options.agents.find((agent: XopcChatAgent): boolean => agent.id === agentId);
      const targetName = this.resolveAgentDisplayLabel(agentId);
      const sourceName = this.resolveAgentDisplayLabel(currentAgentId);
      const busy = this.chat.sending || !!this.chat.runId;
      const runtimeBadge = targetAgent ? agentExternalRuntimeBadge(targetAgent) : '';
      const message = busy
        ? (zh ? '请等待当前回复完成或先停止生成，再携上下文切换。'
          : 'Wait for the current reply to finish or stop it before carrying context over.')
        : runtimeBadge
          ? (zh
            ? `首条消息将把本对话摘要同步给外部 ${runtimeBadge} 助手。`
            : `A summary of this conversation will be shared with ${runtimeBadge} on your first message.`)
          : (zh
            ? `将与 ${sourceName} 的上下文带入 ${targetName} 继续，或开启空白对话。`
            : `Carry context from ${sourceName} to ${targetName}, or start a blank chat.`);

      const choice = await xopcHandoffDialog(this.getUIContext(), {
        title: zh ? `切换到 ${targetName}` : `Switch to ${targetName}`,
        message,
        cancelLabel: zh ? '取消' : 'Cancel',
        blankLabel: zh ? '空白新对话' : 'Blank chat',
        handoffLabel: zh ? '携上下文切换' : 'Carry context',
        allowHandoff: !busy,
      });
      if (choice === 'cancel') return;
      if (choice === 'handoff') {
        const carriedText = this.draft;
        const carriedAttachments = this.attachments.slice();
        const carriedRefs = this.refs.slice();
        const hasCarriedDraft = !!carriedText.trim() || carriedAttachments.length > 0 || carriedRefs.length > 0;
        const ok = await this.chat.handoff(agentId, this.onLocalChatCreated);
        if (ok) {
          this.rememberCurrentOrdinarySessionContext(agentId);
          if (hasCarriedDraft) {
            this.draft = carriedText;
            this.attachments = carriedAttachments;
            this.refs = carriedRefs;
            this.saveDraft();
          }
          xopcToast(this.getUIContext(), zh ? `已携上下文切换至 ${targetName}` : `Carried context to ${targetName}`);
        } else {
          xopcToast(this.getUIContext(), zh ? '携上下文切换失败' : 'Failed to carry context to agent');
        }
        return;
      }
    }

    if (this.chat.sending) return;
    const currentProjectId = this.context.summary?.work.project?.id || this.chat.projectId || null;
    this.rememberCurrentOrdinarySessionContext(agentId, currentProjectId);
    await this.chat.create(agentId, currentProjectId, undefined, this.onLocalChatCreated);
  }

  private async newConversation(agentId: string = this.options.agentId, projectId: string | null = this.chat.projectId || null, executionMode?: string): Promise<void> {
    if (this.automationSetup || this.chat.handoffSubmitting || this.chat.sending || this.restoringDraft) return;
    if (this.draft.trim() || this.attachments.length || this.refs.length) {
      const confirmed = await xopcConfirmDialog(this.getUIContext(), {
        message: $r('app.string.discard_changes'),
        destructive: true,
      });
      if (!confirmed) return;
    }
    this.voiceHeld = false; this.voiceDestination = 'send'; this.voice.cancel(); this.draft = ''; this.attachments = []; this.refs = [];
    this.editingTurnId = '';
    this.replyTo = undefined;
    this.sheetOpen = false; this.setPanel(false); this.chat.taskId = '';
    const resolvedAgent = this.assistantConversation ? 'main' : (agentId || this.chat.agentId || 'main');
    const resolvedProject = this.assistantConversation ? null : projectId;
    if (!this.assistantConversation) {
      this.rememberCurrentOrdinarySessionContext(resolvedAgent, resolvedProject);
    }
    await this.chat.create(resolvedAgent, resolvedProject, this.assistantConversation ? undefined : executionMode, this.onLocalChatCreated);
  }

  @Monitor('draftIntake.revision', 'chat.selectedId', 'restoringDraft', 'activePage')
  applyDraftHandoff(): void {
    if (!this.activePage || this.embedded || this.restoringDraft || !this.chat.selectedId
      || this.chat.selectedId !== this.requestedId) return;
    const profile = gatewaySession.currentProfile();
    const scope = JSON.stringify([profile?.gatewayId || '', profile?.deviceId || '', this.chat.selectedId]);
    if (this.draftScope !== scope) return;
    const submission = this.draftIntake.consume(this.chat.selectedId);
    if (!submission) return;
    this.showVoice = false;
    const nextCaret = submission.caretOffset !== undefined && Number.isFinite(submission.caretOffset)
      ? Math.max(0, Math.min(Math.trunc(submission.caretOffset), submission.text.length))
      : submission.text.length;
    this.draft = submission.text; this.refs = submission.refs; this.cursor = nextCaret;
    this.pendingCaretOffset = submission.caretOffset !== undefined ? nextCaret : -1;
    this.saveDraft();
    this.focusComposerOnMount = true;
    this.focusMountedComposer();
  }

  private async send(): Promise<void> {
    const queue = !this.editingTurnId && this.chat.connection !== 'connected' && this.chat.canQueue(this.draft);
    if (this.restoringDraft || this.pickingAttachment || (!queue && (this.chat.connection !== 'connected' || this.chat.cachedHistory))) return;
    // A local-first conversation becomes visible before its model catalog is loaded.
    // Do not create a doomed optimistic bubble during that short initialization window.
    if ((!queue && this.options.loading) || this.options.saving) return;
    if (!queue && !this.options.modelId) { this.chat.error = this.options.error || 'MODEL_UNAVAILABLE'; return; }
    const text = this.draft; const files = this.attachments; const refs = this.refs; const replyTo = this.replyTo; const id = this.chat.selectedId;
    if (this.editingTurnId) {
      const replaced = await this.chat.replaceLatest(this.editingTurnId, text, files, refs);
      if (replaced) { this.cancelEditing(); this.options.refreshPreparation(); }
      return;
    }
    const onEnqueued = (): void => {
      if (this.focusedStarterCard) this.completeFocusedStarterOnSend();
      this.activeIdeaSlotSession = undefined;
      if (this.draft === text) this.draft = '';
      this.pendingCaretOffset = -1;
      if (this.attachments === files) this.attachments = [];
      if (this.refs === refs) this.refs = [];
      if (this.replyTo === replyTo) this.replyTo = undefined;
      this.palette.close(); this.saveDraft(); this.setPanel(false);
      this.followAfterSend();
    };
    const sent = replyTo
      ? await this.chat.send(text, files, refs, onEnqueued, replyTo)
      : await this.chat.send(text, files, refs, onEnqueued);
    if (sent && this.visible && id === this.chat.selectedId) this.options.refreshPreparation();
  }
  private async restoreQueuedDraft(id: string): Promise<void> {
    const item = this.chat.failedQueued(id);
    const scope = this.draftScope;
    if (!item || !scope || this.restoringDraft || this.draft || this.refs.length || this.attachments.length || this.editingTurnId || this.replyTo) return;
    clearTimeout(this.draftTimer);
    this.draft = item.text;
    this.refs = item.refs.slice();
    this.attachments = item.attachments.slice();
    this.replyTo = item.replyTo;
    try {
      await this.drafts.save(scope, { text: this.draft, refs: this.refs, files: this.attachments, intakeReceipts: this.intakeReceipts, replyTo: this.replyTo });
      if (!this.disposed && this.draftScope === scope) await this.chat.removeRestored(id);
    } catch (_) { this.chat.error = 'DRAFT_SAVE_FAILED'; }
  }

  private async retryMessage(id: string): Promise<void> {
    if (await this.chat.retrySend(id)) { if (this.visible) this.options.refreshPreparation(); }
  }
  private addReference(item: XopcReferenceItem): void {
    if (item.kind === 'file') {
      try {
        validateAttachmentSize(item.size || 0, this.attachments);
        if (!item.relativePath || this.attachments.some((file: XopcChatAttachment): boolean => file.workspaceRelativePath === item.relativePath)) return;
        this.attachments = this.attachments.concat([{ type: item.mimeType?.startsWith('image/') ? 'image' : 'document',
          name: item.title, mimeType: item.mimeType || 'application/octet-stream', size: item.size || 0, data: '', workspaceRelativePath: item.relativePath }]);
      } catch (error) { this.composerNotice.show((error as Error).message); return; }
    } else {
      if (this.refs.length >= 5 || this.refs.some((ref: XopcContextRef): boolean => ref.kind === item.kind && ref.sourceId === item.id)) return;
      this.refs = this.refs.concat([{ kind: item.kind, sourceId: item.id, expectedVersion: item.version, title: item.title }]);
    }
    this.sheetOpen = false;
  }

  private async addAttachment(kind: string = 'document'): Promise<void> {
    if (this.pickingAttachment || this.restoringDraft || this.chat.sending) return;
    const id = this.chat.selectedId; const context = this.getUIContext().getHostContext();
    if (!id || !context) return;
    const generation = this.draftGeneration;
    const stillCurrent = (): boolean => this.visible && !this.disposed &&
      id === this.chat.selectedId && generation === this.draftGeneration;
    this.setPanel(false);
    this.composerNotice.clear();
    this.pickingAttachment = true;
    try {
      if (kind === 'photos') {
        await this.addGalleryPhotos(stillCurrent);
      } else {
        const file = kind === 'camera' ? await pickChatPhoto(context, this.attachments, true)
          : await pickChatAttachment(context, this.attachments);
        if (file && stillCurrent()) this.attachments = this.attachments.concat([file]);
      }
    } catch (error) { if (stillCurrent()) this.composerNotice.show((error as Error).message); }
    finally { this.pickingAttachment = false; }
  }

  private async addGalleryPhotos(stillCurrent: () => boolean): Promise<void> {
    const uris = await pickChatPhotoUris(MAX_ATTACHMENTS - this.attachments.length);
    let failure = '';
    for (const uri of uris) {
      if (!stillCurrent()) return;
      try {
        const file = await readChatAttachment(uri, this.attachments);
        if (!stillCurrent()) return;
        validateAttachmentSize(file.size, this.attachments);
        this.attachments = this.attachments.concat([file]);
      } catch (error) {
        failure = (error as Error).message;
      }
    }
    if (failure) {
      // Wait for the draft monitor to process the successfully imported attachments.
      setTimeout((): void => { if (stillCurrent() && !this.pickingAttachment) this.composerNotice.show(failure); }, 0);
    }
  }

  private async transcribe(): Promise<void> {
    const conversationId = this.chat.selectedId;
    const result = await this.voice.transcribe(appSettings.language.startsWith('zh') ? 'zh'
      : appSettings.language.startsWith('en') ? 'en' : '');
    if (result && this.visible && this.chat.selectedId === conversationId) {
      this.draft = this.draft ? this.draft + '\n' + result : result;
      this.focusComposerOnMount = true;
      this.showVoice = false;
    }
  }

  private async sendVoice(closeVoiceAfterSend: boolean = true): Promise<void> {
    const id = this.chat.selectedId;
    const sent = await this.voice.send(async (attachment: XopcChatAttachment): Promise<boolean> => {
      if (!this.visible || this.disposed || id !== this.chat.selectedId || this.chat.connection !== 'connected') return false;
      const context = this.getUIContext().getHostContext();
      let accepted = false;
      const replyTo = this.replyTo;
      this.chat.send('', [attachment], [], (): void => {
        accepted = true;
        if (this.replyTo === replyTo) {
          this.replyTo = undefined;
          this.saveDraft();
        }
        this.followAfterSend();
      }, replyTo);
      if (accepted && context) seedChatMediaCache(context, attachment, id).catch((_error: Error): void => {});
      return accepted;
    });
    if (sent && closeVoiceAfterSend && this.visible && id === this.chat.selectedId) this.showVoice = false;
  }

  private openReference(kind: string): void { this.referenceKind = kind; this.openSheet('references'); }

  private toggleVoice(): void {
    if (this.chat.sending || this.voice.busy || this.voice.state !== 'idle') return;
    this.voice.dismissError(); this.reader.dismissError();
    this.setPanel(false); this.palette.close(); this.editor.stopEditing();
    this.focusComposerOnMount = this.showVoice; this.showVoice = !this.showVoice;
  }

  private voiceTouchPoint(event: TouchEvent): TouchObject | undefined {
    return event.changedTouches.find((point: TouchObject): boolean =>
      !this.voiceHeld || point.id === this.voicePointerId);
  }

  private async beginVoiceHold(point: TouchObject): Promise<void> {
    if (this.voiceHeld || this.voiceFinishing || this.chat.sending || this.voice.busy || this.voice.state !== 'idle') return;
    const context = this.getUIContext().getHostContext();
    if (!context) return;
    this.voiceHeld = true; this.voiceDestination = 'send';
    xopcHaptic('light');
    this.voicePointerId = point.id;
    const generation = ++this.voiceHoldGeneration;
    this.voiceStartX = point.windowX; this.voiceStartY = point.windowY;
    this.generatedVideoOpen = false;
    await Promise.all([this.generatedMusic.pause(), this.reader.stop()]);
    if (generation !== this.voiceHoldGeneration || !this.voiceHeld || !this.visible || this.disposed) return;
    await this.voice.start(context as common.UIAbilityContext);
  }

  private updateVoiceDestination(point: TouchObject): void {
    if (!this.voiceHeld) return;
    const next = resolveVoiceRecordingDestination(point.windowX - this.voiceStartX,
      point.windowY - this.voiceStartY, this.voiceDestination);
    if (next !== this.voiceDestination) {
      this.voiceDestination = next;
    }
  }

  private async finishVoiceHold(forceCancel: boolean = false): Promise<void> {
    if (!this.voiceHeld) return;
    const destination: XopcVoiceRecordingDestination = forceCancel ? 'cancel' : this.voiceDestination;
    this.voiceHeld = false;
    ++this.voiceHoldGeneration;
    this.voiceRetryDestination = destination;
    this.voiceFinishing = true;
    try {
      if (destination === 'cancel' || this.voice.state === 'preparing') {
        await this.voice.cancel(); return;
      }
      if (this.voice.state === 'recording') await this.voice.stop();
      await this.deliverVoiceRecording();
    } finally { this.voiceFinishing = false; this.voiceDestination = 'send'; }
  }

  private async deliverVoiceRecording(): Promise<void> {
    if (this.voice.state !== 'ready' || this.voice.busy) return;
    if (this.voiceRetryDestination === 'text') await this.transcribe();
    else await this.sendVoice(false);
    // A tap is not a recoverable recording; return directly to hold-to-speak.
    if (this.voice.error === 'RECORDING_TOO_SHORT') await this.voice.cancel(true);
  }

  private handleVoiceTouch(event: TouchEvent): void {
    const point = this.voiceTouchPoint(event);
    if (event.type === TouchType.Down && point) { this.beginVoiceHold(point); return; }
    if (event.type === TouchType.Move && point) { this.updateVoiceDestination(point); return; }
    if (event.type === TouchType.Up && point) {
      this.updateVoiceDestination(point);
      this.finishVoiceHold(); return;
    }
    if (event.type === TouchType.Cancel) this.finishVoiceHold(true);
  }

  private voiceDuration(): string {
    return chatVoiceDurationText(this.voice.seconds);
  }

  private voiceHoldHint(): ResourceStr {
    return chatVoiceHoldHint(this.voiceFinishing, this.voiceHeld, this.voice.busy, this.voice.state, this.voiceDestination);
  }

  private focusMountedComposer(): void {
    if (!this.focusComposerOnMount) return;
    clearTimeout(this.composerFocusTimer);
    this.composerFocusTimer = setTimeout((): void => {
      if (this.visible && !this.disposed && !this.showVoice && !this.sheetOpen && !this.panelOpen) {
        if (!this.tryFocusComposerNow()) {
          this.composerFocusAttempts++;
          if (this.composerFocusAttempts < 4) this.focusMountedComposer();
          else { this.focusComposerOnMount = false; this.composerFocusAttempts = 0; }
        }
      }
    }, 50);
  }

  private tryFocusComposerNow(): boolean {
    if (!this.visible || this.disposed || this.showVoice || this.sheetOpen || this.panelOpen) return false;
    try {
      const pending = this.pendingCaretOffset;
      const targetOffset = pending >= 0
        ? capabilityDisplayOffset(this.draftPresentation, Math.max(0, Math.min(pending, this.draft.length)))
        : this.draftPresentation.text.length;
      this.getUIContext().getFocusController().requestFocus('chat-composer');
      this.editor.caretPosition(targetOffset);
      this.focusComposerOnMount = false;
      this.composerFocusAttempts = 0;
      if (pending >= 0 && this.composerFocused) this.pendingCaretOffset = -1;
      return true;
    } catch (_) {
      return false;
    }
  }

  private hasConnectionIssue(): boolean {
    return this.chat.connection === 'unauthorized' || this.chat.connection === 'client_update_required'
      || this.chat.connection === 'gateway_update_required' || this.chat.connection.startsWith('error:');
  }

  private contextMenuSummary(): ResourceStr {
    const project = this.context.summary?.work.project?.title || '';
    const environment = this.context.summary?.environment?.kind === 'managed_worktree' ? 'Worktree'
      : this.context.summary?.environment ? 'Local' : '';
    if (project && environment) return project + ' · ' + environment;
    if (project) return project;
    if (environment) return environment;
    return $r('app.string.chat_no_project');
  }

  @Builder
  voiceToggle() {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(this.showVoice ? $r('sys.symbol.keyboard') : $r('sys.symbol.mic')).fontSize(22)
        .fontColor([this.colors.light && !this.showVoice ? this.colors.secondary : this.colors.chat.action])
    }.id('chat-voice-toggle').width(COMPOSER_TOOL_SIZE).height(COMPOSER_TOOL_SIZE).padding(0)
      .backgroundColor(this.colors.light && !this.showVoice ? Color.Transparent : this.colors.input)
      .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
      .accessibilityText(this.showVoice ? $r('app.string.chat_switch_keyboard') : $r('app.string.record_voice'))
      .enabled(!this.chat.sending && !this.voice.busy && this.voice.state === 'idle')
      .onClick((): void => { this.toggleVoice(); })
  }

  @Builder
  composerAddAction() {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r('sys.symbol.plus'))
        .fontSize(22).fontColor([this.colors.light && !this.panelOpen ? this.colors.secondary : this.colors.foreground])
        .rotate({ angle: this.panelOpen ? 45 : 0 })
        .animation(this.layout.reduceMotion
          ? { duration: 0, curve: Curve.Linear }
          : { duration: XOPC_MOTION_MICRO_MS, curve: xopcComposerSpring() })
    }.id('chat-composer-actions').width(COMPOSER_ADD_ACTION_SIZE_VP).height(COMPOSER_ADD_ACTION_SIZE_VP).padding(0)
      .backgroundColor(Color.Transparent).accessibilityText(this.panelOpen ? $r('app.string.close') : $r('app.string.add_attachment'))
      .clickEffect(xopcClickEffect())
      .enabled(!!this.chat.selectedId && !this.pickingAttachment && !this.chat.sending && this.voice.state === 'idle' && !this.voice.busy)
      .onClick((): void => { this.setPanel(!this.panelOpen); })
  }

  @Builder
  nextTurnSuggestionButton() {
    Row() {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 8 }) {
          Text(this.nextTurnPrompt).layoutWeight(1).fontSize(15).fontColor(this.colors.foreground)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).textAlign(TextAlign.Start)
          Text('↗').fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
        }.width('100%').alignItems(VerticalAlign.Center)
      }.id('chat-next-turn-suggestion').constraintSize({ minHeight: 44, maxWidth: 640 }).width('92%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .backgroundColor(this.colors.assistantBubble).borderRadius(this.colors.corner(16))
        .enabled(!this.options.loading && !this.options.saving && !!this.options.modelId
          && this.chat.connection === 'connected' && !this.chat.sending)
        .accessibilityText($r('app.string.chat_send_suggestion', this.nextTurnPrompt))
        .onClick((): void => { void this.sendNextTurnSuggestion(); })
    }.width('100%').justifyContent(FlexAlign.Start).padding({ top: 4 })
  }

  @Builder
  composerRightActions() {
    Row({ space: 4 }) {
      if (!this.rootChat) {
        this.composerAddAction()
      } else if (!this.hasPayload || this.showVoice) {
        this.voiceToggle()
      }
      if (this.hasPayload) {
        XopcChatComposerSendButton({
          buttonId: 'chat-send',
          buttonEnabled: !!this.chat.selectedId && !this.chat.loading && !this.pickingAttachment
            && this.voice.state === 'idle' && !this.voice.busy && !this.options.saving
            && (this.chat.connection === 'connected' ? !this.chat.cachedHistory && !this.options.loading && !!this.options.modelId
              : !this.editingTurnId && this.chat.canQueue(this.draft)),
          onSend: (): void => { void this.send(); },
        })
      } else if (!this.assistantConversation && this.chat.runId && !this.prompt.prompt && !this.chat.activeSecretRequest && !this.showVoice) {
        XopcChatComposerStopButton({
          buttonId: 'chat-composer-stop',
          stopping: this.chat.stopping,
          onStop: (): void => { void this.chat.abort(); },
        })
      }
    }
  }

  @Builder
  composerLeadingAction() {
    if (this.rootChat) {
      this.composerAddAction()
    } else {
      this.voiceToggle()
    }
  }

  @Builder
  composerShellHeader() {
    if (this.editingTurnId) {
      Column() {
        Row({ space: 8 }) {
          Text($r('app.string.chat_editing_latest'))
            .fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          Button($r('app.string.cancel')).id('chat-edit-cancel').height(36)
            .padding({ left: 8, right: 8 })
            .backgroundColor(Color.Transparent).fontColor(this.colors.accent).fontSize(13)
            .responseRegion({ x: 0, y: -4, width: '100%', height: 44 })
            .onClick((): void => { this.cancelEditing(); })
        }.width('100%').padding({ left: 16, right: 8, top: 4, bottom: 2 }).alignItems(VerticalAlign.Center)
        Column().width('100%').height(0.5).backgroundColor(this.colors.border)
      }.id('chat-editing-banner').width('100%')
    }
    if (!this.editingTurnId && this.replyTo) {
      Column() {
        Row({ space: 10 }) {
          Row({ space: 10 }) {
            Column() {}
              .width(3)
              .height(34)
              .borderRadius(1.5)
              .backgroundColor(this.colors.accent)
              .accessibilityLevel('no')
            Column({ space: 2 }) {
              Text($r('app.string.chat_reply_to_author', this.replyAuthorLabel(this.replyTo.role, this.replyTo.authorName)))
                .id('chat-reply-bar-author')
                .fontSize(12)
                .fontWeight(FontWeight.Bold)
                .fontColor(this.colors.foreground)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(this.replyTo.preview || this.replyTo.mediaSummary || '')
                .id('chat-reply-bar-preview')
                .fontSize(12)
                .fontColor(this.colors.secondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)
          }
          .layoutWeight(1)
          .alignItems(VerticalAlign.Center)
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark'))
              .fontSize(13)
              .fontColor([this.colors.secondary])
          }
          .id('chat-reply-cancel')
          .width(28)
          .height(28)
          .padding(0)
          .backgroundColor(this.colors.panel)
          .responseRegion({ x: -8, y: -8, width: 44, height: 44 })
          .accessibilityText($r('app.string.chat_reply_dismiss'))
          .onClick((): void => { this.clearReplyTo(); })
        }
        .width('100%')
        .padding({ left: 14, right: 12, top: 10, bottom: 10 })
        .alignItems(VerticalAlign.Center)
        Column().width('100%').height(0.5).backgroundColor(this.colors.border)
      }
      .id('chat-reply-bar')
      .width('100%')
      .backgroundColor(this.colors.grouped)
      .transition(
        this.layout.reduceMotion
          ? TransitionEffect.OPACITY.animation({ duration: 0 })
          : TransitionEffect.OPACITY
            .combine(TransitionEffect.translate({ y: 6 }))
            .animation({
              duration: xopcMotionDuration(XOPC_MOTION_MICRO_MS, this.layout.reduceMotion),
              curve: xopcStandardCurve(),
            }),
      )
    }
    if (this.attachments.length) {
      XopcChatDraftAttachmentStrip({
        attachments: this.attachments,
        conversationId: this.chat.selectedId,
        disabled: this.chat.sending,
        idPrefix: 'chat-composer',
        onRemove: (index: number): void => {
          this.attachments = this.attachments.filter((_file: XopcChatAttachment, i: number): boolean => i !== index);
        },
      })
    }
  }

  @Builder
  composerInputSlot() {
    if (this.showVoice || this.voice.state !== 'idle') {
      Column() {
        if (this.voice.state === 'ready' && !this.voiceHeld && !this.voiceFinishing && !this.voice.busy) {
          Row({ space: 8 }) {
            Button($r('app.string.cancel')).id('chat-voice-cancel').height(44).layoutWeight(1)
              .backgroundColor(Color.Transparent).fontColor(this.colors.secondary)
              .onClick((): void => { this.voice.cancel(); })
            Button($r('app.string.retry')).id('chat-voice-retry').height(44).layoutWeight(1)
              .backgroundColor(this.colors.accentSoft).fontColor(this.colors.accent)
              .enabled(!this.chat.sending && !this.chat.loading && !this.chat.cachedHistory && this.chat.connection === 'connected')
              .onClick((): void => { this.deliverVoiceRecording(); })
          }.width('100%')
        } else {
          Button({ type: ButtonType.Normal, stateEffect: false }) {
            Text(this.voiceHoldHint()).fontSize(15).fontWeight(FontWeight.Medium)
              .fontColor(this.voiceDestination === 'cancel' ? this.colors.danger : this.colors.foreground)
          }.id('chat-voice-record').width('100%').height(44).padding(0).borderRadius(this.colors.corner(14))
            .backgroundColor(this.voiceHeld ? this.colors.grouped : Color.Transparent)
            .enabled(this.voiceHeld || (!this.voiceFinishing && !this.voice.busy && !this.chat.sending))
            .accessibilityText($r('app.string.voice_hold_to_speak'))
            .onTouch((event: TouchEvent): void => { this.handleVoiceTouch(event); })
        }
      }.id('chat-voice-pad').width('100%')
    } else {
      // Keep one editor node across compact/expanded states so the IME and caret survive the first keystroke.
      TextArea({ text: this.draftPresentation.text, placeholder: this.assistantConversation && !this.replyTo
        ? $r('app.string.chat_ask_assistant', this.assistant?.displayName ?? '')
        : (this.replyTo ? $r('app.string.chat_reply_placeholder') : $r('app.string.message_hint')),
        controller: this.editor })
        .id('chat-composer').width('100%').constraintSize({ minHeight: COMPOSER_INPUT_MIN, maxHeight: this.expandedComposer ? COMPOSER_INPUT_MAX : COMPOSER_INPUT_MIN })
        .padding({ left: 4, right: 4, top: this.expandedComposer ? 5 : 10, bottom: this.expandedComposer ? 5 : 10 }).lineHeight(20)
        .enabled(!this.restoringDraft).backgroundColor(Color.Transparent)
        .enableKeyboardOnFocus(true)
        .fontSize(16).fontColor(this.colors.foreground)
        .placeholderColor(this.colors.light && !this.panelOpen ? this.colors.tertiary : this.colors.chat.secondary)
        .onAppear((): void => { this.focusMountedComposer(); })
        .onEditChange((editing: boolean): void => {
          this.composerFocused = editing;
          if (editing) {
            this.setPanel(false);
            if (this.pendingCaretOffset >= 0) {
              const target = capabilityDisplayOffset(
                this.draftPresentation,
                Math.max(0, Math.min(this.pendingCaretOffset, this.draft.length)),
              );
              this.pendingCaretOffset = -1;
              this.editor.caretPosition(target);
            }
          } else {
            this.draftComposing = false;
          }
        })
        .onWillChange((change: EditableTextChangeValue): boolean => {
          this.draftChange = change.options;
          return true;
        })
        .onChange((value: string, preview?: PreviewText): void => {
          const change = this.draftChange; this.draftChange = undefined;
          this.draftComposing = !!preview?.value;
          const presentation = this.draftPresentation;
          const range = change?.oldContent === presentation.text ? change?.rangeBefore : undefined;
          this.draft = editCapabilityText(this.draft, presentation, value, range?.start, range?.end);
          this.cursor = capabilityWireOffset(this.draftPresentation, change?.rangeAfter.end ?? value.length);
          this.palette.update(this.draft, this.cursor, this.chat.selectedId, appSettings.effectiveLanguage());
        })
        .onTextSelectionChange((start: number, end: number): void => {
          this.cursor = capabilityWireOffset(this.draftPresentation, end);
          if (start === end) this.palette.update(this.draft, this.cursor, this.chat.selectedId, appSettings.effectiveLanguage()); else this.palette.close();
        })
    }
  }

  @Builder
  skeleton() {
    XopcAnimatedChatSkeleton({ topClearance: this.overlayHeaderHeight })
  }

  private openMessageMenu(row: XopcChatRow, fromLongPress: boolean, useTapPoint: boolean = true): void {
    const canOpen = row.role === 'user'
      ? (!!row.text || isQuotableChatRow(row))
      : ((!row.live || !!this.chat.runId) && this.selectingMessageId !== row.id && this.assistantMenuActions(row).length > 0);
    if (!canOpen) return;
    if (this.swipeRowId || this.messageScrollFromUser || this.voiceHeld) return;
    const now = Date.now();
    if (!fromLongPress) {
      if (this.inlineSelectingRowId === row.id) return;
      if (now - this.lastComposerDismissedAt < 250 || now - this.lastBubbleChildHandledAt < 250) return;
    }
    if (this.inlineMoreMenuRowId === row.id) return;
    if (this.composerFocused || this.panelOpen) {
      this.lastComposerDismissedAt = now;
      this.dismissComposer();
      if (!fromLongPress) return;
    }
    this.measureMessageMenuAnchor(row, useTapPoint);
    this.beginMessageMenu();
    if (fromLongPress) {
      xopcHaptic('light');
    }
    this.inlineMoreMenuRowId = row.id;
  }

  private recordMessageMenuTouch(rowId: string, event: TouchEvent): void {
    const touch = event.touches[0];
    if (!touch) return;
    if (event.type === TouchType.Down) {
      this.assistantMenuTouch = { rowId, x: touch.windowX, y: touch.windowY };
      this.messageMenuTouchAt = Date.now();
    } else if (event.type === TouchType.Move && this.assistantMenuTouch.rowId === rowId) {
      const dx = touch.windowX - this.assistantMenuTouch.x;
      const dy = touch.windowY - this.assistantMenuTouch.y;
      if (Math.hypot(dx, dy) > CHAT_MESSAGE_TAP_SLOP_VP) {
        this.assistantMenuTouch = { rowId: '', x: 0, y: 0 };
        this.messageMenuTouchAt = 0;
      }
    }
  }

  private estimatedMenuHeight(row: XopcChatRow): number {
    if (row.role === 'user') {
      const hasQuick = this.userPopoverQuickActions(row).length > 0;
      const listCount = row.text ? 1 : 0;
      return (hasQuick ? 62 : 0) + listCount * 42 + 12;
    }
    const quickCount = this.assistantPopoverQuickActions(row).length;
    const listCount = this.assistantPopoverListActions(row).length;
    return (quickCount > 0 ? 62 : 0) + listCount * 42 + 12;
  }

  private measureMessageMenuAnchor(row: XopcChatRow, useTapPoint: boolean = true): void {
    const ui = this.getUIContext();
    const components = ui.getComponentUtils();
    const root = components.getRectangleById('chat-workspace-root');
    const rootX = ui.px2vp(root.windowOffset.x);
    const rootY = ui.px2vp(root.windowOffset.y);
    const containerW: number = root.size.width > 0 ? ui.px2vp(root.size.width) : 360;
    const containerH: number = root.size.height > 0 ? ui.px2vp(root.size.height) : 780;
    this.messageMenuContainerWidth = containerW > 0 ? containerW : 360;
    this.messageMenuContainerHeight = containerH > 0 ? containerH : 780;

    const viewport = components.getRectangleById('chat-message-viewport');
    const composer = components.getRectangleById('chat-bottom-region');
    this.messageMenuViewportTop = viewport.size.height > 0
      ? ui.px2vp(viewport.windowOffset.y) - rootY + this.overlayHeaderHeight
      : this.overlayHeaderHeight;
    this.messageMenuViewportBottom = composer.size.height > 0
      ? ui.px2vp(composer.windowOffset.y) - rootY
      : Math.max(this.messageMenuViewportTop + 120, this.messageMenuContainerHeight - this.bottomRegionHeight);

    const bubbleId = row.role === 'user' ? ('chat-user-bubble-' + row.id) : ('chat-assistant-card-' + row.id);
    const bubble = components.getRectangleById(bubbleId);
    if (bubble.size.width > 0 && bubble.size.height > 0) {
      const left = ui.px2vp(bubble.windowOffset.x) - rootX;
      const top = ui.px2vp(bubble.windowOffset.y) - rootY;
      this.messageMenuAnchor = {
        left,
        top,
        right: left + ui.px2vp(bubble.size.width),
        bottom: top + ui.px2vp(bubble.size.height),
      };
    } else {
      this.messageMenuAnchor = { left: 0, top: 0, right: 0, bottom: 0 };
    }

    const now = Date.now();
    if (useTapPoint
      && this.assistantMenuTouch.rowId === row.id
      && now - this.messageMenuTouchAt < 1200
      && (this.assistantMenuTouch.x > 0 || this.assistantMenuTouch.y > 0)) {
      this.messageMenuTapPoint = {
        x: this.assistantMenuTouch.x - rootX,
        y: this.assistantMenuTouch.y - rootY,
      };
    } else {
      this.messageMenuTapPoint = undefined;
    }
    this.assistantMenuTouch = { rowId: '', x: 0, y: 0 };
    this.messageMenuTouchAt = 0;
  }

  private userPopoverQuickActions(row: XopcChatRow): XopcChatMessageMenuAction[] {
    const actions: XopcChatMessageMenuAction[] = [];
    if (row.text) {
      actions.push({ id: 'copy', label: $r('app.string.chat_copy'), symbol: $r('sys.symbol.doc_plaintext'), enabled: true });
    }
    if (isQuotableChatRow(row)) {
      actions.push({ id: 'reply', label: $r('app.string.chat_reply'), symbol: $r('sys.symbol.arrowshape_turn_up_left'), enabled: true });
    }
    if (row.text) {
      actions.push({
        id: 'edit',
        label: !this.chat.runId && this.isLatestUser(row) && row.turnId
          ? $r('app.string.chat_edit_latest') : $r('app.string.chat_reuse'),
        symbol: $r('sys.symbol.square_and_pencil'),
        enabled: true,
      });
    }
    return actions;
  }

  private assistantPopoverQuickActions(row: XopcChatRow): XopcChatMessageMenuAction[] {
    const all = this.assistantMenuActions(row);
    const quickIds = this.chat.runId && row.live
      ? ['copy', 'select']
      : ['copy', 'read', 'reply', 'side-chat'];
    const result: XopcChatMessageMenuAction[] = [];
    for (let i = 0; i < quickIds.length; i++) {
      const found = all.find((item: XopcChatMessageMenuAction): boolean => item.id === quickIds[i]);
      if (found) result.push(found);
    }
    return result;
  }

  private assistantPopoverListActions(row: XopcChatRow): XopcChatMessageMenuAction[] {
    const all = this.assistantMenuActions(row);
    const quickIds = this.chat.runId && row.live
      ? ['copy', 'select']
      : ['copy', 'read', 'reply', 'side-chat'];
    return all.filter((item: XopcChatMessageMenuAction): boolean => !quickIds.includes(item.id));
  }

  @Builder
  private messagePopoverQuickButton(action: XopcChatMessageMenuAction, active: boolean, onSelect: () => void) {
    Column({ space: 4 }) {
      SymbolGlyph(action.symbol)
        .fontSize(17)
        .fontColor([active ? this.colors.chat.action : this.colors.foreground])
      Text(action.label)
        .fontSize(11)
        .fontWeight(FontWeight.Medium)
        .fontColor(active ? this.colors.chat.action : this.colors.foreground)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
      .id('chat-popover-quick-' + action.id)
      .layoutWeight(1)
      .padding({ top: 8, bottom: 7, left: 4, right: 4 })
      .borderRadius(this.colors.corner(10))
      .backgroundColor(active ? this.colors.accentSoft : Color.Transparent)
      .opacity(action.enabled ? 1 : 0.4)
      .enabled(action.enabled)
      .alignItems(HorizontalAlign.Center)
      .onClick(onSelect)
  }

  @Builder
  private messagePopoverListItem(action: XopcChatMessageMenuAction, destructive: boolean, idPrefix: string, onSelect: () => void) {
    Row({ space: 12 }) {
      Text(action.label)
        .fontSize(14)
        .fontColor(destructive ? this.colors.danger : this.colors.foreground)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      SymbolGlyph(action.symbol)
        .fontSize(16)
        .fontColor([destructive ? this.colors.danger : this.colors.secondary])
    }
      .id(idPrefix + action.id)
      .width('100%')
      .constraintSize({ minHeight: 42 })
      .padding({ left: 14, right: 14, top: 9, bottom: 9 })
      .alignItems(VerticalAlign.Center)
      .opacity(action.enabled ? 1 : 0.4)
      .enabled(action.enabled)
      .onClick(onSelect)
  }

  @Builder
  userMessageMenu(row: XopcChatRow) {
    Column() {
      Row({ space: 2 }) {
        ForEach(this.userPopoverQuickActions(row), (action: XopcChatMessageMenuAction) => {
          this.messagePopoverQuickButton(action, false, (): void => {
            this.pendingUserMenuAction = action.id;
            this.inlineMoreMenuRowId = '';
            this.finishUserMenu(row);
          })
        }, (action: XopcChatMessageMenuAction): string => action.id)
      }
        .width('100%')
        .padding({ left: 6, right: 6, top: 6, bottom: 6 })
      if (row.text) {
        Column().width('calc(100% - 20vp)').height(0.5).backgroundColor(this.colors.border).opacity(0.6)
        this.messagePopoverListItem(
          { id: 'select', label: $r('app.string.chat_select_text'), symbol: $r('sys.symbol.doc_text'), enabled: true },
          false,
          'chat-user-menu-',
          (): void => {
            this.pendingUserMenuAction = 'select';
            this.inlineMoreMenuRowId = '';
            this.finishUserMenu(row);
          },
        )
      }
    }
      .id('chat-user-menu')
      .width('100%')
      .padding({ bottom: 4 })
  }

  private openTextSelection(text: string, messageId: string, allowSideChat: boolean): void {
    if (!text.trim()) return;
    this.dismissComposer();
    this.textSelectionSource = text;
    this.textSelectionMessageId = messageId;
    this.textSelectionCanSideChat = allowSideChat && this.canOpenSideChat;
    this.textSelectionOpen = true;
  }

  private beginMessageMenu(): void {
    this.pauseAutomaticScroll();
    this.resetSwipeReplyImmediate();
    this.selectingMessageId = '';
    this.pendingUserMenuAction = '';
    this.pendingAssistantMenuAction = '';
  }

  private finishUserMenu(row: XopcChatRow): void {
    const action = this.pendingUserMenuAction;
    this.pendingUserMenuAction = '';
    if (action === 'select') {
      this.openTextSelection(capabilityText(row.text, this.skillLabels).text || row.text, row.id, false);
      return;
    }
    if (action) void this.messageAction(action, row);
  }

  private finishAssistantMenu(row: XopcChatRow): void {
    const action = this.pendingAssistantMenuAction;
    this.pendingAssistantMenuAction = '';
    if (action === 'stop') {
      void this.chat.abort();
    }
    else if (action === 'reply') {
      this.beginReplyToRow(row, true);
    }
    else if (action === 'select') {
      this.openTextSelection(chatAnswerText(row), row.id, !row.live);
    }
    else if (action === 'side-chat') {
      const content = chatAnswerText(row);
      void this.launchNewSideChat(content ? [{ id: 'msg-' + row.id, type: 'message', messageId: row.id, role: row.role, content }] : undefined);
    }
    else if (action === 'detail') this.openMessageDetail(row);
    else if (action === 'memory-refs' && row.turnId) this.openMemoryReferences(row.turnId);
    else if (action === 'share') void shareSelectedChatText(this.getUIContext(), chatAnswerText(row));
    else if (action) void this.messageAction(action, row);
  }

  private usesDirectInlineSelection(row: XopcChatRow): boolean {
    if (row.role !== 'assistant' || row.live) return false;
    const isPreview = chatMessagePreviewEligible(row.id, this.latestMessageId, this.preferences.collapseLongMessages)
      && chatMessageNeedsPreview(row);
    if (isPreview) return false;
    return !!chatAnswerText(row).trim();
  }

  private isRowSpeakingActive(row: XopcChatRow): boolean {
    return this.reader.sourceId === row.id
      && (this.reader.state === 'playing' || this.reader.state === 'paused' || this.reader.state === 'loading');
  }

  private showsAssistantStatusStrip(row: XopcChatRow): boolean {
    if (row.role !== 'assistant' || row.live) return false;
    const isPreview = chatMessagePreviewEligible(row.id, this.latestMessageId, this.preferences.collapseLongMessages)
      && chatMessageNeedsPreview(row);
    if (isPreview) return false;
    return (this.inlineSelectingRowId === row.id && this.inlineSelectedCount > 0)
      || this.isRowSpeakingActive(row);
  }

  private triggerQuickCopy(row: XopcChatRow): void {
    const answer = chatAnswerText(row);
    if (!answer) return;
    void copyChatMessage(answer).then((): void => {
      this.copiedMessageId = row.id;
      if (this.copiedMessageTimer !== -1) clearTimeout(this.copiedMessageTimer);
      this.copiedMessageTimer = setTimeout((): void => {
        this.copiedMessageId = '';
        this.copiedMessageTimer = -1;
      }, 1500);
      xopcToast(this.getUIContext(), $r('app.string.chat_copied'));
    });
  }

  private handleInlineSelectionChange(rowId: string, segmentId: string, selectedText: string): void {
    if (selectedText.length > 0) {
      this.inlineSelectingRowId = rowId;
      this.inlineSelectingSegmentId = segmentId;
      this.inlineSelectedCount = selectedText.length;
      this.pauseAutomaticScroll();
    } else if (this.inlineSelectingRowId === rowId && this.inlineSelectingSegmentId === segmentId) {
      this.lastBubbleChildHandledAt = Date.now();
      this.inlineSelectingRowId = '';
      this.inlineSelectingSegmentId = '';
      this.inlineSelectedCount = 0;
    }
  }

  @Builder
  private assistantStatusStrip(row: XopcChatRow) {
    if (this.inlineSelectingRowId === row.id && this.inlineSelectedCount > 0) {
      Row({ space: 6 }) {
        Text(appSettings.effectiveLanguage().startsWith('zh')
          ? ('已选 ' + this.inlineSelectedCount.toString() + ' 字')
          : (this.inlineSelectedCount.toString() + ' selected'))
          .fontSize(12)
          .fontColor(this.colors.secondary)
      }
        .id('chat-inline-selection-toolbar-' + row.id)
        .height(28)
        .padding({ left: 4, top: 2 })
        .alignItems(VerticalAlign.Center)
    } else if (this.isRowSpeakingActive(row)) {
      Row({ space: 6 }) {
        SymbolGlyph(this.reader.state === 'playing' ? $r('sys.symbol.speaker_wave_2') : $r('sys.symbol.pause'))
          .fontSize(13)
          .fontColor([this.colors.chat.action])
        Text(this.reader.state === 'loading'
          ? (appSettings.effectiveLanguage().startsWith('zh') ? '准备朗读…' : 'Loading audio…')
          : this.reader.state === 'playing'
            ? (appSettings.effectiveLanguage().startsWith('zh') ? '正在朗读' : 'Reading aloud')
            : (appSettings.effectiveLanguage().startsWith('zh') ? '已暂停' : 'Paused'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.chat.action)
        if (this.reader.state !== 'loading') {
          Text(this.reader.state === 'playing' ? $r('app.string.pause') : $r('app.string.resume'))
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.onAccent)
            .backgroundColor(this.colors.chat.action)
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .borderRadius(99)
        }
      }
        .id('chat-speaking-pill-' + row.id)
        .padding({ left: 10, right: 10, top: 4, bottom: 4 })
        .margin({ left: 4, top: 4 })
        .borderRadius(99)
        .backgroundColor(this.colors.accentSoft)
        .alignItems(VerticalAlign.Center)
        .enabled(this.reader.state !== 'loading')
        .onClick((): void => { void this.messageAction('read', row); })
    }
  }

  @Builder
  assistantMessageMenu(row: XopcChatRow) {
    Column() {
      if (this.assistantPopoverQuickActions(row).length > 0) {
        Row({ space: 2 }) {
          ForEach(this.assistantPopoverQuickActions(row), (action: XopcChatMessageMenuAction) => {
            this.messagePopoverQuickButton(
              action,
              action.id === 'read' && this.isRowSpeakingActive(row),
              (): void => {
                this.pendingAssistantMenuAction = action.id;
                this.inlineMoreMenuRowId = '';
                this.finishAssistantMenu(row);
              },
            )
          }, (action: XopcChatMessageMenuAction): string => action.id)
        }
          .width('100%')
          .padding({ left: 6, right: 6, top: 6, bottom: 6 })
      }
      if (this.assistantPopoverQuickActions(row).length > 0 && this.assistantPopoverListActions(row).length > 0) {
        Column().width('calc(100% - 20vp)').height(0.5).backgroundColor(this.colors.border).opacity(0.6)
      }
      ForEach(this.assistantPopoverListActions(row), (action: XopcChatMessageMenuAction) => {
        this.messagePopoverListItem(
          action,
          action.id === 'stop',
          'chat-assistant-menu-',
          (): void => {
            this.pendingAssistantMenuAction = action.id;
            this.inlineMoreMenuRowId = '';
            this.finishAssistantMenu(row);
          },
        )
      }, (action: XopcChatMessageMenuAction): string => action.id)
    }
      .id('chat-assistant-menu')
      .width('100%')
      .padding({ bottom: 4 })
  }

  @Builder
  private activeMessageMenuContent() {
    if (this.activeMenuRow) {
      if (this.activeMenuRow.role === 'user') {
        this.userMessageMenu(this.activeMenuRow)
      } else {
        this.assistantMessageMenu(this.activeMenuRow)
      }
    }
  }

  private playGeneratedMedia(card: XopcGeneratedMediaCard, openPlayer: boolean = false): void {
    const id = card.item.id;
    const context = this.getUIContext().getHostContext();
    if (!context) return;
    this.pauseAutomaticScroll();
    void this.reader.stop();
    void assistantAudioAutoplay.interrupt();
    if (card.kind === 'music') {
      const track: XopcMusicTrack = {
        id, conversationId: this.chat.selectedId,
        title: card.item.title || card.item.summary || (this.generatedMediaChinese ? '音乐' : 'Music'),
        sourceTitle: this.assistantConversation ? this.assistant?.displayName ?? 'Ada' : this.chat.title,
        lyrics: card.item.lyrics, durationMs: card.item.durationMs, versionNumber: card.item.versionNumber
      };
      if (openPlayer) {
        this.dismissComposer();
        this.generatedMusic.openPreview(track);
      } else {
        this.generatedVideoOpen = false;
        void this.generatedMusic.play(track);
      }
    } else {
      this.dismissComposer();
      const scope = this.generatedPlaybackScope;
      void this.generatedMusic.pause().then((): void => {
        if (this.visible && this.layout.foreground && scope === this.generatedPlaybackScope) {
          this.generatedVideo = card;
          this.generatedVideoOpen = true;
        }
      });
    }
  }

  @Monitor('generatedMusic.track', 'generatedMusic.player.state', 'chat.selectedId', 'activePage',
    'bottomRegionHeight', 'overlayHeaderHeight')
  updateMusicPin(): void {
    const track = this.generatedMusic.track;
    if (!track || !this.activePage || track.conversationId !== this.chat.selectedId
      || this.generatedMusic.player.state !== 'playing') {
      this.pinPlayingMusic = false;
      return;
    }
    const components = this.getUIContext().getComponentUtils();
    const viewport = components.getRectangleById('chat-message-viewport');
    if (!viewport.size.height) return;
    const card = components.getRectangleById('generated-music-open-' + track.id);
    const composer = components.getRectangleById('chat-bottom-region');
    const top = viewport.windowOffset.y + this.getUIContext().vp2px(this.overlayHeaderHeight);
    const bottom = composer.size.height ? composer.windowOffset.y : viewport.windowOffset.y + viewport.size.height;
    this.pinPlayingMusic = !card.size.height || card.windowOffset.y + card.size.height <= top || card.windowOffset.y >= bottom;
  }

  @Builder
  generatedVideoDrawer() {
    if (this.generatedVideo) {
      XopcGeneratedVideoDrawer({ card: this.generatedVideo, conversationId: this.chat.selectedId,
        zh: this.generatedMediaChinese, onClose: (): void => { this.generatedVideoOpen = false; } })
    }
  }

  @Builder
  generatedMediaRows($$: XopcGeneratedMediaReply) {
    if (this.generatedMediaGroups.has($$.replyId)) {
      Column({ space: 12 }) {
        Repeat<XopcGeneratedMediaCard>(this.generatedMediaGroups.get($$.replyId) ?? []).each((entry: RepeatItem<XopcGeneratedMediaCard>) => {
          Row() {
            Column() {
              XopcGeneratedMediaRow({ card: entry.item, zh: this.generatedMediaChinese, submitting: this.generatedMedia.submitting,
                confirmationFailed: entry.item.draft && this.generatedMedia.failedDraftId === entry.item.item.id,
                animateActivity: this.activePage && this.layout.foreground && !this.layout.reduceMotion,
                conversationId: this.chat.selectedId, music: this.generatedMusic,
                onPlay: (): void => { this.playGeneratedMedia(entry.item); },
                onOpen: (): void => { this.playGeneratedMedia(entry.item, true); },
                onMusicAreaChange: (): void => { this.updateMusicPin(); },
                onConfirm: (): void => { void this.generatedMedia.confirm(entry.item); } })
            }.width(CHAT_MESSAGE_MAX_WIDTH)
              .alignItems(HorizontalAlign.Start)
          }.width('100%').justifyContent(FlexAlign.Start)
        }).key((card: XopcGeneratedMediaCard): string =>
          card.kind + ':' + card.item.id + ':' + (card.item.state ?? 'draft'))
      }.width('100%').padding({ top: 6 })
    }
  }

  @Builder
  handoffIncomingBanner() {
    if (!this.assistantConversation && this.chat.handoffFrom) {
      XopcChatHandoffIncomingBanner({
        handoffFrom: this.chat.handoffFrom,
        agentLabel: this.resolveAgentDisplayLabel(this.chat.handoffFrom.agentId, this.chat.handoffFrom.agentName),
        showPreview: !this.chat.rows.length,
        onOpenSource: (sourceId: string): void => { this.openLinkedConversation(sourceId); },
      })
    }
  }

  @Builder
  handoffOutgoingBanner() {
    if (!this.assistantConversation && this.chat.handoffs.length > 0) {
      XopcChatHandoffOutgoingBanner({
        latestHandoff: this.chat.handoffs[this.chat.handoffs.length - 1],
        targetAgentLabel: this.resolveAgentDisplayLabel(
          this.chat.handoffs[this.chat.handoffs.length - 1].targetAgentId,
          this.chat.handoffs[this.chat.handoffs.length - 1].targetAgentName,
        ),
        onOpenSession: (conversationId: string): void => { this.openLinkedConversation(conversationId); },
      })
    }
  }

  @Builder
  private messageHighlightOverlay(rowId: string, radius: number) {
    if (this.highlightedMessageId === rowId) {
      Column() {}
        .width('100%')
        .height('100%')
        .borderRadius(this.colors.corner(radius))
        .backgroundColor(this.colors.accentSoft)
        .opacity(this.highlightPulseOn ? 0.55 : 0)
        .hitTestBehavior(HitTestMode.None)
        .accessibilityLevel('no')
    }
  }

  @Builder
  conversation() {
    Stack({ alignContent: Alignment.Bottom }) {
    Column() {
    if (this.chat.loading && !this.chat.rows.length && !this.generatedMediaGroups.size) { this.skeleton() }
    else if (!this.chat.loading && !this.chat.rows.length && !this.chat.liveRow && !this.chat.runId && !this.generatedMediaGroups.size && !this.chat.answeredSecretRequests.length && this.automationSetup) {
      Column({ space: 8 }) {
        Text($r('app.string.automation_setup_heading')).fontSize(22).fontWeight(FontWeight.Bold)
          .fontColor(this.colors.foreground).textAlign(TextAlign.Center)
        Text($r('app.string.automation_setup_hint')).fontSize(14).lineHeight(21)
          .fontColor(this.colors.secondary).textAlign(TextAlign.Center)
      }.width('100%').layoutWeight(1).justifyContent(FlexAlign.Center)
        .padding({ left: 28, right: 28, bottom: this.bottomRegionHeight })
    } else if (!this.chat.loading && !this.chat.rows.length && !this.chat.liveRow && !this.chat.runId && !this.generatedMediaGroups.size && !this.chat.answeredSecretRequests.length) {
      Column() {
        if (!this.assistantConversation && this.chat.handoffFrom) {
          Column() {
            this.handoffIncomingBanner()
          }.width('100%').padding({ left: 20, right: 20, top: this.overlayHeaderHeight + 8 })
        }
        XopcChatWelcome({ activePage: this.activePage, showAssistantAvatar: this.embedded || !!this.taskId, standaloneDraft: this.isStandaloneDraft(), projectName: this.scopedProjectName, scope: this.context.summary, language: appSettings.effectiveLanguage(),
          contextPending: this.context.loading || this.options.loading,
          assistant: this.assistantConversation, assistantName: this.assistant?.displayName ?? 'Ada',
          assistantAgentId: this.assistant?.agentId ?? '', assistantAppearance: this.assistant?.appearance ?? 'loopi',
          showQuickSetup: !this.assistantConversation && !this.embedded && !this.taskId && !this.automationSetup,
          agentId: this.currentChatAgent()?.id ?? (this.options.agentId || this.chat.agentId || 'main'),
          agentName: this.currentChatAgentName(),
          agentAppearance: this.currentChatAgentAppearance(),
          agentAvatar: this.currentChatAgent()?.avatar ?? '',
          modelLabel: this.currentChatModelSubtitle(),
          projectLabel: this.context.summary?.work.project?.title || this.scopedProjectName || '',
          proactiveEnabled: this.proactiveStarterEligible,
          starterGreeting: this.starterGreeting,
          starterCards: this.starterCards,
          composerActive: this.starterComposerActive,
          onExpandStarters: (): void => { this.expandStarterDeck(); },
          onSelectAgent: (): void => { this.dismissComposer(); this.openSheet('agent'); },
          onSelectModel: (): void => { this.dismissComposer(); this.openSheet('model'); },
          onSelectProject: (): void => { this.dismissComposer(); this.openSheet('project'); },
          onDismissComposer: (): void => { this.dismissComposer(); },
          onChoose: (text: string): void => { void this.fillProductDraft(text); }
        }).layoutWeight(1).width('100%').padding({
          top: (!this.assistantConversation && this.chat.handoffFrom) ? 0 : this.overlayHeaderHeight,
          bottom: this.bottomRegionHeight,
        })
      }.layoutWeight(1).width('100%')
    } else {
    Stack({ alignContent: Alignment.Bottom }) {
    List({ space: 16, initialIndex: this.initialListIndex(), scroller: this.messagesScroller }) {
      if (!this.assistantConversation && this.chat.handoffFrom) {
        ListItem() {
          this.handoffIncomingBanner()
        }
      }
      if (this.chat.hasOlder) {
        ListItem() {
          Row() {
            if (this.olderFailed && !this.loadingOlder) {
              Button($r('app.string.refresh'))
                .height(44).backgroundColor(Color.Transparent).fontColor(this.colors.secondary)
                .onClick((): void => { this.loadOlder(); })
            } else {
              LoadingProgress().width(20).height(20).color(this.colors.secondary)
            }
          }.width('100%').height(44).justifyContent(FlexAlign.Center)
        }
      }
      Repeat<XopcChatRow>(this.presentationRows).each((item: RepeatItem<XopcChatRow>) => {
        ListItem() {
          Column() {
          this.messageTimeSeparator(chatTimeSeparatorLabel(this.presentationRows, item.index,
            this.timestampNowMs, appSettings.effectiveLanguage()), item.item.id, item.index === 0)
          Stack({ alignContent: Alignment.End }) {
          if (this.swipeRowId === item.item.id) {
            Column() {
              Row() {
                SymbolGlyph($r('sys.symbol.arrowshape_turn_up_left_fill'))
                  .fontSize(16)
                  .fontColor([this.swipeArmed ? this.colors.onAccent : this.colors.secondary])
                  .accessibilityLevel('no')
              }
              .width(34)
              .height(34)
              .borderRadius(17)
              .justifyContent(FlexAlign.Center)
              .alignItems(VerticalAlign.Center)
              .backgroundColor(this.swipeArmed ? this.colors.accent : this.colors.panel)
              .scale({ x: this.swipeBadgeScale, y: this.swipeBadgeScale })
            }
            .id('chat-swipe-reply-badge-' + item.item.id)
            .margin({ right: 6 })
            .translate({ x: (1 - this.swipeBadgeOpacity) * 10, y: this.swipeBadgeOffsetY })
            .opacity(this.swipeBadgeOpacity)
            .hitTestBehavior(HitTestMode.None)
            .accessibilityLevel('no')
          }
          Column() {
          if (item.item.role === 'user') {
            Column({ space: 2 }) {
              Row() {
                if (item.item.sendState === 'sending') {
                  LoadingProgress().width(24).height(24).color(this.colors.secondary).flexShrink(0).margin({ right: 8 })
                } else if (item.item.sendState === 'queued') {
                  Text($r('app.string.chat_waiting_send')).fontSize(12).fontColor(this.colors.secondary).margin({ right: 8 })
                } else if (item.item.sendState === 'failed' && this.chat.failedQueued(item.item.id)) {
                  Button($r('app.string.chat_restore_queued')).fontSize(12).flexShrink(0).margin({ right: 8 })
                    .enabled(!this.restoringDraft && !this.draft && !this.refs.length && !this.attachments.length && !this.editingTurnId && !this.replyTo)
                    .onClick((): void => { void this.restoreQueuedDraft(item.item.id); })
                } else if (item.item.sendState === 'failed') {
                  Button({ type: ButtonType.Circle }) {
                    Text('!').fontSize(18).fontWeight(FontWeight.Bold).fontColor(this.colors.danger)
                  }.id('chat-message-retry-' + item.item.id).width(32).height(44).padding(0).flexShrink(0)
                    .backgroundColor(Color.Transparent).accessibilityText($r('app.string.chat_retry_send'))
                    .enabled(!this.chat.sending && !this.chat.loading && !this.chat.cachedHistory && this.chat.connection === 'connected')
                    .onClick((): void => { this.retryMessage(item.item.id); })
                }
                Stack({ alignContent: Alignment.TopStart }) {
                  Column() {
                  XopcChatMessageContent({ skillLabels: this.skillLabels, row: item.item, onReading: (): void => { this.pauseAutomaticScroll(); }, animateStreaming: item.item.live === true && this.atBottom && this.activePage && this.layout.foreground && !this.layout.reduceMotion, conversationId: this.chat.selectedId,
                    previewEligible: chatMessagePreviewEligible(item.item.id, this.latestMessageId, this.preferences.collapseLongMessages),
                    onShowMore: (row: XopcChatRow): void => { this.openMessageDetail(row); },
                    onJumpToMessage: (messageId: string): void => { this.jumpToQuotedMessage(messageId); },
                    reasoning: this.context.config?.activityDetail?.effective || 'on', onNavigate: (route: XopcMobileRoute): void => { this.navigateChatRoute(route); },
                    onFillDraft: (text: string): void => { this.fillProductDraft(text); } })
                  }.id('chat-user-bubble-' + item.item.id).width('100%')
                  .padding(this.userHasImages(item.item) ? 0
                    : this.userVoiceOnly(item.item) ? { left: 4, right: 4, top: 0, bottom: 0 }
                    : { left: 14, right: 14, top: 11, bottom: 11 }).alignItems(HorizontalAlign.Start)
                  .borderRadius(this.colors.corner(18))
                  .backgroundColor(this.userImageOnly(item.item) ? Color.Transparent : this.colors.chat.bubble)
                  .overlay(this.messageHighlightOverlay(item.item.id, 18))
                  .scale(this.inlineMoreMenuRowId === item.item.id && !this.layout.reduceMotion
                    ? { x: 1.012, y: 1.012 } : { x: 1, y: 1 })
                  .onTouch((event: TouchEvent): void => {
                    this.recordMessageMenuTouch(item.item.id, event);
                  })
                  .onClick((): void => {
                    if (chatMessagePreviewEligible(item.item.id, this.latestMessageId, this.preferences.collapseLongMessages)
                      && chatMessageNeedsPreview(item.item)) {
                      this.openMessageDetail(item.item);
                      return;
                    }
                    this.openMessageMenu(item.item, false);
                  }, CHAT_MESSAGE_TAP_SLOP_VP)
                  .gesture(LongPressGesture({ duration: 350 }).onAction((): void => {
                    this.openMessageMenu(item.item, true);
                  }))
                  if (this.reactionFor(item.item)) {
                    Stack({ alignContent: Alignment.TopStart }) {
                      Text(this.reactionFor(item.item)?.emoji ?? '').id('chat-agent-reaction-' + item.item.id)
                        .fontSize(15).maxFontScale(1).width(26).height(26).textAlign(TextAlign.Center)
                        .backgroundColor(this.colors.reactionFill).borderRadius(13).position({ x: 4, y: 0 })
                        .accessibilityText((this.reactionFor(item.item)?.actorName ?? '') + ' ' + (this.reactionFor(item.item)?.emoji ?? ''))
                      Circle().width(5).height(5).fill(this.colors.reactionFill).position({ x: 3, y: 23 }).accessibilityLevel('no')
                      Circle().width(3).height(3).fill(this.colors.reactionFill).position({ x: 0, y: 28 }).accessibilityLevel('no')
                    }.width(30).height(31).position({ x: -16, y: -16 }).hitTestBehavior(HitTestMode.None)
                      .transition(TransitionEffect.OPACITY.animation({ duration: this.reactionDuration(item.item), curve: Curve.EaseOut }))
                  }
                }.width(this.userBubbleWidth(item.item)).constraintSize({ minWidth: 44, maxWidth: CHAT_MESSAGE_MAX_WIDTH }).flexShrink(1)
              }.width('100%').justifyContent(FlexAlign.End)
            }.width('100%').alignItems(HorizontalAlign.End)
              .padding({ top: this.reactionFor(item.item) ? 14 : 0 })
          } else if (item.item.role === 'assistant') {
            Column({ space: 2 }) {
              this.memoryReceiptPills(item.item)
              if (chatHasAssistantCardContent(item.item, this.assistantConversation)) {
              Column() {
                Column() {
                  XopcChatMessageContent({ skillLabels: this.skillLabels, row: item.item, onReading: (): void => { this.pauseAutomaticScroll(); }, animateStreaming: item.item.live === true && this.atBottom && this.activePage && this.layout.foreground && !this.layout.reduceMotion, conversationId: this.chat.selectedId,
                    inlineSelectionEnabled: this.usesDirectInlineSelection(item.item),
                    canReply: isQuotableChatRow(item.item),
                    selectingText: this.selectingMessageId === item.item.id,
                    selectionOrigin: this.selectionOrigin,
                    canAskInSideChat: this.canOpenSideChat,
                    onAskInSideChat: (snippet: string): void => {
                      void this.launchNewSideChat([{ id: 'sel-' + Date.now().toString(36), type: 'text', text: snippet, sourceMessageId: item.item.id }]);
                    },
                    onInlineSelectionChange: (segmentId: string, selectedText: string): void => {
                      this.handleInlineSelectionChange(item.item.id, segmentId, selectedText);
                    },
                    onInlineReply: (): void => { this.beginReplyToRow(item.item, true); },
                    onInlineMoreActions: (): void => { this.openMessageMenu(item.item, false, false); },
                    onInlineTapBubble: (): void => { this.openMessageMenu(item.item, false); },
                    onEndSelection: (): void => { if (this.selectingMessageId === item.item.id) this.selectingMessageId = ''; },
                    previewEligible: chatMessagePreviewEligible(item.item.id, this.latestMessageId, this.preferences.collapseLongMessages),
                    onShowMore: (row: XopcChatRow): void => { this.openMessageDetail(row); },
                    onJumpToMessage: (messageId: string): void => { this.jumpToQuotedMessage(messageId); },
                    activeSchedule: this.scheduleVm.schedule,
                    draftSchedule: this.scheduleVm.draft,
                    scheduleLoaded: this.scheduleVm.loaded,
                    scheduleBusy: this.scheduleVm.busy,
                    excludeChatPreviews: true,
                    onActivateSchedule: (scheduleId: string): void => { void this.activateScheduleFromUi(scheduleId); },
                    onEditSchedule: (prefill: XopcChatSchedulePrefill): void => { this.openScheduleSheet('config', prefill); },
                    onCancelSchedule: (scheduleId: string): void => { void this.cancelScheduleFromUi(scheduleId); },
                    connection: this.chat.connection, showWaiting: false,
                    showFailure: this.assistantConversation,
                    reasoning: this.assistantConversation ? 'off' : (this.context.config?.activityDetail?.effective || 'on'), onNavigate: (route: XopcMobileRoute): void => { this.navigateChatRoute(route); },
                    onFillDraft: (text: string): void => { this.fillProductDraft(text); } })
                }.id('chat-assistant-card-' + item.item.id).width(this.assistantBubbleWidth(item.item))
                  .constraintSize({ maxWidth: '100%' }).alignItems(HorizontalAlign.Start)
                  .padding({ left: 14, right: 14, top: 13, bottom: 13 })
                  .backgroundColor(this.colors.assistantBubble).borderRadius(this.colors.corner(20))
                  .overlay(this.messageHighlightOverlay(item.item.id, 20))
                  .scale(this.inlineMoreMenuRowId === item.item.id && !this.layout.reduceMotion
                    ? { x: 1.012, y: 1.012 } : { x: 1, y: 1 })
                  .onClick((): void => {
                    if (this.selectingMessageId !== item.item.id
                      && chatMessagePreviewEligible(item.item.id, this.latestMessageId, this.preferences.collapseLongMessages)
                      && chatMessageNeedsPreview(item.item)) {
                      this.openMessageDetail(item.item);
                      return;
                    }
                    this.openMessageMenu(item.item, false);
                  }, CHAT_MESSAGE_TAP_SLOP_VP)
                  .onTouch((event: TouchEvent): void => {
                    this.recordMessageMenuTouch(item.item.id, event);
                  })
                  .gesture(LongPressGesture({ duration: 350 }).onAction((): void => {
                    if (!this.usesDirectInlineSelection(item.item)) {
                      this.openMessageMenu(item.item, true);
                    }
                  }))
                if (this.showsAssistantStatusStrip(item.item)) {
                  this.assistantStatusStrip(item.item)
                }
              }.width('92%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start)
              }
              if (chatPreviewSurfaces(item.item).length > 0) {
                Column({ space: 10 }) {
                  Repeat<XopcChatPreviewSurface>(chatPreviewSurfaces(item.item)).each((previewItem: RepeatItem<XopcChatPreviewSurface>) => {
                    ChatPreviewPanel({ preview: previewItem.item })
                  }).key((preview: XopcChatPreviewSurface): string => preview.id + ':' + preview.sourceHash)
                }
                .width('100%')
                .constraintSize({ maxWidth: 672 })
                .alignItems(HorizontalAlign.Start)
                .margin({ top: chatHasAssistantCardContent(item.item, this.assistantConversation) ? 8 : 0 })
              }
              if (this.assistantConversation && item.item.live && (!chatAnswerStarted(item.item) || chatHasRunningTool(item.item)) && !this.prompt.prompt && !this.chat.activeSecretRequest) {
                XopcAdaThinkingBubble({
                  rowId: item.item.id,
                  animateDots: this.chat.connection === 'connected' && this.atBottom && this.activePage
                    && this.layout.foreground && !this.layout.reduceMotion,
                })
              } else if (!this.assistantConversation && (item.item.live || !!chatStageStatus(item.item))) {
                XopcChatStepsView({
                  row: item.item,
                  staged: true,
                  paused: !!item.item.live && (!!this.prompt.prompt || !!this.chat.activeSecretRequest),
                  animateDots: this.chat.connection === 'connected' && this.atBottom && this.activePage
                    && this.layout.foreground && !this.layout.reduceMotion,
                  agentId: this.options.agentId || this.chat.agentId,
                  agentAppearance: this.currentChatAgentAppearance(),
                  agentAvatarReference: this.currentChatAgent()?.avatar ?? '',
                  agentFallbackLabel: this.currentChatAgentNameText(),
                  agentRevision: 0,
                })
              }
              this.generatedMediaRows({ replyId: item.item.id })
            }.width('100%').alignItems(HorizontalAlign.Start)
          } else {
            Column({ space: 2 }) {
              XopcChatMessageContent({ skillLabels: this.skillLabels, row: item.item, onReading: (): void => { this.pauseAutomaticScroll(); }, animateStreaming: item.item.live === true && this.atBottom && this.activePage && this.layout.foreground && !this.layout.reduceMotion, conversationId: this.chat.selectedId,
                reasoning: this.context.config?.activityDetail?.effective || 'on', onNavigate: (route: XopcMobileRoute): void => { this.navigateChatRoute(route); },
                onFillDraft: (text: string): void => { this.fillProductDraft(text); } })
            }.width('100%').alignItems(HorizontalAlign.Start)
          }
          }.width('100%').translate({ x: this.swipeRowId === item.item.id ? this.swipeOffsetX : 0 })
          }.width('100%')
            .parallelGesture(PanGesture({ fingers: 1, direction: PanDirection.Left, distance: SWIPE_REPLY_SLOP_VP })
              .tag(SWIPE_REPLY_PAN_TAG)
              .onActionStart((event: GestureEvent): void => { this.startSwipeReply(item.item, event); })
              .onActionUpdate((event: GestureEvent): void => { this.updateSwipeReply(item.item, event.offsetX); })
              .onActionEnd((): void => { this.endSwipeReply(item.item); })
              .onActionCancel((): void => { this.cancelSwipeReply(); }))
            .onGestureRecognizerJudgeBegin((event: BaseGestureEvent, current: GestureRecognizer,
              others: GestureRecognizer[]): GestureJudgeResult => {
              if (current.getTag() !== SWIPE_REPLY_PAN_TAG) return GestureJudgeResult.CONTINUE;
              return this.judgeSwipeReplyPan(item.item, event as PanGestureEvent, others);
            })
          }.width('100%')
        }.onAreaChange((previous: Area, current: Area): void => {
          this.onMessageRowLayoutChange(item.item.id, previous, current);
        })
      }).key((row: XopcChatRow): string => this.renderKeys.key(row)).virtualScroll({ totalCount: this.presentationRows.length })
      ListItem() {
        Column() {
          Column() {
            this.generatedMediaRows({ replyId: '' })
          }.width('100%')
          if (this.chat.answeredSecretRequests.length > 0) {
            Column({ space: 6 }) {
              ForEach(this.chat.answeredSecretRequests, (secretItem: XopcSecretRequestView) => {
                XopcSecretRequestCard({
                  request: secretItem,
                  zh: this.generatedMediaChinese,
                })
              }, (secretItem: XopcSecretRequestView): string =>
                secretItem.requestId + ':' + secretItem.status + ':' + secretItem.updatedAt.toString())
            }.width('100%').padding({ top: 6 })
          }
          this.handoffOutgoingBanner()
          if (this.chat.browserInputForms.length > 0 || this.chat.browserTakeovers.length > 0) {
            Column({ space: 8 }) {
              Repeat<XopcBrowserInputFormView>(this.chat.browserInputForms)
                .each((entry: RepeatItem<XopcBrowserInputFormView>) => {
                  XopcBrowserInputCard({
                    form: entry.item,
                    chat: this.chat,
                    zh: this.generatedMediaChinese,
                    onBeforeOpenSheet: (): void => { this.dismissComposer(); },
                  })
                })
                .key((item: XopcBrowserInputFormView): string => item.formId)
              Repeat<XopcBrowserTakeoverView>(this.chat.browserTakeovers)
                .each((entry: RepeatItem<XopcBrowserTakeoverView>) => {
                  XopcBrowserTakeoverCard({
                    takeover: entry.item,
                    chat: this.chat,
                    browserLive: this.browserLive,
                    zh: this.generatedMediaChinese,
                    onBeforeOpen: (): void => { this.dismissComposer(); },
                  })
                })
                .key((item: XopcBrowserTakeoverView): string => item.assistanceId)
            }.width('100%').padding({ top: 8 })
          }
          if (this.nextTurnPrompt) {
            this.nextTurnSuggestionButton()
          }
          Column().id('chat-bottom-clearance').width('100%')
            .height(this.bottomRegionHeight + 12)
        }.width('100%')
      }.onAreaChange((previous: Area, current: Area): void => {
        if (Number(previous.height) !== Number(current.height)) this.onMessageLayoutChange();
      })
    }.id('chat-message-list').height('100%').width('100%').padding({ left: 16, right: 16 }).cachedCount(3)
      .stackFromEnd(false)
      .contentStartOffset(this.messageHeaderClearance)
      .animation(undefined)
      .opacity(this.timelineConcealed ? 0 : 1)
      .animation({
        duration: this.timelineConcealed ? 0 : xopcMotionDuration(XOPC_MOTION_MICRO_MS, this.layout.reduceMotion),
        curve: Curve.EaseOut,
      })
      .onAppear((): void => {
        if (this.initialScrollPending) this.onMessageChange();
      })
      .onAreaChange((previous: Area, current: Area): void => { this.onMessageViewportChange(previous, current); })
      .onScrollIndex((start: number, end: number): void => {
        this.firstVisible = start;
        if (this.messageScrollFromUser && !this.scrolledTowardLatest && !this.olderFailed
          && start <= this.leadingListItems() + 3) {
          this.loadOlder();
        }
      })
      .onWillScroll((_offset: number, _state: ScrollState, source: ScrollSource): void => {
        this.onMessageScrollSource(source);
      })
      .onDidScroll((offset: number, state: ScrollState): void => { this.onMessageScroll(offset, state); this.updateMusicPin(); })
      .onScrollStop((): void => {
        this.updateMusicPin();
        const userScrolled = this.messageScrollFromUser;
        this.messageScrollFromUser = false;
        if (this.jumpingToBottom) {
          this.jumpingToBottom = false;
          this.atBottom = true;
        }
        if (userScrolled || this.atBottom) this.saveReadingPosition();
        this.updateJumpButton();
      })
      .onTouch((event: TouchEvent): void => {
        if (event.type === TouchType.Down) {
          clearTimeout(this.scrollTimer); this.scrollTimer = -1;
          if (this.composerFocused || this.panelOpen || this.palette.range !== undefined) {
            this.dismissComposer();
          }
        } else if (event.type === TouchType.Up && this.initialScrollPending) this.onMessageChange();
      })
    if (!this.atBottom && this.showJumpBottom) {
      Stack({ alignContent: Alignment.TopEnd }) {
        Button({ type: ButtonType.Circle }) {
          if (this.chat.runId) {
            XopcBrandLoading({ compact: true, reduceMotion: this.layout.reduceMotion })
          } else {
            SymbolGlyph($r('sys.symbol.arrow_down')).fontSize(17).fontColor([this.colors.secondary])
          }
        }.id('chat-jump-bottom').height(36).width(36).padding(0)
          .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
          .clickEffect(xopcClickEffect())
          .backgroundColor(this.colors.grouped).accessibilityText($r('app.string.chat_jump_bottom'))
          .onClick((): void => {
            if (this.jumpingToBottom) return;
            this.unseenReplyCount = 0;
            const animate = !this.layout.reduceMotion && !this.messagesScroller.isAtEnd();
            if (!animate) {
              this.resetMessagePosition(); this.saveReadingPosition(); this.onMessageChange();
              return;
            }
            clearTimeout(this.scrollTimer); this.scrollTimer = -1;
            this.initialScrollPending = false;
            this.olderGeneration++; this.loadingOlder = false; this.olderFailed = false;
            this.jumpingToBottom = true;
            this.scrolledTowardLatest = false;
            this.showJumpBottom = false;
            const last = this.presentationRows.length + this.leadingListItems();
            this.messagesScroller.scrollToIndex(last, true, ScrollAlign.END);
          })
        if (this.unseenReplyCount > 0 && !this.chat.runId) {
          Text(this.unseenReplyCount >= 99 ? '99+' : this.unseenReplyCount.toString())
            .id('chat-jump-unread-badge')
            .fontSize(10).fontWeight(FontWeight.Bold).fontColor(this.colors.chat.onAction)
            .fontFeature('"tnum" 1')
            .padding({ left: 5, right: 5, top: 1, bottom: 1 })
            .constraintSize({ minWidth: 16, minHeight: 16 })
            .textAlign(TextAlign.Center)
            .backgroundColor(this.colors.chat.action)
            .borderRadius(8)
            .offset({ x: 6, y: -6 })
            .hitTestBehavior(HitTestMode.None)
        }
      }.margin({ bottom: this.bottomRegionHeight + 8 })
        .transition(xopcPopTransition(this.layout.reduceMotion))
    }
    if (this.timelineConcealed) {
      Column() {
        this.skeleton()
      }.width('100%').height('100%').hitTestBehavior(HitTestMode.None)
    }
    }.id('chat-message-viewport').layoutWeight(1).width('100%').backgroundColor(Color.Transparent)
    }
    }.id('chat-content-viewport').width('100%').height('100%')
      // Keep messages behind the floating dock; reserve clearance inside the list's scroll extent.
      .clip(true)
      .parallelGesture(PanGesture({ fingers: 1, direction: PanDirection.Right, distance: CHAT_SIDEBAR_PAN_DISTANCE_VP })
        .tag(CHAT_SIDEBAR_PAN_TAG)
        .onActionStart((event: GestureEvent): void => {
          this.inlineMoreMenuRowId = '';
          this.dismissComposer();
          this.onSidebarDragStart(event.offsetX);
        })
        .onActionUpdate((event: GestureEvent): void => { this.onSidebarDragUpdate(event.offsetX); })
        .onActionEnd((event: GestureEvent): void => { this.onSidebarDragEnd(event.offsetX, event.velocityX); })
        .onActionCancel((): void => { this.onSidebarDragCancel(); }))
      .onGestureRecognizerJudgeBegin((event: BaseGestureEvent, current: GestureRecognizer,
        others: GestureRecognizer[]): GestureJudgeResult => {
        if (current.getTag() !== CHAT_SIDEBAR_PAN_TAG) return GestureJudgeResult.CONTINUE;
        return this.judgeSidebarPan(event as PanGestureEvent, others);
      })
    if (this.starterOverlayVisible) {
      Column() {
        XopcChatStarterDeck({
          deckState: this.starterDeckState,
          cards: this.starterCards,
          focusedCard: this.focusedStarterCard,
          projectName: this.starterProjectName,
          language: appSettings.effectiveLanguage(),
          refreshing: this.starterRefreshing,
          busyCardId: this.starterBusyCardId,
          topInset: this.chatTopInset,
          bottomClearance: this.bottomRegionHeight,
          onClose: (): void => { this.collapseStarterDeck(); },
          onBackToExpanded: (): void => { this.exitFocusedStarter(); },
          onFocusCard: (card: XopcStarterCard): void => { this.focusStarterCard(card); },
          onRefresh: (): void => { void this.loadStarters(true); },
          onFeedback: (card: XopcStarterCard, action: XopcStarterFeedbackAction): void => {
            void this.handleStarterFeedback(card, action);
          },
          onBackgroundAction: (card: XopcStarterCard): void => {
            void this.handleStarterBackgroundAction(card);
          },
          onNavigate: (route: XopcMobileRoute): void => {
            this.collapseStarterDeck();
            this.navigateChatRoute(route);
          },
        })
      }
        .width('100%')
        .height('100%')
        .transition(this.starterOverlayTransition())
    }
    Column() {
    Blank().height(XOPC_DOCK_FADE_HEIGHT_VP)
    Column() {
    if (this.networkNotice) { this.chatNetworkNotice() }
    if (this.connectionWait.snapshot?.wait && !this.prompt.prompt && !this.chat.activeSecretRequest) { XopcChatConnectionWait({ model: this.connectionWait }) }
    if (this.prompt.prompt) { XopcChatPrompt({ model: this.prompt }) }
    else if (this.chat.activeSecretRequest) {
      Column() {
        XopcSecretRequestCard({
          request: this.chat.activeSecretRequest,
          submitting: this.chat.secretRequestBusy,
          errorMessage: this.chat.secretRequestError,
          zh: this.generatedMediaChinese,
          onSubmit: async (requestId: string, submission: XopcSecretSubmission): Promise<boolean> => {
            return this.chat.respondSecret(requestId, submission, this.generatedMediaChinese);
          },
          onClearError: (): void => {
            this.chat.clearSecretRequestError();
          },
        })
      }.width('calc(100% - 24vp)').margin({ top: 4, bottom: 8 })
    }
    if (this.options.preparationError) {
      Button($r('app.string.chat_project_preparation_title'))
        .onClick((): void => { this.openSheet('preparation'); })
    }
    if (this.refs.length) {
      Scroll() {
        Row({ space: 8 }) {
          ForEach(this.refs, (ref: XopcContextRef) => {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                SymbolGlyph(ref.kind === 'task' ? $r('sys.symbol.checkmark_circle') : $r('sys.symbol.doc_text'))
                  .fontSize(14).fontColor([this.colors.chat.action])
                Text(ref.title || ref.sourceId).fontSize(12).fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.chat.action).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                SymbolGlyph($r('sys.symbol.xmark')).fontSize(11).fontColor([this.colors.chat.action])
              }.height('100%').alignItems(VerticalAlign.Center)
            }.id('chat-composer-reference-' + ref.kind + '-' + ref.sourceId).height(36)
              .padding({ left: 10, right: 9 }).borderRadius(this.colors.corner(10)).clipShape(this.colors.cornerClip(10)).backgroundColor(this.colors.accentSoft)
              .accessibilityText($r('app.string.chat_remove_reference'))
              .responseRegion({ x: 0, y: -4, width: '100%', height: 44 })
              .onClick((): void => { this.refs = this.refs.filter((item: XopcContextRef): boolean => item !== ref); })
          }, (ref: XopcContextRef): string => ref.kind + ':' + ref.sourceId)
        }
      }.scrollable(ScrollDirection.Horizontal).width('92%').height(44)
    }
    if (this.voice.error) {
      Row({ space: 8 }) {
        Text(voiceInputErrorMessage(this.voice.error)).fontSize(13).fontColor(this.colors.secondary).layoutWeight(1).maxLines(3)
        Button('×').width(44).height(44).backgroundColor(Color.Transparent).fontColor(this.colors.secondary)
          .accessibilityText($r('app.string.dismiss')).onClick((): void => { this.voice.dismissError(); })
      }.id('chat-voice-error').width('100%').padding({ left: 16, right: 8 })
    }
    if (this.reader.owner === this.readAloudOwner && this.reader.error) {
      Row({ space: 8 }) {
        Text(userErrorMessage(this.reader.error, 'media')).fontSize(13).fontColor(this.colors.secondary).layoutWeight(1).maxLines(3)
        Button('×').width(44).height(44).backgroundColor(Color.Transparent).fontColor(this.colors.secondary)
          .accessibilityText($r('app.string.dismiss')).onClick((): void => { this.reader.dismissError(); })
      }.id('chat-read-aloud-error').width('100%').padding({ left: 16, right: 8 })
    }
    if (this.composerError) {
      Row({ space: 8 }) {
        Text(userErrorMessage(this.composerError, 'generic')).fontSize(13).fontColor(this.colors.secondary).layoutWeight(1).maxLines(3)
        Button('×').width(44).height(44).backgroundColor(Color.Transparent).fontColor(this.colors.secondary)
          .accessibilityText($r('app.string.dismiss')).onClick((): void => { this.composerNotice.clear(); })
      }.id('chat-composer-error').width('100%').padding({ left: 16, right: 8 })
    }
    if (this.showMusicMiniPlayer && !this.pinPlayingMusic) { XopcMusicMiniPlayer({ onOpen: (): void => { this.dismissComposer(); } }) }
    XopcConversationMcpAction({ conversationId: this.chat.selectedId, shown: this.activePage && !this.embedded,
      activeRun: !!(this.chat.streaming || this.chat.thinking || this.chat.tool) })
    if (this.palette.range && (this.palette.loading || this.palette.items.length || this.palette.error)) {
      Column({ space: 4 }) {
        if (this.palette.loading) {
          Column() {}.height(44).width('100%').borderRadius(this.colors.corner(12)).backgroundColor(this.colors.grouped)
        }
        if (this.palette.error) { Text(userErrorMessage(this.palette.error, 'collection')).fontColor(this.colors.danger).fontSize(12) }
        List({ space: 4 }) {
          ForEach(this.palette.items, (item: XopcPaletteItem) => {
            ListItem() {
              Button({ type: ButtonType.Normal }) {
                Column({ space: 3 }) {
                  Text(item.name).fontSize(14).fontColor(this.colors.foreground).maxLines(1).width('100%')
                  Text(item.description).fontSize(12).fontColor(this.colors.secondary).maxLines(1).width('100%')
                }.alignItems(HorizontalAlign.Start).width('100%')
              }.width('100%').height(52).padding(8).backgroundColor(Color.Transparent)
                .borderRadius(this.colors.corner(10)).clipShape(this.colors.cornerClip(10))
                .onClick((): void => { this.applyPalette(item); })
            }
          }, (item: XopcPaletteItem): string => item.id)
        }.width('100%').height(Math.min(3, this.palette.items.length) * 56)
      }.id('chat-command-palette').width('92%').padding(8).borderRadius(this.colors.corner(16)).backgroundColor(this.colors.panel).margin({ bottom: 4 })
    }
    if (!this.prompt.prompt && !this.chat.activeSecretRequest) {
    if (this.canManageSchedule && (this.scheduleVm.draft || this.scheduleVm.schedule)) {
      XopcChatScheduleDock({
        model: this.scheduleVm,
        onOpenSheet: (tab: string): void => { this.openScheduleSheet(tab); },
        onActivateDraft: (): void => { void this.activateScheduleFromUi(); },
        onCancelDraft: (): void => { void this.cancelScheduleFromUi(); },
      })
    }
    if (this.showsBottomContextCollar()) {
      if (this.taskId) {
        Column({ space: 6 }) {
          this.taskDetailsCollarChip()
          if (this.desktopChatTarget?.deviceName) {
            Row() { this.desktopTargetCollarChip() }.width('100%').justifyContent(FlexAlign.Start)
          }
        }.id('chat-context-collar').width(`calc(100% - ${ROOT_DOCK_HORIZONTAL_PADDING_VP * 2}vp)`)
          .padding({ top: ROOT_DOCK_TOP_PADDING_VP, bottom: ROOT_DOCK_TOP_PADDING_VP })
      } else {
      Scroll() {
        Row({ space: 6 }) {
          if (this.assistantConversation && this.showsAssistantIdeasCollar()) {
            this.assistantIdeasCollarChips()
          }
          if (this.focusedStarterBinding && (this.focusedStarterBinding.projectName || this.focusedStarterBinding.evidenceCount > 0)) {
            this.starterContextCollarChip(this.focusedStarterBinding)
          }
          if (this.headerContextStrip) {
            this.chatContextStripBar()
          } else if (this.showsDraftQuickSetupCollar()) {
            this.draftQuickSetupCollarChips()
          }
          ForEach(this.sessionSideChats, (entry: XopcSideChatView, index: number) => {
            this.sideChatCollarChip(entry, index)
          }, (entry: XopcSideChatView): string => entry.id)
          if (!this.assistantConversation && !this.chat.localDraft && this.chat.selectedId) {
            CompanionJobsButton({ conversationId: this.chat.selectedId, active: this.activePage,
              running: !!this.chat.runId, zh: this.nextTurnLocale === 'zh' })
          }
          if (this.desktopChatTarget?.deviceName) { this.desktopTargetCollarChip() }
        }.padding({ top: ROOT_DOCK_TOP_PADDING_VP, bottom: ROOT_DOCK_TOP_PADDING_VP }).alignItems(VerticalAlign.Center)
      }.id('chat-context-collar').width(`calc(100% - ${ROOT_DOCK_HORIZONTAL_PADDING_VP * 2}vp)`)
        .align(Alignment.TopStart).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      }
    }
    Column() {
      XopcChatComposerShell({
        shellId: 'chat-composer-shell',
        expanded: this.expandedComposer,
        enforceCompactMinHeight: this.rootChat,
        compactVerticalPadding: this.rootChat ? ROOT_COMPOSER_VERTICAL_PADDING_VP : ROOT_DOCK_TOP_PADDING_VP,
        transparentSurface: this.panelOpen,
        topMargin: this.showsBottomContextCollar() ? 0 : 8,
        bottomMargin: this.bottomChromeInset === 0 && !this.panelOpen && complianceStore.policy.chat.persistentNotice !== 'off'
          ? 2 : ROOT_DOCK_KEYBOARD_SPACING_VP,
        header: () => { this.composerShellHeader(); },
        leading: () => { this.composerLeadingAction(); },
        input: () => { this.composerInputSlot(); },
        trailing: () => { this.composerRightActions(); },
      })
      XopcChatActionPanel({ open: this.panelOpen, canSwitchAgent: this.canSwitchAgent, showVoiceCall: this.canSwitchAgent,
      showSchedule: this.canManageSchedule,
      showSideChat: this.canOpenSideChat,
      disabledIds: this.disabledActionIds(),
      onSelect: (id: string): void => { this.chooseAction(id); } })
    }.width(`calc(100% - ${ROOT_DOCK_HORIZONTAL_PADDING_VP * 2}vp)`)
      .backgroundColor(this.panelOpen ? this.colors.panel : Color.Transparent)
      .borderRadius(this.colors.corner(24))
    if (this.bottomChromeInset === 0) {
      XopcChatComplianceNotice()
    }
    }
    }.id('chat-bottom-surface').width('100%').clip(true)
      .padding({ top: ROOT_DOCK_TOP_PADDING_VP,
        bottom: this.bottomChromeInset > 0 ? this.bottomChromeInset + FLOATING_TAB_BAR_COMPOSER_GAP_VP : 0 })
    }.id('chat-bottom-region').width('100%')
      .linearGradient(xopcDockGradient(this.colors, this.bottomRegionHeight, true))
      .onAreaChange((_previous: Area, current: Area): void => { this.bottomRegionHeight = Number(current.height); })
    if (this.voiceHeld) { this.voiceGestureFeedback() }
    }.width('100%').layoutWeight(1)
  }

  @Builder
  voiceGestureFeedback() {
    XopcChatVoiceGestureFeedback({
      destination: this.voiceDestination,
      seconds: this.voice.seconds,
      bottomRegionHeight: this.bottomRegionHeight,
    })
  }


  private disabledActionIds(): string[] {
    const ids: string[] = [];
    if (this.pickingAttachment || this.attachments.length >= MAX_ATTACHMENTS) ids.push('photos', 'camera', 'document');
    if (this.refs.length >= 5 && this.attachments.length >= MAX_ATTACHMENTS) ids.push('reference');
    if (!this.canStartVoiceCall()) ids.push('voice-call');
    return ids;
  }

  @Computed get canSwitchAgent(): boolean {
    return !this.embedded && !this.taskId && !this.assistantConversation;
  }

  private chooseAction(id: string): void {
    if (!this.panelOpen || !this.visible) return;
    if (id === 'side-chat') {
      this.setPanel(false);
      void this.launchNewSideChat();
      return;
    }
    if (this.chat.sending || this.voice.busy || this.voice.state !== 'idle') return;
    if (id === 'switch-agent') {
      if (this.canSwitchAgent) this.openSheet('agent');
      return;
    }
    this.setPanel(false);
    if (id === 'camera' || id === 'photos' || id === 'document') this.addAttachment(id);
    else if (id === 'reference') this.openReference('note');
    else if (id === 'voice-call' && this.canStartVoiceCall()) this.startVoiceCall();
    else if (id === 'schedule' && this.canManageSchedule) this.openScheduleSheet('config');
  }

  private judgeSidebarPan(event: PanGestureEvent, recognizers: GestureRecognizer[]): GestureJudgeResult {
    const finger = event.fingerInfos?.[0] ?? event.fingerList[0];
    if (!finger || event.source !== SourceType.TouchScreen || !this.sidebarSwipeEnabled || !this.activePage
      || !!this.selectingMessageId || !!this.inlineSelectingRowId || !!this.inlineMoreMenuRowId || this.textSelectionOpen
      || this.panelOpen || this.voiceHeld
      || !canStartChatSidebarPan(finger.globalX - event.offsetX, this.sidebarSwipeWidth, event.offsetX, event.offsetY)) {
      return GestureJudgeResult.REJECT;
    }
    for (const recognizer of recognizers) {
      if (!recognizer.isBuiltIn() || recognizer.getType() !== GestureControl.GestureType.PAN_GESTURE) continue;
      const target = recognizer.getEventTargetInfo();
      if (target instanceof ScrollableTargetInfo && target.getId().startsWith(MARKDOWN_HORIZONTAL_SCROLL_ID_PREFIX)
        && !target.isBegin()) {
        return GestureJudgeResult.REJECT;
      }
    }
    return GestureJudgeResult.CONTINUE;
  }

  private canStartVoiceCall(): boolean {
    return !!this.chat.selectedId && !this.chat.sending && !this.voice.busy &&
      this.voice.state === 'idle' && this.call.phase === 'idle';
  }

  private startVoiceCall(): void {
    if (!this.visible || !this.canStartVoiceCall()) return;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.dismissComposer();
    this.generatedVideoOpen = false;
    const conversationId = this.chat.selectedId;
    void Promise.all([this.generatedMusic.pause(), this.reader.stop(), this.voice.cancel()]).then((): void => {
      if (!this.visible || this.chat.selectedId !== conversationId || !this.canStartVoiceCall()) return;
      void this.call.start(context, { conversationId,
      mode: 'auto', background: true,
      name: this.assistantConversation ? this.assistant?.displayName ?? 'Ada'
        : this.chat.title || this.options.modelName(appSettings.effectiveLanguage()) });
    });
  }

  build() {
    Column() {
      this.chatWorkspace()
    }.width('100%').height(LayoutPolicy.matchParent)
  }

  @Builder
  voiceCallButton() {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r('sys.symbol.phone')).fontSize(21).fontColor([this.colors.foreground])
    }.id('chat-header-voice-call').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
      .accessibilityText($r('app.string.voice_call_action_natural')).enabled(this.canStartVoiceCall())
      .onClick((): void => { this.startVoiceCall(); })
  }

  @Computed get showReadAloudPlayback(): boolean {
    return this.activePage && this.reader.owner === this.readAloudOwner &&
      this.reader.state !== 'idle';
  }

  private readAloudStatus(): Resource {
    if (this.reader.state === 'loading') return $r('app.string.chat_read_aloud_loading');
    if (this.reader.state === 'paused') return $r('app.string.chat_read_aloud_paused');
    return $r('app.string.chat_read_aloud_playing');
  }

  private toggleContinuousRead(): void {
    if (!this.canToggleContinuousRead()) return;
    this.onAutoReadChange();
    void this.reader.toggleContinuous(this.readAloudOwner);
  }

  @Monitor('showReadAloudPlayback', 'searchOpen')
  closeReadAloudMenu(): void {
    if (!this.showReadAloudPlayback || this.searchOpen) this.readAloudMenuOpen = false;
  }

  @Builder
  readAloudMenuAction(label: Resource, actionId: string, action: () => void) {
    Button({ type: ButtonType.Normal }) {
      Text(label).fontSize(14).fontColor(this.colors.foreground)
        .width('100%').maxLines(2).textAlign(TextAlign.Center)
    }.id(actionId).layoutWeight(1).height(44).padding({ left: 6, right: 6 })
      .backgroundColor(Color.Transparent).borderRadius(this.colors.corner(10)).clipShape(this.colors.cornerClip(10))
      .focusOnTouch(false)
      .onClick((): void => {
        this.readAloudMenuOpen = false;
        if (this.showReadAloudPlayback) action();
      })
  }

  @Builder
  readAloudMenu() {
    Column() {
      Text(this.readAloudStatus()).fontSize(12).fontColor(this.colors.secondary).width('100%')
        .padding({ left: 10, right: 10, top: 6, bottom: 4 })
      Row() {
        if (this.reader.state === 'playing' || this.reader.state === 'paused') {
          this.readAloudMenuAction(this.reader.state === 'paused' ? $r('app.string.resume') : $r('app.string.pause'),
            'chat-read-aloud-toggle', (): void => { void this.reader.toggle(); })
        }
        this.readAloudMenuAction($r('app.string.stop'), 'chat-read-aloud-stop', (): void => { void this.reader.stop(); })
      }.width('100%')
      if (this.continuousReadSelected) {
        Row() {
          this.readAloudMenuAction($r('app.string.chat_continuous_stop'), 'chat-read-aloud-stop-continuous',
            (): void => { this.toggleContinuousRead(); })
        }.width('100%')
      }
    }.id('chat-header-read-aloud-menu').width(176).padding(4)
      .borderRadius(this.colors.corner(16))
  }

  @Builder
  continuousReadButton() {
    if (this.showReadAloudPlayback) {
      Button({ type: ButtonType.Circle }) {
        if (this.reader.state === 'loading') {
          LoadingProgress().width(21).height(21).color(this.colors.onAccent)
        } else {
          SymbolGlyph(this.reader.state === 'paused' ? $r('sys.symbol.pause_fill') : $r('sys.symbol.waveform'))
            .fontSize(22).fontColor([this.colors.onAccent])
        }
      }.id('chat-header-read-aloud-playback').width(44).height(44).padding(0)
        .backgroundColor(this.colors.accent)
        .accessibilitySelected(this.continuousReadSelected)
        .accessibilityText(this.readAloudStatus())
        .focusOnTouch(false)
        .onClick((): void => { this.readAloudMenuOpen = !this.readAloudMenuOpen; })
        .bindPopup(this.readAloudMenuOpen, {
          builder: this.readAloudMenu,
          placement: Placement.BottomRight,
          focusable: false,
          showInSubWindow: false,
          backgroundBlurStyle: BlurStyle.NONE,
          popupColor: this.colors.panel,
          onStateChange: (event: PopupStateChangeParam): void => {
            if (!event.isVisible) this.readAloudMenuOpen = false;
          }
        })
    } else {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph(this.continuousReadSelected ? $r('sys.symbol.speaker_wave_2_fill') : $r('sys.symbol.speaker_slash'))
          .fontSize(21).fontColor([this.continuousReadSelected ? this.colors.accent : this.colors.foreground])
      }.id('chat-header-continuous-read').width(44).height(44).padding(0)
        .backgroundColor(this.continuousReadSelected ? this.colors.accentSoft : this.colors.panel)
        .accessibilitySelected(this.continuousReadSelected)
        .accessibilityText(this.continuousReadSelected ? $r('app.string.chat_continuous_stop') : $r('app.string.chat_continuous_start'))
        .enabled(this.canToggleContinuousRead())
        .onClick((): void => { this.toggleContinuousRead(); })
    }
  }

  @Builder
  browserPreviewButton() {
    if (this.activeBrowserStatus && this.activeBrowserStatus.available && this.activeBrowserStatus.status !== 'ended'
      && !this.activeBrowserStatus.privacyPaused) {
      Stack({ alignContent: Alignment.TopEnd }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.desktop'))
            .fontSize(20)
            .fontColor([this.activeBrowserStatus.status === 'needs_user' ? this.colors.attentionForeground : this.colors.chat.action])
        }
        .id('chat-header-browser-live')
        .width(44).height(44).padding(0)
        .backgroundColor(this.activeBrowserStatus.status === 'needs_user' ? this.colors.attentionFill : this.colors.panel)
        .accessibilityText($r('app.string.browser_live_open'))
        .onClick((): void => {
          this.dismissComposer();
          if (this.activeBrowserStatus?.status === 'needs_user' && this.activeBrowserStatus.mode === 'managed') {
            void this.browserLive.startTakeover(this.chat.selectedId, this.activeBrowserStatus);
          } else {
            void this.browserLive.openWatch(this.chat.selectedId);
          }
        })
        if (this.activeBrowserStatus.status === 'needs_user') {
          Circle()
            .width(10)
            .height(10)
            .fill(this.colors.attentionForeground)
            .stroke(this.colors.surface)
            .strokeWidth(1.5)
            .margin({ top: 4, right: 4 })
            .hitTestBehavior(HitTestMode.None)
        }
      }.width(44).height(44)
    }
  }

  @Builder
  conversationActions() {
    Row({ space: 8 }) {
      this.browserPreviewButton()
      if (this.assistantConversation) {
        this.voiceCallButton()
      }
      this.continuousReadButton()
    }
  }

  @Builder
  navigationButtons() {
    Row({ space: 8 }) {
      if (this.sessionChat && !this.rootChat) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(22).fontColor([this.colors.foreground])
        }.id('session-chat-back').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
          .accessibilityText($r('app.string.back'))
          .onClick((): void => { this.dismissComposer(); this.onSessionClose(); })
      } else {
        if (this.projectChat) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(22).fontColor([this.colors.foreground])
          }.id('project-chat-close').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
            .accessibilityText($r('app.string.back'))
            .onClick((): void => { this.dismissComposer(); this.onProjectClose(); })
        }
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.line_3_horizontal')).fontSize(22).fontColor([this.colors.foreground])
        }.id('chat-header-sidebar').width(44).height(44).padding(0).backgroundColor(this.colors.panel)
          .accessibilityText($r('app.string.chat_open_drawer'))
          .onClick((): void => { this.dismissComposer(); this.onOpenSidebar(); })
      }
    }
  }

  private isStandaloneDraft(): boolean {
    return this.chat.localDraft && !this.chat.rows.length && !this.chat.projectId && !this.embedded && !this.taskId && !this.assistantConversation;
  }

  private openAssistantOverview(): void {
    this.dismissComposer();
    this.onNavigate({ page: 'assistant-overview', itemId: '', canShareConversation: this.canShareConversation() });
  }

  private currentChatAgent(): XopcChatAgent | undefined {
    const id = this.options.agentId || this.chat.agentId;
    return this.options.agents.find((item: XopcChatAgent): boolean => item.id === id);
  }

  private currentChatAgentName(): ResourceStr {
    const agent = this.currentChatAgent();
    if (agent) return agentDisplayName(agent);
    return this.options.agentName() || this.chat.agentId || 'Main';
  }

  private currentChatAgentNameText(): string {
    const label = this.currentChatAgentName();
    return typeof label === 'string'
      ? label
      : this.getUIContext().getHostContext()?.resourceManager.getStringSync(label) ?? '';
  }

  private currentChatAgentAppearance(): string {
    const agent = this.currentChatAgent();
    if (agent && this.assistant?.agentId === agent.id) return this.assistant.appearance;
    if (agent?.avatar?.startsWith('xopc:loopi:')) return agent.avatar.endsWith(':care') ? 'loopi-care' : 'loopi';
    return 'configured';
  }

  private currentChatModelParts(): XopcChatHeaderModelParts | undefined {
    if (!this.options.modelId && !this.options.selectedModel()) return undefined;
    const language = appSettings.effectiveLanguage();
    return chatModelSubtitleParts(
      this.options.modelName(language),
      this.options.selectedModel()?.thinking?.mode,
      this.options.thinkingLevel,
      this.options.isFastModeEnabled(),
      language,
    );
  }

  private currentChatModelSubtitle(): string {
    return this.currentChatModelParts()?.fullText ?? '';
  }

  private currentChatHeaderIdentity(): XopcChatHeaderIdentity {
    const agent = this.currentChatAgent();
    const agentId = agent?.id ?? (this.options.agentId || this.chat.agentId || 'main');
    const runtimeBadge = agent ? agentExternalRuntimeBadge(agent) : '';
    return chatHeaderIdentity(
      this.chat.title,
      this.chat.localDraft,
      agentId,
      this.options.defaultAgentId || 'main',
      this.currentChatAgentNameText(),
      runtimeBadge,
      this.currentChatModelParts(),
      appSettings.effectiveLanguage(),
    );
  }

  private currentContextStrip(): XopcChatContextStrip | undefined {
    if (this.assistantConversation) return undefined;
    return chatContextStrip(this.context.summary, this.scopedProjectName, appSettings.effectiveLanguage());
  }

  @Computed get headerIdentity(): XopcChatHeaderIdentity {
    return this.currentChatHeaderIdentity();
  }

  @Computed get headerContextStrip(): XopcChatContextStrip | undefined {
    return this.currentContextStrip();
  }

  private showsDraftQuickSetupCollar(): boolean {
    return !this.rootChat && !this.assistantConversation && !this.taskId && !this.embedded
      && !this.headerContextStrip && this.chat.localDraft && !this.chat.rows.length;
  }

  private desktopTargetNeedsAttention(): boolean {
    const state = this.desktopChatTarget?.deviceState ?? '';
    return state === 'offline' || state === 'authorization_required' || state === 'reselect';
  }

  private taskContextNeedsAttention(): boolean {
    const lower = (this.taskDetailItem?.displayStatus ?? this.taskDetailItem?.status ?? this.context.summary?.work.task?.status ?? '').trim().toLowerCase();
    return lower === 'waiting_user' || lower === 'failed';
  }

  private taskContextActive(): boolean {
    const lower = (this.taskDetailItem?.displayStatus ?? this.taskDetailItem?.status ?? this.context.summary?.work.task?.status ?? '').trim().toLowerCase();
    return lower === 'running' || lower === 'queued';
  }

  @Monitor('draft', 'chat.selectedId')
  syncAssistantIdeaSlotState(): void {
    if (this.activeIdeaSlotSession && !assistantIdeaHasSlots(this.draft)) {
      this.activeIdeaSlotSession = undefined;
    }
  }

  private consumePendingAssistantIdea(): void {
    const action = this.pendingAssistantIdeaAction;
    if (!action) return;
    this.pendingAssistantIdeaAction = undefined;
    if (action.kind === 'navigate' && action.href) {
      this.openAssistantIdeaHref(action.href);
    } else if (action.kind === 'directSend' && action.item) {
      void this.applyAssistantIdea(action.item, true);
    } else if (action.kind === 'prefill' && action.item) {
      void this.applyAssistantIdea(action.item, false);
    }
  }

  private isAssistantColdStart(): boolean {
    return this.assistantConversation
      && !this.chat.loading
      && this.chat.rows.length === 0
      && !this.chat.liveRow
      && !this.chat.runId;
  }

  private hasActiveAssistantIdeaSlots(): boolean {
    return this.assistantConversation
      && !!this.activeIdeaSlotSession
      && this.activeIdeaSlotSession.item.slots.length > 0
      && assistantIdeaHasSlots(this.draft);
  }

  private showsAssistantIdeasCollar(): boolean {
    if (!this.assistantConversation || this.embedded || this.showVoice || this.panelOpen) return false;
    if (this.chat.runId || this.chat.sending || this.prompt.prompt || this.chat.activeSecretRequest) return false;
    if (this.hasActiveAssistantIdeaSlots()) return true;
    return !this.composerFocused && this.draft.trim().length === 0;
  }

  private async applyAssistantIdea(item: AssistantIdeaItem, sendImmediately: boolean): Promise<void> {
    if (this.restoringDraft || !this.visible) return;
    await this.voice.cancel();
    if (this.disposed || !this.visible || this.restoringDraft) return;
    this.showVoice = false;
    this.setPanel(false);
    if (sendImmediately) {
      this.activeIdeaSlotSession = undefined;
      this.draft = item.prompt;
      this.cursor = item.prompt.length;
      this.pendingCaretOffset = -1;
      this.dismissComposer();
      await this.send();
      return;
    }
    const initialSlot = assistantIdeaInitialSlotIndex(item.prompt);
    const caret = assistantIdeaCaretOffset(item.prompt);
    this.draft = item.prompt;
    this.cursor = caret;
    this.pendingCaretOffset = caret;
    this.activeIdeaSlotSession = item.slots.length > 0 && assistantIdeaHasSlots(item.prompt)
      ? { item, slotIndex: Math.min(initialSlot, item.slots.length - 1) }
      : undefined;
    this.saveDraft();
    if (this.composerFocused) {
      this.editor.caretPosition(capabilityDisplayOffset(this.draftPresentation, caret));
    } else {
      this.focusComposerOnMount = true;
      this.focusMountedComposer();
    }
  }

  private applyAssistantIdeaSlotOption(option: string): void {
    const session = this.activeIdeaSlotSession;
    if (!session) return;
    const replaced = assistantIdeaReplaceSlot(this.draft, session.slotIndex, option, session.item.slots.length);
    this.draft = replaced.text;
    this.cursor = replaced.caretOffset;
    this.pendingCaretOffset = replaced.caretOffset;
    this.activeIdeaSlotSession = replaced.nextSlotIndex >= 0
      ? { item: session.item, slotIndex: replaced.nextSlotIndex }
      : undefined;
    this.saveDraft();
    if (this.composerFocused) {
      this.editor.caretPosition(capabilityDisplayOffset(this.draftPresentation, replaced.caretOffset));
    } else {
      this.focusComposerOnMount = true;
      this.focusMountedComposer();
    }
  }

  private openAssistantIdeaHref(href: string): void {
    this.dismissComposer();
    const tab = href.startsWith('/capabilities/') ? href.slice('/capabilities/'.length) : 'connections';
    this.onNavigate({ page: 'capabilities', itemId: tab || 'connections' });
  }

  private showsBottomContextCollar(): boolean {
    if (this.focusedStarterBinding && (this.focusedStarterBinding.projectName || this.focusedStarterBinding.evidenceCount > 0)) {
      return true;
    }
    if (this.assistantConversation) {
      return this.showsAssistantIdeasCollar();
    }
    if (this.embedded) return false;
    const hasSideChats = this.sessionSideChats.length > 0;
    const hasContent = (!!this.chat.selectedId && !this.chat.localDraft) || !!this.taskId || !!this.headerContextStrip || hasSideChats
      || !!this.desktopChatTarget?.deviceName || this.showsDraftQuickSetupCollar();
    if (!hasContent) return false;
    const hasAttention = !!this.headerContextStrip?.needsAttention
      || this.desktopTargetNeedsAttention()
      || (!!this.taskId && this.taskContextNeedsAttention())
      || (hasSideChats && this.sideChats.hasAttentionForParent(this.chat.selectedId));
    return !this.composerFocused || hasAttention;
  }

  @Computed get avatarRunStatus(): string {
    if (this.chat.runId || this.chat.sending) return '';
    if (this.chat.settledRunStatus) return this.chat.settledRunStatus;
    const last = this.chat.liveRow ?? this.chat.rows[this.chat.rows.length - 1];
    return last?.role === 'assistant' && last.runStatus === 'suspended' ? 'suspended' : '';
  }

  @Builder
  chatIdentityPill() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 6 }) {
        XopcAssistantAvatar({ extent: 24, activePage: this.activePage && !this.searchOpen && !this.sheetOpen,
          conversationId: this.chat.selectedId, agentId: this.options.agentId || this.chat.agentId,
          appearance: this.currentChatAgentAppearance(), avatarReference: this.currentChatAgent()?.avatar ?? '',
          waiting: !!this.prompt.prompt || !!this.chat.activeSecretRequest || this.avatarRunStatus === 'suspended',
          working: !!this.chat.runId || this.chat.sending, delivered: this.avatarRunStatus === 'success' || this.avatarRunStatus === 'completed' })
        Text(this.headerIdentity.primaryText)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.foreground)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1)
      }.constraintSize({ maxWidth: '100%' }).alignItems(VerticalAlign.Center).justifyContent(FlexAlign.Center)
    }
    .id(this.sessionChat ? 'session-chat-header-title' : 'chat-header-identity')
    .constraintSize({
      minHeight: 44,
      maxWidth: this.activeBrowserStatus && this.activeBrowserStatus.available && this.activeBrowserStatus.status !== 'ended'
        ? '42%'
        : '62%'
    })
    .padding({ left: 16, right: 16, top: 4, bottom: 4 })
    .borderRadius(22)
    .clip(true)
    .backgroundColor(this.colors.panel)
    .hitTestBehavior(HitTestMode.Default)
    .accessibilityText(this.headerIdentity.accessibilitySummary)
    .onClick((): void => { this.dismissComposer(); this.openSheet('actions'); })
  }

  @Builder
  assistantIdeasCollarChips() {
    XopcAssistantIdeasCollar({
      language: appSettings.effectiveLanguage(),
      isColdStart: this.isAssistantColdStart(),
      activeSlotSession: this.hasActiveAssistantIdeaSlots() ? this.activeIdeaSlotSession : undefined,
      onOpenSheet: (): void => {
        this.dismissComposer();
        this.setPanel(false);
        this.adaIdeasSheetOpen = true;
      },
      onSelectSlotOption: (option: string): void => {
        this.applyAssistantIdeaSlotOption(option);
      },
      onExitSlotSession: (): void => {
        this.activeIdeaSlotSession = undefined;
      },
    })
  }

  @Builder
  chatContextStripBar() {
    XopcChatContextStripBar({
      strip: this.headerContextStrip,
      onOpenContext: (): void => { this.dismissComposer(); this.openSheet('context'); },
    })
  }

  @Builder
  taskDetailsCollarChip() {
    XopcTaskDetailsCollarChip({
      taskItem: this.taskDetailItem,
      taskStatus: this.taskDetailItem?.displayStatus ?? this.taskDetailItem?.status ?? this.context.summary?.work.task?.status,
      projectTitle: this.context.summary?.work.project?.title,
      needsAttention: this.taskContextNeedsAttention(),
      isActive: this.taskContextActive(),
      actionBusy: this.taskActionBusy,
      onOpenTaskDetail: (): void => {
        this.dismissComposer();
        this.onNavigate({ page: 'task-detail', itemId: this.taskId });
      },
      onTaskAction: (action: string): void => {
        void this.handleTaskAction(action);
      },
    })
  }

  @Builder
  draftQuickSetupCollarChips() {
    XopcDraftQuickSetupCollarChips({
      agentId: this.options.agentId || this.chat.agentId,
      agentName: this.currentChatAgentName() || 'Main',
      appearance: this.currentChatAgentAppearance(),
      avatarReference: this.currentChatAgent()?.avatar ?? '',
      scopedProjectName: this.scopedProjectName,
      onOpenAgent: (): void => { this.dismissComposer(); this.openSheet('agent'); },
      onOpenProject: (): void => { this.dismissComposer(); this.openSheet('project'); },
    })
  }

  @Builder
  desktopTargetCollarChip() {
    XopcDesktopTargetCollarChip({
      target: this.desktopChatTarget,
      label: this.desktopTargetLabel(),
      needsAttention: this.desktopTargetNeedsAttention(),
      enabledAction: !this.desktopReselecting && !this.chat.sending && !this.chat.runId,
      onReselect: (): void => { void this.selectDesktopAgain(); },
    })
  }

  @Builder
  conversationHeader() {
    Column({ space: this.assistantConversation ? 4 : 0 }) {
      if (this.assistantConversation) {
        Stack({ alignContent: Alignment.Top }) {
          Row() {
            this.navigationButtons()
            Blank().layoutWeight(1)
            this.conversationActions()
          }.width('100%').padding({ left: 12, right: 12, top: 3 }).hitTestBehavior(HitTestMode.None)
          Button({ type: ButtonType.Circle }) {
            XopcAssistantAvatar({ extent: 62,
              activePage: this.activePage && !this.searchOpen && !this.sheetOpen,
              moodOverride: (this.prompt.prompt || this.chat.activeSecretRequest) ? 'care' : this.chat.runId || this.chat.sending ? 'work' : undefined,
              agentId: this.assistant?.agentId ?? '', appearance: this.assistant?.appearance ?? 'loopi',
              revision: this.assistant?.revision ?? 0 })
          }.id('chat-assistant-overview').width(62).height(62).padding(0).backgroundColor(this.colors.panel)
            .accessibilityText($r('app.string.assistant_overview_open'))
            .onClick((): void => { this.openAssistantOverview(); })
        }.width('100%').height(64).hitTestBehavior(HitTestMode.None)
        XopcAssistantChatActivity({ conversationId: this.chat.selectedId, displayName: this.assistant?.displayName ?? '',
          activePage: this.activePage && this.layout.foreground && !this.searchOpen && !this.sheetOpen
            && !this.chat.cachedHistory && !this.hasConnectionIssue(),
          reduceMotion: this.layout.reduceMotion, runId: this.chat.runId ?? '', refreshRevision: this.chat.auxiliaryRevision,
          promptId: this.prompt.prompt?.conversationId === this.chat.selectedId ? this.prompt.prompt?.id ?? '' : '',
          onOpenAttention: (): void => { this.openAssistantOverview(); },
          onOpenTask: (taskId: string): void => { this.dismissComposer(); this.onNavigate({ page: 'tasks', itemId: taskId }); } })
      } else if (this.isStandaloneDraft()) {
        Stack({ alignContent: Alignment.Center }) {
          Row({ space: 8 }) {
            this.navigationButtons()
            Blank().layoutWeight(1)
            this.continuousReadButton()
          }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 12, right: 12 }).alignItems(VerticalAlign.Center)
            .hitTestBehavior(HitTestMode.None)
          this.chatIdentityPill()
        }.width('100%').hitTestBehavior(HitTestMode.None)
      } else {
        Stack({ alignContent: Alignment.Center }) {
          Row({ space: 8 }) {
            this.navigationButtons()
            Blank().layoutWeight(1)
            this.conversationActions()
          }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 12, right: 12 }).alignItems(VerticalAlign.Center)
            .hitTestBehavior(HitTestMode.None)
          this.chatIdentityPill()
        }.width('100%').hitTestBehavior(HitTestMode.None)
      }
    }.id('chat-floating-header').width('100%')
      .alignItems(this.assistantConversation ? HorizontalAlign.Center : HorizontalAlign.Start)
      .padding({ top: this.chatTopInset + 8, bottom: 8 })
      .backgroundColor(Color.Transparent)
      .hitTestBehavior(HitTestMode.None)
      .onAreaChange((_previous: Area, current: Area): void => {
        const height = Number(current.height);
        if (height !== this.floatingHeaderHeight) this.floatingHeaderHeight = height;
      })
      .transition(xopcFadeTransition(XOPC_MOTION_MICRO_MS, this.layout.reduceMotion))
  }

  @Builder
  chatNetworkNotice() {
    Row({ space: 8 }) {
      SymbolGlyph(this.networkNotice === 'offline' ? $r('sys.symbol.exclamationmark_circle') : $r('sys.symbol.arrow_clockwise'))
        .fontSize(16).fontColor([this.colors.secondary]).accessibilityLevel('no')
      Column({ space: 2 }) {
        Text(this.networkNotice === 'offline' ? $r('app.string.chat_network_offline')
          : this.networkNotice === 'sync' ? $r('app.string.chat_sync_interrupted')
          : this.networkNotice === 'retry' ? $r('app.string.chat_gateway_unreachable') : $r('app.string.chat_network_reconnecting'))
          .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
        if (this.networkNotice === 'offline' || this.networkNotice === 'retry' ||
          (this.networkNotice === 'sync' && this.hasChatConnectionError)) {
          Text(this.networkNotice === 'offline' ? $r('app.string.chat_network_auto_resume') : $r('app.string.chat_network_auto_retry'))
            .fontSize(12).fontColor(this.colors.secondary)
        } else if (this.chat.cachedHistory) {
          Text($r('app.string.chat_cached_history')).fontSize(12).fontColor(this.colors.secondary)
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start).padding({ top: 8, bottom: 8 })
      if (this.networkNotice === 'retry' || this.networkNotice === 'sync') {
        Button({ type: ButtonType.Normal }) {
          Text(this.networkNotice === 'sync' ? $r('app.string.chat_retry_sync') : $r('app.string.chat_reconnect_now'))
            .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.accent)
        }.id('chat-network-retry').constraintSize({ minWidth: 44, minHeight: 44 }).padding({ left: 8, right: 8 })
          .borderRadius(this.colors.corner(10))
          .backgroundColor(Color.Transparent)
          .onClick((): void => {
            if (this.networkNotice === 'sync') void this.chat.retryHistory();
            else this.chat.reconnect();
          })
      }
    }.id('chat-network-notice').width('calc(100% - 24vp)').constraintSize({ minHeight: 44 }).padding({ left: 12, right: 4 })
      .borderRadius(this.colors.corner(14)).backgroundColor(this.colors.chat.card).margin({ top: 4 })
  }

  @Builder
  chatWorkspace() {
    Stack({ alignContent: Alignment.TopStart }) {
    Column() {
      if (this.showConnectionBanner) {
      Column() {
      if (this.hasConnectionIssue()) {
        Row({ space: 8 }) {
          Text(this.chat.connection === 'unauthorized' ? $r('app.string.connection_revoked')
            : this.chat.connection === 'client_update_required' ? $r('app.string.client_update_required')
            : this.chat.connection === 'gateway_update_required' ? $r('app.string.gateway_update_required')
            : this.chat.connection)
            .fontSize(12).fontColor(this.colors.secondary).layoutWeight(1)
          if (this.chat.connection === 'client_update_required' || this.chat.connection === 'gateway_update_required') {
            Button($r('app.string.refresh')).height(36).onClick((): void => { this.chat.reconnect(); })
          }
        }.width('100%').padding(8).alignItems(VerticalAlign.Center)
      }
      if (this.chat.error && !this.hasChatConnectionError) {
        Row({ space: 8 }) {
          Text(userErrorMessage(this.chat.error, 'generic')).fontSize(12).fontColor(this.colors.secondary).layoutWeight(1).maxLines(3)
          Button($r('app.string.refresh')).height(44).onClick((): void => { this.chat.retryHistory(); })
        }.padding({ left: 16, right: 16 })
      }
      }.width('100%').padding({ top: this.chatHeaderHeight })
        .onAreaChange((_previous: Area, current: Area): void => { this.connectionBannerHeight = Number(current.height); })
      }
      if (this.embedded && (this.showReadAloudPlayback || this.continuousReadSelected)) {
        Row() { this.continuousReadButton() }
          .width('100%').justifyContent(FlexAlign.End).padding({ left: 12, right: 12, bottom: 4 })
      }
      this.conversation()
      Column().width('100%').height(0)
        .bindSheet($$this.generatedVideoOpen, this.generatedVideoDrawer, xopcSheetOptions('large', {
          height: '88%',
          backgroundColor: this.colors.chat.canvas,
          onDisappear: (): void => { if (!this.generatedVideoOpen) this.generatedVideo = undefined; },
        }))
      Column().id('chat-image-editor-sheet-host').width('100%').height(0)
        .bindSheet($$this.imageEditorOpen, this.imageEditorSheet, xopcSheetOptions('medium', {
          height: '75%',
          dragBar: false,
        }))
      Column().id('chat-schedule-sheet-host').width('100%').height(0)
        .bindSheet($$this.scheduleSheetOpen, this.scheduleSheet, xopcSheetOptions('large', {
          backgroundColor: this.colors.surface,
          onDisappear: (): void => { this.scheduleSheetPrefill = undefined; },
        }))
      Column().id('chat-message-detail-sheet-host').width('100%').height(0)
        .bindSheet($$this.messageDetailOpen, this.messageDetailSheet, xopcSheetOptions('immersive', {
          backgroundColor: this.colors.panel,
        }))
      Column().id('chat-text-selection-sheet-host').width('100%').height(0)
        .bindSheet($$this.textSelectionOpen, this.textSelectionSheet, xopcSheetOptions('immersive', {
          backgroundColor: this.colors.panel,
          dragBar: false,
        }))
      Column().id('chat-side-chat-sheet-host').width('100%').height(0)
        .bindSheet(this.sideChatSheetVisible, this.sideChatSheetBuilder, xopcSheetOptions('immersive', {
          dragBar: true,
          keyboardAvoidMode: SheetKeyboardAvoidMode.RESIZE_ONLY,
          onDisappear: (): void => {
            if (this.activePage && !this.disposed && this.canOpenSideChat) {
              this.sideChats.collapseSheet();
            }
          },
        }))
      Column().id('chat-side-chat-quota-sheet-host').width('100%').height(0)
        .bindSheet(this.sideChatQuotaVisible, this.sideChatQuotaSheetBuilder, xopcSheetOptions('medium', {
          onDisappear: (): void => {
            if (this.activePage && !this.disposed && this.canOpenSideChat) {
              this.sideChats.closeQuotaSheet();
            }
          },
        }))
      Column().id('chat-memory-refs-sheet-host').width('100%').height(0)
        .bindSheet($$this.memoryRefsSheetOpen, this.memoryReferencesSheet, xopcSheetOptions('medium'))
      Column().id('chat-ada-ideas-sheet-host').width('100%').height(0)
        .bindSheet($$this.adaIdeasSheetOpen, this.adaIdeasSheetBuilder, xopcSheetOptions('large', {
          onDisappear: (): void => {
            if (!this.adaIdeasSheetOpen) {
              this.consumePendingAssistantIdea();
            }
          },
        }))
    }.width('100%').height('100%').backgroundColor(this.colors.chat.canvas)
      .bindSheet($$this.sheetOpen, this.optionsSheet, xopcSheetOptions('medium', { height: this.sheetHeight }))
    if (this.chatTopInset > 0) {
      Column().id('chat-status-bar-background').width('100%').height(this.chatTopInset).backgroundColor(this.colors.chat.canvas)
        .hitTestBehavior(HitTestMode.None).accessibilityLevel('no')
    }
    if (!this.embedded && !this.taskId && !this.starterOverlayVisible) {
      this.conversationHeader()
    }
    if (this.taskId) {
      XopcTaskChatHeader({
        taskId: this.taskId,
        topInset: this.chatTopInset,
        externalItem: this.taskDetailItem,
        projectTitle: this.context.summary?.work.project?.title ?? this.scopedProjectName,
        actionBusy: this.taskActionBusy,
        readAloudAction: () => { this.continuousReadButton(); },
        onClose: (): void => { this.onTaskClose(); },
        onOpenTaskDetail: (): void => {
          this.dismissComposer();
          this.onNavigate({ page: 'task-detail', itemId: this.taskId });
        },
        onTaskAction: (action: string): void => { void this.handleTaskAction(action); },
        onSearch: (): void => { this.openMessageSearch(); },
        onOptions: (): void => { this.openSheet('actions'); },
      })
    }
    if (this.pinPlayingMusic) {
      Row() { XopcMusicMiniPlayer({ sticky: true, onOpen: (): void => { this.dismissComposer(); } }) }
        .width('100%').justifyContent(FlexAlign.Center)
        .margin({ top: Math.max(this.chatHeaderHeight, this.showConnectionBanner ? this.connectionBannerHeight : 0) + 4 })
        .onAreaChange((_previous: Area, current: Area): void => { this.stickyMusicHeight = Number(current.height); })
        .hitTestBehavior(HitTestMode.Transparent)
    }
    if (this.activeMenuRow) {
      XopcMessageMenuOverlay({
        anchor: this.messageMenuAnchor,
        containerWidth: this.messageMenuContainerWidth,
        containerHeight: this.messageMenuContainerHeight,
        viewportTop: this.messageMenuViewportTop,
        viewportBottom: this.messageMenuViewportBottom,
        menuWidth: this.activeMenuRow.role === 'user' ? 248 : 256,
        estimatedHeight: this.estimatedMenuHeight(this.activeMenuRow),
        alignTrailing: this.activeMenuRow.role === 'user',
        tapPoint: this.messageMenuTapPoint,
        onDismiss: (): void => { this.inlineMoreMenuRowId = ''; },
        content: (): void => { this.activeMessageMenuContent(); },
      })
    }
    if (this.searchOpen) { this.messageSearchSheet() }
    }.id('chat-workspace-root').width('100%').height(LayoutPolicy.matchParent)
      .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], this.embedded || this.layout.systemTopInsetPx <= 0 ? [] : [LayoutSafeAreaEdge.TOP])
  }

  @Builder
  messageTimeSeparator(label: string, rowId: string, first: boolean) {
    if (label) {
      Row() {
        Text(label)
          .fontSize(12)
          .fontColor(this.colors.tertiary)
          .fontFeature('"tnum" 1')
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .id('chat-time-separator-' + rowId)
      .width('100%')
      .justifyContent(FlexAlign.Center)
      .padding({ left: 8, right: 8, top: first ? 0 : 4, bottom: 12 })
    }
  }

  @Builder
  messageDetailSheet() {
    XopcChatMessageDetailSheet({
      row: this.messageDetailRow,
      conversationId: this.chat.selectedId,
      skillLabels: this.skillLabels,
      reasoning: this.context.config?.activityDetail?.effective || 'on',
      timestampNowMs: this.timestampNowMs,
      activeSchedule: this.scheduleVm.schedule,
      draftSchedule: this.scheduleVm.draft,
      scheduleLoaded: this.scheduleVm.loaded,
      scheduleBusy: this.scheduleVm.busy,
      onActivateSchedule: (scheduleId: string): void => { void this.activateScheduleFromUi(scheduleId); },
      onEditSchedule: (prefill: XopcChatSchedulePrefill): void => {
        this.messageDetailOpen = false;
        this.openScheduleSheet('config', prefill);
      },
      onCancelSchedule: (scheduleId: string): void => { void this.cancelScheduleFromUi(scheduleId); },
      onNavigate: (route: XopcMobileRoute): void => { this.navigateFromMessageDetail(route); },
      onFillDraft: (text: string): void => { this.fillDraftFromMessageDetail(text); },
      onJumpToMessage: (messageId: string): void => {
        this.messageDetailOpen = false;
        this.jumpToQuotedMessage(messageId);
      },
      onSelectText: (): void => {
        const row = this.messageDetailRow;
        const text = row.role === 'assistant' ? chatAnswerText(row) : (capabilityText(row.text, this.skillLabels).text || row.text);
        this.messageDetailOpen = false;
        this.openTextSelection(text, row.id, row.role === 'assistant' && !row.live);
      },
      onClose: (): void => { this.messageDetailOpen = false; },
    })
  }

  @Builder
  textSelectionSheet() {
    XopcChatTextSelectionSheet({
      source: this.textSelectionSource,
      canAskInSideChat: this.textSelectionCanSideChat,
      onAskInSideChat: (snippet: string): void => {
        const trimmed = snippet.trim();
        if (trimmed) {
          void this.launchNewSideChat([{
            id: 'sel-' + this.textSelectionMessageId + '-' + Date.now().toString(),
            type: 'text',
            messageId: this.textSelectionMessageId,
            text: trimmed,
          }]);
        }
      },
      onClose: (): void => { this.textSelectionOpen = false; },
    })
  }

  @Builder
  imageEditorSheet() {
    XopcChatImageEditorSheet({
      attachments: this.attachments,
      targetIndex: this.imageEditorIndex,
      onApply: (index: number, edited: XopcChatAttachment): void => { this.handleImageEditorApplied(index, edited); },
      onClose: (): void => { this.imageEditorOpen = false; },
    })
  }

  private canShareConversation(): boolean {
    return !!this.chat.selectedId && this.chat.rows.some((row: XopcChatRow): boolean => row.role === 'user' || row.role === 'assistant');
  }

  private openMessageSearch(): void {
    this.dismissComposer();
    this.searchOpen = true;
  }

  private closeMessageSearch(): void {
    this.searchOpen = false;
  }

  @Builder
  messageSearchSheet() {
    XopcChatMessageSearchSheet({
      rows: this.presentationRows,
      conversationId: this.chat.selectedId,
      skillLabels: this.skillLabels,
      timestampNowMs: this.timestampNowMs,
      hasOlder: this.chat.hasOlder,
      loading: this.chat.loading,
      topInset: this.chatTopInset,
      onSelectRow: (row: XopcChatRow): void => { this.jumpToQuotedMessage(row.id); },
      onLoadOlder: (): void => { void this.chat.loadHistory(true); },
      onClose: (): void => { this.closeMessageSearch(); },
    })
  }

  @Builder
  scheduleSheet() {
    XopcChatScheduleSheet({
      model: this.scheduleVm,
      options: this.options,
      conversationId: this.chat.selectedId,
      initialTab: this.scheduleSheetTab,
      prefill: this.scheduleSheetPrefill,
      skillLabels: this.skillLabels,
      onClose: (): void => { this.scheduleSheetOpen = false; },
    })
  }

  @Builder
  adaIdeasSheetBuilder() {
    XopcAssistantIdeasSheet({
      language: appSettings.effectiveLanguage(),
      isColdStart: this.isAssistantColdStart(),
      onClose: (): void => { this.adaIdeasSheetOpen = false; },
      onPrefill: (item: AssistantIdeaItem): void => { this.pendingAssistantIdeaAction = { kind: 'prefill', item }; },
      onDirectSend: (item: AssistantIdeaItem): void => { this.pendingAssistantIdeaAction = { kind: 'directSend', item }; },
      onNavigate: (href: string): void => { this.pendingAssistantIdeaAction = { kind: 'navigate', href }; },
    })
  }

  @Builder
  optionsSheet() {
    if (this.sheetMode === 'share') {
      XopcConversationShare({ conversationId: this.chat.selectedId, onClose: (): void => { this.sheetOpen = false; } })
    } else if (['context', 'project', 'environment', 'directory', 'references'].includes(this.sheetMode)) {
      XopcChatContext({ model: this.context, initialMode: this.sheetMode, initialReferenceKind: this.referenceKind, refs: this.refs,
        onMode: (mode: string): void => { this.sheetMode = mode; },
        onScope: (projectId: string | null, mode?: string): void => { this.newConversation(this.options.agentId, projectId, mode); },
        onReference: (item: XopcReferenceItem): void => { this.addReference(item); },
        onClose: (): void => { this.sheetOpen = false; }, onRetry: (): void => { this.context.load(this.chat.selectedId); } })
    } else {
    XopcChatOptions({ skillLabels: this.skillLabels, model: this.options, mode: this.sheetMode, assistant: this.assistantConversation, assistantRecord: this.assistant,
      conversationTitle: this.chat.title,
      contextSummary: this.contextMenuSummary(),
      canShare: this.canShareConversation(),
      onShare: (): void => { this.sheetMode = 'share'; },
      showSchedule: this.canManageSchedule,
      scheduleSummary: this.scheduleOptionsSummary(),
      onSchedule: (): void => { this.sheetOpen = false; this.openScheduleSheet('config'); },
      thinkingBusy: this.chat.sending || !!this.chat.runId,
      onSearch: (): void => { this.sheetOpen = false; this.openMessageSearch(); },
      onContext: (): void => { this.sheetMode = 'context'; },
      onMode: (mode: string): void => { this.sheetMode = mode; }, onClose: (): void => { this.sheetOpen = false; },
      onRetry: (): void => { this.options.load(this.chat.selectedId, this.chat.agentId); },
      hasProjectWorkspace: !!(this.context.summary?.work.project?.id && this.context.summary?.environment),
      canHandoff: this.canHandoffConversation(),
      onAgentInProject: (agentId: string, projectId: string): void => {
        this.saveDraft();
        this.sheetOpen = false;
        void this.newConversation(agentId, projectId, 'local_checkout');
      },
      onAgent: (id: string): void => {
        this.saveDraft();
        if (id === this.assistant?.agentId) {
          this.sheetOpen = false;
          this.onOpenAssistant();
        } else {
          void this.switchAgent(id);
        }
      }, onNewChat: (): void => {
        if (this.automationSetup) return;
        if (!this.assistantConversation) {
          const currentAgent = this.options.agentId || this.chat.agentId || 'main';
          const currentProject = this.context.summary?.work.project?.id || this.chat.projectId || null;
          void this.newConversation(currentAgent, currentProject);
          return;
        }
        this.sheetOpen = false;
        this.onNewOrdinaryChat();
      },
      onFiles: (): void => { this.sheetOpen = false; this.onNavigate({ page: 'session-files', itemId: this.chat.selectedId }); } })
    }
  }
}
