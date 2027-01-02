// swiftlint:disable file_length
import SwiftUI

extension AssistantView {
    var conversationNavigationTitle: String {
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

    var showsConversationTitleInTimeline: Bool {
        guard let title = conversation?.title else { return false }
        return title.count > 14
    }

    var isAssistantConversation: Bool {
        assistantRecord?.isReady == true && conversation?.id == assistantRecord?.conversationId
    }

    var showsStagedProgress: Bool {
        !isAssistantConversation && (state.isRunActive || state.runProgress.terminalStatus != nil)
    }

    var currentAgent: AgentSummary? {
        state.agents.first(where: { $0.id == conversation?.agentId }) ?? state.selectedAgent
    }

    var currentAgentName: String {
        isAssistantConversation
            ? (assistantRecord?.displayName ?? "Ada")
            : (currentAgent?.localizedName(locale) ?? AppLocalization.string("未选择", locale: locale))
    }

    var currentModelParts: ChatHeaderModelParts? {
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

    var currentModelSubtitle: String? {
        currentModelParts?.fullText
    }

    var currentProjectTitle: String? {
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

    var chatContextStrip: ChatContextStripModel? {
        guard !isAssistantConversation else { return nil }
        let work = state.contextSummary?.work
        let env = state.contextSummary?.environment
        return ChatHeaderPresentation.contextStrip(.init(
            projectTitle: currentProjectTitle,
            taskTitle: work?.task?.title,
            taskStatus: work?.task?.status,
            delegatedTaskCount: work?.delegatedTaskCount ?? 0,
            delegatedTasks: work?.delegatedTasks,
            environmentKind: env?.kind ?? conversation?.executionMode,
            branch: env?.branch,
            locale: locale
        ))
    }

    var readAloudObservation: ChatSpeechObservation? {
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

    var assistantAudioObservation: AssistantAudioObservation {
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

    var supportsChatStarters: Bool {
        showsFloatingHeader
            && !isAssistantConversation
            && !automationSetup
            && conversation != nil
            && conversation?.taskID == nil
            && conversation?.agentSetupLanguage == nil
    }

    var isEmptyChatEligibleForStarters: Bool {
        supportsChatStarters
            && state.messages.isEmpty
            && mediaCards.isEmpty
            && state.answeredSecretRequests.isEmpty
            && !showsStagedProgress
            && !isAwaitingConversationHistory
    }

    var isStarterDeckOverlayActive: Bool {
        isEmptyChatEligibleForStarters
            && starterDeck.mode.isOverlayActive
            && !starterDeck.visibleCards.isEmpty
    }

    var starterObservationKey: ChatStarterObservationKey {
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

    func handleStarterFocusCard(_ card: MobileChatStarterCard) {
        if let href = card.navigateHref?.trimmingCharacters(in: .whitespacesAndNewlines),
           !href.isEmpty,
           ChatMessageLink.resolve(href) != nil,
           let url = URL(string: href)
        {
            isActionPanelExpanded = false
            voiceMode = false
            MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) {
                starterDeck.collapse()
            }
            openURL(url)
            return
        }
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

    func handleStarterOverlayClose() {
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

    func handleStarterFeedback(_ action: ChatStarterFeedbackAction, card: MobileChatStarterCard) {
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
    var welcome: some View {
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
                    if !composerFocused, draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !voiceMode {
                        AssistantEmptyHeroIdeaCard { item in
                            applyAssistantIdea(item, sendImmediately: false)
                        }
                        .padding(.top, 4)
                    }
                }
            }
            .padding(.vertical, 28)
            .frame(maxWidth: .infinity)
        }
    }

    var isAssistantColdStart: Bool {
        isAssistantConversation
            && state.messages.isEmpty
            && mediaCards.isEmpty
            && !state.isLoadingHistory
    }

    var hasActiveAssistantIdeaSlots: Bool {
        guard let session = activeIdeaSlotSession,
              !session.item.slots.isEmpty,
              AssistantIdeasCatalog.hasSlots(in: draft) else { return false }
        return true
    }

    var showsAssistantIdeasCollar: Bool {
        guard showsFloatingHeader, isAssistantConversation,
              !voiceMode, !isActionPanelExpanded,
              state.runID == nil, !state.isSending,
              state.clarification == nil, state.activePendingSecretRequest == nil
        else { return false }
        if hasActiveAssistantIdeaSlots {
            return true
        }
        return !composerFocused && draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func applyAssistantIdea(_ item: AssistantIdeaItem, sendImmediately: Bool) {
        isActionPanelExpanded = false
        voiceMode = false
        if sendImmediately {
            activeIdeaSlotSession = nil
            composerFocused = false
            send(overrideText: item.prompt)
            return
        }
        draft = item.prompt
        let initialSlot = AssistantIdeasCatalog.initialSlotIndex(for: item.prompt)
        let caret = AssistantIdeasCatalog.caretOffset(for: item.prompt)
        externalCaretRequest = ComposerCaretRequest(offset: caret)
        if !item.slots.isEmpty, AssistantIdeasCatalog.hasSlots(in: item.prompt) {
            let clampedSlot = min(initialSlot, item.slots.count - 1)
            activeIdeaSlotSession = AssistantIdeaSlotSession(item: item, slotIndex: clampedSlot)
        } else {
            activeIdeaSlotSession = nil
        }
        Task { @MainActor in
            await Task.yield()
            if isActive, !sidebarOpen, !voiceMode, !state.isLoadingHistory {
                composerFocused = true
                await Task.yield()
                if draft == item.prompt {
                    externalCaretRequest = ComposerCaretRequest(offset: caret)
                }
            }
        }
    }

    func applyAssistantIdeaSlotOption(_ option: String) {
        guard let session = activeIdeaSlotSession else { return }
        let replaced = AssistantIdeasCatalog.replaceSlot(
            in: draft,
            slotIndex: session.slotIndex,
            value: option,
            totalSlots: session.item.slots.count
        )
        draft = replaced.text
        externalCaretRequest = ComposerCaretRequest(offset: replaced.caretOffset)
        if let nextIndex = replaced.nextSlotIndex {
            activeIdeaSlotSession = AssistantIdeaSlotSession(item: session.item, slotIndex: nextIndex)
        } else {
            activeIdeaSlotSession = nil
        }
        composerFocused = true
    }

    func openAssistantIdeaLink(_ href: String) {
        guard let url = URL(string: href) else { return }
        composerFocused = false
        isActionPanelExpanded = false
        voiceMode = false
        openURL(url)
    }

    var suggestionKey: NextTurnObservationKey {
        let eligible = isActive && scenePhase == .active && !sidebarOpen && !startingVoice
            && !voiceMode && !isActionPanelExpanded && !state.isLoadingHistory && !state.isSending && !state.isRunActive
            && state.clarification == nil && state.activePendingSecretRequest == nil && draft.isEmpty
            && attachments.isEmpty && references.isEmpty && replyTo == nil && !showingPhotoPicker && !showingFilePicker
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

    var supportsChatSchedule: Bool {
        showsFloatingHeader && !isAssistantConversation && conversation?.isDraft == false
    }

    func openChatScheduleSheet() {
        composerFocused = false
        scheduleSheetPresentation = ChatScheduleSheetPresentation()
    }

    func activeNextTurnSuggestion(for visibleMessages: VisibleTimeline) -> NextTurnSuggestion? {
        guard let last = visibleMessages.last, visibleMessages.message(at: last.offset).role == "assistant" else { return nil }
        let key = suggestionKey
        return state.visibleNextTurnSuggestion(using: configuration).flatMap { item in
            item.conversationId == key.conversationID && item.transcriptId == key.transcriptID &&
                item.locale == key.locale && item.isCurrent ? item : nil
        }
    }

    func nextTurnSuggestionRow(_ suggestion: NextTurnSuggestion, maximumWidth: CGFloat) -> some View {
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

    func sendNextTurnSuggestion(_ item: NextTurnSuggestion) {
        let visibleMessages = VisibleTimeline(state.messages)
        guard canSendOnChatConnection, !importingChatPhotos,
              draft.isEmpty, attachments.isEmpty, references.isEmpty, replyTo == nil,
              item == activeNextTurnSuggestion(for: visibleMessages),
              let text = state.acceptNextTurnSuggestion(item, using: configuration) else { return }
        composerFocused = false
        isActionPanelExpanded = false
        send(overrideText: text)
    }

    func makeComposer() -> AssistantComposer {
        AssistantComposer(
            configuration: configuration,
            isActive: isActive,
            rootChat: rootChat,
            showsComplianceNotice: showsComplianceNotice,
            focusAllowed: isActive && !sidebarOpen && !startingVoice && !state.isLoadingHistory && state.clarification?.kind != "approval",
            connectionReady: (canSendOnChatConnection && queuedHere.isEmpty) ||
                (queueConversation != nil && !draft.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/")),
            isRunActive: state.runID != nil && state.clarification == nil && state.activePendingSecretRequest == nil,
            isStopping: state.isStopping,
            importingPhotos: importingChatPhotos,
            assistantName: isAssistantConversation ? assistantRecord?.displayName : nil,
            draft: $draft,
            attachments: $attachments,
            references: $references,
            replyTo: $replyTo,
            showingPhotoPicker: $showingPhotoPicker,
            showingFilePicker: $showingFilePicker,
            showingCameraPicker: $showingCameraPicker,
            voiceMode: $voiceMode,
            showingReferencePicker: $showingReferencePicker,
            referenceKind: $referenceKind,
            isActionPanelExpanded: $isActionPanelExpanded,
            attachmentError: $attachmentError,
            onSwitchAgent: showsFloatingHeader && !isAssistantConversation ? { showingAgentPicker = true } : nil,
            onOpenChatSchedule: supportsChatSchedule ? { openChatScheduleSheet() } : nil,
            onOpenSideChat: canOpenSideChat ? { openComposerSideChat() } : nil,
            showsVoiceCallInPanel: showsFloatingHeader && !isAssistantConversation,
            canStartVoiceCall: canStartRealtimeVoice,
            onStartVoiceCall: { startRealtimeVoice() },
            onInputFocusChanged: onInputFocusChanged,
            onSend: { send() },
            onStop: isAssistantConversation ? nil : { Task { await state.stop(using: GatewayClient(configuration: configuration)) } },
            onVoiceStart: prepareComposerVoiceInput,
            onVoiceAttachment: { send(voice: $0) },
            externalCaretRequest: externalCaretRequest,
            isComposerFocused: $composerFocused
        )
    }

    func beginReply(to message: TimelineMessage) {
        guard message.canQuote else { return }
        let needsFocusDeferral = voiceMode || isActionPanelExpanded
        isActionPanelExpanded = false
        voiceMode = false
        let author: String = if message.role == "user" {
            isChineseLocale ? "我" : "You"
        } else {
            currentAgentName
        }
        let target = ComposerReplyDraft.from(message: message, authorName: author, locale: locale)
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            replyTo = target
        }
        if !needsFocusDeferral {
            if isActive, !sidebarOpen, !state.isLoadingHistory {
                composerFocused = true
            }
            return
        }
        Task { @MainActor in
            await Task.yield()
            if isActive, !sidebarOpen, !voiceMode, !state.isLoadingHistory {
                composerFocused = true
            }
        }
    }

    func openComposerSideChat() {
        guard let parentID = conversation?.id else { return }
        composerFocused = false
        Task { await sideChats.createAndOpen(parentConversationID: parentID, using: configuration) }
    }

    func prepareComposerVoiceInput() {
        music.yieldAudioSession()
        readAloud.stop()
        assistantAudio.stop()
        presentedGeneratedVideo = nil
    }

    var canStartRealtimeVoice: Bool {
        conversation != nil && !startingVoice && !state.isSending && realtimeVoiceCall.phase == .idle
    }

    func startRealtimeVoice() {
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

    var isChineseLocale: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    var hasProjectWorkspace: Bool {
        state.contextSummary?.work.project?.id != nil && state.contextSummary?.environment != nil
    }

    var canHandoffCurrentConversation: Bool {
        guard onOpenConversation != nil, !isAssistantConversation, showsFloatingHeader,
              let conversation, !conversation.isDraft else { return false }
        return state.messages.contains { $0.role == "user" || $0.role == "assistant" }
    }

    func localizedAgentName(for id: String, fallback: String? = nil) -> String {
        if let agent = state.agents.first(where: { $0.id == id }) {
            return agent.localizedName(locale)
        }
        let trimmed = fallback?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? id : trimmed
    }

    var handoffDialogTitle: String {
        guard let targetID = pendingHandoffAgentID else { return "" }
        let targetName = localizedAgentName(for: targetID)
        return isChineseLocale ? "切换到 \(targetName)" : "Switch to \(targetName)"
    }

    var handoffDialogMessage: String {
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
                ? "首条消息将把本对话摘要同步给外部 \(badge) 助手。"
                : "A summary of this conversation will be shared with \(badge) on your first message."
        }
        return isChineseLocale
            ? "将与 \(sourceName) 的上下文带入 \(targetName) 继续，或开启空白对话。"
            : "Carry context from \(sourceName) to \(targetName), or start a blank chat."
    }

    @ViewBuilder
    var handoffIncomingBanner: some View {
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
    var handoffOutgoingBanner: some View {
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

    func performAgentHandoff(to targetAgentID: String) async {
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
                draft = ""; attachments = []; references = []; intakeReceipts = []; replyTo = nil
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

    func requestConversation(_ agentID: String) {
        let currentID = conversation?.agentId ?? state.selectedAgentID
        if canHandoffCurrentConversation, currentID != agentID {
            pendingHandoffAgentID = agentID
            return
        }
        requestStart(.agent(agentID))
    }

    func requestStart(_ start: PendingConversationStart) {
        if !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty || !references.isEmpty {
            pendingStart = start
        } else {
            performStart(start)
        }
    }

    func performStart(_ start: PendingConversationStart) {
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

    var chatHeaderIdentity: ChatHeaderIdentityModel {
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

    var floatingHeader: some View {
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

    var continuousReadButton: some View {
        ChatContinuousReadButton(
            readAloud: readAloud,
            owner: activeReadAloudOwner,
            isActive: isActive,
            searchOpen: showingMessageSearch
        ) {
            readAloud.show(readAloudObservation, owner: activeReadAloudOwner, locale: locale)
        }
    }

    var assistantFloatingCenterHeader: some View {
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

    func headerButton(_ title: LocalizedStringKey, icon: Image, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            icon.font(.title3).frame(width: 44, height: 44)
                .foregroundStyle(mobileTheme.foreground)
                .contentShape(Circle())
        }
        .buttonStyle(MobilePressStyle(radius: 22, restingBackground: mobileTheme.panel))
        .accessibilityLabel(title)
    }
}
