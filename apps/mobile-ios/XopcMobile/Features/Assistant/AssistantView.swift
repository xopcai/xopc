// swiftlint:disable file_length
import SwiftUI

// swiftlint:disable:next type_body_length
struct AssistantView<Dock: View>: View {
    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.openURL) var openURL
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
    var showsComplianceNotice = true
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
    var automationRuns: [AutomationRunRecord] = []
    var automationName: String?
    var focusedAutomationRunID: String?
    var onTapAutomationHeader: (() -> Void)?
    var onOpenRunDiagnostics: ((AutomationRunRecord) -> Void)?
    var onCancelAutomationRun: ((AutomationRunRecord) -> Void)?
    var onRerunAutomationRun: ((AutomationRunRecord) -> Void)?
    var onFixAutomationRun: ((AutomationRunRecord) -> Void)?
    var composerHidden = false
    var extraTopClearance: CGFloat = 0
    var externalSendRequest: ExternalChatSendRequest?
    var onConsumeExternalSend: ((UUID) -> Void)?
    var externalReadAloudOwner: UUID?
    var externalIntake: ExternalIntakeBatch?
    var onExternalIntakeFinished: (UUID, String?) -> Void = { _, _ in }
    var pendingDraftHandoff: AssistantDraftHandoff?
    var onConsumeDraftHandoff: (UUID) -> Void = { _ in }
    let bottomDock: (AssistantComposer) -> Dock

    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @Environment(\.locale) var locale
    @Environment(\.colorScheme) var colorScheme
    @Environment(\.scenePhase) var scenePhase
    @Environment(BrowserLiveStore.self) var browserLive: BrowserLiveStore?
    @AppStorage(ChatAppearance.collapseLongMessagesKey) var collapseLongMessages = ChatAppearance.defaultCollapseLongMessages

    @FocusState var composerFocused: Bool
    @State var externalCaretRequest: ComposerCaretRequest?
    @State var consumedExternalSendID: UUID?
    @State var state = AssistantState()
    @State var outbox = ChatOutbox.shared
    @State var draft = ""
    @State var composerDraftScope: String?
    @State var intakeReceipts: [UUID] = []
    @State var composerSaveTask: Task<Void, Never>?
    @State var attachments: [MessageAttachment] = []
    @State var references: [ContextReference] = []
    @State var replyTo: ComposerReplyDraft?
    @State var attachmentError: String?
    @State var showingPhotoPicker = false
    @State var importingChatPhotos = false
    @State var showingFilePicker = false
    @State var showingCameraPicker = false
    @State var voiceMode = false
    @State var showingReferencePicker = false
    @State var referenceKind = ContextReferenceKind.note
    @State var isActionPanelExpanded = false
    @State var showingSessionActions = false
    @State var sessionSheetDestination: AssistantSheetDestination = .actions
    @State var options = AssistantOptionsState()
    @State var draftProjectName: String?
    @State var sharingConversation = false
    @State var showingAgentPicker = false
    @State var selectedPickerAgent: String?
    @State var selectedPickerProjectAgent: (ProjectRecord, String)?
    @State var searchAfterOptions = false
    @State var scheduleAfterOptions = false
    @State var showingMessageSearch = false
    @State var scheduleSheetPresentation: ChatScheduleSheetPresentation?
    @State var showingAssistantIdeas = false
    @State var pendingAssistantIdeaAction: PendingAssistantIdeaAction?
    @State var activeIdeaSlotSession: AssistantIdeaSlotSession?
    let readAloud = ChatReadAloud.shared
    @State var readAloudOwner = UUID()
    var activeReadAloudOwner: UUID {
        externalReadAloudOwner ?? readAloudOwner
    }

    @State var assistantAudio = AssistantAudioAutoplay()
    @State var generatedMedia = GeneratedMediaState()
    @State var presentedGeneratedVideo: GeneratedMediaCard?
    let music = GeneratedMusicPlayback.shared
    @State var visibleMusicCardIDs: Set<String> = []
    @State var startingVoice = false
    @State var voiceStartError: String?
    @State var voiceMaterializationIDs: [String: String] = [:]
    @State var isAtBottom = true
    @State var pendingStart: PendingConversationStart?
    @State var pendingHandoffAgentID: String?
    @State var handoffSubmitting = false
    @State var handoffError: String?
    @State var chatTopInset: CGFloat = 0
    @State var assistantHeaderHeight: CGFloat = 0
    @State var ordinaryHeaderHeight: CGFloat = 0
    @State var positionedTimeline = false
    @State var timelineRevealed = false
    @State var timelineConversationID: String?
    @State var readingHistory = ChatReadingHistory()
    @State var timelineScrollCommands = ChatTimelineScrollCommands()
    @State var stickyMusicHeight: CGFloat = 0
    @State var followingBottom = true
    @State var showJumpBottom = false
    @State var unseenReplyCount = 0
    @State var lastObservedAssistantMessageID: String?
    @State var foregroundPushOwner = UUID()
    @State var bottomJumpID: UUID?
    @State var userScrollingMessages = false
    @State var highlightedMessageID: String?
    @State var queuedSearchJumpID: String?
    @State var pendingSearchJumpID: String?
    @State var highlightClearTask: Task<Void, Never>?

    @State var sideChats = SideChatStore.shared
    @State var companionJobs = CompanionJobsController()
    @State var transportPhase: TransportPhase = .available
    @State var chatConnectionNoticeStage = 0
    @State var chatConnectionRetry = 0
    @State var syncRetrySeconds = 2

    var canSendOnChatConnection: Bool {
        transportPhase.isConnected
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

    var chatConnectionObservation: ChatConnectionObservationKey {
        .init(
            configuration: configuration,
            active: isActive && scenePhase != .background && conversation != nil && configuration.isUsableForNetwork
        )
    }

    @State var backgroundPauseTask: Task<Void, Never>?
    @State var conversationSuspendedInBackground = false
    @State var timestampReferenceDate = Date()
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
            .task(id: companionJobsObservationKey) { await observeCompanionJobs() }
            .onChange(of: conversation?.id) { _, _ in companionJobs.reset() }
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

    var chatBody: AnyView {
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
                        agents: state.agents,
                        readAloud: readAloud,
                        sideChatID: sideChatID,
                        parentConversationID: parentID,
                        onCollapse: { sideChats.collapse() },
                        onQuoteToMainChat: { text in
                            draft = SideChatPresentation.formatQuoteForMainChat(text, existingDraft: draft)
                            composerFocused = true
                        },
                        onOpenPromotedChat: { cid in
                            let promoted = sideChats.item(for: sideChatID)
                            onOpenConversation?(ConversationSelection.existing(
                                id: cid,
                                title: promoted?.preview?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
                                    ? (promoted?.preview ?? "Side chat")
                                    : "Side chat",
                                agentId: promoted?.config.agentId ?? conversation?.agentId ?? "main",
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

    var content: AnyView {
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
            } else if conversation == nil, !automationRuns.isEmpty {
                messageTimeline(cards: cards)
            } else if state.isLoading, state.agents.isEmpty, automationRuns.isEmpty {
                if automationSetup {
                    ChatTimelineSkeletonView(topClearance: chatHeaderClearance)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ProgressView("正在连接助手…")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else if let errorMessage = state.errorMessage, state.agents.isEmpty, automationRuns.isEmpty {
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
                if automationSetup {
                    ChatTimelineSkeletonView(topClearance: chatHeaderClearance)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ProgressView("正在读取消息…")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else if state.messages.isEmpty, automationRuns.isEmpty, cards.isEmpty, state.answeredSecretRequests.isEmpty, !state.hasBrowserInteractions, !showsStagedProgress {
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
                                if let name = automationName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
                                    ContentUnavailableView(
                                        name,
                                        systemImage: "clock",
                                        description: Text("随时与 Ada 对话调整计划、修改规则，或点击右上角运行。")
                                    )
                                } else {
                                    ContentUnavailableView("用对话创建定时任务", systemImage: "clock",
                                                           description: Text("告诉助理何时运行、要做什么。发送前可以编辑。"))
                                }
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
}
