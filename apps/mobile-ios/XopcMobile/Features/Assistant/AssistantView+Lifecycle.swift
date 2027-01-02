// swiftlint:disable file_length
import SwiftUI

extension AssistantView {
    var assistantReadTarget: AssistantReadTarget? {
        guard isActive, !showingMessageSearch, let conversation, !conversation.isDraft,
              assistantRecord?.conversationId == conversation.id, state.isCurrentConversation(conversation.id),
              !state.isLoadingHistory, state.errorMessage == nil,
              let transcriptID = state.historyTranscriptID(for: conversation) else { return nil }
        return AssistantReadTarget(conversationID: conversation.id, transcriptID: transcriptID,
                                   lastSeq: state.loadedHistorySeq ?? 0)
    }

    var sessionReadTarget: AssistantReadTarget? {
        guard isActive, !showingMessageSearch, let conversation, !conversation.isDraft,
              assistantRecord?.conversationId != conversation.id, state.isCurrentConversation(conversation.id),
              !state.isLoadingHistory, state.errorMessage == nil,
              let transcriptID = state.historyTranscriptID(for: conversation) else { return nil }
        return AssistantReadTarget(conversationID: conversation.id, transcriptID: transcriptID,
                                   lastSeq: state.loadedHistorySeq ?? 0)
    }

    var unreadHistoryToLoad: AssistantUnreadSnapshot? {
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

    var desktopTargetObservationKey: String {
        "\(ComposerDraftStore.accountScope(configuration))|\(conversation?.id ?? "")|\(isActive && scenePhase == .active)|\(desktopTargetRetry)"
    }

    var browserLiveObservationKey: String {
        "\(ComposerDraftStore.accountScope(configuration))|\(conversation?.id ?? "")|\(isActive && scenePhase == .active)|\(state.isRunActive)"
    }

    var activeBrowserLiveStatus: BrowserPreviewStatus? {
        guard let conversation, !conversation.isDraft else { return nil }
        return browserLive?.status(for: conversation.id)
    }

    func openBrowserLiveFromHeader() {
        guard let conversation, !conversation.isDraft, let browserLive else { return }
        if let status = activeBrowserLiveStatus, status.resolvedStatus == .needsUser, status.mode == .managed {
            browserLive.openTakeoverDirectly(conversationID: conversation.id, target: status)
        } else {
            browserLive.openViewer(conversationID: conversation.id, preferMiniPiP: false)
        }
    }

    func observeDesktopTarget() async {
        guard let conversation, !conversation.isDraft else {
            desktopChatTarget = nil
            return
        }
        // Keep the last known desktop target cached across tab switches so returning
        // to the chat tab does not flash the execution-target collar off and back on.
        guard isActive, scenePhase == .active else { return }
        let client = GatewayClient(configuration: configuration)
        while !Task.isCancelled {
            do {
                let response: GatewayEnvelope<DesktopChatTarget> = try await client
                    .request(path: "/api/endpoint-tools/targets/\(conversation.id)")
                guard !Task.isCancelled else { return }
                guard let target = response.payload, target.deviceName != nil else {
                    desktopChatTarget = nil
                    return
                }
                desktopChatTarget = target
                try await Task.sleep(for: .seconds(5))
            } catch { return }
        }
    }

    func reselectDesktopTarget(_ endpointID: String) async {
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

    var desktopTargetNeedsAttention: Bool {
        guard let state = desktopChatTarget?.deviceState else { return false }
        return state == "offline" || state == "authorization_required" || state == "reselect"
    }

    @ViewBuilder
    func desktopTargetBadge(_ target: DesktopChatTarget, name: String) -> some View {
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

    var showsDraftQuickSetup: Bool {
        showsFloatingHeader && !rootChat && !isAssistantConversation
            && conversation?.isDraft == true && state.messages.isEmpty
    }

    var canOpenSideChat: Bool {
        showsFloatingHeader && !isAssistantConversation && conversation?.isDraft == false
    }

    var sessionSideChats: [SideChatView] {
        guard canOpenSideChat else { return [] }
        return sideChats.items(for: conversation?.id)
    }

    var ownsSideChatSheet: Bool {
        guard isActive, canOpenSideChat, sideChats.sheetPresented, let openID = sideChats.openID else {
            return false
        }
        if let item = sideChats.item(for: openID), !item.parentConversationId.isEmpty {
            return item.parentConversationId == conversation?.id
        }
        return true
    }

    var ownsSideChatQuotaSheet: Bool {
        isActive && canOpenSideChat && sideChats.quotaSheetPresented
    }

    var activeStarterContextBinding: MobileChatStarterContextBinding? {
        guard isEmptyChatEligibleForStarters else { return nil }
        return starterDeck.activeContextBinding
    }

    var showsBottomContextCollar: Bool {
        guard showsFloatingHeader else { return false }
        if isAssistantConversation {
            return showsAssistantIdeasCollar
        }
        let hasStarterContext = activeStarterContextBinding != nil
        let hasSideChats = !sessionSideChats.isEmpty
        let hasContent = conversation?.isDraft == false || chatContextStrip != nil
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
    var composerContextChips: some View {
        if isAssistantConversation {
            AssistantIdeasCollarView(
                isColdStart: isAssistantColdStart,
                activeSlotSession: hasActiveAssistantIdeaSlots ? activeIdeaSlotSession : nil,
                onOpenSheet: {
                    composerFocused = false
                    isActionPanelExpanded = false
                    showingAssistantIdeas = true
                },
                onSelectSlotOption: { option in
                    applyAssistantIdeaSlotOption(option)
                },
                onExitSlotSession: {
                    MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                        activeIdeaSlotSession = nil
                    }
                }
            )
        } else {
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
            if let conversation, !conversation.isDraft {
                CompanionJobsButton(client: GatewayClient(configuration: configuration), conversationID: conversation.id,
                                    isChinese: locale.language.languageCode?.identifier == "zh", running: state.isRunActive,
                                    active: isActive && scenePhase == .active)
                    .id(configuration.baseURL.absoluteString + conversation.id)
            }
            if let target = desktopChatTarget, let name = target.deviceName {
                desktopTargetBadge(target, name: name)
            }
        }
    }

    func sideChatCollarChip(_ entry: SideChatView, index: Int) -> some View {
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
    func sideChatCollarMenu(_ entry: SideChatView, isEnded: Bool) -> some View {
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

    var chatLayout: AnyView {
        let showCollar = showsBottomContextCollar
        return AnyView(VStack(spacing: 0) {
            content
                .accessibilityHidden(!isActive)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
                .contentShape(.rect)
                .simultaneousGesture(TapGesture().onEnded {
                    composerFocused = false
                    if isActionPanelExpanded {
                        withAnimation(MobileMotion.animation(MobileMotion.exitDuration, reduceMotion: reduceMotion)) {
                            isActionPanelExpanded = false
                        }
                    }
                }, including: (composerFocused || isActionPanelExpanded) && !isStarterDeckOverlayActive ? .all : .none)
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
                    ChatConnectionNotice(phase: transportPhase, stage: chatConnectionNoticeStage,
                                         syncFailed: state.historyConnectionError,
                                         isCloud: configuration.isCloud,
                                         onRetry: retryChatConnection)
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
                if conversation != nil, !composerHidden {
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
                }
                .padding(.top, 8)
                .padding(.bottom, isAssistantConversation ? 6 : 8)
                .frame(maxWidth: .infinity)
                .accessibilityHidden(!isActive)
            }
        })
    }

    var chatHeaderClearance: CGFloat {
        if !showsFloatingHeader, extraTopClearance > 0 {
            return chatTopInset + extraTopClearance
        }
        let measuredHeight = isAssistantConversation ? assistantHeaderHeight : ordinaryHeaderHeight
        let headerHeight = showsFloatingHeader && measuredHeight > 0
            ? measuredHeight + (isAssistantConversation ? 14 : 16) : (isAssistantConversation ? 114 : 66)
        return chatTopInset + headerHeight + (pinsPlayingMusic ? stickyMusicHeight + (isAssistantConversation ? 4 : 6) : 0)
    }

    var pinsPlayingMusic: Bool {
        guard isActive, music.phase == .playing, let track = music.track,
              track.conversationID == conversation?.id, !visibleMusicCardIDs.contains(track.id) else { return false }
        return mediaCards.contains { $0.kind == .music && $0.id == track.id }
    }

    var chatLifecycle: AnyView {
        AnyView(chatSelectionLifecycle
            .onChange(of: sessionActionsRequest) {
                sessionSheetDestination = .actions
                showingSessionActions = true
            }
            .onChange(of: messageSearchRequest) { showingMessageSearch = true }
            .fullScreenCover(isPresented: $showingMessageSearch, onDismiss: {
                if let targetID = queuedSearchJumpID {
                    queuedSearchJumpID = nil
                    pendingSearchJumpID = targetID
                }
            }) {
                ChatMessageSearchView(
                    messages: state.messages,
                    configuration: configuration,
                    conversationID: conversation?.id,
                    assistantState: state,
                    readAloud: readAloud,
                    canReadAloud: realtimeVoiceCall.phase == .idle,
                    onJumpToMessage: { messageID in
                        queuedSearchJumpID = messageID
                        showingMessageSearch = false
                    }
                )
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
            .sheet(isPresented: $showingAssistantIdeas, onDismiss: {
                guard let action = pendingAssistantIdeaAction else { return }
                pendingAssistantIdeaAction = nil
                switch action {
                case let .prefill(item):
                    applyAssistantIdea(item, sendImmediately: false)
                case let .directSend(item):
                    applyAssistantIdea(item, sendImmediately: true)
                case let .navigate(href):
                    openAssistantIdeaLink(href)
                }
            }) {
                AssistantIdeasSheetView(
                    isColdStart: isAssistantColdStart,
                    onPrefill: { item in
                        pendingAssistantIdeaAction = .prefill(item)
                    },
                    onDirectSend: { item in
                        pendingAssistantIdeaAction = .directSend(item)
                    },
                    onNavigate: { href in
                        pendingAssistantIdeaAction = .navigate(href)
                    }
                )
                .mobileSheetPreset(.large)
            }
            .onChange(of: draft) { _, newDraft in
                if activeIdeaSlotSession != nil, !AssistantIdeasCatalog.hasSlots(in: newDraft) {
                    activeIdeaSlotSession = nil
                }
            }
            .onChange(of: conversation?.id) {
                activeIdeaSlotSession = nil
                showingAssistantIdeas = false
                pendingAssistantIdeaAction = nil
            }
            .onChange(of: isActionPanelExpanded, initial: true) { _, shown in onActionPanelVisibilityChanged(shown) })
    }

    var chatSelectionLifecycle: AnyView {
        AnyView(chatDraftLifecycle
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
                applyPendingDraftHandoffIfNeeded()
                applyExternalSendRequestIfNeeded()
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
                restoreComposerDraft()
                applyExternalSendRequestIfNeeded()
            }
            .onDisappear(perform: chatDidDisappear))
    }

    var chatDraftLifecycle: AnyView {
        AnyView(chatObservation
            .onChange(of: draft) {
                attachmentError = nil
                if readAloud.owner == activeReadAloudOwner, readAloud.errorMessage != nil {
                    readAloud.dismissError()
                }
                scheduleComposerSave()
            }
            .onChange(of: attachments) { scheduleComposerSave() }
            .onChange(of: references) { scheduleComposerSave() }
            .onChange(of: replyTo) { scheduleComposerSave() }
            .onChange(of: conversation?.transcriptId) { oldTranscriptID, newTranscriptID in
                if let oldTranscriptID, let newTranscriptID, oldTranscriptID != newTranscriptID, replyTo != nil {
                    replyTo = nil
                    saveComposerDraft()
                }
            }
            .onChange(of: externalIntake?.id) { handleExternalIntake() }
            .onChange(of: pendingDraftHandoff?.id, initial: true) { applyPendingDraftHandoffIfNeeded() }
            .onChange(of: externalSendRequest?.id, initial: true) { applyExternalSendRequestIfNeeded() }
            .onChange(of: sidebarOpen) {
                if sidebarOpen {
                    isActionPanelExpanded = false
                    starterDeck.resetPresentationState()
                }
            })
    }

    func applyPendingDraftHandoffIfNeeded() {
        guard isActive, conversation != nil, let handoff = pendingDraftHandoff else { return }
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

    func applyExternalSendRequestIfNeeded() {
        guard isActive, let conversation, !composerHidden, let request = externalSendRequest,
              consumedExternalSendID != request.id else { return }
        let expectedScope = ComposerDraftStore.scope(configuration, conversationID: conversation.id)
        guard composerDraftScope == expectedScope else { return }
        consumedExternalSendID = request.id
        let trimmed = request.text.trimmingCharacters(in: .whitespacesAndNewlines)
        onConsumeExternalSend?(request.id)
        guard !trimmed.isEmpty else { return }
        composerFocused = false
        voiceMode = false
        isActionPanelExpanded = false
        send(overrideText: trimmed)
    }

    func chatDidDisappear() {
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

    var chatObservation: AnyView {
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
                for await phase in await host.transportStateChanges() {
                    guard !Task.isCancelled else { return }
                    transportPhase = phase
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
                let isRemoteRoute = RouteKind.classify(url: configuration.baseURL) == .remote
                let graceMs = (transportPhase.isOffline || !isRemoteRoute) ? 1500 : 3000
                do {
                    if !alreadyVisible {
                        try await Task.sleep(for: .milliseconds(graceMs))
                    }
                    chatConnectionNoticeStage = 1
                    try await Task.sleep(for: .milliseconds(alreadyVisible ? 9000 : (isRemoteRoute ? 9000 : 6500)))
                    chatConnectionNoticeStage = 2
                } catch { return }
            }
            .onChange(of: transportPhase) { previous, phase in
                syncRetrySeconds = 2
                if phase.isConnected, chatConnectionObservation.active {
                    synchronizeChatConnection()
                }
                if previous.isOffline, phase.isRecovering, chatConnectionNoticeStage > 0 {
                    chatConnectionNoticeStage = 1
                    chatConnectionRetry += 1
                }
            }
            .onChange(of: configuration) {
                transportPhase = .available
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
                let gateway = GatewayClient(configuration: configuration)
                let assistantState = state
                await withTaskGroup(of: Void.self) { group in
                    group.addTask {
                        await assistantState.observeTaskResults(in: conversation, using: gateway)
                    }
                    group.addTask {
                        await assistantState.observeBrowserInteractions(in: conversation, using: gateway)
                    }
                }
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

    func retryChatConnection() {
        guard configuration.isUsableForNetwork else { return }
        if transportPhase.isConnected {
            synchronizeChatConnection()
        } else if transportPhase.isRecovering {
            chatConnectionRetry += 1
            Task {
                let host = await DeviceEndpointPool.shared.host(for: GatewayClient(configuration: configuration))
                await host.retryConnection()
            }
        }
    }

    func synchronizeChatConnection() {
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

    var generatedMediaScope: GeneratedMediaState.Scope? {
        guard let conversation, !conversation.isDraft, let transcriptID = state.historyTranscriptID(for: conversation) else { return nil }
        return .init(id: conversation.id, transcriptID: transcriptID, account: ComposerDraftStore.accountScope(configuration))
    }

    var mediaCards: [GeneratedMediaCard] {
        generatedMedia.cards(in: generatedMediaScope)
    }

    var generatedMediaLifecycle: AnyView {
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
}

private struct CompanionJobsButton: View {
    struct Plane: Decodable {
        let version, minVersion: Int
        let capabilities: [String]
        let control: Bool?
    }

    struct Compatibility: Decodable {
        let executionPlane: Plane?
    }

    struct Workspace: Decodable {
        let workspaceId, label: String
    }

    struct Device: Decodable {
        let endpointId: String?
        let displayName, kind, lifecycle: String
        let workspaces: [Workspace]
    }

    struct Targets: Decodable {
        let devices: [Device]
    }

    struct Selection: Codable {
        let endpointId: String
        let workspaceId, workspaceLabel: String?
    }

    struct Approval: Decodable {
        let approvalId, summary: String
        let expiresAt: Double?
    }

    struct Delivery: Decodable {
        let state: String
        let worktreeBranch: String?
    }

    struct Job: Decodable {
        let jobId, title, status, deviceName, kind: String
        let workspaceLabel, summary, error: String?
        let pendingApproval: Approval?
        let delivery: Delivery
        let cancelPending: Bool?
    }

    struct Jobs: Decodable {
        let jobs: [Job]
    }

    let client: GatewayClient
    let conversationID: String
    let isChinese, running, active: Bool
    @State private var open = false
    @State private var devices: [Device] = []
    @State private var jobs: [Job] = []
    @State private var selected: Selection?
    @State private var busy = false
    @State private var issue: String?
    @State private var compatible = false
    @State private var generation = 0
    @State private var discard: String?

    private func label(_ status: String) -> String {
        let labels = ["created": "准备中", "waiting_device": "等待设备", "awaiting_approval": "等待授权",
                      "running": "执行中", "awaiting_input": "等待输入", "cancelling": "正在停止",
                      "succeeded": "已完成", "failed": "失败", "cancelled": "已停止", "unknown": "待确认"]
        return isChinese ? labels[status] ?? status : status.replacingOccurrences(of: "_", with: " ")
    }

    var body: some View {
        Button { open = true } label: {
            Label(jobs.contains { $0.status == "awaiting_approval" } ? label("awaiting_approval")
                : selected?.workspaceLabel ?? (isChinese ? "执行环境" : "Execution"), systemImage: "desktopcomputer")
                .font(.caption).lineLimit(1)
        }
        .buttonStyle(.bordered)
        .task(id: "\(open)-\(active)-\(running)-\(generation)") {
            guard active else { return }
            do {
                if !compatible || open {
                    let info: GatewayEnvelope<Compatibility> = try await client.request(path: "/api/endpoint-tools/compatibility")
                    try Task.checkCancellation()
                    guard let plane = info.payload?.executionPlane, plane.minVersion <= 1, plane.version >= 1,
                          plane.capabilities.contains("execution.plane.v1")
                    else {
                        compatible = false
                        issue = isChinese ? "请更新客户端和网关" : "Update the app and gateway"
                        return
                    }
                    guard plane.control == true else {
                        compatible = false
                        issue = isChinese ? "当前账号没有执行控制权限" : "This account cannot control execution"
                        return
                    }
                    compatible = true
                    issue = nil
                }
                let target: GatewayEnvelope<Selection> = try await client.request(path: "/api/endpoint-tools/targets/\(conversationID)",
                                                                                  queryItems: [URLQueryItem(name: "optional", value: "1")])
                try Task.checkCancellation()
                selected = target.payload
                if open {
                    let response: GatewayEnvelope<Targets> = try await client.request(path: "/api/execution/environments")
                    try Task.checkCancellation()
                    devices = response.payload?.devices.filter { ["desktop", "sandbox"].contains($0.kind) } ?? []
                }
                repeat {
                    let response: GatewayEnvelope<Jobs> = try await client.request(path: "/api/execution/jobs",
                                                                                   queryItems: [URLQueryItem(name: "conversationId", value: conversationID)])
                    try Task.checkCancellation()
                    jobs = response.payload?.jobs ?? []
                    if !open, jobs.allSatisfy({ ["succeeded", "failed", "cancelled", "unknown"].contains($0.status) }) {
                        return
                    }
                    try await Task.sleep(for: .seconds(open ? 3 : 8))
                } while !Task.isCancelled
            } catch {
                if !Task.isCancelled {
                    issue = error.localizedDescription
                }
            }
        }
        .sheet(isPresented: $open) {
            NavigationStack {
                List {
                    if let issue {
                        Text(issue).foregroundStyle(.red)
                        Button(isChinese ? "重试" : "Retry") { self.issue = nil; generation += 1 }
                    }
                    if compatible {
                        Section(isChinese ? "本次会话" : "This conversation") {
                            ForEach(devices.indices, id: \.self) { index in
                                let device = devices[index]
                                if let endpoint = device.endpointId, device.lifecycle == "online" {
                                    if device.workspaces.isEmpty {
                                        selectButton(device, endpoint, nil)
                                    }
                                    ForEach(device.workspaces, id: \.workspaceId) { workspace in selectButton(device, endpoint, workspace) }
                                } else {
                                    Text(device.displayName + " · " + device.lifecycle).foregroundStyle(.secondary)
                                }
                            }
                            if selected != nil {
                                Button(isChinese ? "取消固定" : "Unpin") { send("/api/endpoint-tools/targets/" + conversationID, "DELETE") }
                                    .disabled(running)
                            }
                        }
                        Section(isChinese ? "执行任务" : "Jobs") {
                            if jobs.isEmpty {
                                Text(isChinese ? "暂无任务" : "No jobs")
                            }
                            ForEach(jobs, id: \.jobId) { job in jobRow(job) }
                        }
                    }
                }
                .disabled(busy)
                .navigationTitle(isChinese ? "执行环境" : "Execution")
                .toolbar { Button(isChinese ? "完成" : "Done") { open = false } }
                .confirmationDialog(isChinese ? "丢弃工作区中的所有更改？" : "Discard all worktree changes?",
                                    isPresented: Binding(get: { discard != nil }, set: {
                                        if !$0 {
                                            discard = nil
                                        }
                                    }), presenting: discard) { path in
                    Button(isChinese ? "丢弃" : "Discard", role: .destructive) { send(path, "POST", ["action": "discard"]) }
                }
            }
        }
    }

    private func selectButton(_ device: Device, _ endpoint: String, _ workspace: Workspace?) -> some View {
        Button {
            var fields = ["endpointId": endpoint]
            fields["workspaceId"] = workspace?.workspaceId
            fields["workspaceLabel"] = workspace?.label
            send("/api/endpoint-tools/targets/" + conversationID, "PUT", fields)
        } label: {
            HStack {
                Text(device.displayName + (workspace.map { " · " + $0.label + " · " + String($0.workspaceId.prefix(8)) } ?? ""))
                if selected?.endpointId == endpoint, selected?.workspaceId == workspace?.workspaceId {
                    Image(systemName: "checkmark")
                }
            }
        }.disabled(running)
    }

    private func jobRow(_ job: Job) -> some View {
        let path = "/api/execution/jobs/" + job.jobId
        return VStack(alignment: .leading, spacing: 8) {
            Text(job.title).font(.headline)
            Text([job.deviceName, job.workspaceLabel, label(job.status)].compactMap(\.self).joined(separator: " · ")).font(.caption)
            if let message = job.error ?? job.summary {
                Text(message).lineLimit(6)
            }
            if job.cancelPending == true {
                Text(isChinese ? "等待电脑确认停止" : "Waiting for stop confirmation")
            }
            if job.kind == "coding_agent", job.status == "awaiting_approval", let request = job.pendingApproval {
                Text(request.summary)
                if let expiry = request.expiresAt, expiry > Date.now.timeIntervalSince1970 * 1000 {
                    HStack {
                        Button(isChinese ? "允许本次" : "Allow once") { send(path + "/approvals/" + request.approvalId, "POST", ["decision": "approve"]) }
                        Button(isChinese ? "拒绝" : "Deny") { send(path + "/approvals/" + request.approvalId, "POST", ["decision": "deny"]) }
                    }
                } else {
                    Text(isChinese ? "授权已过期" : "Approval expired")
                }
            }
            if job.kind == "coding_agent", job.cancelPending != true, ["running", "awaiting_approval", "awaiting_input", "unknown"].contains(job.status) {
                Button(isChinese ? "停止" : "Stop", role: .destructive) { send(path + "/cancel", "POST") }
            }
            if ["succeeded", "failed", "cancelled"].contains(job.status), ["none", "ready_for_review"].contains(job.delivery.state), job.delivery.worktreeBranch != nil {
                HStack {
                    if job.status == "succeeded" {
                        Button(isChinese ? "合并到当前分支" : "Merge into current branch") { send(path + "/finalize", "POST", ["action": "merge_to_current"]) }
                    }
                    Button(isChinese ? "保留分支" : "Keep branch") { send(path + "/finalize", "POST", ["action": "keep_branch"]) }
                    Button(isChinese ? "丢弃" : "Discard", role: .destructive) { discard = path + "/finalize" }
                }
            }
        }.buttonStyle(.borderless)
    }

    private func send(_ path: String, _ method: String, _ fields: [String: String] = [:]) {
        guard compatible, !busy else { return }
        busy = true
        issue = nil
        Task {
            defer {
                busy = false
                generation += 1
            }
            do {
                let _: IgnoredResponse = try await client.request(path: path, method: method,
                                                                  body: method == "DELETE" ? nil : JSONEncoder().encode(fields))
            } catch { issue = error.localizedDescription }
        }
    }
}
