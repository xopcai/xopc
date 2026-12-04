// swiftlint:disable file_length
import AVFoundation
import SwiftUI
import UIKit

// swiftlint:disable:next type_body_length
struct AppRootView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @State private var appState = AppState()
    @State private var push = MobilePush.shared
    @State private var realtimeVoiceCall = RealtimeVoiceCall()
    @State private var projectChat = ProjectChatPresentation()
    @State private var assistantAgent = AssistantAgentState()
    @State private var unreadState = ConversationUnreadState()
    @State private var assistantReadTarget: AssistantReadTarget?
    @State private var sessionReadTarget: AssistantReadTarget?
    @State private var assistantWorking = false
    @State private var hasPendingRecording = false
    @State private var settingsPresented = false
    @State private var explorePresented = false
    @State private var tabEditorRequest: BottomTabEditorRequest?
    @State private var sidebarOpen = false
    @State private var composerFocused = false
    @State private var keyboardVisible = false
    @State private var bottomSafeAreaInset: CGFloat = 0
    @State private var actionPanelVisible = false
    @State private var homeRetry = 0
    @State private var pendingAttention = 0
    @State private var defaultAgentID = "main"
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
        Group {
            if appState.gatewayConfiguration.token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                GatewayProfileEditor(
                    onPair: appState.pairGateway,
                    canCancel: false,
                    onManage: appState.gatewayProfiles.isEmpty ? nil : { settingsPresented = true }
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
        .onChange(of: appState.gatewayConfiguration) { music.validateScope(appState.gatewayConfiguration) }
        .onChange(of: unreadState.spacesSyncRevision) { _, _ in
            Task { await appState.refreshSpaces() }
        }
        .modifier(VoiceCallPresentation(call: realtimeVoiceCall, active: !linkedProjectChat))
        .sheet(isPresented: $settingsPresented) {
            GatewayProfilesView(
                profiles: appState.gatewayProfiles,
                activeProfileID: appState.activeGatewayProfileID,
                storageError: appState.connectionStorageError,
                onPair: appState.pairGateway,
                onRefresh: appState.refreshGatewayProfile,
                onActivate: appState.activateGatewayProfile,
                onRename: appState.renameGatewayProfile,
                onRemove: appState.removeGatewayProfile
            )
            .mobileSheetPreset(.large)
        }
        .sheet(isPresented: $explorePresented) {
            ExploreCenterSheet(
                disclosure: appState.workspaceDisclosure,
                visibleTabCount: appState.visibleBottomTabs.count,
                onSelectPreset: { preset in
                    Task { await appState.applyDisclosurePreset(preset) }
                },
                onToggleModule: { module, visible in
                    Task { await appState.setDisclosureModuleVisible(module, visible: visible) }
                },
                onManageBottomTabs: {
                    tabEditorRequest = BottomTabEditorRequest()
                },
                onNavigate: { route in
                    leaveLinkedProject()
                    navigateFromSidebar(route)
                }
            )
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
        .sheet(item: Binding(get: {
            if case .route("tasks", _) = messageLinks.destination {
                return nil
            }
            return messageLinks.destination
        }, set: { messageLinks.destination = $0 })) { link in
            ChatMessageLinkDestination(link: link, appState: appState, router: messageLinks, defaultAgentID: defaultAgentID)
                .mobileSheetPreset(.large)
                .modifier(ChatSidebarPresentation(isOpen: linkedProjectChat && projectChat.sidebarOpen,
                                                  canOpenBySwipe: false, onSetOpen: setSidebar) { sidebar })
                .modifier(VoiceCallPresentation(call: realtimeVoiceCall, active: linkedProjectChat))
        }
        .fullScreenCover(item: Binding(get: {
            if case .route("tasks", _) = messageLinks.destination {
                return messageLinks.destination
            }
            return nil
        }, set: { messageLinks.destination = $0 })) { link in
            ChatMessageLinkDestination(link: link, appState: appState, router: messageLinks, defaultAgentID: defaultAgentID)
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
        .task(id: appState.activeGatewayProfileID) {
            await push.restore(appState.gatewayConfiguration)
        }
        .task(id: push.token) {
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
        .onChange(of: scenePhase) {
            Task {
                await DeviceEndpointPool.shared.notifyAppLifecycle(
                    active: scenePhase == .active,
                    background: scenePhase == .background
                )
            }
            if scenePhase == .active {
                Task {
                    await appState.refreshGatewayOnForeground()
                    await push.restore(appState.gatewayConfiguration)
                }
                Task { await realtimeVoiceCall.resumeAfterInterruption() }
            } else if scenePhase == .background {
                music.checkpoint()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            keyboardVisible = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardVisible = false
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
        .environment(\.mobileTheme, mobileTheme)
        .environment(projectChat)
        .environment(realtimeVoiceCall)
        .tint(mobileTheme.action)
        .foregroundStyle(mobileTheme.foreground)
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
            || explorePresented
            || tabEditorRequest != nil
            || messageLinks.destination != nil
            || music.expanded
            || (realtimeVoiceCall.phase != .idle && realtimeVoiceCall.expanded)
    }

    private var showBottomTabBar: Bool {
        appState.activeStack.isEmpty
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

    private var homeShell: some View {
        ZStack {
            tabStack(for: .ada) { adaRootContainer }
            tabStack(for: .conversations) { conversationsRoot }
            tabStack(for: .workbench) { workbenchRoot }
            tabStack(for: .notes) { notesRoot }
            tabStack(for: .library) { libraryRoot }
            ForEach(appState.pinnedSpaceTabs, id: \.self) { spaceTab in
                if case let .pinnedSpace(extensionID) = spaceTab,
                   let space = appState.space(forExtensionID: extensionID)
                {
                    tabStack(for: spaceTab) {
                        SpaceContainerView(
                            space: space,
                            configuration: appState.gatewayConfiguration,
                            buildTracker: appState.spaceBuildTracker,
                            onRefreshSpaces: { await appState.refreshSpaces() },
                            isPinnedTabRoot: true,
                            tabBarInset: showBottomTabBar ? 76 + tabBarBottomPadding : 0,
                            onOpenSidebar: { setSidebar(true) },
                            onBack: nil,
                            onOpenHub: { appState.push(.spacesHub, in: spaceTab) },
                            isPinnedToBottomBar: true,
                            onToggleBottomPin: {
                                toggleSpaceBottomPin(space)
                            },
                            onEditBottomTabs: {
                                tabEditorRequest = BottomTabEditorRequest(initialSelectedTab: spaceTab)
                            }
                        )
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if showsShellMusicDock || showBottomTabBar {
                VStack(spacing: 0) {
                    if showsShellMusicDock {
                        GeneratedMusicDock(playback: music)
                    }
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
                            pendingAttention: pendingAttention,
                            hasPendingRecording: hasPendingRecording,
                            bottomPadding: tabBarBottomPadding,
                            onSelect: { tab in
                                appState.switchTab(tab)
                            },
                            onLongPressTab: { tab in
                                tabEditorRequest = BottomTabEditorRequest(initialSelectedTab: tab == .ada ? nil : tab)
                            }
                        )
                    }
                }
            }
        }
        .ignoresSafeArea(.container, edges: showBottomTabBar ? .bottom : [])
        .overlay(alignment: .top) {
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
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { bottomSafeAreaInset = $0 }
        .modifier(ChatSidebarPresentation(isOpen: sidebarPresented && !linkedProjectChat, canOpenBySwipe: canDragSidebar,
                                          onSetOpen: setSidebar) { sidebar })
        .background(mobileTheme.canvas.ignoresSafeArea())
        .task(id: unreadRealtimeKey) {
            guard scenePhase == .active else { return }
            let configuration = appState.gatewayConfiguration
            guard !configuration.token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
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
            guard load.foreground else { return }
            await unreadState.acknowledgeIfViewed(
                using: load.configuration,
                viewedAssistant: load.viewed,
                viewedSession: activeSessionReadTarget
            )
        }
        .task(id: sessionReadAckKey) {
            guard scenePhase == .active, let viewed = activeSessionReadTarget else { return }
            await unreadState.acknowledgeIfViewed(
                using: appState.gatewayConfiguration,
                viewedAssistant: assistantUnreadLoad.viewed,
                viewedSession: viewed
            )
        }
        .task(id: SidebarAttentionLoad(configuration: appState.gatewayConfiguration, language: language)) {
            let configuration = appState.gatewayConfiguration
            while !Task.isCancelled {
                await loadAttention(using: configuration)
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
            }
        }
        .task(id: PendingRecordingLoad(configuration: appState.gatewayConfiguration, active: scenePhase == .active)) {
            guard scenePhase == .active else { return }
            let configuration = appState.gatewayConfiguration
            let pending = try? await PendingVoiceNoteStore(gatewayURL: configuration.baseURL).load()
            guard !Task.isCancelled, configuration == appState.gatewayConfiguration else { return }
            hasPendingRecording = pending != nil
        }
        .task(id: appState.gatewayConfiguration) {
            await loadDefaultAgent(using: appState.gatewayConfiguration)
        }
        .task(id: HomeChatLoad(configuration: appState.gatewayConfiguration,
                               needsSelection: appState.assistantConversation == nil, retry: homeRetry))
        {
            let configuration = appState.gatewayConfiguration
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
            do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            let configuration = appState.gatewayConfiguration
            async let agents: Void = loadDefaultAgent(using: configuration)
            await loadAttention(using: configuration)
            await agents
        }
        .onChange(of: ComposerDraftStore.accountScope(appState.gatewayConfiguration)) {
            setSidebar(false)
            pendingAttention = 0
            assistantWorking = false
            hasPendingRecording = false
            assistantReadTarget = nil
            sessionReadTarget = nil
            unreadState.reset(for: appState.gatewayConfiguration)
            defaultAgentID = "main"
        }
    }

    @ViewBuilder
    private func tabStack(for tab: MobileTab, @ViewBuilder root: () -> some View) -> some View {
        let isSelected = appState.selectedTab == tab
        NavigationStack(path: appState.pathBinding(for: tab)) {
            root()
                .navigationDestination(for: HomeDestination.self) { route in
                    destination(route, in: tab)
                }
        }
        .opacity(isSelected ? 1 : 0)
        .allowsHitTesting(isSelected)
        .accessibilityHidden(!isSelected)
        .zIndex(isSelected ? 1 : 0)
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
            onStartConversation: appState.startConversation,
            onStartScopedConversation: appState.startScopedConversation,
            onConversationUpdated: appState.updateAssistantConversation,
            onOpenConversation: { target in
                appState.openOrdinaryConversation(target)
                appState.sessionPromotionRevision += 1
            },
            onOpenSettings: { settingsPresented = true },
            onInputFocusChanged: { focused in
                if isAdaRootActive || !focused {
                    composerFocused = focused
                }
            },
            bottomComposerSpacing: showBottomTabBar ? 8 : 4,
            scrollToLatestToken: appState.retapRevision(for: .ada),
            onRunningStateChanged: { assistantWorking = $0 },
            onOpenSidebar: { setSidebar(true) },
            onOpenProgress: { appState.switchTab(.workbench) },
            onOpenAssistantOverview: { appState.push(.assistantOverview(allowsConversationSharing: $0), in: .ada) },
            onOpenAssistantTask: { appState.openTaskChat(taskID: $0, in: .ada) },
            onConversationUnavailable: { _ in },
            onAssistantReadTargetChanged: { assistantReadTarget = $0 },
            assistantUnread: assistantUnreadLoad.viewed == nil ? nil : unreadState.assistantItem(using: configuration)?.asAssistantUnreadSnapshot,
            pendingAttention: pendingAttention,
            sidebarOpen: sidebarOpen,
            homeChatError: assistantAgent.errorMessage,
            onRetryHomeChat: { homeRetry += 1 },
            onActionPanelVisibilityChanged: { shown in
                if isAdaRootActive || !shown {
                    actionPanelVisible = shown
                }
            },
            externalIntake: appState.externalIntake,
            onExternalIntakeFinished: appState.externalIntakeFinished
        ) { composer in composer }
    }

    private var conversationsRoot: some View {
        let configuration = appState.gatewayConfiguration
        return ConversationsView(
            configuration: configuration,
            onSelect: { conversation in
                appState.openOrdinaryConversation(ConversationSelection(summary: conversation))
            },
            onStartNew: startNew,
            onStartWithAgent: { agentID in
                setSidebar(false)
                appState.startConversation(agentId: agentID)
            },
            onStartProjectAgent: { project, agentID in
                setSidebar(false)
                appState.openOrdinaryConversation(.projectDraft(project: project, executionMode: "local", agentId: agentID))
            },
            assistantConversationID: assistantAgent.record(using: configuration)?.conversationId,
            onOpenSettings: { settingsPresented = true },
            onOpenSidebar: { setSidebar(true) },
            onOpenTaskChat: { taskID in
                appState.openTaskChat(taskID: taskID, in: .conversations)
            },
            retapToken: appState.retapRevision(for: .conversations),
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
                Task {
                    await unreadState.markAllOrdinaryRead(using: configuration)
                }
            },
            onDelete: handleConversationDeleted
        )
    }

    private var workbenchRoot: some View {
        let configuration = appState.gatewayConfiguration
        return WorkPagesView(
            configuration: configuration,
            initialPage: .progress,
            isTabActive: appState.selectedTab == .workbench && appState.path(for: .workbench).isEmpty,
            retapToken: appState.retapRevision(for: .workbench),
            onOpenSidebar: { setSidebar(true) },
            onNavigate: { route in appState.push(route, in: .workbench) },
            onOpenConversation: appState.openConversation
        ) {
            appState.switchTab(.library)
        }
    }

    private var notesRoot: some View {
        NotesView(
            configuration: appState.gatewayConfiguration,
            onOpenConversation: appState.openConversation,
            onOpenSidebar: { setSidebar(true) },
            retapToken: appState.retapRevision(for: .notes),
            onPendingVoiceNoteChanged: { hasPendingRecording = $0 }
        )
    }

    private var libraryRoot: some View {
        let configuration = appState.gatewayConfiguration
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
            retapToken: appState.retapRevision(for: .library)
        )
    }

    private var unreadRealtimeKey: String {
        "\(ComposerDraftStore.accountScope(appState.gatewayConfiguration))|\(scenePhase == .active)"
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
    @ViewBuilder private func destination(_ route: HomeDestination, in tab: MobileTab) -> some View {
        let configuration = appState.gatewayConfiguration
        switch route {
        case let .sessionChat(sessionRoute):
            sessionChatScreen(route: sessionRoute, in: tab)
        case .conversations, .conversationSearch:
            ConversationsView(
                configuration: configuration,
                onSelect: { conversation in
                    appState.openFromSearch(ConversationSelection(summary: conversation))
                },
                onStartNew: startNew,
                onStartWithAgent: { agentID in
                    setSidebar(false)
                    appState.startConversation(agentId: agentID)
                },
                onStartProjectAgent: { project, agentID in
                    setSidebar(false)
                    appState.openOrdinaryConversation(.projectDraft(project: project, executionMode: "local", agentId: agentID))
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
                    Task {
                        await unreadState.markAllOrdinaryRead(using: configuration)
                    }
                },
                onDelete: handleConversationDeleted
            )
        case .progress:
            WorkPagesView(
                configuration: configuration,
                initialPage: .progress,
                isTabActive: appState.selectedTab == tab && appState.path(for: tab).last == .progress,
                onNavigate: { appState.push($0, in: tab) },
                onOpenConversation: appState.openConversation
            ) {
                appState.switchTab(.library)
            }
        case .projects:
            WorkPagesView(
                configuration: configuration,
                initialPage: .projects,
                isTabActive: appState.selectedTab == tab && appState.path(for: tab).last == .projects,
                onNavigate: { appState.push($0, in: tab) },
                onOpenConversation: appState.openConversation
            ) {
                appState.switchTab(.library)
            }
        case .automations:
            AutomationsView(configuration: configuration, onOpenConversation: appState.openConversation)
        case .notes:
            NotesView(configuration: configuration, onOpenConversation: appState.openConversation)
        case .library:
            SpaceLibraryView(configuration: configuration, onOpenSource: { source in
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
            })
        case .spacesHub:
            SpacesHubView(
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
            )
        case let .spaceDetail(extensionID):
            if let space = appState.space(forExtensionID: extensionID) {
                let isPinned = appState.spacesLayout.mobilePins.contains { $0.extensionId == space.extensionId }
                SpaceContainerView(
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
                    }
                )
            } else {
                Text("未找到该空间")
                    .foregroundStyle(mobileTheme.secondary)
            }
        case let .taskDetail(taskID), let .notificationTask(taskID):
            TaskConversationView(configuration: configuration, taskID: taskID, opensDetails: true) { nextTaskID in
                appState.openTaskChat(taskID: nextTaskID, in: tab)
            }
        case let .taskChat(taskID), let .libraryTask(taskID):
            TaskConversationView(configuration: configuration, taskID: taskID) { nextTaskID in
                appState.openTaskChat(taskID: nextTaskID, in: tab)
            }
        case let .projectDetail(projectID):
            ProjectDetailView(configuration: configuration, projectID: projectID, onOpenConversation: appState.openConversation)
        case let .automationDetail(automationID):
            AutomationDetailView(configuration: configuration, automationID: automationID, onOpenConversation: appState.openConversation)
        case let .noteDetail(noteID):
            NoteDetailView(configuration: configuration, noteID: noteID, onOpenConversation: appState.openConversation)
        case .files:
            FilesView(configuration: configuration)
        case let .libraryAutomationRun(runID):
            AutomationRunDetailView(configuration: configuration, runID: runID,
                                    initialRun: nil, onOpenConversation: appState.openConversation)
        case .aboutYou:
            UserUnderstandingView(configuration: configuration)
        case .userGoals:
            UserGoalsView(configuration: configuration)
        case .shareCenter:
            ShareCenterView(configuration: configuration)
        case let .capabilities(initialCategory):
            CapabilitiesView(configuration: configuration, assistant: assistantAgent.record(using: configuration),
                             initialCategory: initialCategory,
                             onOpenAgent: { id, isAssistant in
                                 if isAssistant {
                                     Task { await openAssistant(navigateToAda: true) }
                                 } else {
                                     appState.startConversation(agentId: id)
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
                             onPairDevice: { settingsPresented = true })
        case let .assistantOverview(allowsConversationSharing):
            if let agent = assistantAgent.record(using: configuration),
               let conversation = appState.assistantConversation, conversation.id == agent.conversationId
            {
                AssistantOverview(configuration: configuration, agent: agent, conversation: conversation,
                                  attention: pendingAttention,
                                  allowsConversationSharing: allowsConversationSharing,
                                  onEdit: { updated in
                                      assistantAgent.applyProfile(updated, using: configuration)
                                      appState.syncAssistant(updated)
                                  },
                                  onModelSaved: appState.updateAssistantConversation,
                                  onOpenConversation: appState.openConversation)
            }
        case let .settingsSection(section):
            SettingsSectionView(configuration: configuration, section: section)
        case .settings:
            AppSettingsView(configuration: configuration,
                            gatewayName: appState.gatewayProfiles.first { $0.id == appState.activeGatewayProfileID }?.name ?? "Gateway",
                            onOpenGatewaySettings: { settingsPresented = true },
                            assistant: assistantAgent.record(using: configuration),
                            assistantBusy: assistantAgent.isLoading || assistantAgent.isOpening,
                            assistantError: assistantAgent.errorMessage,
                            onOpenAssistant: { Task { await openAssistant(navigateToAda: true) } },
                            onAssistantSaved: { updated in
                                assistantAgent.applyProfile(updated, using: configuration)
                                appState.syncAssistant(updated)
                            })
        }
    }

    private func sessionChatScreen(route: SessionChatRoute, in tab: MobileTab) -> some View {
        let configuration = appState.gatewayConfiguration
        let conversation = appState.sessionConversation(for: route)
        let isTopOfActiveTab = appState.selectedTab == tab && appState.path(for: tab).last == .sessionChat(route)
        return AssistantView(
            configuration: configuration,
            isActive: isTopOfActiveTab,
            realtimeVoiceCall: realtimeVoiceCall,
            conversation: conversation,
            assistantRecord: nil,
            onStartConversation: { agentID in
                appState.replaceTopSessionChat(.draft(agentId: agentID), in: tab)
            },
            onStartScopedConversation: { project, mode, agentID in
                let draft: ConversationSelection = project.map {
                    .projectDraft(project: $0, executionMode: mode, agentId: agentID)
                } ?? .draft(agentId: agentID)
                appState.replaceTopSessionChat(draft, in: tab)
            },
            onConversationUpdated: { updated in
                let sourceID = conversation?.id ?? updated.id
                appState.promoteSessionDraftInPlace(draftID: sourceID, to: updated)
                appState.updateSessionConversation(updated, for: route)
            },
            onOpenConversation: { target in
                appState.replaceTopSessionChat(target, in: tab)
                appState.sessionPromotionRevision += 1
            },
            onOpenSettings: { settingsPresented = true },
            onInputFocusChanged: { _ in },
            bottomComposerSpacing: 4,
            backAccessibilityID: "session-chat-back",
            showsSessionConversationTitle: true,
            onBack: { appState.pop(in: tab) },
            onConversationUnavailable: { id in
                guard configuration == appState.gatewayConfiguration else { return }
                appState.conversationUnavailable(id)
            },
            onSessionReadTargetChanged: { target in
                if target != nil || sessionReadTarget?.conversationID == conversation?.id {
                    sessionReadTarget = target
                }
            },
            sessionUnread: conversation.flatMap { unreadState.unreadSnapshot(for: $0.id, using: configuration) },
            sidebarOpen: sidebarOpen,
            externalIntake: appState.externalIntake,
            onExternalIntakeFinished: appState.externalIntakeFinished
        ) { composer in composer }
            .toolbar(.hidden, for: .navigationBar)
    }

    private var sidebar: some View {
        ChatSidebarView(
            onClose: { setSidebar(false) },
            onNavigate: { route in
                leaveLinkedProject()
                navigateFromSidebar(route)
            },
            onNew: {
                leaveLinkedProject()
                startNew()
            },
            spaces: appState.spaces,
            pinnedSpaceIDs: Set(appState.pinnedSpaceTabs.compactMap { tab in
                if case let .pinnedSpace(extID) = tab {
                    return extID
                }
                return nil
            }),
            activeScheduledSpaceIDs: appState.resolvedMobileTabLayout.activeScheduledSpaceIDs,
            relocatedCoreTabs: appState.relocatedCoreTabs,
            selectedTab: appState.selectedTab,
            conversationsUnread: unreadState.conversationsTotal(using: appState.gatewayConfiguration),
            conversationsWorking: unreadState.conversationsWorking(using: appState.gatewayConfiguration),
            pendingAttention: pendingAttention,
            hasPendingRecording: hasPendingRecording,
            disclosure: appState.workspaceDisclosure,
            onOpenSpace: { space in
                leaveLinkedProject()
                setSidebar(false)
                appState.openSpace(extensionID: space.extensionId)
            },
            onManageBottomTabs: {
                leaveLinkedProject()
                setSidebar(false)
                tabEditorRequest = BottomTabEditorRequest()
            },
            onOpenExplore: {
                leaveLinkedProject()
                setSidebar(false)
                explorePresented = true
            }
        )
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
        case .workbench: "workbench"
        case .notes: "notes"
        case .library: "library"
        case let .pinnedSpace(spaceID): "space:\(spaceID)"
        }
    }

    private static func mobileTab(fromWireName name: String) -> MobileTab? {
        switch name {
        case "ada": .ada
        case "conversations": .conversations
        case "workbench": .workbench
        case "notes": .notes
        case "library": .library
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

    private func handleConversationDeleted(_ id: String) {
        appState.conversationUnavailable(id)
    }

    private func openMobilePush(_ route: String) async {
        guard scenePhase == .active else { return }
        guard let click = MobilePushClick.decode(route),
              let profile = appState.gatewayProfiles.first(where: {
                  GatewayPairingService.shared.gatewayID(profileID: $0.id) == click.gatewayId
              }) else { push.forget(route); return }
        if appState.activeGatewayProfileID != profile.id {
            guard appState.activateGatewayProfile(id: profile.id) else { return }
        }
        let configuration = appState.gatewayConfiguration
        do {
            let target = try await push.acknowledge(click.eventId, using: configuration)
            guard !Task.isCancelled, appState.activeGatewayProfileID == profile.id else { return }
            defer { push.forget(route) }
            guard let target else { return }
            setSidebar(false)
            openMobilePushTarget(target)
        } catch GatewayClientError.http(statusCode: 404, message: _) {
            push.forget(route)
        } catch {}
    }

    private func openMobilePushTarget(_ target: MobilePushTarget) {
        let configuration = appState.gatewayConfiguration
        let assistantID = assistantAgent.record(using: configuration)?.conversationId
        appState.openPushTarget(target, assistantConversationID: assistantID, defaultAgentID: defaultAgentID)
        if target.kind == "chat" || target.kind == "work_discovery",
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

    private func startNew() {
        setSidebar(false)
        appState.startConversation(agentId: defaultAgentID)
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

    private var sidebarPresented: Bool {
        sidebarOpen || projectChat.sidebarOpen
    }

    private func leaveLinkedProject() {
        if linkedProjectChat {
            messageLinks.destination = nil
        }
    }

    private func setSidebar(_ open: Bool) {
        sidebarOpen = open && projectChat.conversationID == nil
        projectChat.sidebarOpen = open && projectChat.conversationID != nil
    }

    private var canDragSidebar: Bool {
        appState.activeStack.isEmpty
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
    }

    private func loadAttention(using configuration: GatewayConfiguration) async {
        let resolvedLocale = (AppLanguage(rawValue: language) ?? .system).locale
        if let home = try? await GatewayClient(configuration: configuration).fetchHome(locale: resolvedLocale.identifier),
           !Task.isCancelled, configuration == appState.gatewayConfiguration
        {
            pendingAttention = home.needsUser.count
        }
    }
}

private struct HomeChatLoad: Hashable {
    let configuration: GatewayConfiguration
    let needsSelection: Bool
    let retry: Int
}

private struct SidebarAttentionLoad: Hashable {
    let configuration: GatewayConfiguration
    let language: String
}

private struct PendingRecordingLoad: Hashable {
    let configuration: GatewayConfiguration
    let active: Bool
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
            .overlay(alignment: .top) {
                if active, call.phase != .idle, !call.expanded {
                    RealtimeVoiceMiniBar(call: call)
                        .padding(.top, 58)
                        .zIndex(10)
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
