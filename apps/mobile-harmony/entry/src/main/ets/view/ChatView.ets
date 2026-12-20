import { capabilityText, capabilityDisplayOffset, capabilityWireOffset, editCapabilityText, XopcCapabilityText } from '../common/capabilityText';
import { loadDesktopChatTarget, reselectDesktopChatTarget, XopcDesktopChatTarget } from '../repository/deviceConnectionsRepository';
import { XopcConversationShare } from './ConversationShare';
import { LengthMetrics, SymbolGlyphModifier } from '@kit.ArkUI';
import { xopcConfirmDialog, xopcHandoffDialog, xopcSheetOptions, xopcToast } from '../common/dialogActions';
import { XOPC_MOTION_EXIT_MS, XOPC_MOTION_MICRO_MS, XOPC_MOTION_STANDARD_MS, xopcFadeTransition, xopcMotionDuration, xopcStandardCurve, xopcWithMotion } from '../common/motionTokens';
import { SEGMENTED_PAGE_TAP_SLOP_VP, XopcSegmentedTabs } from './SegmentedTabs';
import { XopcTaskChatHeader } from './TaskChatHeader';
import { XopcChatRenderKeys } from '../common/chatRenderKeys';
import type { XopcAgentReaction } from '../model/chat';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { userErrorMessage } from '../common/userError';
import { voiceInputErrorMessage } from '../common/voiceInputError';
import { XopcTransientNotice } from '../common/transientNotice';
import { chatDraftIntake, XopcChatDraftIntake } from '../service/chatDraftIntake';
import { XopcChatViewModel } from '../viewmodel/chatViewModel';
import { XopcConversationMcpAction } from './ConversationMcpAction';
import { XopcChatRow, XopcChatAttachment, XopcChatBlock, XopcContextRef, XopcReferenceItem,
  XopcHistoryMedia, XopcArtifact, XopcChatAgent, XopcHostDirectory,
  XopcSecretRequestView, XopcSecretSubmission, XopcSessionItem } from '../model/chat';
import { XopcChatMessageContent } from './ChatMessageContent';
import { XopcChatStepsView } from './ChatStepsView';
import { chatHasRunningTool, chatStageStatus } from '../common/chatLiveActivity';
import { CHAT_ACTION_PANEL_CLOSE_MS, CHAT_ACTION_PANEL_OPEN_MS, XopcChatActionPanel } from './ChatActionPanel';
import { newSessionPreferences } from '../service/newSessionPreferences';
import { chatAnswerText, chatAnswerStarted, chatAttachments, chatDeliveries } from '../common/chatRichContent';
import { formatScheduleCadence, formatScheduleStatusLabel } from '../common/chatScheduleHelpers';
import { XopcChatSchedulePrefill } from '../model/chatSchedule';
import { XopcChatScheduleViewModel } from '../viewmodel/chatScheduleViewModel';
import { XopcChatScheduleDock } from './ChatScheduleDock';
import { XopcChatScheduleSheet } from './ChatScheduleSheet';
import { extractMarkdownCodeBlocks } from '../common/chatDisplay';
import { XopcChatMediaView } from './ChatMediaView';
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
import { XopcChatMenuTouch } from './ChatSelectableText';
import { shareSelectedChatText } from '../service/chatMediaShare';
import { pickChatPhoto, pickChatPhotoUris } from '../service/chatPhotoPicker';
import { XopcChatPromptViewModel } from '../viewmodel/chatPromptViewModel';
import { XopcConnectionWaitViewModel } from '../viewmodel/connectionWaitViewModel';
import { XopcChatPrompt } from './ChatPrompt';
import { XopcSecretRequestCard } from './SecretRequestCard';
import { XopcChatBrowserActivityCard, XopcFloatingBrowserBar } from './BrowserTakeoverBanner';
import { BrowserLiveStatus } from '../common/browserLiveCoordinate';
import { browserLiveController, XopcBrowserLiveController } from '../service/browserLiveAccess';
import { XopcChatConnectionWait } from './ChatConnectionWait';
import { chatReadAloud, XopcChatReadAloud } from '../service/chatReadAloud';
import { chatSessionCache } from '../service/chatSessionCache';
import { XopcChatDrafts } from '../service/chatDrafts';
import { gatewaySession } from '../service/gatewaySession';
import { XopcChatPaletteViewModel } from '../viewmodel/chatPaletteViewModel';
import { XopcPaletteItem } from '../common/composerTokens';
import { COMPOSER_ADD_ACTION_SIZE_VP, COMPOSER_INPUT_MIN, COMPOSER_INPUT_MAX, COMPOSER_TOOL_SIZE,
  ROOT_COMPOSER_VERTICAL_PADDING_VP,
  ROOT_DOCK_CONTROL_HEIGHT_VP, ROOT_DOCK_HORIZONTAL_PADDING_VP, ROOT_DOCK_KEYBOARD_SPACING_VP, ROOT_DOCK_TOP_PADDING_VP,
  composerExpanded, composerHasPayload } from '../common/composerLayout';
import { XOPC_RADIUS_COMPOSER } from '../common/designTokens';
import { XopcChatDraft } from '../service/chatDrafts';
import { shareIntake } from '../service/shareIntake';
import { voiceCall, XopcVoiceCall } from '../service/voiceCall';
import { resolveVoiceRecordingDestination, XopcVoiceRecordingDestination } from '../common/voiceRecordingGesture';
import { seedChatMediaCache } from '../service/chatMedia';
import { advanceAssistantAudio, latestAssistantAudio, XopcAssistantAudioState } from '../common/assistantAudioAutoplay';
import { assistantAudioAutoplay } from '../service/assistantAudioAutoplay';
import { editChatImageAttachment } from '../service/chatImageEditing';
import { chatMessageNeedsPreview, chatMessagePreviewEligible, latestChatMessageId } from '../common/chatMessagePreview';
import { CHAT_MESSAGE_MAX_WIDTH, chatPlainAssistantBubbleText, chatTextBubbleWidth } from '../common/chatBubbleLayout';
import { CHAT_MESSAGE_TAP_SLOP_VP, CHAT_SIDEBAR_PAN_DISTANCE_VP, CHAT_SIDEBAR_PAN_TAG,
  canStartChatSidebarPan } from '../common/chatSidebarGesture';
import { MARKDOWN_HORIZONTAL_SCROLL_ID_PREFIX } from '../common/markdownLayout';
import { browserActivityMessageId, chatPresentationRows } from '../common/chatPresentation';
import { chatTimeSeparatorLabel, formatChatTimeSeparator } from '../common/chatTime';
import { XOPC_DOCK_FADE_HEIGHT_VP, XopcBrandLoading, xopcDockGradient } from './MobileComponents';
import { XopcAssistantRecord, XopcAssistantReadTarget, XopcAssistantUnreadSnapshot } from '../model/assistant';
import { XopcAssistantAvatar } from './AssistantAvatar';
import { XopcAssistantChatActivity } from './AssistantChatActivity';
import { agentDisplayName, agentExternalRuntimeBadge } from '../common/agentPresentation';
import {
  chatContextStrip,
  chatHeaderIdentity,
  chatModelSubtitleParts,
  localizedTaskPhase,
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
import { XopcSideChatSheet } from './SideChatSheet';

interface XopcChatReadingAnchor { rowId: string; offset: number; }
const chatReadingAnchors: Map<string, XopcChatReadingAnchor> = new Map<string, XopcChatReadingAnchor>();
let readAloudOwnerSequence: number = 0;



interface XopcChatMessageMenuAction {
  id: string;
  label: Resource;
  symbol: Resource;
  enabled: boolean;
}

interface XopcGeneratedMediaReply {
  replyId: string;
}

@ComponentV2
export struct XopcChatView {
  @Local generatedMedia: XopcGeneratedMediaViewModel = new XopcGeneratedMediaViewModel();
  @Local browserLive: XopcBrowserLiveController = browserLiveController;
  @Local sideChats: XopcSideChatStore = sideChatStore;
  @Local generatedVideo?: XopcGeneratedMediaCard;
  @Local generatedVideoOpen: boolean = false;
  @Local pinPlayingMusic: boolean = false;
  @Local pinActiveBrowser: boolean = false;
  @Local generatedMusic: XopcGeneratedMusicPlayback = generatedMusicPlayback;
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
  @Computed get browserActivityAnchor(): string | undefined {
    return browserActivityMessageId(this.presentationRows, this.activeBrowserStatus?.runId);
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
  @Local searchQuery: string = '';
  @Local searchCategory: string = 'messages';
  private searchInput: TextInputController = new TextInputController();
  @Computed get chatTopInset(): number {
    return this.embedded ? 0 : this.getUIContext().px2vp(this.layout.systemTopInsetPx);
  }
  @Computed get assistantConversation(): boolean {
    return !this.sessionChat && this.assistant?.state === 'ready' && this.chat.selectedId === this.assistant.conversationId;
  }
  @Local floatingHeaderHeight: number = 0;
  @Local connectionBannerHeight: number = 0;
  @Computed get networkNotice(): string {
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

  @Computed get proactiveStarterEligible(): boolean {
    return !this.assistantConversation && !this.taskId && !this.embedded && !this.automationSetup
      && !this.chat.loading && !this.chat.rows.length && !this.chat.liveRow && !this.chat.runId
      && !this.generatedMediaGroups.size && !this.chat.answeredSecretRequests.length;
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
      && !this.editingTurnId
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
  @Local imageEditorRotation: number = 0;
  @Local imageEditorAspect: string = 'original';
  @Local imageEditorBusy: boolean = false;
  @Local imageEditorError: string = '';
  @Local messageDetailOpen: boolean = false;
  @Local messageDetailRow: XopcChatRow = { id: '', role: 'assistant', text: '' };
  @Local messageDetailContentReady: boolean = false;
  private messageDetailContentTimer: number = -1;
  @Local selectingMessageId: string = '';
  private pendingUserMenuAction: string = '';
  private pendingAssistantMenuAction: string = '';
  private assistantMenuTouch: XopcChatMenuTouch = { rowId: '', x: 0, y: 0 };
  @Local selectionOrigin: XopcChatMenuTouch = { rowId: '', x: 0, y: 0 };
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
    .bindContextMenu(this.sideChatCollarMenu(entry), ResponseType.LongPress)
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
    if (this.chat.runId && row.live) {
      actions.push({
        id: 'stop',
        label: $r('app.string.stop'),
        symbol: $r('sys.symbol.xmark_circle'),
        enabled: !this.chat.stopping,
      });
      return actions;
    }
    const answer = chatAnswerText(row);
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
    if (extractMarkdownCodeBlocks(answer)) actions.push({ id: 'copy-code', label: $r('app.string.chat_copy_code'), symbol: $r('sys.symbol.doc_plaintext'), enabled: true });
    return actions;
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
  @Computed get attachmentPreviews(): XopcHistoryMedia[] {
    return this.attachments.map((file: XopcChatAttachment, index: number): XopcHistoryMedia => {
      const media: XopcHistoryMedia = { id: 'draft:' + index, name: file.name, type: file.type, mimeType: file.mimeType, size: file.size,
        uri: file.uri || '', data: file.data, workspaceRelativePath: file.workspaceRelativePath };
      return chatAttachments([media], media.id)[0] || media;
    });
  }
  @Local atBottom: boolean = true;
  @Local showJumpBottom: boolean = false;
  private scrolledTowardLatest: boolean = false;
  private jumpingToBottom: boolean = false;
  @Local bottomRegionHeight: number = 0;
  private messageViewportHeight: number = 0;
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
    this.drafts.save(this.draftScope, { text: this.draft, refs: this.refs, files: this.attachments, intakeReceipts: this.intakeReceipts })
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
      || this.draft.length > 0 || this.attachments.length > 0 || this.refs.length > 0 || !!this.editingTurnId) return;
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

  @Monitor('draft', 'refs', 'attachments')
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
    this.starterDeckState = 'collapsed';
    this.focusedStarterCard = undefined;
    try {
      const saved = await this.drafts.read(scope);
      if (generation !== this.draftGeneration) return;
      if (saved) { this.draft = saved.text; this.refs = saved.refs; this.attachments = saved.files; this.intakeReceipts = saved.intakeReceipts ?? []; }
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

  @Monitor('chat.rows', 'chat.liveRow', 'chat.liveActivityRow', 'chat.streaming', 'chat.thinking', 'chat.tool', 'chat.loading', 'generatedMediaGroups', 'activePage')
  onMessageChange(): void {
    this.renderKeys.update(this.chat.selectedId, this.chat.rows, this.chat.liveRow);
    this.updateJumpButton();
    if (!this.visible || !this.activePage || (!this.atBottom && !this.initialScrollPending)
      || this.loadingOlder || (this.chat.loading && !this.chat.cachedHistory)) return;
    if (this.scrollTimer !== -1) return;
    const conversationId = this.chat.selectedId;
    const delayMs = this.initialScrollPending && this.initialScrollAttempts === 0 ? 0 : 16;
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
  private updateJumpButton(): void {
    if (!this.visible || !this.messageViewportHeight || this.initialScrollPending) return;
    if (this.atBottom || this.isLatestVisible()) {
      this.scrolledTowardLatest = false;
      this.showJumpBottom = false;
      return;
    }
    this.showJumpBottom = this.scrolledTowardLatest === true;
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
    // Keyboard resize changes the viewport without changing any message rows.
    if (Number(previous.height) !== Number(current.height) || Number(previous.width) !== Number(current.width)) {
      this.onMessageLayoutChange();
    }
  }
  private followAfterSend(): void {
    this.resetMessagePosition();
    this.saveReadingPosition();
    this.onMessageChange();
  }
  private onMessageRowLayoutChange(rowId: string, previous: Area, current: Area): void {
    if (Number(previous.height) !== Number(current.height) &&
      rowId === this.presentationRows[this.presentationRows.length - 1]?.id) this.onMessageChange();
  }
  private onMessageScrollSource(source: ScrollSource): void {
    this.messageScrollFromUser = source === ScrollSource.DRAG || source === ScrollSource.FLING
      || source === ScrollSource.OTHER_USER_INPUT || source === ScrollSource.SCROLL_BAR || source === ScrollSource.SCROLL_BAR_FLING;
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
      } else if (action === 'edit') { this.fillMessageDraft(row); }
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
    return !row.text && this.userVoiceMessage(row);
  }

  private userBubbleWidth(row: XopcChatRow): string {
    if (this.userVoiceOnly(row)) return '132vp';
    const displayText = capabilityText(row.text, this.skillLabels).text;
    const payloadCount = (row.media?.length || 0) + (row.refs?.length || 0);
    if (this.userVoiceMessage(row)) return chatTextBubbleWidth(displayText, 180);
    if (payloadCount > 1) return chatTextBubbleWidth(displayText, 264);
    if (row.media?.length === 1 && row.media[0].mimeType.startsWith('image/')) return chatTextBubbleWidth(displayText, 148);
    if (payloadCount === 1) return chatTextBubbleWidth(displayText, 220);
    return chatTextBubbleWidth(displayText, 44);
  }

  private assistantBubbleWidth(row: XopcChatRow): string {
    const text = chatPlainAssistantBubbleText(row);
    if (!text) return '100%';
    const context = this.getUIContext();
    const measured = context.getMeasureUtils().measureText({ textContent: text, fontSize: 16 });
    return Math.max(44, Math.ceil(context.px2vp(measured)) + 30) + 'vp';
  }

  private openMessageDetail(row: XopcChatRow): void {
    if (this.messageDetailContentTimer !== -1) clearTimeout(this.messageDetailContentTimer);
    this.messageDetailContentReady = false;
    this.messageDetailRow = row;
    this.messageDetailOpen = true;
  }

  private navigateChatRoute(route: XopcMobileRoute): void {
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
    this.imageEditorIndex = index; this.imageEditorRotation = 0; this.imageEditorAspect = 'original';
    this.imageEditorError = ''; this.imageEditorOpen = true;
  }

  private async applyImageEditor(): Promise<void> {
    const index = this.imageEditorIndex;
    if (this.imageEditorBusy || index < 0 || index >= this.attachments.length) return;
    if (this.imageEditorRotation === 0 && this.imageEditorAspect === 'original') { this.imageEditorOpen = false; return; }
    this.imageEditorBusy = true; this.imageEditorError = '';
    try {
      const edited = await editChatImageAttachment(this.attachments[index], this.imageEditorRotation, this.imageEditorAspect);
      validateAttachmentSize(edited.size, this.attachments.filter((_file: XopcChatAttachment, i: number): boolean => i !== index));
      this.attachments = this.attachments.map((file: XopcChatAttachment, i: number): XopcChatAttachment => i === index ? edited : file);
      this.imageEditorOpen = false;
    } catch (error) { this.imageEditorError = (error as Error).message; }
    finally { this.imageEditorBusy = false; }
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
    if (this.activePage && this.layout.foreground) void this.sideChats.syncAll();
    this.onStarterScopeChange();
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
    shareIntake.readLiveDraft = (): XopcChatDraft => ({ text: this.draft, files: this.attachments, refs: this.refs, intakeReceipts: this.intakeReceipts });
    shareIntake.applyLiveDraft = (draft: XopcChatDraft): void => {
      this.draft = draft.text; this.attachments = draft.files; this.intakeReceipts = draft.intakeReceipts ?? []; this.cursor = this.draft.length;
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

  private observeDesktopTarget(): void {
    clearTimeout(this.desktopTargetTimer);
    this.desktopChatTarget = undefined;
    const epoch = ++this.desktopTargetEpoch;
    if (this.activePage && this.chat.selectedId && !this.embedded && !this.taskId) {
      void this.refreshDesktopTarget(this.chat.selectedId, epoch);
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
    if (this.layout.foreground && this.activePage) { this.chat.resume(); this.connectionWait.onReturn(); this.scheduleVm.resume(); }
    else { this.chat.pause(); this.connectionWait.pause(); this.scheduleVm.pause(); }
    this.syncBrowserLiveObservation();
    if (this.activePage && this.layout.foreground) {
      void this.sideChats.syncAll();
      this.onStarterScopeChange();
    }
  }
  @Monitor('activePage')
  onActivityChange(): void {
    if (!this.activePage) { this.composerNotice.clear(); this.selectingMessageId = ''; }
    this.visible = this.activePage;
    if (!this.activePage) { clearTimeout(this.scrollTimer); this.scrollTimer = -1; }
    if (!this.activePage) { clearTimeout(this.composerFocusTimer); this.focusComposerOnMount = false; this.saveDraft(); this.palette.close(); this.voiceHeld = false; this.voiceDestination = 'send'; this.voice.cancel(); this.setPanel(false); this.sheetOpen = false; this.scheduleSheetOpen = false; this.options.pause(); this.prompt.pause(); this.connectionWait.pause(); this.scheduleVm.pause(); this.chat.deactivate(); }
    else { this.bindBack(); this.chat.activate(); this.onHistoryReady(); this.onMessageChange(); this.options.resume(); this.prompt.resume(); if (this.layout.foreground) { this.connectionWait.onReturn(); this.scheduleVm.resume(); void this.sideChats.syncAll(); } }
    this.syncBrowserLiveObservation();
    if (this.activePage && this.layout.foreground) void this.sideChats.syncAll();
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
  aboutToDisappear(): void { if (this.sideChatSheetVisible) this.sideChats.collapseSheet(); if (this.sideChatQuotaVisible) this.sideChats.closeQuotaSheet(); clearTimeout(this.desktopTargetTimer); this.desktopTargetEpoch++; this.generatedMedia.stop(); this.composerNotice.clear(); this.visible = false; this.disposed = true; this.browserLive.setObservedConversation('', false, false); clearTimeout(this.composerFocusTimer); clearTimeout(this.intakeTimer); clearTimeout(this.scrollTimer); this.scrollTimer = -1; clearTimeout(this.draftTimer); this.saveDraft(); this.draftGeneration++; this.palette.dispose(); this.setPanel(false); this.prompt.dispose(); this.connectionWait.dispose(); this.scheduleVm.dispose(); this.context.dispose(); this.options.dispose(); this.chat.dispose(); this.voiceHeld = false; this.voiceDestination = 'send'; this.voice.cancel(); this.reader.leaveForeground(this.readAloudOwner); this.attachments = []; }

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
            ? `首条消息将把本对话摘要提供给外部 ${runtimeBadge} 运行时。`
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
    const text = this.draft; const files = this.attachments; const refs = this.refs; const id = this.chat.selectedId;
    if (this.editingTurnId) {
      const replaced = await this.chat.replaceLatest(this.editingTurnId, text, files, refs);
      if (replaced) { this.cancelEditing(); this.options.refreshPreparation(); }
      return;
    }
    const sent = await this.chat.send(text, files, refs, (): void => {
      if (this.focusedStarterCard) this.completeFocusedStarterOnSend();
      this.followAfterSend();
      if (this.draft === text) this.draft = '';
      this.pendingCaretOffset = -1;
      if (this.attachments === files) this.attachments = [];
      if (this.refs === refs) this.refs = [];
      this.palette.close(); this.saveDraft(); this.setPanel(false);
    });
    if (sent && this.visible && id === this.chat.selectedId) this.options.refreshPreparation();
  }
  private async restoreQueuedDraft(id: string): Promise<void> {
    const item = this.chat.failedQueued(id);
    const scope = this.draftScope;
    if (!item || !scope || this.restoringDraft || this.draft || this.refs.length || this.attachments.length || this.editingTurnId) return;
    clearTimeout(this.draftTimer);
    this.draft = item.text;
    this.refs = item.refs.slice();
    this.attachments = item.attachments.slice();
    try {
      await this.drafts.save(scope, { text: this.draft, refs: this.refs, files: this.attachments, intakeReceipts: this.intakeReceipts });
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
      this.chat.send('', [attachment], [], (): void => {
        accepted = true; this.followAfterSend();
      });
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
    this.voiceDestination = resolveVoiceRecordingDestination(point.windowX - this.voiceStartX,
      point.windowY - this.voiceStartY, this.voiceDestination);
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
    const minutes = Math.floor(this.voice.seconds / 60).toString().padStart(2, '0');
    const seconds = (this.voice.seconds % 60).toString().padStart(2, '0');
    return minutes + ':' + seconds;
  }

  private voiceHoldHint(): ResourceStr {
    if (this.voiceFinishing || (!this.voiceHeld && this.voice.busy)) return $r('app.string.voice_working');
    if (this.voice.state === 'preparing') return $r('app.string.voice_preparing');
    if (this.voiceDestination === 'cancel') return $r('app.string.voice_release_cancel');
    if (this.voiceDestination === 'text') return $r('app.string.voice_release_text');
    if (this.voice.state === 'recording') return $r('app.string.voice_release_send');
    return $r('app.string.voice_hold_to_speak');
  }

  private focusMountedComposer(): void {
    if (!this.focusComposerOnMount) return;
    clearTimeout(this.composerFocusTimer);
    this.composerFocusTimer = setTimeout((): void => {
      if (this.visible && !this.disposed && !this.showVoice && !this.sheetOpen && !this.panelOpen) {
        try {
          const pending = this.pendingCaretOffset;
          const targetOffset = pending >= 0
            ? capabilityDisplayOffset(this.draftPresentation, Math.max(0, Math.min(pending, this.draft.length)))
            : this.draftPresentation.text.length;
          this.getUIContext().getFocusController().requestFocus('chat-composer');
          this.editor.caretPosition(targetOffset);
          this.focusComposerOnMount = false; this.composerFocusAttempts = 0;
          if (pending >= 0 && this.composerFocused) this.pendingCaretOffset = -1;
        } catch (_) {
          this.composerFocusAttempts++;
          if (this.composerFocusAttempts < 4) this.focusMountedComposer();
          else { this.focusComposerOnMount = false; this.composerFocusAttempts = 0; }
        }
      }
    }, 50);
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
      SymbolGlyph(this.panelOpen ? $r('sys.symbol.xmark') : $r('sys.symbol.plus'))
        .fontSize(22).fontColor([this.colors.light && !this.panelOpen ? this.colors.secondary : this.colors.foreground])
    }.id('chat-composer-actions').width(COMPOSER_ADD_ACTION_SIZE_VP).height(COMPOSER_ADD_ACTION_SIZE_VP).padding(0)
      .backgroundColor(Color.Transparent).accessibilityText(this.panelOpen ? $r('app.string.close') : $r('app.string.add_attachment'))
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
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.arrow_up')).fontSize(22).fontColor([this.colors.chat.onAction])
        }.id('chat-send').width(COMPOSER_TOOL_SIZE).height(COMPOSER_TOOL_SIZE).padding(0)
          .backgroundColor(this.colors.chat.action).responseRegion({ x: -4, y: -4, width: 44, height: 44 })
          .accessibilityText($r('app.string.send'))
          .enabled(!!this.chat.selectedId && !this.chat.loading && !this.pickingAttachment
            && this.voice.state === 'idle' && !this.voice.busy && !this.options.saving
            && (this.chat.connection === 'connected' ? !this.chat.cachedHistory && !this.options.loading && !!this.options.modelId
              : !this.editingTurnId && this.chat.canQueue(this.draft)))
          .onClick((): void => { void this.send(); })
      }
    }
  }

  @Builder
  skeleton() {
    Column({ space: 16 }) {
      ForEach([0, 1, 2, 3], (index: number) => {
        Column() {}.width(index % 2 === 0 ? '90%' : '70%').height(64).borderRadius(this.colors.corner(12))
          .backgroundColor(this.colors.panel)
      }, (index: number): string => index.toString())
    }.width('100%').padding({ top: 16 + this.overlayHeaderHeight, left: 16, right: 16, bottom: 16 })
      .alignItems(HorizontalAlign.Start)
  }

  @Builder
  userMessageMenu(row: XopcChatRow) {
    Menu() {
      MenuItem({ content: $r('app.string.chat_copy') })
        .onClick((): void => { this.pendingUserMenuAction = 'copy'; })
      MenuItem({ content: !this.chat.runId && this.isLatestUser(row) && row.turnId
        ? $r('app.string.chat_edit_latest') : $r('app.string.chat_reuse') })
        .onClick((): void => { this.pendingUserMenuAction = 'edit'; })
    }
  }

  private beginMessageMenu(): void {
    this.pauseAutomaticScroll();
    this.selectingMessageId = '';
    this.pendingUserMenuAction = '';
    this.pendingAssistantMenuAction = '';
  }

  private finishUserMenu(row: XopcChatRow): void {
    const action = this.pendingUserMenuAction;
    this.pendingUserMenuAction = '';
    if (action) void this.messageAction(action, row);
  }

  private finishAssistantMenu(row: XopcChatRow): void {
    const action = this.pendingAssistantMenuAction;
    this.pendingAssistantMenuAction = '';
    if (action === 'stop') {
      void this.chat.abort();
    }
    else if (action === 'select') {
      this.selectionOrigin = this.assistantMenuTouch;
      this.selectingMessageId = row.id;
    }
    else if (action === 'side-chat') {
      const content = chatAnswerText(row);
      void this.launchNewSideChat(content ? [{ id: 'msg-' + row.id, type: 'message', messageId: row.id, role: row.role, content }] : undefined);
    }
    else if (action === 'detail') this.openMessageDetail(row);
    else if (action === 'share') void shareSelectedChatText(this.getUIContext(), chatAnswerText(row));
    else if (action) void this.messageAction(action, row);
  }

  @Builder
  assistantMessageMenu(row: XopcChatRow) {
    Menu() {
      ForEach(this.assistantMenuActions(row), (action: XopcChatMessageMenuAction) => {
        MenuItem({ content: action.label, symbolStartIcon: new SymbolGlyphModifier(action.symbol) })
          .id('chat-assistant-menu-' + action.id).enabled(action.enabled)
          .onClick((): void => { this.pendingAssistantMenuAction = action.id; })
      }, (action: XopcChatMessageMenuAction): string => action.id)
    }.id('chat-assistant-menu').width(232)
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

  @Monitor('activeBrowserStatus', 'chat.selectedId', 'activePage', 'bottomRegionHeight', 'overlayHeaderHeight')
  updateBrowserPin(): void {
    const status = this.activeBrowserStatus;
    if (!status || !this.activePage || !status.available || status.status === 'ended') {
      this.pinActiveBrowser = false;
      return;
    }
    const components = this.getUIContext().getComponentUtils();
    const viewport = components.getRectangleById('chat-message-viewport');
    if (!viewport.size.height) return;
    const cardId = status.status === 'needs_user' ? 'browser-takeover-banner' : 'browser-activity-card';
    const card = components.getRectangleById(cardId);
    const composer = components.getRectangleById('chat-bottom-region');
    const top = viewport.windowOffset.y + this.getUIContext().vp2px(this.overlayHeaderHeight);
    const bottom = composer.size.height ? composer.windowOffset.y : viewport.windowOffset.y + viewport.size.height;
    const edgePx = this.getUIContext().vp2px(8);
    this.pinActiveBrowser = !card.size.height || card.windowOffset.y + card.size.height <= top + edgePx || card.windowOffset.y >= bottom - edgePx;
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
      Column({ space: 6 }) {
        Row({ space: 10 }) {
          Text(
            (this.chat.handoffFrom.selectedCount ?? 0) > 0
              ? (appSettings.effectiveLanguage().startsWith('zh')
                ? `已承接来自 ${this.resolveAgentDisplayLabel(this.chat.handoffFrom.agentId, this.chat.handoffFrom.agentName)} 的 ${this.chat.handoffFrom.selectedCount} 条上下文`
                : `Carried ${this.chat.handoffFrom.selectedCount} turns from ${this.resolveAgentDisplayLabel(this.chat.handoffFrom.agentId, this.chat.handoffFrom.agentName)}`)
              : this.chat.handoffFrom.name?.trim()
                ? (appSettings.effectiveLanguage().startsWith('zh')
                  ? `承接自 ${this.resolveAgentDisplayLabel(this.chat.handoffFrom.agentId, this.chat.handoffFrom.agentName)} · ${this.chat.handoffFrom.name.trim()}`
                  : `Context carried over from ${this.resolveAgentDisplayLabel(this.chat.handoffFrom.agentId, this.chat.handoffFrom.agentName)} · ${this.chat.handoffFrom.name.trim()}`)
                : (appSettings.effectiveLanguage().startsWith('zh')
                  ? `承接自 ${this.resolveAgentDisplayLabel(this.chat.handoffFrom.agentId, this.chat.handoffFrom.agentName)} 的对话上下文`
                  : `Context carried over from ${this.resolveAgentDisplayLabel(this.chat.handoffFrom.agentId, this.chat.handoffFrom.agentName)}`)
          )
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .lineHeight(18)
            .fontColor(this.colors.foreground)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          Button(appSettings.effectiveLanguage().startsWith('zh') ? '查看原对话' : 'Original chat')
            .height(30)
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .backgroundColor(Color.Transparent)
            .padding({ left: 8, right: 4 })
            .onClick((): void => {
              const sourceId = this.chat.handoffFrom?.conversationId || '';
              if (sourceId) this.openLinkedConversation(sourceId);
            })
        }.width('100%')
        if (!this.chat.rows.length && this.chat.handoffFrom.contextPreview?.trim()) {
          Text(this.chat.handoffFrom.contextPreview.trim())
            .fontSize(12)
            .lineHeight(17)
            .fontColor(this.colors.secondary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
      }
      .id('chat-handoff-incoming-banner')
      .width('100%')
      .padding({ left: 12, right: 8, top: 8, bottom: 8 })
      .borderRadius(this.colors.corner(12))
      .backgroundColor(this.colors.chat.card)
    }
  }

  @Builder
  handoffOutgoingBanner() {
    if (!this.assistantConversation && this.chat.handoffs.length > 0) {
      Row({ space: 10 }) {
        Text(appSettings.effectiveLanguage().startsWith('zh')
          ? `已携上下文转交至 ${this.resolveAgentDisplayLabel(this.chat.handoffs[this.chat.handoffs.length - 1].targetAgentId, this.chat.handoffs[this.chat.handoffs.length - 1].targetAgentName)} 继续推进`
          : `Continued with ${this.resolveAgentDisplayLabel(this.chat.handoffs[this.chat.handoffs.length - 1].targetAgentId, this.chat.handoffs[this.chat.handoffs.length - 1].targetAgentName)} in a linked session`)
          .fontSize(12)
          .lineHeight(18)
          .fontColor(this.colors.secondary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Button(appSettings.effectiveLanguage().startsWith('zh') ? '打开会话' : 'Open session')
          .height(30)
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.accent)
          .backgroundColor(Color.Transparent)
          .padding({ left: 8, right: 4 })
          .onClick((): void => {
            const latest = this.chat.handoffs[this.chat.handoffs.length - 1];
            if (latest?.conversationId) this.openLinkedConversation(latest.conversationId);
          })
      }
      .id('chat-handoff-outgoing-banner')
      .width('100%')
      .padding({ left: 12, right: 8, top: 8, bottom: 8 })
      .margin({ top: 10 })
      .borderRadius(this.colors.corner(12))
      .backgroundColor(this.colors.chat.card)
    }
  }

  @Builder
  browserActivityCard() {
    if (this.activeBrowserStatus && (this.activeBrowserStatus.outcome ||
      (this.activeBrowserStatus.available && this.activeBrowserStatus.status !== 'ended'))) {
      XopcChatBrowserActivityCard({
        status: this.activeBrowserStatus,
        busy: this.browserLive.busyAction !== '',
        thumbnail: this.browserLive.inlineThumbnailConversationId === this.chat.selectedId
          ? this.browserLive.inlineThumbnailPixelMap
          : undefined,
        quality: this.browserLive.quality,
        onOpen: (): void => {
          this.dismissComposer();
          void this.browserLive.openWatch(this.chat.selectedId);
        },
        onTakeover: (): void => {
          this.dismissComposer();
          void this.browserLive.startTakeover(this.chat.selectedId, this.activeBrowserStatus);
        },
        onHandback: (): void => {
          void this.browserLive.resumeFromCard(this.chat.selectedId, this.activeBrowserStatus);
        },
        onStopTask: (): void => {
          void this.browserLive.stopTask(this.chat.selectedId, this.activeBrowserStatus);
        },
        onVaultSignIn: (): void => {
          this.dismissComposer();
          if (this.activeBrowserStatus) {
            this.browserLive.openAssistanceVault(this.chat.selectedId, this.activeBrowserStatus);
          }
        }
      }).margin({ top: 8 }).onAreaChange((): void => { this.updateBrowserPin(); })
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
            if (this.loadingOlder) { LoadingProgress().width(20).height(20).color(this.colors.secondary) }
            else { Button(this.olderFailed ? $r('app.string.refresh') : $r('app.string.older_messages'))
              .height(44).backgroundColor(Color.Transparent).fontColor(this.colors.secondary)
              .onClick((): void => { this.loadOlder(); }) }
          }.width('100%').height(44).justifyContent(FlexAlign.Center)
        }
      }
      Repeat<XopcChatRow>(this.presentationRows).each((item: RepeatItem<XopcChatRow>) => {
        ListItem() {
          Column() {
          this.messageTimeSeparator(chatTimeSeparatorLabel(this.presentationRows, item.index,
            this.timestampNowMs, appSettings.effectiveLanguage()), item.item.id, item.index === 0)
          if (item.item.role === 'user') {
            Column({ space: 2 }) {
              Row() {
                if (item.item.sendState === 'sending') {
                  LoadingProgress().width(24).height(24).color(this.colors.secondary).flexShrink(0).margin({ right: 8 })
                } else if (item.item.sendState === 'queued') {
                  Text($r('app.string.chat_waiting_send')).fontSize(12).fontColor(this.colors.secondary).margin({ right: 8 })
                } else if (item.item.sendState === 'failed' && this.chat.failedQueued(item.item.id)) {
                  Button($r('app.string.chat_restore_queued')).fontSize(12).flexShrink(0).margin({ right: 8 })
                    .enabled(!this.restoringDraft && !this.draft && !this.refs.length && !this.attachments.length && !this.editingTurnId)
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
                    reasoning: this.context.config?.activityDetail?.effective || 'on', onNavigate: (route: XopcMobileRoute): void => { this.navigateChatRoute(route); },
                    onFillDraft: (text: string): void => { this.fillProductDraft(text); } })
                  }.id('chat-user-bubble-' + item.item.id).width('100%')
                  .padding(this.userVoiceOnly(item.item) ? { left: 4, right: 4, top: 0, bottom: 0 }
                    : { left: 14, right: 14, top: 11, bottom: 11 }).alignItems(HorizontalAlign.Start)
                  .borderRadius(this.colors.corner(18)).backgroundColor(this.colors.chat.bubble)
                  .onClick((): void => {
                    if (chatMessagePreviewEligible(item.item.id, this.latestMessageId, this.preferences.collapseLongMessages)
                      && chatMessageNeedsPreview(item.item)) this.openMessageDetail(item.item);
                  }, CHAT_MESSAGE_TAP_SLOP_VP)
                  .bindContextMenu(item.item.text ? this.userMessageMenu(item.item) : undefined, ResponseType.LongPress, {
                    hapticFeedbackMode: HapticFeedbackMode.ENABLED,
                    aboutToAppear: (): void => { this.beginMessageMenu(); },
                    onDisappear: (): void => { this.finishUserMenu(item.item); }
                  })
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
              if (chatAnswerStarted(item.item) || (item.item.media || []).length > 0 || (item.item.refs || []).length > 0
                || (!item.item.live && (chatDeliveries(item.item).length > 0 || (item.item.outcome?.deliverables || []).length > 0))
                || (this.assistantConversation && item.item.outcome?.status === 'failed')
                || (item.item.blocks || []).some((block: XopcChatBlock): boolean => block.kind === 'review')) {
              Column() {
                Column() {
                  XopcChatMessageContent({ skillLabels: this.skillLabels, row: item.item, onReading: (): void => { this.pauseAutomaticScroll(); }, animateStreaming: item.item.live === true && this.atBottom && this.activePage && this.layout.foreground && !this.layout.reduceMotion, conversationId: this.chat.selectedId,
                    selectingText: this.selectingMessageId === item.item.id,
                    selectionOrigin: this.selectionOrigin,
                    canAskInSideChat: this.canOpenSideChat,
                    onAskInSideChat: (snippet: string): void => {
                      void this.launchNewSideChat([{ id: 'sel-' + Date.now().toString(36), type: 'text', text: snippet, sourceMessageId: item.item.id }]);
                    },
                    onEndSelection: (): void => { if (this.selectingMessageId === item.item.id) this.selectingMessageId = ''; },
                    previewEligible: chatMessagePreviewEligible(item.item.id, this.latestMessageId, this.preferences.collapseLongMessages),
                    onShowMore: (row: XopcChatRow): void => { this.openMessageDetail(row); },
                    activeSchedule: this.scheduleVm.schedule,
                    draftSchedule: this.scheduleVm.draft,
                    scheduleLoaded: this.scheduleVm.loaded,
                    scheduleBusy: this.scheduleVm.busy,
                    onActivateSchedule: (scheduleId: string): void => { void this.activateScheduleFromUi(scheduleId); },
                    onEditSchedule: (prefill: XopcChatSchedulePrefill): void => { this.openScheduleSheet('config', prefill); },
                    onCancelSchedule: (scheduleId: string): void => { void this.cancelScheduleFromUi(scheduleId); },
                    connection: this.chat.connection, showWaiting: false,
                    showFailure: this.assistantConversation,
                    reasoning: this.context.config?.activityDetail?.effective || 'on', onNavigate: (route: XopcMobileRoute): void => { this.navigateChatRoute(route); },
                    onFillDraft: (text: string): void => { this.fillProductDraft(text); } })
                }.id('chat-assistant-card-' + item.item.id).width(this.assistantBubbleWidth(item.item))
                  .constraintSize({ maxWidth: '100%' }).alignItems(HorizontalAlign.Start)
                  .padding({ left: 14, right: 14, top: 13, bottom: 13 })
                  .backgroundColor(this.colors.assistantBubble).borderRadius(this.colors.corner(20))
                  .onClick((): void => {
                    if (this.selectingMessageId !== item.item.id
                      && chatMessagePreviewEligible(item.item.id, this.latestMessageId, this.preferences.collapseLongMessages)
                      && chatMessageNeedsPreview(item.item)) this.openMessageDetail(item.item);
                  }, CHAT_MESSAGE_TAP_SLOP_VP)
                  .onTouch((event: TouchEvent): void => {
                    const touch = event.touches[0];
                    if (event.type === TouchType.Down && touch) {
                      this.assistantMenuTouch = { rowId: item.item.id, x: touch.windowX, y: touch.windowY };
                    }
                  })
                  .bindContextMenu((!item.item.live || !!this.chat.runId) && this.selectingMessageId !== item.item.id
                    ? this.assistantMessageMenu(item.item) : undefined, ResponseType.LongPress, {
                    hapticFeedbackMode: HapticFeedbackMode.ENABLED,
                    aboutToAppear: (): void => { this.beginMessageMenu(); },
                    onDisappear: (): void => { this.finishAssistantMenu(item.item); }
                  })
              }.width('92%').constraintSize({ maxWidth: 640 }).alignItems(HorizontalAlign.Start)
              }
              if (this.assistantConversation && item.item.live && (!chatAnswerStarted(item.item) || chatHasRunningTool(item.item)) && !this.prompt.prompt && !this.chat.activeSecretRequest) {
                XopcChatStepsView({
                  row: item.item,
                  staged: false,
                  animateDots: this.chat.connection === 'connected' && this.atBottom && this.activePage
                    && this.layout.foreground && !this.layout.reduceMotion,
                  agentId: this.assistant?.agentId ?? '',
                  agentAppearance: this.assistant?.appearance ?? 'loopi',
                  agentAvatarReference: '',
                  agentFallbackLabel: this.assistant?.displayName ?? '',
                  agentRevision: this.assistant?.revision ?? 0,
                  canStop: !!this.chat.runId,
                  stopping: this.chat.stopping,
                  onStop: (): void => { void this.chat.abort(); },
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
                  canStop: !!this.chat.runId && item.item.live === true,
                  stopping: this.chat.stopping,
                  onStop: (): void => { void this.chat.abort(); },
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
          if (item.item.id === this.browserActivityAnchor) {
            this.browserActivityCard()
          }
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
          if (!this.browserActivityAnchor && this.activeBrowserStatus?.available && this.activeBrowserStatus.status !== 'ended'
            && (!this.activeBrowserStatus.runId || !this.chat.runId || this.activeBrowserStatus.runId === this.chat.runId)) {
            this.browserActivityCard()
          }
          if (this.nextTurnPrompt) {
            this.nextTurnSuggestionButton()
          }
          Column().id('chat-bottom-clearance').width('100%')
            .height(this.bottomRegionHeight + 12)
        }.width('100%')
      }.onAreaChange((previous: Area, current: Area): void => {
        if (Number(previous.height) !== Number(current.height)) this.onMessageChange();
      })
    }.id('chat-message-list').height('100%').width('100%').padding({ left: 16, right: 16 }).cachedCount(3)
      .stackFromEnd(false)
      .contentStartOffset(this.messageHeaderClearance)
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
      })
      .onWillScroll((_offset: number, _state: ScrollState, source: ScrollSource): void => {
        this.onMessageScrollSource(source);
      })
      .onDidScroll((offset: number, state: ScrollState): void => { this.onMessageScroll(offset, state); this.updateMusicPin(); this.updateBrowserPin(); })
      .onScrollStop((): void => {
        this.updateMusicPin();
        this.updateBrowserPin();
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
          clearTimeout(this.scrollTimer); this.scrollTimer = -1; this.dismissComposer();
        } else if (event.type === TouchType.Up && this.initialScrollPending) this.onMessageChange();
      })
    if (!this.atBottom && this.showJumpBottom) {
      Button({ type: ButtonType.Circle }) {
        if (this.chat.runId) {
          XopcBrandLoading({ compact: true, reduceMotion: this.layout.reduceMotion })
        } else {
          Text('↓').fontSize(20).fontColor(this.colors.secondary)
        }
      }.id('chat-jump-bottom').height(36).width(36).padding(0).margin({ bottom: this.bottomRegionHeight + 8 })
        .responseRegion({ x: -4, y: -4, width: 44, height: 44 })
        .backgroundColor(this.colors.grouped).accessibilityText($r('app.string.chat_jump_bottom'))
        .onClick((): void => {
          if (this.jumpingToBottom) return;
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
      Scroll() {
        Row({ space: 6 }) {
          if (this.focusedStarterBinding && (this.focusedStarterBinding.projectName || this.focusedStarterBinding.evidenceCount > 0)) {
            this.starterContextCollarChip(this.focusedStarterBinding)
          }
          if (this.taskId) {
            this.taskDetailsCollarChip()
          } else if (this.headerContextStrip) {
            this.chatContextStripBar()
          } else if (this.showsDraftQuickSetupCollar()) {
            this.draftQuickSetupCollarChips()
          }
          ForEach(this.sessionSideChats, (entry: XopcSideChatView, index: number) => {
            this.sideChatCollarChip(entry, index)
          }, (entry: XopcSideChatView): string => entry.id)
          if (this.desktopChatTarget?.deviceName) { this.desktopTargetCollarChip() }
        }.padding({ top: ROOT_DOCK_TOP_PADDING_VP, bottom: ROOT_DOCK_TOP_PADDING_VP }).alignItems(VerticalAlign.Center)
      }.id('chat-context-collar').width(`calc(100% - ${ROOT_DOCK_HORIZONTAL_PADDING_VP * 2}vp)`)
        .align(Alignment.TopStart).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
    }
    Column() {
    Column() {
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
      if (this.attachments.length) {
        Scroll() {
          Row({ space: 8 }) {
            ForEach(this.attachments, (file: XopcChatAttachment, index: number) => {
              if (file.mimeType.startsWith('image/')) {
                Stack({ alignContent: Alignment.TopEnd }) {
                  Column() {
                    XopcChatMediaView({ file: this.attachmentPreviews[index], conversationId: this.chat.selectedId,
                      draftPreview: true, compact: true, embedded: true, compactThumbnail: true,
                      compactThumbnailWidth: 96, compactThumbnailHeight: 96, compactThumbnailContain: false,
                      compactAvailable: true, compactDisclosure: false, compactMetadata: false })
                  }.width('100%').height('100%')
                  Button({ type: ButtonType.Circle }) {
                    SymbolGlyph($r('sys.symbol.xmark')).fontSize(13).fontColor([Color.White])
                  }.id('chat-composer-attachment-remove-' + index.toString()).width(28).height(28).padding(0)
                    .margin({ top: 4, right: 4 }).backgroundColor(Color.Black).enabled(!this.chat.sending)
                    .responseRegion({ x: -8, y: -8, width: 44, height: 44 })
                    .accessibilityText($r('app.string.remove_attachment'))
                    .onClick((): void => {
                      this.attachments = this.attachments.filter((_file: XopcChatAttachment, i: number): boolean => i !== index);
                    })
                }.id('chat-composer-attachment-' + index.toString()).width(96).height(96)
                  .borderRadius(this.colors.corner(12)).backgroundColor(this.colors.grouped).clip(true)
              } else {
                Row() {
                  Column() {
                    XopcChatMediaView({ file: this.attachmentPreviews[index], conversationId: this.chat.selectedId,
                      draftPreview: true, compact: true, embedded: true, compactThumbnail: true,
                      compactAvailable: true, compactDisclosure: false, compactMetadata: true })
                  }.layoutWeight(1)
                  Button({ type: ButtonType.Circle }) {
                    SymbolGlyph($r('sys.symbol.xmark')).fontSize(13).fontColor([this.colors.secondary])
                  }.id('chat-composer-attachment-remove-' + index.toString()).width(36).height(44).padding(0)
                    .backgroundColor(Color.Transparent).enabled(!this.chat.sending)
                    .accessibilityText($r('app.string.remove_attachment'))
                    .onClick((): void => {
                      this.attachments = this.attachments.filter((_file: XopcChatAttachment, i: number): boolean => i !== index);
                    })
                }.id('chat-composer-attachment-' + index.toString()).width(220).height(56)
                  .borderRadius(this.colors.corner(10)).backgroundColor(this.colors.grouped).clip(true)
              }
            }, (file: XopcChatAttachment, index: number): string => index.toString() + ':' + file.name + ':' + file.size.toString())
          }.padding({ left: 12, right: 12, top: 10, bottom: 8 })
        }.id('chat-composer-attachments').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
          .width('100%').height(this.attachments.some((file: XopcChatAttachment): boolean => file.mimeType.startsWith('image/')) ? 114 : 74)
          .align(Alignment.TopStart)
      }
      Row({ space: 4 }) {
        if (!this.expandedComposer) {
          if (this.rootChat) { this.composerAddAction() } else { this.voiceToggle() }
        }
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
          }.id('chat-voice-pad').layoutWeight(1)
        } else {
          // Keep one editor node across compact/expanded states so the IME and caret survive the first keystroke.
          Stack({ alignContent: Alignment.Start }) {
            TextArea({ text: this.draftPresentation.text, placeholder: this.assistantConversation
              ? $r('app.string.chat_ask_assistant', this.assistant?.displayName ?? '') : $r('app.string.message_hint'),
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
                if (!value && !this.draftComposing) this.chat.clearAcceptedSuggestion();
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
          }.layoutWeight(1)
        }
        if (!this.expandedComposer) { this.composerRightActions() }
      }.width('100%').padding({ left: this.expandedComposer ? 12 : 4, right: this.expandedComposer ? 12 : 4,
        top: this.expandedComposer ? 8 : this.rootChat ? ROOT_COMPOSER_VERTICAL_PADDING_VP : ROOT_DOCK_TOP_PADDING_VP,
        bottom: this.expandedComposer ? 0 : this.rootChat ? ROOT_COMPOSER_VERTICAL_PADDING_VP : ROOT_DOCK_TOP_PADDING_VP })
      if (this.expandedComposer) {
        Row({ space: 4 }) {
          if (this.rootChat) {
            this.composerAddAction()
          } else {
            this.voiceToggle()
          }
          Blank().layoutWeight(1)
          this.composerRightActions()
        }.width('100%').padding({ left: 8, right: 8, bottom: 8 })
      }
    }.id('chat-composer-shell').width('100%')
      .constraintSize({ minHeight: this.rootChat && !this.expandedComposer ? ROOT_DOCK_CONTROL_HEIGHT_VP : 0 })
      .backgroundColor(this.panelOpen ? Color.Transparent : this.colors.panel)
      .borderRadius(this.colors.corner(XOPC_RADIUS_COMPOSER))
      .clip(true).margin({ bottom: ROOT_DOCK_KEYBOARD_SPACING_VP,
        top: this.showsBottomContextCollar() ? 0 : 8 })
    XopcChatActionPanel({ open: this.panelOpen, canSwitchAgent: this.canSwitchAgent, showVoiceCall: this.canSwitchAgent,
      showSchedule: this.canManageSchedule,
      showSideChat: this.canOpenSideChat,
      disabledIds: this.disabledActionIds(),
      onSelect: (id: string): void => { this.chooseAction(id); } })
    }.width(`calc(100% - ${ROOT_DOCK_HORIZONTAL_PADDING_VP * 2}vp)`)
      .backgroundColor(this.panelOpen ? this.colors.panel : Color.Transparent)
      .borderRadius(this.colors.corner(24))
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
    Row({ space: 16 }) {
      Stack() {
        SymbolGlyph($r('sys.symbol.xmark')).fontSize(19)
          .fontColor([this.voiceDestination === 'cancel' ? this.colors.danger : this.colors.secondary])
      }.id('chat-voice-cancel-target').width(48).height(48).borderRadius(24)
        .backgroundColor(this.voiceDestination === 'cancel' ? this.colors.input : Color.Transparent)
        .opacity(this.voiceDestination === 'text' ? 0.4 : 1)
        .accessibilityText($r('app.string.voice_slide_cancel'))
      Column({ space: 4 }) {
        SymbolGlyph($r('sys.symbol.waveform')).fontSize(25).fontColor([this.colors.accent])
        Text(this.voiceDuration()).fontSize(11).fontWeight(FontWeight.Medium)
          .fontColor(this.colors.secondary)
      }.layoutWeight(1).alignItems(HorizontalAlign.Center)
      Stack() {
        SymbolGlyph($r('sys.symbol.text_alignleft')).fontSize(21)
          .fontColor([this.voiceDestination === 'text' ? this.colors.accent : this.colors.secondary])
      }.id('chat-voice-text-target').width(48).height(48).borderRadius(24)
        .backgroundColor(this.voiceDestination === 'text' ? this.colors.accentSoft : Color.Transparent)
        .opacity(this.voiceDestination === 'cancel' ? 0.4 : 1)
        .accessibilityText($r('app.string.voice_slide_text'))
    }.id('chat-voice-gesture-feedback').width('82%').constraintSize({ maxWidth: 340 }).height(80)
      .padding({ left: 16, right: 16 }).borderRadius(40)
      .backgroundColor(this.colors.panel)
      .margin({ bottom: this.bottomRegionHeight + 16 })
      .hitTestBehavior(HitTestMode.None)
  }


  private disabledActionIds(): string[] {
    const ids: string[] = [];
    if (this.pickingAttachment || this.attachments.length >= MAX_ATTACHMENTS) ids.push('photos', 'camera', 'document');
    if (this.voice.busy || this.voice.state !== 'idle') ids.push('record-voice');
    if (this.refs.length >= 5) ids.push('reference-note', 'reference-task');
    if (this.attachments.length >= MAX_ATTACHMENTS) ids.push('reference-file');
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
    else if (id.startsWith('reference-')) this.openReference(id.slice('reference-'.length));
    else if (id === 'record-voice' && !this.showVoice) this.toggleVoice();
    else if (id === 'voice-call' && this.canStartVoiceCall()) this.startVoiceCall();
    else if (id === 'schedule' && this.canManageSchedule) this.openScheduleSheet('config');
  }

  private judgeSidebarPan(event: PanGestureEvent, recognizers: GestureRecognizer[]): GestureJudgeResult {
    const finger = event.fingerInfos?.[0] ?? event.fingerList[0];
    if (!finger || event.source !== SourceType.TouchScreen || !this.sidebarSwipeEnabled || !this.activePage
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
    Row({ space: 3 }) {
      this.browserPreviewButton()
      if (this.assistantConversation) {
        this.voiceCallButton()
      }
      this.continuousReadButton()
    }
  }

  @Builder
  navigationButtons() {
    Row({ space: 3 }) {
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
    const lower = (this.context.summary?.work.task?.phase ?? '').trim().toLowerCase();
    return lower === 'review' || lower === 'failed' || lower === 'blocked'
      || lower === 'needsuser' || lower === 'needs_user' || lower === 'waiting_for_user';
  }

  private taskContextActive(): boolean {
    const lower = (this.context.summary?.work.task?.phase ?? '').trim().toLowerCase();
    return lower === 'running' || lower === 'active' || lower === 'in_progress'
      || lower === 'verifying' || lower === 'queued' || lower === 'allocating';
  }

  private showsBottomContextCollar(): boolean {
    if (this.focusedStarterBinding && (this.focusedStarterBinding.projectName || this.focusedStarterBinding.evidenceCount > 0)) {
      return true;
    }
    if (this.assistantConversation || this.embedded) return false;
    const hasSideChats = this.sessionSideChats.length > 0;
    const hasContent = !!this.taskId || !!this.headerContextStrip || hasSideChats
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
  chatContextStripBar() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 6 }) {
        if (this.headerContextStrip?.needsAttention || this.headerContextStrip?.isTaskActive) {
          Circle()
            .width(6)
            .height(6)
            .fill(this.headerContextStrip?.needsAttention ? this.colors.attentionForeground : this.colors.accent)
        } else {
          SymbolGlyph(this.headerContextStrip?.hasProject ? $r('sys.symbol.folder') : $r('sys.symbol.checkmark_circle'))
            .fontSize(13)
            .fontColor([this.colors.secondary])
            .accessibilityLevel('no')
        }
        if (this.headerContextStrip?.taskText) {
          Text(this.headerContextStrip?.taskText ?? '')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.headerContextStrip?.needsAttention ? this.colors.attentionForeground
              : this.headerContextStrip?.isTaskActive ? this.colors.chat.action : this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: 180 })
        }
        if (this.headerContextStrip?.projectTitle) {
          if (this.headerContextStrip?.taskText) {
            Text('·').fontSize(12).fontColor(this.headerContextStrip?.needsAttention ? this.colors.attentionForeground : this.colors.secondary)
          }
          Text(this.headerContextStrip?.projectTitle ?? '')
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.headerContextStrip?.needsAttention ? this.colors.attentionForeground : this.colors.foreground)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: this.headerContextStrip?.taskText ? 120 : 220 })
        }
        if (!this.headerContextStrip?.taskText && this.headerContextStrip?.environmentTag) {
          Text('·').fontSize(12).fontColor(this.colors.secondary)
          Text(this.headerContextStrip?.environmentTag ?? '')
            .fontSize(12)
            .fontColor(this.colors.secondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: 140 })
        }
        SymbolGlyph(this.headerContextStrip?.taskText ? $r('sys.symbol.chevron_right') : $r('sys.symbol.chevron_down'))
          .fontSize(11)
          .fontColor([this.headerContextStrip?.needsAttention ? this.colors.attentionForeground
            : this.headerContextStrip?.isTaskActive ? this.colors.chat.action : this.colors.secondary])
          .accessibilityLevel('no')
      }.alignItems(VerticalAlign.Center)
    }
    .id('chat-context-bar')
    .constraintSize({ minHeight: 32 })
    .padding({ left: 10, right: 10, top: 6, bottom: 6 })
    .borderRadius(16)
    .clip(true)
    .backgroundColor(this.headerContextStrip?.needsAttention ? this.colors.attentionFill
      : this.headerContextStrip?.isTaskActive ? this.colors.accentSoft : this.colors.panel)
    .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
    .hitTestBehavior(HitTestMode.Default)
    .accessibilityText(this.headerContextStrip?.summaryText ?? '')
    .onClick((): void => { this.dismissComposer(); this.openSheet('context'); })
  }

  @Builder
  taskDetailsCollarChip() {
    Row({ space: 6 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          if (this.taskContextNeedsAttention() || this.taskContextActive()) {
            Circle().width(6).height(6)
              .fill(this.taskContextNeedsAttention() ? this.colors.attentionForeground : this.colors.accent)
          } else {
            SymbolGlyph($r('sys.symbol.info_circle')).fontSize(13).fontColor([this.colors.secondary])
          }
          Text(localizedTaskPhase(this.context.summary?.work.task?.phase, appSettings.effectiveLanguage().startsWith('zh'))
            ? `${this.getUIContext().getHostContext()?.resourceManager.getStringSync($r('app.string.task_detail_title')) ?? '任务详情'} · ${localizedTaskPhase(this.context.summary?.work.task?.phase, appSettings.effectiveLanguage().startsWith('zh'))}`
            : $r('app.string.task_detail_title'))
            .fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor(this.taskContextNeedsAttention() ? this.colors.attentionForeground
              : this.taskContextActive() ? this.colors.chat.action : this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11)
            .fontColor([this.taskContextNeedsAttention() ? this.colors.attentionForeground
              : this.taskContextActive() ? this.colors.chat.action : this.colors.secondary])
        }.alignItems(VerticalAlign.Center)
      }.id('task-chat-details-tip').constraintSize({ minHeight: 32 }).padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .backgroundColor(this.taskContextNeedsAttention() ? this.colors.attentionFill
          : this.taskContextActive() ? this.colors.accentSoft : this.colors.panel)
        .borderRadius(16).clip(true)
        .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
        .onClick((): void => {
          this.dismissComposer();
          this.onNavigate({ page: 'task-detail', itemId: this.taskId });
        })
      if (this.context.summary?.work.project?.title) {
        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.folder')).fontSize(13).fontColor([this.colors.secondary])
          Text(this.context.summary.work.project.title).fontSize(12).fontWeight(FontWeight.Medium)
            .fontColor(this.colors.foreground).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.constraintSize({ minHeight: 32 }).padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .borderRadius(16).backgroundColor(this.colors.panel)
      }
    }.alignItems(VerticalAlign.Center)
  }

  @Builder
  draftQuickSetupCollarChips() {
    Row({ space: 6 }) {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 6 }) {
          XopcAssistantAvatar({
            extent: 16,
            activePage: false,
            agentId: this.options.agentId || this.chat.agentId,
            appearance: this.currentChatAgentAppearance(),
            avatarReference: this.currentChatAgent()?.avatar ?? '',
            compact: true,
          })
          Text(this.currentChatAgentName() || 'Main')
            .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(11).fontColor([this.colors.secondary])
        }.alignItems(VerticalAlign.Center)
      }.id('chat-welcome-agent').constraintSize({ minHeight: 32 }).padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(16).clip(true).backgroundColor(this.colors.panel)
        .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
        .onClick((): void => { this.dismissComposer(); this.openSheet('agent'); })

      Button({ type: ButtonType.Normal }) {
        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.folder')).fontSize(13)
            .fontColor([this.scopedProjectName ? this.colors.chat.action : this.colors.secondary])
          Text(this.scopedProjectName || (appSettings.effectiveLanguage().startsWith('zh') ? '关联项目' : 'Project'))
            .fontSize(12).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(11).fontColor([this.colors.secondary])
        }.alignItems(VerticalAlign.Center)
      }.id('chat-welcome-project').constraintSize({ minHeight: 32 }).padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(16).clip(true).backgroundColor(this.colors.panel)
        .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
        .onClick((): void => { this.dismissComposer(); this.openSheet('project'); })
    }.id('chat-draft-quick-actions').alignItems(VerticalAlign.Center)
  }

  @Builder
  desktopTargetCollarChip() {
    if (this.desktopChatTarget?.reselectEndpointId) {
      Button(this.desktopTargetLabel()).constraintSize({ minHeight: 32 }).fontSize(12).fontWeight(FontWeight.Medium)
        .fontColor(this.desktopTargetNeedsAttention() ? this.colors.attentionForeground : this.colors.chat.action)
        .backgroundColor(this.desktopTargetNeedsAttention() ? this.colors.attentionFill : this.colors.panel)
        .borderRadius(16)
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .responseRegion({ x: 0, y: -6, width: '100%', height: 44 })
        .hitTestBehavior(HitTestMode.Default)
        .enabled(!this.desktopReselecting && !this.chat.sending && !this.chat.runId)
        .id('chat-execution-device').onClick((): void => { void this.selectDesktopAgain(); })
    } else {
      Text(this.desktopTargetLabel()).fontSize(12).fontWeight(FontWeight.Medium)
        .fontColor(this.desktopTargetNeedsAttention() ? this.colors.attentionForeground : this.colors.foreground)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ minHeight: 32 })
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .borderRadius(16)
        .backgroundColor(this.desktopTargetNeedsAttention() ? this.colors.attentionFill : this.colors.panel)
        .id('chat-execution-device-label')
    }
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
          onDisappear: (): void => { this.imageEditorError = ''; },
        }))
      Column().id('chat-schedule-sheet-host').width('100%').height(0)
        .bindSheet($$this.scheduleSheetOpen, this.scheduleSheet, xopcSheetOptions('large', {
          backgroundColor: this.colors.surface,
          onDisappear: (): void => { this.scheduleSheetPrefill = undefined; },
        }))
      Column().id('chat-message-detail-sheet-host').width('100%').height(0)
        .bindSheet($$this.messageDetailOpen, this.messageDetailSheet, xopcSheetOptions('immersive', {
          backgroundColor: this.colors.panel,
          onDisappear: (): void => {
            if (this.messageDetailContentTimer !== -1) clearTimeout(this.messageDetailContentTimer);
            this.messageDetailContentTimer = -1;
            this.messageDetailContentReady = false;
          },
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
      XopcTaskChatHeader({ taskId: this.taskId, topInset: this.chatTopInset,
        readAloudAction: () => { this.continuousReadButton(); },
        onClose: (): void => { this.onTaskClose(); },
        onSearch: (): void => { this.openMessageSearch(); },
        onOptions: (): void => { this.openSheet('actions'); } })
    }
    if (this.pinPlayingMusic) {
      Row() { XopcMusicMiniPlayer({ sticky: true, onOpen: (): void => { this.dismissComposer(); } }) }
        .width('100%').justifyContent(FlexAlign.Center)
        .margin({ top: Math.max(this.chatHeaderHeight, this.showConnectionBanner ? this.connectionBannerHeight : 0) + 4 })
        .onAreaChange((_previous: Area, current: Area): void => { this.stickyMusicHeight = Number(current.height); })
        .hitTestBehavior(HitTestMode.Transparent)
    }
    if (this.pinActiveBrowser && this.activeBrowserStatus) {
      Row() {
        XopcFloatingBrowserBar({
          status: this.activeBrowserStatus,
          busy: this.browserLive.busyAction !== '',
          onOpen: (): void => {
            this.dismissComposer();
            void this.browserLive.openWatch(this.chat.selectedId);
          },
          onTakeover: (): void => {
            this.dismissComposer();
            void this.browserLive.startTakeover(this.chat.selectedId, this.activeBrowserStatus);
          },
          onHandback: (): void => {
            void this.browserLive.resumeFromCard(this.chat.selectedId, this.activeBrowserStatus);
          },
          onStopTask: (): void => {
            void this.browserLive.stopTask(this.chat.selectedId, this.activeBrowserStatus);
          }
        })
      }
        .width('100%')
        .padding({ left: 12, right: 12 })
        .margin({
          top: Math.max(this.chatHeaderHeight, this.showConnectionBanner ? this.connectionBannerHeight : 0)
            + 4
            + (this.pinPlayingMusic ? this.stickyMusicHeight + 4 : 0)
        })
        .hitTestBehavior(HitTestMode.Transparent)
    }
    if (this.searchOpen) { this.messageSearchSheet() }
    }.width('100%').height(LayoutPolicy.matchParent)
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
    Column() {
      Row({ space: 12 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(20).fontColor([this.colors.foreground])
        }.id('chat-message-detail-close').width(44).height(44).padding(0).backgroundColor(this.colors.input)
          .accessibilityText($r('app.string.chat_close')).onClick((): void => { this.messageDetailOpen = false; })
        Column({ space: 2 }) {
          Text($r('app.string.chat_message_detail')).fontSize(20).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
          Row({ space: 6 }) {
            Text(this.messageDetailRow.role === 'user' ? $r('app.string.chat_user_message') : $r('app.string.chat_ai_response'))
              .fontSize(12).fontColor(this.colors.secondary)
            if (this.messageDetailRow.timestampMs !== undefined) {
              Text('·').fontSize(12).fontColor(this.colors.tertiary)
              Text(formatChatTimeSeparator(this.messageDetailRow.timestampMs, this.timestampNowMs, appSettings.effectiveLanguage()))
                .id('chat-message-detail-timestamp')
                .fontSize(12)
                .fontColor(this.colors.tertiary)
                .fontFeature('"tnum" 1')
            }
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 12 }).alignItems(VerticalAlign.Center)
      Scroll() {
        Column() {
          if (this.messageDetailContentReady) {
            XopcChatMessageContent({ skillLabels: this.skillLabels, row: this.messageDetailRow, conversationId: this.chat.selectedId,
              textSelectable: true, reasoning: this.context.config?.activityDetail?.effective || 'on',
              activeSchedule: this.scheduleVm.schedule,
              draftSchedule: this.scheduleVm.draft,
              scheduleLoaded: this.scheduleVm.loaded,
              scheduleBusy: this.scheduleVm.busy,
              onActivateSchedule: (scheduleId: string): void => { void this.activateScheduleFromUi(scheduleId); },
              onEditSchedule: (prefill: XopcChatSchedulePrefill): void => { this.messageDetailOpen = false; this.openScheduleSheet('config', prefill); },
              onCancelSchedule: (scheduleId: string): void => { void this.cancelScheduleFromUi(scheduleId); },
              onNavigate: (route: XopcMobileRoute): void => { this.navigateFromMessageDetail(route); },
              onFillDraft: (text: string): void => { this.fillDraftFromMessageDetail(text); } })
          }
        }.width('100%').padding({ left: 16, right: 16, top: 20, bottom: 32 }).alignItems(HorizontalAlign.Start)
      }.id('chat-message-detail-scroll').layoutWeight(1).width('100%').scrollBar(BarState.Auto)
        .align(Alignment.TopStart).backgroundColor(this.colors.surface)
    }.id('chat-message-detail').width('100%').height('100%').backgroundColor(this.colors.panel)
      .onAppear((): void => {
        this.messageDetailContentTimer = setTimeout((): void => {
          if (this.messageDetailOpen) this.messageDetailContentReady = true;
          this.messageDetailContentTimer = -1;
        }, 0);
      })
  }

  @Builder
  imageEditorSheet() {
    Column({ space: 16 }) {
      Row({ space: 8 }) {
        Text($r('app.string.chat_image_edit')).fontSize(20).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground).layoutWeight(1)
        Button($r('app.string.cancel')).height(44).backgroundColor(Color.Transparent).fontColor(this.colors.secondary)
          .enabled(!this.imageEditorBusy).onClick((): void => { this.imageEditorOpen = false; })
        Button($r('app.string.chat_image_apply')).height(44).backgroundColor(this.colors.accent).fontColor(this.colors.onAccent)
          .enabled(!this.imageEditorBusy).onClick((): void => { this.applyImageEditor(); })
      }.width('100%')
      Stack({ alignContent: Alignment.Center }) {
        if (this.imageEditorIndex >= 0 && this.imageEditorIndex < this.attachments.length) {
          Image('data:' + this.attachments[this.imageEditorIndex].mimeType + ';base64,' + this.attachments[this.imageEditorIndex].data)
            .width('100%').height('100%').objectFit(ImageFit.Contain).rotate({ angle: this.imageEditorRotation })
            .accessibilityText(this.attachments[this.imageEditorIndex].name)
        }
        if (this.imageEditorBusy) { LoadingProgress().width(32).height(32).color(this.colors.accent) }
      }.width('100%').layoutWeight(1).constraintSize({ minHeight: 220 }).borderRadius(this.colors.corner(16)).clip(true).backgroundColor(this.colors.grouped)
      Row({ space: 8 }) {
        Button($r('app.string.chat_image_rotate')).height(44).layoutWeight(1).backgroundColor(this.colors.input).fontColor(this.colors.foreground)
          .enabled(!this.imageEditorBusy).onClick((): void => { this.imageEditorRotation = (this.imageEditorRotation + 90) % 360; })
        Button($r('app.string.reset')).height(44).layoutWeight(1).backgroundColor(this.colors.input).fontColor(this.colors.secondary)
          .enabled(!this.imageEditorBusy).onClick((): void => { this.imageEditorRotation = 0; this.imageEditorAspect = 'original'; })
      }.width('100%')
      Row({ space: 6 }) {
        ForEach(['original', 'square', '4:3', '16:9'], (aspect: string) => {
          Button(aspect === 'original' ? $r('app.string.chat_image_original') : aspect).height(40).layoutWeight(1).fontSize(12)
            .backgroundColor(this.imageEditorAspect === aspect ? this.colors.accentSoft : this.colors.input)
            .fontColor(this.imageEditorAspect === aspect ? this.colors.accent : this.colors.secondary)
            .enabled(!this.imageEditorBusy).onClick((): void => { this.imageEditorAspect = aspect; })
        }, (aspect: string): string => aspect)
      }.width('100%')
      if (this.imageEditorError) { Text($r('app.string.chat_image_edit_failed')).fontSize(13).fontColor(this.colors.danger).width('100%') }
    }.id('chat-image-editor').width('100%').height('100%').padding(20)
  }

  private canShareConversation(): boolean {
    return !!this.chat.selectedId && this.chat.rows.some((row: XopcChatRow): boolean => row.role === 'user' || row.role === 'assistant');
  }

  private openMessageSearch(): void {
    this.dismissComposer();
    this.searchQuery = '';
    this.searchCategory = 'messages';
    this.searchOpen = true;
  }

  private closeMessageSearch(): void {
    this.searchInput.stopEditing();
    this.searchOpen = false;
  }

  private messageSearchContent(row: XopcChatRow): string {
    if (this.searchCategory === 'files' || this.searchCategory === 'images') {
      const images = this.searchCategory === 'images';
      const names = (row.media ?? []).filter((media: XopcHistoryMedia): boolean =>
        media.mimeType.startsWith('image/') === images).map((media: XopcHistoryMedia): string => media.name);
      const artifacts = (row.outcome?.deliverables ?? []).filter((artifact: XopcArtifact): boolean =>
        artifact.kind !== 'site' && (!!artifact.mimeType?.startsWith('image/') || artifact.kind === 'image') === images)
        .map((artifact: XopcArtifact): string => artifact.title);
      return names.concat(artifacts).join('\n');
    }
    if (this.searchCategory === 'links') {
      const links: string[] = row.text.match(/https?:\/\/[^\s<>]+/gi) ?? [];
      const artifacts = (row.outcome?.deliverables ?? []).map((artifact: XopcArtifact): string =>
        artifact.shareUrl ?? artifact.uri ?? '').filter((url: string): boolean => /^https?:\/\//i.test(url));
      return links.concat(artifacts).join('\n');
    }
    return row.role === 'user' ? capabilityText(row.text, this.skillLabels).text : row.text;
  }

  private messageSearchMatches(row: XopcChatRow): boolean {
    const text = this.messageSearchContent(row);
    const query = this.searchQuery.trim().toLowerCase();
    return !!text && (query ? text.toLowerCase().includes(query) : this.searchCategory !== 'messages');
  }

  private messageSearchLabel(category: string): string {
    const zh = appSettings.effectiveLanguage().startsWith('zh');
    if (category === 'files') return zh ? '文件' : 'Files';
    if (category === 'links') return zh ? '链接' : 'Links';
    if (category === 'images') return zh ? '图片' : 'Images';
    return zh ? '消息' : 'Messages';
  }

  @Builder
  messageSearchSheet() {
    Column() {
      List({ space: 12 }) {
        ForEach(this.presentationRows.filter((row: XopcChatRow): boolean => this.messageSearchMatches(row)),
          (row: XopcChatRow) => {
            ListItem() {
              Column({ space: 6 }) {
                Text(this.messageSearchContent(row)).fontSize(16).fontColor(this.colors.foreground)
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
              .onClick((): void => { this.closeMessageSearch(); this.openMessageDetail(row); }, SEGMENTED_PAGE_TAP_SLOP_VP)
            }
          }, (row: XopcChatRow): string => row.id)
        if (this.searchQuery.trim() && !this.presentationRows.some((row: XopcChatRow): boolean => this.messageSearchMatches(row))) {
          ListItem() {
            Text(appSettings.effectiveLanguage().startsWith('zh') ? '没有找到相关内容' : 'No results')
              .fontSize(14).fontColor(this.colors.secondary)
          }
        }
        if (this.chat.hasOlder && (this.searchQuery.trim() || this.searchCategory !== 'messages')) {
          ListItem() {
            Button($r('app.string.older_messages')).height(44).backgroundColor(Color.Transparent)
              .fontColor(this.colors.accent).enabled(!this.chat.loading)
              .onClick((): void => { void this.chat.loadHistory(true); })
          }
        }
      }.layoutWeight(1).width('100%').padding(20)
      Column({ space: 10 }) {
        XopcSegmentedTabs({ options: [
          { key: 'messages', label: this.messageSearchLabel('messages'), testId: 'chat-search-category-messages' },
          { key: 'files', label: this.messageSearchLabel('files'), testId: 'chat-search-category-files' },
          { key: 'links', label: this.messageSearchLabel('links'), testId: 'chat-search-category-links' },
          { key: 'images', label: this.messageSearchLabel('images'), testId: 'chat-search-category-images' }
        ], selectedKey: this.searchCategory, swipeToSelect: true, onSelect: (key: string): void => {
          this.searchCategory = key;
          this.getUIContext().getFocusController().requestFocus('chat-message-search-input');
        } })
        Row({ space: 10 }) {
          Row({ space: 10 }) {
            SymbolGlyph($r('sys.symbol.magnifyingglass')).fontSize(20).fontColor([this.colors.secondary])
            TextInput({ text: this.searchQuery, placeholder: $r('app.string.search'), controller: this.searchInput })
              .id('chat-message-search-input').layoutWeight(1).height(48).fontSize(16)
              .backgroundColor(Color.Transparent).fontColor(this.colors.foreground).placeholderColor(this.colors.tertiary)
              .padding(0).defaultFocus(true)
              .onChange((text: string): void => { this.searchQuery = text.slice(0, 500); })
          }.layoutWeight(1).padding({ left: 16, right: 16 }).height(48)
            .backgroundColor(this.colors.input).borderRadius(this.colors.corner(24))
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([this.colors.foreground])
          }.id('chat-search-close').width(48).height(48).padding(0).backgroundColor(this.colors.panel)
            .accessibilityText($r('app.string.chat_close')).onClick((): void => { this.closeMessageSearch(); })
        }.width('100%')
      }.width('100%').padding({ left: 16, right: 16, top: 8, bottom: 8 })
    }.id('chat-message-search-screen').width('100%').height('100%').padding({ top: this.chatTopInset }).backgroundColor(this.colors.surface)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.BOTTOM])
      .onAppear((): void => {
        setTimeout((): void => { if (this.searchOpen) this.getUIContext().getFocusController().requestFocus('chat-message-search-input'); }, 50);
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
