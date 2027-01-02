import {
  installedSpaceExtensionIds,
  MAX_MOBILE_PINNED_SPACES,
  pinSpaceToLayout,
  replaceShortcut,
  shortcutReplacementTargets,
  unpinSpaceFromLayout,
  XopcBottomTabEditorRequest,
} from '../common/bottomTabLayoutEditor';
import { xopcContextMenuOptions, xopcSheetOptions, xopcToast } from '../common/dialogActions';
import {
  XOPC_MOTION_MICRO_MS,
  XOPC_MOTION_STANDARD_MS,
  xopcFloatingMenuTransition,
  xopcMotionDuration,
  xopcStandardCurve,
  xopcWithMotion,
} from '../common/motionTokens';
import {
  bottomChromeInsetFor,
  PRIMARY_MOBILE_TABS,
  isActiveMobileDestination,
  isPinnedSpaceTab,
  pinnedSpaceIdFromTab,
  pinnedSpaceTabId,
  shouldAllowSidebarEdgeSwipe,
  shouldMarkAssistantViewed,
  shouldShowBottomTabBar,
  XopcCoreMobileTab,
  XopcMobileTab,
  XopcMobileTabNavState,
} from '../common/mobileTabNavigation';
import { resolveMobileTabLayout } from '../common/spaceScheduleResolver';
import {
  createEmptySpacesLayout,
  XopcReplaceableMobileTab,
  XopcSpacesLayout,
  XopcSpaceSummary,
} from '../common/spacesModels';
import { spacesRepository } from '../repository/spacesRepository';
import { createHarmonySpaceBundleCache } from '../service/spaceBundleCache';
import { XopcSpaceContainerView } from './SpaceContainerView';
import { XopcSpacesHubView } from './SpacesHubView';
import { XopcBottomTabEditorSheet } from './BottomTabEditorSheet';
import { XopcCapabilitiesView } from './CapabilitiesView';
import { XopcCapabilityPanelView } from './CapabilityPanelView';
import { XopcAssistantRecord, XopcAssistantReadTarget, XopcSessionUnreadEventData } from '../model/assistant';
import { appThemeColors, XopcThemeColors } from '../common/themePalette';
import { XopcAssistantSettings } from './AssistantSettings';
import { XopcAssistantOverview } from './AssistantOverview';
import { XopcChatOptionsViewModel } from '../viewmodel/chatOptionsViewModel';
import { XopcChatView } from './ChatView';
import { XopcSessionsView } from './SessionsView';
import { XopcChatSidebar } from './ChatSidebar';
import { XopcConnectAppsSheet } from './ConnectAppsSheet';
import { XopcSessionsViewModel } from '../viewmodel/sessionsViewModel';
import { XopcSidebarDisplayViewModel } from '../viewmodel/sidebarDisplayViewModel';
import { XopcConnectAppsViewModel } from '../viewmodel/connectAppsViewModel';
import { cloudRuntimeModel, XopcCloudRuntimeViewModel } from '../viewmodel/cloudRuntimeViewModel';
import { XopcSidebarGroupBy, XopcSidebarSessionFilter, XopcSidebarSortBy } from '../common/sidebarPreferences';
import { XopcSessionItem } from '../model/chat';
import { XopcFloatingTabBar } from './FloatingTabBar';
import { CHAT_COMPLIANCE_FOOTER_HEIGHT_VP, XopcChatComplianceNotice } from './ComplianceDisclosure';
import { complianceStore, XopcComplianceStore } from '../service/complianceStore';
import { XopcUnreadClearOverlay } from './UnreadClearOverlay';
import { XopcUnreadSwipeState } from '../common/unreadSwipeClear';
import { XopcEvent } from '../model/realtime';
import { realtimeClient } from '../service/realtimeClient';
import { newSessionPreferences, XopcLastChatTab } from '../service/newSessionPreferences';
import {
  canStartChatSidebarPan,
  CHAT_MESSAGE_TAP_SLOP_VP,
  CHAT_SIDEBAR_PAN_DISTANCE_VP,
  chatSidebarDragProgress,
  isSidebarGestureSuppressed,
  ROOT_TAB_SIDEBAR_PAN_TAG,
  shouldOpenChatSidebar,
  shouldYieldSidebarPanToPager,
  shouldYieldSidebarPanToTag,
  SIDEBAR_GESTURE_SUPPRESS_MS,
} from '../common/chatSidebarGesture';
import { XopcWorkspaceView } from './WorkspaceView';
import { XopcProjectSpaceView } from './ProjectSpaceView';
import { XopcNotesView } from './NotesView';
import { XopcNotesTabView } from './NotesTabView';
import { XopcSpaceLibraryView, XopcLibraryOrigin } from './SpaceLibraryView';
import { XopcChatAttachment, XopcContextRef } from '../model/chat';
import { XopcChatDrafts } from '../service/chatDrafts';
import { gatewaySession } from '../service/gatewaySession';
import { XopcFilesView } from './FilesView';
import { XopcSettingsView } from './SettingsView';
import { XopcModelSettingsView } from './ModelSettingsView';
import { XopcAutomationsTabView } from './AutomationsTabView';
import { XopcAutomationThreadView } from './AutomationThreadView';
import { XopcShareCenterView } from './ShareCenterView';
import { XopcAboutYouView } from './AboutYouView';
import { XopcShareIntakeDialog } from './ShareIntakeDialog';
import { XopcIncomingShare } from '../model/share';
import { XopcChatRepository } from '../repository/chatRepository';
import { XopcWorkspaceRepository } from '../repository/workspaceRepository';
import { appSettings } from '../service/settings';
import {
  MobileAppAppearanceResult,
  MobileAppReminderResult,
  MobileAppScanResult,
  MobileAppUIStateSnapshot,
  registerMobileAppToolHooks,
} from '../service/mobileAppToolBridge';
import {
  nativeClipboardWrite,
  nativeScanDocument,
  nativeScheduleReminder,
  nativeShareContent,
} from '../service/mobileAppNativeActions';
import { XopcHttpError } from '../service/transport';
import { XopcAssistantViewModel } from '../viewmodel/assistantViewModel';
import { userErrorMessage } from '../common/userError';
import { shareIntake, XopcShareIntake } from '../service/shareIntake';
import { XopcMobileRoute } from '../model/home';
import { pushNotifications } from '../service/pushNotifications';
import { notificationNavigation } from '../service/notificationNavigation';
import { spaceRemixDeepLinkInbox } from '../service/spaceRemixDeepLink';
import { isBrowserTakeoverNotification, XopcNotificationRoute } from '../common/notificationRoute';
import { layoutState, XopcLayoutState } from '../service/layoutState';
import { accessibility } from '@kit.AccessibilityKit';
import { chatDraftIntake } from '../service/chatDraftIntake';
import { resolveAssistantPromptCaretOffset } from '../model/assistantOverview';
import {
  XopcBrandLoading,
  XOPC_BOTTOM_SEARCH_CLEARANCE_VP,
  XOPC_DOCK_FADE_HEIGHT_VP,
  XOPC_DOCK_SEARCH_HEIGHT_VP,
  XOPC_PAGE_HEADER_HEIGHT_VP,
  xopcDockGradient,
  XopcDockSearchBar,
  XopcErrorState,
  XopcPageBottomSearchBar,
  XopcPageHeader,
} from './MobileComponents';
import { common } from '@kit.AbilityKit';
import { noteRecordingCapture, XopcNoteRecordingCapture } from '../service/noteRecordingCapture';
import { XopcNoteRepository } from '../repository/noteRepository';
import { XopcDeviceCrypto } from '../service/deviceCrypto';
import { generatedMusicPlayback, XopcGeneratedMusicPlayback } from '../service/generatedMusicPlayback';
import { XopcMusicMiniPlayer } from './MusicPlaybackView';
import { voiceCall, XopcVoiceCall } from '../service/voiceCall';
import { browserLiveController } from '../service/browserLiveAccess';
import { connectionModel, XopcConnectionViewModel } from '../viewmodel/connectionViewModel';

class XopcMoreCard {
  readonly label: Resource;
  readonly icon: Resource;
  readonly tone: string;
  readonly page: string;
  readonly id: string;
  readonly group: 'workspace' | 'capabilities' | 'me';
  readonly itemId: string;

  constructor(
    label: Resource, icon: Resource, tone: string, page: string, id: string,
    group: 'workspace' | 'capabilities' | 'me' = 'workspace', itemId: string = '',
  ) {
    this.label = label;
    this.icon = icon;
    this.tone = tone;
    this.page = page;
    this.id = id;
    this.group = group;
    this.itemId = itemId;
  }
}

interface XopcMoreCardFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MORE_CARDS: XopcMoreCard[] = [
  new XopcMoreCard($r('app.string.more_app_workshop'), $r('app.media.more_workshop'), 'blue', 'spaces-hub', 'more-spaces', 'workspace'),
  new XopcMoreCard($r('app.string.projects'), $r('app.media.more_projects'), 'amber', 'projects', 'more-projects', 'workspace'),
  new XopcMoreCard($r('app.string.tasks'), $r('app.media.chat_dock_progress'), 'blue', 'tasks', 'more-tasks', 'workspace'),
  new XopcMoreCard($r('app.string.automations'), $r('app.media.more_automations'), 'purple', 'automations', 'more-automations', 'workspace'),
  new XopcMoreCard($r('app.string.notes'), $r('app.media.more_notes'), 'mint', 'notes-list', 'more-notes', 'workspace'),
  new XopcMoreCard($r('app.string.library_title'), $r('app.media.more_library'), 'neutral', 'library', 'more-library', 'workspace'),
  new XopcMoreCard($r('app.string.capability_skills'), $r('app.media.more_skills'), 'amber', 'capabilities', 'more-capability-skills', 'capabilities', 'skills'),
  new XopcMoreCard($r('app.string.capability_connections'), $r('app.media.more_connections'), 'mint', 'capabilities', 'more-capability-connections', 'capabilities', 'connections'),
  new XopcMoreCard($r('app.string.device_connection_devices'), $r('app.media.more_devices'), 'neutral', 'capabilities', 'more-capability-devices', 'capabilities', 'devices'),
  new XopcMoreCard($r('app.string.capability_agents'), $r('app.media.more_agents'), 'purple', 'capabilities', 'more-capability-agents', 'capabilities', 'agents'),
  new XopcMoreCard($r('app.string.capability_channels'), $r('app.media.more_channels'), 'mint', 'capabilities', 'more-capability-channels', 'capabilities', 'channels'),
  new XopcMoreCard($r('app.string.about_you'), $r('app.media.more_profile'), 'blue', 'about-you', 'more-about-you', 'me'),
  new XopcMoreCard($r('app.string.sidebar_share_center'), $r('app.media.more_share'), 'mint', 'sharing', 'more-share-center', 'me'),
];

@ComponentV2
export struct XopcHomeView {
  @Param gatewayId: string = '';
  @Param openSettingsOnMount: boolean = false;
  @Local profileOptions: XopcChatOptionsViewModel = new XopcChatOptionsViewModel();
  @Local colors: XopcThemeColors = appThemeColors;
  @Local compliance: XopcComplianceStore = complianceStore;
  @Local connection: XopcConnectionViewModel = connectionModel;
  @Local cloudRuntime: XopcCloudRuntimeViewModel = cloudRuntimeModel;
  @Local connectApps: XopcConnectAppsViewModel = new XopcConnectAppsViewModel();
  @Local connectAppsOpen: boolean = false;
  @Local connectAppsView: string = 'discover';
  private pendingConnectAppsPrompt: string = '';
  @Local capture: XopcNoteRecordingCapture = noteRecordingCapture;
  @Local recordingViewportWidth: number = 0;
  @Local sidebarOpen: boolean = false;
  @Local sidebarMounted: boolean = false;
  @Local sidebarProgress: number = 0;
  @Computed get sidebarWidth(): number { return Math.min(this.recordingViewportWidth * 0.84, 350); }
  @Computed get sidebarUserDisplayName(): string {
    if (this.connection.activeIsCloud) {
      const cloudName = this.cloudRuntime.displayName.trim();
      if (cloudName.length > 0) return cloudName;
      const cloudEmail = this.cloudRuntime.email.trim();
      if (cloudEmail.length > 0) return cloudEmail;
    }
    const gatewayName = this.connection.gatewayName.trim();
    if (gatewayName.length > 0) return gatewayName;
    return 'XOPC';
  }
  private sidebarDragging: boolean = false;
  private sidebarGestureSuppressedUntilMs: number = 0;
  private sidebarTransition: number = 0;

  // Multi-stack tab navigation state
  private tabNav: XopcMobileTabNavState = new XopcMobileTabNavState();
  private adaStack: NavPathStack = new NavPathStack();
  private conversationsStack: NavPathStack = new NavPathStack();
  private notesStack: NavPathStack = new NavPathStack();
  private automationsStack: NavPathStack = new NavPathStack();
  private libraryStack: NavPathStack = new NavPathStack();
  private moreStack: NavPathStack = new NavPathStack();
  private pinnedSpaceStack: NavPathStack = new NavPathStack();
  @Local selectedTab: XopcMobileTab = 'conversations';
  @Local adaDepth: number = 0;
  @Local conversationsDepth: number = 0;
  @Local adaRootSettled: boolean = true;
  @Local conversationsRootSettled: boolean = true;
  @Local notesDepth: number = 0;
  @Local automationsDepth: number = 0;
  @Local libraryDepth: number = 0;
  @Local moreDepth: number = 0;
  @Local pinnedSpaceDepth: number = 0;
  @Local adaTopRoute: string = '';
  @Local conversationsTopRoute: string = '';
  @Local notesTopRoute: string = '';
  @Local automationsTopRoute: string = '';
  @Local libraryTopRoute: string = '';
  @Local moreTopRoute: string = '';
  @Local ordinaryRootId: string = '';
  @Local ordinaryRootError: string = '';
  @Local dockSearchOpen: boolean = false;
  @Local dockSearchQuery: string = '';
  @Local notesSearchOpen: boolean = false;
  @Local automationsSearchOpen: boolean = false;
  @Local librarySearchOpen: boolean = false;
  @Local tabSearchDismissToken: number = 0;
  @Local pushedMoreSearchOpen: boolean = false;
  @Local pushedMoreQuery: string = '';
  @Local moreMenuCardKey: string = '';
  private moreMenuAction?: () => void;
  @Local moreEditing: boolean = false;
  @Local moreEditingPushed: boolean = false;
  @Local moreSavedOrder: string[] = [];
  @Local moreDraftOrder: string[] = [];
  @Local moreWigglePhase: boolean = false;
  @Local moreDragId: string = '';
  @Local moreDropId: string = '';
  @Local moreDragX: number = 0;
  @Local moreDragY: number = 0;
  private moreWiggleTimer: number = -1;
  private moreCardFrames: Map<string, XopcMoreCardFrame> = new Map<string, XopcMoreCardFrame>();
  @Local sidebarSessions: XopcSessionsViewModel = new XopcSessionsViewModel(true);
  @Local sidebarDisplay: XopcSidebarDisplayViewModel = new XopcSidebarDisplayViewModel();
  @Local sidebarMenuOpen: boolean = false;
  @Local sidebarDismissMenuRevision: number = 0;
  private sidebarConnectionRevision: number = gatewaySession.connectionRevision();
  @Local pinnedSpaceTopRoute: string = '';
  @Local spaces: XopcSpaceSummary[] = [];
  @Local spacesLayout: XopcSpacesLayout = createEmptySpacesLayout();
  private savingMoreShortcut: boolean = false;
  @Local visibleBottomTabs: XopcMobileTab[] = PRIMARY_MOBILE_TABS.slice();
  @Local activeScheduledSpaceIds: string[] = [];
  @Local spaceLabels: Record<string, string> = {};
  @Local pinnedSpacesForKeepAlive: XopcSpaceSummary[] = [];
  @Local tabEditorRequest: XopcBottomTabEditorRequest | null = null;
  @Local spaceArrivalReloadTargetId: string = '';
  @Local spaceArrivalReloadToken: number = 0;
  private tabEditorSaving: boolean = false;
  private tabEditorTokenCounter: number = 1;
  @Local tabTopEntries: Map<XopcMobileTab, number> = new Map<XopcMobileTab, number>();
  private nextStackEntryId: number = 0;
  @Local adaScrollRevision: number = 0;
  @Local conversationsScrollRevision: number = 0;
  @Local notesScrollRevision: number = 0;
  @Local automationsScrollRevision: number = 0;
  @Local automationsRefreshRevision: number = 0;
  @Local libraryScrollRevision: number = 0;

  // Isolated Ada (L0) state vs ordinary session-chat (L1) & project-chat (L1) state
  @Local adaChatReady: boolean = false;
  @Local initialChatError: string = '';
  @Local adaConversationId: string = '';
  @Local adaRequestRevision: number = 0;
  @Local adaFocusRevision: number = 0;
  @Local adaRequestedDraft: string = '';
  @Local sessionChatId: string = '';
  @Local sessionChatRequestRevision: number = 0;
  @Local sessionChatFocusRevision: number = 0;
  @Local projectConversationId: string = '';

  // Overlay & back handlers
  @Local chatOverlayActive: boolean = false;
  @Local libraryDetailOpen: boolean = false;
  private notesBackHandler?: () => boolean;
  private automationsBackHandler?: () => boolean;
  private libraryBackHandler?: () => boolean;
  private pushedBackHandlers: Map<string, () => boolean> = new Map<string, () => boolean>();
  @Local music: XopcGeneratedMusicPlayback = generatedMusicPlayback;
  @Local call: XopcVoiceCall = voiceCall;
  @Local layout: XopcLayoutState = layoutState;
  @Local assistant: XopcAssistantViewModel = new XopcAssistantViewModel();
  @Local unreadSwipeState: XopcUnreadSwipeState = new XopcUnreadSwipeState();
  @Local assistantReadTarget: XopcAssistantReadTarget | undefined = undefined;
  @Local intake: XopcShareIntake = shareIntake;
  private chatRepository: XopcChatRepository = new XopcChatRepository();
  private workspaceRepository: XopcWorkspaceRepository = new XopcWorkspaceRepository();
  private noteRepository: XopcNoteRepository = new XopcNoteRepository();
  private noteCrypto: XopcDeviceCrypto = new XopcDeviceCrypto();
  private taskOpening: boolean = false;
  private automationOpening: boolean = false;
  private ordinaryOpening: boolean = false;
  private noteCaptureOpening: boolean = false;
  private disposed: boolean = false;
  private navigationRevision: number = 0;
  private readonly onMotionChange = (reduced: boolean): void => { layoutState.reduceMotion = reduced; };
  private attentionTimer: number = -1;
  private sidebarRefreshTimer: number = -1;
  private stopSessionUnreadListener?: () => void;
  private sessionReadTarget?: XopcAssistantReadTarget;

  @Computed get activeStackDepth(): number {
    if (this.selectedTab === 'conversations') return this.conversationsDepth;
    if (this.selectedTab === 'notes') return this.notesDepth;
    if (this.selectedTab === 'automations') return this.automationsDepth;
    if (this.selectedTab === 'library') return this.libraryDepth;
    if (this.selectedTab === 'more') return this.moreDepth;
    if (isPinnedSpaceTab(this.selectedTab)) return this.pinnedSpaceDepth;
    return this.adaDepth;
  }

  @Computed get detailRoute(): string {
    if (this.selectedTab === 'conversations') return this.conversationsTopRoute;
    if (this.selectedTab === 'notes') return this.notesTopRoute;
    if (this.selectedTab === 'automations') return this.automationsTopRoute;
    if (this.selectedTab === 'library') return this.libraryTopRoute;
    if (this.selectedTab === 'more') return this.moreTopRoute;
    if (isPinnedSpaceTab(this.selectedTab)) return this.pinnedSpaceTopRoute;
    return this.adaTopRoute;
  }

  @Computed get detailVisible(): boolean {
    return this.activeStackDepth > 0;
  }

  @Computed get fullScreenOverlayActive(): boolean {
    return this.chatOverlayActive || this.libraryDetailOpen
      || !!this.intake.pending || (this.call.phase !== 'idle' && this.call.expanded) || this.music.expanded;
  }

  @Computed get showDockSearch(): boolean {
    return this.activeStackDepth === 0 && this.selectedTab !== 'conversations' && this.selectedTab !== 'ada' &&
      this.selectedTab !== 'notes' && this.selectedTab !== 'automations' && this.selectedTab !== 'library' &&
      !this.moreEditing && !this.fullScreenOverlayActive && !this.sidebarMounted &&
      (this.dockSearchOpen || !this.layout.keyboardVisible);
  }

  @Computed get showBottomTabBar(): boolean {
    return !this.dockSearchOpen && !(this.selectedTab === 'notes' && this.notesSearchOpen) &&
      !(this.selectedTab === 'automations' && this.automationsSearchOpen) &&
      !(this.selectedTab === 'library' && this.librarySearchOpen) &&
      shouldShowBottomTabBar(this.activeStackDepth, this.layout.keyboardVisible, this.fullScreenOverlayActive);
  }

  @Computed get bottomChromeInset(): number {
    return bottomChromeInsetFor(this.showBottomTabBar);
  }

  @Computed get showRootChatComplianceNotice(): boolean {
    return this.showBottomTabBar
      && (this.selectedTab === 'ada' || this.selectedTab === 'conversations')
      && this.compliance.policy.chat.persistentNotice !== 'off';
  }

  @Computed get rootChatReservesTabBar(): boolean {
    const keyboardOnRootChat = this.layout.keyboardVisible && this.activeStackDepth === 0
      && (this.selectedTab === 'ada' || this.selectedTab === 'conversations');
    return !keyboardOnRootChat && !this.fullScreenOverlayActive;
  }

  @Computed get rootChatBottomInset(): number {
    // Keep the root chat bottom inset stable across child push/pop transitions so the
    // underlying root chat does not collapse and reflow when returning from a subpage.
    return this.rootChatReservesTabBar
      ? bottomChromeInsetFor(true)
        + (this.compliance.policy.chat.persistentNotice !== 'off' ? CHAT_COMPLIANCE_FOOTER_HEIGHT_VP : 0)
        + this.getUIContext().px2vp(this.layout.systemBottomInsetPx)
      : 0;
  }

  @Computed get rootChatSafeAreaEdges(): LayoutSafeAreaEdge[] {
    return this.rootChatReservesTabBar || this.layout.keyboardVisible
      ? [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM] : [LayoutSafeAreaEdge.TOP];
  }

  @Computed get dockHeight(): number {
    return (this.showDockSearch ? XOPC_DOCK_FADE_HEIGHT_VP + XOPC_DOCK_SEARCH_HEIGHT_VP : 0)
      + (this.showGlobalMusicMiniPlayer ? 64 : 0)
      + (this.showBottomTabBar ? bottomChromeInsetFor(true) : 0)
      + (this.showRootChatComplianceNotice ? CHAT_COMPLIANCE_FOOTER_HEIGHT_VP : 0);
  }

  @Computed get notesTabBottomInset(): number {
    const tabBarVisible = this.notesDepth === 0 && !this.notesSearchOpen && !this.layout.keyboardVisible
      && !this.fullScreenOverlayActive;
    return bottomChromeInsetFor(tabBarVisible);
  }

  @Computed get automationsTabBottomInset(): number {
    // Keep the root list dock anchored during push/pop transitions so the floating search/+New
    // bar does not snap downward while the Automations list slides underneath the detail page.
    const tabBarVisible = !this.automationsSearchOpen && !this.layout.keyboardVisible
      && !this.fullScreenOverlayActive;
    return bottomChromeInsetFor(tabBarVisible);
  }

  @Computed get libraryTabBottomInset(): number {
    const tabBarVisible = this.libraryDepth === 0 && !this.librarySearchOpen && !this.layout.keyboardVisible
      && !this.fullScreenOverlayActive;
    const miniPlayerVisible = this.libraryDepth === 0 && !this.fullScreenOverlayActive
      && !!this.music.track && !this.librarySearchOpen;
    return bottomChromeInsetFor(tabBarVisible) + (miniPlayerVisible ? 64 : 0);
  }

  @Computed get pinnedSpaceBottomInset(): number {
    const baseTabBar = bottomChromeInsetFor(!this.dockSearchOpen && !this.layout.keyboardVisible && !this.fullScreenOverlayActive);
    const searchAllowance = !this.fullScreenOverlayActive && (this.dockSearchOpen || !this.layout.keyboardVisible)
      ? XOPC_DOCK_SEARCH_HEIGHT_VP + XOPC_DOCK_FADE_HEIGHT_VP : 0;
    return baseTabBar + searchAllowance;
  }

  @Computed get tabContentBottomInset(): number {
    // Keep search-dock tabs (More) on a tab-local bottom inset so
    // switching away to Chat/Notes does not trigger cross-tab padding jumps on hidden tabs.
    const baseTabBar = bottomChromeInsetFor(!this.dockSearchOpen && !this.layout.keyboardVisible && !this.fullScreenOverlayActive);
    const searchAllowance = !this.moreEditing && !this.fullScreenOverlayActive && (this.dockSearchOpen || !this.layout.keyboardVisible)
      ? XOPC_DOCK_SEARCH_HEIGHT_VP + XOPC_DOCK_FADE_HEIGHT_VP : 0;
    return baseTabBar + searchAllowance + (this.music.track && !this.dockSearchOpen ? 64 : 0);
  }

  @Computed get allowSidebarEdgeSwipe(): boolean {
    return !this.moreEditing && !this.dockSearchOpen && !(this.selectedTab === 'notes' && this.notesSearchOpen) &&
      !(this.selectedTab === 'automations' && this.automationsSearchOpen) &&
      !(this.selectedTab === 'library' && this.librarySearchOpen) &&
      shouldAllowSidebarEdgeSwipe(this.activeStackDepth, this.sidebarMounted, this.fullScreenOverlayActive);
  }

  @Computed get viewedAssistant(): XopcAssistantReadTarget | undefined {
    const target = this.assistantReadTarget;
    if (!this.adaChatReady || !target || target.conversationId !== this.adaConversationId) return undefined;
    if (!shouldMarkAssistantViewed(this.selectedTab, this.activeStackDepth, this.sidebarMounted,
      this.layout.foreground, this.fullScreenOverlayActive)) {
      return undefined;
    }
    return target;
  }

  private viewedSessionTarget(): XopcAssistantReadTarget | undefined {
    const target = this.sessionReadTarget;
    if (!target || !this.layout.foreground || this.sidebarMounted || this.fullScreenOverlayActive) return undefined;
    if (target.conversationId === this.adaConversationId || target.conversationId !== this.visibleConversationId) return undefined;
    return target;
  }

  @Computed get visibleConversationId(): string {
    if (this.detailRoute === 'session-chat') return this.sessionChatId;
    if (this.selectedTab === 'conversations' && !this.detailVisible) return this.ordinaryRootId;
    if (this.detailRoute === 'project-chat') return this.projectConversationId;
    return '';
  }

  @Computed get notesListVisible(): boolean {
    return (this.selectedTab === 'notes' && this.notesDepth === 0) || this.detailRoute === 'notes-list';
  }

  @Computed get showGlobalMusicMiniPlayer(): boolean {
    if (!this.music.track) return false;
    if (this.activeStackDepth === 0) {
      return (this.selectedTab === 'library' && !this.librarySearchOpen)
        || (this.selectedTab === 'more' && !this.dockSearchOpen);
    }
    return this.detailRoute !== 'library' && this.detailRoute !== 'notes-list'
      && this.detailRoute !== 'more' && this.detailRoute !== 'capabilities'
      && this.detailRoute !== 'spaces-hub' && this.detailRoute !== 'files'
      && this.detailRoute !== 'session-files' && this.detailRoute !== 'about-you'
      && this.detailRoute !== 'user-goals' && this.detailRoute !== 'tasks'
      && this.detailRoute !== 'projects' && this.detailRoute !== 'automations'
      && this.detailRoute !== 'sessions' && this.detailRoute !== 'sessions-search'
      && this.detailRoute !== 'session-chat' && this.detailRoute !== 'project-chat'
      && this.detailRoute !== 'task-conversation' && this.detailRoute !== 'automation-configuration-chat';
  }

  @Computed get recordingAvailable(): boolean {
    return this.capture.active;
  }

  private stackFor(tab: XopcMobileTab): NavPathStack {
    if (tab === 'conversations') return this.conversationsStack;
    if (tab === 'notes') return this.notesStack;
    if (tab === 'automations') return this.automationsStack;
    if (tab === 'library') return this.libraryStack;
    if (tab === 'more') return this.moreStack;
    if (isPinnedSpaceTab(tab)) return this.pinnedSpaceStack;
    return this.adaStack;
  }

  private activeStack(): NavPathStack {
    return this.stackFor(this.selectedTab);
  }

  private placeDestination(stack: NavPathStack, route: XopcMobileRoute, replace: boolean = false,
    animated: boolean = true): void {
    route.stackEntryId = ++this.nextStackEntryId;
    if (replace) stack.replacePath({ name: route.page, param: route }, animated);
    else stack.pushPath({ name: route.page, param: route }, animated);
  }

  private updateTabStackMetrics(tab: XopcCoreMobileTab, stack: NavPathStack, topName: string, settled: boolean = false): void {
    const depth = stack.size();
    const routes: XopcMobileRoute[] = [];
    for (let index = 0; index < depth; index++) {
      const param = stack.getParamByIndex(index) as XopcMobileRoute | undefined;
      if (param) routes.push(param);
    }
    this.tabNav.syncStack(tab, routes);
    const entryId = routes[routes.length - 1]?.stackEntryId;
    if (entryId === undefined) this.tabTopEntries.delete(tab);
    else if (this.tabTopEntries.get(tab) !== entryId) this.tabTopEntries.set(tab, entryId);
    if (tab === 'ada') {
      this.adaDepth = depth;
      this.adaTopRoute = depth > 0 ? topName : '';
      if (depth > 0) this.adaRootSettled = false;
      else if (settled) this.adaRootSettled = true;
    } else if (tab === 'conversations') {
      this.conversationsDepth = depth;
      this.conversationsTopRoute = depth > 0 ? topName : '';
      if (depth > 0) this.conversationsRootSettled = false;
      else if (settled) this.conversationsRootSettled = true;
    } else if (tab === 'notes') {
      this.notesDepth = depth;
      this.notesTopRoute = depth > 0 ? topName : '';
    } else if (tab === 'automations') {
      this.automationsDepth = depth;
      this.automationsTopRoute = depth > 0 ? topName : '';
    } else if (tab === 'more') {
      this.moreDepth = depth;
      this.moreTopRoute = depth > 0 ? topName : '';
    } else {
      this.libraryDepth = depth;
      this.libraryTopRoute = depth > 0 ? topName : '';
    }
    if (this.adaTopRoute !== 'session-chat' && this.conversationsTopRoute !== 'session-chat'
      && this.notesTopRoute !== 'session-chat' && this.automationsTopRoute !== 'session-chat'
      && this.libraryTopRoute !== 'session-chat' && this.moreTopRoute !== 'session-chat') {
      this.sessionChatId = '';
    }
  }

  private attachStackInterception(tab: XopcCoreMobileTab, stack: NavPathStack): void {
    stack.setInterception({
      willShow: (_from: NavDestinationContext | NavBar, to: NavDestinationContext | NavBar): void => {
        const name = typeof to === 'string' ? '' : to.pathInfo.name;
        this.updateTabStackMetrics(tab, stack, name, false);
      },
      didShow: (_from: NavDestinationContext | NavBar, to: NavDestinationContext | NavBar): void => {
        const name = typeof to === 'string' ? '' : to.pathInfo.name;
        this.updateTabStackMetrics(tab, stack, name, true);
      },
    });
  }

  private attachPinnedSpaceStackInterception(): void {
    const sync = (to: NavDestinationContext | NavBar): void => {
      const name = typeof to === 'string' ? '' : to.pathInfo.name;
      const depth = this.pinnedSpaceStack.size();
      const routes: XopcMobileRoute[] = [];
      for (let index = 0; index < depth; index++) {
        const param = this.pinnedSpaceStack.getParamByIndex(index) as XopcMobileRoute | undefined;
        if (param) routes.push(param);
      }
      if (isPinnedSpaceTab(this.selectedTab)) {
        this.tabNav.syncStack(this.selectedTab, routes);
      }
      this.pinnedSpaceDepth = depth;
      this.pinnedSpaceTopRoute = depth > 0 ? name : '';
    };
    this.pinnedSpaceStack.setInterception({
      willShow: (_from: NavDestinationContext | NavBar, to: NavDestinationContext | NavBar): void => { sync(to); },
      didShow: (_from: NavDestinationContext | NavBar, to: NavDestinationContext | NavBar): void => { sync(to); },
    });
  }

  private findSpaceById(id: string): XopcSpaceSummary | undefined {
    if (!id) return undefined;
    return this.spaces.find((item: XopcSpaceSummary): boolean => item.extensionId === id || item.id === id);
  }

  private recomputeSpacesLayout(): void {
    const installedIds = installedSpaceExtensionIds(this.spaces);
    const resolved = resolveMobileTabLayout(
      this.spacesLayout,
      installedIds,
      [],
      Date.now(),
      true,
    );
    this.visibleBottomTabs = resolved.visibleBottomTabs;
    this.activeScheduledSpaceIds = resolved.activeScheduledSpaceIds;
    const labels: Record<string, string> = {};
    for (const space of this.spaces) {
      labels[space.extensionId] = space.name || space.extensionId;
    }
    this.spaceLabels = labels;
    const pinnedIds: string[] = [];
    const pinnedSummaries: XopcSpaceSummary[] = [];
    for (const tab of resolved.visibleBottomTabs) {
      if (isPinnedSpaceTab(tab)) {
        const extId = pinnedSpaceIdFromTab(tab);
        pinnedIds.push(extId);
        const match = this.findSpaceById(extId);
        if (match) pinnedSummaries.push(match);
      }
    }
    this.pinnedSpacesForKeepAlive = pinnedSummaries;
    this.tabNav.setPinnedSpaceIds(pinnedIds);
    if (this.tabNav.selectedTab !== this.selectedTab) {
      this.selectedTab = this.tabNav.selectedTab;
    }
  }

  private openBottomTabEditor(initialSelectedTab?: XopcMobileTab, pendingExtensionId?: string): void {
    this.closeDockSearch();
    this.tabEditorTokenCounter++;
    this.tabEditorRequest = {
      token: this.tabEditorTokenCounter,
      initialSelectedTab,
      pendingExtensionId,
    };
  }

  private async applySpacesLayout(nextLayout: XopcSpacesLayout): Promise<void> {
    const previous = this.spacesLayout;
    this.spacesLayout = nextLayout;
    this.recomputeSpacesLayout();
    try {
      const synced = await spacesRepository.patchLayout({
        mobilePins: nextLayout.mobilePins,
        replacedMobileTabs: nextLayout.replacedMobileTabs,
        mobileTabOrder: nextLayout.mobileTabOrder ?? [],
      });
      if (this.disposed) return;
      this.spacesLayout = synced;
      this.recomputeSpacesLayout();
    } catch (err) {
      if (!this.disposed) {
        this.spacesLayout = previous;
        this.recomputeSpacesLayout();
      }
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  private toggleSpaceBottomPin(space: XopcSpaceSummary): void {
    const isPinned = this.spacesLayout.mobilePins.some(
      (entry): boolean => entry.extensionId === space.extensionId,
    );
    if (isPinned) {
      void this.applySpacesLayout(unpinSpaceFromLayout(this.spacesLayout, space.extensionId)).catch((): void => {});
      return;
    }
    const installedIds = new Set<string>(installedSpaceExtensionIds(this.spaces));
    let activeCount = 0;
    for (const pin of this.spacesLayout.mobilePins) {
      if (installedIds.has(pin.extensionId)) activeCount++;
    }
    if (activeCount >= MAX_MOBILE_PINNED_SPACES) {
      this.openBottomTabEditor(undefined, space.extensionId);
      return;
    }
    void this.applySpacesLayout(pinSpaceToLayout(this.spacesLayout, space.extensionId)).catch((): void => {});
  }

  private async refreshSpaces(): Promise<void> {
    try {
      const results = await Promise.all([
        spacesRepository.listSpaces().catch((): XopcSpaceSummary[] => this.spaces),
        spacesRepository.fetchLayout().catch((): XopcSpacesLayout => this.spacesLayout),
      ]);
      if (this.disposed) return;
      this.spaces = results[0];
      this.spacesLayout = results[1];
      this.recomputeSpacesLayout();
      void this.prefetchPinnedSpaceBundles();
    } catch (_err) {}
  }

  private async prefetchPinnedSpaceBundles(): Promise<void> {
    if (this.disposed || this.pinnedSpacesForKeepAlive.length === 0) return;
    const profile = gatewaySession.currentProfile();
    if (!profile) return;
    const scope = profile.gatewayId + '_' + profile.deviceId;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const cache = createHarmonySpaceBundleCache(context);
      for (const space of this.pinnedSpacesForKeepAlive) {
        if (this.disposed) return;
        const releaseId = space.activeReleaseId ?? '';
        if (!releaseId) continue;
        const alreadyCached = await cache.hasBundle(scope, space.extensionId, releaseId);
        if (alreadyCached) continue;
        try {
          const manifest = await spacesRepository.fetchBundle(space.id, releaseId);
          await cache.store(manifest, scope);
        } catch (_bundleErr) {}
      }
    } catch (_err) {}
  }

  private openSpaceByExtensionId(extensionId: string, reloadArrival: boolean = false): void {
    if (reloadArrival) {
      this.spaceArrivalReloadTargetId = extensionId;
      this.spaceArrivalReloadToken++;
    }
    const found = this.findSpaceById(extensionId);
    if (found) {
      this.openSpace(found);
      return;
    }
    this.navigate({ page: 'space-detail', itemId: extensionId });
  }

  private openExtensionNavigationPath(path: string): void {
    const hashIdx = path.indexOf('#');
    const clean = hashIdx >= 0 ? path.slice(0, hashIdx) : path;
    const queryIdx = clean.indexOf('?');
    const pathname = queryIdx >= 0 ? clean.slice(0, queryIdx) : clean;
    const query = queryIdx >= 0 ? clean.slice(queryIdx + 1) : '';
    const segments = pathname.split('/').filter((s: string): boolean => s.length > 0);
    const readParam = (name: string): string => {
      if (!query) return '';
      const pairs = query.split('&');
      for (let i = 0; i < pairs.length; i++) {
        const eq = pairs[i].indexOf('=');
        const key = eq >= 0 ? pairs[i].slice(0, eq) : pairs[i];
        if (key === name) {
          return eq >= 0 ? decodeURIComponent(pairs[i].slice(eq + 1)) : '';
        }
      }
      return '';
    };
    const root = segments[0] ?? '';
    if (root === 'tasks') {
      const taskId = readParam('task') || (segments[1] ? decodeURIComponent(segments[1]) : '');
      if (taskId) {
        this.navigate({ page: 'tasks', itemId: taskId });
      } else {
        this.navigate({ page: 'assistant-overview', itemId: '' });
      }
      return;
    }
    if (root === 'notes') {
      const noteId = segments[1] ? decodeURIComponent(segments[1]) : '';
      if (noteId) {
        this.navigate({ page: 'notes', itemId: noteId });
      } else if (this.visibleBottomTabs.includes('notes')) {
        this.selectTab('notes');
      } else {
        this.navigate({ page: 'notes-list', itemId: '' });
      }
      return;
    }
    if (root === 'chat') {
      const chatId = readParam('conversationId') || (segments[1] ? decodeURIComponent(segments[1]) : '');
      if (chatId) {
        this.openConversationTarget(chatId);
      } else {
        this.selectTab('conversations');
      }
      return;
    }
    if (root === 'projects') {
      this.selectTab('conversations');
      return;
    }
    if (root === 'apps' || root === 'extensions') {
      const rawId = segments[1];
      if (rawId) {
        this.openSpaceByExtensionId(decodeURIComponent(rawId));
      } else {
        this.navigate({ page: 'spaces-hub', itemId: '' });
      }
    }
  }

  private openSpace(space: XopcSpaceSummary): void {
    this.closeSidebar();
    const exists = this.spaces.some(
      (item: XopcSpaceSummary): boolean => item.extensionId === space.extensionId || item.id === space.id,
    );
    if (!exists && space.extensionId) {
      this.spaces = [space, ...this.spaces];
      this.recomputeSpacesLayout();
    }
    const res = this.tabNav.openSpace(space.extensionId);
    this.selectedTab = this.tabNav.selectedTab;
    if (res.operation === 'push') {
      this.placeDestination(this.libraryStack, { page: 'space-detail', itemId: space.extensionId });
    }
  }

  aboutToAppear(): void {
    this.moreSavedOrder = this.validMoreOrder(appSettings.moreCardOrder());
    layoutState.dismissSidebar = (): boolean => this.closeSidebar();
    layoutState.handleBackPress = (): boolean => this.handleBackPress();
    this.attachStackInterception('ada', this.adaStack);
    this.attachStackInterception('conversations', this.conversationsStack);
    this.attachStackInterception('notes', this.notesStack);
    this.attachStackInterception('automations', this.automationsStack);
    this.attachStackInterception('library', this.libraryStack);
    this.attachStackInterception('more', this.moreStack);
    this.tabNav.selectedTab = this.selectedTab;
    this.attachPinnedSpaceStackInterception();
    pushNotifications.restore();
    const captureContext = this.getUIContext().getHostContext() as common.UIAbilityContext;
    registerMobileAppToolHooks({
      readUIState: (): MobileAppUIStateSnapshot => ({
        activeTab: this.selectedTab,
        visibleTabs: this.visibleBottomTabs.slice(),
        appearance: appSettings.theme,
        colorPreset: appSettings.colorScheme,
        language: appSettings.effectiveLanguage(),
      }),
      openUI: (target: string, tab: string, spaceId: string): boolean => {
        this.closeSidebar();
        if (target === 'bottom_tab_editor' || target === 'spaces_hub') {
          this.openSidebarRoute({ page: 'spaces-hub', itemId: '' });
          return true;
        }
        if (target === 'settings') {
          this.openSidebarRoute({ page: 'settings', itemId: '' });
          return true;
        }
        if (target === 'search') {
          this.openSidebarRoute({ page: 'sessions-search', itemId: '' });
          return true;
        }
        if (target === 'space' && spaceId.trim().length > 0) {
          const found = this.spaces.find(
            (s: XopcSpaceSummary): boolean => s.extensionId === spaceId || s.id === spaceId,
          );
          if (found) {
            this.openSpace(found);
          } else {
            const res = this.tabNav.openSpace(spaceId);
            this.selectedTab = this.tabNav.selectedTab;
            if (res.operation === 'push') {
              this.placeDestination(this.libraryStack, { page: 'space-detail', itemId: spaceId });
            }
          }
          return true;
        }
        if (target === 'tab' && ['ada', 'conversations', 'notes', 'automations', 'library', 'more'].includes(tab)) {
          this.selectTab(tab as XopcMobileTab);
          return true;
        }
        return false;
      },
      setAppearance: async (appearance: string, colorPreset: string): Promise<MobileAppAppearanceResult> => {
        const nextTheme = appearance || appSettings.theme;
        const nextScheme = colorPreset || appSettings.colorScheme;
        await appSettings.update(captureContext, appSettings.language, nextTheme, nextScheme);
        return { appearance: appSettings.theme, colorPreset: appSettings.colorScheme };
      },
      clipboardWrite: async (text: string): Promise<void> => {
        await nativeClipboardWrite(text);
      },
      shareContent: async (text: string, title: string): Promise<void> => {
        await nativeShareContent(captureContext, text, title);
      },
      scheduleReminder: async (title: string, body: string, afterSeconds: number): Promise<MobileAppReminderResult> => {
        return nativeScheduleReminder(captureContext, title, body, afterSeconds);
      },
      scanDocument: async (mode: string): Promise<MobileAppScanResult> => {
        return nativeScanDocument(captureContext, mode);
      },
    });
    try {
      layoutState.reduceMotion = accessibility.isAnimationReduceEnabledSync();
      accessibility.onAnimationReduceStateChange(this.onMotionChange);
    } catch (_) { layoutState.reduceMotion = true; }
    notificationNavigation.onTarget = (route: XopcNotificationRoute): void => {
      this.applyNotificationRoute(route);
    };
    spaceRemixDeepLinkInbox.onImportUrl = (url: string): void => {
      this.navigate({ page: 'spaces-hub', itemId: url });
    };
    if (this.openSettingsOnMount) this.navigate({ page: 'settings', itemId: '' });
    notificationNavigation.consume();
    spaceRemixDeepLinkInbox.consume();
    this.refreshAssistantUnread();
    this.stopSessionUnreadListener = realtimeClient.addSessionListener((event: XopcEvent): void => {
      if (this.disposed) return;
      if (event.event === 'spaces.layout.updated' || event.event.startsWith('local_app.')) {
        void this.refreshSpaces();
        return;
      }
      if (event.event === 'session.updated') {
        const data = event.data as XopcSessionUnreadEventData | undefined;
        const id = (data?.conversationId ?? data?.key ?? '').trim();
        const name = (data?.name ?? '').trim();
        if (id && name) {
          this.sidebarSessions.patchName(id, name);
          this.sidebarDisplay.patchName(id, name);
        }
      }
      this.assistant.handleSessionsEvent(
        event,
        (): XopcAssistantReadTarget | undefined => this.disposed ? undefined : this.viewedAssistant,
        (): XopcAssistantReadTarget | undefined => this.disposed ? undefined : this.viewedSessionTarget(),
        (): void => { this.scheduleSidebarRefresh(); },
      );
    });
    void this.sidebarDisplay.restorePreferences(this.gatewayId).then((): void => {
      this.sidebarSessions.setSidebarFilter(this.sidebarDisplay.filter);
      if (this.sidebarDisplay.groupBy === 'recent') void this.loadSidebarRecents();
    });
    void this.restoreStartupConversationState();
    void this.restoreInitialChat();
    void this.refreshSpaces();
    void this.connectApps.load();
    this.attentionTimer = setInterval((): void => {
      if (!this.layout.foreground) return;
      if (realtimeClient.currentTransportState().phase !== 'connected') {
        this.refreshAssistantUnread();
      }
      notificationNavigation.flush();
    }, 15000);
  }

  aboutToDisappear(): void {
    this.unreadSwipeState.reset();
    if (this.moreEditing) this.finishMoreEditing(false);
    registerMobileAppToolHooks(undefined);
    chatDraftIntake.clear();
    this.disposed = true;
    this.stopSessionUnreadListener?.();
    this.stopSessionUnreadListener = undefined;
    layoutState.dismissSidebar = undefined;
    layoutState.handleBackPress = undefined;
    layoutState.bottomChromeInset = 0;
    notificationNavigation.onTarget = undefined;
    spaceRemixDeepLinkInbox.onImportUrl = undefined;
    clearInterval(this.attentionTimer);
    clearTimeout(this.sidebarRefreshTimer);
    this.sidebarRefreshTimer = -1;
    this.sidebarSessions.dispose();
    this.sidebarDisplay.dispose();
    try { accessibility.offAnimationReduceStateChange(this.onMotionChange); } catch (_) {}
  }

  @Monitor('bottomChromeInset')
  syncBottomChromeInset(): void {
    this.layout.bottomChromeInset = this.bottomChromeInset;
  }

  @Monitor('showBottomTabBar', 'layout.foreground')
  onUnreadSwipeVisibilityChanged(): void {
    if (!this.showBottomTabBar || !this.layout.foreground) {
      this.unreadSwipeState.reset();
    }
  }

  private async handleClearTabUnread(tab: XopcMobileTab): Promise<void> {
    const isZh = appSettings.effectiveLanguage().startsWith('zh');
    if (tab === 'conversations') {
      const count = this.assistant.conversationsTotalUnread;
      const ok = await this.assistant.markAllOrdinaryConversationsRead();
      if (this.disposed) return;
      if (ok) {
        const message = isZh
          ? (count > 0 ? '已清除 ' + count.toString() + ' 条对话未读' : '已清除对话未读')
          : (count > 0 ? 'Cleared ' + count.toString() + ' unread messages' : 'Cleared unread messages');
        xopcToast(this.getUIContext(), message);
      } else {
        xopcToast(this.getUIContext(), isZh ? '网络异常，未读清除失败' : 'Network error, failed to clear unread');
      }
      return;
    }
    if (tab === 'ada') {
      const rawName = (this.assistant.record?.displayName ?? '').trim();
      const assistantName = rawName.length > 0 ? rawName : 'Ada';
      const ok = await this.assistant.markAssistantAllRead();
      if (this.disposed) return;
      if (ok) {
        xopcToast(this.getUIContext(), isZh ? '已清除 ' + assistantName + ' 未读' : 'Cleared ' + assistantName + ' unread');
      } else {
        xopcToast(this.getUIContext(), isZh ? '网络异常，未读清除失败' : 'Network error, failed to clear unread');
      }
    }
  }

  @Monitor('connection.accountSettingsTrigger')
  onAccountSettingsTriggered(): void {
    if (this.connection.accountSettingsTrigger > 0) {
      this.navigate({ page: 'settings', itemId: 'account' });
    }
  }

  @Monitor('gatewayId')
  onGatewayIdChanged(): void {
    if (!this.gatewayId) return;
    this.resetForGatewaySwitch();
    void this.loadSidebarRecents();
    void this.restoreStartupConversationState();
    this.refreshAssistantUnread();
    void this.restoreInitialChat();
    void this.refreshSpaces();
    void this.connectApps.load(true);
  }

  private resetForGatewaySwitch(): void {
    clearTimeout(this.sidebarRefreshTimer);
    this.sidebarRefreshTimer = -1;
    this.unreadSwipeState.reset();
    this.navigationRevision++;
    this.tabNav.resetForGatewaySwitch();
    this.adaStack.clear(false);
    this.conversationsStack.clear(false);
    this.adaRootSettled = true;
    this.conversationsRootSettled = true;
    this.notesStack.clear(false);
    this.automationsStack.clear(false);
    this.libraryStack.clear(false);
    this.moreStack.clear(false);
    this.pinnedSpaceStack.clear(false);
    this.pinnedSpaceDepth = 0;
    this.pinnedSpaceTopRoute = '';
    this.spaces = [];
    this.spacesLayout = createEmptySpacesLayout();
    this.tabEditorRequest = null;
    this.visibleBottomTabs = PRIMARY_MOBILE_TABS.slice();
    this.activeScheduledSpaceIds = [];
    this.spaceLabels = {};
    this.sidebarOpen = false;
    this.sidebarMounted = false;
    this.sidebarProgress = 0;
    this.sidebarDragging = false;
    this.connectAppsOpen = false;
    this.connectAppsView = 'discover';
    this.pendingConnectAppsPrompt = '';
    this.connectApps.reset();
    this.selectedTab = 'conversations';
    this.tabNav.selectedTab = 'conversations';
    this.ordinaryRootId = '';
    this.ordinaryRootError = '';
    this.resetSidebarSessions();
    this.dockSearchOpen = false;
    this.dockSearchQuery = '';
    this.notesSearchOpen = false;
    this.automationsSearchOpen = false;
    this.librarySearchOpen = false;
    this.tabSearchDismissToken++;
    this.pushedMoreSearchOpen = false;
    this.pushedMoreQuery = '';
    this.pushedBackHandlers.clear();
    this.adaDepth = 0;
    this.conversationsDepth = 0;
    this.notesDepth = 0;
    this.automationsDepth = 0;
    this.libraryDepth = 0;
    this.moreDepth = 0;
    this.adaTopRoute = '';
    this.conversationsTopRoute = '';
    this.notesTopRoute = '';
    this.automationsTopRoute = '';
    this.libraryTopRoute = '';
    this.moreTopRoute = '';
    this.tabTopEntries.clear();
    this.adaChatReady = false;
    this.adaConversationId = '';
    this.initialChatError = '';
    this.sessionChatId = '';
    this.projectConversationId = '';
    this.assistantReadTarget = undefined;
  }

  @Monitor('music.sourceRevision')
  onMusicSource(): void {
    const track = this.music.track;
    if (track) this.openConversationTarget(track.conversationId);
  }

  private popActiveStack(): void {
    const stack = this.activeStack();
    if (stack.size() > 0) {
      this.tabNav.popTab(this.selectedTab);
      stack.pop();
    }
  }

  private dockSearchLabel(): Resource {
    if (this.selectedTab === 'notes') return $r('app.string.search_notes');
    if (this.selectedTab === 'automations') return $r('app.string.search_automations');
    if (this.selectedTab === 'library') return $r('app.string.dock_search_files');
    if (isPinnedSpaceTab(this.selectedTab)) return $r('app.string.dock_search_page');
    return $r('app.string.dock_search_features');
  }

  private closeDockSearch(): void {
    if (!this.dockSearchOpen) return;
    this.dockSearchOpen = false;
    this.dockSearchQuery = '';
    this.getUIContext().getFocusController().clearFocus();
  }

  @Monitor('activeStackDepth', 'fullScreenOverlayActive')
  closeDockSearchOnNavigation(): void {
    if (this.activeStackDepth > 0 || this.fullScreenOverlayActive) {
      this.closeDockSearch();
      this.notesSearchOpen = false;
      this.automationsSearchOpen = false;
      this.librarySearchOpen = false;
      this.tabSearchDismissToken++;
    }
  }

  private handleBackPress(): boolean {
    if (this.tabEditorRequest) {
      if (!this.tabEditorSaving) this.tabEditorRequest = null;
      return true;
    }
    if (this.sidebarMenuOpen) {
      this.sidebarDismissMenuRevision++;
      return true;
    }
    if (this.dockSearchOpen) { this.closeDockSearch(); return true; }
    if (this.moreEditing) {
      this.finishMoreEditing(false);
      return true;
    }
    const hasOverlay = this.layout.keyboardVisible
      || (layoutState.dismissChatOverlay?.() ?? false)
      || (this.selectedTab === 'notes' && this.notesDepth === 0 && (this.notesBackHandler?.() ?? false))
      || (this.selectedTab === 'automations' && this.automationsDepth === 0 && (this.automationsBackHandler?.() ?? false))
      || (this.selectedTab === 'library' && this.libraryDepth === 0 && (this.libraryBackHandler?.() ?? false));
    if (hasOverlay) {
      if (this.layout.keyboardVisible) this.getUIContext().getFocusController().clearFocus();
      return true;
    }
    this.tabNav.sidebarOpen = this.sidebarOpen || this.sidebarDragging;
    const action = this.tabNav.resolveBackPress(false);
    if (action === 'sidebar') {
      this.closeSidebar();
      return true;
    }
    if (action === 'pop') {
      this.activeStack().pop();
      return true;
    }
    return false;
  }

  private activeGatewayId(): string {
    return this.gatewayId || gatewaySession.currentProfile()?.gatewayId || '';
  }

  private rememberChatTab(tab: XopcLastChatTab): void {
    const gatewayId = this.activeGatewayId();
    if (!gatewayId) return;
    void newSessionPreferences.rememberLastChatTab(gatewayId, tab);
  }

  private async rememberOpenedOrdinarySession(id: string): Promise<void> {
    if (!id || id === this.currentAssistantConversationId()) return;
    const gatewayId = this.activeGatewayId();
    if (!gatewayId) return;
    try {
      const draft = await this.chatRepository.draft(id);
      if (draft) return;
      await newSessionPreferences.rememberLastConversation(gatewayId, { id });
      await newSessionPreferences.rememberLastChatTab(gatewayId, 'conversations');
    } catch (_error) {}
  }

  private async restoreStartupConversationState(): Promise<void> {
    const profile = gatewaySession.currentProfile();
    const gatewayId = this.activeGatewayId() || profile?.gatewayId || '';
    if (!profile || !gatewayId) return;
    const connection = gatewaySession.connectionRevision();
    const navRevision = this.navigationRevision;
    try {
      const prefs = await newSessionPreferences.read(gatewayId);
      if (this.disposed || gatewaySession.connectionRevision() !== connection) return;
      if (prefs.lastChatTab === 'ada' && this.navigationRevision === navRevision && !this.openSettingsOnMount) {
        this.tabNav.selectedTab = 'ada';
        this.selectedTab = 'ada';
      }
    } catch (_error) {}
    if (!this.disposed && gatewaySession.connectionRevision() === connection) {
      await this.ensureOrdinaryRoot();
    }
  }

  private selectTab(tab: XopcMobileTab): void {
    this.closeDockSearch();
    this.notesSearchOpen = false;
    this.automationsSearchOpen = false;
    this.librarySearchOpen = false;
    this.tabSearchDismissToken++;
    if (this.moreEditing) this.finishMoreEditing(false);
    this.navigationRevision++;
    this.closeSidebar();
    const result = this.tabNav.selectTab(tab);
    this.selectedTab = this.tabNav.selectedTab;
    if (tab === 'ada') this.rememberChatTab('ada');
    else if (tab === 'conversations') {
      this.rememberChatTab('conversations');
      void this.ensureOrdinaryRoot();
    }
    if (result === 'popped-to-root') {
      this.stackFor(tab).clear();
      return;
    }
    if (result === 'scroll-to-top') {
      if (tab === 'ada') this.adaScrollRevision++;
      else if (tab === 'conversations') this.conversationsScrollRevision++;
      else if (tab === 'notes') this.notesScrollRevision++;
      else if (tab === 'automations') this.automationsScrollRevision++;
      else if (tab === 'library') this.libraryScrollRevision++;
    }
  }

  private switchToAdaRoot(): void {
    this.navigationRevision++;
    this.closeSidebar();
    this.tabNav.selectedTab = 'ada';
    this.tabNav.clearTab('ada');
    this.selectedTab = 'ada';
    this.adaStack.clear();
    this.rememberChatTab('ada');
  }

  private draftInAdaChat(prompt: string): void {
    const conversationId = this.assistant.record?.conversationId || this.adaConversationId;
    if (conversationId && prompt) {
      chatDraftIntake.stage(conversationId, prompt, [], resolveAssistantPromptCaretOffset(prompt));
    }
    this.switchToAdaRoot();
    this.adaFocusRevision++;
  }

  private applyNotificationRoute(route: XopcNotificationRoute): void {
    this.navigationRevision++;
    this.closeSidebar();
    const assistantId = this.assistant.record?.conversationId || this.adaConversationId;
    const plan = this.tabNav.applyNotificationRoute(route, assistantId);
    this.selectedTab = plan.tab;
    const stack = this.stackFor(plan.tab);
    stack.clear(false);
    for (const item of plan.routes) {
      if (item.page === 'session-chat') this.sessionChatId = item.itemId;
      this.placeDestination(stack, item, false, false);
    }
    if (isBrowserTakeoverNotification(route.target) && route.target.conversationId) {
      void browserLiveController.openTakeoverFromNotification(route.target.conversationId, route.target.browserWaitId);
    }
  }

  private navigate(route: XopcMobileRoute): void {
    if (route.page === 'automation-setup' && this.automationOpening) return;
    this.navigationRevision++;
    this.closeSidebar();
    if (route.page === 'sessions' && !route.itemId) {
      this.openSidebarRoute(route);
      return;
    }
    if (route.page === 'notes-list' && !route.itemId) {
      this.selectTab('notes');
      return;
    }
    if (route.page === 'library' && !route.itemId) {
      this.selectTab('library');
      return;
    }
    if (route.page === 'project-new-chat') { void this.openProjectChat(route.projectId ?? '', route.title); return; }
    if (route.page === 'task-chat' || (route.page === 'tasks' && route.itemId)) {
      void this.openTaskChat(route);
      return;
    }
    if (route.page === 'automation-setup') { this.openAutomationChat(route); return; }
    if (route.page === 'understanding-chat') {
      void this.openUnderstandingChat(route);
      return;
    }
    if (route.page === 'project-chat') this.projectConversationId = route.itemId ?? '';
    if (route.page === 'chat') {
      if (route.prompt && route.itemId) chatDraftIntake.stage(route.itemId, route.prompt, []);
      if (route.itemId && route.itemId !== (this.visibleConversationId || (this.selectedTab === 'ada' ? this.adaConversationId : ''))) this.openConversationFromSearch(route.itemId, true);
      return;
    }
    const transition = this.tabNav.pushOnActiveTab(route);
    if (transition.operation === 'push' && transition.route) {
      this.placeDestination(this.stackFor(transition.tab), transition.route);
    } else if (transition.operation === 'pop') {
      this.stackFor(transition.tab).pop();
    }
  }

  private openSidebarRoute(route: XopcMobileRoute): void {
    this.navigationRevision++;
    this.closeSidebar();
    const transition = this.tabNav.openSidebarLowFrequencyRoute(route);
    if (transition.route) {
      this.placeDestination(this.stackFor(transition.tab), transition.route);
    }
  }

  private async openAdaCreationChat(prompt: string, agentSetup: boolean = false): Promise<void> {
    const trimmed = prompt.trim();
    const seeded = agentSetup && !trimmed.startsWith('/skill:')
      ? (trimmed ? `/skill:design-agent ${trimmed}` : '/skill:design-agent ')
      : trimmed;
    let conversationId = this.assistant.record?.conversationId || this.adaConversationId;
    if (!conversationId) {
      const opened = await this.assistant.openOrCreate();
      conversationId = opened?.conversationId || this.assistant.record?.conversationId || this.adaConversationId;
    }
    if (this.disposed) return;
    if (conversationId && seeded) {
      chatDraftIntake.stage(conversationId, seeded, [], resolveAssistantPromptCaretOffset(seeded));
    }
    this.switchToAdaRoot();
    this.adaFocusRevision++;
  }

  private openAutomationChat(route: XopcMobileRoute): void {
    const isZh = appSettings.effectiveLanguage().startsWith('zh');
    const rawPrompt = (route.prompt ?? '').trim();
    const base = rawPrompt || (isZh ? '帮我设一个自动化：每' : 'Set up an automation for me: every ');
    const projectId = (route.projectId ?? '').trim();
    const seeded = projectId
      ? (isZh ? `在项目「${projectId}」下，${base}` : `For project "${projectId}", ${base}`)
      : base;
    void this.openAdaCreationChat(seeded, false);
  }

  private async openProjectChat(projectId: string, title: string = ''): Promise<void> {
    if (!projectId) return;
    const revision = this.navigationRevision;
    try {
      const id = await this.chatRepository.create(projectId);
      void this.chatRepository.rememberSessionContext(undefined, projectId);
      if (revision === this.navigationRevision && !this.disposed) {
        this.navigate({ page: 'project-chat', itemId: id, projectId, title });
      }
    } catch (error) {
      xopcToast(this.getUIContext(), userErrorMessage((error as Error).message, 'save'));
    }
  }

  private closeProjectChat(): void {
    this.navigationRevision++;
    this.closeSidebar();
    this.popActiveStack();
  }

  private async openTaskChat(route: XopcMobileRoute): Promise<void> {
    const taskId = route.itemId;
    if (!taskId || this.taskOpening) return;
    const sourceRevision = this.navigationRevision;
    const sourceTab = this.selectedTab;
    const stack = this.stackFor(sourceTab);
    const sourceDepth = stack.size();
    const sourceDestination: XopcMobileRoute | undefined = sourceDepth > 0
      ? stack.getParamByIndex(sourceDepth - 1) as XopcMobileRoute : undefined;
    if (sourceDestination && sourceDestination.page === 'task-conversation'
      && sourceDestination.itemId === taskId) return;
    this.taskOpening = true;
    try {
      const id = await this.chatRepository.ensureTaskConversation(taskId);
      if (this.navigationRevision !== sourceRevision || this.selectedTab !== sourceTab || stack.size() !== sourceDepth
        || (sourceDepth > 0 && stack.getParamByIndex(sourceDepth - 1) !== sourceDestination)) return;
      const target: XopcMobileRoute = {
        page: 'task-conversation', itemId: taskId, title: route.title, prompt: id, projectId: route.projectId
      };
      const transition = this.tabNav.pushOnTab(sourceTab, target);
      if (transition.operation === 'pop') stack.pop();
      else if (transition.operation === 'push') this.placeDestination(stack, target);
    } catch (error) {
      xopcToast(this.getUIContext(), userErrorMessage((error as Error).message, 'save'));
    } finally { this.taskOpening = false; }
  }

  private async openUnderstandingChat(route: XopcMobileRoute): Promise<void> {
    try {
      const id = await this.chatRepository.create();
      const refs: XopcContextRef[] = route.itemId ? [{
        kind: 'user_assertion', sourceId: route.itemId,
        expectedVersion: route.version ?? '', title: route.title ?? ''
      }] : [];
      chatDraftIntake.stage(id, route.prompt ?? '', refs);
      this.openSessionChat(id, '', true);
    } catch (error) {
      xopcToast(this.getUIContext(), userErrorMessage((error as Error).message, 'save'));
    }
  }

  private async exploreShare(value: XopcIncomingShare, targetId: string): Promise<boolean> {
    try {
      const id = value.targetConversationId || targetId || await this.chatRepository.create();
      await this.intake.addToChat(id);
      this.openConversationTarget(id);
      return true;
    } catch (error) {
      xopcToast(this.getUIContext(), userErrorMessage((error as Error).message, 'save'));
      return false;
    }
  }

  private async startNoteCapture(): Promise<void> {
    if (this.capture.active && this.capture.noteId) {
      this.selectedTab = 'notes';
      this.tabNav.selectedTab = 'notes';
      this.navigate({ page: 'notes', itemId: this.capture.noteId });
      return;
    }
    if (this.noteCaptureOpening) return;
    this.noteCaptureOpening = true;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    try {
      const now = Date.now();
      const note = await this.noteRepository.create({
        noteId: 'local:' + this.noteCrypto.uuid(),
        title: '',
        markdown: '',
        baseRevision: 0,
        localVersion: 1,
        updatedAt: now,
        syncState: 'dirty',
        mutationId: this.noteCrypto.uuid(),
      });
      await this.music.pause();
      const language = appSettings.effectiveLanguage().startsWith('zh') ? 'zh' : 'en';
      await this.capture.start(context, note.id, language);
      this.selectedTab = 'notes';
      this.tabNav.selectedTab = 'notes';
      this.navigate({ page: 'notes', itemId: note.id });
    } catch (caught) {
      xopcToast(this.getUIContext(), userErrorMessage((caught as Error).message, 'save'));
    } finally {
      this.noteCaptureOpening = false;
    }
  }

  @Monitor('layout.foreground', 'sidebarMounted', 'selectedTab', 'adaDepth', 'fullScreenOverlayActive', 'adaChatReady')
  refreshAssistantUnread(): void {
    if (this.disposed || !this.layout.foreground) return;
    void this.assistant.refreshUnread(
      (): XopcAssistantReadTarget | undefined => this.disposed ? undefined : this.viewedAssistant,
      (): XopcAssistantReadTarget | undefined => this.disposed ? undefined : this.viewedSessionTarget(),
    );
  }

  private openSidebar(): void {
    this.closeDockSearch();
    this.notesSearchOpen = false;
    this.automationsSearchOpen = false;
    this.librarySearchOpen = false;
    this.tabSearchDismissToken++;
    this.getUIContext().getFocusController().clearFocus();
    if (this.sidebarOpen) return;
    this.navigationRevision++;
    this.sidebarOpen = true;
    this.tabNav.sidebarOpen = true;
    this.sidebarDragging = false;
    if (this.sidebarMounted) this.settleSidebar(1);
    else {
      this.sidebarProgress = 1;
      this.sidebarMounted = true;
    }
    void this.loadSidebarDisplay();
    void this.connectApps.load();
  }

  private currentAssistantConversationId(): string {
    return this.assistant.record?.conversationId || this.adaConversationId;
  }

  private async loadSidebarDisplay(): Promise<void> {
    if (this.disposed || !gatewaySession.currentProfile()) return;
    await this.sidebarDisplay.ensureLoaded(
      this.visibleConversationId,
      this.currentAssistantConversationId(),
      this.sidebarSessions.items,
    );
    this.sidebarSessions.setSidebarFilter(this.sidebarDisplay.filter);
    if (this.sidebarOpen && !this.sidebarDisplay.archivedOnly && this.sidebarDisplay.groupBy === 'recent') {
      await this.loadSidebarRecents();
    }
  }

  private resetSidebarSessions(): void {
    this.sidebarSessions.dispose();
    this.sidebarSessions = new XopcSessionsViewModel(true);
    this.sidebarDisplay.resetForGateway(this.gatewayId || gatewaySession.currentProfile()?.gatewayId || '');
    this.sidebarConnectionRevision = gatewaySession.connectionRevision();
  }

  private scheduleSidebarRefresh(immediate: boolean = false): void {
    if (this.disposed || !gatewaySession.currentProfile()) return;
    clearTimeout(this.sidebarRefreshTimer);
    const run = (): void => {
      this.sidebarRefreshTimer = -1;
      if (this.disposed || !gatewaySession.currentProfile()) return;
      void this.loadSidebarRecents(false);
      if (this.sidebarDisplay.groupBy === 'projects' && !this.sidebarDisplay.archivedOnly) {
        void this.sidebarDisplay.loadProjects(
          this.visibleConversationId,
          this.currentAssistantConversationId(),
          this.sidebarSessions.items,
        );
      }
    };
    if (immediate) {
      run();
      return;
    }
    this.sidebarRefreshTimer = setTimeout(run, 250);
  }

  private async loadSidebarRecents(more: boolean = false): Promise<void> {
    if (this.disposed || !gatewaySession.currentProfile()) return;
    if (this.sidebarConnectionRevision !== gatewaySession.connectionRevision()) {
      this.resetSidebarSessions();
      more = false;
    }
    if (more && (this.sidebarSessions.loading || this.sidebarSessions.loadingMore)) return;
    await this.sidebarSessions.load(more, false, this.currentAssistantConversationId());
  }

  private async mutateSidebarConversation(item: XopcSessionItem, action: string): Promise<void> {
    const sessions = this.sidebarSessions;
    const inRecent = sessions.items.some((row: XopcSessionItem): boolean => row.key === item.key);
    if (action === 'unarchive' || !inRecent) {
      const ok = await this.sidebarDisplay.performDirectAction(item, action);
      if (!this.disposed && !ok && this.sidebarDisplay.mutationError) {
        xopcToast(this.getUIContext(), userErrorMessage(this.sidebarDisplay.mutationError, 'save'));
        return;
      }
      if (!this.disposed && ok) {
        if (action === 'delete') {
          this.onSessionDeleted(item.key);
        } else {
          if (action === 'archive') {
            const gatewayId = this.activeGatewayId();
            if (gatewayId) void newSessionPreferences.clearLastConversation(gatewayId, item.key);
          }
          void this.loadSidebarRecents();
          if (this.sidebarDisplay.groupBy === 'projects' && !this.sidebarDisplay.archivedOnly) {
            void this.sidebarDisplay.loadProjects(
              this.visibleConversationId,
              this.currentAssistantConversationId(),
              this.sidebarSessions.items,
            );
          }
        }
      }
      return;
    }
    await sessions.act([item], action, (id: string): void => { this.onSessionDeleted(id); });
    if (!this.disposed && this.sidebarSessions === sessions) {
      if (sessions.actionError) {
        xopcToast(this.getUIContext(), userErrorMessage(sessions.actionError, 'save'));
      } else {
        if (action === 'archive') {
          const gatewayId = this.activeGatewayId();
          if (gatewayId) void newSessionPreferences.clearLastConversation(gatewayId, item.key);
        }
        this.sidebarDisplay.applyLocalMutation(item, action);
        if ((action === 'pin' || action === 'unpin')
          && this.sidebarDisplay.groupBy === 'projects' && !this.sidebarDisplay.archivedOnly) {
          void this.sidebarDisplay.loadProjects(
            this.visibleConversationId,
            this.currentAssistantConversationId(),
            this.sidebarSessions.items,
          );
        }
      }
    }
  }

  private async ensureOrdinaryRoot(): Promise<void> {
    if (this.ordinaryRootId || !gatewaySession.currentProfile()) return;
    const connection = gatewaySession.connectionRevision();
    const gatewayId = this.activeGatewayId();
    this.ordinaryRootError = '';
    try {
      let restoredId = '';
      if (gatewayId) {
        const prefs = await newSessionPreferences.read(gatewayId);
        const candidateId = prefs.lastConversation?.id ?? '';
        if (candidateId && candidateId !== this.currentAssistantConversationId()) {
          const localDraft = await this.chatRepository.draft(candidateId);
          if (!localDraft) restoredId = candidateId;
        }
      }
      const id = restoredId || await this.chatRepository.createRemembered();
      if (!this.disposed && gatewaySession.connectionRevision() === connection && !this.ordinaryRootId) {
        this.ordinaryRootId = id;
        this.sessionChatRequestRevision++;
      }
    } catch (error) {
      if (!this.disposed && gatewaySession.connectionRevision() === connection) {
        this.ordinaryRootError = (error as Error).message;
      }
    }
  }

  private closeSidebar(): boolean {
    if (!this.sidebarOpen && !this.sidebarDragging) return false;
    if (this.sidebarOpen) this.navigationRevision++;
    this.sidebarOpen = false;
    this.sidebarMenuOpen = false;
    this.tabNav.sidebarOpen = false;
    this.sidebarDragging = false;
    this.settleSidebar(0);
    return true;
  }

  private settleSidebar(target: number): void {
    const revision = ++this.sidebarTransition;
    if (this.sidebarProgress === target) {
      if (target === 0) this.sidebarMounted = false;
      return;
    }
    xopcWithMotion(this.getUIContext(), XOPC_MOTION_STANDARD_MS, Curve.EaseOut, (): void => {
      this.sidebarProgress = target;
    }, (): void => {
      if (!this.disposed && this.sidebarTransition === revision && target === 0) this.sidebarMounted = false;
    }, this.layout.reduceMotion);
  }

  private startSidebarDrag(offsetX: number): void {
    if (!this.allowSidebarEdgeSwipe) return;
    this.sidebarDragging = true;
    this.sidebarMounted = true;
    this.updateSidebarDrag(offsetX);
  }

  private updateSidebarDrag(offsetX: number): void {
    if (this.sidebarDragging) this.sidebarProgress = chatSidebarDragProgress(offsetX, this.sidebarWidth);
  }

  private finishSidebarDrag(offsetX: number, velocityX: number): void {
    if (!this.sidebarDragging) return;
    this.sidebarGestureSuppressedUntilMs = Date.now() + SIDEBAR_GESTURE_SUPPRESS_MS;
    if (shouldOpenChatSidebar(offsetX, velocityX, this.sidebarWidth)) this.openSidebar();
    else this.closeSidebar();
  }

  private cancelSidebarDrag(): void {
    if (!this.sidebarDragging) return;
    this.sidebarGestureSuppressedUntilMs = Date.now() + SIDEBAR_GESTURE_SUPPRESS_MS;
    this.closeSidebar();
  }

  private isRootTabClickSuppressed(): boolean {
    return isSidebarGestureSuppressed(this.sidebarDragging, this.sidebarGestureSuppressedUntilMs, Date.now());
  }

  // AdaRoot (L0) is permanently anchored to assistant.conversationId.
  private async restoreInitialChat(): Promise<void> {
    this.initialChatError = '';
    if (this.adaChatReady && this.adaConversationId) {
      void this.assistant.refresh();
      return;
    }
    const revision = ++this.adaRequestRevision;
    this.adaChatReady = false;
    try {
      await this.assistant.refresh();
      if (this.disposed || revision !== this.adaRequestRevision) return;
      if (this.assistant.error) throw new Error(this.assistant.error);
      const record = await this.assistant.openOrCreate();
      if (this.disposed || revision !== this.adaRequestRevision) return;
      if (!record?.conversationId) {
        throw new Error(this.assistant.error || 'ASSISTANT_UNAVAILABLE');
      }
      this.adaConversationId = record.conversationId;
      this.adaRequestedDraft = '';
      this.adaChatReady = true;
    } catch (error) {
      if (!this.disposed && revision === this.adaRequestRevision) this.initialChatError = (error as Error).message;
    }
  }

  private openSessionChat(id: string, prompt: string = '', focusComposer: boolean = false): void {
    if (!id) return;
    if (id === (this.assistant.record?.conversationId || this.adaConversationId)) {
      this.switchToAdaRoot();
      return;
    }
    this.navigationRevision++;
    this.closeSidebar();
    if (prompt) chatDraftIntake.stage(id, prompt, []);
    this.tabNav.selectedTab = 'conversations';
    this.selectedTab = 'conversations';
    this.tabNav.clearTab('conversations');
    this.conversationsStack.clear(false);
    this.ordinaryRootId = id;
    this.sessionChatRequestRevision++;
    if (focusComposer) this.sessionChatFocusRevision++;
    void this.rememberOpenedOrdinarySession(id);
  }

  private openConversationTarget(id: string): void {
    const assistantId = this.assistant.record?.conversationId || this.adaConversationId;
    if (assistantId && id === assistantId) {
      this.switchToAdaRoot();
      return;
    }
    this.openSessionChat(id);
  }

  private openConversationFromSearch(id: string, preserveOrigin: boolean = false): void {
    this.navigationRevision++;
    const assistantId = this.assistant.record?.conversationId || this.adaConversationId;
    const result = this.tabNav.openConversationFromSearch(id, preserveOrigin ? '' : assistantId);
    if (result.operation === 'switch-ada-root') {
      this.selectedTab = 'ada';
      this.adaStack.clear();
      this.rememberChatTab('ada');
      return;
    }
    if (result.route) {
      this.sessionChatId = id;
      this.sessionChatRequestRevision++;
      this.placeDestination(this.stackFor(result.tab), result.route);
      void this.rememberOpenedOrdinarySession(id);
    }
  }

  private promoteSessionChatDraft(draftId: string, conversationId: string, route?: XopcMobileRoute): void {
    if (!conversationId) return;
    if (route) {
      route.itemId = conversationId;
      route.draftId = undefined;
    }
    this.tabNav.promoteSessionChatDraft(draftId, conversationId);
    if (!route || isActiveMobileDestination(this.selectedTab, this.tabTopEntries, route.stackEntryId)) {
      this.sessionChatId = conversationId;
    }
    void this.rememberOpenedOrdinarySession(conversationId);
  }

  private onSessionDeleted(id: string): void {
    this.sidebarSessions.recordDeleted(id);
    this.onSessionChatUnavailable(id);
  }

  private onSessionChatUnavailable(id: string): void {
    if (this.disposed || !id) return;
    if (id === (this.assistant.record?.conversationId || this.adaConversationId)) return;
    const gatewayId = this.activeGatewayId();
    if (gatewayId) void newSessionPreferences.clearLastConversation(gatewayId, id);
    const wasCurrentVisible = this.visibleConversationId === id;
    if (this.ordinaryRootId === id) {
      this.ordinaryRootId = '';
      this.sessionChatRequestRevision++;
    }
    const result = this.tabNav.handleSessionUnavailable(id);
    if (result.popped && result.tab) {
      const stack = this.stackFor(result.tab);
      if (stack.size() > 0) stack.pop();
      if (this.sessionChatId === id) this.sessionChatId = '';
    }
    if (this.detailRoute === 'project-chat' && this.projectConversationId === id) {
      this.popActiveStack();
      this.projectConversationId = '';
    }
    if (wasCurrentVisible) {
      this.closeSidebar();
      this.tabNav.selectedTab = 'conversations';
      this.selectedTab = 'conversations';
      this.tabNav.clearTab('conversations');
      this.conversationsStack.clear(false);
      this.ordinaryRootId = '';
      this.sessionChatRequestRevision++;
      void this.ensureOrdinaryRoot();
    } else if (!this.ordinaryRootId) {
      void this.ensureOrdinaryRoot();
    }
  }

  private async openOrdinaryChat(agentId: string = '', prompt: string = '', agentSetup: boolean = false): Promise<void> {
    if (this.ordinaryOpening) return;
    this.ordinaryOpening = true;
    const revision = this.navigationRevision;
    try {
      const id = !prompt && !agentSetup
        ? (typeof this.chatRepository.createRemembered === 'function'
          ? await this.chatRepository.createRemembered(agentId || undefined)
          : await this.chatRepository.create(undefined, agentId || undefined))
        : await this.createSetupOrdinaryChat(agentId, prompt, agentSetup);
      if (!this.disposed && revision === this.navigationRevision) {
        if (prompt) chatDraftIntake.stage(id, prompt, []);
        this.openSessionChat(id, '', true);
      }
    } catch (error) {
      if (!this.disposed && revision === this.navigationRevision) {
        xopcToast(this.getUIContext(), userErrorMessage((error as Error).message, 'save'));
      }
    } finally { this.ordinaryOpening = false; }
  }

  private async createSetupOrdinaryChat(agentId: string, prompt: string, agentSetup: boolean): Promise<string> {
    const resolved = prompt && !agentId ? (await this.chatRepository.agents()).defaultId : agentId;
    const language = appSettings.effectiveLanguage().startsWith('zh') ? 'zh-CN' : 'en';
    return this.chatRepository.create(undefined, resolved || undefined, undefined, agentSetup ? language : undefined);
  }

  private async useLibraryFile(file: XopcChatAttachment, source?: XopcLibraryOrigin): Promise<void> {
    const revision = gatewaySession.connectionRevision();
    const navigation = this.navigationRevision;
    const profile = gatewaySession.currentProfile();
    if (!profile) throw new Error('NOT_PAIRED');
    const id = await this.chatRepository.create(source?.available ? source.projectId : undefined);
    gatewaySession.assertConnection(revision);
    if (this.disposed || navigation !== this.navigationRevision) return;
    await new XopcChatDrafts().save(JSON.stringify([profile.gatewayId, profile.deviceId, id]), { text: '', refs: [], files: [file] });
    gatewaySession.assertConnection(revision);
    if (!this.disposed && navigation === this.navigationRevision) this.openSessionChat(id);
  }

  private pushedBackKey(page: string, param: Object): string {
    const entryId = (param as XopcMobileRoute)?.stackEntryId;
    return entryId !== undefined ? `${page}:${entryId}` : page;
  }

  private setPushedBackHandler(key: string, handler?: () => boolean): void {
    if (handler) this.pushedBackHandlers.set(key, handler);
    else this.pushedBackHandlers.delete(key);
  }

  private invokePushedBackHandler(key: string): boolean {
    return this.pushedBackHandlers.get(key)?.() ?? false;
  }

  @Builder
  destination(page: string, param: Object) {
    if (page === 'session-chat') {
      NavDestination() {
        XopcChatView({
          requestedId: (param as XopcMobileRoute).itemId,
          requestRevision: this.sessionChatRequestRevision,
          focusRevision: this.sessionChatFocusRevision,
          intakeRevision: this.intake.chatRevision,
          intakeText: (param as XopcMobileRoute).prompt ?? '',
          assistant: this.assistant.record,
          sessionChat: true,
          sessionUnread: this.assistant.unreadSnapshotFor((param as XopcMobileRoute).itemId),
          activePage: isActiveMobileDestination(this.selectedTab, this.tabTopEntries, (param as XopcMobileRoute).stackEntryId),
          bottomChromeInset: 0,
          onSessionClose: (): void => { this.popActiveStack(); },
          onSessionReadTargetChange: (target?: XopcAssistantReadTarget): void => {
            const previous = this.sessionReadTarget;
            this.sessionReadTarget = target;
            if (target || previous) {
              void this.assistant.acknowledgeCurrentTargets(this.viewedAssistant, this.viewedSessionTarget());
            }
          },
          onNewOrdinaryChat: (): void => { void this.openOrdinaryChat(); },
          onOpenAssistant: (): void => { this.switchToAdaRoot(); },
          onLocalChatCreated: (id: string): void => {
            this.promoteSessionChatDraft((param as XopcMobileRoute).itemId, id, param as XopcMobileRoute);
          },
          onConversationUnavailable: (id: string): void => { this.onSessionChatUnavailable(id); },
          onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); },
          onConversationChange: (id: string): void => {
            const route = param as XopcMobileRoute;
            if (route.itemId && route.itemId !== id) {
              this.promoteSessionChatDraft(route.itemId, id, route);
            }
            if (isActiveMobileDestination(this.selectedTab, this.tabTopEntries, route.stackEntryId)) {
              this.sessionChatId = id;
            }
          },
        })
      }.hideTitleBar(true).backgroundColor(this.colors.chat.canvas).onBackPressed((): boolean => {
        if (layoutState.dismissChatOverlay?.()) return true;
        this.popActiveStack();
        return true;
      })
    } else if (page === 'sessions' || page === 'sessions-search') {
      XopcSessionsView({ startSearching: page === 'sessions-search', currentId: this.visibleConversationId,
        assistant: this.assistant.record,
        unreadByConversation: this.assistant.unreadByConversation,
        unreadSummaryLoaded: this.assistant.unreadSummaryLoaded,
        unreadVersion: this.assistant.unreadVersion,
        totalUnreadCount: this.assistant.conversationsTotalUnread,
        onExit: (): void => { this.popActiveStack(); },
        onOpen: (id: string): void => { this.openConversationFromSearch(id); },
        onTask: (id: string): void => { this.navigate({ page: 'task-chat', itemId: id }); },
        onNew: (id: string): void => { this.openSessionChat(id, '', true); },
        onMarkRead: (cid: string, tid: string, seq: number): void => {
          void this.assistant.markConversationRead(cid, tid, seq);
        },
        onMarkAllRead: (): void => {
          void this.assistant.markAllOrdinaryConversationsRead();
        },
        onDelete: (id: string): void => { this.onSessionDeleted(id); } })
    } else if (page === 'capability-mcp-setup') {
      NavDestination() {
        XopcCapabilityPanelView({
          category: 'connections',
          itemId: 'mcp:setup',
          itemName: this.getUIContext().getHostContext()?.resourceManager.getStringSync($r('app.string.cap_native_mcp').id) ?? 'MCP',
          initialId: (param as XopcMobileRoute).itemId,
          initialUrl: (param as XopcMobileRoute).prompt ?? '',
          onClose: (): void => { this.popActiveStack(); },
          onUseInChat: (prompt: string): void => {
            this.popActiveStack();
            void this.openOrdinaryChat('', prompt, false);
          },
        })
      }.hideTitleBar(true).backgroundColor(this.colors.surface)
    } else if (page === 'more') {
      NavDestination() {
        this.moreContent(true)
      }.hideTitleBar(true).backgroundColor(this.colors.surface).onBackPressed((): boolean => {
        if (this.moreEditing) {
          this.finishMoreEditing(false);
          return true;
        }
        if (this.pushedMoreSearchOpen || this.pushedMoreQuery.trim().length > 0) {
          this.closePushedMoreSearch();
          return true;
        }
        return false;
      }).onHidden((): void => {
        this.pushedMoreSearchOpen = false;
        this.pushedMoreQuery = '';
      })
    } else if (page === 'capabilities') {
      NavDestination() {
        XopcCapabilitiesView({ assistant: this.assistant.record,
          initialCategory: (param as XopcMobileRoute).itemId,
          onExit: (): void => { this.popActiveStack(); },
          onBackHandler: (handler?: () => boolean): void => {
            this.setPushedBackHandler(this.pushedBackKey(page, param), handler);
          },
          onAssistantChanged: (): void => { void this.assistant.refresh(); },
          onSetupChat: (prompt: string, agentSetup: boolean): void => { void this.openAdaCreationChat(prompt, agentSetup); },
          onDeviceChat: (id: string): void => { this.openConversationTarget(id); },
          onDeviceFile: (attachment: XopcChatAttachment): Promise<void> => this.useLibraryFile(attachment),
          onOpenAgent: (id: string, isAssistant: boolean): void => {
            if (isAssistant) this.switchToAdaRoot(); else void this.openOrdinaryChat(id);
          } })
      }.hideTitleBar(true).backgroundColor(this.colors.surface)
        .onBackPressed((): boolean => this.invokePushedBackHandler(this.pushedBackKey(page, param)))
    } else if (page === 'spaces-hub') {
      NavDestination() {
        XopcSpacesHubView({
          spaces: this.spaces,
          spacesLayout: this.spacesLayout,
          initialRemixUrl: (param as XopcMobileRoute).itemId || '',
          onBack: (): void => { this.popActiveStack(); },
          onBackHandler: (handler?: () => boolean): void => {
            this.setPushedBackHandler(this.pushedBackKey(page, param), handler);
          },
          onRefresh: (): void => { void this.refreshSpaces(); },
          onOpenSpace: (space: XopcSpaceSummary): void => { this.openSpace(space); },
          onCreateViaChat: (prompt: string): void => { void this.openOrdinaryChat('', prompt, false); },
          onApplyLayout: (nextLayout: XopcSpacesLayout): Promise<void> => this.applySpacesLayout(nextLayout),
          onOpenTabEditor: (req: XopcBottomTabEditorRequest): void => {
            this.openBottomTabEditor(req.initialSelectedTab, req.pendingExtensionId);
          },
        })
      }.hideTitleBar(true).backgroundColor(this.colors.surface)
        .onBackPressed((): boolean => this.invokePushedBackHandler(this.pushedBackKey(page, param)))
    } else if (page === 'space-detail') {
      NavDestination() {
        if (this.findSpaceById((param as XopcMobileRoute).itemId)) {
          XopcSpaceContainerView({
            space: this.findSpaceById((param as XopcMobileRoute).itemId)!,
            isPinnedTabRoot: false,
            bottomChromeInset: 0,
            isPinnedToBottomBar: this.spacesLayout.mobilePins.some(
              (entry): boolean => entry.extensionId === this.findSpaceById((param as XopcMobileRoute).itemId)!.extensionId,
            ),
            canPinToBottomBar: this.findSpaceById((param as XopcMobileRoute).itemId)!.status === 'installed',
            onBack: (): void => { this.popActiveStack(); },
            onOpenHub: (): void => { this.navigate({ page: 'spaces-hub', itemId: '' }); },
            onToggleBottomPin: (): void => {
              const target = this.findSpaceById((param as XopcMobileRoute).itemId);
              if (target) this.toggleSpaceBottomPin(target);
            },
            onEditBottomTabs: (): void => {
              const target = this.findSpaceById((param as XopcMobileRoute).itemId);
              const pinned = target !== undefined && this.spacesLayout.mobilePins.some(
                (entry): boolean => entry.extensionId === target.extensionId,
              );
              this.openBottomTabEditor(pinned && target ? ('space:' + target.extensionId) as XopcMobileTab : undefined);
            },
            externalReloadToken: this.spaceArrivalReloadTargetId === this.findSpaceById((param as XopcMobileRoute).itemId)!.extensionId
              ? this.spaceArrivalReloadToken
              : 0,
            onRefreshSpaces: (): void => { void this.refreshSpaces(); },
            onOpenSpace: (targetId: string): void => { this.openSpaceByExtensionId(targetId, true); },
            onNavigatePath: (path: string): void => { this.openExtensionNavigationPath(path); },
          })
        } else {
          Column() {
            Text('未找到该应用').fontSize(14).fontColor(this.colors.secondary)
          }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor(this.colors.surface)
        }
      }.hideTitleBar(true).backgroundColor(this.colors.surface)
    } else if (page === 'library') {
      NavDestination() {
        XopcSpaceLibraryView({ initialId: (param as XopcMobileRoute).itemId,
          onExit: (): void => { this.popActiveStack(); },
          onBackHandler: (handler?: () => boolean): void => {
            this.setPushedBackHandler(this.pushedBackKey(page, param), handler);
          },
          onOpenSource: (source: XopcLibraryOrigin): void => {
            if (source.kind === 'task' && source.taskId) this.navigate({ page: 'tasks', itemId: source.taskId });
            else if (source.kind === 'automation' && source.automationRunId) this.navigate({ page: 'automation-run', itemId: source.automationRunId });
            else this.openConversationTarget(source.conversationId);
          }, onUseInChat: (file: XopcChatAttachment, source?: XopcLibraryOrigin): Promise<void> => this.useLibraryFile(file, source) })
      }.hideTitleBar(true).backgroundColor(this.colors.surface)
        .onBackPressed((): boolean => this.invokePushedBackHandler(this.pushedBackKey(page, param)))
    } else if (page === 'notes-list' || ((page === 'notes' || page === 'inbox') && !(param as XopcMobileRoute).itemId)) {
      NavDestination() {
        XopcNotesTabView({ activePage: this.notesListVisible && this.detailRoute === page && this.layout.foreground,
          recordingAvailable: this.recordingAvailable,
          initialStatus: page === 'inbox' ? 'inbox' : '',
          onExit: (): void => { this.popActiveStack(); },
          onBackHandler: (handler?: () => boolean): void => {
            this.setPushedBackHandler(this.pushedBackKey(page, param), handler);
          },
          onStartVoice: (): void => { void this.startNoteCapture(); },
          onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); } })
      }.hideTitleBar(true).backgroundColor(this.colors.surface)
        .onBackPressed((): boolean => this.invokePushedBackHandler(this.pushedBackKey(page, param)))
    } else if (page === 'user-goals') {
      XopcAboutYouView({ initialId: '', focusGoals: true, onExit: (): void => { this.popActiveStack(); },
        onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); } })
    } else if (page === 'assistant-overview') {
      NavDestination() {
        XopcAssistantOverview({ record: this.assistant.record,
          activePage: this.detailRoute === 'assistant-overview' && this.layout.foreground,
          canShareConversation: (param as XopcMobileRoute).canShareConversation ?? false,
          onClose: (): void => { this.popActiveStack(); },
          onDraftInChat: (prompt: string): void => { this.draftInAdaChat(prompt); },
          onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); } })
      }.hideTitleBar(true).backgroundColor(this.colors.surface)
    } else if (page === 'assistant-profile') {
      NavDestination() {
        XopcAssistantSettings({ record: this.assistant.record, chatOptions: this.profileOptions,
          canShare: (param as XopcMobileRoute).canShareConversation ?? false,
          memoryAvailable: true,
          onOpenMemory: (): void => { this.navigate({ page: 'user-goals', itemId: '' }); },
          onReloadModels: (): void => {
            const record = this.assistant.record;
            if (record) void this.profileOptions.load(record.conversationId, record.agentId);
          },
          onSaved: (record: XopcAssistantRecord): void => { this.assistant.record = record; },
          onClose: (): void => { this.popActiveStack(); } })
      }.hideTitleBar(true).backgroundColor(this.colors.surface).onHidden((): void => { this.profileOptions.dispose(); this.profileOptions = new XopcChatOptionsViewModel(); })
    } else if (page === 'notes' || page === 'inbox' || page === 'note-create') {
      XopcNotesView({ initialId: (param as XopcMobileRoute).itemId,
        createOnAppear: page === 'note-create', projectId: (param as XopcMobileRoute).projectId ?? '',
        onExit: (): void => { this.popActiveStack(); },
        onOpenConversation: (id: string, prompt?: string): void => {
          this.navigate({ page: 'chat', itemId: id, prompt });
        } })
    } else if (page === 'project-detail' || (page === 'projects' && !!(param as XopcMobileRoute).itemId)) {
      XopcProjectSpaceView({ projectId: (param as XopcMobileRoute).itemId,
        onExit: (): void => { this.popActiveStack(); },
        onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); } })
    } else if (page === 'automation-configuration-chat') {
      NavDestination() {
        Stack({ alignContent: Alignment.Top }) {
          XopcChatView({ requestedId: (param as XopcMobileRoute).itemId, embedded: true, automationSetup: true,
            activePage: isActiveMobileDestination(this.selectedTab, this.tabTopEntries, (param as XopcMobileRoute).stackEntryId)
              && this.layout.foreground,
            intakeText: (param as XopcMobileRoute).prompt ?? '', intakeRevision: 1,
            onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); } })
            .width('100%').height('100%')
          XopcPageHeader({ heading: $r('app.string.automation_setup_title'), showStaticTitle: true, backVisible: true,
            onBack: (): void => { this.popActiveStack(); } })
        }.width('100%').height('100%').backgroundColor(this.colors.chat.canvas)
      }.hideTitleBar(true).backgroundColor(this.colors.chat.canvas).onBackPressed((): boolean => {
        if (layoutState.dismissChatOverlay?.()) return true;
        this.popActiveStack(); return true;
      })
    } else if (page === 'project-chat') {
      NavDestination() {
        XopcChatView({ requestedId: (param as XopcMobileRoute).itemId,
          activePage: isActiveMobileDestination(this.selectedTab, this.tabTopEntries, (param as XopcMobileRoute).stackEntryId),
          projectChat: true,
          scopedProjectName: (param as XopcMobileRoute).title ?? '',
          onProjectClose: (): void => { this.closeProjectChat(); },
          onOpenSidebar: (): void => { this.openSidebar(); },
          sidebarSwipeWidth: this.recordingViewportWidth, sidebarSwipeEnabled: false,
          onConversationChange: (id: string): void => { this.projectConversationId = id; },
          onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); } })
      }.hideTitleBar(true).backgroundColor(this.colors.chat.canvas).onBackPressed((): boolean => {
        if (this.closeSidebar() || layoutState.dismissChatOverlay?.()) return true;
        this.closeProjectChat(); return true;
      })
    } else if (page === 'task-conversation') {
      NavDestination() {
        XopcChatView({ requestedId: (param as XopcMobileRoute).prompt ?? '',
          taskId: (param as XopcMobileRoute).itemId,
          activePage: isActiveMobileDestination(this.selectedTab, this.tabTopEntries, (param as XopcMobileRoute).stackEntryId),
          embedded: false,
          onTaskClose: (): void => { this.popActiveStack(); },
          onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); } })
      }.hideTitleBar(true).backgroundColor(this.colors.chat.canvas).onBackPressed((): boolean => { if (layoutState.dismissChatOverlay?.()) return true; this.popActiveStack(); return true; })
    } else if (page === 'task-detail') {
      XopcWorkspaceView({ section: 'tasks', heading: $r('app.string.task_detail_title'), initialId: (param as XopcMobileRoute).itemId,
        onExit: (): void => { this.popActiveStack(); },
        onNavigate: (route: XopcMobileRoute): void => {
          const stack = this.activeStack();
          const depth = stack.size();
          const previous = depth > 1 ? stack.getParamByIndex(depth - 2) as XopcMobileRoute : undefined;
          if (route.page === 'task-chat' && previous?.page === 'task-conversation' && previous.itemId === route.itemId) {
            this.popActiveStack();
          } else this.navigate(route);
        } })
    } else if (page === 'task-edit' || page === 'task-status') {
      XopcWorkspaceView({ section: 'tasks', heading: $r('app.string.tasks'), initialId: (param as XopcMobileRoute).itemId,
        initialTaskAction: page === 'task-edit' ? 'edit' : 'status', onExit: (): void => { this.popActiveStack(); },
        onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); } })
    } else if (page === 'automations') {
      if ((param as XopcMobileRoute).itemId) {
        XopcAutomationThreadView({
          automationId: (param as XopcMobileRoute).itemId,
          openControlSheetOnAppear: (param as XopcMobileRoute).openControlSheet === true,
          activePage: isActiveMobileDestination(this.selectedTab, this.tabTopEntries, (param as XopcMobileRoute).stackEntryId)
            && this.layout.foreground,
          onChanged: (): void => { this.automationsRefreshRevision++; },
          onExit: (): void => { this.popActiveStack(); },
          onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); },
        })
      } else {
        XopcAutomationsTabView({
          rootTab: false,
          activePage: isActiveMobileDestination(this.selectedTab, this.tabTopEntries, (param as XopcMobileRoute).stackEntryId)
            && this.layout.foreground,
          refreshRevision: this.automationsRefreshRevision,
          projectId: (param as XopcMobileRoute).projectId ?? '',
          onExit: (): void => { this.popActiveStack(); },
          onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); },
        })
      }
    } else if (page === 'tasks' || page === 'projects' || page === 'project-settings'
      || page === 'task-create' || page === 'project-create') {
      XopcWorkspaceView({ section: page === 'tasks' || page === 'task-create' ? 'tasks' : 'projects',
        heading: page === 'tasks' || page === 'task-create' ? $r('app.string.tasks') : $r('app.string.projects'),
        initialId: (param as XopcMobileRoute).itemId, onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); },
        createOnAppear: page === 'task-create' || page === 'project-create',
        projectId: (param as XopcMobileRoute).projectId ?? '',
        onCreated: (target: string, id: string): void => {
          this.popActiveStack();
          this.navigate({ page: target, itemId: id });
        },
        onExit: (): void => { this.popActiveStack(); } })
    } else if (page === 'files' || page === 'session-files' || page === 'file-upload') {
      XopcFilesView({ uploadOnAppear: page === 'file-upload', initialId: page === 'files' ? (param as XopcMobileRoute).itemId : '',
        conversationId: page === 'session-files' ? (param as XopcMobileRoute).itemId : '', onExit: (): void => { this.popActiveStack(); } })
    } else if (page === 'automation-run') {
      XopcAutomationThreadView({
        initialRunId: (param as XopcMobileRoute).itemId,
        activePage: isActiveMobileDestination(this.selectedTab, this.tabTopEntries, (param as XopcMobileRoute).stackEntryId)
          && this.layout.foreground,
        onChanged: (): void => { this.automationsRefreshRevision++; },
        onExit: (): void => { this.popActiveStack(); },
        onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); },
      })
    } else if (page === 'sharing') {
      XopcShareCenterView({ onExit: (): void => { this.popActiveStack(); } })
    } else if (page === 'model-settings') {
      XopcModelSettingsView({ onExit: (): void => { this.popActiveStack(); } })
    } else if (page === 'about-you') {
      XopcAboutYouView({
        initialId: (param as XopcMobileRoute).itemId.startsWith('section:') ? '' : (param as XopcMobileRoute).itemId,
        initialSection: (param as XopcMobileRoute).itemId.startsWith('section:') ? (param as XopcMobileRoute).itemId.slice(8) : 'about',
        onExit: (): void => { this.popActiveStack(); },
        onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); },
      })
    } else {
      NavDestination() {
        if (page === 'settings') {
          XopcSettingsView({ assistant: this.assistant.record, section: (param as XopcMobileRoute).itemId, useNavigation: true,
            showBottomBar: true,
            onOpenBottomBar: (): void => { this.openBottomTabEditor(); },
            onExit: (): void => { this.popActiveStack(); },
            onOpenSection: (section: string): void => { this.navigate({ page: 'settings', itemId: section }); },
            onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); } })
        }
        else { Text($r('app.string.unsupported_route')).fontColor(this.colors.secondary).padding(20) }
      }.hideTitleBar(true).backgroundColor(this.colors.surface)
    }
  }

  private judgeRootEdgeSwipe(event: PanGestureEvent, recognizers: GestureRecognizer[]): GestureJudgeResult {
    const finger = event.fingerInfos?.[0] ?? event.fingerList[0];
    if (!finger || event.source !== SourceType.TouchScreen || !this.allowSidebarEdgeSwipe || this.selectedTab === 'ada') {
      return GestureJudgeResult.REJECT;
    }
    const startX = finger.globalX - event.offsetX;
    if (!canStartChatSidebarPan(startX, this.recordingViewportWidth, event.offsetX, event.offsetY)) {
      return GestureJudgeResult.REJECT;
    }
    for (const recognizer of recognizers) {
      if (!recognizer.isValid()) continue;
      if (shouldYieldSidebarPanToTag(recognizer.getTag())) {
        return GestureJudgeResult.REJECT;
      }
      if (recognizer.isBuiltIn() && recognizer.getType() === GestureControl.GestureType.PAN_GESTURE) {
        const target = recognizer.getEventTargetInfo();
        if (target instanceof ScrollableTargetInfo && shouldYieldSidebarPanToPager(target.getId(), target.isBegin())) {
          return GestureJudgeResult.REJECT;
        }
      }
    }
    return GestureJudgeResult.CONTINUE;
  }

  @Builder
  adaTabStack() {
    Navigation(this.adaStack) {
      Stack({ alignContent: Alignment.TopStart }) {
        Column() {
          if (this.adaChatReady) {
            XopcChatView({
              requestedId: this.adaConversationId,
              requestRevision: this.adaRequestRevision,
              assistant: this.assistant.record,
              assistantUnread: this.viewedAssistant ? this.assistant.unreadSnapshot : null,
              focusRevision: this.adaFocusRevision,
              intakeRevision: this.intake.chatRevision,
              intakeText: this.adaRequestedDraft,
              activePage: this.selectedTab === 'ada' && this.adaDepth === 0 && this.adaRootSettled,
              rootChat: true,
              bottomChromeInset: this.rootChatBottomInset,
              scrollToLatestRevision: this.adaScrollRevision,
              sidebarSwipeWidth: this.recordingViewportWidth,
              sidebarSwipeEnabled: this.allowSidebarEdgeSwipe && this.adaChatReady,
              onOpenSidebar: (): void => { this.openSidebar(); },
              onSidebarDragStart: (offsetX: number): void => { this.startSidebarDrag(offsetX); },
              onSidebarDragUpdate: (offsetX: number): void => { this.updateSidebarDrag(offsetX); },
              onSidebarDragEnd: (offsetX: number, velocityX: number): void => { this.finishSidebarDrag(offsetX, velocityX); },
              onSidebarDragCancel: (): void => { this.cancelSidebarDrag(); },
              onNewOrdinaryChat: (): void => { void this.openOrdinaryChat(); },
              onOpenAssistant: (): void => { this.switchToAdaRoot(); },
              onOverlayActiveChange: (active: boolean): void => { this.chatOverlayActive = active; },
              onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); },
              onAssistantReadTargetChange: (target?: XopcAssistantReadTarget): void => {
                const previous = this.assistantReadTarget;
                this.assistantReadTarget = target;
                if (target || previous) this.refreshAssistantUnread();
              },
            })
          }
        }.id('home-chat-viewport').width('100%').height('100%')
        if (!this.adaChatReady) {
          Column() {
            if (this.initialChatError) {
              Row() {
                Button({ type: ButtonType.Circle }) {
                  SymbolGlyph($r('sys.symbol.line_3_horizontal')).fontSize(22).fontColor([this.colors.foreground])
                }.width(44).height(44).padding(0).backgroundColor(this.colors.chat.card)
                  .accessibilityText($r('app.string.chat_open_drawer')).onClick((): void => { this.openSidebar(); })
              }.width('100%').padding({ left: 12, top: this.getUIContext().px2vp(this.layout.systemTopInsetPx) + 8 })
              Column() {
                XopcErrorState({ error: this.initialChatError, onAction: (): void => { void this.restoreInitialChat(); } })
              }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center)
            } else {
              XopcBrandLoading({ reduceMotion: this.layout.reduceMotion })
            }
          }.id('chat-navigation-loading').width('100%').height('100%')
            .justifyContent(FlexAlign.Center).backgroundColor(this.colors.surface)
        }
      }.width('100%').height(LayoutPolicy.matchParent)
        .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], this.rootChatSafeAreaEdges)
    }.hideTitleBar(true).mode(NavigationMode.Stack).navDestination(this.destination)
      .width('100%').height('100%').backgroundColor(this.colors.surface)
      .visibility(this.selectedTab === 'ada' ? Visibility.Visible : Visibility.Hidden)
      .zIndex(this.selectedTab === 'ada' ? 2 : 0)
      .hitTestBehavior(this.selectedTab === 'ada' ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.selectedTab === 'ada' && !this.sidebarOpen ? 'auto' : 'no-hide-descendants')
  }

  @Builder
  conversationsTabStack() {
    Navigation(this.conversationsStack) {
      if (this.ordinaryRootId) {
        Column() {
          XopcChatView({
            requestedId: this.ordinaryRootId,
            requestRevision: this.sessionChatRequestRevision,
            focusRevision: this.sessionChatFocusRevision,
            intakeRevision: this.intake.chatRevision,
            sessionChat: true,
            rootChat: true,
            assistant: this.assistant.record,
            activePage: this.selectedTab === 'conversations' && this.conversationsDepth === 0 && this.conversationsRootSettled && this.layout.foreground,
            bottomChromeInset: this.rootChatBottomInset,
            scrollToLatestRevision: this.conversationsScrollRevision,
            sessionUnread: this.assistant.unreadSnapshotFor(this.ordinaryRootId),
            onOpenSidebar: (): void => { this.openSidebar(); },
            onOverlayActiveChange: (active: boolean): void => { this.chatOverlayActive = active; },
            onNewOrdinaryChat: (): void => { void this.openOrdinaryChat(); },
            onOpenAssistant: (): void => { this.switchToAdaRoot(); },
            onLocalChatCreated: (id: string): void => { this.ordinaryRootId = id; },
            onConversationChange: (id: string): void => { this.ordinaryRootId = id; },
            onConversationUnavailable: (id: string): void => { this.onSessionChatUnavailable(id); },
            onNavigate: (route: XopcMobileRoute): void => { this.navigate(route); },
            onSessionReadTargetChange: (target?: XopcAssistantReadTarget): void => {
              const previous = this.sessionReadTarget;
              this.sessionReadTarget = target;
              if (target || previous) {
                void this.assistant.acknowledgeCurrentTargets(this.viewedAssistant, this.viewedSessionTarget());
              }
            },
          })
        }.width('100%').height(LayoutPolicy.matchParent)
          .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], this.rootChatSafeAreaEdges)
      } else {
        Stack({ alignContent: Alignment.Top }) {
          Column() {
            if (this.ordinaryRootError) {
              XopcErrorState({ error: this.ordinaryRootError, onAction: (): void => { void this.ensureOrdinaryRoot(); } })
            } else {
              XopcBrandLoading({ reduceMotion: this.layout.reduceMotion })
            }
          }.width('100%').height('100%').padding({ top: XOPC_PAGE_HEADER_HEIGHT_VP })
          XopcPageHeader({ heading: $r('app.string.sessions'), showStaticTitle: true, backVisible: false, drawerVisible: true,
            drawerId: 'chat-header-sidebar', onOpenDrawer: (): void => { this.openSidebar(); } })
        }.width('100%').height('100%')
      }
    }.hideTitleBar(true).mode(NavigationMode.Stack).navDestination(this.destination)
      .width('100%').height('100%').backgroundColor(this.colors.surface)
      .visibility(this.selectedTab === 'conversations' ? Visibility.Visible : Visibility.Hidden)
      .zIndex(this.selectedTab === 'conversations' ? 2 : 0)
      .hitTestBehavior(this.selectedTab === 'conversations' ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.selectedTab === 'conversations' && !this.sidebarOpen ? 'auto' : 'no-hide-descendants')
  }

  @Builder
  notesTabStack() {
    Navigation(this.notesStack) {
      XopcNotesTabView({
        activePage: this.selectedTab === 'notes' && this.notesDepth === 0 && this.layout.foreground,
        rootTab: true,
        bottomChromeInset: this.notesTabBottomInset,
        scrollTopRevision: this.notesScrollRevision,
        searchDismissToken: this.tabSearchDismissToken,
        recordingAvailable: this.recordingAvailable,
        onSearchOpenChange: (open: boolean): void => { this.notesSearchOpen = open; },
        onOpenSidebar: (): void => { this.openSidebar(); },
        onBackHandler: (handler?: () => boolean): void => { this.notesBackHandler = handler; },
        onStartVoice: (): void => { if (!this.isRootTabClickSuppressed()) void this.startNoteCapture(); },
        onNavigate: (route: XopcMobileRoute): void => { if (!this.isRootTabClickSuppressed()) this.navigate(route); },
      })
    }.hideTitleBar(true).mode(NavigationMode.Stack).navDestination(this.destination)
      .width('100%').height('100%').backgroundColor(this.colors.surface)
      .visibility(this.selectedTab === 'notes' ? Visibility.Visible : Visibility.Hidden)
      .zIndex(this.selectedTab === 'notes' ? 2 : 0)
      .hitTestBehavior(this.selectedTab === 'notes' ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.selectedTab === 'notes' && !this.sidebarOpen ? 'auto' : 'no-hide-descendants')
  }

  @Builder
  moreTabStack() {
    Navigation(this.moreStack) {
      this.moreContent(false)
    }.hideTitleBar(true).mode(NavigationMode.Stack).navDestination(this.destination)
      .width('100%').height('100%').backgroundColor(this.colors.surface)
      .visibility(this.selectedTab === 'more' ? Visibility.Visible : Visibility.Hidden)
      .zIndex(this.selectedTab === 'more' ? 2 : 0)
      .hitTestBehavior(this.selectedTab === 'more' ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.selectedTab === 'more' && !this.sidebarOpen ? 'auto' : 'no-hide-descendants')
  }

  private validMoreOrder(saved: string): string[] {
    const ids = MORE_CARDS.map((card: XopcMoreCard): string => card.id);
    const result: string[] = [];
    for (const id of saved.split(',').concat(ids)) {
      if (ids.includes(id) && !result.includes(id)) result.push(id);
    }
    return result;
  }

  private moreEntries(group: 'workspace' | 'capabilities' | 'me'): XopcMoreCard[] {
    const order = this.moreEditing ? this.moreDraftOrder : this.moreSavedOrder;
    const result: XopcMoreCard[] = [];
    for (const id of order) {
      const card = MORE_CARDS.find((candidate: XopcMoreCard): boolean => candidate.id === id);
      if (card && card.group === group) {
        result.push(card);
      }
    }
    return result;
  }

  private moreSearchKeyword(pushed: boolean): string {
    if (pushed) return this.pushedMoreQuery.trim().toLowerCase();
    return this.selectedTab === 'more' ? this.dockSearchQuery.trim().toLowerCase() : '';
  }

  private collapsePushedMoreSearch(): void {
    this.getUIContext().getFocusController().clearFocus();
    if (!this.pushedMoreQuery.trim()) this.pushedMoreQuery = '';
    this.pushedMoreSearchOpen = false;
  }

  private closePushedMoreSearch(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.pushedMoreSearchOpen = false;
    this.pushedMoreQuery = '';
  }

  private matchesMoreSearch(label: Resource, pushed: boolean): boolean {
    const keyword = this.moreSearchKeyword(pushed);
    if (!keyword) return true;
    const text = this.getUIContext().getHostContext()?.resourceManager.getStringSync(label.id) ?? '';
    return text.toLowerCase().includes(keyword);
  }

  private moreRows(group: 'workspace' | 'capabilities' | 'me', pushed: boolean): XopcMoreCard[][] {
    const cards = this.moreEntries(group).filter((card: XopcMoreCard): boolean => this.matchesMoreSearch(card.label, pushed));
    const rows: XopcMoreCard[][] = [];
    for (let index = 0; index < cards.length; index += 2) rows.push(cards.slice(index, index + 2));
    return rows;
  }

  private moreRowKey(cards: XopcMoreCard[]): string {
    return cards.map((card: XopcMoreCard): string => card.id).join('|');
  }

  private startMoreEditing(pushed: boolean): void {
    this.closeDockSearch();
    if (pushed) this.closePushedMoreSearch();
    this.moreEditingPushed = pushed;
    this.moreCardFrames.clear();
    this.moreDraftOrder = this.moreSavedOrder.slice();
    this.moreWigglePhase = false;
    this.moreEditing = true;
    this.moreWiggleTimer = setTimeout((): void => {
      if (this.moreEditing) this.moreWigglePhase = true;
      this.moreWiggleTimer = -1;
    }, 50);
  }

  private finishMoreEditing(save: boolean): void {
    if (save && this.moreEditing) {
      this.moreSavedOrder = this.moreDraftOrder.slice();
      appSettings.rememberPageSelection('more.card-order', this.moreSavedOrder.join(','));
    }
    if (this.moreWiggleTimer !== -1) {
      clearTimeout(this.moreWiggleTimer);
      this.moreWiggleTimer = -1;
    }
    this.resetMoreDrag();
    this.moreCardFrames.clear();
    this.moreEditing = false;
    this.moreWigglePhase = false;
  }

  private resetMoreDrag(): void {
    this.moreDragId = '';
    this.moreDropId = '';
    this.moreDragX = 0;
    this.moreDragY = 0;
  }

  private updateMoreDrag(card: XopcMoreCard, event: GestureEvent): void {
    if (!this.moreEditing || this.moreDragId !== card.id) return;
    const finger = event.fingerList[0];
    if (!finger) return;
    this.moreDragX = event.offsetX;
    this.moreDragY = event.offsetY;
    const target = this.moreEntries(card.group).find((candidate: XopcMoreCard): boolean => {
      const frame = this.moreCardFrames.get(candidate.id);
      return candidate.id !== card.id && frame !== undefined &&
        finger.globalX >= frame.x && finger.globalX <= frame.x + frame.width &&
        finger.globalY >= frame.y && finger.globalY <= frame.y + frame.height;
    });
    this.moreDropId = target?.id ?? '';
  }

  private finishMoreDrag(): void {
    const from = this.moreDraftOrder.indexOf(this.moreDragId);
    const to = this.moreDraftOrder.indexOf(this.moreDropId);
    if (this.moreEditing && from >= 0 && to >= 0 && from !== to) {
      const order = this.moreDraftOrder.slice();
      const moved = order.splice(from, 1)[0];
      order.splice(to, 0, moved);
      this.moreDraftOrder = order;
    }
    this.resetMoreDrag();
  }

  private moreWiggle(card: XopcMoreCard): number {
    if (!this.moreEditing || this.layout.reduceMotion || this.moreDragId === card.id) return 0;
    const direction = MORE_CARDS.indexOf(card) % 2 === 0 ? 1 : -1;
    return (this.moreWigglePhase ? 1.1 : -1.1) * direction;
  }

  @Builder
  moreGrid(group: 'workspace' | 'capabilities' | 'me', pushed: boolean) {
    ForEach(this.moreRows(group, pushed), (cards: XopcMoreCard[]): void => {
      Row({ space: 12 }) {
        ForEach(cards, (card: XopcMoreCard): void => {
          this.moreCard(card, pushed)
        }, (card: XopcMoreCard): string => card.id)
        if (cards.length === 1) Blank().layoutWeight(1)
      }.width('100%').zIndex(cards.some((card: XopcMoreCard): boolean => card.id === this.moreDragId) ? 1 : 0)
    }, (cards: XopcMoreCard[]): string => this.moreRowKey(cards))
  }

  @Builder
  moreContent(pushed: boolean) {
    Stack({ alignContent: Alignment.Bottom }) {
      Stack({ alignContent: Alignment.Top }) {
        Scroll() {
          Column({ space: 12 }) {
            if (this.moreRows('workspace', pushed).length > 0) Column({ space: 12 }) {
              Text($r('app.string.more_section_workspace'))
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                .width('100%').padding({ top: 2, left: 4 })
              this.moreGrid('workspace', pushed)
            }.width('100%').zIndex(this.moreEntries('workspace').some((card: XopcMoreCard): boolean => card.id === this.moreDragId) ? 2 : 0)
            if (this.moreRows('capabilities', pushed).length > 0) Column({ space: 12 }) {
              Text($r('app.string.more_section_capabilities'))
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                .width('100%').padding({ top: 4, left: 4 })
              this.moreGrid('capabilities', pushed)
            }.width('100%').zIndex(this.moreEntries('capabilities').some((card: XopcMoreCard): boolean => card.id === this.moreDragId) ? 2 : 0)
            if (this.moreRows('me', pushed).length > 0) Column({ space: 12 }) {
              Text($r('app.string.sidebar_section_mine'))
                .fontSize(13).fontWeight(FontWeight.Medium).fontColor(this.colors.secondary)
                .width('100%').padding({ top: 4, left: 4 })
              this.moreGrid('me', pushed)
            }.width('100%').zIndex(this.moreEntries('me').some((card: XopcMoreCard): boolean => card.id === this.moreDragId) ? 2 : 0)
            if (this.moreSearchKeyword(pushed)
              && this.moreRows('workspace', pushed).length === 0
              && this.moreRows('capabilities', pushed).length === 0
              && this.moreRows('me', pushed).length === 0) {
              Text($r('app.string.dock_search_no_results')).fontSize(15).fontColor(this.colors.secondary)
                .width('100%').padding({ top: 24 }).textAlign(TextAlign.Center)
            }
            if (!this.moreEditing && !this.moreSearchKeyword(pushed)) {
              Text($r('app.string.more_pin_hint')).id('more-pin-hint')
                .width('100%').textAlign(TextAlign.Center).fontSize(14).fontColor(this.colors.secondary)
                .padding({ top: 12, left: 12, right: 12 })
            }
          }.width('100%').constraintSize({ maxWidth: 592 })
            .padding({ left: 16, right: 16, top: XOPC_PAGE_HEADER_HEIGHT_VP + 8, bottom: pushed ? XOPC_BOTTOM_SEARCH_CLEARANCE_VP + 16 : this.tabContentBottomInset + 16 })
        }.id('more-list').width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off)
        XopcPageHeader({ heading: this.moreEditing ? $r('app.string.more_reorder') : $r('app.string.more'), showStaticTitle: true,
          backVisible: this.moreEditing || pushed, drawerVisible: !this.moreEditing && !pushed,
          backId: this.moreEditing ? 'more-reorder-cancel' : 'more-back', onBack: (): void => {
            if (this.isRootTabClickSuppressed()) return;
            if (this.moreEditing) this.finishMoreEditing(false);
            else if (pushed && (this.pushedMoreSearchOpen || this.pushedMoreQuery.trim().length > 0)) this.closePushedMoreSearch();
            else this.popActiveStack();
          },
          drawerId: 'more-sidebar', onOpenDrawer: (): void => {
            if (!this.isRootTabClickSuppressed()) this.openSidebar();
          },
          actionLabel: this.moreEditing ? $r('app.string.more_reorder_done') : $r('app.string.settings'),
          actionIcon: this.moreEditing ? $r('sys.symbol.checkmark') : $r('sys.symbol.gearshape'),
          actionId: this.moreEditing ? 'more-reorder-done' : 'more-settings', onAction: (): void => {
            if (this.isRootTabClickSuppressed()) return;
            if (this.moreEditing) this.finishMoreEditing(true);
            else {
              if (pushed && this.pushedMoreSearchOpen) {
                this.pushedMoreSearchOpen = false;
                this.getUIContext().getFocusController().clearFocus();
              }
              this.openSidebarRoute({ page: 'settings', itemId: '' });
            }
          } })
      }.width('100%').height('100%')
      if (pushed && !this.moreEditing) {
        XopcPageBottomSearchBar({
          searchLabel: $r('app.string.dock_search_features'),
          expanded: this.pushedMoreSearchOpen,
          query: this.pushedMoreQuery,
          openId: 'more-pushed-open-search',
          inputId: 'more-pushed-search',
          clearId: 'more-pushed-search-clear',
          closeId: 'more-pushed-open-search-close',
          onOpen: (): void => { this.pushedMoreSearchOpen = true; },
          onChange: (value: string): void => { this.pushedMoreQuery = value; },
          onSubmit: (): void => { this.getUIContext().getFocusController().clearFocus(); },
          onCollapse: (): void => { this.collapsePushedMoreSearch(); },
          onClose: (): void => { this.closePushedMoreSearch(); },
        })
      }
    }.width('100%').height('100%')
  }

  private moreShortcutForPage(page: string): XopcReplaceableMobileTab | undefined {
    if (page === 'notes-list') return 'notes';
    if (page === 'automations') return 'automations';
    if (page === 'library') return 'library';
    return undefined;
  }

  private morePinTargets(page: string): XopcReplaceableMobileTab[] {
    const incoming = this.moreShortcutForPage(page);
    return incoming === undefined ? [] : shortcutReplacementTargets(this.visibleBottomTabs, incoming);
  }

  private moreShortcutLabel(target: XopcReplaceableMobileTab): Resource {
    if (target === 'notes') return $r('app.string.notes');
    if (target === 'automations') return $r('app.string.automations');
    if (target === 'library') return $r('app.string.library_title');
    return $r('app.string.conversations');
  }

  private moreShortcutIcon(target: XopcReplaceableMobileTab): Resource {
    if (target === 'notes') return $r('app.media.more_notes');
    if (target === 'automations') return $r('app.media.more_automations');
    if (target === 'library') return $r('app.media.more_library');
    return $r('app.media.chat_dock_conversations');
  }

  private async replaceMoreShortcut(page: string, target: XopcReplaceableMobileTab): Promise<void> {
    const incoming = this.moreShortcutForPage(page);
    if (incoming === undefined || this.savingMoreShortcut) return;
    const next = replaceShortcut(this.spacesLayout, this.visibleBottomTabs, incoming, target);
    if (next === null) return;
    this.savingMoreShortcut = true;
    try {
      await this.applySpacesLayout(next);
    } catch (error) {
      if (!this.disposed) xopcToast(this.getUIContext(), userErrorMessage((error as Error).message, 'save'));
    } finally {
      this.savingMoreShortcut = false;
    }
  }

  @Builder
  morePinMenu(page: string, pushed: boolean) {
    Menu() {
      if (this.morePinTargets(page).length > 0) {
        MenuItemGroup({ header: $r('app.string.more_pin_to_tab') }) {
          ForEach(this.morePinTargets(page), (target: XopcReplaceableMobileTab): void => {
            MenuItem({ content: this.moreShortcutLabel(target), startIcon: this.moreShortcutIcon(target) })
              .id('more-pin-replace-' + target)
              .onClick((): void => {
                this.moreMenuAction = (): void => { void this.replaceMoreShortcut(page, target); };
                this.moreMenuCardKey = '';
              })
          }, (target: XopcReplaceableMobileTab): string => target)
        }
      }
      MenuItem({ content: $r('app.string.more_reorder'), startIcon: $r('app.media.more_tablayout') })
        .id('more-reorder-menu')
        .onClick((): void => {
          this.moreMenuAction = (): void => { this.startMoreEditing(pushed); };
          this.moreMenuCardKey = '';
        })
    }
  }

  @Builder
  moreCardFace(card: XopcMoreCard) {
    Column({ space: 12 }) {
      Row() {
        Row() {
          Image(card.icon).width(24).height(24)
            .fillColor(card.tone === 'neutral' ? this.colors.secondary : this.colors.highlightFg(card.tone))
            .accessibilityLevel('no')
        }.width(40).height(40).justifyContent(FlexAlign.Center)
          .backgroundColor(card.tone === 'neutral' ? this.colors.input : this.colors.highlightBg(card.tone))
          .borderRadius(this.colors.corner(12))
      }.width('100%').alignItems(VerticalAlign.Top)
      Text(card.label).fontSize(16).fontWeight(FontWeight.Medium).fontColor(this.colors.foreground)
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  moreCard(card: XopcMoreCard, pushed: boolean) {
    if (this.moreEditing && this.moreEditingPushed === pushed) {
      Stack() {
        Stack() {
          this.moreCardFace(card)
        }.id(card.id).accessibilityText(card.label).constraintSize({ minHeight: 108 }).width('100%')
          .padding(14).borderRadius(this.colors.corner(20))
          .rotate({ angle: this.moreWiggle(card) })
          .animation({
            duration: !this.layout.reduceMotion && this.moreDragId !== card.id ? 205 : 0,
            iterations: !this.layout.reduceMotion && this.moreDragId !== card.id ? -1 : 1,
            playMode: PlayMode.Alternate, curve: Curve.EaseInOut,
          })
          .backgroundColor(this.moreDropId === card.id ? this.colors.accentSoft : this.colors.panel)
          .translate({ x: this.moreDragId === card.id ? this.moreDragX : 0,
            y: this.moreDragId === card.id ? this.moreDragY : 0 })
      }.layoutWeight(1).zIndex(this.moreDragId === card.id ? 2 : 0)
        .onAreaChange((_previous: Area, current: Area): void => {
          this.moreCardFrames.set(card.id, {
            x: Number(current.globalPosition.x ?? 0), y: Number(current.globalPosition.y ?? 0),
            width: Number(current.width), height: Number(current.height),
          });
        })
        .priorityGesture(
          PanGesture({ distance: 4 })
            .onActionStart((event: GestureEvent): void => {
              this.moreDragId = card.id;
              this.updateMoreDrag(card, event);
            })
            .onActionUpdate((event: GestureEvent): void => { this.updateMoreDrag(card, event); })
            .onActionEnd((event: GestureEvent): void => {
              this.updateMoreDrag(card, event);
              this.finishMoreDrag();
            })
            .onActionCancel((): void => { this.resetMoreDrag(); }),
        )
    } else {
      Button({ type: ButtonType.Normal }) {
        this.moreCardFace(card)
      }.id(card.id).accessibilityText(card.label).constraintSize({ minHeight: 108 }).layoutWeight(1)
        .padding(14).backgroundColor(this.colors.panel).borderRadius(this.colors.corner(20))
        .onClick((): void => {
          if (this.isRootTabClickSuppressed()) return;
          if (pushed && this.pushedMoreSearchOpen) {
            this.pushedMoreSearchOpen = false;
            this.getUIContext().getFocusController().clearFocus();
          }
          this.openSidebarRoute({ page: card.page, itemId: card.itemId });
        }, CHAT_MESSAGE_TAP_SLOP_VP)
        .gesture(LongPressGesture({ duration: 300, repeat: false }).onAction((): void => {
          if (this.isRootTabClickSuppressed()) return;
          this.moreMenuCardKey = `${pushed}:${card.id}`;
        }))
        .bindContextMenu(this.moreMenuCardKey === `${pushed}:${card.id}`, this.morePinMenu(card.page, pushed), xopcContextMenuOptions({
          placement: Placement.Bottom,
          transition: xopcFloatingMenuTransition(this.layout.reduceMotion),
          modalMode: ModalMode.TARGET_WINDOW,
          onDisappear: (): void => {
            if (this.moreMenuCardKey === `${pushed}:${card.id}`) this.moreMenuCardKey = '';
            const action = this.moreMenuAction;
            this.moreMenuAction = undefined;
            action?.();
          },
        }))
    }
  }

  @Builder
  automationsTabStack() {
    Navigation(this.automationsStack) {
      XopcAutomationsTabView({
        rootTab: true,
        activePage: this.selectedTab === 'automations' && this.automationsDepth === 0 && this.layout.foreground,
        bottomChromeInset: this.automationsTabBottomInset,
        scrollTopRevision: this.automationsScrollRevision,
        refreshRevision: this.automationsRefreshRevision,
        searchDismissToken: this.tabSearchDismissToken,
        onOpenSidebar: (): void => { this.openSidebar(); },
        onSearchOpenChange: (open: boolean): void => { this.automationsSearchOpen = open; },
        onBackHandler: (handler?: () => boolean): void => { this.automationsBackHandler = handler; },
        onNavigate: (route: XopcMobileRoute): void => { if (!this.isRootTabClickSuppressed()) this.navigate(route); },
      })
    }.hideTitleBar(true).mode(NavigationMode.Stack).navDestination(this.destination)
      .width('100%').height('100%').backgroundColor(this.colors.surface)
      .visibility(this.selectedTab === 'automations' ? Visibility.Visible : Visibility.Hidden)
      .zIndex(this.selectedTab === 'automations' ? 2 : 0)
      .hitTestBehavior(this.selectedTab === 'automations' ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.selectedTab === 'automations' && !this.sidebarOpen ? 'auto' : 'no-hide-descendants')
  }

  @Builder
  libraryTabStack() {
    Navigation(this.libraryStack) {
      XopcSpaceLibraryView({
        rootTab: true,
        activePage: this.selectedTab === 'library' && this.libraryDepth === 0 && this.layout.foreground,
        bottomChromeInset: this.libraryTabBottomInset,
        scrollTopRevision: this.libraryScrollRevision,
        searchDismissToken: this.tabSearchDismissToken,
        onSearchOpenChange: (open: boolean): void => { this.librarySearchOpen = open; },
        onOpenSidebar: (): void => { this.openSidebar(); },
        onDetailOpenChange: (open: boolean): void => { this.libraryDetailOpen = open; },
        onBackHandler: (handler?: () => boolean): void => { this.libraryBackHandler = handler; },
        onOpenSource: (source: XopcLibraryOrigin): void => {
          if (source.kind === 'task' && source.taskId) this.navigate({ page: 'tasks', itemId: source.taskId });
          else if (source.kind === 'automation' && source.automationRunId) this.navigate({ page: 'automation-run', itemId: source.automationRunId });
          else this.openConversationTarget(source.conversationId);
        },
        onUseInChat: (file: XopcChatAttachment, source?: XopcLibraryOrigin): Promise<void> => this.useLibraryFile(file, source),
      })
    }.hideTitleBar(true).mode(NavigationMode.Stack).navDestination(this.destination)
      .width('100%').height('100%').backgroundColor(this.colors.surface)
      .visibility(this.selectedTab === 'library' ? Visibility.Visible : Visibility.Hidden)
      .zIndex(this.selectedTab === 'library' ? 2 : 0)
      .hitTestBehavior(this.selectedTab === 'library' ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(this.selectedTab === 'library' && !this.sidebarOpen ? 'auto' : 'no-hide-descendants')
  }

  @Builder
  pinnedSpaceTabStack() {
    Navigation(this.pinnedSpaceStack) {
      Stack({ alignContent: Alignment.TopStart }) {
        ForEach(this.pinnedSpacesForKeepAlive, (pinnedSpace: XopcSpaceSummary): void => {
          XopcSpaceContainerView({
            space: pinnedSpace,
            isPinnedTabRoot: true,
            bottomChromeInset: this.pinnedSpaceBottomInset,
            findInPage: this.selectedTab === pinnedSpaceTabId(pinnedSpace.extensionId) ? this.dockSearchQuery : '',
            isPinnedToBottomBar: true,
            canPinToBottomBar: true,
            onOpenSidebar: (): void => { this.openSidebar(); },
            onOpenHub: (): void => { this.navigate({ page: 'spaces-hub', itemId: '' }); },
            onToggleBottomPin: (): void => {
              this.toggleSpaceBottomPin(pinnedSpace);
            },
            onEditBottomTabs: (): void => {
              this.openBottomTabEditor(('pinnedSpace:' + pinnedSpace.extensionId) as XopcMobileTab);
            },
            externalReloadToken: this.spaceArrivalReloadTargetId === pinnedSpace.extensionId
              ? this.spaceArrivalReloadToken
              : 0,
            onRefreshSpaces: (): void => { void this.refreshSpaces(); },
            onOpenSpace: (targetId: string): void => { this.openSpaceByExtensionId(targetId, true); },
            onNavigatePath: (path: string): void => { this.openExtensionNavigationPath(path); },
          })
            .width('100%')
            .height('100%')
            .visibility(
              isPinnedSpaceTab(this.selectedTab) && pinnedSpaceIdFromTab(this.selectedTab) === pinnedSpace.extensionId
                ? Visibility.Visible
                : Visibility.Hidden,
            )
            .zIndex(
              isPinnedSpaceTab(this.selectedTab) && pinnedSpaceIdFromTab(this.selectedTab) === pinnedSpace.extensionId ? 2 : 0,
            )
            .hitTestBehavior(
              isPinnedSpaceTab(this.selectedTab) && pinnedSpaceIdFromTab(this.selectedTab) === pinnedSpace.extensionId
                ? HitTestMode.Default
                : HitTestMode.None,
            )
        }, (pinnedSpace: XopcSpaceSummary): string => pinnedSpace.extensionId)
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors.surface)
    }.hideTitleBar(true).mode(NavigationMode.Stack).navDestination(this.destination)
      .width('100%').height('100%').backgroundColor(this.colors.surface)
      .visibility(isPinnedSpaceTab(this.selectedTab) ? Visibility.Visible : Visibility.Hidden)
      .zIndex(isPinnedSpaceTab(this.selectedTab) ? 2 : 0)
      .hitTestBehavior(isPinnedSpaceTab(this.selectedTab) ? HitTestMode.Default : HitTestMode.None)
      .accessibilityLevel(isPinnedSpaceTab(this.selectedTab) && !this.sidebarOpen ? 'auto' : 'no-hide-descendants')
  }

  @Builder
  connectAppsSheet() {
    XopcConnectAppsSheet({
      store: this.connectApps,
      activeView: this.connectAppsView,
      onActiveViewChange: (view: string): void => { this.connectAppsView = view; },
      onClose: (): void => {
        this.connectAppsOpen = false;
        this.connectAppsView = 'discover';
      },
      onUseInChat: (prompt: string): void => {
        this.pendingConnectAppsPrompt = prompt;
        this.connectAppsOpen = false;
      },
    })
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Stack({ alignContent: Alignment.Bottom }) {
        Stack({ alignContent: Alignment.TopStart }) {
          this.adaTabStack()
          this.conversationsTabStack()
          this.notesTabStack()
          this.automationsTabStack()
          this.libraryTabStack()
          this.moreTabStack()
          this.pinnedSpaceTabStack()
        }.width('100%').height('100%')
          .parallelGesture(PanGesture({ fingers: 1, direction: PanDirection.Right, distance: CHAT_SIDEBAR_PAN_DISTANCE_VP })
            .tag(ROOT_TAB_SIDEBAR_PAN_TAG)
            .onActionStart((event: GestureEvent): void => { this.startSidebarDrag(event.offsetX); })
            .onActionUpdate((event: GestureEvent): void => { this.updateSidebarDrag(event.offsetX); })
            .onActionEnd((event: GestureEvent): void => { this.finishSidebarDrag(event.offsetX, event.velocityX); })
            .onActionCancel((): void => { this.cancelSidebarDrag(); }))
          .onGestureRecognizerJudgeBegin((event: BaseGestureEvent, current: GestureRecognizer,
            others: GestureRecognizer[]): GestureJudgeResult => {
            if (current.getTag() !== ROOT_TAB_SIDEBAR_PAN_TAG) return GestureJudgeResult.CONTINUE;
            return this.judgeRootEdgeSwipe(event as PanGestureEvent, others);
          })

        // Keep XopcFloatingTabBar mounted across subpage push/pop transitions to avoid
        // destructive teardown/remount flicker when returning to root tabs (e.g., Ada).
        Column() {
          if (this.showDockSearch) Blank().height(XOPC_DOCK_FADE_HEIGHT_VP)
          Column() {
            if (this.showGlobalMusicMiniPlayer) {
              Column() { XopcMusicMiniPlayer() }
                .width('100%')
                .padding({ top: 4, bottom: 4 })
                .backgroundColor(Color.Transparent)
                .hitTestBehavior(HitTestMode.Default)
            }

            if (this.showDockSearch) {
              XopcDockSearchBar({
                searchLabel: this.dockSearchLabel(),
                expanded: this.dockSearchOpen,
                query: this.dockSearchQuery,
                bottomInset: 0,
                onOpen: (): void => { this.dockSearchOpen = true; },
                onChange: (query: string): void => { this.dockSearchQuery = query; },
                onClose: (): void => { this.closeDockSearch(); },
              })
            }

            Column() {
              XopcFloatingTabBar({
                selectedTab: this.selectedTab,
                assistant: this.assistant.record,
                assistantUnread: this.assistant.unreadSnapshot?.unreadCount ?? 0,
                assistantActive: this.assistant.assistantActiveRun,
                conversationsUnread: this.assistant.conversationsTotalUnread,
                recordingAvailable: this.recordingAvailable,
                recordingActive: this.capture.phase === 'recording',
                visibleTabs: this.visibleBottomTabs,
                spaces: this.spaces,
                spaceLabels: this.spaceLabels,
                swipeState: this.unreadSwipeState,
                onSelectTab: (tab: XopcMobileTab): void => { this.selectTab(tab); },
                onClearUnread: (tab: XopcMobileTab): void => { void this.handleClearTabUnread(tab); },
              })
              if (this.showRootChatComplianceNotice) {
                XopcChatComplianceNotice({ dockFooter: true })
              }
            }
            .width('100%')
            .visibility(this.showBottomTabBar ? Visibility.Visible : Visibility.None)
            .opacity(this.showBottomTabBar ? 1 : 0)
            .animation({
              duration: xopcMotionDuration(XOPC_MOTION_MICRO_MS, this.layout.reduceMotion),
              curve: Curve.EaseOut,
            })
            .hitTestBehavior(HitTestMode.None)
            .accessibilityLevel(this.showBottomTabBar ? 'auto' : 'no-hide-descendants')
          }.width('100%').hitTestBehavior(HitTestMode.None)
        }
        .width('100%')
        .linearGradient(xopcDockGradient(this.colors, this.dockHeight, this.showDockSearch))
        .visibility((this.showGlobalMusicMiniPlayer || this.showBottomTabBar || this.showDockSearch)
          ? Visibility.Visible : Visibility.None)
        .hitTestBehavior(HitTestMode.None)
      }.width('100%').height('100%').backgroundColor(this.colors.surface)
        .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])

      if (this.sidebarMounted) {
        Stack() {
          XopcChatSidebar({
            reveal: this.sidebarProgress,
            drawerWidth: this.sidebarWidth,
            interactive: this.sidebarOpen,
            selectedConversationId: this.visibleConversationId,
            recentLoading: this.sidebarSessions.loading || this.sidebarSessions.loadingMore,
            recentHasMore: this.sidebarSessions.hasMore,
            recentError: this.sidebarSessions.error.length > 0,
            recentConversations: this.sidebarSessions.items.filter(
              (item: XopcSessionItem): boolean => item.status !== 'archived' &&
                item.key !== (this.assistant.record?.conversationId || this.adaConversationId)),
            hiddenConversationIds: this.sidebarSessions.hidden,
            actionsBusy: this.sidebarSessions.busy || this.sidebarDisplay.mutationBusy,
            actionError: this.sidebarSessions.actionError || this.sidebarDisplay.mutationError,
            dismissMenuRevision: this.sidebarDismissMenuRevision,
            unreadByConversation: this.assistant.unreadByConversation,
            unreadVersion: this.assistant.unreadVersion,
            unreadSummaryLoaded: this.assistant.unreadSummaryLoaded,
            display: this.sidebarDisplay,
            userDisplayName: this.sidebarUserDisplayName,
            connectedPreviewItems: this.connectApps.previewItems,
            connectedAppsCount: this.connectApps.connectedTotalCount,
            onOpenConnectApps: (): void => {
              this.closeSidebar();
              this.connectAppsView = 'discover';
              this.connectAppsOpen = true;
              void this.connectApps.load(true);
            },
            onMarkRead: (id: string, transcriptId: string, seq: number): void => {
              void this.assistant.markConversationRead(id, transcriptId, seq);
            },
            onRename: async (id: string, name: string): Promise<boolean> => {
              const ok = await this.sidebarSessions.rename(id, name);
              if (ok) {
                this.sidebarDisplay.applyRename(id, name);
                const gatewayId = this.activeGatewayId();
                if (gatewayId) void newSessionPreferences.updateLastConversationTitle(gatewayId, id, name);
              }
              return ok;
            },
            onMutate: (item: XopcSessionItem, action: string): void => {
              void this.mutateSidebarConversation(item, action);
            },
            onMenuVisibilityChange: (open: boolean): void => { this.sidebarMenuOpen = open && this.sidebarOpen; },
            onSetGroupBy: (next: XopcSidebarGroupBy): void => {
              this.sidebarDisplay.setGroupBy(
                next,
                this.visibleConversationId,
                this.currentAssistantConversationId(),
                this.sidebarSessions.items,
              );
              if (next === 'recent' && !this.sidebarDisplay.archivedOnly) void this.loadSidebarRecents();
            },
            onSetSortBy: (next: XopcSidebarSortBy): void => {
              this.sidebarDisplay.setSortBy(next);
            },
            onSetFilter: (next: XopcSidebarSessionFilter): void => {
              this.sidebarDisplay.setFilter(
                next,
                this.visibleConversationId,
                this.currentAssistantConversationId(),
                this.sidebarSessions.items,
              );
              this.sidebarSessions.setSidebarFilter(next);
              if (!this.sidebarDisplay.archivedOnly && this.sidebarDisplay.groupBy === 'recent') {
                void this.loadSidebarRecents();
              }
            },
            onSetArchivedOnly: (next: boolean): void => {
              this.sidebarDisplay.setArchivedOnly(
                next,
                this.visibleConversationId,
                this.currentAssistantConversationId(),
                this.sidebarSessions.items,
              );
              if (!next && this.sidebarDisplay.groupBy === 'recent') void this.loadSidebarRecents();
            },
            onToggleProjectExpanded: (projectId: string): void => {
              void this.sidebarDisplay.toggleProjectExpanded(projectId, this.currentAssistantConversationId());
            },
            onRetryProjects: (): void => {
              void this.sidebarDisplay.loadProjects(
                this.visibleConversationId,
                this.currentAssistantConversationId(),
                this.sidebarSessions.items,
              );
            },
            onLoadMoreArchived: (): void => {
              void this.sidebarDisplay.loadArchived(true, this.currentAssistantConversationId());
            },
            onRetryArchived: (): void => {
              void this.sidebarDisplay.loadArchived(false, this.currentAssistantConversationId());
            },
            onCreateProject: (): void => {
              this.openSidebarRoute({ page: 'project-create', itemId: '' });
            },
            onOpenConversation: (id: string): void => { this.openSessionChat(id); },
            onLoadMore: (): void => { void this.loadSidebarRecents(true); },
            onRetry: (): void => { void this.loadSidebarRecents(this.sidebarSessions.hasMore); },
            onClose: (): void => { this.closeSidebar(); },
            onDismissDrag: (offset: number): void => {
              if (this.sidebarOpen) this.sidebarProgress = 1 - chatSidebarDragProgress(-offset, this.sidebarWidth);
            },
            onDismissEnd: (offset: number, velocity: number): void => {
              if (!this.sidebarOpen) return;
              if (shouldOpenChatSidebar(-offset, -velocity, this.sidebarWidth)) this.closeSidebar();
              else this.settleSidebar(1);
            },
            onNew: (): void => { void this.openOrdinaryChat(); },
            onNavigate: (route: XopcMobileRoute): void => { this.openSidebarRoute(route); },
          })
        }.width('100%').height(LayoutPolicy.matchParent).zIndex(45)
          .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP])
      }

      if (this.tabEditorRequest) {
        XopcBottomTabEditorSheet({
          spaces: this.spaces,
          spacesLayout: this.spacesLayout,
          assistant: this.assistant.record,
          request: this.tabEditorRequest,
          onClose: (): void => { this.tabEditorRequest = null; },
          onApplyLayout: async (nextLayout: XopcSpacesLayout): Promise<void> => {
            this.tabEditorSaving = true;
            try {
              await this.applySpacesLayout(nextLayout);
            } finally {
              this.tabEditorSaving = false;
            }
          },
        })
          .zIndex(60)
      }

      XopcShareIntakeDialog({
        currentConversationId: this.visibleConversationId || this.adaConversationId,
        onExplore: async (value: XopcIncomingShare, targetId: string): Promise<boolean> => await this.exploreShare(value, targetId),
        onSaved: (noteId: string): void => {
          this.selectedTab = 'notes';
          this.tabNav.selectedTab = 'notes';
          this.tabNav.clearTab('notes');
          this.notesStack.clear(false);
          this.navigate({ page: 'notes', itemId: noteId });
        },
      })

      XopcUnreadClearOverlay({
        swipeState: this.unreadSwipeState,
        assistantName: this.assistant.record?.displayName ?? 'Ada',
      })
      Column().width(0).height(0)
        .bindSheet($$this.connectAppsOpen, this.connectAppsSheet, xopcSheetOptions('immersive', {
          backgroundColor: this.colors.surface,
          keyboardAvoidMode: SheetKeyboardAvoidMode.RESIZE_ONLY,
          onWillDismiss: (action: DismissSheetAction): void => {
            if (action.reason === DismissReason.PRESS_BACK && this.connectAppsView === 'installed') {
              this.connectAppsView = 'discover';
              return;
            }
            action.dismiss();
          },
          onDisappear: (): void => {
            this.connectAppsView = 'discover';
            const prompt = this.pendingConnectAppsPrompt;
            this.pendingConnectAppsPrompt = '';
            if (prompt) void this.openOrdinaryChat('', prompt, false);
          },
        }))
    }.width('100%').height('100%')
      .onAreaChange((_previous: Area, current: Area): void => {
        this.recordingViewportWidth = Number(current.width);
      })
  }
}
