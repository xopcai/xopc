import PhotosUI
import SwiftUI

// swiftlint:disable file_length
// swiftlint:disable:next type_body_length
struct AssistantView<Dock: View>: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let isActive: Bool
    let realtimeVoiceCall: RealtimeVoiceCall
    let conversation: ConversationSelection?
    let assistantRecord: AssistantRecord?
    let onStartConversation: (String) -> Void
    let onStartScopedConversation: (ProjectRecord?, String?, String) -> Void
    let onConversationUpdated: (ConversationSelection) -> Void
    var onOpenConversation: ((ConversationSelection) -> Void)?
    var onStartInheritedConversation: ((String, String?, String?) -> Void)?
    let onOpenSettings: () -> Void
    let onInputFocusChanged: (Bool) -> Void
    var showsFloatingHeader = true
    var rootChat = false
    var bottomComposerSpacing: CGFloat = 4
    var backAccessibilityID = "project-chat-close"
    var showsSessionConversationTitle = true
    var scrollToLatestToken = 0
    var onRunningStateChanged: ((Bool) -> Void)?
    var onBack: (() -> Void)?
    var onOpenSidebar: (() -> Void)?
    var onOpenTasks: () -> Void = {}
    var onOpenAssistantOverview: (Bool) -> Void = { _ in }
    var onOpenAssistantTask: (String) -> Void = { _ in }
    var onConversationUnavailable: (String) async -> Void = { _ in }
    var onAssistantReadTargetChanged: (AssistantReadTarget?) -> Void = { _ in }
    var assistantUnread: AssistantUnreadSnapshot?
    var onSessionReadTargetChanged: (AssistantReadTarget?) -> Void = { _ in }
    var sessionUnread: AssistantUnreadSnapshot?
    var sidebarOpen = false
    var homeChatError: String?
    var onRetryHomeChat: () -> Void = {}
    var onActionPanelVisibilityChanged: (Bool) -> Void = { _ in }
    var sessionActionsRequest = 0
    var messageSearchRequest = 0
    var automationSetup = false
    var externalReadAloudOwner: UUID?
    var externalIntake: ExternalIntakeBatch?
    var onExternalIntakeFinished: (UUID, String?) -> Void = { _, _ in }
    var pendingDraftHandoff: AssistantDraftHandoff?
    var onConsumeDraftHandoff: (UUID) -> Void = { _ in }
    let bottomDock: (AssistantComposer) -> Dock

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(BrowserLiveStore.self) private var browserLive: BrowserLiveStore?
    @AppStorage(ChatAppearance.collapseLongMessagesKey) private var collapseLongMessages = ChatAppearance.defaultCollapseLongMessages

    @FocusState private var composerFocused: Bool
    @State private var externalCaretRequest: ComposerCaretRequest?
    @State var state = AssistantState()
    @State var outbox = ChatOutbox.shared
    @State var draft = ""
    @State var composerDraftScope: String?
    @State var intakeReceipts: [UUID] = []
    @State var composerSaveTask: Task<Void, Never>?
    @State var attachments: [MessageAttachment] = []
    @State var references: [ContextReference] = []
    @State var attachmentError: String?
    @State private var showingPhotoPicker = false
    @State var importingChatPhotos = false
    @State private var showingFilePicker = false
    @State private var showingCameraPicker = false
    @State private var voiceMode = false
    @State private var showingReferencePicker = false
    @State private var referenceKind = ContextReferenceKind.note
    @State private var isActionPanelExpanded = false
    @State private var showingSessionActions = false
    @State private var sessionSheetDestination: AssistantSheetDestination = .actions
    @State private var options = AssistantOptionsState()
    @State private var draftProjectName: String?
    @State private var sharingConversation = false
    @State private var showingAgentPicker = false
    @State private var selectedPickerAgent: String?
    @State private var selectedPickerProjectAgent: (ProjectRecord, String)?
    @State private var searchAfterOptions = false
    @State private var scheduleAfterOptions = false
    @State private var showingMessageSearch = false
    @State private var scheduleSheetPresentation: ChatScheduleSheetPresentation?
    private let readAloud = ChatReadAloud.shared
    @State private var readAloudOwner = UUID()
    private var activeReadAloudOwner: UUID {
        externalReadAloudOwner ?? readAloudOwner
    }

    @State private var assistantAudio = AssistantAudioAutoplay()
    @State private var generatedMedia = GeneratedMediaState()
    @State private var presentedGeneratedVideo: GeneratedMediaCard?
    private let music = GeneratedMusicPlayback.shared
    @State private var visibleMusicCardIDs: Set<String> = []
    @State private var browserActivityCardVisible = false
    @State private var startingVoice = false
    @State private var voiceStartError: String?
    @State private var voiceMaterializationIDs: [String: String] = [:]
    @State private var isAtBottom = true
    @State private var pendingStart: PendingConversationStart?
    @State private var pendingHandoffAgentID: String?
    @State private var handoffSubmitting = false
    @State private var handoffError: String?
    @State private var timelineHeight: CGFloat = 0
    @State private var chatTopInset: CGFloat = 0
    @State private var assistantHeaderHeight: CGFloat = 0
    @State private var ordinaryHeaderHeight: CGFloat = 0
    @State private var positionedTimeline = false
    @State private var timelineRevealed = false
    @State private var timelineConversationID: String?
    @State private var readingHistory = ChatReadingHistory()
    @State private var timelineScrollCommands = ChatTimelineScrollCommands()
    @State private var stickyMusicHeight: CGFloat = 0
    @State private var followingBottom = true
    @State private var showJumpBottom = false
    @State private var bottomJumpID: UUID?
    @State private var userScrollingMessages = false

    @State private var desktopChatTarget: DesktopChatTarget?
    @State private var sideChats = SideChatStore.shared
    @State private var desktopTargetRetry = 0
    @State private var chatConnectionPhase: ChatConnectionPhase = .reconnecting
    @State private var chatConnectionNoticeStage = 0
    @State private var chatConnectionRetry = 0
    @State private var syncRetrySeconds = 2

    var canSendOnChatConnection: Bool {
        chatConnectionPhase == .connected
    }

    var queueConversation: ConversationSelection? {
        guard let conversation else { return nil }
        if conversation.isDraft {
            return conversation
        }
        guard let transcript = state.historyTranscriptID(for: conversation), !transcript.isEmpty else { return nil }
        return conversation.materialized(transcriptId: transcript)
    }

    var queueAccount: String {
        ComposerDraftStore.accountScope(configuration)
    }

    var queuedHere: [QueuedChatInput] {
        (outbox.items[queueAccount] ?? []).filter { $0.conversation.id == conversation?.id }
    }

    private var chatConnectionObservation: ChatConnectionObservationKey {
        .init(
            configuration: configuration,
            active: isActive && scenePhase != .background && conversation != nil && configuration.isUsableForNetwork
        )
    }

    @State private var reselectingDesktop = false
    @State private var backgroundPauseTask: Task<Void, Never>?
    @State private var conversationSuspendedInBackground = false
    @State private var timestampReferenceDate = Date()
    @State var starterDeck = ChatStarterDeckController()

    var body: some View {
        chatBody
            .onChange(of: scenePhase) { _, phase in
                if phase == .active {
                    timestampReferenceDate = Date()
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)) { _ in
                timestampReferenceDate = Date()
            }
            .task(id: desktopTargetObservationKey) { await observeDesktopTarget() }
            .task(id: browserLiveObservationKey) {
                if isActive, scenePhase == .active, let conversation, !conversation.isDraft {
                    browserLive?.observeConversation(conversation.id, activeRun: state.isRunActive)
                }
            }
            .onChange(of: state.isRunActive, initial: true) { onRunningStateChanged?(state.isRunActive) }
            .onChange(of: assistantReadTarget, initial: true) { onAssistantReadTargetChanged(assistantReadTarget) }
            .onChange(of: sessionReadTarget, initial: true) { onSessionReadTargetChanged(sessionReadTarget) }
            .task(id: unreadHistoryToLoad) {
                guard unreadHistoryToLoad != nil, let conversation else { return }
                await state.refreshUnreadHistory(conversation, using: GatewayClient(configuration: configuration))
            }
            .onDisappear {
                onSessionReadTargetChanged(nil)
            }
    }

    private var assistantReadTarget: AssistantReadTarget? {
        guard isActive, !showingMessageSearch, let conversation, !conversation.isDraft,
              assistantRecord?.conversationId == conversation.id, state.isCurrentConversation(conversation.id),
              !state.isLoadingHistory, state.errorMessage == nil,
              let transcriptID = state.historyTranscriptID(for: conversation) else { return nil }
        return AssistantReadTarget(conversationID: conversation.id, transcriptID: transcriptID,
                                   lastSeq: state.loadedHistorySeq ?? 0)
    }

    private var sessionReadTarget: AssistantReadTarget? {
        guard isActive, !showingMessageSearch, let conversation, !conversation.isDraft,
              assistantRecord?.conversationId != conversation.id, state.isCurrentConversation(conversation.id),
              !state.isLoadingHistory, state.errorMessage == nil,
              let transcriptID = state.historyTranscriptID(for: conversation) else { return nil }
        return AssistantReadTarget(conversationID: conversation.id, transcriptID: transcriptID,
                                   lastSeq: state.loadedHistorySeq ?? 0)
    }

    private var unreadHistoryToLoad: AssistantUnreadSnapshot? {
        if let viewed = assistantReadTarget, let assistantUnread, assistantUnread.unreadCount > 0,
           assistantUnread.conversationId == viewed.conversationID,
           assistantUnread.transcriptId != viewed.transcriptID || assistantUnread.lastSeq > viewed.lastSeq
        {
            return assistantUnread
        }
        if let viewed = sessionReadTarget, let sessionUnread, sessionUnread.unreadCount > 0,
           sessionUnread.conversationId == viewed.conversationID,
           sessionUnread.transcriptId != viewed.transcriptID || sessionUnread.lastSeq > viewed.lastSeq
        {
            return sessionUnread
        }
        return nil
    }

    private var desktopTargetObservationKey: String {
        "\(ComposerDraftStore.accountScope(configuration))|\(conversation?.id ?? "")|\(isActive && scenePhase == .active)|\(desktopTargetRetry)"
    }

    private var browserLiveObservationKey: String {
        "\(ComposerDraftStore.accountScope(configuration))|\(conversation?.id ?? "")|\(isActive && scenePhase == .active)|\(state.isRunActive)"
    }

    private var activeBrowserLiveStatus: BrowserPreviewStatus? {
        guard let conversation, !conversation.isDraft else { return nil }
        return browserLive?.status(for: conversation.id)
    }

    private func openBrowserLiveFromHeader() {
        guard let conversation, !conversation.isDraft, let browserLive else { return }
        if let status = activeBrowserLiveStatus, status.resolvedStatus == .needsUser, status.mode == .managed {
            browserLive.openTakeoverDirectly(conversationID: conversation.id, target: status)
        } else {
            browserLive.openViewer(conversationID: conversation.id, preferMiniPiP: false)
        }
    }

    private func observeDesktopTarget() async {
        desktopChatTarget = nil
        guard isActive, scenePhase == .active, let conversation, !conversation.isDraft else { return }
        let client = GatewayClient(configuration: configuration)
        while !Task.isCancelled {
            do {
                let response: GatewayEnvelope<DesktopChatTarget> = try await client
                    .request(path: "/api/endpoint-tools/targets/\(conversation.id)")
                guard !Task.isCancelled, let target = response.payload, target.deviceName != nil else { return }
                desktopChatTarget = target
                try await Task.sleep(for: .seconds(5))
            } catch { return }
        }
    }

    private func reselectDesktopTarget(_ endpointID: String) async {
        guard let conversation, !reselectingDesktop else { return }
        reselectingDesktop = true
        defer { reselectingDesktop = false }
        do {
            let _: IgnoredResponse = try await GatewayClient(configuration: configuration)
                .request(path: "/api/endpoint-tools/targets/\(conversation.id)", method: "PUT",
                         body: JSONEncoder().encode(DesktopChatTargetSelection(endpointId: endpointID)))
        } catch {}
        desktopTargetRetry += 1
    }

    private var desktopTargetNeedsAttention: Bool {
        guard let state = desktopChatTarget?.deviceState else { return false }
        return state == "offline" || state == "authorization_required" || state == "reselect"
    }

    @ViewBuilder
    private func desktopTargetBadge(_ target: DesktopChatTarget, name: String) -> some View {
        let label = AppLocalization.string("device_execution_target", locale: locale)
        let statusKey = switch target.deviceState {
        case "offline": "device_execution_offline"
        case "authorization_required": "device_execution_authorization"
        case "reselect": "device_execution_reselect"
        default: ""
        }
        let needsAttention = !statusKey.isEmpty
        let suffix = statusKey.isEmpty ? "" : " · " + AppLocalization.string(statusKey, locale: locale)
        let title = label + " · " + name + suffix
        Group {
            if let endpointID = target.reselectEndpointId {
                Button { Task { await reselectDesktopTarget(endpointID) } } label: {
                    Label(title, systemImage: "laptopcomputer")
                        .lineLimit(1)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(needsAttention ? mobileTheme.onAttention : mobileTheme.actionFg)
                        .padding(.horizontal, 10).padding(.vertical, 6).frame(minHeight: 32)
                        .contentShape(Capsule())
                }
                .buttonStyle(MobilePressStyle(
                    radius: 16,
                    restingBackground: needsAttention ? mobileTheme.attention : mobileTheme.panel
                ))
                .disabled(reselectingDesktop || state.isRunActive || state.isSending)
                .accessibilityLabel(Text(verbatim: title)).accessibilityIdentifier("chat-execution-device")
            } else {
                Label(title, systemImage: "laptopcomputer")
                    .lineLimit(1)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(needsAttention ? mobileTheme.onAttention : mobileTheme.foreground)
                    .padding(.horizontal, 10).padding(.vertical, 6).frame(minHeight: 32)
                    .background(needsAttention ? mobileTheme.attention : mobileTheme.panel, in: Capsule())
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(verbatim: title)).accessibilityIdentifier("chat-execution-device")
            }
        }
    }

    private var showsDraftQuickSetup: Bool {
        showsFloatingHeader && !rootChat && !isAssistantConversation
            && conversation?.isDraft == true && state.messages.isEmpty
    }

    private var canOpenSideChat: Bool {
        showsFloatingHeader && !isAssistantConversation && conversation?.isDraft == false
    }

    private var sessionSideChats: [SideChatView] {
        guard canOpenSideChat else { return [] }
        return sideChats.items(for: conversation?.id)
    }

    private var ownsSideChatSheet: Bool {
        guard isActive, canOpenSideChat, sideChats.sheetPresented, let openID = sideChats.openID else {
            return false
        }
        if let item = sideChats.item(for: openID), !item.parentConversationId.isEmpty {
            return item.parentConversationId == conversation?.id
        }
        return true
    }

    private var ownsSideChatQuotaSheet: Bool {
        isActive && canOpenSideChat && sideChats.quotaSheetPresented
    }

    private var activeStarterContextBinding: MobileChatStarterContextBinding? {
        guard isEmptyChatEligibleForStarters else { return nil }
        return starterDeck.activeContextBinding
    }

    private var showsBottomContextCollar: Bool {
        guard showsFloatingHeader, !isAssistantConversation else { return false }
        let hasStarterContext = activeStarterContextBinding != nil
        let hasSideChats = !sessionSideChats.isEmpty
        let hasContent = chatContextStrip != nil
            || hasStarterContext
            || hasSideChats
            || desktopChatTarget?.deviceName != nil
            || showsDraftQuickSetup
        guard hasContent else { return false }
        let hasAttention = chatContextStrip?.needsAttention == true
            || desktopTargetNeedsAttention
            || (hasSideChats && sideChats.hasAttention(for: conversation?.id))
        return !composerFocused || hasAttention || hasStarterContext
    }

    @ViewBuilder
    private var composerContextChips: some View {
        if let starterBinding = activeStarterContextBinding {
            ChatStarterContextChip(binding: starterBinding) {
                MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                    starterDeck.dismissFocusedContextChip()
                }
            }
        }
        if let contextStrip = chatContextStrip {
            ChatContextStripButton(model: contextStrip) {
                sessionSheetDestination = .context
                showingSessionActions = true
            }
        } else if showsDraftQuickSetup, !composerFocused {
            DraftQuickSetupChips(
                configuration: configuration,
                agent: currentAgent,
                agentName: currentAgentName,
                modelLabel: currentModelSubtitle,
                projectTitle: currentProjectTitle,
                onSelectAgent: { showingAgentPicker = true },
                onSelectModel: {
                    sessionSheetDestination = .model
                    showingSessionActions = true
                },
                onSelectProject: {
                    sessionSheetDestination = .project
                    showingSessionActions = true
                }
            )
        }
        ForEach(Array(sessionSideChats.enumerated()), id: \.element.id) { index, entry in
            sideChatCollarChip(entry, index: index)
        }
        if let target = desktopChatTarget, let name = target.deviceName {
            desktopTargetBadge(target, name: name)
        }
    }

    private func sideChatCollarChip(_ entry: SideChatView, index: Int) -> some View {
        let isEnded = sideChats.endedByID[entry.id] != nil
        let isUnread = sideChats.unreadIDs.contains(entry.id)
        return Button {
            composerFocused = false
            sideChats.open(entry.id, using: configuration)
        } label: {
            HStack(spacing: 6) {
                if entry.needsAttention {
                    Circle().fill(mobileTheme.warningForeground).frame(width: 6, height: 6)
                } else if entry.isRunning || isUnread {
                    Circle().fill(mobileTheme.action).frame(width: 6, height: 6)
                } else {
                    Image(systemName: "bubble.left.and.bubble.right")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(mobileTheme.secondary)
                }
                Text(SideChatPresentation.pillTitle(for: entry, locale: locale, emptyOrdinal: index + 1, maxChars: 10))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(entry.needsAttention ? mobileTheme.warningForeground
                        : entry.isRunning ? mobileTheme.action
                        : isEnded ? mobileTheme.secondary : mobileTheme.foreground)
                    .lineLimit(1)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .frame(minHeight: 32)
            .background(entry.needsAttention ? mobileTheme.warningFill
                : entry.isRunning ? mobileTheme.accentSoft : mobileTheme.panel, in: Capsule())
        }
        .buttonStyle(.plain)
        .contextMenu { sideChatCollarMenu(entry, isEnded: isEnded) }
        .accessibilityIdentifier("chat-side-chat-chip-\(entry.id)")
    }

    @ViewBuilder
    private func sideChatCollarMenu(_ entry: SideChatView, isEnded: Bool) -> some View {
        Button(locale.language.languageCode?.identifier == "zh" ? "打开" : "Open",
               systemImage: "bubble.left.and.bubble.right")
        {
            sideChats.open(entry.id, using: configuration)
        }
        if !entry.isRunning, !isEnded, entry.messageCount > 0 {
            Button(locale.language.languageCode?.identifier == "zh" ? "保存为正式对话" : "Save as regular chat",
                   systemImage: "tray.and.arrow.down")
            {
                Task {
                    if let cid = await sideChats.promote(id: entry.id, using: configuration) {
                        onOpenConversation?(ConversationSelection.existing(
                            id: cid,
                            title: entry.preview ?? "Side chat",
                            agentId: entry.config.agentId,
                            projectId: conversation?.projectId
                        ))
                    }
                }
            }
        }
        Button(locale.language.languageCode?.identifier == "zh" ? "删除侧边对话" : "Delete side chat",
               systemImage: "trash", role: .destructive)
        {
            Task { _ = await sideChats.dispose(id: entry.id, using: configuration) }
        }
    }

    private var chatLayout: AnyView {
        let showCollar = showsBottomContextCollar
        return AnyView(VStack(spacing: 0) {
            content
                .accessibilityHidden(!isActive)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
                .contentShape(.rect)
                .simultaneousGesture(TapGesture().onEnded { composerFocused = false },
                                     including: composerFocused && !isStarterDeckOverlayActive ? .all : .none)
                .overlay {
                    if isStarterDeckOverlayActive {
                        ChatStarterDeckOverlayView(
                            mode: starterDeck.mode,
                            cards: starterDeck.visibleCards,
                            topInset: chatTopInset,
                            isRefreshing: starterDeck.isRefreshing,
                            runningBackgroundCardID: starterDeck.runningBackgroundCardID,
                            onClose: handleStarterOverlayClose,
                            onRefresh: {
                                Task {
                                    await starterDeck.refresh(
                                        configuration: configuration,
                                        projectID: starterObservationKey.projectID,
                                        locale: starterObservationKey.locale,
                                        manual: true
                                    )
                                }
                            },
                            onSelectCitation: { citation in
                                composerFocused = false
                                starterDeck.selectedCitation = citation
                            },
                            onFocusCard: handleStarterFocusCard,
                            onFeedback: { action, card in
                                handleStarterFeedback(action, card: card)
                            },
                            onBackgroundAction: { card in
                                starterDeck.runBackgroundAction(for: card, configuration: configuration)
                            }
                        )
                        .transition(.opacity)
                    }
                }
                .modifier(ChatScrollEdgeEffect())
                .ignoresSafeArea(.container, edges: .top)
            VStack(spacing: 0) {
                if chatConnectionObservation.active {
                    if let head = queuedHere.first {
                        queuedNotice(head)
                    }
                    ChatConnectionNotice(phase: chatConnectionPhase, stage: chatConnectionNoticeStage,
                                         syncFailed: state.historyConnectionError, onRetry: retryChatConnection)
                        .padding(.horizontal, 12)
                }
                if readAloud.owner == activeReadAloudOwner, let error = readAloud.errorMessage {
                    TransientComposerFeedback(message: error) { readAloud.dismissError() }
                        .padding(.horizontal, 20)
                }
                if isActive, showsFloatingHeader,
                   music.track?.conversationID != conversation?.id || !mediaCards.contains(where: { $0.id == music.track?.id })
                {
                    GeneratedMusicDock(playback: music)
                }
                if conversation != nil {
                    if let conversation, !conversation.isDraft, isActive {
                        ConversationMcpAction(configuration: configuration, conversationID: conversation.id, activeRun: state.isRunActive)
                    }
                    if state.clarification != nil {
                        clarificationCard
                            .padding(.horizontal, 12)
                            .padding(.bottom, 8)
                            .onAppear { composerFocused = false }
                    } else if let secretRequest = state.activePendingSecretRequest {
                        secretRequestCard(for: secretRequest)
                            .padding(.horizontal, 12)
                            .padding(.bottom, 8)
                            .onAppear { composerFocused = false }
                    } else {
                        if supportsChatSchedule, let conversation {
                            ChatScheduleDock(
                                schedule: state.chatScheduleState?.conversationId == conversation.id
                                    ? state.chatScheduleState?.schedule : nil,
                                draft: state.chatScheduleState?.conversationId == conversation.id
                                    ? state.chatScheduleState?.draft : nil,
                                latestRun: state.chatScheduleState?.conversationId == conversation.id
                                    ? state.chatScheduleState?.latestRun : nil,
                                noticeMessage: state.chatScheduleNotice,
                                errorMessage: state.chatScheduleError,
                                isBusy: state.chatScheduleBusy,
                                onOpenSchedule: { presentation in
                                    composerFocused = false
                                    scheduleSheetPresentation = presentation
                                },
                                onActivateDraft: { draft in
                                    Task {
                                        await state.activateChatScheduleDraft(
                                            scheduleID: draft.id,
                                            in: conversation.id,
                                            using: GatewayClient(configuration: configuration),
                                            locale: locale
                                        )
                                    }
                                },
                                onCancelDraft: { draft in
                                    Task {
                                        await state.cancelChatScheduleDraft(
                                            scheduleID: draft.id,
                                            in: conversation.id,
                                            using: GatewayClient(configuration: configuration)
                                        )
                                    }
                                },
                                onDismissFeedback: { state.clearChatScheduleFeedback() }
                            )
                        }
                        ChatComposerContextDock(showsCollar: showCollar) {
                            composerContextChips
                        } composer: {
                            bottomDock(makeComposer())
                        }
                        .padding(.bottom, bottomComposerSpacing)
                        .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: showCollar)
                    }
                }
            }
            .mobileDockBackdrop(mobileTheme.canvas, extendsToBottomSafeArea: false)
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.top } action: { chatTopInset = $0 }
        .overlay(alignment: .top) {
            let safeTopInset = chatTopInset.isFinite ? max(0, chatTopInset) : 0
            mobileTheme.canvas
                .frame(height: safeTopInset)
                .offset(y: -safeTopInset)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .overlay(alignment: .top) {
            if showsFloatingHeader, !isStarterDeckOverlayActive {
                VStack(spacing: isAssistantConversation ? 4 : 6) {
                    floatingHeader.padding(.horizontal, 12)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                            if isAssistantConversation {
                                assistantHeaderHeight = height
                            } else {
                                ordinaryHeaderHeight = height
                            }
                        }
                    if pinsPlayingMusic {
                        GeneratedMusicDock(playback: music, sticky: true)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { stickyMusicHeight = $0 }
                    }
                    if pinsActiveBrowser, let status = activeBrowserLiveStatus, let conversation {
                        ChatFloatingBrowserBar(
                            status: status,
                            isBusy: browserLive?.isBusy == true,
                            onOpen: {
                                composerFocused = false
                                browserLive?.openViewer(conversationID: conversation.id, preferMiniPiP: false)
                            },
                            onTakeover: {
                                composerFocused = false
                                browserLive?.openTakeoverDirectly(conversationID: conversation.id, target: status)
                            },
                            onStop: {
                                Task { await browserLive?.stopTask(conversationID: conversation.id, target: status) }
                            },
                            onHandback: {
                                Task { await browserLive?.handbackFromNeedsUser(for: conversation.id) }
                            }
                        )
                        .padding(.horizontal, 12)
                    }
                }
                .padding(.top, 8)
                .padding(.bottom, isAssistantConversation ? 6 : 8)
                .frame(maxWidth: .infinity)
                .accessibilityHidden(!isActive)
            }
        })
    }

    private var chatHeaderClearance: CGFloat {
        let measuredHeight = isAssistantConversation ? assistantHeaderHeight : ordinaryHeaderHeight
        let headerHeight = showsFloatingHeader && measuredHeight > 0
            ? measuredHeight + (isAssistantConversation ? 14 : 16) : (isAssistantConversation ? 114 : 66)
        return chatTopInset + headerHeight + (pinsPlayingMusic ? stickyMusicHeight + (isAssistantConversation ? 4 : 6) : 0)
    }

    private var pinsPlayingMusic: Bool {
        guard isActive, music.phase == .playing, let track = music.track,
              track.conversationID == conversation?.id, !visibleMusicCardIDs.contains(track.id) else { return false }
        return mediaCards.contains { $0.kind == .music && $0.id == track.id }
    }

    private var pinsActiveBrowser: Bool {
        guard isActive, !isStarterDeckOverlayActive, let conversation, !conversation.isDraft,
              let status = activeBrowserLiveStatus, status.available, status.resolvedStatus != .ended,
              !browserActivityCardVisible else { return false }
        return true
    }

    private var chatLifecycle: AnyView {
        AnyView(chatSelectionLifecycle
            .onChange(of: sessionActionsRequest) {
                sessionSheetDestination = .actions
                showingSessionActions = true
            }
            .onChange(of: messageSearchRequest) { showingMessageSearch = true }
            .fullScreenCover(isPresented: $showingMessageSearch) {
                ChatMessageSearchView(messages: state.messages, configuration: configuration,
                                      conversationID: conversation?.id, assistantState: state, readAloud: readAloud,
                                      canReadAloud: realtimeVoiceCall.phase == .idle)
            }
            .sheet(isPresented: $showingAgentPicker, onDismiss: {
                if let (project, agentID) = selectedPickerProjectAgent {
                    selectedPickerProjectAgent = nil
                    requestStart(.scoped(project, nil, agentID))
                } else if let id = selectedPickerAgent {
                    selectedPickerAgent = nil
                    requestConversation(id)
                }
            }) {
                AgentPicker(
                    configuration: configuration,
                    agents: state.agents,
                    currentID: conversation?.agentId,
                    assistant: assistantRecord,
                    select: { selectedPickerAgent = $0 },
                    onSelectProjectAgent: canHandoffCurrentConversation || hasProjectWorkspace ? nil : { project, agentID in
                        selectedPickerProjectAgent = (project, agentID)
                    }
                )
            }
            .onChange(of: isActionPanelExpanded, initial: true) { _, shown in onActionPanelVisibilityChanged(shown) })
    }

    private var chatSelectionLifecycle: AnyView {
        AnyView(chatObservation
            .onChange(of: scenePhase) {
                backgroundPauseTask?.cancel()
                backgroundPauseTask = nil
                if scenePhase == .background {
                    if state.runID != nil {
                        backgroundPauseTask = Task {
                            do { try await Task.sleep(for: .seconds(25)) } catch { return }
                            guard !Task.isCancelled, scenePhase == .background else { return }
                            conversationSuspendedInBackground = true
                            state.pauseConversation()
                        }
                    } else {
                        conversationSuspendedInBackground = true
                        state.pauseConversation()
                    }
                } else if scenePhase == .active {
                    conversationSuspendedInBackground = false
                }
            }
            .onChange(of: isActive) {
                if !isActive {
                    state.pauseConversation()
                    presentedGeneratedVideo = nil
                } else {
                    applyPendingDraftHandoffIfNeeded()
                }
            }
            .onChange(of: conversation?.id, initial: true) {
                attachmentError = nil
                voiceMode = false
                showingPhotoPicker = false; showingFilePicker = false; showingCameraPicker = false
                assistantAudio.stop()
                presentedGeneratedVideo = nil
                resetTimelineIfNeeded()
                if let agent = state.agents.first(where: { $0.id == conversation?.agentId }) {
                    state.select(agent)
                }
                if let conversation, !isAssistantConversation {
                    options.hydrate(for: conversation, scope: ComposerDraftStore.accountScope(configuration))
                }
                restoreComposerDraft()
                isActionPanelExpanded = false
                starterDeck.resetPresentationState()
            }
            .onChange(of: state.messages.isEmpty) { _, isEmpty in
                if !isEmpty {
                    starterDeck.resetPresentationState()
                }
            }
            .onChange(of: configuration) {
                attachmentError = nil
                state.acceptedSuggestion = nil
                restoreComposerDraft()
            }
            .onChange(of: draft) {
                if draft.isEmpty {
                    state.acceptedSuggestion = nil
                }
                attachmentError = nil
                if readAloud.owner == activeReadAloudOwner, readAloud.errorMessage != nil {
                    readAloud.dismissError()
                }
                scheduleComposerSave()
            }
            .onChange(of: attachments) { scheduleComposerSave() }
            .onChange(of: references) { scheduleComposerSave() }
            .onChange(of: externalIntake?.id) { handleExternalIntake() }
            .onChange(of: pendingDraftHandoff?.id, initial: true) { applyPendingDraftHandoffIfNeeded() }
            .onChange(of: sidebarOpen) {
                if sidebarOpen {
                    isActionPanelExpanded = false
                    starterDeck.resetPresentationState()
                }
            }
            .onDisappear(perform: chatDidDisappear))
    }

    private func applyPendingDraftHandoffIfNeeded() {
        guard isActive, let handoff = pendingDraftHandoff else { return }
        draft = handoff.text
        voiceMode = false
        isActionPanelExpanded = false
        if let caretOffset = handoff.caretOffset {
            externalCaretRequest = ComposerCaretRequest(offset: caretOffset)
        }
        onConsumeDraftHandoff(handoff.id)
        Task { @MainActor in
            await Task.yield()
            if isActive, !sidebarOpen, !voiceMode, !state.isLoadingHistory {
                composerFocused = true
                if let caretOffset = handoff.caretOffset, draft == handoff.text {
                    await Task.yield()
                    if draft == handoff.text {
                        externalCaretRequest = ComposerCaretRequest(offset: caretOffset)
                    }
                }
            }
            if !composerFocused {
                try? await Task.sleep(for: .milliseconds(150))
                if isActive, !sidebarOpen, !voiceMode, !state.isLoadingHistory {
                    composerFocused = true
                    if let caretOffset = handoff.caretOffset, draft == handoff.text {
                        await Task.yield()
                        if draft == handoff.text {
                            externalCaretRequest = ComposerCaretRequest(offset: caretOffset)
                        }
                    }
                }
            }
        }
    }

    private func chatDidDisappear() {
        backgroundPauseTask?.cancel()
        backgroundPauseTask = nil
        conversationSuspendedInBackground = false
        isActionPanelExpanded = false
        onActionPanelVisibilityChanged(false)
        attachmentError = nil
        saveComposerDraft()
        state.pauseConversation()
        readAloud.leave(owner: activeReadAloudOwner)
        assistantAudio.stop()
        onInputFocusChanged(false)
    }

    private var chatObservation: AnyView {
        let key = suggestionKey
        return AnyView(chatLayout
            .task(id: queueAccount) {
                do { try outbox.load(queueAccount) } catch { attachmentError = error.localizedDescription }
            }
            .task(id: OutboxDeliveryKey(configuration: configuration, conversationID: conversation?.id, ready: chatConnectionObservation.active &&
                    canSendOnChatConnection && outbox.next(queueAccount) != nil))
            {
                guard chatConnectionObservation.active, canSendOnChatConnection else { return }
                await deliverOutbox()
            }
            .task(id: chatConnectionObservation.active && canSendOnChatConnection && state.historyConnectionError
                ? conversation?.id : nil)
            {
                guard chatConnectionObservation.active, canSendOnChatConnection, state.historyConnectionError,
                      let conversation else { return }
                do { try await Task.sleep(for: .seconds(syncRetrySeconds)) } catch { return }
                guard !Task.isCancelled, state.historyConnectionError, state.isCurrentConversation(conversation.id) else { return }
                syncRetrySeconds = min(15, syncRetrySeconds * 2)
                synchronizeChatConnection()
            }
            .task(id: chatConnectionObservation) {
                guard chatConnectionObservation.active else { return }
                let host = await DeviceEndpointPool.shared.host(for: GatewayClient(configuration: configuration))
                for await phase in await host.connectionChanges() {
                    guard !Task.isCancelled else { return }
                    chatConnectionPhase = phase
                }
            }
            .task(id: ChatConnectionNoticeKey(interrupted: chatConnectionObservation.active && !canSendOnChatConnection,
                                              retry: chatConnectionRetry))
            {
                guard chatConnectionObservation.active, !canSendOnChatConnection else {
                    chatConnectionNoticeStage = 0
                    return
                }
                let alreadyVisible = chatConnectionNoticeStage > 0
                do {
                    if !alreadyVisible {
                        try await Task.sleep(for: .milliseconds(1500))
                    }
                    chatConnectionNoticeStage = 1
                    try await Task.sleep(for: .milliseconds(alreadyVisible ? 8000 : 6500))
                    chatConnectionNoticeStage = 2
                } catch { return }
            }
            .onChange(of: chatConnectionPhase) { previous, phase in
                syncRetrySeconds = 2
                if phase == .connected, chatConnectionObservation.active {
                    synchronizeChatConnection()
                }
                if previous == .phoneOffline, phase == .reconnecting, chatConnectionNoticeStage > 0 {
                    chatConnectionNoticeStage = 1
                    chatConnectionRetry += 1
                }
            }
            .onChange(of: configuration) {
                chatConnectionPhase = .reconnecting
                chatConnectionNoticeStage = 0
                chatConnectionRetry += 1
            }
            .task(id: key) {
                guard key.configuration.isUsableForNetwork else { return }
                await state.observeNextTurnSuggestion(in: key.conversationID == nil ? nil : conversation,
                                                      transcriptID: key.transcriptID, locale: key.locale,
                                                      using: GatewayClient(configuration: key.configuration))
            }
            .task(id: configuration) {
                guard configuration.isUsableForNetwork else { return }
                await state.load(using: GatewayClient(configuration: configuration))
                if let agent = state.agents.first(where: { $0.id == conversation?.agentId }) {
                    state.select(agent)
                }
            }
            .task(id: ConversationLoadKey(
                configuration: configuration,
                conversationID: conversation?.id,
                transcriptID: conversation?.transcriptId,
                isDraft: conversation?.isDraft,
                isForeground: !conversationSuspendedInBackground && isActive
            )) {
                guard !conversationSuspendedInBackground, isActive else { state.pauseConversation(); return }
                guard configuration.isUsableForNetwork else { return }
                await loadChat()
            }
            .task(id: OptionsObservationKey(
                configuration: configuration,
                conversationID: conversation?.id,
                agentID: conversation?.agentId,
                isDraft: conversation?.isDraft,
                model: conversation?.model,
                thinkingLevel: conversation?.thinkingLevel,
                serviceTier: conversation?.serviceTier,
                isActive: isActive && !conversationSuspendedInBackground
            )) {
                guard isActive, !conversationSuspendedInBackground, configuration.isUsableForNetwork,
                      let conversation, !isAssistantConversation else { return }
                await options.load(
                    conversation,
                    using: GatewayClient(configuration: configuration),
                    cacheScope: ComposerDraftStore.accountScope(configuration)
                )
            }
            .task(id: DraftProjectKey(
                configuration: configuration,
                projectID: conversation?.isDraft == true ? conversation?.projectId : nil,
                isActive: isActive && !conversationSuspendedInBackground
            )) {
                draftProjectName = nil
                guard isActive, !conversationSuspendedInBackground, configuration.isUsableForNetwork,
                      conversation?.isDraft == true,
                      let projectID = conversation?.projectId, !projectID.isEmpty else { return }
                if let record = try? await GatewayClient(configuration: configuration).fetchProject(id: projectID) {
                    guard !Task.isCancelled else { return }
                    draftProjectName = record.name
                }
            }
            .onChange(of: state.contextSummary != nil ? "\(conversation?.id ?? "")|\(state.contextSummary?.work.project?.id ?? "")" : "") { _, token in
                guard !token.isEmpty,
                      isActive,
                      let conversation,
                      !conversation.isDraft,
                      !isAssistantConversation,
                      showsFloatingHeader,
                      !automationSetup,
                      conversation.taskID == nil,
                      conversation.agentSetupLanguage == nil,
                      state.isCurrentConversation(conversation.id),
                      let summary = state.contextSummary else { return }
                let scope = ComposerDraftStore.accountScope(configuration)
                NewSessionPreferencesStore.shared.rememberSelectedAgent(conversation.agentId, scope: scope)
                NewSessionPreferencesStore.shared.rememberLastChatScope(projectID: summary.work.project?.id, scope: scope)
            }
            .task(id: TaskResultObservationKey(configuration: configuration, conversationID: conversation?.id,
                                               isActive: isActive && !conversationSuspendedInBackground))
            {
                guard isActive, !conversationSuspendedInBackground, configuration.isUsableForNetwork,
                      let conversation, !conversation.isDraft else { return }
                await state.observeTaskResults(in: conversation, using: GatewayClient(configuration: configuration))
            }
            .onChange(of: starterObservationKey, initial: true) { _, key in
                guard key.eligible else { return }
                starterDeck.hydrate(
                    accountScope: ComposerDraftStore.accountScope(key.configuration),
                    projectID: key.projectID,
                    locale: key.locale
                )
            }
            .task(id: starterObservationKey) {
                let key = starterObservationKey
                guard key.eligible, key.configuration.isUsableForNetwork else { return }
                await starterDeck.refresh(
                    configuration: key.configuration,
                    projectID: key.projectID,
                    locale: key.locale
                )
            })
    }

    private func retryChatConnection() {
        guard configuration.isUsableForNetwork else { return }
        if chatConnectionPhase == .connected {
            synchronizeChatConnection()
        } else if chatConnectionPhase == .reconnecting {
            chatConnectionRetry += 1
            Task {
                let host = await DeviceEndpointPool.shared.host(for: GatewayClient(configuration: configuration))
                await host.retryConnection()
            }
        }
    }

    private func synchronizeChatConnection() {
        guard let conversation else { return }
        let client = GatewayClient(configuration: configuration)
        if !isAssistantConversation,
           !options.isLoading,
           options.failedOperation == .load || options.selectedModelID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            let scope = ComposerDraftStore.accountScope(configuration)
            Task {
                await options.load(conversation, using: client, cacheScope: scope)
            }
        }
        guard !conversation.isDraft else { return }
        Task {
            await state.synchronizeAfterConnection(conversation, using: client)
            if !state.historyConnectionError {
                syncRetrySeconds = 2
            }
        }
    }

    private var generatedMediaScope: GeneratedMediaState.Scope? {
        guard let conversation, !conversation.isDraft, let transcriptID = state.historyTranscriptID(for: conversation) else { return nil }
        return .init(id: conversation.id, transcriptID: transcriptID, account: ComposerDraftStore.accountScope(configuration))
    }

    private var mediaCards: [GeneratedMediaCard] {
        generatedMedia.cards(in: generatedMediaScope)
    }

    private var generatedMediaLifecycle: AnyView {
        let scope = generatedMediaScope
        let key = GeneratedMediaObservationKey(configuration: configuration, conversationID: conversation?.id,
                                               transcriptID: scope?.transcriptID, busy: state.isRunActive,
                                               visible: isActive && scenePhase == .active,
                                               musicJobsRevision: state.musicJobsRevision)
        return AnyView(chatLifecycle
            .task(id: key) {
                await generatedMedia.observe(scope, client: GatewayClient(configuration: key.configuration),
                                             visible: key.visible, busy: key.busy)
            }
            .onChange(of: scenePhase) {
                if scenePhase != .active {
                    presentedGeneratedVideo = nil
                }
            }
            .onChange(of: scope) { presentedGeneratedVideo = nil }
            .sheet(item: $presentedGeneratedVideo) { card in
                if let id = scope?.id {
                    GeneratedVideoDrawer(card: card, conversationID: id, configuration: configuration)
                        .mobileSheetPreset(.large)
                }
            })
    }

    private var chatBody: AnyView {
        AnyView(generatedMediaLifecycle
            .onChange(of: readAloudObservation, initial: true) { _, observation in
                readAloud.show(observation, owner: activeReadAloudOwner, locale: locale)
            }
            .onChange(of: assistantAudioObservation, initial: true) { _, observation in
                assistantAudio.observe(observation, configuration: configuration)
            }
            .modifier(AttachmentPickerModifier(
                scopeID: "\(configuration.baseURL.absoluteString):\(configuration.localIdentity ?? ""):\(conversation?.id ?? "")",
                attachments: $attachments,
                errorMessage: $attachmentError,
                showingPhotoPicker: $showingPhotoPicker,
                showingFilePicker: $showingFilePicker,
                showingCameraPicker: $showingCameraPicker,
                importingPhotos: $importingChatPhotos
            ))
            .sheet(isPresented: $showingSessionActions, onDismiss: {
                sharingConversation = false
                sessionSheetDestination = .actions
                if searchAfterOptions {
                    searchAfterOptions = false
                    showingMessageSearch = true
                }
                if scheduleAfterOptions {
                    scheduleAfterOptions = false
                    scheduleSheetPresentation = ChatScheduleSheetPresentation()
                }
            }) {
                if sharingConversation, let conversation {
                    ConversationShareView(configuration: configuration, conversationID: conversation.id)
                        .interactiveDismissDisabled()
                        .mobileSheetPreset(.large)
                } else {
                    AssistantSessionActionsView(
                        configuration: configuration,
                        conversation: conversation,
                        state: state,
                        sharedOptions: options,
                        initialDestination: sessionSheetDestination,
                        onStartConversation: { requestConversation($0) },
                        pendingReferences: references,
                        onAddReference: { reference in
                            guard references.count < 5,
                                  !references.contains(where: { $0.id == reference.id }) else { return }
                            references.append(reference)
                        },
                        onConversationUpdated: onConversationUpdated,
                        onStartScopedConversation: { project, mode in
                            requestStart(.scoped(project, mode, conversation?.agentId ?? state.selectedAgentID ?? "main"))
                        },
                        onStartProjectAgentConversation: { project, agentID in
                            requestStart(.scoped(project, nil, agentID))
                        },
                        isTaskConversation: !showsFloatingHeader,
                        onSearch: { searchAfterOptions = true; showingSessionActions = false },
                        onShare: { sharingConversation = true },
                        onOpenChatSchedule: supportsChatSchedule
                            ? { scheduleAfterOptions = true; showingSessionActions = false }
                            : nil
                    )
                    .mobileSheetPreset(.large)
                }
            }
            .sheet(item: $starterDeck.selectedCitation) { citation in
                ChatStarterEvidenceSheet(citation: citation)
            }
            .sheet(item: $scheduleSheetPresentation) { presentation in
                if let conversation, !conversation.isDraft {
                    ChatScheduleSheetView(
                        configuration: configuration,
                        conversationID: conversation.id,
                        currentAgentID: conversation.agentId,
                        assistantState: state,
                        presentation: presentation
                    )
                }
            }
            .sheet(isPresented: $showingReferencePicker) {
                ReferencePickerView(
                    gateway: GatewayClient(configuration: configuration),
                    selectedReferences: references,
                    initialKind: referenceKind,
                    conversationID: conversation?.isDraft == false ? conversation?.id : nil
                ) { reference in
                    guard references.count < 5, !references.contains(where: { $0.id == reference.id }) else {
                        return
                    }
                    references.append(reference)
                }
            }
            .sheet(isPresented: Binding(
                get: { ownsSideChatSheet },
                set: {
                    if !$0, isActive, canOpenSideChat {
                        sideChats.collapse()
                    }
                }
            )) {
                if let sideChatID = sideChats.openID, let parentID = conversation?.id {
                    SideChatSheetView(
                        store: sideChats,
                        configuration: configuration,
                        sideChatID: sideChatID,
                        parentConversationID: parentID,
                        onCollapse: { sideChats.collapse() },
                        onQuoteToMainChat: { text in
                            draft = SideChatPresentation.formatQuoteForMainChat(text, existingDraft: draft)
                            composerFocused = true
                        },
                        onOpenPromotedChat: { cid in
                            onOpenConversation?(ConversationSelection.existing(
                                id: cid,
                                title: "Side chat",
                                agentId: conversation?.agentId ?? "main",
                                projectId: conversation?.projectId
                            ))
                        }
                    )
                }
            }
            .sheet(isPresented: Binding(
                get: { ownsSideChatQuotaSheet },
                set: {
                    if !$0, isActive, canOpenSideChat {
                        sideChats.closeQuotaSheet()
                    }
                }
            )) {
                SideChatSettingsSheet(
                    store: sideChats,
                    configuration: configuration,
                    sideChatID: "",
                    parentConversationID: conversation?.id ?? "",
                    quotaMode: true,
                    onClose: { sideChats.closeQuotaSheet() },
                    onOpenSideChat: { id in
                        sideChats.closeQuotaSheet()
                        sideChats.open(id, using: configuration)
                    },
                    onPromoted: { cid in
                        sideChats.closeQuotaSheet()
                        onOpenConversation?(ConversationSelection.existing(
                            id: cid,
                            title: "Side chat",
                            agentId: conversation?.agentId ?? "main",
                            projectId: conversation?.projectId
                        ))
                    }
                )
            }
            .task(id: conversation?.id) {
                if canOpenSideChat {
                    await sideChats.syncAll(using: configuration)
                }
            }
            .confirmationDialog("开始新对话？", isPresented: Binding(
                get: { pendingStart != nil }, set: {
                    if !$0 {
                        pendingStart = nil
                    }
                }
            )) {
                Button("开始新对话") {
                    if let start = pendingStart {
                        performStart(start)
                    }
                    pendingStart = nil
                }
                Button("取消", role: .cancel) { pendingStart = nil }
            } message: { Text("当前未发送的文字、附件和引用会保存在原会话。") }
            .confirmationDialog(
                handoffDialogTitle,
                isPresented: Binding(
                    get: { pendingHandoffAgentID != nil },
                    set: {
                        if !$0 {
                            pendingHandoffAgentID = nil
                        }
                    }
                ),
                titleVisibility: .visible
            ) {
                if let targetID = pendingHandoffAgentID {
                    let targetName = localizedAgentName(for: targetID)
                    let busy = state.isRunActive || state.isSending || handoffSubmitting
                    Button(isChineseLocale ? "携上下文切换至 \(targetName)" : "Carry context to \(targetName)") {
                        pendingHandoffAgentID = nil
                        Task { await performAgentHandoff(to: targetID) }
                    }
                    .disabled(busy)
                    Button(isChineseLocale ? "空白新对话" : "Blank new chat") {
                        pendingHandoffAgentID = nil
                        requestStart(.agent(targetID))
                    }
                    .disabled(handoffSubmitting)
                }
                Button(isChineseLocale ? "取消" : "Cancel", role: .cancel) {
                    pendingHandoffAgentID = nil
                }
            } message: {
                Text(handoffDialogMessage)
            }
            .alert(isChineseLocale ? "携上下文切换失败" : "Handoff failed", isPresented: Binding(
                get: { handoffError != nil },
                set: {
                    if !$0 {
                        handoffError = nil
                    }
                }
            )) {
                Button(isChineseLocale ? "好" : "OK") { handoffError = nil }
            } message: {
                Text(handoffError ?? (isChineseLocale ? "请稍后重试" : "Please try again"))
            }
            .alert("无法开始语音", isPresented: Binding(
                get: { voiceStartError != nil },
                set: {
                    if !$0 {
                        voiceStartError = nil
                    }
                }
            )) {
                Button("好") { voiceStartError = nil }
            } message: {
                Text(voiceStartError ?? "请稍后重试")
            })
    }

    private var content: AnyView {
        let cards = GeneratedMediaState.cardsByReply(mediaCards, messages: state.messages)
        return AnyView(Group {
            if conversation == nil, onOpenSidebar != nil {
                if let homeChatError {
                    ContentUnavailableView {
                        Label("无法打开个人助理", systemImage: "bubble.left")
                    } description: {
                        Text(homeChatError)
                    } actions: {
                        Button("重试", action: onRetryHomeChat)
                    }
                } else {
                    ProgressView("正在连接助手…").frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else if state.isLoading, state.agents.isEmpty {
                ProgressView("正在连接助手…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let errorMessage = state.errorMessage, state.agents.isEmpty {
                VStack(spacing: 16) {
                    Image(systemName: "network.slash")
                        .font(.system(size: 48))
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    Text("无法连接 Gateway")
                        .mobileTextStyle(.detailTitle)
                    Text(errorMessage)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("连接设置", action: onOpenSettings)
                        .buttonStyle(.borderedProminent)
                        .controlSize(.large)
                    Button("重试") {
                        Task {
                            await state.load(using: GatewayClient(configuration: configuration))
                        }
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                }
                .padding(24)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if isAwaitingConversationHistory, cards.isEmpty || !isLoadedCurrentConversation {
                ProgressView("正在读取消息…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if state.messages.isEmpty, cards.isEmpty, state.answeredSecretRequests.isEmpty, !showsStagedProgress {
                GeometryReader { viewport in
                    ScrollView {
                        LazyVStack(spacing: 16) {
                            if let errorMessage = state.errorMessage {
                                ErrorBanner(message: errorMessage)
                                Button("重试") {
                                    Task {
                                        await loadChat()
                                    }
                                }
                                .frame(minHeight: 44)
                            }
                            assistantConnectionCard
                            handoffIncomingBanner
                            if automationSetup {
                                ContentUnavailableView("用对话创建定时任务", systemImage: "clock",
                                                       description: Text("告诉助理何时运行、要做什么。发送前可以编辑。"))
                            } else {
                                welcome
                            }
                        }
                        .padding()
                        .frame(maxWidth: 720)
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: max(0, viewport.size.height - 24))
                    }
                    .accessibilityIdentifier(isActive ? "chat-message-timeline" : "inactive-chat-message-timeline")
                    .contentMargins(.top, chatHeaderClearance, for: .scrollContent)
                    .contentMargins(.bottom, 24, for: .scrollContent)
                }
            } else {
                messageTimeline(cards: cards)
            }
        })
    }

    private func loadChat() async {
        await state.loadConversation(conversation, using: GatewayClient(configuration: configuration))
        if let conversation, state.unavailableConversationID == conversation.id, !Task.isCancelled {
            await onConversationUnavailable(conversation.id)
        }
    }

    private var isLoadedCurrentConversation: Bool {
        guard let conversation else { return false }
        return conversation.isDraft || state.isCurrentConversation(conversation.id)
    }

    private var isAwaitingConversationHistory: Bool {
        guard let conversation, !conversation.isDraft else { return false }
        return state.isLoadingHistory || !state.isCurrentConversation(conversation.id)
    }

    private func performImmediateBottomScroll(_ scroller: ScrollViewProxy) {
        if #available(iOS 18, *) {
            timelineScrollCommands.scrollToBottom()
        } else {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { scroller.scrollTo("chat-bottom", anchor: .bottom) }
        }
    }

    private func scheduleBottomScroll(_ scroller: ScrollViewProxy) {
        guard isActive, !sidebarOpen, followingBottom, !userScrollingMessages,
              bottomJumpID == nil, readingHistory.bottomScrollTask == nil else { return }
        if !timelineRevealed {
            performImmediateBottomScroll(scroller)
            return
        }
        readingHistory.bottomScrollTask = Task {
            do { try await Task.sleep(for: .milliseconds(16)) } catch { return }
            readingHistory.bottomScrollTask = nil
            guard isActive, !sidebarOpen, followingBottom, !userScrollingMessages, bottomJumpID == nil else { return }
            performImmediateBottomScroll(scroller)
        }
    }

    private func messageTimeline(cards: [String: [GeneratedMediaCard]]) -> AnyView {
        AnyView(ZStack {
            if !timelineRevealed {
                ProgressView("正在读取消息…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .allowsHitTesting(false)
            }
            GeometryReader { viewport in
                messageTimelineScrollView(cards: cards, viewport: viewport)
            }
        })
    }

    private func messageTimelineScrollView(cards: [String: [GeneratedMediaCard]], viewport: GeometryProxy) -> AnyView {
        let maximumMessageWidth = ChatAppearance.maximumMessageWidth(in: viewport.size.width)
        return AnyView(ScrollViewReader { scroller in
            ScrollView {
                timelineContent(cards: cards, maximumMessageWidth: maximumMessageWidth,
                                viewportHeight: viewport.size.height, scroller: scroller)
            }
            .id(conversation?.id)
            .modifier(ChatTimelineAlignment(commands: timelineScrollCommands) { finishBottomJump($0, scroller: scroller) })
            .accessibilityIdentifier(isActive ? "chat-message-timeline" : "inactive-chat-message-timeline")
            .contentMargins(.top, chatHeaderClearance, for: .scrollContent)
            .contentMargins(.bottom, 24, for: .scrollContent)
            .coordinateSpace(name: "chat-scroll")
            .opacity(timelineRevealed ? 1 : 0)
            .animation(
                timelineRevealed ? MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion) : nil,
                value: timelineRevealed
            )
            .onDisappear { resetTimelineTasksOnDisappear() }
            .onChange(of: state.isLoadingHistory, initial: true) { restoreTimeline(scroller) }
            .onChange(of: state.messages.last) {
                restoreTimeline(scroller)
                scheduleBottomScroll(scroller)
            }
            .onChange(of: chatHeaderClearance) { scheduleBottomScroll(scroller) }
            .onChange(of: followingBottom) { scheduleBottomScroll(scroller) }
            .onChange(of: sidebarOpen) { handleTimelineSidebarChange(scroller) }
            .onChange(of: viewport.size.height, initial: true) {
                timelineHeight = viewport.size.height
                restoreTimeline(scroller)
                scheduleBottomScroll(scroller)
            }
            .onChange(of: scrollToLatestToken) {
                guard scrollToLatestToken > 0, isActive else { return }
                scrollToLatestMessage(scroller)
            }
            .modifier(timelineScrollInteraction())
            .overlay(alignment: .bottom) { jumpToBottomButton(scroller) }
        })
    }

    private func resetTimelineTasksOnDisappear() {
        bottomJumpID = nil
        readingHistory.bottomScrollTask?.cancel(); readingHistory.bottomScrollTask = nil
        readingHistory.revealTask?.cancel(); readingHistory.revealTask = nil
        if !timelineRevealed {
            positionedTimeline = false
        }
    }

    private func handleTimelineSidebarChange(_ scroller: ScrollViewProxy) {
        if sidebarOpen {
            readingHistory.bottomScrollTask?.cancel()
            readingHistory.bottomScrollTask = nil
        } else {
            scheduleBottomScroll(scroller)
        }
    }

    private func timelineScrollInteraction() -> ChatScrollInteraction {
        ChatScrollInteraction(onStart: {
            if !userScrollingMessages {
                readingHistory.towardLatest = false
            }
            bottomJumpID = nil
            userScrollingMessages = true
            followingBottom = false
            readingHistory.bottomScrollTask?.cancel(); readingHistory.bottomScrollTask = nil
            readingHistory.revealTask?.cancel(); readingHistory.revealTask = nil
            if !timelineRevealed {
                timelineRevealed = true
            }
        }, onEnd: {
            guard userScrollingMessages else { return }
            followingBottom = readingHistory.towardLatest && isAtBottom
            userScrollingMessages = false
            if followingBottom, let scope = timelineReadingScope {
                readingHistory.removeAnchor(for: scope)
            }
        }, onDirectionChange: { towardLatest in
            if userScrollingMessages {
                readingHistory.towardLatest = towardLatest
                showJumpBottom = towardLatest && !isAtBottom
            }
        }, onBottomChange: { updateBottomState($0) })
    }

    private func updateBottomState(_ atBottom: Bool) {
        isAtBottom = atBottom
        if atBottom {
            showJumpBottom = false
        }
    }

    @ViewBuilder
    private func jumpToBottomButton(_ scroller: ScrollViewProxy) -> some View {
        if positionedTimeline, !followingBottom, !isAtBottom, showJumpBottom {
            Button {
                guard bottomJumpID == nil else { return }
                showJumpBottom = false
                readingHistory.bottomScrollTask?.cancel(); readingHistory.bottomScrollTask = nil
                userScrollingMessages = false
                followingBottom = true
                if let scope = timelineReadingScope {
                    readingHistory.removeAnchor(for: scope)
                }
                let jumpID = UUID()
                bottomJumpID = jumpID
                if #available(iOS 18, *) {
                    timelineScrollCommands.scrollToBottom(jumpID: jumpID)
                } else {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) {
                        scroller.scrollTo("chat-bottom", anchor: .bottom)
                    } completion: {
                        finishBottomJump(jumpID, scroller: scroller)
                    }
                }
            } label: {
                Group {
                    if state.isRunActive {
                        LoopiIcon(size: 20, active: true, compact: true, working: true)
                    } else {
                        Image(systemName: "arrow.down").font(.system(size: 18, weight: .medium))
                    }
                }
                .frame(width: 36, height: 36)
                .background(.regularMaterial, in: .circle)
                .frame(width: 44, height: 44).contentShape(.circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("回到最新消息")
            .accessibilityValue(AppLocalization.string(state.isRunActive ? "正在回答" : "最新消息", locale: locale))
            .accessibilityIdentifier("chat-jump-bottom")
            .padding(.bottom, 8)
        }
    }

    private func scrollToLatestMessage(_ scroller: ScrollViewProxy) {
        readingHistory.bottomScrollTask?.cancel()
        readingHistory.bottomScrollTask = nil
        userScrollingMessages = false
        followingBottom = true
        showJumpBottom = false
        if let scope = timelineReadingScope {
            readingHistory.removeAnchor(for: scope)
        }
        let jumpID = UUID()
        bottomJumpID = jumpID
        if #available(iOS 18, *) {
            timelineScrollCommands.scrollToBottom(jumpID: jumpID)
        } else {
            withAnimation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion)) {
                scroller.scrollTo("chat-bottom", anchor: .bottom)
            } completion: {
                finishBottomJump(jumpID, scroller: scroller)
            }
        }
    }

    private func finishBottomJump(_ id: UUID, scroller: ScrollViewProxy) {
        guard bottomJumpID == id else { return }
        bottomJumpID = nil
        scheduleBottomScroll(scroller)
    }

    private func timelineContent(cards: [String: [GeneratedMediaCard]], maximumMessageWidth: CGFloat,
                                 viewportHeight: CGFloat, scroller: ScrollViewProxy) -> some View
    {
        // Lazy height estimates can leave SwiftUI in a layout loop on long Markdown rows.
        VStack(spacing: ChatAppearance.messageSpacing) {
            timelineRows(cards: cards, maximumMessageWidth: maximumMessageWidth,
                         viewportHeight: viewportHeight, scroller: scroller)
        }
        .coordinateSpace(name: "chat-timeline-content")
        .padding(.horizontal, ChatAppearance.timelineHorizontalPadding)
        .padding(.vertical, 16)
        .frame(maxWidth: 720)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private func timelineRows(cards: [String: [GeneratedMediaCard]], maximumMessageWidth: CGFloat,
                                           viewportHeight: CGFloat, scroller: ScrollViewProxy) -> some View
    {
        let layout = TimelineLayout(messageWidth: maximumMessageWidth, viewportHeight: viewportHeight,
                                    headerClearance: chatHeaderClearance,
                                    readingScope: userScrollingMessages ? timelineReadingScope : nil)
        if let errorMessage = state.errorMessage {
            ErrorBanner(message: errorMessage)
        }
        assistantConnectionCard
        handoffIncomingBanner
        let visibleMessages = VisibleTimeline(state.messages)
        let browserStatus = activeBrowserLiveStatus
        let browserActivityAnchor = AssistantState.browserActivityMessageID(in: state.messages, runID: browserStatus?.runId)
        ForEach(visibleMessages) { row in
            let index = row.offset
            let message = visibleMessages.message(at: index)
            let label = ChatTimestamp.separatorLabel(at: index, now: timestampReferenceDate, locale: locale) {
                visibleMessages.message(at: $0).timestampMs
            }
            let separator = label.map { (label: $0, topPadding: CGFloat(index == 0 ? 0 : 4)) }
            timelineMessageRow(
                message,
                media: cards[message.id] ?? [],
                browserStatus: message.scrollID == browserActivityAnchor ? browserStatus : nil,
                separator: separator,
                layout: layout
            )
        }
        if let unanchored = cards[""] {
            generatedMediaRows(unanchored, maximumWidth: maximumMessageWidth, viewportHeight: viewportHeight)
        }
        if browserActivityAnchor == nil, let browserStatus, browserStatus.available, browserStatus.resolvedStatus != .ended,
           browserStatus.runId == nil || state.runID == nil || browserStatus.runId == state.runID
        {
            timelineBrowserActivity(browserStatus, viewportHeight: viewportHeight, headerClearance: chatHeaderClearance)
        }
        timelineActivity
        ForEach(state.answeredSecretRequests) { secretRequest in
            SecretRequestAnsweredRow(request: secretRequest)
        }
        handoffOutgoingBanner
        if let suggestion = activeNextTurnSuggestion(for: visibleMessages) {
            nextTurnSuggestionRow(suggestion, maximumWidth: maximumMessageWidth)
        }
        timelineBottomMarker(scroller: scroller, viewportHeight: viewportHeight)
    }

    @ViewBuilder
    private func timelineBrowserActivity(_ status: BrowserPreviewStatus?, viewportHeight: CGFloat, headerClearance: CGFloat) -> some View {
        if let conversation, !conversation.isDraft, let status,
           status.outcome != nil || (status.available && status.resolvedStatus != .ended)
        {
            let isLive = status.available && status.resolvedStatus != .ended
            ChatBrowserActivityCard(
                status: status,
                isBusy: browserLive?.isBusy == true,
                thumbnail: browserLive?.inlineThumbnail(for: conversation.id),
                onOpen: {
                    composerFocused = false
                    browserLive?.openViewer(conversationID: conversation.id, preferMiniPiP: false)
                },
                onTakeover: {
                    composerFocused = false
                    browserLive?.openTakeoverDirectly(conversationID: conversation.id, target: status)
                },
                onStop: {
                    Task { await browserLive?.stopTask(conversationID: conversation.id, target: status) }
                },
                onHandback: {
                    Task { await browserLive?.handbackFromNeedsUser(for: conversation.id) }
                },
                onVaultSignIn: {
                    composerFocused = false
                    browserLive?.openAssistanceVault(conversationID: conversation.id, status: status)
                }
            )
            .onGeometryChange(for: Bool.self) { proxy in
                guard isLive else { return false }
                let frame = proxy.frame(in: .named("chat-scroll"))
                return frame.height > 0 && frame.maxY > headerClearance + 8 && frame.minY < viewportHeight - 8
            } action: { visible in
                browserActivityCardVisible = isLive && visible
            }
            .onDisappear { browserActivityCardVisible = false }
        }
    }

    private var hasVisibleAssistantReplyAfterLastUser: Bool {
        let lastUserIndex = state.messages.lastIndex(where: { $0.role == "user" }) ?? -1
        return state.messages.indices.contains { index in
            index > lastUserIndex
                && state.messages[index].role == "assistant"
                && state.messages[index].turnId == state.runID
                && state.messages[index].isVisibleInTimeline
                && !state.messages[index].text.isEmpty
        }
    }

    @ViewBuilder
    private var timelineActivity: some View {
        if showsStagedProgress {
            LiveExecutionStatusBar(
                configuration: configuration,
                isAssistantConversation: false,
                assistantRecord: assistantRecord,
                agent: currentAgent,
                progress: state.runProgress,
                paused: state.clarification != nil || state.activePendingSecretRequest != nil,
                connected: canSendOnChatConnection,
                isStopping: state.isStopping,
                onStop: state.isRunActive ? {
                    Task { await state.stop(using: GatewayClient(configuration: configuration)) }
                } : nil
            )
            .id("live-execution-agent")
        } else if isAssistantConversation, state.isRunActive, state.errorMessage == nil,
                  state.clarification == nil, state.activePendingSecretRequest == nil,
                  state.runProgress.runningTool != nil || !hasVisibleAssistantReplyAfterLastUser
        {
            LiveExecutionStatusBar(
                configuration: configuration,
                isAssistantConversation: true,
                assistantRecord: assistantRecord,
                agent: currentAgent,
                progress: state.runProgress,
                paused: false,
                connected: canSendOnChatConnection,
                isStopping: state.isStopping,
                onStop: {
                    Task { await state.stop(using: GatewayClient(configuration: configuration)) }
                }
            )
            .id("live-execution-assistant")
        }
    }

    @ViewBuilder
    private func timelineBottomMarker(scroller: ScrollViewProxy, viewportHeight: CGFloat) -> some View {
        let marker = Color.clear.frame(height: 1)
            .id("chat-bottom")
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.frame(in: .named("chat-timeline-content")).maxY
            } action: { _ in
                scheduleBottomScroll(scroller)
            }

        if #available(iOS 18, *) {
            marker
        } else {
            marker.onGeometryChange(for: Bool.self) { proxy in
                proxy.frame(in: .named("chat-scroll")).maxY <= viewportHeight + 24
            } action: { atBottom in
                updateBottomState(atBottom)
            }
            .onDisappear { isAtBottom = false }
        }
    }

    private struct TimelineLayout {
        let messageWidth: CGFloat
        let viewportHeight: CGFloat
        let headerClearance: CGFloat
        let readingScope: String?
    }

    private func timelineMessageRow(_ message: TimelineMessage, media: [GeneratedMediaCard],
                                    browserStatus: BrowserPreviewStatus?,
                                    separator: (label: String, topPadding: CGFloat)?,
                                    layout: TimelineLayout) -> some View
    {
        let readingScope = layout.readingScope
        return VStack(spacing: 0) {
            if let separator {
                ChatTimeSeparatorView(label: separator.label, messageID: message.id, topPadding: separator.topPadding)
            }
            VStack(spacing: ChatAppearance.messageSpacing) {
                timelineMessageBubble(message, maximumWidth: layout.messageWidth)
                timelineBrowserActivity(browserStatus, viewportHeight: layout.viewportHeight, headerClearance: layout.headerClearance)
                generatedMediaRows(media, maximumWidth: layout.messageWidth,
                                   viewportHeight: layout.viewportHeight)
            }
        }
        .id(message.scrollID)
        .onGeometryChange(for: CGRect?.self) { geometry in
            guard readingScope != nil else { return nil }
            let frame = geometry.frame(in: .named("chat-scroll"))
            return frame.minY <= layout.headerClearance + 20 && frame.maxY > layout.headerClearance ? frame : nil
        } action: { frame in
            if let frame, userScrollingMessages, let readingScope {
                readingHistory.saveAnchor(
                    ChatReadingAnchor(id: message.scrollID, offset: frame.minY - layout.headerClearance, rowHeight: frame.height),
                    for: readingScope
                )
            }
        }
    }

    private func timelineMessageBubble(_ message: TimelineMessage, maximumWidth: CGFloat) -> some View {
        MessageBubble(
            message: message,
            configuration: configuration,
            conversationID: conversation?.isDraft == false ? conversation?.id : nil,
            assistantState: state,
            readAloud: readAloud,
            canReadAloud: realtimeVoiceCall.phase == .idle,
            previewEligible: ChatAppearance.isPreviewEligible(
                messageID: message.id,
                latestMessageID: state.messages.last?.id,
                collapseLongMessages: collapseLongMessages
            ),
            onReuseUserText: { draft = $0 },
            maximumWidth: maximumWidth,
            animateStreaming: followingBottom && !sidebarOpen && !userScrollingMessages,
            onReading: {
                followingBottom = false
                showJumpBottom = false
                readingHistory.bottomScrollTask?.cancel(); readingHistory.bottomScrollTask = nil
            },
            onEditScheduleProposal: { proposal in
                composerFocused = false
                scheduleSheetPresentation = ChatScheduleSheetPresentation(proposal: proposal)
            },
            onAskInSideChat: canOpenSideChat ? { askInSideChat($0, sourceMessageID: message.id) } : nil,
            canStopRun: state.isRunActive && message.role == "assistant" && message.turnId == state.runID,
            isStoppingRun: state.isStopping,
            onStopRun: {
                Task { await state.stop(using: GatewayClient(configuration: configuration)) }
            }
        )
    }

    private func askInSideChat(_ snippet: String, sourceMessageID: String) {
        guard let parentID = conversation?.id else { return }
        composerFocused = false
        let selection = SideChatSelection(
            id: "sel-\(UUID().uuidString.lowercased())",
            type: "text",
            text: snippet,
            sourceMessageId: sourceMessageID
        )
        Task { await sideChats.createAndOpen(parentConversationID: parentID, selections: [selection], using: configuration) }
    }

    @ViewBuilder
    private func generatedMediaRows(_ cards: [GeneratedMediaCard], maximumWidth: CGFloat, viewportHeight: CGFloat) -> some View {
        if let id = conversation?.id, conversation?.isDraft == false, !cards.isEmpty {
            let headerClearance = chatHeaderClearance
            VStack(spacing: 12) {
                ForEach(cards) { card in
                    GeneratedMediaRow(card: card, canConfirm: generatedMedia.canConfirm && !state.isRunActive,
                                      submitting: generatedMedia.submitting, error: card.isDraft ? generatedMedia.error : nil,
                                      isMusicPlaying: card.kind == .music && music.track?.id == card.id
                                          && music.track?.conversationID == id && music.phase == .playing,
                                      configuration: configuration,
                                      conversationID: id,
                                      onPlay: { playGeneratedMedia(card, conversationID: id) },
                                      onOpen: {
                                          if card.kind == .video {
                                              playGeneratedMedia(card, conversationID: id)
                                          } else {
                                              let track = musicTrack(card, conversationID: id)
                                              music.openPreview(track, streaming: {
                                                  try await GatewayClient(configuration: configuration)
                                                      .mediaPlaybackURL(path: card.artifactPath(id))
                                              }) {
                                                  try await GatewayClient(configuration: configuration)
                                                      .downloadGeneratedMedia(card, conversationID: id)
                                              }
                                          }
                                      }, onConfirm: {
                                          Task { await generatedMedia.confirm(card, conversationID: id, client: GatewayClient(configuration: configuration)) }
                                      })
                                      .frame(maxWidth: maximumWidth)
                                      .onGeometryChange(for: Bool.self) { proxy in
                                          let frame = proxy.frame(in: .named("chat-scroll"))
                                          return frame.maxY > headerClearance && frame.minY < viewportHeight
                                      } action: { visible in
                                          guard card.kind == .music else { return }
                                          if visible {
                                              visibleMusicCardIDs.insert(card.id)
                                          } else {
                                              visibleMusicCardIDs.remove(card.id)
                                          }
                                      }
                                      .onDisappear { visibleMusicCardIDs.remove(card.id) }
                                      .frame(maxWidth: .infinity, alignment: .leading)
                                      .id("generated-media-\(card.id)")
                }
            }
        }
    }

    private func musicTrack(_ card: GeneratedMediaCard, conversationID: String) -> GeneratedMusicTrack {
        GeneratedMusicTrack(configurationScope: ComposerDraftStore.accountScope(configuration),
                            conversationID: conversationID, id: card.id, title: card.title,
                            source: conversationNavigationTitle, lyrics: card.item.lyrics,
                            duration: card.item.durationMs.map { Double($0) / 1000 },
                            sourceAgentID: conversation?.agentId)
    }

    private func playGeneratedMedia(_ card: GeneratedMediaCard, conversationID: String) {
        readAloud.stop()
        assistantAudio.stop()
        readingHistory.bottomScrollTask?.cancel()
        readingHistory.bottomScrollTask = nil
        followingBottom = false
        showJumpBottom = false
        if card.kind == .music {
            presentedGeneratedVideo = nil
            let track = musicTrack(card, conversationID: conversationID)
            music.play(track, streaming: {
                try await GatewayClient(configuration: configuration).mediaPlaybackURL(path: card.artifactPath(conversationID))
            }) {
                try await GatewayClient(configuration: configuration).downloadGeneratedMedia(card, conversationID: conversationID)
            }
        } else {
            music.yieldAudioSession()
            presentedGeneratedVideo = card
        }
    }

    private struct ChatReadingAnchor {
        let id: String
        let offset: CGFloat
        let rowHeight: CGFloat
    }

    private var timelineReadingScope: String? {
        guard let id = conversation?.id else { return nil }
        let transcript = state.historyTranscriptID(for: conversation) ?? ""
        return "\(ComposerDraftStore.accountScope(configuration))|\(id)|\(transcript)"
    }

    /// Scroll callbacks update this cache without invalidating the message hierarchy.
    private final class ChatReadingHistory {
        var towardLatest = false
        var bottomScrollTask: Task<Void, Never>?
        var revealTask: Task<Void, Never>?
        private var anchors: [String: ChatReadingAnchor] = [:]

        func anchor(for scope: String) -> ChatReadingAnchor? {
            anchors[scope]
        }

        func removeAnchor(for scope: String) {
            anchors.removeValue(forKey: scope)
        }

        func saveAnchor(_ anchor: ChatReadingAnchor, for scope: String) {
            if anchors[scope] == nil, anchors.count >= 50, let key = anchors.keys.first {
                anchors.removeValue(forKey: key)
            }
            anchors[scope] = anchor
        }
    }

    private func resetTimelineIfNeeded() {
        let conversationID = conversation?.id
        guard timelineConversationID != conversationID else { return }
        timelineConversationID = conversationID
        isAtBottom = true
        followingBottom = true
        showJumpBottom = false
        readingHistory.towardLatest = false
        positionedTimeline = false
        timelineRevealed = false
        userScrollingMessages = false
        bottomJumpID = nil
        readingHistory.bottomScrollTask?.cancel()
        readingHistory.bottomScrollTask = nil
        readingHistory.revealTask?.cancel()
        readingHistory.revealTask = nil
    }

    private func scheduleInitialTimelineReveal(_ scroller: ScrollViewProxy, savedAnchor: (id: String, alignment: CGFloat)?) {
        readingHistory.revealTask?.cancel()
        let targetConversationID = conversation?.id
        readingHistory.revealTask = Task {
            // Wait for the first ScrollView / LazyVStack layout pass to measure rows and margins before revealing.
            do { try await Task.sleep(for: .milliseconds(24)) } catch { return }
            guard !Task.isCancelled, conversation?.id == targetConversationID else { return }
            if let savedAnchor {
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) {
                    scroller.scrollTo(savedAnchor.id, anchor: UnitPoint(x: 0.5, y: savedAnchor.alignment))
                }
            } else if followingBottom, !userScrollingMessages, bottomJumpID == nil {
                performImmediateBottomScroll(scroller)
            }
            await Task.yield()
            guard !Task.isCancelled, conversation?.id == targetConversationID else { return }
            readingHistory.revealTask = nil
            timelineRevealed = true
        }
    }

    private func restoreTimeline(_ scroller: ScrollViewProxy) {
        resetTimelineIfNeeded()
        guard !positionedTimeline, !state.isLoadingHistory, let id = conversation?.id,
              isLoadedCurrentConversation else { return }
        if state.messages.isEmpty {
            positionedTimeline = true
            timelineRevealed = true
            return
        }
        guard timelineHeight > 0 else { return }
        positionedTimeline = true
        let draftScope = "\(ComposerDraftStore.accountScope(configuration))|\(id)|"
        if let scope = timelineReadingScope, let saved = readingHistory.anchor(for: scope) ?? readingHistory.anchor(for: draftScope),
           state.messages.contains(where: { $0.scrollID == saved.id })
        {
            followingBottom = false
            let travel = timelineHeight - chatHeaderClearance - 24 - saved.rowHeight
            let rawAlignment = travel.isFinite && abs(travel) > 1 && saved.offset.isFinite ? saved.offset / travel : 0
            let alignment = rawAlignment.isFinite ? min(2, max(-2, rawAlignment)) : 0
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                scroller.scrollTo(saved.id, anchor: UnitPoint(x: 0.5, y: alignment))
            }
            scheduleInitialTimelineReveal(scroller, savedAnchor: (id: saved.id, alignment: alignment))
        } else {
            performImmediateBottomScroll(scroller)
            scheduleInitialTimelineReveal(scroller, savedAnchor: nil)
        }
    }

    func followLatestAfterSend() {
        bottomJumpID = nil
        followingBottom = true
        showJumpBottom = false
        if state.messages.isEmpty {
            timelineRevealed = true
        }
        if let scope = timelineReadingScope {
            readingHistory.removeAnchor(for: scope)
        }
    }

    private var conversationNavigationTitle: String {
        if isAssistantConversation {
            return assistantRecord?.displayName ?? "Ada"
        }
        if conversation?.isDraft == true {
            if let agent = state.agents.first(where: { $0.id == conversation?.agentId }), agent.id != "main" {
                return agent.localizedName(locale)
            }
            return AppLocalization.string("新对话", locale: locale)
        }
        guard let title = conversation?.title, !showsConversationTitleInTimeline else {
            return AppLocalization.string("助手", locale: locale)
        }
        return title
    }

    private var showsConversationTitleInTimeline: Bool {
        guard let title = conversation?.title else { return false }
        return title.count > 14
    }

    private var isAssistantConversation: Bool {
        assistantRecord?.isReady == true && conversation?.id == assistantRecord?.conversationId
    }

    private var showsStagedProgress: Bool {
        !isAssistantConversation && (state.isRunActive || state.runProgress.terminalStatus != nil)
    }

    private var currentAgent: AgentSummary? {
        state.agents.first(where: { $0.id == conversation?.agentId }) ?? state.selectedAgent
    }

    private var currentAgentName: String {
        isAssistantConversation
            ? (assistantRecord?.displayName ?? "Ada")
            : (currentAgent?.localizedName(locale) ?? AppLocalization.string("未选择", locale: locale))
    }

    private var currentModelParts: ChatHeaderModelParts? {
        let trimmedSelected = options.selectedModelID.trimmingCharacters(in: .whitespacesAndNewlines)
        let cachedSnapshot: ChatModelOptionsCache.ResolvedSnapshot? = if trimmedSelected.isEmpty,
                                                                         let conversation,
                                                                         !isAssistantConversation
        {
            ChatModelOptionsCache.shared.peek(
                conversation: conversation,
                scope: ComposerDraftStore.accountScope(configuration)
            )
        } else {
            nil
        }
        let cachedModelID = cachedSnapshot?.selectedModelID.isEmpty == false ? cachedSnapshot?.selectedModelID : nil
        let effectiveModelID = trimmedSelected.isEmpty
            ? (cachedModelID ?? conversation?.model ?? "")
            : trimmedSelected
        let matchedModel = options.selectedModel ?? cachedSnapshot?.models.first { model in
            model.id == effectiveModelID || model.id.hasSuffix("/\(effectiveModelID)")
        }
        let modelName = matchedModel?.localizedName(locale)
            ?? effectiveModelID.split(separator: "/").last.map(String.init)
        return ChatHeaderPresentation.modelSubtitleParts(
            modelName: modelName,
            thinkingMode: matchedModel?.thinking?.mode,
            thinkingLevel: trimmedSelected.isEmpty ? (cachedSnapshot?.thinkingLevel ?? options.thinkingLevel) : options.thinkingLevel,
            isFastEnabled: options.isFastModeEnabled,
            locale: locale
        )
    }

    private var currentModelSubtitle: String? {
        currentModelParts?.fullText
    }

    private var currentProjectTitle: String? {
        let fromSummary = state.contextSummary?.work.project?.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if let fromSummary, !fromSummary.isEmpty {
            return fromSummary
        }
        let fromDraft = draftProjectName?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let fromDraft, !fromDraft.isEmpty {
            return fromDraft
        }
        return nil
    }

    private var chatContextStrip: ChatContextStripModel? {
        guard !isAssistantConversation else { return nil }
        let work = state.contextSummary?.work
        let env = state.contextSummary?.environment
        return ChatHeaderPresentation.contextStrip(.init(
            projectTitle: currentProjectTitle,
            taskTitle: work?.task?.title,
            taskPhase: work?.task?.phase,
            delegatedTaskCount: work?.delegatedTaskCount ?? 0,
            delegatedTasks: work?.delegatedTasks,
            environmentKind: env?.kind ?? conversation?.executionMode,
            branch: env?.branch,
            locale: locale
        ))
    }

    private var readAloudObservation: ChatSpeechObservation? {
        guard isActive, let conversation, !state.isLoadingHistory,
              conversation.isDraft || state.isCurrentConversation(conversation.id) else { return nil }
        let transcriptID = conversation.isDraft ? nil : state.historyTranscriptID(for: conversation)
        let scope = ChatSpeechScope(configuration: configuration, conversationID: conversation.id,
                                    transcriptID: transcriptID)
        let replies = state.messages.compactMap { message -> ChatSpeechReply? in
            guard message.role == "assistant", !message.isPending, message.answerConfirmed, !message.text.isEmpty,
                  state.runID == nil || message.turnId != state.runID,
                  !message.attachments.contains(where: \.isAudio) else { return nil }
            return ChatSpeechReply(id: message.id, text: message.text)
        }
        let playbackAllowed = realtimeVoiceCall.phase == .idle
            && music.phase != .loading && music.phase != .playing
            && presentedGeneratedVideo == nil
        let canEnableContinuous = conversation.isDraft || !(transcriptID?.isEmpty ?? true)
        return ChatSpeechObservation(
            scope: scope,
            replies: replies,
            rowIDs: state.messages.map(\.id),
            playbackAllowed: playbackAllowed,
            canEnableContinuous: canEnableContinuous
        )
    }

    private var assistantAudioObservation: AssistantAudioObservation {
        let audioMessage = state.messages.reversed().first {
            $0.role == "assistant" && $0.attachments.contains(where: \.isAudio)
        }
        let attachment = audioMessage?.attachments.reversed().first(where: \.isAudio)
        let key = attachment.map { "\(conversation?.id ?? ""):\(audioMessage?.id ?? ""):\($0.id)" }
        return AssistantAudioObservation(
            conversationID: conversation?.isDraft == false ? conversation?.id : nil,
            streaming: state.runID != nil,
            enabled: isActive && !state.isLoadingHistory && realtimeVoiceCall.phase == .idle
                && readAloud.state == .idle,
            attachment: attachment,
            key: key
        )
    }

    private var supportsChatStarters: Bool {
        showsFloatingHeader
            && !isAssistantConversation
            && !automationSetup
            && conversation != nil
            && conversation?.taskID == nil
            && conversation?.agentSetupLanguage == nil
    }

    private var isEmptyChatEligibleForStarters: Bool {
        supportsChatStarters
            && state.messages.isEmpty
            && mediaCards.isEmpty
            && state.answeredSecretRequests.isEmpty
            && !showsStagedProgress
            && !isAwaitingConversationHistory
    }

    private var isStarterDeckOverlayActive: Bool {
        isEmptyChatEligibleForStarters
            && starterDeck.mode.isOverlayActive
            && !starterDeck.visibleCards.isEmpty
    }

    private var starterObservationKey: ChatStarterObservationKey {
        let projectID = conversation?.projectId?.trimmingCharacters(in: .whitespacesAndNewlines)
        return ChatStarterObservationKey(
            configuration: configuration,
            projectID: projectID?.isEmpty == false ? projectID : nil,
            locale: isChineseLocale ? "zh" : "en",
            eligible: supportsChatStarters
                && isActive
                && !conversationSuspendedInBackground
                && state.messages.isEmpty
        )
    }

    private func handleStarterFocusCard(_ card: MobileChatStarterCard) {
        isActionPanelExpanded = false
        voiceMode = false
        draft = card.prefillPrompt
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            starterDeck.focusCard(card)
        }
        Task { @MainActor in
            await Task.yield()
            composerFocused = true
        }
    }

    private func handleStarterOverlayClose() {
        if case .focused = starterDeck.mode {
            composerFocused = false
            if let prefilled = starterDeck.lastPrefilledPrompt, draft == prefilled {
                draft = ""
            }
            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                starterDeck.exitFocus()
            }
        } else {
            MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) {
                starterDeck.collapse()
            }
        }
    }

    private func handleStarterFeedback(_ action: ChatStarterFeedbackAction, card: MobileChatStarterCard) {
        let wasFocused = starterDeck.mode.focusedCardID == card.id
        if wasFocused {
            composerFocused = false
            if let prefilled = starterDeck.lastPrefilledPrompt, draft == prefilled {
                draft = ""
            }
        }
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            starterDeck.submitFeedback(action, for: card, configuration: configuration)
        }
    }

    @ViewBuilder
    private var welcome: some View {
        if supportsChatStarters {
            ChatStarterWelcomeView(
                greeting: starterDeck.response?.greeting,
                projectName: starterDeck.response?.scope.projectName ?? currentProjectTitle,
                cards: starterDeck.visibleCards,
                isSuppressed: composerFocused
                    || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    || voiceMode,
                referenceDate: timestampReferenceDate,
                onExpand: {
                    composerFocused = false
                    isActionPanelExpanded = false
                    MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                        starterDeck.expand()
                    }
                }
            )
        } else {
            VStack(spacing: 18) {
                if !isAssistantConversation {
                    ConfiguredAgentAvatar(
                        configuration: configuration,
                        agent: currentAgent,
                        size: 52,
                        active: isActive,
                        resolveUnconfigured: false
                    )
                }
                Text(verbatim: isAssistantConversation
                    ? (locale.language.languageCode?.identifier == "zh"
                        ? "你好，我是\(assistantRecord?.displayName ?? "Ada")。" : "Hi, I'm \(assistantRecord?.displayName ?? "Ada").")
                    : (locale.language.languageCode?.identifier == "zh"
                        ? "今天想聊点什么？" : "What’s on your mind?"))
                    .font(.system(size: 20, weight: .medium))
                    .multilineTextAlignment(.center)
                if isAssistantConversation {
                    Text(locale.language.languageCode?.identifier == "zh"
                        ? "想聊一件事、理清思路，或让我帮你推进工作，都可以直接说。"
                        : "Tell me what is on your mind, or what you would like to move forward.")
                        .mobileTextStyle(.secondary)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
            }
            .padding(.vertical, 28)
            .frame(maxWidth: .infinity)
        }
    }

    private var suggestionKey: NextTurnObservationKey {
        let eligible = isActive && scenePhase == .active && !sidebarOpen && !startingVoice
            && !voiceMode && !isActionPanelExpanded && !state.isLoadingHistory && !state.isSending && !state.isRunActive
            && state.clarification == nil && state.activePendingSecretRequest == nil && draft.isEmpty
            && attachments.isEmpty && references.isEmpty && !showingPhotoPicker && !showingFilePicker
            && !showingCameraPicker && !showingReferencePicker
        let target = conversation.flatMap {
            !$0.isDraft && state.isCurrentConversation($0.id) &&
                composerDraftScope == ComposerDraftStore.scope(configuration, conversationID: $0.id) ? $0 : nil
        }
        return .init(configuration: configuration, conversationID: eligible ? target?.id : nil,
                     transcriptID: eligible ? state.historyTranscriptID(for: target) : nil,
                     locale: locale.language.languageCode?.identifier == "zh" ? "zh" : "en",
                     revision: state.suggestionRevision)
    }

    private var supportsChatSchedule: Bool {
        showsFloatingHeader && !isAssistantConversation && conversation?.isDraft == false
    }

    private func openChatScheduleSheet() {
        composerFocused = false
        scheduleSheetPresentation = ChatScheduleSheetPresentation()
    }

    private func activeNextTurnSuggestion(for visibleMessages: VisibleTimeline) -> NextTurnSuggestion? {
        guard let last = visibleMessages.last, visibleMessages.message(at: last.offset).role == "assistant" else { return nil }
        let key = suggestionKey
        return state.visibleNextTurnSuggestion(using: configuration).flatMap { item in
            item.conversationId == key.conversationID && item.transcriptId == key.transcriptID &&
                item.locale == key.locale && item.isCurrent ? item : nil
        }
    }

    private func nextTurnSuggestionRow(_ suggestion: NextTurnSuggestion, maximumWidth: CGFloat) -> some View {
        HStack {
            Button {
                sendNextTurnSuggestion(suggestion)
            } label: {
                HStack(spacing: 8) {
                    Text(suggestion.prompt)
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.foreground)
                        .multilineTextAlignment(.leading)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    Image(systemName: "arrow.up.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .frame(minHeight: 44, alignment: .leading)
                .background(mobileTheme.card, in: .rect(cornerRadius: mobileTheme.corner(16)))
                .contentShape(.rect(cornerRadius: mobileTheme.corner(16)))
            }
            .buttonStyle(.plain)
            .disabled(!canSendOnChatConnection || importingChatPhotos)
            .frame(maxWidth: maximumWidth, alignment: .leading)
            .accessibilityLabel(String(format: AppLocalization.string("发送建议：%@", locale: locale), suggestion.prompt))
            .accessibilityIdentifier("assistant-next-turn-suggestion")
            Spacer(minLength: 0)
        }
    }

    private func sendNextTurnSuggestion(_ item: NextTurnSuggestion) {
        let visibleMessages = VisibleTimeline(state.messages)
        guard canSendOnChatConnection, !importingChatPhotos,
              draft.isEmpty, attachments.isEmpty, references.isEmpty,
              item == activeNextTurnSuggestion(for: visibleMessages),
              let text = state.acceptNextTurnSuggestion(item, using: configuration) else { return }
        composerFocused = false
        isActionPanelExpanded = false
        send(overrideText: text)
    }

    private func makeComposer() -> AssistantComposer {
        AssistantComposer(
            configuration: configuration,
            isActive: isActive,
            rootChat: rootChat,
            focusAllowed: isActive && !sidebarOpen && !startingVoice && !state.isLoadingHistory && state.clarification?.kind != "approval",
            connectionReady: (canSendOnChatConnection && queuedHere.isEmpty) ||
                (queueConversation != nil && !draft.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/")),
            importingPhotos: importingChatPhotos,
            assistantName: isAssistantConversation ? assistantRecord?.displayName : nil,
            draft: $draft,
            attachments: $attachments,
            references: $references,
            showingPhotoPicker: $showingPhotoPicker,
            showingFilePicker: $showingFilePicker,
            showingCameraPicker: $showingCameraPicker,
            voiceMode: $voiceMode,
            showingReferencePicker: $showingReferencePicker,
            referenceKind: $referenceKind,
            isActionPanelExpanded: $isActionPanelExpanded,
            attachmentError: $attachmentError,
            canReferenceFiles: conversation?.isDraft == false,
            onSwitchAgent: showsFloatingHeader && !isAssistantConversation ? { showingAgentPicker = true } : nil,
            onOpenChatSchedule: supportsChatSchedule ? { openChatScheduleSheet() } : nil,
            onOpenSideChat: canOpenSideChat ? { openComposerSideChat() } : nil,
            showsVoiceCallInPanel: showsFloatingHeader && !isAssistantConversation,
            canStartVoiceCall: canStartRealtimeVoice,
            onStartVoiceCall: { startRealtimeVoice() },
            onInputFocusChanged: onInputFocusChanged,
            onSend: { send() },
            onVoiceStart: prepareComposerVoiceInput,
            onVoiceAttachment: { send(voice: $0) },
            externalCaretRequest: externalCaretRequest,
            isComposerFocused: $composerFocused
        )
    }

    private func openComposerSideChat() {
        guard let parentID = conversation?.id else { return }
        composerFocused = false
        Task { await sideChats.createAndOpen(parentConversationID: parentID, using: configuration) }
    }

    private func prepareComposerVoiceInput() {
        music.yieldAudioSession()
        readAloud.stop()
        assistantAudio.stop()
        presentedGeneratedVideo = nil
    }

    private var canStartRealtimeVoice: Bool {
        conversation != nil && !startingVoice && !state.isSending && realtimeVoiceCall.phase == .idle
    }

    private func startRealtimeVoice() {
        guard canStartRealtimeVoice, let conversation else { return }
        music.yieldAudioSession()
        isActionPanelExpanded = false
        startingVoice = true
        Task {
            defer { startingVoice = false }
            let gateway = GatewayClient(configuration: configuration)
            let selected: ConversationSelection
            do {
                let commandID = voiceMaterializationIDs[conversation.id]
                    ?? UUID().uuidString.lowercased()
                voiceMaterializationIDs[conversation.id] = commandID
                selected = try await gateway.materializeVoiceConversation(conversation, commandID: commandID)
            } catch {
                voiceStartError = error.localizedDescription
                return
            }
            voiceMaterializationIDs.removeValue(forKey: conversation.id)
            if selected.isDraft == false, conversation.isDraft {
                onConversationUpdated(selected)
            }
            readAloud.stop()
            await realtimeVoiceCall.start(
                conversationID: selected.id,
                mode: .automatic,
                name: selected.title,
                gateway: gateway
            )
        }
    }

    private var isChineseLocale: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var hasProjectWorkspace: Bool {
        state.contextSummary?.work.project?.id != nil && state.contextSummary?.environment != nil
    }

    private var canHandoffCurrentConversation: Bool {
        guard onOpenConversation != nil, !isAssistantConversation, showsFloatingHeader,
              let conversation, !conversation.isDraft else { return false }
        return state.messages.contains { $0.role == "user" || $0.role == "assistant" }
    }

    private func localizedAgentName(for id: String, fallback: String? = nil) -> String {
        if let agent = state.agents.first(where: { $0.id == id }) {
            return agent.localizedName(locale)
        }
        let trimmed = fallback?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? id : trimmed
    }

    private var handoffDialogTitle: String {
        guard let targetID = pendingHandoffAgentID else { return "" }
        let targetName = localizedAgentName(for: targetID)
        return isChineseLocale ? "切换到 \(targetName)" : "Switch to \(targetName)"
    }

    private var handoffDialogMessage: String {
        guard let targetID = pendingHandoffAgentID else { return "" }
        let sourceName = currentAgentName
        let targetAgent = state.agents.first(where: { $0.id == targetID })
        let targetName = localizedAgentName(for: targetID)
        if state.isRunActive || state.isSending {
            return isChineseLocale
                ? "请等待当前回复完成或先停止生成，再携上下文切换。"
                : "Wait for the current reply to finish or stop it before carrying context over."
        }
        if let badge = targetAgent?.externalRuntimeBadge {
            return isChineseLocale
                ? "首条消息将把本对话摘要提供给外部 \(badge) 运行时。"
                : "A summary of this conversation will be shared with \(badge) on your first message."
        }
        return isChineseLocale
            ? "将与 \(sourceName) 的上下文带入 \(targetName) 继续，或开启空白对话。"
            : "Carry context from \(sourceName) to \(targetName), or start a blank chat."
    }

    @ViewBuilder
    private var handoffIncomingBanner: some View {
        if let handoff = state.handoffFrom, !isAssistantConversation {
            let sourceName = localizedAgentName(for: handoff.agentId, fallback: handoff.agentName)
            let sourceTitle = handoff.name?.trimmingCharacters(in: .whitespacesAndNewlines)
            let preview = handoff.contextPreview?.trimmingCharacters(in: .whitespacesAndNewlines)
            let count = handoff.selectedCount ?? 0
            let labelText: String = {
                if count > 0 {
                    return isChineseLocale
                        ? "已承接来自 \(sourceName) 的 \(count) 条上下文"
                        : "Carried \(count) turns from \(sourceName)"
                }
                if let sourceTitle, !sourceTitle.isEmpty {
                    return isChineseLocale
                        ? "承接自 \(sourceName) · \(sourceTitle)"
                        : "Context carried over from \(sourceName) · \(sourceTitle)"
                }
                return isChineseLocale
                    ? "承接自 \(sourceName) 的对话上下文"
                    : "Context carried over from \(sourceName)"
            }()
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 10) {
                    Text(labelText)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let onOpenConversation {
                        Button {
                            onOpenConversation(.existing(
                                id: handoff.conversationId,
                                title: sourceTitle ?? (isChineseLocale ? "原对话" : "Original chat"),
                                agentId: handoff.agentId,
                                projectId: conversation?.projectId
                            ))
                        } label: {
                            Label(isChineseLocale ? "查看原对话" : "Original chat", systemImage: "arrow.left")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(mobileTheme.action)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("chat-handoff-open-source")
                    }
                }
                if state.messages.isEmpty, let preview, !preview.isEmpty {
                    Text(preview)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(2)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(mobileTheme.card, in: .rect(cornerRadius: mobileTheme.corner(12)))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("chat-handoff-incoming-banner")
        }
    }

    @ViewBuilder
    private var handoffOutgoingBanner: some View {
        if let latest = state.handoffs.last, !isAssistantConversation {
            let targetName = localizedAgentName(for: latest.targetAgentId, fallback: latest.targetAgentName)
            HStack(spacing: 10) {
                Text(isChineseLocale
                    ? "已携上下文转交至 \(targetName) 继续推进"
                    : "Continued with \(targetName) in a linked session")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let onOpenConversation {
                    Button {
                        onOpenConversation(.existing(
                            id: latest.conversationId,
                            title: conversation?.title ?? targetName,
                            agentId: latest.targetAgentId,
                            projectId: conversation?.projectId
                        ))
                    } label: {
                        Label(isChineseLocale ? "打开会话" : "Open session", systemImage: "arrow.up.right")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.action)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chat-handoff-open-target")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(mobileTheme.card, in: .rect(cornerRadius: mobileTheme.corner(12)))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("chat-handoff-outgoing-banner")
        }
    }

    private func performAgentHandoff(to targetAgentID: String) async {
        guard let conversation, !conversation.isDraft, !handoffSubmitting else { return }
        handoffSubmitting = true
        handoffError = nil
        defer { handoffSubmitting = false }
        do {
            let response = try await GatewayClient(configuration: configuration).handoffConversation(
                id: conversation.id,
                targetAgentID: targetAgentID,
                confirmRestrictedContext: true
            )
            guard !Task.isCancelled else { return }
            let hasUnsentDraft = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || !attachments.isEmpty || !references.isEmpty
            if hasUnsentDraft {
                let carried = SavedComposerDraft(
                    text: draft,
                    attachments: attachments,
                    references: references,
                    intakeReceipts: intakeReceipts
                )
                let targetScope = ComposerDraftStore.scope(configuration, conversationID: response.conversationId)
                try? ComposerDraftStore().save(carried, scope: targetScope)
                draft = ""
                attachments = []
                references = []
                intakeReceipts = []
                saveComposerDraft()
            }
            if let agent = state.agents.first(where: { $0.id == targetAgentID }) {
                state.select(agent)
            }
            let title = response.session?.name?.trimmingCharacters(in: .whitespacesAndNewlines)
            let resolvedTitle = (title?.isEmpty == false ? title : nil) ?? conversation.title
            let targetSelection = ConversationSelection.existing(
                id: response.conversationId,
                title: resolvedTitle,
                agentId: targetAgentID,
                projectId: response.session?.projectId ?? conversation.projectId
            )
            if !isAssistantConversation, showsFloatingHeader, !automationSetup, conversation.taskID == nil {
                let scope = ComposerDraftStore.accountScope(configuration)
                NewSessionPreferencesStore.shared.rememberSelectedAgent(targetAgentID, scope: scope)
                NewSessionPreferencesStore.shared.rememberLastChatScope(projectID: targetSelection.projectId, scope: scope)
            }
            onOpenConversation?(targetSelection)
        } catch is CancellationError {
            return
        } catch {
            handoffError = error.localizedDescription
        }
    }

    private func requestConversation(_ agentID: String) {
        let currentID = conversation?.agentId ?? state.selectedAgentID
        if canHandoffCurrentConversation, currentID != agentID {
            pendingHandoffAgentID = agentID
            return
        }
        requestStart(.agent(agentID))
    }

    private func requestStart(_ start: PendingConversationStart) {
        if !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty || !references.isEmpty {
            pendingStart = start
        } else {
            performStart(start)
        }
    }

    private func performStart(_ start: PendingConversationStart) {
        switch start {
        case let .agent(id):
            if let agent = state.agents.first(where: { $0.id == id }) {
                state.select(agent)
            }
            if let onStartInheritedConversation {
                let inheritedProjectID = state.contextSummary?.work.project?.id ?? conversation?.projectId
                let inheritedMode = inheritedProjectID == nil
                    ? nil
                    : (state.contextSummary?.environment != nil || conversation?.executionMode != nil ? "local_checkout" : nil)
                onStartInheritedConversation(id, inheritedProjectID, inheritedMode)
            } else {
                onStartConversation(id)
            }
        case let .scoped(project, mode, agent): onStartScopedConversation(project, mode, agent)
        }
    }

    private var chatHeaderIdentity: ChatHeaderIdentityModel {
        ChatHeaderPresentation.headerIdentity(.init(
            conversationTitle: showsSessionConversationTitle ? conversation?.title : nil,
            isDraft: conversation?.isDraft ?? true,
            agentID: currentAgent?.id ?? conversation?.agentId ?? state.selectedAgentID,
            defaultAgentID: state.defaultAgentID,
            agentName: currentAgentName,
            runtimeBadge: currentAgent?.externalRuntimeBadge,
            modelParts: currentModelParts,
            locale: locale
        ))
    }

    private var floatingHeader: some View {
        VStack(alignment: isAssistantConversation ? .center : .leading, spacing: isAssistantConversation ? 6 : 0) {
            if isAssistantConversation {
                ZStack(alignment: .top) {
                    HStack(spacing: 6) {
                        if let onBack {
                            headerButton("返回", icon: Image(systemName: "chevron.backward"), action: onBack)
                                .accessibilityIdentifier(backAccessibilityID)
                        }
                        if let onOpenSidebar {
                            headerButton("打开导航", icon: Image(systemName: "line.3.horizontal"), action: onOpenSidebar)
                                .accessibilityIdentifier(isActive ? "chat-header-sidebar" : "inactive-chat-header-sidebar")
                        }
                        Spacer(minLength: 0)
                        if let browserStatus = activeBrowserLiveStatus, browserStatus.available,
                           !(browserStatus.mode == .extension && browserStatus.resolvedStatus == .needsUser)
                        {
                            BrowserLiveHeaderButton(status: browserStatus, action: openBrowserLiveFromHeader)
                        }
                        headerButton("语音通话", icon: Image(systemName: "phone"), action: startRealtimeVoice)
                            .disabled(!canStartRealtimeVoice)
                            .accessibilityIdentifier(isActive ? "chat-header-voice-call" : "inactive-chat-header-voice-call")
                        continuousReadButton
                    }
                    assistantFloatingCenterHeader
                }
            } else {
                ChatHeaderBarLayout(spacing: 8) {
                    HStack(spacing: 8) {
                        if let onBack {
                            headerButton("返回", icon: Image(systemName: "chevron.backward"), action: onBack)
                                .accessibilityIdentifier(backAccessibilityID)
                        }
                        if let onOpenSidebar {
                            headerButton("打开导航", icon: Image(systemName: "line.3.horizontal"), action: onOpenSidebar)
                                .accessibilityIdentifier(isActive ? "chat-header-sidebar" : "inactive-chat-header-sidebar")
                        }
                    }
                    ChatHeaderIdentityButton(identity: chatHeaderIdentity, avatar: ConfiguredAgentAvatar(
                        configuration: configuration, agent: currentAgent, size: 24,
                        active: isActive && !sidebarOpen, working: state.isRunActive || state.isSending,
                        waiting: state.clarification != nil || state.activePendingSecretRequest != nil || state.runProgress.terminalStatus == "suspended",
                        delivered: state.runProgress.status == "success" || state.runProgress.status == "completed"
                    )) {
                        sessionSheetDestination = .actions
                        showingSessionActions = true
                    }
                    .id(conversation?.id)
                    HStack(spacing: 6) {
                        if let browserStatus = activeBrowserLiveStatus, browserStatus.available,
                           !(browserStatus.mode == .extension && browserStatus.resolvedStatus == .needsUser)
                        {
                            BrowserLiveHeaderButton(status: browserStatus, action: openBrowserLiveFromHeader)
                        }
                        continuousReadButton
                    }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-floating-header")
    }

    private var continuousReadButton: some View {
        ChatContinuousReadButton(
            readAloud: readAloud,
            owner: activeReadAloudOwner,
            isActive: isActive,
            searchOpen: showingMessageSearch
        ) {
            readAloud.show(readAloudObservation, owner: activeReadAloudOwner, locale: locale)
        }
    }

    private var assistantFloatingCenterHeader: some View {
        VStack(spacing: 4) {
            Button {
                onOpenAssistantOverview(conversation?.isDraft == false && !state.messages.isEmpty)
            } label: {
                VStack(spacing: 4) {
                    AssistantAvatar(configuration: configuration, agent: assistantRecord, size: 62,
                                    active: isActive && !showingMessageSearch,
                                    working: state.isRunActive || state.isSending)
                        .background(mobileTheme.panel, in: Circle())
                        .accessibilityHidden(true)
                }
                .frame(maxWidth: 120)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("助理概览")
            .accessibilityIdentifier(isActive ? "chat-header-assistant" : "inactive-chat-header-assistant")
            AssistantChatActivityBar(
                configuration: configuration,
                conversationID: assistantRecord?.conversationId ?? conversation?.id ?? "",
                displayName: currentAgentName,
                isActive: isActive && !showingMessageSearch,
                refreshToken: state.messages.count + (state.isRunActive ? 1 : 0),
                onOpenAttention: onOpenTasks,
                onOpenTask: onOpenAssistantTask
            )
        }
    }

    private func headerButton(_ title: LocalizedStringKey, icon: Image, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            icon.font(.title3).frame(width: 44, height: 44)
                .foregroundStyle(mobileTheme.foreground)
                .contentShape(Circle())
        }
        .buttonStyle(MobilePressStyle(radius: 22, restingBackground: mobileTheme.panel))
        .accessibilityLabel(title)
    }
}

private struct ChatScrollEdgeEffect: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.scrollEdgeEffectHidden(true, for: .top)
        } else {
            content
        }
    }
}

// swiftlint:disable:next type_body_length
struct AssistantProfileView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let conversation: ConversationSelection
    let onSaved: (AssistantRecord) -> Void
    let onModelSaved: (ConversationSelection) -> Void
    let allowsConversationSharing: Bool

    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @State private var record: AssistantRecord
    @State private var name: String
    @State private var appearance: String
    @State private var callMode: AssistantCallMode
    @State private var voiceExpanded = false
    @State private var choosingCallMode = false
    @State private var greetingEnabled: Bool
    @State private var selectedVoice: String
    @State private var voiceProvider: String?
    @State private var voiceModel: String?
    @State private var voiceOptions: [AssistantVoiceOption] = []
    @State private var avatarItem: PhotosPickerItem?
    @State private var avatarPreview: UIImage?
    @State private var uploadingAvatar = false
    @State private var showingShare = false
    @State private var loadingVoices = true
    @State private var loadingProfile = true
    @State private var loadedProfile = false
    @State private var saving = false
    @State private var modelOptions = AssistantOptionsState()
    @State private var modelPickerOpen = false
    @State private var nameSaveTask: Task<Void, Never>?
    @State private var error: String?

    init(configuration: GatewayConfiguration, record: AssistantRecord, conversation: ConversationSelection,
         onSaved: @escaping (AssistantRecord) -> Void,
         onModelSaved: @escaping (ConversationSelection) -> Void = { _ in }, allowsConversationSharing: Bool = false)
    {
        self.configuration = configuration
        self.conversation = conversation
        self.onSaved = onSaved
        self.onModelSaved = onModelSaved
        self.allowsConversationSharing = allowsConversationSharing
        _record = State(initialValue: record)
        _name = State(initialValue: record.displayName)
        _appearance = State(initialValue: record.appearance)
        _callMode = State(initialValue: record.voiceCallPreferences?.enginePreference ?? .auto)
        _greetingEnabled = State(initialValue: record.voiceCallPreferences?.openingGreetingEnabled ?? true)
        _selectedVoice = State(initialValue: record.voicePreference?.voice == "default" ? "" : record.voicePreference?.voice ?? "")
    }

    var body: some View {
        let preview = avatarPreview
        let currentRecord = record
        return NavigationStack {
            Form {
                Section("助手") {
                    PhotosPicker(selection: $avatarItem, matching: .images) {
                        Group {
                            if let preview {
                                Image(uiImage: preview).resizable().scaledToFill().frame(width: 64, height: 64).clipShape(Circle())
                            } else {
                                AssistantAvatar(configuration: configuration, agent: currentRecord, size: 64, active: true)
                            }
                        }.frame(maxWidth: .infinity)
                    }.accessibilityLabel("上传头像")
                        .accessibilityIdentifier("assistant-setting-avatar")
                        .disabled(uploadingAvatar || saving || loadingProfile)
                    TextField("名称", text: $name)
                        .textInputAutocapitalization(.words)
                        .onChange(of: name) { scheduleNameSave() }
                        .onSubmit { saveNow() }
                }
                if allowsConversationSharing {
                    Button("分享会话", systemImage: "square.and.arrow.up") { showingShare = true }
                        .accessibilityIdentifier("assistant-share")
                }
                modelSettings
                callSettings
                if saving {
                    Text("正在保存…").foregroundStyle(.secondary)
                } else if let error {
                    Text(error).foregroundStyle(mobileTheme.danger)
                    Button("重试") { saveNow() }
                }
            }
            .sheet(isPresented: $showingShare) {
                ConversationShareView(configuration: configuration, conversationID: conversation.id)
                    .interactiveDismissDisabled()
                    .mobileSheetPreset(.large)
            }
            .disabled(saving || loadingProfile)
            .redacted(reason: loadingProfile ? .placeholder : [])
            .onChange(of: avatarItem) {
                Task { await uploadAvatar() }
            }
            .task {
                guard !loadedProfile else { return }
                await reloadProfile()
                if !Task.isCancelled {
                    loadedProfile = true
                }
                await loadVoices()
            }
            .task { await loadModelSettings() }
            .navigationDestination(isPresented: $choosingCallMode) {
                List {
                    ForEach(AssistantCallMode.allCases) { mode in
                        Button {
                            callMode = mode
                            choosingCallMode = false
                            saveNow()
                        } label: {
                            HStack {
                                Text(callModeTitle(mode))
                                Spacer()
                                if mode == callMode {
                                    Image(systemName: "checkmark")
                                }
                            }
                        }
                    }
                }
                .navigationTitle("通话模式")
                .navigationBarTitleDisplayMode(.inline)
            }
            .navigationDestination(isPresented: $modelPickerOpen) {
                AssistantOptionPicker(configuration: configuration, conversation: conversation,
                                      state: modelOptions, pickingModel: true,
                                      onSave: onModelSaved)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("关闭", systemImage: "xmark") {
                        nameSaveTask?.cancel()
                        Task {
                            if error != nil {
                                dismiss(); return
                            }
                            if hasProfileChanges {
                                await save()
                            }
                            if error == nil {
                                dismiss()
                            }
                        }
                    }
                    .labelStyle(.iconOnly)
                    .accessibilityIdentifier("assistant-setting-close")
                    .disabled(saving || uploadingAvatar)
                }
            }
            .interactiveDismissDisabled(saving || uploadingAvatar || hasProfileChanges)
        }
    }

    private func callModeTitle(_ mode: AssistantCallMode) -> LocalizedStringKey {
        switch mode {
        case .auto: "自动选择"
        case .natural: "直接对话"
        case .assistant: "语音助手"
        }
    }

    private var callSettings: some View {
        Section("语音通话") {
            Button {
                choosingCallMode = true
            } label: {
                LabeledContent("通话模式") { Text(callModeTitle(callMode)) }
            }
            .accessibilityIdentifier("assistant-setting-call-mode")
            if callMode != .natural {
                DisclosureGroup("声音与问候", isExpanded: $voiceExpanded) {
                    if loadingVoices {
                        Text("音色").redacted(reason: .placeholder)
                    } else if voiceOptions.isEmpty {
                        Button("刷新音色") { Task { await loadVoices() } }
                    } else {
                        Picker("音色", selection: $selectedVoice) {
                            Text("默认声音").tag("")
                            ForEach(voiceOptions.filter { $0.id != "default" }) { option in
                                Text(option.displayNames?[locale.language.languageCode?.identifier == "zh" ? "zh-CN" : "en"] ?? option.name)
                                    .tag(option.id)
                            }
                            if let current = record.voicePreference, current.voice != "default", !voiceOptions.contains(where: { $0.id == current.voice }) {
                                Text(current.voice).tag(current.voice)
                            }
                        }
                        .accessibilityIdentifier("assistant-voice-choice")
                        .onChange(of: selectedVoice) { saveNow() }
                    }
                    if record.voiceCallPreferences != nil {
                        Toggle(locale.language.languageCode?.identifier == "zh" ? "连接时打招呼" : "Greet me when connected",
                               isOn: $greetingEnabled)
                            .onChange(of: greetingEnabled) { saveNow() }
                    }
                }
            }
        }
    }

    private var modelSettings: some View {
        Section("对话模型") {
            if modelOptions.isLoading {
                Text("模型").redacted(reason: .placeholder)
            } else if let error = modelOptions.errorMessage {
                Text(error).foregroundStyle(mobileTheme.danger)
                Button("重试") { Task { await loadModelSettings() } }
            } else {
                Button {
                    modelPickerOpen = true
                } label: {
                    LabeledContent("模型", value: modelOptions.selectedModel?.localizedName(locale)
                        ?? (modelOptions.selectedModelID.isEmpty ? "" : modelOptions.selectedModelID))
                }
                .disabled(modelOptions.models.isEmpty)
                .accessibilityIdentifier("assistant-setting-model")
                if modelOptions.models.isEmpty {
                    Text("暂无可用模型").foregroundStyle(.secondary)
                }
            }
        }
    }

    private func loadModelSettings() async {
        await modelOptions.load(conversation, using: GatewayClient(configuration: configuration))
    }

    private func loadVoices() async {
        loadingVoices = true
        defer { loadingVoices = false }
        do {
            if let options = try await GatewayClient(configuration: configuration).assistantVoiceOptions() {
                voiceProvider = options.provider
                voiceModel = options.model
                voiceOptions = options.voices
            }
        } catch { self.error = error.localizedDescription }
    }

    private func reloadProfile() async {
        loadingProfile = true
        defer { loadingProfile = false }
        do {
            if let updated = try await GatewayClient(configuration: configuration).fetchAssistant() {
                record = updated
                name = updated.displayName
                appearance = updated.appearance
                callMode = updated.voiceCallPreferences?.enginePreference ?? .auto
                greetingEnabled = updated.voiceCallPreferences?.openingGreetingEnabled ?? true
                selectedVoice = updated.voicePreference?.voice == "default" ? "" : updated.voicePreference?.voice ?? ""
                onSaved(updated)
                error = nil
            }
        } catch {
            if !Task.isCancelled {
                self.error = error.localizedDescription
            }
        }
    }

    private func uploadAvatar() async {
        guard let avatarItem, !uploadingAvatar else { return }
        uploadingAvatar = true
        defer { uploadingAvatar = false }
        do {
            guard let data = try await avatarItem.loadTransferable(type: Data.self), let image = UIImage(data: data),
                  let jpeg = image.jpegData(compressionQuality: 0.8), jpeg.count <= 512 * 1024
            else { throw GatewayClientError.server("头像不能超过 512 KB") }
            try await GatewayClient(configuration: configuration).uploadAssistantAvatar(data: jpeg)
            avatarPreview = image; appearance = "custom"
            await save()
        } catch { self.error = error.localizedDescription }
    }

    private var trimmedName: String {
        let value = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        return value.isEmpty ? record.displayName : value
    }

    private var hasProfileChanges: Bool {
        trimmedName != record.displayName || appearance != record.appearance
            || callMode != (record.voiceCallPreferences?.enginePreference ?? .auto)
            || greetingEnabled != (record.voiceCallPreferences?.openingGreetingEnabled ?? true)
            || selectedVoice != savedVoice
    }

    private var savedVoice: String {
        record.voicePreference?.voice == "default" ? "" : record.voicePreference?.voice ?? ""
    }

    private func scheduleNameSave() {
        nameSaveTask?.cancel()
        guard loadedProfile, trimmedName != record.displayName else { return }
        nameSaveTask = Task {
            do { try await Task.sleep(for: .milliseconds(700)) } catch { return }
            await save()
        }
    }

    private func saveNow() {
        nameSaveTask?.cancel()
        Task { await save() }
    }

    private func save() async {
        guard !loadingProfile, !saving, hasProfileChanges else { return }
        error = nil
        saving = true
        defer { saving = false }
        let voicePreference: AssistantVoicePreference? = if selectedVoice == record.voicePreference?.voice
            || (selectedVoice.isEmpty && record.voicePreference?.voice == "default")
        {
            record.voicePreference
        } else if let voiceProvider, let voiceModel {
            selectedVoice.isEmpty ? nil : AssistantVoicePreference(
                provider: voiceProvider, model: voiceModel, voice: selectedVoice
            )
        } else {
            record.voicePreference
        }
        do {
            let updated = try await GatewayClient(configuration: configuration).updateAssistantProfile(
                record: record,
                displayName: trimmedName,
                appearance: appearance,
                voicePreference: voicePreference,
                openingGreetingEnabled: greetingEnabled,
                callMode: callMode
            )
            record = updated
            onSaved(updated)
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct ErrorBanner: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let message: String

    @Environment(\.locale) private var locale

    var body: some View {
        Label(message, systemImage: "exclamationmark.triangle.fill")
            .mobileTextStyle(.secondary)
            .foregroundStyle(mobileTheme.danger)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(mobileTheme.danger.opacity(0.08), in: .rect(cornerRadius: mobileTheme.corner(12)))
            .accessibilityLabel(AppLocalization.resolve("错误：\(message)", locale: locale))
    }
}

private struct ChatConnectionObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let active: Bool
}

private struct ChatConnectionNoticeKey: Equatable {
    let interrupted: Bool
    let retry: Int
}

private struct ConversationLoadKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let transcriptID: String?
    let isDraft: Bool?
    let isForeground: Bool
}

private struct NextTurnObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let transcriptID: String?
    let locale: String
    let revision: Int
}

private struct TaskResultObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let isActive: Bool
}

private struct GeneratedMediaObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let transcriptID: String?
    let busy: Bool
    let visible: Bool
    let musicJobsRevision: Int
}

private extension AssistantView {
    @ViewBuilder
    var assistantConnectionCard: some View {
        if isAssistantConversation, let conversation, !conversation.isDraft {
            AssistantConnectionCard(configuration: configuration, conversationID: conversation.id)
        }
    }

    @ViewBuilder
    var clarificationCard: some View {
        if let clarification = state.clarification, let conversation {
            ClarificationCard(
                clarification: clarification,
                isSubmitting: state.isRespondingToClarification,
                errorMessage: state.clarificationError,
                onRespond: { action, submission in
                    Task {
                        await state.respondToClarification(
                            action: action,
                            submission: submission,
                            in: conversation,
                            using: GatewayClient(configuration: configuration)
                        )
                    }
                },
                onTakeoverBrowser: {
                    composerFocused = false
                    if let status = activeBrowserLiveStatus, status.mode == .managed {
                        browserLive?.openTakeoverDirectly(conversationID: conversation.id, target: status)
                    } else {
                        browserLive?.openViewer(conversationID: conversation.id, preferMiniPiP: false)
                    }
                }
            )
            .id(clarification.id)
        }
    }

    @ViewBuilder
    func secretRequestCard(for request: SecretRequestView) -> some View {
        if let conversation {
            SecretRequestCard(
                request: request,
                isSubmitting: state.submittingSecretRequestIDs.contains(request.requestId),
                errorMessage: state.secretRequestErrors[request.requestId],
                onSubmit: { submission in
                    await state.respondToSecretRequest(
                        request,
                        submission: submission,
                        in: conversation,
                        using: GatewayClient(configuration: configuration)
                    )
                }
            )
            .id(request.requestId)
        }
    }
}

private enum PendingConversationStart {
    case agent(String)
    case scoped(ProjectRecord?, String?, String)
}

private struct ChatMessageSearchView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let messages: [TimelineMessage]
    let configuration: GatewayConfiguration
    let conversationID: String?
    let assistantState: AssistantState
    let readAloud: ChatReadAloud
    let canReadAloud: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @State private var query = ""
    @State private var category = "messages"
    @State private var selectedMessage: TimelineMessage?
    @FocusState private var focused: Bool

    private var categories: [SegmentOption<String>] {
        [
            SegmentOption(id: "messages", title: "chat_search_category_messages", accessibilityID: "chat-search-category-messages"),
            SegmentOption(id: "files", title: "chat_search_category_files", accessibilityID: "chat-search-category-files"),
            SegmentOption(id: "links", title: "chat_search_category_links", accessibilityID: "chat-search-category-links"),
            SegmentOption(id: "images", title: "chat_search_category_images", accessibilityID: "chat-search-category-images")
        ]
    }

    private func content(_ message: TimelineMessage) -> String {
        switch category {
        case "files": return message.attachments.filter { !$0.isImage }.map { $0.name ?? "File" }.joined(separator: "\n")
        case "images": return message.attachments.filter(\.isImage).map { $0.name ?? "Image" }.joined(separator: "\n")
        case "links":
            guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return "" }
            return detector.matches(in: message.text, range: NSRange(message.text.startIndex..., in: message.text))
                .compactMap { $0.url?.absoluteString }.filter { $0.hasPrefix("http") }.joined(separator: "\n") + "\n"
                + message.resultLinks.map(\.url.absoluteString).joined(separator: "\n")
        default: return message.text
        }
    }

    private var results: [TimelineMessage] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return messages.filter { message in
            let text = content(message)
            return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (needle.isEmpty ? category != "messages" : text.localizedCaseInsensitiveContains(needle))
        }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                ForEach(results) { message in
                    Button {
                        focused = false
                        selectedMessage = message
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(content(message)).lineLimit(4).frame(maxWidth: .infinity, alignment: .leading)
                            if let timestampMs = message.timestampMs {
                                Text(verbatim: ChatTimestamp.formatSeparator(timestampMs, locale: locale))
                                    .mobileTextStyle(.caption)
                                    .monospacedDigit()
                                    .foregroundStyle(mobileTheme.tertiary)
                                    .accessibilityIdentifier("chat-search-time-\(message.id)")
                            }
                        }
                        .padding(16).background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
                    }.buttonStyle(.plain).accessibilityIdentifier("chat-search-result-\(message.id)")
                }
                if !query.isEmpty, results.isEmpty {
                    Text(locale.language.languageCode?.identifier == "zh" ? "没有找到相关内容" : "No results")
                        .foregroundStyle(.secondary)
                }
            }.padding(20)
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                SegmentedTabs(options: categories, selected: category, label: "筛选", swipeToSelect: selectedMessage == nil) {
                    category = $0
                    focused = true
                }
                HStack(spacing: 10) {
                    HStack(spacing: 10) {
                        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                        TextField("搜索", text: $query).focused($focused).submitLabel(.search)
                            .onSubmit { focused = false }
                            .accessibilityIdentifier("chat-message-search-input")
                    }.padding(.horizontal, 16).frame(minHeight: 48)
                        .background(mobileTheme.panel, in: .capsule)
                    Button { focused = false; dismiss() } label: {
                        Image(systemName: "xmark").frame(width: 48, height: 48)
                            .background(mobileTheme.panel, in: .circle)
                    }.buttonStyle(.plain).accessibilityLabel("关闭")
                        .accessibilityIdentifier("chat-search-close")
                }
            }.padding(.horizontal, 16).padding(.vertical, 8)
                .background(mobileTheme.canvas)
        }
        .task { focused = true }
        .sheet(item: $selectedMessage) { message in
            NavigationStack {
                ScrollView {
                    VStack(spacing: 0) {
                        if let timestampMs = message.timestampMs {
                            ChatTimeSeparatorView(
                                label: ChatTimestamp.formatSeparator(timestampMs, locale: locale),
                                messageID: message.id
                            )
                        }
                        MessageBubble(message: message, configuration: configuration, conversationID: conversationID,
                                      assistantState: assistantState, readAloud: readAloud, canReadAloud: canReadAloud,
                                      previewEligible: false, onReuseUserText: { _ in })
                    }.padding()
                }.toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("完成") { selectedMessage = nil } }
                }
            }.mobileSheetPreset(.immersive)
        }
    }
}

private struct OptionsObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let agentID: String?
    let isDraft: Bool?
    let model: String?
    let thinkingLevel: String?
    let serviceTier: String?
    let isActive: Bool
}

private struct DraftProjectKey: Equatable {
    let configuration: GatewayConfiguration
    let projectID: String?
    let isActive: Bool
}

private struct ChatStarterObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let projectID: String?
    let locale: String
    let eligible: Bool
}

private struct DesktopChatTarget: Decodable {
    let deviceName: String?
    let deviceState: String?
    let reselectEndpointId: String?
}

private struct DesktopChatTargetSelection: Encodable {
    let endpointId: String
}
