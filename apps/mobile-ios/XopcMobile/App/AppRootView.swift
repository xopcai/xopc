// swiftlint:disable file_length
import AVFoundation
import SwiftUI
import UIKit

// swiftlint:disable:next type_body_length
struct AppRootView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var appState: AppState
    @State private var platformAccount = PlatformAccountSession()

    init(appState: AppState = AppState()) {
        _appState = State(initialValue: appState)
    }

    @State private var push = MobilePush.shared
    @State private var realtimeVoiceCall = RealtimeVoiceCall()
    @State private var browserLive = BrowserLiveStore()
    @State private var projectChat = ProjectChatPresentation()
    @State private var assistantAgent = AssistantAgentState()
    @State private var unreadState = ConversationUnreadState()
    @State private var unreadSwipeController = UnreadSwipeClearController()
    @AppStorage("unread.swipeClearHintShown") private var unreadSwipeClearHintShown = false
    @State private var assistantReadTarget: AssistantReadTarget?
    @State private var sessionReadTarget: AssistantReadTarget?
    @State private var assistantWorking = false
    @State private var settingsPresented = false
    @State private var pairingSettingsPresented = false
    @State private var pendingGatewaysAfterPairingDismiss = false
    @State private var cloudAuthPresented = false
    @State private var pendingCloudAuthAfterSettingsDismiss = false
    @State private var pendingExternalPairingAfterSheetDismiss: String?
    @State private var externalPairingRequest: GatewayPairingRequest?
    @State private var tabEditorRequest: BottomTabEditorRequest?
    @State private var spaceArrivalReloadTokens: [String: Int] = [:]
    @State private var sidebarOpen = false
    @StateObject private var sidebarStore = ChatSidebarStore()
    @StateObject private var connectSummaryStore = SidebarConnectSummaryStore()
    @State private var connectAppsPresented = false
    @State private var pendingConnectAppsAfterLinkDismiss = false
    @State private var sidebarCreateProjectOpen = false
    @State private var sidebarRecents: [ConversationSummary] = []
    @State private var sidebarNextOffset: Int?
    @State private var sidebarNextCursor: String?
    @State private var sidebarRequest: UUID?
    @State private var sidebarLoadingMore = false
    @State private var sidebarRefreshTask: Task<Void, Never>?
    @State private var sidebarHistoryError = false
    @State private var sidebarMenuConversationID: String?
    @State private var sidebarDisplayOptionsOpen = false
    @State private var sidebarRenameTarget: ConversationSummary?
    @State private var sidebarRenameText = ""
    @State private var sidebarDeleteTarget: ConversationSummary?
    @State private var sidebarShareTarget: ConversationSummary?
    @State private var sidebarMutatingIDs: Set<String> = []
    @State private var sidebarHiddenConversationIDs: Set<String> = []
    @State private var sidebarActionError: String?
    @State private var dockSearchOpen = false
    @State private var dockSearchQuery = ""
    @State private var moreBrowseSearchOpen = false
    @State private var moreBrowseSearchQuery = ""
    @State private var notesSearchOpen = false
    @State private var notesDetailOpen = false
    @State private var automationsSearchOpen = false
    @State private var automationsRefreshToken = 0
    @State private var librarySearchOpen = false
    @State private var tabSearchDismissToken = 0
    @State private var mountedTabs: Set<MobileTab> = []
    @AppStorage("more.cardOrder") private var storedMoreOrder = ""
    @State private var moreMenu: MoreCardMenuSelection?
    @State private var moreEditingPage: String?
    @State private var moreDraftOrder: [MoreEntry]?
    @State private var moreFrames: [MoreEntry: CGRect] = [:]
    @State private var moreDrag: MoreDrag?
    @State private var moreDropTarget: MoreEntry?
    @State private var morePinSaving = false
    @State private var morePinFailed = false
    @State private var composerFocused = false
    @State private var keyboardVisible = false
    @State private var bottomSafeAreaInset: CGFloat = 0
    @State private var actionPanelVisible = false
    @State private var homeRetry = 0
    @State private var defaultAgentID = "main"
    @State private var availableAgentIDs: Set<String> = []
    @State private var startingNewConversationTask: Task<Void, Never>?
    @State private var messageLinks = ChatMessageLinkRouter()
    @State private var music = GeneratedMusicPlayback.shared
    @State private var musicSourceToOpen: GeneratedMusicTrack?
    @AppStorage("app.language") private var language = AppLanguage.system.rawValue
    @AppStorage("app.appearance") private var appearance = AppAppearance.system.rawValue
    @AppStorage("app.colorPreset") private var colorPreset = MobileThemePreset.default.rawValue

    private var mobileTheme: MobileTheme {
        let mode = (AppAppearance(rawValue: appearance) ?? .system).colorScheme ?? colorScheme
        return MobileTheme(preset: MobileThemePreset(rawValue: colorPreset) ?? .default, dark: mode == .dark)
    }

    var body: some View {
        rootPresentationShell
            .onChange(of: scenePhase) {
                if scenePhase != .active {
                    unreadSwipeController.cancel()
                }
                browserLive.handleScenePhaseChange(scenePhase)
                Task {
                    await DeviceEndpointPool.shared.notifyAppLifecycle(
                        active: scenePhase == .active,
                        background: scenePhase == .background
                    )
                }
                if scenePhase == .active {
                    Task {
                        await appState.refreshGatewayOnForeground()
                        if appState.gatewayConfiguration.isUsableForNetwork {
                            await push.restore(appState.gatewayConfiguration)
                        }
                    }
                    Task { await realtimeVoiceCall.resumeAfterInterruption() }
                } else if scenePhase == .background {
                    music.checkpoint()
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { notification in
                handleKeyboardVisibilityChange(true, notification: notification)
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { notification in
                handleKeyboardVisibilityChange(false, notification: notification)
            }
            .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)) { notification in
                if notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt ==
                    AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
                {
                    music.pause()
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { notification in
                guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt else { return }
                if raw == AVAudioSession.InterruptionType.began.rawValue {
                    music.pause()
                }
                if raw == AVAudioSession.InterruptionType.ended.rawValue {
                    Task { await realtimeVoiceCall.resumeAfterInterruption() }
                }
            }
            .onChange(of: XopcQuickActionStore.shared.pending, initial: true) { _, _ in
                drainPendingQuickAction()
            }
            .onChange(of: appState.gatewayConfiguration.token) { _, _ in
                drainPendingQuickAction()
            }
            .overlay {
                BrowserLiveHost(store: browserLive)
            }
            .environment(\.mobileTheme, mobileTheme)
            .environment(projectChat)
            .environment(realtimeVoiceCall)
            .environment(browserLive)
            .environment(platformAccount)
            .environment(appState)
            .task {
                if PlatformAccountLink.supportsAppleSignIn {
                    await platformAccount.restore()
                }
            }
            .tint(mobileTheme.action)
            .foregroundStyle(mobileTheme.foreground)
    }

    /// Break deep generic SwiftUI metadata chains into shallow boundaries to avoid
    /// stack overflow during swift_getTypeByMangledName on paired launch.
    private var rootContentShell: AnyView {
        AnyView(
            Group {
                if appState.gatewayConfiguration.token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    CloudAuthEntryView(
                        appState: appState,
                        canCancel: false,
                        showSelfHostedOption: true,
                        onOpenSettings: { pairingSettingsPresented = true }
                    )
                } else if appState.isUsingCloudGateway, CloudRuntimeStatus.shared.inviteRequired {
                    CloudInviteGateView(
                        status: CloudRuntimeStatus.shared,
                        onRedeemInvite: { code in try await appState.redeemCloudInvite(code: code) },
                        onJoinWaitlist: { try await appState.joinCloudWaitlist() },
                        onRefreshAccess: { _ = await appState.refreshCloudBootstrap() },
                        onOpenConnections: { settingsPresented = true },
                        onSignOut: { Task { await appState.signOutCloudProfile() } }
                    )
                } else {
                    homeShell
                }
            }
            .modifier(ExternalIntakeModifier(appState: appState))
            .mobileTextStyle(.body)
            .environment(\.openURL, OpenURLAction { url in
                if let target = ChatMessageLink.resolve(url.absoluteString) {
                    if settingsPresented {
                        settingsPresented = false
                    }
                    messageLinks.open(target, appState: appState)
                    return .handled
                }
                if url.absoluteString == UIApplication.openSettingsURLString || ChatMessageLink.externalURL(url) {
                    return .systemAction(url)
                }
                return .discarded
            })
            .environment(\.locale, (AppLanguage(rawValue: language) ?? .system).locale)
            .preferredColorScheme((AppAppearance(rawValue: appearance) ?? .system).colorScheme)
            .sheet(isPresented: $music.expanded, onDismiss: openMusicSource) {
                GeneratedMusicPlayer(playback: music) { track in
                    musicSourceToOpen = track
                    music.expanded = false
                }
                .mobileSheetPreset(.large)
            }
            .onChange(of: appState.gatewayConfiguration, initial: true) {
                music.validateScope(appState.gatewayConfiguration)
                browserLive.configure(configuration: appState.gatewayConfiguration)
            }
            .onChange(of: unreadState.spacesSyncRevision) { _, _ in
                Task { await appState.refreshSpaces() }
            }
            .modifier(VoiceCallPresentation(call: realtimeVoiceCall, active: !linkedProjectChat && !linkedTaskChat))
        )
    }

    private var rootPresentationShell: AnyView {
        AnyView(
            rootContentShell
                .sheet(isPresented: $pairingSettingsPresented, onDismiss: {
                    if let link = pendingExternalPairingAfterSheetDismiss {
                        pendingExternalPairingAfterSheetDismiss = nil
                        externalPairingRequest = GatewayPairingRequest(initialLink: link, startInManualEntry: false)
                    } else if pendingGatewaysAfterPairingDismiss {
                        pendingGatewaysAfterPairingDismiss = false
                        settingsPresented = true
                    }
                }) {
                    DisconnectedSettingsView(
                        configuration: appState.gatewayConfiguration,
                        onOpenGatewaySettings: {
                            pendingGatewaysAfterPairingDismiss = true
                            pairingSettingsPresented = false
                        }
                    )
                    .mobileSheetPreset(.large)
                }
                .sheet(isPresented: $settingsPresented, onDismiss: {
                    if let link = pendingExternalPairingAfterSheetDismiss {
                        pendingExternalPairingAfterSheetDismiss = nil
                        externalPairingRequest = GatewayPairingRequest(initialLink: link, startInManualEntry: false)
                    } else if pendingCloudAuthAfterSettingsDismiss {
                        pendingCloudAuthAfterSettingsDismiss = false
                        cloudAuthPresented = true
                    }
                }) {
                    GatewayProfilesView(
                        profiles: appState.gatewayProfiles,
                        activeProfileID: appState.activeGatewayProfileID,
                        storageError: appState.connectionStorageError,
                        onPair: appState.pairGateway,
                        onRefresh: appState.refreshGatewayProfile,
                        onForceRefreshCloud: { id, failedToken in
                            try await appState.refreshCloudProfile(id: id, force: true, failedToken: failedToken)
                        },
                        onActivate: appState.activateGatewayProfile,
                        onRoutes: appState.gatewayRoutes,
                        onSelectRoute: appState.selectGatewayRoute,
                        onRename: appState.renameGatewayProfile,
                        onRemove: appState.removeGatewayProfile,
                        onAddCloud: {
                            pendingCloudAuthAfterSettingsDismiss = true
                            settingsPresented = false
                        }
                    )
                    .mobileSheetPreset(.large)
                }
                .sheet(isPresented: $cloudAuthPresented, onDismiss: {
                    if let link = pendingExternalPairingAfterSheetDismiss {
                        pendingExternalPairingAfterSheetDismiss = nil
                        externalPairingRequest = GatewayPairingRequest(initialLink: link, startInManualEntry: false)
                    }
                }) {
                    CloudAuthEntryView(
                        appState: appState,
                        canCancel: true,
                        showSelfHostedOption: false
                    )
                    .mobileSheetPreset(.large)
                }
                .sheet(item: $externalPairingRequest) { request in
                    GatewayProfileEditor(
                        onPair: appState.pairGateway,
                        canCancel: true,
                        hasCloudAccount: appState.cloudProfile != nil,
                        initialLink: request.initialLink,
                        startInManualEntry: request.startInManualEntry
                    )
                    .mobileSheetPreset(.large)
                }
                .onChange(of: appState.pendingExternalPairingLink, initial: true) { _, link in
                    guard let link, !link.isEmpty,
                          !appState.gatewayConfiguration.token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
                    appState.pendingExternalPairingLink = nil
                    setSidebar(false)
                    if settingsPresented || cloudAuthPresented || pairingSettingsPresented || connectAppsPresented {
                        pendingExternalPairingAfterSheetDismiss = link
                        settingsPresented = false
                        cloudAuthPresented = false
                        pairingSettingsPresented = false
                        connectAppsPresented = false
                    } else {
                        externalPairingRequest = GatewayPairingRequest(initialLink: link, startInManualEntry: false)
                    }
                }
                .sheet(item: $tabEditorRequest) { request in
                    BottomTabEditorSheet(
                        configuration: appState.gatewayConfiguration,
                        spaces: appState.spaces,
                        layout: appState.spacesLayout,
                        assistant: assistantAgent.record(using: appState.gatewayConfiguration),
                        initialSelectedTab: request.initialSelectedTab,
                        pendingExtensionID: request.pendingExtensionID,
                        onApplyLayout: { nextLayout in
                            try await appState.applySpacesLayout(nextLayout)
                        }
                    )
                }
                .sheet(isPresented: $connectAppsPresented, onDismiss: {
                    if let link = pendingExternalPairingAfterSheetDismiss {
                        pendingExternalPairingAfterSheetDismiss = nil
                        externalPairingRequest = GatewayPairingRequest(initialLink: link, startInManualEntry: false)
                    }
                }) {
                    ConnectAppsSheet(
                        configuration: appState.gatewayConfiguration,
                        store: connectSummaryStore,
                        onClose: { connectAppsPresented = false },
                        onUseInChat: { prompt in
                            connectAppsPresented = false
                            appState.startCapabilityChat(agentId: defaultAgentID, prompt: prompt, agentSetupLanguage: nil)
                        }
                    )
                    .mobileSheetPreset(.immersive, background: mobileTheme.canvas)
                }
                .sheet(item: Binding(get: {
                    if case .route("tasks", _) = messageLinks.destination {
                        return nil
                    }
                    return messageLinks.destination
                }, set: { messageLinks.destination = $0 }), onDismiss: {
                    if let link = pendingExternalPairingAfterSheetDismiss {
                        pendingExternalPairingAfterSheetDismiss = nil
                        externalPairingRequest = GatewayPairingRequest(initialLink: link, startInManualEntry: false)
                    } else if pendingConnectAppsAfterLinkDismiss {
                        pendingConnectAppsAfterLinkDismiss = false
                        connectAppsPresented = true
                    }
                }) { link in
                    ChatMessageLinkDestination(link: link, appState: appState, router: messageLinks, defaultAgentID: defaultAgentID)
                        .mobileSheetPreset(.large)
                        .modifier(ChatSidebarPresentation(isOpen: linkedProjectChat && projectChat.sidebarOpen,
                                                          canOpenBySwipe: false,
                                                          isMenuOpen: sidebarMenuConversationID != nil || sidebarDisplayOptionsOpen,
                                                          onSetOpen: setSidebar) { sidebar })
                        .modifier(VoiceCallPresentation(call: realtimeVoiceCall, active: linkedProjectChat))
                }
                .fullScreenCover(item: Binding(get: {
                    if case .route("tasks", _) = messageLinks.destination {
                        return messageLinks.destination
                    }
                    return nil
                }, set: { messageLinks.destination = $0 })) { link in
                    ChatMessageLinkDestination(link: link, appState: appState, router: messageLinks, defaultAgentID: defaultAgentID)
                        .modifier(VoiceCallPresentation(call: realtimeVoiceCall, active: linkedTaskChat))
                }
                .alert("无法打开链接", isPresented: Binding(get: { messageLinks.errorMessage != nil }, set: {
                    if !$0 {
                        messageLinks.errorMessage = nil
                    }
                })) {
                    Button("关闭", role: .cancel) { messageLinks.errorMessage = nil }
                } message: { Text(messageLinks.errorMessage ?? "") }
                // State initializers also run for discarded view values; refresh only the mounted view.
                .onAppear { registerMobileAppToolBridge() }
                .task { await appState.refreshGatewayOnForeground() }
                .task {
                    try? await Task.sleep(for: .seconds(5))
                    guard !Task.isCancelled else { return }
                    await MobileCacheManager.shared.performStartupHygiene()
                }
                .task(id: "\(appState.activeGatewayProfileID ?? "")|\(appState.gatewayConfiguration.baseURL.absoluteString)") {
                    guard appState.gatewayConfiguration.isUsableForNetwork else { return }
                    await push.restore(appState.gatewayConfiguration)
                }
                .task(id: "\(push.token ?? "")|\(appState.gatewayConfiguration.baseURL.absoluteString)") {
                    guard appState.gatewayConfiguration.isUsableForNetwork else { return }
                    await push.sync(appState.gatewayConfiguration)
                }
                .task(id: push.pending.first) {
                    while let route = push.pending.first, !Task.isCancelled {
                        await openMobilePush(route)
                        if push.pending.first == route {
                            try? await Task.sleep(for: .seconds(5))
                        }
                    }
                }
        )
    }

    private func openMusicSource() {
        guard let track = musicSourceToOpen else { return }
        musicSourceToOpen = nil
        let configuration = appState.gatewayConfiguration
        guard track.configurationScope == ComposerDraftStore.accountScope(configuration) else { return }
        if let record = assistantAgent.record(using: configuration), record.conversationId == track.conversationID {
            appState.openAssistant(record)
        } else if appState.activeSessionConversation?.id != track.conversationID {
            appState.openConversation(id: track.conversationID, title: track.source, agentId: track.sourceAgentID ?? defaultAgentID)
        }
    }

    private var fullScreenOverlayActive: Bool {
        settingsPresented
            || cloudAuthPresented
            || connectAppsPresented
            || tabEditorRequest != nil
            || messageLinks.destination != nil
            || music.expanded
            || browserLive.isFullScreen
            || (realtimeVoiceCall.phase != .idle && realtimeVoiceCall.expanded)
    }

    private var dockSearchAvailable: Bool {
        appState.activeStack.isEmpty && appState.selectedTab != .conversations && appState.selectedTab != .ada
            && appState.selectedTab != .notes && appState.selectedTab != .automations && appState.selectedTab != .library
            && !fullScreenOverlayActive && !sidebarOpen && projectChat.conversationID == nil
            && (appState.selectedTab != .more || moreEditingPage == nil)
    }

    private var showDockSearch: Bool {
        dockSearchAvailable && (dockSearchOpen || !keyboardVisible)
    }

    private var dockSearchTitle: LocalizedStringKey {
        switch appState.selectedTab {
        case .pinnedSpace: "在此页查找"
        default: "搜索功能"
        }
    }

    private func closeDockSearch() {
        dockSearchOpen = false
        dockSearchQuery = ""
        moreBrowseSearchOpen = false
        moreBrowseSearchQuery = ""
        notesSearchOpen = false
        automationsSearchOpen = false
        librarySearchOpen = false
        tabSearchDismissToken += 1
    }

    private var showBottomTabBar: Bool {
        appState.activeStack.isEmpty
            && !dockSearchOpen
            && !(appState.selectedTab == .notes && (notesSearchOpen || notesDetailOpen))
            && !(appState.selectedTab == .automations && automationsSearchOpen)
            && !(appState.selectedTab == .library && librarySearchOpen)
            && !composerFocused
            && !keyboardVisible
            && !actionPanelVisible
            && !fullScreenOverlayActive
            && projectChat.conversationID == nil
    }

    private var showsShellMusicDock: Bool {
        guard projectChat.conversationID == nil else { return false }
        let showingInlineChatDock = appState.isShowingAdaRoot || appState.activeSessionRoute != nil
        return !showingInlineChatDock
    }

    private var tabBarBottomPadding: CGFloat {
        if bottomSafeAreaInset > 20 {
            return max(18, bottomSafeAreaInset - 16)
        }
        if bottomSafeAreaInset > 0 {
            return max(16, bottomSafeAreaInset - 4)
        }
        return 6
    }

    private var complianceNoticeEnabled: Bool {
        ComplianceStore.shared.policy.chat.persistentNotice != "off"
    }

    private var showsRootChatComplianceNotice: Bool {
        showBottomTabBar
            && (appState.selectedTab == .ada || appState.selectedTab == .conversations)
            && complianceNoticeEnabled
    }

    private func tabBarBottomPadding(withComplianceFooter: Bool) -> CGFloat {
        guard withComplianceFooter else { return tabBarBottomPadding }
        if bottomSafeAreaInset > 20 {
            return max(12, bottomSafeAreaInset - 22)
        }
        if bottomSafeAreaInset > 0 {
            return max(10, bottomSafeAreaInset - 8)
        }
        return 4
    }

    private var activeTabBarBottomPadding: CGFloat {
        tabBarBottomPadding(withComplianceFooter: showsRootChatComplianceNotice)
    }

    private var rootChatReservesTabBar: Bool {
        let rootChatKeyboardOrPanel = appState.activeStack.isEmpty
            && (appState.selectedTab == .ada || appState.selectedTab == .conversations)
            && (composerFocused || keyboardVisible || actionPanelVisible)
        return !rootChatKeyboardOrPanel
            && !fullScreenOverlayActive
            && projectChat.conversationID == nil
    }

    private var rootComposerBottomSpacing: CGFloat {
        // Keep root chat composer spacing stable across child push/pop transitions so the
        // underlying root chat does not collapse and reflow when returning from a task page.
        guard rootChatReservesTabBar else { return keyboardVisible ? MobileDockLayout.keyboardSpacing : 4 }
        let complianceExtra = complianceNoticeEnabled ? ChatComplianceNotice.dockFooterHeight : 0
        let bottomPad = tabBarBottomPadding(withComplianceFooter: complianceNoticeEnabled)
        return FloatingTabBar.pillHeight + complianceExtra + bottomPad + MobileDockLayout.tabSpacing - bottomSafeAreaInset
    }

    private var homeShellTabs: AnyView {
        let baseTabBarHeight = FloatingTabBar.pillHeight + MobileDockLayout.tabTopPadding + tabBarBottomPadding
        return AnyView(
            ZStack {
                tabStack(for: .ada) { adaRootContainer }
                tabStack(for: .conversations) {
                    sessionChatScreen(route: appState.ordinaryRootRoute, in: .conversations, root: true)
                }
                tabStack(for: .more) { morePage(in: .more, showsSidebar: true) }
                if appState.selectedTab == .notes || appState.visibleBottomTabs.contains(.notes) || mountedTabs.contains(.notes) {
                    tabStack(for: .notes) { notesRoot }
                }
                if appState.selectedTab == .automations || appState.visibleBottomTabs.contains(.automations) || mountedTabs.contains(.automations) {
                    tabStack(for: .automations) { automationsRoot }
                }
                if appState.selectedTab == .library || appState.visibleBottomTabs.contains(.library) || mountedTabs.contains(.library) {
                    tabStack(for: .library) { libraryRoot }
                }
                ForEach(appState.pinnedSpaceTabs, id: \.self) { spaceTab in
                    if case let .pinnedSpace(extensionID) = spaceTab,
                       let space = appState.space(forExtensionID: extensionID)
                    {
                        let spaceAtRoot = appState.path(for: spaceTab).isEmpty
                        tabStack(for: spaceTab) {
                            SpaceContainerView(
                                space: space,
                                configuration: appState.gatewayConfiguration,
                                buildTracker: appState.spaceBuildTracker,
                                onRefreshSpaces: { await appState.refreshSpaces() },
                                isPinnedTabRoot: true,
                                tabBarInset: spaceAtRoot
                                    ? baseTabBarHeight + 24 + MobileDockLayout.searchHeight
                                    : 0,
                                findInPage: appState.selectedTab == spaceTab ? dockSearchQuery : "",
                                onOpenSidebar: { setSidebar(true) },
                                onBack: nil,
                                onOpenHub: { appState.push(.spacesHub, in: spaceTab) },
                                isPinnedToBottomBar: true,
                                onToggleBottomPin: {
                                    toggleSpaceBottomPin(space)
                                },
                                onEditBottomTabs: {
                                    tabEditorRequest = BottomTabEditorRequest(initialSelectedTab: spaceTab)
                                },
                                onOpenSpace: { targetExtensionID in
                                    openSpaceWithArrivalReload(targetExtensionID)
                                },
                                onNavigatePath: { path in
                                    openExtensionNavigationPath(path, in: spaceTab)
                                },
                                externalReloadToken: spaceArrivalReloadTokens[space.extensionId] ?? 0
                            )
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .overlay(alignment: .bottom) {
                if showsShellMusicDock || showDockSearch {
                    VStack(spacing: 0) {
                        if showsShellMusicDock {
                            GeneratedMusicDock(playback: music)
                        }
                        if showDockSearch {
                            dockSearchBar
                        }
                    }
                    .background {
                        if showDockSearch {
                            Color.clear.mobileDockBackdrop(
                                mobileTheme.canvas,
                                extendsToBottomSafeArea: !showBottomTabBar
                            )
                        }
                    }
                    .animation(nil, value: appState.selectedTab)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if showBottomTabBar {
                    FloatingTabBar(
                        configuration: appState.gatewayConfiguration,
                        tabs: appState.visibleBottomTabs,
                        spaces: appState.spaces,
                        spaceLabels: appState.spaceLabels,
                        selectedTab: appState.selectedTab,
                        assistant: assistantAgent.record(using: appState.gatewayConfiguration),
                        assistantUnread: unreadState.assistantItem(using: appState.gatewayConfiguration)?.unreadCount ?? 0,
                        assistantWorking: assistantWorking || unreadState.assistantWorking(using: appState.gatewayConfiguration),
                        conversationsUnread: unreadState.conversationsTotal(using: appState.gatewayConfiguration),
                        conversationsWorking: unreadState.conversationsWorking(using: appState.gatewayConfiguration),
                        bottomPadding: activeTabBarBottomPadding,
                        showsComplianceNotice: showsRootChatComplianceNotice,
                        onSelect: { tab in
                            appState.switchTab(tab)
                        },
                        swipeClearController: unreadSwipeController,
                        onClearUnread: handleSwipeClearUnread
                    )
                    .transition(.opacity)
                }
            }
            .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: showBottomTabBar)
            .ignoresSafeArea(.container, edges: showBottomTabBar ? .bottom : [])
            .onChange(of: appState.selectedTab, initial: true) { _, tab in
                mountedTabs.insert(tab)
                closeDockSearch()
            }
            .onChange(of: dockSearchAvailable) { _, allowed in
                if !allowed {
                    closeDockSearch()
                }
            }
            .overlay(alignment: .top) {
                VStack(spacing: 6) {
                    if appState.isUsingCloudGateway, !sidebarOpen {
                        CloudStatusBanner(
                            status: CloudRuntimeStatus.shared,
                            onRedeemInvite: { code in try await appState.redeemCloudInvite(code: code) },
                            onJoinWaitlist: { try await appState.joinCloudWaitlist() },
                            onRefreshAccess: { _ = await appState.refreshCloudBootstrap() }
                        )
                    }
                    if let readyJob = appState.spaceBuildTracker.completedBannerJob {
                        HStack(spacing: 10) {
                            Text(readyJob.previewMeta.icon ?? "✨")
                                .font(.body)
                                .frame(width: 34, height: 34)
                                .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            VStack(alignment: .leading, spacing: 2) {
                                Text(readyJob.stage == .permissionRequired
                                    ? "「\(readyJob.previewMeta.name)」待确认权限"
                                    : "「\(readyJob.previewMeta.name)」已做好")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(mobileTheme.foreground)
                                    .lineLimit(1)
                                Text(readyJob.stage == .permissionRequired
                                    ? "点此确认权限后立即使用"
                                    : ((readyJob.seedRecordCount ?? 0) > 0 ? "含 \(readyJob.seedRecordCount ?? 0) 条示例记录，点此体验" : "点击立即打开你的专属应用"))
                                    .font(.caption)
                                    .foregroundStyle(mobileTheme.secondary)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 4)
                            Button(readyJob.stage == .permissionRequired ? "去确认" : "立即打开") {
                                appState.spaceBuildTracker.dismissCompletedBanner()
                                appState.spaceBuildTracker.clearRecentlyReady(appID: readyJob.appId)
                                Task {
                                    await appState.refreshSpaces()
                                    if readyJob.stage == .permissionRequired {
                                        appState.openSidebarDestination(.spacesHub)
                                    } else {
                                        appState.openSpace(extensionID: readyJob.extensionId)
                                    }
                                }
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .padding(.horizontal, 12)
                            .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                            .background(mobileTheme.action, in: Capsule())
                            .buttonStyle(.plain)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                        .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                        .padding(.top, 8)
                        .transition(.move(edge: .top).combined(with: .opacity))
                    }
                }
            }
            .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { inset in
                guard !keyboardVisible, !composerFocused, inset < 100, abs(inset - bottomSafeAreaInset) > 0.5 else { return }
                bottomSafeAreaInset = inset
            }
            .onChange(of: showBottomTabBar) { _, visible in
                if !visible {
                    unreadSwipeController.cancel()
                }
            }
            .onChange(of: sidebarOpen) { _, open in
                if open {
                    unreadSwipeController.cancel()
                    closeDockSearch()
                }
            }
            .modifier(ChatSidebarPresentation(isOpen: sidebarPresented && !linkedProjectChat, canOpenBySwipe: canDragSidebar,
                                              isMenuOpen: sidebarMenuConversationID != nil || sidebarDisplayOptionsOpen,
                                              onSetOpen: setSidebar) { sidebar })
            .background(mobileTheme.canvas.ignoresSafeArea())
            .coordinateSpace(name: UnreadSwipeClearGeometry.coordinateSpaceName)
            .overlay {
                UnreadSwipeClearOverlay(
                    controller: unreadSwipeController,
                    assistantName: assistantAgent.record(using: appState.gatewayConfiguration)?.displayName,
                    bottomInset: showBottomTabBar
                        ? FloatingTabBar.pillHeight
                        + (showsRootChatComplianceNotice ? ChatComplianceNotice.dockFooterHeight : 0)
                        + activeTabBarBottomPadding + 14
                        : 24
                )
            }
        )
    }

    private var isZhLocale: Bool {
        let resolvedLocale = (AppLanguage(rawValue: language) ?? .system).locale
        return resolvedLocale.language.languageCode?.identifier == "zh"
    }

    private func handleSwipeClearUnread(_ tab: MobileTab) {
        let configuration = appState.gatewayConfiguration
        let isZh = isZhLocale
        guard configuration.isUsableForNetwork else {
            let message = isZh ? "网络异常，未读清除失败" : "Network error, failed to clear unread"
            unreadSwipeController.showToast(message, isError: true)
            return
        }
        let startScope = ComposerDraftStore.accountScope(configuration)
        switch tab {
        case .conversations:
            let clearedCount = unreadState.conversationsTotal(using: configuration)
            guard clearedCount > 0 else { return }
            Task {
                let succeeded = await unreadState.markAllOrdinaryRead(using: configuration)
                guard ComposerDraftStore.accountScope(appState.gatewayConfiguration) == startScope else { return }
                if succeeded {
                    let message = isZh ? "已清除 \(clearedCount) 条对话未读" : "Cleared \(clearedCount) unread chats"
                    unreadSwipeController.showToast(message)
                } else {
                    let message = isZh ? "网络异常，未读清除失败" : "Network error, failed to clear unread"
                    unreadSwipeController.showToast(message, isError: true)
                }
            }
        case .ada:
            let clearedCount = unreadState.assistantItem(using: configuration)?.unreadCount ?? 0
            guard clearedCount > 0 else { return }
            let trimmedName = (assistantAgent.record(using: configuration)?.displayName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let assistantName = trimmedName.isEmpty ? "Ada" : trimmedName
            Task {
                let succeeded = await unreadState.markAssistantAllRead(using: configuration)
                guard ComposerDraftStore.accountScope(appState.gatewayConfiguration) == startScope else { return }
                if succeeded {
                    let message = isZh ? "已清除 \(assistantName) 未读" : "Cleared \(assistantName) unread"
                    unreadSwipeController.showToast(message)
                } else {
                    let message = isZh ? "网络异常，未读清除失败" : "Network error, failed to clear unread"
                    unreadSwipeController.showToast(message, isError: true)
                }
            }
        default:
            break
        }
    }

    private var homeShell: AnyView {
        AnyView(
            homeShellTabs
                .task(id: unreadRealtimeKey) {
                    guard scenePhase == .active else { return }
                    let configuration = appState.gatewayConfiguration
                    guard configuration.isUsableForNetwork else { return }
                    await appState.refreshSpaces()
                    await unreadState.refreshSummary(
                        using: configuration,
                        viewedAssistant: assistantUnreadLoad.viewed,
                        viewedSession: activeSessionReadTarget
                    )
                    let client = GatewayClient(configuration: configuration)
                    while !Task.isCancelled {
                        do {
                            for try await event in client.streamSessionUnreadUpdates() {
                                guard !Task.isCancelled, configuration == appState.gatewayConfiguration else { return }
                                if event.name == "realtime.subscribed" {
                                    await unreadState.refreshSummary(
                                        using: configuration,
                                        viewedAssistant: assistantUnreadLoad.viewed,
                                        viewedSession: activeSessionReadTarget
                                    )
                                    continue
                                }
                                unreadState.applyRealtimeEvent(
                                    event,
                                    using: configuration,
                                    assistantConversationID: assistantAgent.record(using: configuration)?.conversationId
                                )
                                await unreadState.acknowledgeIfViewed(
                                    using: configuration,
                                    viewedAssistant: assistantUnreadLoad.viewed,
                                    viewedSession: activeSessionReadTarget
                                )
                            }
                        } catch is CancellationError {
                            return
                        } catch {
                            // Fallback refresh while socket reconnects.
                        }
                        do { try await Task.sleep(for: .seconds(30)) } catch { return }
                        await unreadState.refreshSummary(
                            using: configuration,
                            viewedAssistant: assistantUnreadLoad.viewed,
                            viewedSession: activeSessionReadTarget
                        )
                    }
                }
                .task(id: assistantUnreadLoad) {
                    let load = assistantUnreadLoad
                    guard load.foreground, load.configuration.isUsableForNetwork else { return }
                    await unreadState.acknowledgeIfViewed(
                        using: load.configuration,
                        viewedAssistant: load.viewed,
                        viewedSession: activeSessionReadTarget
                    )
                }
                .task(id: sessionReadAckKey) {
                    guard scenePhase == .active, let viewed = activeSessionReadTarget,
                          appState.gatewayConfiguration.isUsableForNetwork else { return }
                    await unreadState.acknowledgeIfViewed(
                        using: appState.gatewayConfiguration,
                        viewedAssistant: assistantUnreadLoad.viewed,
                        viewedSession: viewed
                    )
                }
                .task(id: appState.gatewayConfiguration) {
                    let configuration = appState.gatewayConfiguration
                    let scope = ComposerDraftStore.accountScope(configuration)
                    sidebarStore.configure(scope: scope)
                    connectSummaryStore.configure(scope: scope)
                    if sidebarRecents.isEmpty, let cached = await RecentConversationsStore.shared.read(scope: scope),
                       !Task.isCancelled, configuration == appState.gatewayConfiguration, sidebarRecents.isEmpty
                    {
                        sidebarRecents = cached
                    }
                    guard configuration.isUsableForNetwork else { return }
                    let resolvedLocale = (AppLanguage(rawValue: language) ?? .system).locale
                    async let agents: Void = loadDefaultAgent(using: configuration)
                    async let prewarm: Void = refreshSidebarModeData(using: configuration, allowBackground: true)
                    async let connectPrewarm: Void = connectSummaryStore.refresh(using: configuration, locale: resolvedLocale)
                    _ = await (agents, prewarm, connectPrewarm)
                }
                .task(id: HomeChatLoad(configuration: appState.gatewayConfiguration,
                                       needsSelection: appState.assistantConversation == nil, retry: homeRetry))
                {
                    let configuration = appState.gatewayConfiguration
                    guard configuration.isUsableForNetwork else { return }
                    await assistantAgent.refresh(using: configuration)
                    guard !Task.isCancelled, configuration == appState.gatewayConfiguration else { return }
                    if let record = assistantAgent.record(using: configuration), record.isReady {
                        appState.syncAssistant(record)
                        return
                    }
                    guard assistantAgent.errorMessage == nil else { return }
                    await openAssistant(navigateToAda: false)
                }
                .task(id: sidebarPresented) {
                    guard sidebarPresented else { return }
                    // Keep list updates off the gesture and its settling animation.
                    if !reduceMotion {
                        do { try await Task.sleep(for: .seconds(MobileMotion.standardDuration)) } catch { return }
                    }
                    guard !Task.isCancelled else { return }
                    let configuration = appState.gatewayConfiguration
                    let scope = ComposerDraftStore.accountScope(configuration)
                    sidebarStore.configure(scope: scope)
                    connectSummaryStore.configure(scope: scope)
                    guard configuration.isUsableForNetwork else { return }
                    let resolvedLocale = (AppLanguage(rawValue: language) ?? .system).locale
                    async let agents: Void = loadDefaultAgent(using: configuration)
                    async let connectRefresh: Void = connectSummaryStore.refresh(using: configuration, locale: resolvedLocale)
                    await refreshSidebarModeData(using: configuration)
                    _ = await (agents, connectRefresh)
                }
                .onChange(of: unreadState.latestTitlePatch) { _, patch in
                    guard let patch else { return }
                    applySidebarTitlePatch(id: patch.id, name: patch.name)
                }
                .onChange(of: unreadState.listRevision) { _, _ in
                    scheduleSidebarRefresh(immediate: false)
                }
                .onChange(of: appState.sessionPromotionRevision) { _, _ in
                    scheduleSidebarRefresh(immediate: true)
                }
                .onChange(of: ComposerDraftStore.accountScope(appState.gatewayConfiguration)) {
                    closeDockSearch()
                    sidebarRefreshTask?.cancel()
                    sidebarRefreshTask = nil
                    sidebarMenuConversationID = nil
                    sidebarDisplayOptionsOpen = false
                    connectAppsPresented = false
                    pendingConnectAppsAfterLinkDismiss = false
                    setSidebar(false)
                    let nextScope = ComposerDraftStore.accountScope(appState.gatewayConfiguration)
                    sidebarStore.configure(scope: nextScope)
                    connectSummaryStore.configure(scope: nextScope)
                    sidebarRecents = []
                    sidebarRenameTarget = nil
                    sidebarDeleteTarget = nil
                    sidebarShareTarget = nil
                    sidebarMutatingIDs = []
                    sidebarHiddenConversationIDs = []
                    sidebarNextOffset = nil
                    sidebarNextCursor = nil
                    sidebarRequest = nil
                    sidebarLoadingMore = false
                    sidebarHistoryError = false
                    mountedTabs.removeAll()
                    assistantWorking = false
                    assistantReadTarget = nil
                    sessionReadTarget = nil
                    unreadSwipeController.cancel(dismissToast: true)
                    unreadState.reset(for: appState.gatewayConfiguration)
                    defaultAgentID = "main"
                    availableAgentIDs = []
                    startingNewConversationTask?.cancel()
                    startingNewConversationTask = nil
                }
        )
    }

    private func tabStack(for tab: MobileTab, @ViewBuilder root: () -> some View) -> AnyView {
        let isSelected = appState.selectedTab == tab
        return AnyView(
            NavigationStack(path: appState.pathBinding(for: tab)) {
                root()
                    .accessibilityHidden(!isSelected)
                    .navigationDestination(for: HomeDestination.self) { route in
                        destination(route, in: tab)
                            .accessibilityHidden(!isSelected)
                    }
            }
            .opacity(isSelected ? 1 : 0)
            .allowsHitTesting(isSelected)
            .accessibilityHidden(!isSelected)
            .zIndex(isSelected ? 1 : 0)
            .animation(nil, value: isSelected)
        )
    }

    @ViewBuilder private var adaRootContainer: some View {
        if #available(iOS 18, *) {
            adaRootScreen
                .toolbar(.hidden, for: .navigationBar)
                .containerBackground(mobileTheme.canvas, for: .navigation)
        } else {
            adaRootScreen
                .toolbar(.hidden, for: .navigationBar)
        }
    }

    private var adaRootScreen: some View {
        let configuration = appState.gatewayConfiguration
        let isAdaRootActive = appState.isShowingAdaRoot
        return AssistantView(
            configuration: configuration,
            isActive: isAdaRootActive,
            realtimeVoiceCall: realtimeVoiceCall,
            conversation: appState.assistantConversation,
            assistantRecord: assistantAgent.record(using: configuration),
            onStartConversation: { appState.startConversation(agentId: $0) },
            onStartScopedConversation: appState.startScopedConversation,
            onConversationUpdated: appState.updateAssistantConversation,
            onOpenConversation: { target in
                appState.openOrdinaryConversation(target)
                appState.sessionPromotionRevision += 1
            },
            onOpenSettings: { settingsPresented = true },
            onInputFocusChanged: { focused in
                updateChatComposerFocus(focused, root: true, active: isAdaRootActive)
            },
            rootChat: true,
            bottomComposerSpacing: rootComposerBottomSpacing,
            showsComplianceNotice: !rootChatReservesTabBar,
            scrollToLatestToken: appState.retapRevision(for: .ada),
            onRunningStateChanged: { assistantWorking = $0 },
            onOpenSidebar: isAdaRootActive ? { setSidebar(true) } : nil,
            onOpenTasks: { appState.push(.tasks, in: .ada) },
            onOpenAssistantOverview: { appState.push(.assistantOverview(allowsConversationSharing: $0), in: .ada) },
            onOpenAssistantTask: { appState.openTaskChat(taskID: $0, in: .ada) },
            onConversationUnavailable: { _ in },
            onAssistantReadTargetChanged: { assistantReadTarget = $0 },
            assistantUnread: assistantUnreadLoad.viewed == nil ? nil : unreadState.assistantItem(using: configuration)?.asAssistantUnreadSnapshot,
            sidebarOpen: sidebarOpen,
            homeChatError: assistantAgent.errorMessage,
            onRetryHomeChat: { homeRetry += 1 },
            onActionPanelVisibilityChanged: { shown in
                if isAdaRootActive || !shown {
                    actionPanelVisible = shown
                }
            },
            externalIntake: appState.externalIntake,
            onExternalIntakeFinished: appState.externalIntakeFinished,
            pendingDraftHandoff: appState.assistantDraftHandoff,
            onConsumeDraftHandoff: appState.consumeAssistantDraftHandoff(id:)
        ) { composer in composer }
    }

    private var dockSearchBar: AnyView {
        AnyView(
            HStack(spacing: 8) {
                if dockSearchOpen {
                    DockSearchInput(title: dockSearchTitle, query: $dockSearchQuery)
                        .frame(height: MobileDockLayout.controlHeight)
                        .padding(.horizontal, 14)
                        .mobileDockControlSurface(mobileTheme)
                    MobileHeaderIconButton("关闭搜索", systemImage: "xmark", size: MobileDockLayout.controlHeight, action: closeDockSearch)
                        .accessibilityIdentifier("dock-search-close")
                } else {
                    Button { dockSearchOpen = true } label: {
                        ZStack(alignment: .leading) {
                            Text(dockSearchTitle)
                                .foregroundStyle(mobileTheme.secondary)
                                .lineLimit(1)
                                .padding(.horizontal, 44)
                                .frame(maxWidth: .infinity)
                            Image(systemName: "magnifyingglass")
                                .font(.system(size: 19, weight: .medium))
                                .foregroundStyle(mobileTheme.foreground)
                                .padding(.leading, 14)
                                .accessibilityHidden(true)
                        }
                        .frame(height: MobileDockLayout.controlHeight)
                        .mobileDockControlSurface(mobileTheme)
                        .contentShape(MobileDockLayout.controlShape(mobileTheme))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("dock-search-open")
                }
            }
            .padding(.horizontal, MobileDockLayout.horizontalPadding)
            .padding(.top, MobileDockLayout.topPadding)
            .padding(.bottom, dockSearchOpen ? MobileDockLayout.keyboardSpacing : MobileDockLayout.searchTabPadding)
        )
    }

    private enum MoreGroup: Hashable {
        case workspace
        case capabilities
        case account
    }

    private enum MoreEntry: String, CaseIterable {
        case workshop = "more-spaces"
        case tasks = "more-tasks"
        case projects = "more-projects"
        case automations = "more-automations"
        case notes = "more-notes"
        case library = "more-library"
        case skills = "more-capability-skills"
        case connections = "more-capability-connections"
        case devices = "more-capability-devices"
        case agents = "more-capability-agents"
        case channels = "more-capability-channels"
        case about = "more-about-you"
        case share = "more-share-center"

        var capabilityCategory: CapabilityCategory? {
            switch self {
            case .skills: .skills
            case .connections: .connections
            case .devices: .devices
            case .agents: .agents
            case .channels: .channels
            default: nil
            }
        }

        var searchTitle: LocalizedStringResource {
            if let category = capabilityCategory {
                return category.title
            }
            switch self {
            case .workshop: return "应用工坊"
            case .tasks: return "任务"
            case .projects: return "项目"
            case .automations: return "自动化"
            case .notes: return "笔记"
            case .library: return "资料库"
            case .about: return "关于我"
            case .share: return "分享中心"
            default: return ""
            }
        }

        var group: MoreGroup {
            switch self {
            case .workshop, .tasks, .projects, .automations, .notes, .library: .workspace
            case .skills, .connections, .devices, .agents, .channels: .capabilities
            case .about, .share: .account
            }
        }
    }

    private struct MoreDrag {
        let entry: MoreEntry
        let translation: CGSize
    }

    private let moreSortCoordinateSpace = "more-card-sort"

    private var savedMoreEntries: [MoreEntry] {
        let saved = storedMoreOrder.split(separator: ",").compactMap { MoreEntry(rawValue: String($0)) }
        var seen: Set<MoreEntry> = []
        return (saved + MoreEntry.allCases).filter { seen.insert($0).inserted }
    }

    private var moreEntries: [MoreEntry] {
        moreDraftOrder ?? savedMoreEntries
    }

    private func moreVisibleEntries(group: MoreGroup, query: String = "") -> [MoreEntry] {
        moreEntries.filter {
            $0.group == group && moreMatches($0.searchTitle, query: query)
        }
    }

    private func moreMatches(_ title: LocalizedStringResource, query: String) -> Bool {
        guard !query.isEmpty else { return true }
        var localized = title
        localized.locale = (AppLanguage(rawValue: language) ?? .system).locale
        return String(localized: localized).localizedCaseInsensitiveContains(query)
    }

    private func moveMoreCard(_ source: MoreEntry, to target: MoreEntry) {
        guard var draft = moreDraftOrder, source != target, source.group == target.group,
              let from = draft.firstIndex(of: source), let destination = draft.firstIndex(of: target) else { return }
        draft.remove(at: from)
        draft.insert(source, at: destination)
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.19)) {
            moreDraftOrder = draft
            clearMoreDrag()
        }
    }

    private func clearMoreDrag() {
        moreDrag = nil
        moreDropTarget = nil
    }

    private func finishMoreEditing(save: Bool) {
        if save, let draft = moreDraftOrder {
            storedMoreOrder = draft.map(\.rawValue).joined(separator: ",")
        }
        clearMoreDrag()
        moreFrames.removeAll()
        moreDraftOrder = nil
        moreEditingPage = nil
    }

    private func moreTarget(at point: CGPoint, source: MoreEntry) -> MoreEntry? {
        moreVisibleEntries(group: source.group).first { $0 != source && moreFrames[$0]?.contains(point) == true }
    }

    @ViewBuilder
    private func moreBrowseSearchDock(showsSidebar: Bool, editing: Bool) -> some View {
        if !showsSidebar, !editing {
            PageBottomSearchBar(
                "搜索功能",
                expanded: $moreBrowseSearchOpen,
                query: $moreBrowseSearchQuery,
                openID: "more-browse-search-open",
                inputID: "more-browse-search-input",
                clearID: "more-browse-search-clear",
                closeID: "more-browse-search-close"
            )
        }
    }

    private func morePage(in tab: MobileTab, showsSidebar: Bool = false) -> AnyView {
        let page = showsSidebar ? "root" : tab.accessibilityID
        let moreEditing = moreEditingPage == page
        let query = (showsSidebar ? dockSearchQuery : moreBrowseSearchQuery).trimmingCharacters(in: .whitespacesAndNewlines)
        let dockClearance = showsSidebar && !moreEditing ? MobileDockLayout.searchHeight + rootTabBarClearance : 0
        let browseSearchActive = !showsSidebar && !moreEditing && (moreBrowseSearchOpen || !query.isEmpty)
        return AnyView(
            ScrollView {
                moreSections(in: tab, page: page, query: query)
                    .frame(maxWidth: 560)
                    .padding(.horizontal, 16).padding(.vertical, 12).padding(.bottom, dockClearance)
                    .frame(maxWidth: .infinity).contentShape(Rectangle())
            }
            .coordinateSpace(name: moreSortCoordinateSpace)
            .blur(radius: moreMenu?.page == page ? 2.5 : 0)
            .accessibilityIdentifier("more-list")
            .accessibilityHidden(moreMenu?.page == page)
            .overlayPreferenceValue(MoreCardMenuAnchor.self) { moreMenuOverlay(anchor: $0, page: page) }
            .alert("无法更新底栏", isPresented: $morePinFailed) { Button("好", role: .cancel) {} }
            .background(mobileTheme.canvas)
            .safeAreaInset(edge: .bottom, spacing: 0) { moreBrowseSearchDock(showsSidebar: showsSidebar, editing: moreEditing) }
            .mobilePageTitle(moreEditing ? Text("重新排序") : Text("更多"))
            .mobileSearchBack(browseSearchActive) {
                moreBrowseSearchOpen = false
                moreBrowseSearchQuery = ""
            }
            .navigationBarBackButtonHidden(moreEditing || browseSearchActive)
            .onDisappear {
                cancelMoreEditing(on: page)
                if !showsSidebar {
                    moreBrowseSearchOpen = false
                    moreBrowseSearchQuery = ""
                }
            }
            .onChange(of: appState.selectedTab) { _, _ in
                cancelMoreEditing(on: page)
                if moreMenu?.page == page {
                    dismissMoreCardMenu()
                }
            }
            .onChange(of: dockSearchOpen || moreBrowseSearchOpen) { _, open in
                if open, moreMenu?.page == page {
                    dismissMoreCardMenu()
                }
            }
            .toolbar { moreToolbar(in: tab, editing: moreEditing, showsSidebar: showsSidebar) }
        )
    }

    private func cancelMoreEditing(on page: String) {
        if moreEditingPage == page {
            finishMoreEditing(save: false)
        }
    }

    private func moreSections(in tab: MobileTab, page: String, query: String) -> AnyView {
        let moreEditing = moreEditingPage == page
        let workspace = moreVisibleEntries(group: .workspace, query: query)
        let capabilities = moreVisibleEntries(group: .capabilities, query: query)
        let profile = moreVisibleEntries(group: .account, query: query)
        let columns = Array(repeating: GridItem(.flexible(), spacing: 12),
                            count: dynamicTypeSize.isAccessibilitySize ? 1 : 2)
        return AnyView(
            VStack(alignment: .leading, spacing: 16) {
                if !workspace.isEmpty {
                    moreGroupSection(title: "工作区", entries: workspace, columns: columns, in: tab, page: page)
                }
                if !capabilities.isEmpty {
                    moreGroupSection(title: "能力与扩展", entries: capabilities, columns: columns, in: tab, page: page)
                }
                if !profile.isEmpty {
                    moreGroupSection(title: "我的", entries: profile, columns: columns, in: tab, page: page)
                }
                if !query.isEmpty, workspace.isEmpty, capabilities.isEmpty, profile.isEmpty {
                    ContentUnavailableView("没有匹配的结果", systemImage: "magnifyingglass")
                }
                if !moreEditing, query.isEmpty {
                    Text("长按可固定的卡片，将其置顶到标签栏")
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, 12)
                        .padding(.top, 8)
                        .accessibilityIdentifier("more-pin-hint")
                }
            }
        )
    }

    private func moreGroupSection(
        title: LocalizedStringKey, entries: [MoreEntry], columns: [GridItem], in tab: MobileTab, page: String
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityAddTraits(.isHeader)
                .padding(.leading, 4)
            LazyVGrid(columns: columns, spacing: 12) {
                ForEach(entries, id: \.self) { entry in
                    moreEntry(entry, in: tab, page: page)
                }
            }
        }
    }

    private func moreMenuOverlay(anchor: Anchor<CGRect>?, page: String) -> AnyView {
        AnyView(
            GeometryReader { proxy in
                if let menu = moreMenu, menu.page == page, let anchor {
                    let card = proxy[anchor]
                    MobileFloatingMenuScrim(edges: .all) {
                        dismissMoreCardMenu()
                    }

                    MoreCardMenuLayout(card: card) {
                        ViewThatFits(in: .vertical) {
                            moreCardMenu(page: page, pinTab: menu.pinTab)
                            ScrollView { moreCardMenu(page: page, pinTab: menu.pinTab) }
                        }
                        .mobileFloatingMenuSurface()
                        .accessibilityAddTraits(.isModal)
                        .accessibilityAction(.escape) { dismissMoreCardMenu() }
                    }
                    .transition(reduceMotion ? .identity : .opacity.combined(with: .scale(scale: 0.96, anchor: UnitPoint(
                        x: card.midX / max(1, proxy.size.width), y: card.midY / max(1, proxy.size.height)
                    ))))
                }
            }
            .allowsHitTesting(moreMenu?.page == page)
        )
    }

    @ToolbarContentBuilder
    private func moreToolbar(in tab: MobileTab, editing: Bool, showsSidebar: Bool) -> some ToolbarContent {
        if editing {
            ToolbarItem(placement: .topBarLeading) {
                MobileHeaderIconButton("取消", systemImage: "xmark", size: 44) { finishMoreEditing(save: false) }
                    .accessibilityIdentifier("more-reorder-cancel")
            }
            .mobileTransparentToolbarItem()
            ToolbarItem(placement: .topBarTrailing) {
                MobileHeaderIconButton("完成", systemImage: "checkmark", size: 44) { finishMoreEditing(save: true) }
                    .accessibilityIdentifier("more-reorder-done")
            }
            .mobileTransparentToolbarItem()
        } else {
            if showsSidebar {
                ToolbarItem(placement: .topBarLeading) {
                    MobileHeaderIconButton("侧栏", systemImage: "line.3.horizontal", size: 44) { setSidebar(true) }
                        .accessibilityIdentifier("more-sidebar")
                }
                .mobileTransparentToolbarItem()
            }
            ToolbarItem(placement: .topBarTrailing) {
                MobileHeaderIconButton("设置", systemImage: "gearshape", size: 44) { appState.push(.settings, in: tab) }
                    .accessibilityIdentifier("more-settings")
            }
            .mobileTransparentToolbarItem()
        }
    }

    @ViewBuilder
    private func moreEntry(_ entry: MoreEntry, in tab: MobileTab, page: String) -> some View {
        let purple = colorScheme == .dark ? Color(red: 0.80, green: 0.71, blue: 1) : Color(red: 0.36, green: 0.25, blue: 0.64)
        let purpleFill = colorScheme == .dark ? Color(red: 0.17, green: 0.14, blue: 0.25) : Color(red: 0.95, green: 0.92, blue: 1)
        let placement = (entry: entry, page: page)
        if let category = entry.capabilityCategory {
            moreCapabilityEntry(category, placement: placement, in: tab)
        } else {
            switch entry {
            case .workshop:
                moreCard("应用工坊", icon: "MoreWorkshop", placement: placement, colors: (mobileTheme.action, mobileTheme.accentSoft)) {
                    appState.push(.spacesHub, in: tab)
                }
            case .tasks:
                moreCard("任务", icon: "ChatDockProgress", placement: placement, colors: (mobileTheme.action, mobileTheme.accentSoft)) {
                    appState.push(.tasks, in: tab)
                }
            case .projects:
                moreCard("项目", icon: "MoreProjects", placement: placement, colors: (mobileTheme.warningForeground, mobileTheme.warningFill)) {
                    appState.push(.projects, in: tab)
                }
            case .automations:
                moreCard("自动化", icon: "MoreAutomations", placement: placement, colors: (purple, purpleFill), pinTab: .automations) {
                    appState.push(.automations, in: tab)
                }
            case .notes:
                moreCard("笔记", icon: "MoreNotes", placement: placement, colors: (mobileTheme.success, mobileTheme.successSoft), pinTab: .notes) {
                    appState.push(.notes, in: tab)
                }
            case .library:
                moreCard("资料库", icon: "MoreLibrary", placement: placement, colors: (mobileTheme.secondary, mobileTheme.input), pinTab: .library) {
                    appState.push(.library, in: tab)
                }
            case .about, .share:
                moreProfileEntry(entry, in: tab, page: page)
            default:
                EmptyView()
            }
        }
    }

    @ViewBuilder
    private func moreCapabilityEntry(
        _ category: CapabilityCategory, placement: (entry: MoreEntry, page: String), in tab: MobileTab
    ) -> some View {
        let purple = colorScheme == .dark ? Color(red: 0.80, green: 0.71, blue: 1) : Color(red: 0.36, green: 0.25, blue: 0.64)
        let purpleFill = colorScheme == .dark ? Color(red: 0.17, green: 0.14, blue: 0.25) : Color(red: 0.95, green: 0.92, blue: 1)
        let presentation: (icon: String, colors: (Color, Color)) = switch category {
        case .skills: ("MoreSkills", (mobileTheme.warningForeground, mobileTheme.warningFill))
        case .connections: ("MoreConnections", (mobileTheme.success, mobileTheme.successSoft))
        case .devices: ("MoreDevices", (mobileTheme.secondary, mobileTheme.input))
        case .agents: ("MoreAgents", (purple, purpleFill))
        case .channels: ("MoreChannels", (mobileTheme.success, mobileTheme.successSoft))
        }
        moreCard(LocalizedStringKey(category.titleKey), icon: presentation.icon, placement: placement, colors: presentation.colors) {
            appState.push(.capabilities(initialCategory: category.rawValue), in: tab)
        }
    }

    @ViewBuilder
    private func moreProfileEntry(_ entry: MoreEntry, in tab: MobileTab, page: String) -> some View {
        let placement = (entry: entry, page: page)
        switch entry {
        case .about:
            moreCard("关于我", icon: "MoreProfile", placement: placement, colors: (mobileTheme.action, mobileTheme.accentSoft)) {
                appState.push(.aboutYou, in: tab)
            }
        case .share:
            moreCard("分享中心", icon: "MoreShare", placement: placement, colors: (mobileTheme.success, mobileTheme.successSoft)) {
                appState.push(.shareCenter, in: tab)
            }
        default:
            EmptyView()
        }
    }

    private func moreCard(_ title: LocalizedStringKey, icon: String, placement: (entry: MoreEntry, page: String), colors: (tint: Color, fill: Color),
                          pinTab: ReplaceableMobileTab? = nil,
                          action: @escaping () -> Void) -> some View
    {
        let (entry, page) = placement
        let moreEditing = moreEditingPage == page
        let menu = MoreCardMenuSelection(page: page, id: entry.rawValue, pinTab: pinTab)
        let shape = RoundedRectangle(cornerRadius: mobileTheme.corner(20))
        let face = moreCardFace(title, icon: icon, colors: colors)
            .padding(14)
            .frame(maxWidth: .infinity, minHeight: 108, alignment: .topLeading)
            .background(moreDropTarget == entry ? mobileTheme.accentSoft : mobileTheme.panel, in: shape)
            .contentShape(shape)

        return Group {
            if moreEditing {
                moreDraggableCard(face, title: title, entry: entry)
            } else {
                Button(action: action) { face }
                    .buttonStyle(.plain)
                    .highPriorityGesture(LongPressGesture(minimumDuration: 0.3).onEnded { _ in
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) { moreMenu = menu }
                    })
                    .accessibilityAction(named: Text("更多操作")) {
                        MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) { moreMenu = menu }
                    }
                    .anchorPreference(key: MoreCardMenuAnchor.self, value: .bounds) {
                        moreMenu == menu ? $0 : nil
                    }
                    .onDisappear {
                        if moreMenu == menu {
                            moreMenu = nil
                        }
                    }
            }
        }
        .accessibilityIdentifier(entry.rawValue)
        .zIndex(moreDrag?.entry == entry ? 2 : 0)
    }

    private func moreCardFace(
        _ title: LocalizedStringKey, icon: String, colors: (tint: Color, fill: Color)
    ) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top) {
                Image(icon)
                    .renderingMode(.template)
                    .resizable()
                    .frame(width: 24, height: 24)
                    .foregroundStyle(colors.tint)
                    .frame(width: 40, height: 40)
                    .background(colors.fill, in: .rect(cornerRadius: mobileTheme.corner(12)))
                    .accessibilityHidden(true)
                Spacer(minLength: 0)
            }
            Text(title)
                .font(.callout.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
        }
    }

    private func dismissMoreCardMenu(then action: (() -> Void)? = nil) {
        guard moreMenu != nil else { return }
        withAnimation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion)) {
            moreMenu = nil
        } completion: {
            action?()
        }
    }

    private func moreCardMenu(page: String, pinTab: ReplaceableMobileTab?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let pinTab {
                let targets = BottomTabLayoutEditor.shortcutReplacementTargets(
                    visibleTabs: appState.visibleBottomTabs, incoming: pinTab
                )
                if !targets.isEmpty {
                    Text("固定到底栏")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(.top, 6)
                    ForEach(targets, id: \.self) { target in
                        Button {
                            dismissMoreCardMenu { replaceMoreShortcut(pinTab, target: target) }
                        } label: {
                            let (title, icon) = moreShortcutPresentation(target)
                            Label(title, systemImage: icon)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("more-pin-replace-\(target.rawValue)")
                    }
                    Divider()
                }
            }
            Button {
                dismissMoreCardMenu {
                    closeDockSearch()
                    moreEditingPage = page
                    moreDraftOrder = savedMoreEntries
                }
            } label: {
                Label("重新排序", systemImage: "arrow.up.arrow.down")
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .accessibilityIdentifier("more-reorder-menu")
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 16)
        .padding(.vertical, 6)
    }

    private func moreDraggableCard(_ face: some View, title: LocalizedStringKey, entry: MoreEntry) -> AnyView {
        let dragging = moreDrag?.entry == entry
        let travel = dragging ? moreDrag?.translation ?? .zero : .zero
        let direction = (MoreEntry.allCases.firstIndex(of: entry) ?? 0).isMultiple(of: 2) ? 1.1 : -1.1
        let group = moreVisibleEntries(group: entry.group)
        return AnyView(
            Group {
                if reduceMotion {
                    face
                } else {
                    face.phaseAnimator([false, true]) { content, phase in
                        content.rotationEffect(.degrees(dragging ? 0 : (phase ? direction : -direction)))
                    } animation: { _ in .easeInOut(duration: 0.205) }
                }
            }
            .scaleEffect(dragging ? 1.035 : 1)
            .offset(travel)
            .onGeometryChange(for: CGRect.self) { proxy in
                proxy.frame(in: .named(moreSortCoordinateSpace))
            } action: { frame in
                moreFrames[entry] = frame
            }
            .onDisappear { moreFrames.removeValue(forKey: entry) }
            .highPriorityGesture(
                DragGesture(minimumDistance: 4, coordinateSpace: .named(moreSortCoordinateSpace))
                    .onChanged { value in
                        moreDrag = MoreDrag(entry: entry, translation: value.translation)
                        moreDropTarget = moreTarget(at: value.location, source: entry)
                    }
                    .onEnded { value in
                        if let target = moreTarget(at: value.location, source: entry) {
                            moveMoreCard(entry, to: target)
                        }
                        clearMoreDrag()
                    }
            )
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(title))
            .accessibilityActions {
                if let position = group.firstIndex(of: entry) {
                    if position > 0 {
                        Button("向前移动") { moveMoreCard(entry, to: group[position - 1]) }
                    }
                    if position + 1 < group.count {
                        Button("向后移动") { moveMoreCard(entry, to: group[position + 1]) }
                    }
                }
            }
        )
    }

    private func moreShortcutPresentation(_ tab: ReplaceableMobileTab) -> (LocalizedStringKey, String) {
        switch tab {
        case .conversations: ("对话", "bubble.left")
        case .notes: ("笔记", "note.text")
        case .automations: ("自动化", "clock.arrow.2.circlepath")
        case .library: ("资料库", "archivebox")
        }
    }

    private func replaceMoreShortcut(_ incoming: ReplaceableMobileTab, target: ReplaceableMobileTab) {
        guard !morePinSaving,
              let layout = BottomTabLayoutEditor.replaceShortcut(
                  in: appState.spacesLayout, visibleTabs: appState.visibleBottomTabs, incoming: incoming, target: target
              ) else { return }
        morePinSaving = true
        Task {
            defer { morePinSaving = false }
            do {
                try await appState.applySpacesLayout(layout)
            } catch is CancellationError {
                return
            } catch {
                morePinFailed = true
            }
        }
    }

    private var rootTabBarClearance: CGFloat {
        max(
            0,
            FloatingTabBar.pillHeight + tabBarBottomPadding + MobileDockLayout.tabSpacing - bottomSafeAreaInset - MobileDockLayout.searchTabPadding
        )
    }

    private var notesRoot: some View {
        let notesHasTabBar = appState.path(for: .notes).isEmpty && !notesSearchOpen && !notesDetailOpen
        return NotesView(
            configuration: appState.gatewayConfiguration,
            onOpenConversation: appState.openConversation,
            onOpenSidebar: { setSidebar(true) },
            retapToken: appState.retapRevision(for: .notes),
            tabBarClearance: notesHasTabBar ? rootTabBarClearance : 0,
            searchDismissToken: tabSearchDismissToken,
            onSearchOpenChange: { notesSearchOpen = $0 },
            onDetailPresentedChange: { notesDetailOpen = $0 }
        )
    }

    private var automationsRoot: some View {
        // Keep tabBarClearance anchored while a pushed destination slides over the root list
        // so the floating search/+New dock does not snap downward mid-transition.
        let automationsHasTabBar = !automationsSearchOpen
        return AutomationsView(
            configuration: appState.gatewayConfiguration,
            onOpenConversation: appState.openConversation,
            onOpenSidebar: { setSidebar(true) },
            onOpenDetail: { id in appState.push(.automationDetail(id), in: .automations) },
            onOpenDetailSettings: { id in appState.push(.automationSettings(id), in: .automations) },
            retapToken: appState.retapRevision(for: .automations),
            refreshToken: automationsRefreshToken,
            tabBarClearance: automationsHasTabBar ? rootTabBarClearance : 0,
            searchDismissToken: tabSearchDismissToken,
            onSearchOpenChange: { automationsSearchOpen = $0 }
        )
    }

    private var libraryRoot: some View {
        let configuration = appState.gatewayConfiguration
        let libraryHasTabBar = appState.path(for: .library).isEmpty && !librarySearchOpen
        return SpaceLibraryView(
            configuration: configuration,
            onOpenSource: { source in
                if source.kind == "task", let taskID = source.taskId {
                    appState.openTaskChat(taskID: taskID, in: .library)
                } else if source.kind == "automation", let runID = source.automationRunId {
                    appState.push(.libraryAutomationRun(runID), in: .library)
                } else {
                    appState.openConversation(id: source.conversationId, title: source.label ?? "", agentId: defaultAgentID)
                }
            },
            onUseInChat: { attachment, origin in
                try await appState.startLibraryConversation(
                    configuration: configuration,
                    agentID: defaultAgentID,
                    attachment: attachment,
                    origin: origin
                )
            },
            onOpenSidebar: { setSidebar(true) },
            retapToken: appState.retapRevision(for: .library),
            tabBarClearance: libraryHasTabBar ? rootTabBarClearance : 0,
            searchDismissToken: tabSearchDismissToken,
            onSearchOpenChange: { librarySearchOpen = $0 }
        )
    }

    private var unreadRealtimeKey: String {
        "\(ComposerDraftStore.accountScope(appState.gatewayConfiguration))|\(appState.gatewayConfiguration.baseURL.absoluteString)|\(scenePhase == .active)"
    }

    private var activeSessionReadTarget: AssistantReadTarget? {
        let canRead = scenePhase == .active && !sidebarOpen && !settingsPresented &&
            messageLinks.destination == nil && (realtimeVoiceCall.phase == .idle || !realtimeVoiceCall.expanded) && !music.expanded
        return canRead ? sessionReadTarget : nil
    }

    private var sessionReadAckKey: String {
        guard let target = activeSessionReadTarget else { return "none" }
        return "\(ComposerDraftStore.accountScope(appState.gatewayConfiguration))|\(target.conversationID)|\(target.transcriptID)|\(target.lastSeq)"
    }

    private var assistantUnreadLoad: AssistantUnreadLoad {
        let canRead = appState.isShowingAdaRoot && !sidebarOpen && !settingsPresented &&
            messageLinks.destination == nil && (realtimeVoiceCall.phase == .idle || !realtimeVoiceCall.expanded) && !music.expanded &&
            assistantReadTarget?.conversationID == appState.assistantConversation?.id
        return AssistantUnreadLoad(configuration: appState.gatewayConfiguration, foreground: scenePhase == .active,
                                   sidebarOpen: sidebarOpen, viewed: canRead ? assistantReadTarget : nil)
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    private func destination(_ route: HomeDestination, in tab: MobileTab) -> AnyView {
        let configuration = appState.gatewayConfiguration
        switch route {
        case let .sessionChat(sessionRoute):
            return sessionChatScreen(route: sessionRoute, in: tab)
        case .moreBrowse:
            return morePage(in: tab)
        case .conversations, .conversationSearch:
            return AnyView(ConversationsView(
                configuration: configuration,
                onSelect: { conversation in
                    appState.openFromSearch(ConversationSelection(summary: conversation))
                },
                onStartNew: { startNew() },
                onStartWithAgent: { agentID in
                    startNew(explicitAgentID: agentID)
                },
                onStartProjectAgent: { project, agentID in
                    setSidebar(false)
                    appState.startScopedConversation(project: project, executionMode: "local_checkout", agentId: agentID)
                },
                assistantConversationID: assistantAgent.record(using: configuration)?.conversationId,
                onOpenSettings: { settingsPresented = true },
                startSearching: route == .conversationSearch,
                onOpenTaskChat: { taskID in
                    appState.openTaskChat(taskID: taskID, in: tab)
                },
                refreshToken: appState.sessionPromotionRevision + appState.listCacheRevision + unreadState.listRevision,
                unreadByConversation: unreadState.itemsByConversation(using: configuration),
                hasUnreadSummary: unreadState.hasSummary(using: configuration),
                totalUnreadCount: unreadState.conversationsTotal(using: configuration),
                onMarkRead: { conversation, item in
                    let transcriptID = item?.transcriptId ?? conversation.transcriptId ?? ""
                    let lastSeq = item?.lastSeq ?? conversation.lastSeq ?? 0
                    guard !transcriptID.isEmpty else { return }
                    Task {
                        await unreadState.markSessionRead(
                            using: configuration,
                            conversationID: conversation.key,
                            transcriptID: transcriptID,
                            lastSeq: lastSeq
                        )
                    }
                },
                onMarkAllRead: {
                    let isZh = isZhLocale
                    Task {
                        let succeeded = await unreadState.markAllOrdinaryRead(using: configuration)
                        if succeeded, !unreadSwipeClearHintShown {
                            unreadSwipeClearHintShown = true
                            let hint = isZh
                                ? "已全部标为已读 · 长按底部「对话」上滑也可快捷清除"
                                : "All marked read · Long-press Chats & swipe up next time"
                            unreadSwipeController.showToast(hint, duration: 3.4)
                        } else if !succeeded {
                            let message = isZh ? "网络异常，未读清除失败" : "Network error, failed to clear unread"
                            unreadSwipeController.showToast(message, isError: true)
                        }
                    }
                },
                onDelete: handleConversationDeleted
            ))
        case .tasks:
            return AnyView(TasksView(
                configuration: configuration,
                isActive: appState.selectedTab == tab && appState.path(for: tab).last == .tasks,
                onNavigate: { appState.push($0, in: tab) }
            ))
        case .projects:
            return AnyView(ProjectsView(
                configuration: configuration,
                onOpenConversation: appState.openConversation,
                isActive: appState.selectedTab == tab && appState.path(for: tab).last == .projects,
                onNavigate: { appState.push($0, in: tab) }
            ))
        case .automations:
            return AnyView(AutomationsView(
                configuration: configuration,
                onOpenConversation: appState.openConversation,
                refreshToken: automationsRefreshToken
            ))
        case .notes:
            return AnyView(NotesView(configuration: configuration, onOpenConversation: appState.openConversation))
        case .library:
            return AnyView(SpaceLibraryView(configuration: configuration, onOpenSource: { source in
                if source.kind == "task", let taskID = source.taskId {
                    appState.openTaskChat(taskID: taskID, in: tab)
                } else if source.kind == "automation", let runID = source.automationRunId {
                    appState.push(.libraryAutomationRun(runID), in: tab)
                } else {
                    appState.openConversation(id: source.conversationId, title: source.label ?? "", agentId: defaultAgentID)
                }
            }, onUseInChat: { attachment, origin in
                try await appState.startLibraryConversation(configuration: configuration, agentID: defaultAgentID,
                                                            attachment: attachment, origin: origin)
            }))
        case .spacesHub:
            return AnyView(SpacesHubView(
                configuration: configuration,
                spaces: appState.spaces,
                layout: appState.spacesLayout,
                buildTracker: appState.spaceBuildTracker,
                onRefresh: { await appState.refreshSpaces() },
                onOpenSpace: { space in
                    appState.openSpace(extensionID: space.extensionId)
                },
                onOpenSpaceByExtensionID: { extensionID in
                    appState.openSpace(extensionID: extensionID)
                },
                onCreateViaChat: { prompt in
                    appState.startCapabilityChat(agentId: defaultAgentID, prompt: prompt, agentSetupLanguage: nil)
                },
                onApplyLayout: { nextLayout in
                    try await appState.applySpacesLayout(nextLayout)
                },
                onOpenTabEditor: { request in
                    tabEditorRequest = request
                }
            ))
        case let .spaceDetail(extensionID):
            if let space = appState.space(forExtensionID: extensionID) {
                let isPinned = appState.spacesLayout.mobilePins.contains { $0.extensionId == space.extensionId }
                return AnyView(SpaceContainerView(
                    space: space,
                    configuration: configuration,
                    buildTracker: appState.spaceBuildTracker,
                    onRefreshSpaces: { await appState.refreshSpaces() },
                    isPinnedTabRoot: false,
                    tabBarInset: 0,
                    onOpenSidebar: nil,
                    onBack: { appState.pop(in: tab) },
                    onOpenHub: { appState.push(.spacesHub, in: tab) },
                    isPinnedToBottomBar: isPinned,
                    onToggleBottomPin: space.enabled && space.installationState == "installed"
                        ? { toggleSpaceBottomPin(space) }
                        : nil,
                    onEditBottomTabs: {
                        tabEditorRequest = BottomTabEditorRequest(
                            initialSelectedTab: isPinned ? .pinnedSpace(space.extensionId) : nil
                        )
                    },
                    onOpenSpace: { targetExtensionID in
                        openSpaceWithArrivalReload(targetExtensionID)
                    },
                    onNavigatePath: { path in
                        openExtensionNavigationPath(path, in: tab)
                    },
                    externalReloadToken: spaceArrivalReloadTokens[space.extensionId] ?? 0
                ))
            } else {
                return AnyView(Text("未找到该空间")
                    .foregroundStyle(mobileTheme.secondary))
            }
        case let .taskDetail(taskID), let .notificationTask(taskID):
            return AnyView(TaskConversationView(configuration: configuration, taskID: taskID, opensDetails: true) { nextTaskID in
                appState.openTaskChat(taskID: nextTaskID, in: tab)
            })
        case let .taskChat(taskID), let .libraryTask(taskID):
            return AnyView(TaskConversationView(configuration: configuration, taskID: taskID) { nextTaskID in
                appState.openTaskChat(taskID: nextTaskID, in: tab)
            })
        case let .projectDetail(projectID):
            return AnyView(ProjectDetailView(
                configuration: configuration,
                projectID: projectID,
                onOpenConversation: appState.openConversation,
                onProjectDeleted: { appState.pop(in: tab) }
            ))
        case let .automationDetail(automationID):
            return AnyView(AutomationConversationView(
                configuration: configuration,
                automationID: automationID,
                onChanged: { automationsRefreshToken += 1 }
            ))
        case let .automationSettings(automationID):
            return AnyView(AutomationConversationView(
                configuration: configuration,
                automationID: automationID,
                openControlSheet: true,
                onChanged: { automationsRefreshToken += 1 }
            ))
        case let .noteDetail(noteID):
            return AnyView(NoteDetailView(configuration: configuration, noteID: noteID, onOpenConversation: appState.openConversation))
        case .files:
            return AnyView(FilesView(configuration: configuration))
        case let .libraryAutomationRun(runID):
            return AnyView(AutomationConversationView(
                configuration: configuration,
                runID: runID,
                onChanged: { automationsRefreshToken += 1 }
            ))
        case .aboutYou:
            return AnyView(UserUnderstandingView(configuration: configuration, initialSection: 0))
        case .userGoals:
            return AnyView(UserUnderstandingView(configuration: configuration, focusGoals: true))
        case .shareCenter:
            return AnyView(ShareCenterView(configuration: configuration))
        case let .capabilities(initialCategory):
            return AnyView(CapabilitiesView(configuration: configuration, assistant: assistantAgent.record(using: configuration),
                                            initialCategory: initialCategory,
                                            onOpenAgent: { id, isAssistant in
                                                if isAssistant {
                                                    Task { await openAssistant(navigateToAda: true) }
                                                } else {
                                                    startNew(explicitAgentID: id)
                                                }
                                            },
                                            onSetupChat: { prompt, language in
                                                appState.startCapabilityChat(agentId: defaultAgentID, prompt: prompt,
                                                                             agentSetupLanguage: language)
                                            },
                                            onAssistantChanged: { Task { await assistantAgent.refresh(using: configuration) } },
                                            onOpenDeviceChat: { id, agentID in
                                                guard configuration == appState.gatewayConfiguration else { return }
                                                appState.openConversation(id: id, title: "", agentId: agentID)
                                            },
                                            onShareDeviceFile: { attachment in
                                                try await appState.startLibraryConversation(configuration: configuration, agentID: defaultAgentID,
                                                                                            attachment: attachment, origin: nil)
                                            },
                                            onPairDevice: { settingsPresented = true }))
        case let .assistantOverview(allowsConversationSharing):
            if let agent = assistantAgent.record(using: configuration),
               let conversation = appState.assistantConversation, conversation.id == agent.conversationId
            {
                return AnyView(AssistantOverview(configuration: configuration, agent: agent, conversation: conversation,
                                                 allowsConversationSharing: allowsConversationSharing,
                                                 onEdit: { updated in
                                                     assistantAgent.applyProfile(updated, using: configuration)
                                                     appState.syncAssistant(updated)
                                                 },
                                                 onModelSaved: appState.updateAssistantConversation,
                                                 onOpenConversation: appState.openConversation,
                                                 onPrefillChat: appState.handoffAssistantDraft))
            }
            return AnyView(EmptyView())
        case let .settingsSection(section):
            return AnyView(SettingsSectionView(configuration: configuration, section: section, onCacheCleared: appState.notifyCacheCleared))
        case .settings:
            return AnyView(AppSettingsView(configuration: configuration,
                                           gatewayName: appState.gatewayProfiles.first { $0.id == appState.activeGatewayProfileID }?.name ?? "Gateway",
                                           onOpenGatewaySettings: { settingsPresented = true },
                                           assistant: assistantAgent.record(using: configuration),
                                           assistantBusy: assistantAgent.isLoading || assistantAgent.isOpening,
                                           assistantError: assistantAgent.errorMessage,
                                           onOpenAssistant: { Task { await openAssistant(navigateToAda: true) } },
                                           onAssistantSaved: { updated in
                                               assistantAgent.applyProfile(updated, using: configuration)
                                               appState.syncAssistant(updated)
                                           },
                                           onOpenBottomBar: { tabEditorRequest = BottomTabEditorRequest() },
                                           onCacheCleared: appState.notifyCacheCleared))
        }
    }

    private func sessionChatScreen(route: SessionChatRoute, in tab: MobileTab, root: Bool = false) -> AnyView {
        let configuration = appState.gatewayConfiguration
        let conversation = appState.sessionConversation(for: route)
        let path = appState.path(for: tab)
        let isTopOfActiveTab = appState.selectedTab == tab && (root ? path.isEmpty : path.last == .sessionChat(route))
        return AnyView(
            AssistantView(
                configuration: configuration,
                isActive: isTopOfActiveTab,
                realtimeVoiceCall: realtimeVoiceCall,
                conversation: conversation,
                assistantRecord: nil,
                onStartConversation: { startSessionChat(agentID: $0, projectID: nil, executionMode: nil, in: tab, root: root) },
                onStartScopedConversation: { startScopedSessionChat(project: $0, mode: $1, agentID: $2, in: tab, root: root) },
                onConversationUpdated: { updateSessionChat($0, sourceID: conversation?.id, route: route) },
                onOpenConversation: { openSessionChat($0, in: tab, root: root); appState.sessionPromotionRevision += 1 },
                onStartInheritedConversation: { startSessionChat(agentID: $0, projectID: $1, executionMode: $2, in: tab, root: root) },
                onOpenSettings: { settingsPresented = true },
                onInputFocusChanged: { focused in
                    updateChatComposerFocus(focused, root: root, active: isTopOfActiveTab)
                },
                rootChat: root,
                bottomComposerSpacing: root ? rootComposerBottomSpacing : 4,
                showsComplianceNotice: !(root && rootChatReservesTabBar),
                backAccessibilityID: "session-chat-back",
                showsSessionConversationTitle: true,
                onBack: root ? nil : { appState.pop(in: tab) },
                onOpenSidebar: root && isTopOfActiveTab ? { setSidebar(true) } : nil,
                onConversationUnavailable: { id in
                    markSessionChatUnavailable(id, configuration: configuration)
                },
                onSessionReadTargetChanged: { updateSessionChatReadTarget($0, conversationID: conversation?.id) },
                sessionUnread: conversation.flatMap { unreadState.unreadSnapshot(for: $0.id, using: configuration) },
                sidebarOpen: sidebarOpen,
                onActionPanelVisibilityChanged: { shown in
                    updateChatActionPanel(shown, root: root, active: isTopOfActiveTab)
                },
                externalIntake: appState.externalIntake,
                onExternalIntakeFinished: appState.externalIntakeFinished,
                pendingDraftHandoff: appState.assistantDraftHandoff,
                onConsumeDraftHandoff: appState.consumeAssistantDraftHandoff(id:)
            ) { composer in composer }
                .toolbar(.hidden, for: .navigationBar)
        )
    }

    private func updateSessionChatReadTarget(_ target: AssistantReadTarget?, conversationID: String?) {
        if target != nil || sessionReadTarget?.conversationID == conversationID {
            sessionReadTarget = target
        }
    }

    private func startSessionChat(agentID: String, projectID: String?, executionMode: String?, in tab: MobileTab, root: Bool) {
        let draft = appState.makeDraft(agentId: agentID, executionMode: executionMode, projectId: projectID)
        appState.rememberOrdinaryConversation(draft, recordProjectScope: true)
        openSessionChat(draft, in: tab, root: root)
    }

    private func startScopedSessionChat(project: ProjectRecord?, mode: String?, agentID: String, in tab: MobileTab, root: Bool) {
        let draft = appState.makeDraft(agentId: agentID, project: project, executionMode: mode)
        appState.rememberOrdinaryConversation(draft, recordProjectScope: true)
        openSessionChat(draft, in: tab, root: root)
    }

    private func updateSessionChat(_ updated: ConversationSelection, sourceID: String?, route: SessionChatRoute) {
        appState.promoteSessionDraftInPlace(draftID: sourceID ?? updated.id, to: updated)
        appState.updateSessionConversation(updated, for: route)
        upsertSidebarConversation(updated)
        scheduleSidebarRefresh(immediate: false)
    }

    private func handleKeyboardVisibilityChange(_ visible: Bool, notification: Notification) {
        guard keyboardVisible != visible else { return }
        let duration = (notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double)
            ?? MobileMotion.standardDuration
        let clamped = min(0.32, max(0.16, duration))
        let animation: Animation? = (reduceMotion || duration <= 0)
            ? nil
            : MobileMotion.standardCurve(duration: clamped)
        withAnimation(animation) {
            keyboardVisible = visible
        }
    }

    private func updateChatComposerFocus(_ focused: Bool, root: Bool, active: Bool) {
        guard root, active || !focused, composerFocused != focused else { return }
        if keyboardVisible {
            composerFocused = focused
        } else {
            MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                composerFocused = focused
            }
        }
    }

    private func updateChatActionPanel(_ shown: Bool, root: Bool, active: Bool) {
        if root, active || !shown {
            actionPanelVisible = shown
        }
    }

    private func markSessionChatUnavailable(_ id: String, configuration: GatewayConfiguration) {
        guard configuration == appState.gatewayConfiguration else { return }
        appState.conversationUnavailable(id)
    }

    private func openSessionChat(_ selection: ConversationSelection, in tab: MobileTab, root: Bool) {
        if root {
            appState.openOrdinaryConversation(selection)
        } else {
            appState.replaceTopSessionChat(selection, in: tab)
        }
    }

    private var sidebarUserIdentity: SidebarUserIdentity {
        let activeGatewayName = appState.gatewayProfiles.first { $0.id == appState.activeGatewayProfileID }?.name
        return SidebarUserIdentity.resolve(
            cloudName: CloudRuntimeStatus.shared.bootstrap?.user.name,
            accountName: platformAccount.account?.name,
            cloudEmail: CloudRuntimeStatus.shared.bootstrap?.user.email,
            accountEmail: platformAccount.account?.email,
            gatewayName: activeGatewayName
        )
    }

    private var sidebar: AnyView {
        let configuration = appState.gatewayConfiguration
        let identity = sidebarUserIdentity
        return AnyView(
            ChatSidebarView(
                store: sidebarStore,
                menuConversationID: $sidebarMenuConversationID,
                displayOptionsOpen: $sidebarDisplayOptionsOpen,
                onClose: { setSidebar(false) },
                onNavigate: { route in
                    leaveLinkedProject()
                    navigateFromSidebar(route)
                },
                onNew: {
                    leaveLinkedProject()
                    startNew()
                },
                onCreateProject: { sidebarCreateProjectOpen = true },
                userDisplayName: identity.displayName,
                userInitials: identity.initials,
                gatewayBaseURL: configuration.baseURL,
                connectPreviewItems: connectSummaryStore.previewItems,
                onOpenConnectApps: {
                    let fromLinkedProject = linkedProjectChat
                    setSidebar(false)
                    if fromLinkedProject {
                        pendingConnectAppsAfterLinkDismiss = true
                        leaveLinkedProject()
                    } else {
                        connectAppsPresented = true
                    }
                },
                recentConversations: sidebarRecents.filter {
                    $0.id != appState.assistantConversation?.id && !sidebarHiddenConversationIDs.contains($0.id)
                },
                hiddenConversationIDs: sidebarHiddenConversationIDs,
                unreadByConversation: unreadState.itemsByConversation(using: configuration),
                hasUnreadSummary: unreadState.hasSummary(using: configuration),
                selectedConversationID: appState.activeConversation?.id,
                nextOffset: sidebarNextOffset,
                isPresented: sidebarPresented,
                isLoading: sidebarLoadingMore || (sidebarRequest != nil && sidebarRecents.isEmpty),
                hasError: sidebarHistoryError,
                onOpenRecent: { conversation in
                    leaveLinkedProject()
                    setSidebar(false)
                    appState.open(conversation)
                },
                onLoadMore: {
                    guard !sidebarHistoryError else { return }
                    Task { await loadSidebarHistory(refresh: false) }
                },
                onRetry: { Task { await loadSidebarHistory(refresh: sidebarNextOffset == nil) } },
                onReloadProjects: {
                    Task { await refreshSidebarModeData(using: configuration) }
                },
                onToggleProjectExpanded: { projectID in
                    Task {
                        await sidebarStore.toggleProjectExpanded(
                            projectID, gateway: GatewayClient(configuration: configuration),
                            assistantID: appState.assistantConversation?.id
                        )
                    }
                },
                onLoadMoreArchived: {
                    Task {
                        await sidebarStore.loadArchived(
                            gateway: GatewayClient(configuration: configuration), refresh: false,
                            assistantID: appState.assistantConversation?.id
                        )
                    }
                },
                onRetryArchived: {
                    Task {
                        await sidebarStore.loadArchived(
                            gateway: GatewayClient(configuration: configuration), refresh: sidebarStore.archivedNextOffset == nil,
                            assistantID: appState.assistantConversation?.id
                        )
                    }
                },
                onDisplayOptionsChanged: {
                    sidebarRequest = nil
                    sidebarNextOffset = nil
                    sidebarNextCursor = nil
                    Task { await refreshSidebarModeData(using: configuration) }
                },
                canDelete: canDeleteSidebarConversation,
                onConversationAction: handleSidebarConversationAction
            )
            .background { sidebarConversationPrompts }
            .sheet(item: $sidebarShareTarget) { conversation in
                ConversationShareView(configuration: appState.gatewayConfiguration, conversationID: conversation.id)
            }
            .sheet(isPresented: $sidebarCreateProjectOpen) {
                ProjectManageView(configuration: configuration) { _ in
                    Task { await refreshSidebarModeData(using: configuration) }
                }
            }
        )
    }

    private var sidebarConversationPrompts: AnyView {
        AnyView(
            Color.clear.allowsHitTesting(false)
                .alert("重命名对话", isPresented: Binding(get: { sidebarRenameTarget != nil }, set: {
                    if !$0 {
                        sidebarRenameTarget = nil
                    }
                }), presenting: sidebarRenameTarget) { conversation in
                    TextField("对话名称", text: $sidebarRenameText)
                    Button("取消", role: .cancel) {}
                    Button("保存") {
                        let title = sidebarRenameText.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !title.isEmpty else { return }
                        Task { await mutateSidebarConversation(conversation, action: .rename, title: title) }
                    }
                    .disabled(sidebarRenameText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                .alert("删除对话？", isPresented: Binding(get: { sidebarDeleteTarget != nil }, set: {
                    if !$0 {
                        sidebarDeleteTarget = nil
                    }
                }), presenting: sidebarDeleteTarget) { conversation in
                    Button("取消", role: .cancel) {}
                    Button("删除", role: .destructive) {
                        guard canDeleteSidebarConversation(conversation) else { return }
                        Task { await mutateSidebarConversation(conversation, action: .delete) }
                    }
                } message: { conversation in
                    Text("将永久删除「\(conversation.displayName)」及其历史记录。")
                }
                .alert("无法更新对话", isPresented: Binding(get: { sidebarActionError != nil }, set: {
                    if !$0 {
                        sidebarActionError = nil
                    }
                })) {
                    Button("好", role: .cancel) {}
                } message: {
                    Text(sidebarActionError ?? "")
                }
        )
    }

    private func canDeleteSidebarConversation(_ conversation: ConversationSummary) -> Bool {
        guard !sidebarMutatingIDs.contains(conversation.id) else { return false }
        let configuration = appState.gatewayConfiguration
        let item = unreadState.itemsByConversation(using: configuration)[conversation.id]
        return !(item?.hasActiveRun ?? (unreadState.hasSummary(using: configuration) ? false : conversation.hasActiveRun ?? false))
    }

    private func handleSidebarConversationAction(_ action: SidebarConversationAction, _ conversation: ConversationSummary) {
        guard sidebarPresented, !sidebarMutatingIDs.contains(conversation.id) else { return }
        switch action {
        case .markRead:
            let configuration = appState.gatewayConfiguration
            let item = unreadState.itemsByConversation(using: configuration)[conversation.id]
            let transcriptID = item?.transcriptId ?? conversation.transcriptId ?? ""
            let lastSeq = item?.lastSeq ?? conversation.lastSeq ?? 0
            guard !transcriptID.isEmpty else { return }
            Task { await unreadState.markSessionRead(using: configuration, conversationID: conversation.id,
                                                     transcriptID: transcriptID, lastSeq: lastSeq) }
        case .share:
            sidebarShareTarget = conversation
        case .rename:
            sidebarRenameText = conversation.displayName
            sidebarRenameTarget = conversation
        case .delete:
            if canDeleteSidebarConversation(conversation) {
                sidebarDeleteTarget = conversation
            }
        case .pin, .unpin, .archive, .unarchive:
            Task { await mutateSidebarConversation(conversation, action: action) }
        }
    }

    private func mutateSidebarConversation(
        _ conversation: ConversationSummary, action: SidebarConversationAction, title: String = ""
    ) async {
        guard !sidebarMutatingIDs.contains(conversation.id) else { return }
        sidebarMutatingIDs.insert(conversation.id)
        defer { sidebarMutatingIDs.remove(conversation.id) }
        let configuration = appState.gatewayConfiguration
        let gateway = GatewayClient(configuration: configuration)
        let originalIndex = sidebarRecents.firstIndex(where: { $0.id == conversation.id })
        let originalConversation = originalIndex.map { sidebarRecents[$0] } ?? conversation
        sidebarRequest = nil
        if action == .delete {
            sidebarHiddenConversationIDs.insert(conversation.id)
        } else {
            applySidebarMutation(action, conversation: conversation, title: title)
        }
        do {
            guard try await sendSidebarMutation(action, conversation: conversation, title: title, gateway: gateway),
                  configuration == appState.gatewayConfiguration else { return }
            if action == .delete {
                handleConversationDeleted(conversation.id)
            } else if action == .archive {
                appState.clearRememberedConversation(matchingID: conversation.id)
            }
            let scope = ComposerDraftStore.accountScope(configuration)
            MobileListCache.shared.remove(.conversations, scope: scope)
            if action == .delete {
                Task { await RecentConversationsStore.shared.removeConversation(conversation.id, scope: scope) }
            } else {
                Task { await RecentConversationsStore.shared.remove(scope: scope) }
            }
            if sidebarPresented, sidebarRecents.count < 20, sidebarNextOffset != nil {
                Task { await loadSidebarHistory(refresh: false) }
            }
            if sidebarPresented,
               action == .unarchive || ((action == .pin || action == .unpin) && sidebarStore.groupBy == .projects)
            {
                Task {
                    await refreshSidebarModeData(using: configuration)
                }
            }
        } catch {
            if configuration == appState.gatewayConfiguration {
                revertFailedSidebarMutation(action, original: originalConversation, originalIndex: originalIndex, configuration: configuration)
                sidebarActionError = error.localizedDescription
            }
        }
    }

    private func sendSidebarMutation(
        _ action: SidebarConversationAction, conversation: ConversationSummary, title: String, gateway: GatewayClient
    ) async throws -> Bool {
        switch action {
        case .pin: try await gateway.mutateConversation(id: conversation.id, action: .pin)
        case .unpin: try await gateway.mutateConversation(id: conversation.id, action: .unpin)
        case .archive: try await gateway.mutateConversation(id: conversation.id, action: .archive)
        case .unarchive: try await gateway.mutateConversation(id: conversation.id, action: .unarchive)
        case .delete: try await gateway.deleteConversation(id: conversation.id)
        case .rename: try await gateway.renameConversation(id: conversation.id, name: title)
        case .markRead, .share: return false
        }
        return true
    }

    private func applySidebarMutation(
        _ action: SidebarConversationAction, conversation: ConversationSummary, title: String
    ) {
        sidebarStore.applyLocalMutation(action, conversation: conversation, title: title)
        if action == .archive {
            sidebarRecents.removeAll { $0.id == conversation.id }
        } else if let index = sidebarRecents.firstIndex(where: { $0.id == conversation.id }) {
            switch action {
            case .pin: sidebarRecents[index].status = "pinned"
            case .unpin: sidebarRecents[index].status = "active"
            case .rename:
                sidebarRecents[index].name = title
                appState.updateConversationTitle(id: conversation.id, title: title)
            default: break
            }
        }
    }

    private func revertFailedSidebarMutation(
        _ action: SidebarConversationAction,
        original: ConversationSummary,
        originalIndex: Int?,
        configuration: GatewayConfiguration
    ) {
        if action == .delete {
            sidebarHiddenConversationIDs.remove(original.id)
        } else {
            rollbackSidebarMutation(action, original: original, originalIndex: originalIndex)
            if sidebarPresented {
                Task { await refreshSidebarModeData(using: configuration) }
            }
        }
    }

    private func rollbackSidebarMutation(
        _ action: SidebarConversationAction, original: ConversationSummary, originalIndex: Int?
    ) {
        if action == .delete || action == .archive {
            if !sidebarRecents.contains(where: { $0.id == original.id }) {
                let targetIndex = min(originalIndex ?? sidebarRecents.count, sidebarRecents.count)
                sidebarRecents.insert(original, at: targetIndex)
            }
        } else if let index = sidebarRecents.firstIndex(where: { $0.id == original.id }) {
            sidebarRecents[index] = original
            if action == .rename {
                appState.updateConversationTitle(id: original.id, title: original.displayName)
            }
        }
    }

    private func applySidebarTitlePatch(id: String, name: String) {
        if let index = sidebarRecents.firstIndex(where: { $0.id == id }) {
            sidebarRecents[index].name = name
        }
        sidebarStore.updateName(id: id, name: name)
        appState.updateConversationTitle(id: id, title: name)
    }

    private func upsertSidebarConversation(_ conversation: ConversationSelection) {
        guard !conversation.isDraft,
              conversation.id != appState.assistantConversation?.id,
              conversation.taskID == nil,
              conversation.agentSetupLanguage == nil else { return }
        let nowISO = ISO8601DateFormatter().string(from: .now)
        let title = conversation.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if let index = sidebarRecents.firstIndex(where: { $0.id == conversation.id }) {
            let existing = sidebarRecents.remove(at: index)
            let updated = ConversationSummary(
                customData: existing.customData,
                key: existing.key,
                agentId: conversation.agentId,
                name: title.isEmpty ? existing.name : title,
                status: existing.status,
                updatedAt: nowISO,
                messageCount: max(1, existing.messageCount),
                projectId: conversation.projectId ?? existing.projectId,
                transcriptId: conversation.transcriptId ?? existing.transcriptId,
                sourceChannel: existing.sourceChannel,
                activeSchedule: existing.activeSchedule,
                unreadCount: existing.unreadCount,
                lastSeq: existing.lastSeq,
                hasActiveRun: existing.hasActiveRun,
                lastMessagePreview: existing.lastMessagePreview
            )
            let insertAt = existing.status == "pinned" ? 0 : (sidebarRecents.firstIndex(where: { $0.status != "pinned" }) ?? sidebarRecents.count)
            sidebarRecents.insert(updated, at: min(insertAt, sidebarRecents.count))
        } else {
            let summary = ConversationSummary(
                key: conversation.id,
                agentId: conversation.agentId,
                name: title.isEmpty ? nil : title,
                status: "active",
                updatedAt: nowISO,
                messageCount: 1,
                projectId: conversation.projectId,
                transcriptId: conversation.transcriptId,
                hasActiveRun: true
            )
            let insertAt = sidebarRecents.firstIndex(where: { $0.status != "pinned" }) ?? sidebarRecents.count
            sidebarRecents.insert(summary, at: min(insertAt, sidebarRecents.count))
        }
    }

    private func scheduleSidebarRefresh(immediate: Bool) {
        let configuration = appState.gatewayConfiguration
        guard configuration.isUsableForNetwork else { return }
        sidebarRefreshTask?.cancel()
        sidebarRefreshTask = Task {
            if !immediate {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            }
            guard !Task.isCancelled, configuration == appState.gatewayConfiguration else { return }
            await refreshSidebarModeData(using: configuration, allowBackground: true)
        }
    }

    private func refreshSidebarModeData(using configuration: GatewayConfiguration, allowBackground: Bool = false) async {
        guard sidebarPresented || allowBackground, configuration == appState.gatewayConfiguration else { return }
        let gateway = GatewayClient(configuration: configuration)
        let assistantID = appState.assistantConversation?.id
        if sidebarStore.archivedOnly {
            if sidebarPresented {
                await sidebarStore.loadArchived(gateway: gateway, refresh: true, assistantID: assistantID)
            }
        } else if sidebarStore.groupBy == .projects {
            await sidebarStore.loadProjects(
                gateway: gateway,
                includeConversationID: appState.activeConversation?.id,
                assistantID: assistantID,
                recentFallback: sidebarRecents
            )
        } else {
            async let names: Void = sidebarStore.loadProjectNamesIfNeeded(gateway: gateway)
            async let history: Void = loadSidebarHistory(refresh: true, allowBackground: allowBackground)
            _ = await (names, history)
        }
    }

    private func loadSidebarHistory(refresh: Bool, allowBackground: Bool = false) async {
        guard sidebarPresented || allowBackground, !Task.isCancelled else { return }
        if !refresh {
            guard sidebarRequest == nil, sidebarNextOffset != nil else { return }
        }
        guard let offset = refresh ? 0 : sidebarNextOffset else { return }
        let configuration = appState.gatewayConfiguration
        let requestedAt = Date.now
        let request = UUID()
        sidebarRequest = request
        sidebarLoadingMore = !refresh
        sidebarHistoryError = false
        let cursor = refresh ? nil : sidebarNextCursor
        let activeFilter = sidebarStore.filter
        defer {
            if sidebarRequest == request {
                sidebarRequest = nil
                sidebarLoadingMore = false
            }
        }
        do {
            let gateway = GatewayClient(configuration: configuration)
            let page = try await gateway.fetchSidebarConversations(
                startOffset: offset,
                cursor: cursor,
                excluding: appState.assistantConversation?.id,
                sidebarFilter: activeFilter
            )
            guard !Task.isCancelled, sidebarRequest == request, configuration == appState.gatewayConfiguration,
                  sidebarStore.filter == activeFilter else { return }
            let merged = mergeSidebarPage(page, refresh: refresh)
            if refresh, activeFilter == .all {
                let scope = ComposerDraftStore.accountScope(configuration)
                Task { await RecentConversationsStore.shared.write(Array(merged.prefix(20)), scope: scope, requestedAt: requestedAt) }
            }
        } catch {
            guard !Task.isCancelled, sidebarRequest == request, configuration == appState.gatewayConfiguration else { return }
            if !refresh || sidebarRecents.isEmpty {
                sidebarHistoryError = true
            }
        }
    }

    private func mergeSidebarPage(_ page: RecentConversationPage, refresh: Bool) -> [ConversationSummary] {
        let hadAdditionalPages = refresh && sidebarPresented && sidebarRecents.count > page.items.count
        let merged: [ConversationSummary]
        if refresh {
            if hadAdditionalPages {
                var seen = Set(page.items.map(\.key))
                merged = page.items + sidebarRecents.filter { seen.insert($0.key).inserted }
            } else {
                var seen = Set<String>()
                merged = page.items.filter { seen.insert($0.key).inserted }
            }
        } else {
            var seen = Set(sidebarRecents.map(\.key))
            merged = sidebarRecents + page.items.filter { seen.insert($0.key).inserted }
        }
        if merged != sidebarRecents {
            sidebarRecents = merged
        }
        if !hadAdditionalPages {
            sidebarNextOffset = page.nextOffset
            sidebarNextCursor = page.nextCursor
        }
        return merged
    }

    private func registerMobileAppToolBridge() {
        MobileAppToolBridge.shared.register(.init(
            readUIState: {
                MobileAppUIStateSnapshot(
                    activeTab: Self.wireTabName(appState.selectedTab),
                    visibleTabs: appState.visibleBottomTabs.map(Self.wireTabName),
                    appearance: appearance,
                    colorPreset: colorPreset,
                    language: language
                )
            },
            openUI: openMobileAppTarget,
            setAppearance: { nextAppearance, nextPreset in
                if let nextAppearance {
                    appearance = nextAppearance
                }
                if let nextPreset {
                    colorPreset = nextPreset
                }
                return (appearance, colorPreset)
            }
        ))
    }

    private func openMobileAppTarget(_ target: String, _ tab: String?, _ spaceId: String?) -> Bool {
        setSidebar(false)
        switch target {
        case "bottom_tab_editor":
            tabEditorRequest = BottomTabEditorRequest()
            return true
        case "spaces_hub":
            appState.openSidebarDestination(.spacesHub)
            return true
        case "settings":
            appState.openSidebarDestination(.settings)
            return true
        case "search":
            appState.openSidebarDestination(.conversationSearch)
            return true
        case "space":
            guard let spaceId, !spaceId.isEmpty else { return false }
            appState.openSpace(extensionID: spaceId)
            return true
        case "tab":
            guard let tab, let resolved = Self.mobileTab(fromWireName: tab) else { return false }
            appState.switchTab(resolved)
            return true
        default:
            return false
        }
    }

    private static func wireTabName(_ tab: MobileTab) -> String {
        switch tab {
        case .ada: "ada"
        case .conversations: "conversations"
        case .notes: "notes"
        case .automations: "automations"
        case .library: "library"
        case .more: "more"
        case let .pinnedSpace(spaceID): "space:\(spaceID)"
        }
    }

    private static func mobileTab(fromWireName name: String) -> MobileTab? {
        switch name {
        case "ada": .ada
        case "conversations": .conversations
        case "notes": .notes
        case "automations": .automations
        case "library": .library
        case "more": .more
        default: nil
        }
    }

    private func toggleSpaceBottomPin(_ space: SpaceSummary) {
        let isPinned = appState.spacesLayout.mobilePins.contains { $0.extensionId == space.extensionId }
        if isPinned {
            let next = BottomTabLayoutEditor.unpinSpace(layout: appState.spacesLayout, extensionID: space.extensionId)
            Task { try? await appState.applySpacesLayout(next) }
            return
        }
        let installedIDs = BottomTabLayoutEditor.installedExtensionIDs(from: appState.spaces)
        let activePinnedCount = appState.spacesLayout.mobilePins.filter { installedIDs.contains($0.extensionId) }.count
        if activePinnedCount >= BottomTabLayoutEditor.maxPinnedSpaces {
            tabEditorRequest = BottomTabEditorRequest(pendingExtensionID: space.extensionId)
            return
        }
        let next = BottomTabLayoutEditor.pinSpace(layout: appState.spacesLayout, extensionID: space.extensionId)
        Task { try? await appState.applySpacesLayout(next) }
    }

    private func openSpaceWithArrivalReload(_ extensionID: String) {
        spaceArrivalReloadTokens[extensionID, default: 0] += 1
        appState.openSpace(extensionID: extensionID)
    }

    // swiftlint:disable:next cyclomatic_complexity
    private func openExtensionNavigationPath(_ path: String, in tab: MobileTab) {
        guard let components = URLComponents(string: "https://xopc.local\(path)") else { return }
        let segments = components.path.split(separator: "/").map(String.init)
        guard let root = segments.first else { return }
        let queryValue: (String) -> String? = { name in
            components.queryItems?.first(where: { $0.name == name })?.value?.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        switch root {
        case "tasks":
            let taskID = queryValue("task").flatMap { $0.isEmpty ? nil : $0 } ?? (segments.count > 1 ? segments[1] : nil)
            if let taskID, !taskID.isEmpty {
                appState.openTaskChat(taskID: taskID, in: tab)
            } else {
                appState.push(.tasks, in: tab)
            }
        case "notes":
            appState.push(.notes, in: tab)
        case "projects":
            if segments.count > 1, !segments[1].isEmpty {
                appState.push(.projectDetail(segments[1]), in: tab)
            } else {
                appState.push(.projects, in: tab)
            }
        case "chat":
            let chatID = queryValue("conversationId").flatMap { $0.isEmpty ? nil : $0 } ?? (segments.count > 1 ? segments[1] : nil)
            if let chatID, !chatID.isEmpty {
                appState.openConversation(id: chatID, title: "", agentId: defaultAgentID)
            } else {
                appState.selectedTab = .conversations
            }
        case "apps", "extensions":
            let targetID = segments.count > 1 ? segments[1] : nil
            if let targetID, !targetID.isEmpty {
                appState.openSpace(extensionID: targetID)
            } else {
                appState.push(.spacesHub, in: tab)
            }
        default:
            break
        }
    }

    private func handleConversationDeleted(_ id: String) {
        sidebarHiddenConversationIDs.insert(id)
        if sidebarNextCursor == nil, sidebarRecents.contains(where: { $0.id == id }), let offset = sidebarNextOffset {
            sidebarNextOffset = max(0, offset - 1)
        }
        sidebarRecents.removeAll { $0.id == id }
        sidebarStore.removeConversation(id: id)
        if appState.activeConversation?.id == id {
            appState.replaceDeletedConversationWithNewDraft(id, defaultAgentId: defaultAgentID)
            setSidebar(false)
        } else {
            appState.conversationUnavailable(id)
        }
    }

    private func mobilePushProfile(gatewayID: String) -> GatewayProfile? {
        appState.gatewayProfiles.first {
            GatewayPairingService.shared.gatewayID(profileID: $0.id) == gatewayID
                || push.gatewayID(forProfileID: $0.id) == gatewayID
        } ?? appState.gatewayProfiles.first {
            $0.isCloud && push.gatewayID(forProfileID: $0.id) == nil
        }
    }

    private func openMobilePush(_ route: String) async {
        guard scenePhase == .active else { return }
        guard let click = MobilePushClick.decode(route), let profile = mobilePushProfile(gatewayID: click.gatewayId) else {
            push.forget(route)
            return
        }
        if appState.activeGatewayProfileID != profile.id {
            guard appState.activateGatewayProfile(id: profile.id) else { return }
        }
        let configuration = appState.gatewayConfiguration
        if profile.isCloud {
            Task { await appState.warmCloudSession(configuration: configuration) }
        }
        await acknowledgeMobilePush(click, route: route, profileID: profile.id, configuration: configuration)
    }

    private func acknowledgeMobilePush(
        _ click: MobilePushClick,
        route: String,
        profileID: String,
        configuration: GatewayConfiguration
    ) async {
        let retryDelays: [Duration] = [
            .milliseconds(600), .seconds(1), .milliseconds(1500), .seconds(2),
            .seconds(2), .seconds(3), .seconds(3), .seconds(4), .seconds(4), .seconds(5)
        ]
        var attempt = 0
        while !Task.isCancelled, scenePhase == .active, appState.activeGatewayProfileID == profileID {
            do {
                let ack = try await push.acknowledge(click.eventId, using: configuration)
                guard !Task.isCancelled, appState.activeGatewayProfileID == profileID else { return }
                defer { push.forget(route) }
                guard let target = ack.target else { return }
                setSidebar(false)
                openMobilePushTarget(target, browserTakeover: ack.browserTakeover)
                return
            } catch GatewayClientError.http(statusCode: 404, message: _) {
                push.forget(route)
                return
            } catch GatewayClientError.http(statusCode: 401, message: _) {
                return
            } catch {
                guard attempt < retryDelays.count else { return }
                let wait = retryDelays[attempt]
                attempt += 1
                try? await Task.sleep(for: wait)
            }
        }
    }

    private func drainPendingQuickAction() {
        let token = appState.gatewayConfiguration.token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty, let request = XopcQuickActionStore.shared.consume() else { return }
        sidebarMenuConversationID = nil
        sidebarDisplayOptionsOpen = false
        setSidebar(false)
        closeDockSearch()
        settingsPresented = false
        connectAppsPresented = false
        pendingConnectAppsAfterLinkDismiss = false
        tabEditorRequest = nil
        messageLinks.destination = nil
        music.expanded = false
        if realtimeVoiceCall.phase != .idle, realtimeVoiceCall.expanded {
            realtimeVoiceCall.minimize()
        }
        if browserLive.isFullScreen {
            browserLive.minimizeToPiP()
        }
        switch request.action {
        case .askAssistant:
            let record = assistantAgent.record(using: appState.gatewayConfiguration)
            appState.openAssistant(record)
            if let prompt = request.prompt, !prompt.isEmpty {
                appState.handoffAssistantDraft(prompt)
            }
        case .openConversations:
            appState.switchTab(.conversations)
            appState.popToRoot(in: .conversations)
        case .importSpaceRemix:
            if let incoming = request.prompt, XopcSpaceRemixInbox.shared.pendingURL == nil {
                XopcSpaceRemixInbox.shared.enqueue(incoming)
            }
            appState.openSidebarDestination(.spacesHub)
        }
    }

    private func openMobilePushTarget(_ target: MobilePushTarget, browserTakeover: BrowserTakeoverAckInfo? = nil) {
        let configuration = appState.gatewayConfiguration
        let assistantID = assistantAgent.record(using: configuration)?.conversationId
        appState.openPushTarget(target, assistantConversationID: assistantID, defaultAgentID: defaultAgentID)
        if target.isBrowserTakeover, let id = target.conversationId, MobilePushClick.validID(id) {
            Task { await browserLive.openTakeoverFromNotification(conversationID: id, ack: browserTakeover) }
        }
        if target.kind == "chat" || target.isBrowserTakeover,
           let id = target.conversationId, MobilePushClick.validID(id),
           id != assistantID, id != appState.assistantConversation?.id
        {
            Task {
                await hydratePushedSessionMetadata(id: id, using: configuration)
            }
        }
    }

    private func hydratePushedSessionMetadata(id: String, using configuration: GatewayConfiguration) async {
        guard let result: PushedSessionEnvelope = try? await GatewayClient(configuration: configuration)
            .request(path: "/api/sessions/\(id)/history", queryItems: [
                URLQueryItem(name: "view", value: "compact"), URLQueryItem(name: "limit", value: "1")
            ]),
            !Task.isCancelled, configuration == appState.gatewayConfiguration else { return }
        if let name = result.session.name?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            appState.updateSessionConversationTitle(id: result.session.key, title: name)
        }
    }

    private func navigateFromSidebar(_ route: HomeDestination) {
        setSidebar(false)
        appState.openSidebarDestination(route)
    }

    private func startNew(explicitAgentID: String? = nil) {
        setSidebar(false)
        startingNewConversationTask?.cancel()
        startingNewConversationTask = nil
        let configuration = appState.gatewayConfiguration
        let scope = appState.currentAccountScope
        let prefs = appState.newSessionPreferences.read(scope: scope)
        if prefs.lastChatScope == .none || !configuration.isUsableForNetwork {
            let validSelectedAgent: String? = prefs.selectedAgentId.flatMap { candidate in
                availableAgentIDs.isEmpty || availableAgentIDs.contains(candidate) ? candidate : nil
            }
            let agentID = NewSessionPreferences.resolveAgentID(
                intentProject: .rememberLast,
                explicitAgentID: explicitAgentID,
                selectedAgentID: validSelectedAgent,
                defaultAgentID: defaultAgentID
            )
            let draft = appState.makeDraft(agentId: agentID, projectId: prefs.lastChatScope.projectID)
            appState.rememberOrdinaryConversation(draft, recordProjectScope: true)
            appState.openOrdinaryConversation(draft)
            return
        }
        let fallbackAgent = defaultAgentID
        let knownAgents = availableAgentIDs
        startingNewConversationTask = Task {
            let client = GatewayClient(configuration: configuration)
            let host = await DeviceEndpointPool.shared.host(for: client)
            let phase = await host.currentTransportPhase
            guard !Task.isCancelled, configuration == appState.gatewayConfiguration else { return }
            let draft = await appState.resolveNewOrdinaryDraft(
                transportPhase: phase,
                explicitAgentID: explicitAgentID,
                defaultAgentID: fallbackAgent,
                availableAgentIDs: knownAgents
            ) { projectID in
                try await client.fetchProject(id: projectID)
            }
            guard !Task.isCancelled, configuration == appState.gatewayConfiguration else { return }
            appState.rememberOrdinaryConversation(draft, recordProjectScope: true)
            appState.openOrdinaryConversation(draft)
            startingNewConversationTask = nil
        }
    }

    private func openAssistant(navigateToAda: Bool) async {
        let configuration = appState.gatewayConfiguration
        guard let record = await assistantAgent.open(using: configuration), !Task.isCancelled,
              configuration == appState.gatewayConfiguration else { return }
        if navigateToAda {
            setSidebar(false)
            appState.openAssistant(record)
        } else {
            appState.syncAssistant(record)
        }
    }

    private var linkedProjectChat: Bool {
        guard case .route("projects", _) = messageLinks.destination else { return false }
        return projectChat.conversationID != nil
    }

    private var linkedTaskChat: Bool {
        guard case .route("tasks", _) = messageLinks.destination else { return false }
        return true
    }

    private var sidebarPresented: Bool {
        sidebarOpen || projectChat.sidebarOpen
    }

    private func leaveLinkedProject() {
        if linkedProjectChat {
            messageLinks.destination = nil
        }
    }

    private func setSidebar(_ open: Bool) {
        if !open {
            sidebarDisplayOptionsOpen = false
            if sidebarMenuConversationID != nil {
                MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) { sidebarMenuConversationID = nil }
                return
            }
        }
        sidebarOpen = open && projectChat.conversationID == nil
        projectChat.sidebarOpen = open && projectChat.conversationID != nil
    }

    private var canDragSidebar: Bool {
        appState.activeStack.isEmpty
            && !(appState.selectedTab == .notes && notesDetailOpen)
            && !sidebarOpen
            && !composerFocused
            && !keyboardVisible
            && !actionPanelVisible
            && !fullScreenOverlayActive
    }

    private func loadDefaultAgent(using configuration: GatewayConfiguration) async {
        guard let catalog = try? await GatewayClient(configuration: configuration).fetchAgents(),
              !Task.isCancelled, configuration == appState.gatewayConfiguration else { return }
        defaultAgentID = catalog.defaultId
        availableAgentIDs = Set(catalog.agents.map { $0.id.lowercased() })
    }
}

private struct HomeChatLoad: Hashable {
    let configuration: GatewayConfiguration
    let needsSelection: Bool
    let retry: Int
}

private struct AssistantUnreadLoad: Hashable {
    let configuration: GatewayConfiguration
    let foreground: Bool
    let sidebarOpen: Bool
    let viewed: AssistantReadTarget?
}

private struct PushedSessionIdentity: Decodable {
    let key: String
    let name: String?
    let agentId: String
}

private struct PushedSessionEnvelope: Decodable {
    let session: PushedSessionIdentity
}

#Preview {
    AppRootView()
}

private struct VoiceCallPresentation: ViewModifier {
    let call: RealtimeVoiceCall
    let active: Bool

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .top, spacing: 0) {
                if active, call.phase != .idle, !call.expanded {
                    RealtimeVoiceMiniBar(call: call)
                        .padding(.top, 6)
                        .padding(.bottom, 6)
                }
            }
            .fullScreenCover(isPresented: Binding(
                get: { active && call.phase != .idle && call.expanded },
                set: {
                    if !$0, active {
                        call.minimize()
                    }
                }
            )) {
                RealtimeVoiceCallView(call: call)
            }
    }
}

private struct MoreCardMenuSelection: Equatable {
    let page: String
    let id: String
    let pinTab: ReplaceableMobileTab?
}

private struct MoreCardMenuAnchor: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? {
        nil
    }

    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

private struct MoreCardMenuLayout: Layout {
    let card: CGRect

    func sizeThatFits(proposal: ProposedViewSize, subviews _: Subviews, cache _: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        guard let menu = subviews.first else { return }
        let viewport = bounds.insetBy(dx: 12, dy: 8)
        let width = min(236, max(1, viewport.width))
        let gap: CGFloat = 8
        let naturalHeight = menu.sizeThatFits(.init(width: width, height: nil)).height
        let spaceBelow = max(0, viewport.maxY - (bounds.minY + card.maxY + gap))
        let spaceAbove = max(0, (bounds.minY + card.minY - gap) - viewport.minY)
        let placeBelow = spaceBelow >= naturalHeight || spaceBelow >= spaceAbove
        let sideSpace = placeBelow ? spaceBelow : spaceAbove
        let maxHeight = sideSpace >= 120 ? sideSpace : max(120, viewport.height)
        let height = min(maxHeight, naturalHeight)
        let menuX = min(max(viewport.minX, bounds.minX + card.midX - width / 2), viewport.maxX - width)
        let rawY = placeBelow ? bounds.minY + card.maxY + gap : bounds.minY + card.minY - gap - height
        let menuY = min(max(viewport.minY, rawY), viewport.maxY - height)
        menu.place(at: CGPoint(x: menuX, y: menuY),
                   anchor: .topLeading, proposal: .init(width: width, height: height))
    }
}

private struct DockSearchInput: View {
    let title: LocalizedStringKey
    @Binding var query: String
    @FocusState private var focused: Bool
    @Environment(\.mobileTheme) private var theme

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(theme.foreground)
                .accessibilityHidden(true)
            TextField(title, text: $query)
                .foregroundStyle(theme.foreground)
                .lineLimit(1)
                .submitLabel(.search)
                .focused($focused)
                .accessibilityIdentifier("dock-search-input")
                .onSubmit { focused = false }
                .onChange(of: query) { _, value in
                    if value.count > 160 {
                        query = String(value.prefix(160))
                    }
                }
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 16))
                        .foregroundStyle(theme.tertiary)
                        .frame(width: 28, height: 28)
                        .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("清除搜索")
            }
        }
        .task {
            await Task.yield()
            if !Task.isCancelled {
                focused = true
            }
        }
    }
}
