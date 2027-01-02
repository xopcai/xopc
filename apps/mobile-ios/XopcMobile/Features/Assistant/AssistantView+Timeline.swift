// swiftlint:disable file_length
import SwiftUI

extension AssistantView {
    func loadChat() async {
        await state.loadConversation(conversation, using: GatewayClient(configuration: configuration))
        if let conversation, state.unavailableConversationID == conversation.id, !Task.isCancelled {
            await onConversationUnavailable(conversation.id)
        }
    }

    var isLoadedCurrentConversation: Bool {
        guard let conversation else { return false }
        return conversation.isDraft || state.isCurrentConversation(conversation.id)
    }

    var isAwaitingConversationHistory: Bool {
        guard let conversation, !conversation.isDraft else { return false }
        return state.isLoadingHistory || !state.isCurrentConversation(conversation.id)
    }

    func performImmediateBottomScroll(_ scroller: ScrollViewProxy, animated: Bool = false) {
        if #available(iOS 18, *) {
            timelineScrollCommands.scrollToBottom(animated: animated)
        } else if animated, !reduceMotion {
            withAnimation(MobileMotion.standardCurve(duration: MobileMotion.standardDuration)) {
                scroller.scrollTo("chat-bottom", anchor: .bottom)
            }
        } else {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { scroller.scrollTo("chat-bottom", anchor: .bottom) }
        }
    }

    func scheduleBottomScroll(_ scroller: ScrollViewProxy) {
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

    func messageTimeline(cards: [String: [GeneratedMediaCard]]) -> AnyView {
        AnyView(ZStack {
            if !timelineRevealed {
                ChatTimelineSkeletonView(topClearance: chatHeaderClearance)
                    .allowsHitTesting(false)
                    .transition(.opacity)
            }
            GeometryReader { viewport in
                messageTimelineScrollView(cards: cards, viewport: viewport)
            }
        }
        .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: timelineRevealed))
    }

    func messageTimelineScrollView(cards: [String: [GeneratedMediaCard]], viewport: GeometryProxy) -> AnyView {
        let maximumMessageWidth = ChatAppearance.maximumMessageWidth(in: viewport.size.width)
        let globalFrame = viewport.frame(in: .global)
        let headerOffset = max(0, chatHeaderClearance)
        let messageViewportBounds = CGRect(
            x: globalFrame.minX,
            y: globalFrame.minY + headerOffset,
            width: globalFrame.width,
            height: max(0, globalFrame.height - headerOffset)
        )
        return AnyView(ScrollViewReader { scroller in
            applyTimelineObservers(
                to: ScrollView {
                    timelineContent(cards: cards, maximumMessageWidth: maximumMessageWidth,
                                    viewportHeight: viewport.size.height, scroller: scroller)
                }
                .id(conversation?.id)
                .scrollDismissesKeyboard(.interactively)
                .modifier(ChatTimelineAlignment(
                    commands: timelineScrollCommands,
                    keepBottomAnchored: followingBottom && !userScrollingMessages,
                    preserveBottomOnGrowth: state.isLoadingOlderHistory,
                    shiftWithKeyboard: composerFocused && !userScrollingMessages
                ) { finishBottomJump($0, scroller: scroller) })
                .accessibilityIdentifier(isActive ? "chat-message-timeline" : "inactive-chat-message-timeline")
                .contentMargins(.top, chatHeaderClearance, for: .scrollContent)
                .contentMargins(.bottom, 24, for: .scrollContent)
                .coordinateSpace(name: "chat-scroll")
                .environment(\.chatMessageViewportBounds, messageViewportBounds)
                .opacity(timelineRevealed ? 1 : 0)
                .animation(
                    timelineRevealed ? MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion) : nil,
                    value: timelineRevealed
                ),
                viewportHeight: viewport.size.height,
                scroller: scroller
            )
            .modifier(timelineScrollInteraction())
            .overlay(alignment: .bottom) {
                jumpToBottomButton(scroller)
                    .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: showJumpBottom)
                    .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: unseenReplyCount)
            }
        })
    }

    private func applyTimelineObservers(
        to content: some View,
        viewportHeight: CGFloat,
        scroller: ScrollViewProxy
    ) -> some View {
        content
            .task(id: foregroundPushSyncKey) { syncForegroundPushState() }
            .onDisappear {
                MobilePush.shared.clearActiveForegroundChat(owner: foregroundPushOwner)
                resetTimelineTasksOnDisappear()
            }
            .onChange(of: state.isLoadingHistory, initial: true) {
                trackUnseenAssistantReply()
                restoreTimeline(scroller)
            }
            .onChange(of: state.messages.last) {
                trackUnseenAssistantReply()
                restoreTimeline(scroller)
                scheduleBottomScroll(scroller)
            }
            .onChange(of: automationRuns) {
                restoreTimeline(scroller)
                scheduleBottomScroll(scroller)
            }
            .onChange(of: chatHeaderClearance) { scheduleBottomScroll(scroller) }
            .onChange(of: followingBottom) {
                if followingBottom {
                    unseenReplyCount = 0
                }
                scheduleBottomScroll(scroller)
            }
            .onChange(of: sidebarOpen) { handleTimelineSidebarChange(scroller) }
            .onChange(of: viewportHeight, initial: true) { oldHeight, newHeight in
                handleTimelineViewportHeightChange(oldHeight: oldHeight, newHeight: newHeight, scroller: scroller)
            }
            .onChange(of: scrollToLatestToken) {
                guard scrollToLatestToken > 0, isActive else { return }
                scrollToLatestMessage(scroller)
            }
            .onChange(of: pendingSearchJumpID) {
                handlePendingSearchJump(scroller: scroller)
            }
    }

    private var foregroundPushSyncKey: String {
        "\(configuration.localIdentity ?? "")|\(conversation?.id ?? "")|\(isActive)|\(scenePhase == .active)"
    }

    private func syncForegroundPushState() {
        guard isActive, scenePhase == .active, let conversationID = conversation?.id else {
            MobilePush.shared.clearActiveForegroundChat(owner: foregroundPushOwner)
            return
        }
        let gatewayID = configuration.localIdentity.flatMap { GatewayPairingService.shared.gatewayID(profileID: $0) }
        MobilePush.shared.setActiveForegroundChat(
            owner: foregroundPushOwner,
            gatewayID: gatewayID,
            conversationID: conversationID
        )
    }

    private func handlePendingSearchJump(scroller: ScrollViewProxy) {
        guard let targetID = pendingSearchJumpID else { return }
        pendingSearchJumpID = nil
        jumpToQuotedMessage(targetID, scroller: scroller)
    }

    private func handleTimelineViewportHeightChange(oldHeight: CGFloat, newHeight: CGFloat, scroller: ScrollViewProxy) {
        readingHistory.timelineHeight = newHeight
        restoreTimeline(scroller)
        guard abs(newHeight - oldHeight) > 1 else { return }
        if timelineRevealed, oldHeight > 0, newHeight < oldHeight,
           isActive, !sidebarOpen, followingBottom || isAtBottom, !userScrollingMessages, bottomJumpID == nil
        {
            readingHistory.bottomScrollTask?.cancel()
            readingHistory.bottomScrollTask = nil
            performImmediateBottomScroll(scroller, animated: true)
        } else {
            scheduleBottomScroll(scroller)
        }
    }

    func resetTimelineTasksOnDisappear() {
        bottomJumpID = nil
        readingHistory.bottomScrollTask?.cancel(); readingHistory.bottomScrollTask = nil
        readingHistory.revealTask?.cancel(); readingHistory.revealTask = nil
        highlightClearTask?.cancel(); highlightClearTask = nil
        highlightedMessageID = nil
        if !timelineRevealed {
            positionedTimeline = false
        }
    }

    func handleTimelineSidebarChange(_ scroller: ScrollViewProxy) {
        if sidebarOpen {
            readingHistory.bottomScrollTask?.cancel()
            readingHistory.bottomScrollTask = nil
        } else {
            scheduleBottomScroll(scroller)
        }
    }

    func timelineScrollInteraction() -> ChatScrollInteraction {
        ChatScrollInteraction(onStart: {
            if isActionPanelExpanded {
                withAnimation(MobileMotion.animation(MobileMotion.exitDuration, reduceMotion: reduceMotion)) {
                    isActionPanelExpanded = false
                }
            }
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
            followingBottom = isAtBottom
            userScrollingMessages = false
            if followingBottom, let scope = timelineReadingScope {
                readingHistory.removeAnchor(for: scope)
            }
        }, onDirectionChange: { towardLatest in
            if userScrollingMessages {
                readingHistory.towardLatest = towardLatest
                showJumpBottom = towardLatest && !isAtBottom
            }
        }, onBottomChange: { updateBottomState($0) }, onNearTop: {
            triggerLoadOlderHistory()
        })
    }

    func triggerLoadOlderHistory() {
        guard timelineRevealed,
              !followingBottom,
              state.hasOlderHistory,
              !state.isLoadingHistory,
              !state.isLoadingOlderHistory,
              !state.olderHistoryError
        else { return }
        let gateway = GatewayClient(configuration: configuration)
        Task { await state.loadOlderHistory(using: gateway) }
    }

    private var olderHistoryIndicator: some View {
        HStack {
            Spacer()
            if state.olderHistoryError {
                Button(AppLocalization.string("重试加载更早消息", locale: locale)) {
                    let gateway = GatewayClient(configuration: configuration)
                    Task { await state.loadOlderHistory(using: gateway) }
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(mobileTheme.action)
                .frame(minHeight: 36)
                .accessibilityIdentifier("chat-load-older-retry")
            } else {
                ProgressView()
                    .controlSize(.small)
                    .frame(height: 32)
                    .accessibilityIdentifier("chat-loading-older")
                    .onAppear { triggerLoadOlderHistory() }
            }
            Spacer()
        }
    }

    func updateBottomState(_ atBottom: Bool) {
        isAtBottom = atBottom
        if atBottom {
            showJumpBottom = false
            unseenReplyCount = 0
        }
    }

    func trackUnseenAssistantReply() {
        guard !state.isLoadingHistory, isLoadedCurrentConversation else { return }
        let latestKey = state.messages
            .last(where: { $0.role == "assistant" && $0.isVisibleInTimeline && $0.answerConfirmed })
            .map { $0.turnId ?? $0.id }
        if let prior = lastObservedAssistantMessageID,
           let latestKey,
           latestKey != prior,
           positionedTimeline,
           !followingBottom,
           !isAtBottom
        {
            unseenReplyCount = min(99, unseenReplyCount + 1)
        }
        if let latestKey {
            lastObservedAssistantMessageID = latestKey
        }
    }

    @ViewBuilder
    func jumpToBottomButton(_ scroller: ScrollViewProxy) -> some View {
        if positionedTimeline, !followingBottom, !isAtBottom, showJumpBottom || unseenReplyCount > 0 {
            Button {
                triggerJumpToBottom(scroller)
            } label: {
                jumpToBottomButtonLabel
            }
            .buttonStyle(.plain)
            .accessibilityLabel("回到最新消息")
            .accessibilityValue(AppLocalization.string(state.isRunActive ? "正在回答" : "最新消息", locale: locale))
            .accessibilityIdentifier("chat-jump-bottom")
            .padding(.bottom, 8)
            .transition(reduceMotion ? .opacity : .scale(scale: 0.84).combined(with: .opacity))
        }
    }

    private func triggerJumpToBottom(_ scroller: ScrollViewProxy) {
        guard bottomJumpID == nil else { return }
        showJumpBottom = false
        unseenReplyCount = 0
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
            withAnimation(reduceMotion ? nil : MobileMotion.standardCurve(duration: MobileMotion.standardDuration)) {
                scroller.scrollTo("chat-bottom", anchor: .bottom)
            } completion: {
                finishBottomJump(jumpID, scroller: scroller)
            }
        }
    }

    @ViewBuilder
    private var jumpToBottomButtonLabel: some View {
        if unseenReplyCount > 0, !state.isRunActive {
            HStack(spacing: 5) {
                Image(systemName: "arrow.down")
                    .font(.system(size: 14, weight: .semibold))
                Text(unseenReplyCount >= 99 ? "99+" : "\(unseenReplyCount)")
                    .font(.caption.weight(.semibold))
                    .monospacedDigit()
            }
            .foregroundStyle(mobileTheme.onAction)
            .padding(.horizontal, 12)
            .frame(height: 36)
            .background(mobileTheme.action, in: .capsule)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(.capsule)
        } else {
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
    }

    func scrollToLatestMessage(_ scroller: ScrollViewProxy) {
        readingHistory.bottomScrollTask?.cancel()
        readingHistory.bottomScrollTask = nil
        userScrollingMessages = false
        followingBottom = true
        showJumpBottom = false
        unseenReplyCount = 0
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

    func finishBottomJump(_ id: UUID, scroller: ScrollViewProxy) {
        guard bottomJumpID == id else { return }
        bottomJumpID = nil
        scheduleBottomScroll(scroller)
    }

    func timelineContent(cards: [String: [GeneratedMediaCard]], maximumMessageWidth: CGFloat,
                         viewportHeight: CGFloat, scroller: ScrollViewProxy) -> some View
    {
        syncTimelineRowActions(scroller: scroller)
        // Lazy height estimates can leave SwiftUI in a layout loop on long Markdown rows.
        return VStack(spacing: ChatAppearance.messageSpacing) {
            timelineRows(cards: cards, maximumMessageWidth: maximumMessageWidth,
                         viewportHeight: viewportHeight, scroller: scroller)
        }
        .coordinateSpace(name: "chat-timeline-content")
        .padding(.horizontal, ChatAppearance.timelineHorizontalPadding)
        .padding(.vertical, 16)
        .frame(maxWidth: 720)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder func timelineRows(cards: [String: [GeneratedMediaCard]], maximumMessageWidth: CGFloat,
                                   viewportHeight: CGFloat, scroller: ScrollViewProxy) -> some View
    {
        let layout = TimelineLayout(messageWidth: maximumMessageWidth, viewportHeight: viewportHeight,
                                    headerClearance: chatHeaderClearance,
                                    readingScope: userScrollingMessages ? timelineReadingScope : nil,
                                    scroller: scroller)
        if let errorMessage = state.errorMessage {
            ErrorBanner(message: errorMessage)
        }
        assistantConnectionCard
        handoffIncomingBanner
        if state.hasOlderHistory {
            olderHistoryIndicator
        }
        let visibleMessages = VisibleTimeline(state.messages)
        let anchoredInteractions = browserInteractionsByMessage(in: state.messages)
        if automationRuns.isEmpty {
            standardTimelineRows(
                visibleMessages: visibleMessages,
                cards: cards,
                anchoredInteractions: anchoredInteractions,
                layout: layout
            )
        } else {
            mergedAutomationTimelineRows(
                visibleMessages: visibleMessages,
                cards: cards,
                anchoredInteractions: anchoredInteractions,
                layout: layout
            )
        }
        if let unanchored = cards[""] {
            generatedMediaRows(unanchored, maximumWidth: maximumMessageWidth, viewportHeight: viewportHeight)
        }
        timelineBrowserInteractions(
            forms: anchoredInteractions.unanchoredForms,
            takeovers: anchoredInteractions.unanchoredTakeovers
        )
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

    private func standardTimelineRows(
        visibleMessages: VisibleTimeline,
        cards: [String: [GeneratedMediaCard]],
        anchoredInteractions: AnchoredBrowserInteractions,
        layout: TimelineLayout
    ) -> some View {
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
                interactions: anchoredInteractions,
                separator: separator,
                layout: layout
            )
        }
    }

    @ViewBuilder
    private func mergedAutomationTimelineRows(
        visibleMessages: VisibleTimeline,
        cards: [String: [GeneratedMediaCard]],
        anchoredInteractions: AnchoredBrowserInteractions,
        layout: TimelineLayout
    ) -> some View {
        let entries = AutomationTimelineEntry.merge(visibleMessages: visibleMessages, runs: automationRuns)
        ForEach(Array(entries.enumerated()), id: \.element.id) { offset, entry in
            switch entry {
            case let .message(_, message, _):
                let label = ChatTimestamp.separatorLabel(at: offset, now: timestampReferenceDate, locale: locale) { idx in
                    switch entries[idx] {
                    case let .message(_, item, _): item.timestampMs
                    case let .run(_, runTimestamp): runTimestamp
                    }
                }
                let separator = label.map { (label: $0, topPadding: CGFloat(offset == 0 ? 0 : 4)) }
                timelineMessageRow(
                    message,
                    media: cards[message.id] ?? [],
                    interactions: anchoredInteractions,
                    separator: separator,
                    layout: layout
                )
            case let .run(run, timestampMs):
                VStack(spacing: 0) {
                    ChatTimeSeparatorView(
                        label: ChatTimestamp.formatSeparator(timestampMs, now: timestampReferenceDate, locale: locale),
                        messageID: "automation-run-\(run.id)",
                        topPadding: offset == 0 ? 0 : 8
                    )
                    AutomationRunTimelineEntryView(
                        run: run,
                        automationName: automationName,
                        configuration: configuration,
                        fallbackConversationID: conversation?.id,
                        composerHidden: composerHidden,
                        isHighlighted: focusedAutomationRunID == run.id,
                        onTapHeader: onTapAutomationHeader,
                        onOpenDiagnostics: onOpenRunDiagnostics,
                        onCancelRun: onCancelAutomationRun,
                        onRerun: onRerunAutomationRun,
                        onFixWithAda: onFixAutomationRun
                    )
                }
                .id("automation-run-row-\(run.id)")
            }
        }
    }

    private struct AnchoredBrowserInteractions {
        var formsByMessage: [String: [BrowserInputFormView]] = [:]
        var takeoversByMessage: [String: [BrowserTakeoverView]] = [:]
        var unanchoredForms: [BrowserInputFormView] = []
        var unanchoredTakeovers: [BrowserTakeoverView] = []
    }

    private func browserInteractionsByMessage(in messages: [TimelineMessage]) -> AnchoredBrowserInteractions {
        var result = AnchoredBrowserInteractions()
        guard state.hasBrowserInteractions else { return result }

        func anchorScrollID(for runID: String) -> String? {
            guard !runID.isEmpty else { return nil }
            let anchor = messages.last { $0.role == "assistant" && $0.turnId == runID && $0.isVisibleInTimeline }
                ?? messages.last { $0.role == "user" && $0.turnId == runID }
            return anchor?.scrollID
        }

        for form in state.browserInputForms {
            if let anchorID = anchorScrollID(for: form.runId) {
                result.formsByMessage[anchorID, default: []].append(form)
            } else {
                result.unanchoredForms.append(form)
            }
        }
        for takeover in state.browserTakeovers {
            if let anchorID = anchorScrollID(for: takeover.runId) {
                result.takeoversByMessage[anchorID, default: []].append(takeover)
            } else {
                result.unanchoredTakeovers.append(takeover)
            }
        }
        return result
    }

    @ViewBuilder
    func timelineBrowserInteractions(
        forms: [BrowserInputFormView],
        takeovers: [BrowserTakeoverView]
    ) -> some View {
        if let conversation, !conversation.isDraft, !forms.isEmpty || !takeovers.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(forms) { form in
                    BrowserInputCard(
                        form: form,
                        conversation: conversation,
                        state: state,
                        configuration: configuration,
                        onDismissKeyboard: { composerFocused = false }
                    )
                }
                ForEach(takeovers) { takeover in
                    BrowserTakeoverCard(
                        takeover: takeover,
                        conversation: conversation,
                        state: state,
                        configuration: configuration,
                        browserLive: browserLive,
                        onDismissKeyboard: { composerFocused = false }
                    )
                }
            }
        }
    }

    var hasVisibleAssistantReplyAfterLastUser: Bool {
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
    var timelineActivity: some View {
        if showsStagedProgress {
            LiveExecutionStatusBar(
                configuration: configuration,
                isAssistantConversation: false,
                assistantRecord: assistantRecord,
                agent: currentAgent,
                progress: state.runProgress,
                paused: state.clarification != nil || state.activePendingSecretRequest != nil || state.hasActiveBrowserInteraction,
                connected: canSendOnChatConnection
            )
            .id("live-execution-agent")
        } else if isAssistantConversation, state.isRunActive, state.errorMessage == nil,
                  state.clarification == nil, state.activePendingSecretRequest == nil,
                  !state.hasActiveBrowserInteraction,
                  state.runProgress.runningTool != nil || !hasVisibleAssistantReplyAfterLastUser
        {
            LiveExecutionStatusBar(
                configuration: configuration,
                isAssistantConversation: true,
                assistantRecord: assistantRecord,
                agent: currentAgent,
                progress: state.runProgress,
                paused: false,
                connected: canSendOnChatConnection
            )
            .id("live-execution-assistant")
        }
    }

    @ViewBuilder
    func timelineBottomMarker(scroller: ScrollViewProxy, viewportHeight: CGFloat) -> some View {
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

    struct TimelineLayout {
        let messageWidth: CGFloat
        let viewportHeight: CGFloat
        let headerClearance: CGFloat
        let readingScope: String?
        let scroller: ScrollViewProxy
    }

    private func timelineMessageRow(_ message: TimelineMessage, media: [GeneratedMediaCard],
                                    interactions: AnchoredBrowserInteractions,
                                    separator: (label: String, topPadding: CGFloat)?,
                                    layout: TimelineLayout) -> some View
    {
        let readingScope = layout.readingScope
        let headerClearance = layout.headerClearance
        return VStack(spacing: 0) {
            if let separator {
                ChatTimeSeparatorView(label: separator.label, messageID: message.id, topPadding: separator.topPadding)
            }
            VStack(spacing: ChatAppearance.messageSpacing) {
                timelineMessageBubble(message, maximumWidth: layout.messageWidth, scroller: layout.scroller)
                timelineBrowserInteractions(
                    forms: interactions.formsByMessage[message.scrollID] ?? [],
                    takeovers: interactions.takeoversByMessage[message.scrollID] ?? []
                )
                generatedMediaRows(media, maximumWidth: layout.messageWidth,
                                   viewportHeight: layout.viewportHeight)
            }
        }
        .id(message.scrollID)
        .onGeometryChange(for: CGRect?.self) { geometry in
            guard readingScope != nil else { return nil }
            let frame = geometry.frame(in: .named("chat-scroll"))
            return frame.minY <= headerClearance + 20 && frame.maxY > headerClearance ? frame : nil
        } action: { frame in
            if let frame, userScrollingMessages, let readingScope {
                readingHistory.saveAnchor(
                    ChatReadingAnchor(id: message.scrollID, offset: frame.minY - headerClearance, rowHeight: frame.height),
                    for: readingScope
                )
            }
        }
    }

    private func syncTimelineRowActions(scroller: ScrollViewProxy) {
        readingHistory.onReuseUserText = { draft = $0 }
        readingHistory.onReading = {
            followingBottom = false
            showJumpBottom = false
            readingHistory.bottomScrollTask?.cancel()
            readingHistory.bottomScrollTask = nil
        }
        readingHistory.onEditScheduleProposal = { proposal in
            composerFocused = false
            scheduleSheetPresentation = ChatScheduleSheetPresentation(proposal: proposal)
        }
        readingHistory.onAskInSideChat = { snippet, sourceMessageID in
            askInSideChat(snippet, sourceMessageID: sourceMessageID)
        }
        readingHistory.onReply = { beginReply(to: $0) }
        readingHistory.onJumpToMessage = { jumpToQuotedMessage($0, scroller: scroller) }
        readingHistory.onStopRun = {
            Task { await state.stop(using: GatewayClient(configuration: configuration)) }
        }
        readingHistory.dismissKeyboardIfNeeded = {
            guard composerFocused else { return false }
            composerFocused = false
            return true
        }
    }

    func timelineMessageBubble(_ message: TimelineMessage, maximumWidth: CGFloat, scroller _: ScrollViewProxy) -> some View {
        TimelineMessageBubbleHost(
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
            maximumWidth: maximumWidth,
            animateStreaming: followingBottom && !sidebarOpen && !userScrollingMessages,
            canAskInSideChat: canOpenSideChat,
            isHighlighted: highlightedMessageID == message.scrollID,
            canSwipeToReply: isActive && !sidebarOpen,
            canStopRun: state.isRunActive && message.role == "assistant" && message.turnId == state.runID,
            isStoppingRun: state.isStopping,
            actions: readingHistory
        )
        .equatable()
    }

    func jumpToQuotedMessage(_ targetID: String, scroller: ScrollViewProxy) {
        let trimmed = targetID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let target = state.messages.first(where: { message in
                  message.transcriptEntryId == trimmed
                      || message.id == trimmed
                      || message.clientMessageID == trimmed
                      || message.scrollID == trimmed
              })
        else { return }
        followingBottom = false
        bottomJumpID = nil
        readingHistory.bottomScrollTask?.cancel()
        readingHistory.bottomScrollTask = nil
        withAnimation(MobileMotion.animation(MobileMotion.emphasisDuration, reduceMotion: reduceMotion)) {
            scroller.scrollTo(target.scrollID, anchor: .center)
        }
        highlightClearTask?.cancel()
        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
            highlightedMessageID = target.scrollID
        }
        highlightClearTask = Task {
            do { try await Task.sleep(for: .milliseconds(1300)) } catch { return }
            guard !Task.isCancelled else { return }
            MobileMotion.perform(MobileMotion.emphasisDuration, reduceMotion: reduceMotion) {
                if highlightedMessageID == target.scrollID {
                    highlightedMessageID = nil
                }
            }
            highlightClearTask = nil
        }
    }

    func askInSideChat(_ snippet: String, sourceMessageID: String) {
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
    func generatedMediaRows(_ cards: [GeneratedMediaCard], maximumWidth: CGFloat, viewportHeight: CGFloat) -> some View {
        if let id = conversation?.id, conversation?.isDraft == false, !cards.isEmpty {
            let headerClearance = chatHeaderClearance
            VStack(spacing: 12) {
                ForEach(cards) { card in
                    GeneratedMediaRow(card: card, canConfirm: generatedMedia.canConfirm && !state.isRunActive,
                                      submitting: generatedMedia.submitting, error: card.isDraft ? generatedMedia.error : nil,
                                      isMusicPlaying: card.kind == .music && music.track?.id == card.id
                                          && music.track?.conversationID == id && music.phase == .playing,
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

    func musicTrack(_ card: GeneratedMediaCard, conversationID: String) -> GeneratedMusicTrack {
        GeneratedMusicTrack(configurationScope: ComposerDraftStore.accountScope(configuration),
                            conversationID: conversationID, id: card.id, title: card.title,
                            source: conversationNavigationTitle, lyrics: card.item.lyrics,
                            duration: card.item.durationMs.map { Double($0) / 1000 },
                            sourceAgentID: conversation?.agentId)
    }

    func playGeneratedMedia(_ card: GeneratedMediaCard, conversationID: String) {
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

    var timelineReadingScope: String? {
        guard let id = conversation?.id else { return nil }
        let transcript = state.historyTranscriptID(for: conversation) ?? ""
        return "\(ComposerDraftStore.accountScope(configuration))|\(id)|\(transcript)"
    }

    func resetTimelineIfNeeded() {
        let conversationID = conversation?.id
        guard timelineConversationID != conversationID else { return }
        timelineConversationID = conversationID
        isAtBottom = true
        followingBottom = true
        showJumpBottom = false
        unseenReplyCount = 0
        lastObservedAssistantMessageID = nil
        readingHistory.towardLatest = false
        positionedTimeline = false
        timelineRevealed = false
        userScrollingMessages = false
        bottomJumpID = nil
        readingHistory.bottomScrollTask?.cancel()
        readingHistory.bottomScrollTask = nil
        readingHistory.revealTask?.cancel()
        readingHistory.revealTask = nil
        highlightClearTask?.cancel()
        highlightClearTask = nil
        highlightedMessageID = nil
    }

    func scheduleInitialTimelineReveal(_ scroller: ScrollViewProxy, savedAnchor: (id: String, alignment: CGFloat)?) {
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

    private func scrollToFocusedAutomationRun(_ anchor: (id: String, alignment: CGFloat), scroller: ScrollViewProxy) {
        followingBottom = false
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            scroller.scrollTo(anchor.id, anchor: .center)
        }
        scheduleInitialTimelineReveal(scroller, savedAnchor: anchor)
    }

    func restoreTimeline(_ scroller: ScrollViewProxy) {
        resetTimelineIfNeeded()
        let focusedRunAnchor: (id: String, alignment: CGFloat)? = focusedAutomationRunID.flatMap { runID in
            automationRuns.contains(where: { $0.id == runID }) ? (id: "automation-run-row-\(runID)", alignment: 0.5) : nil
        }
        if conversation == nil, !automationRuns.isEmpty {
            guard !positionedTimeline, readingHistory.timelineHeight > 0 else { return }
            positionedTimeline = true
            if let focusedRunAnchor {
                scrollToFocusedAutomationRun(focusedRunAnchor, scroller: scroller)
            } else {
                performImmediateBottomScroll(scroller)
                scheduleInitialTimelineReveal(scroller, savedAnchor: nil)
            }
            return
        }
        guard !positionedTimeline, !state.isLoadingHistory, let id = conversation?.id,
              isLoadedCurrentConversation else { return }
        if state.messages.isEmpty, automationRuns.isEmpty {
            positionedTimeline = true
            timelineRevealed = true
            return
        }
        guard readingHistory.timelineHeight > 0 else { return }
        positionedTimeline = true
        if let focusedRunAnchor {
            scrollToFocusedAutomationRun(focusedRunAnchor, scroller: scroller)
            return
        }
        let draftScope = "\(ComposerDraftStore.accountScope(configuration))|\(id)|"
        if let scope = timelineReadingScope, let saved = readingHistory.anchor(for: scope) ?? readingHistory.anchor(for: draftScope),
           state.messages.contains(where: { $0.scrollID == saved.id })
        {
            followingBottom = false
            let travel = readingHistory.timelineHeight - chatHeaderClearance - 24 - saved.rowHeight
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
        readingHistory.bottomScrollTask?.cancel()
        readingHistory.bottomScrollTask = nil
        bottomJumpID = nil
        followingBottom = true
        showJumpBottom = false
        if state.messages.isEmpty {
            timelineRevealed = true
        }
        if let scope = timelineReadingScope {
            readingHistory.removeAnchor(for: scope)
        }
        if #available(iOS 18, *) {
            timelineScrollCommands.scrollToBottom(animated: false)
        }
    }
}

struct ChatReadingAnchor {
    let id: String
    let offset: CGFloat
    let rowHeight: CGFloat
}

/// Scroll callbacks and row action closures update this cache without invalidating the message hierarchy.
@MainActor
final class ChatReadingHistory {
    var towardLatest = false
    var timelineHeight: CGFloat = 0
    var bottomScrollTask: Task<Void, Never>?
    var revealTask: Task<Void, Never>?
    var onReuseUserText: (String) -> Void = { _ in }
    var onReading: () -> Void = {}
    var onEditScheduleProposal: (ChatScheduleProposalPresentation) -> Void = { _ in }
    var onAskInSideChat: (String, String) -> Void = { _, _ in }
    var onReply: (TimelineMessage) -> Void = { _ in }
    var onJumpToMessage: (String) -> Void = { _ in }
    var onStopRun: () -> Void = {}
    var dismissKeyboardIfNeeded: () -> Bool = { false }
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

/// Equatable barrier around `MessageBubble` so composer focus, keyboard transitions,
/// and draft typing skip re-evaluating unchanged bubbles in the non-lazy timeline `VStack`.
private struct TimelineMessageBubbleHost: View, Equatable {
    let message: TimelineMessage
    let configuration: GatewayConfiguration
    let conversationID: String?
    let assistantState: AssistantState?
    let readAloud: ChatReadAloud
    let canReadAloud: Bool
    let previewEligible: Bool
    let maximumWidth: CGFloat
    let animateStreaming: Bool
    let canAskInSideChat: Bool
    let isHighlighted: Bool
    let canSwipeToReply: Bool
    let canStopRun: Bool
    let isStoppingRun: Bool
    let actions: ChatReadingHistory

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.message == rhs.message
            && lhs.configuration == rhs.configuration
            && lhs.conversationID == rhs.conversationID
            && lhs.assistantState === rhs.assistantState
            && lhs.readAloud === rhs.readAloud
            && lhs.canReadAloud == rhs.canReadAloud
            && lhs.previewEligible == rhs.previewEligible
            && lhs.maximumWidth == rhs.maximumWidth
            && lhs.animateStreaming == rhs.animateStreaming
            && lhs.canAskInSideChat == rhs.canAskInSideChat
            && lhs.isHighlighted == rhs.isHighlighted
            && lhs.canSwipeToReply == rhs.canSwipeToReply
            && lhs.canStopRun == rhs.canStopRun
            && lhs.isStoppingRun == rhs.isStoppingRun
    }

    var body: some View {
        MessageBubble(
            message: message,
            configuration: configuration,
            conversationID: conversationID,
            assistantState: assistantState,
            readAloud: readAloud,
            canReadAloud: canReadAloud,
            previewEligible: previewEligible,
            onReuseUserText: { actions.onReuseUserText($0) },
            maximumWidth: maximumWidth,
            animateStreaming: animateStreaming,
            onReading: { actions.onReading() },
            onEditScheduleProposal: { actions.onEditScheduleProposal($0) },
            onAskInSideChat: canAskInSideChat ? { actions.onAskInSideChat($0, message.id) } : nil,
            onReply: { actions.onReply($0) },
            onJumpToMessage: { actions.onJumpToMessage($0) },
            isHighlighted: isHighlighted,
            canSwipeToReply: canSwipeToReply,
            canStopRun: canStopRun,
            isStoppingRun: isStoppingRun,
            onStopRun: { actions.onStopRun() },
            dismissKeyboardIfNeeded: { actions.dismissKeyboardIfNeeded() }
        )
    }
}

/// Realistic alternating chat-bubble skeleton shown while conversation history loads.
struct ChatTimelineSkeletonView: View {
    @Environment(\.mobileTheme) private var theme
    let topClearance: CGFloat

    var body: some View {
        VStack(spacing: 18) {
            userBubble(width: 172, height: 38)
            assistantBubble(widths: [216, 184, 132])
            userBubble(width: 128, height: 36)
            assistantBubble(widths: [228, 168])
            Spacer(minLength: 0)
        }
        .padding(.horizontal, MobileDesignTokens.pagePaddingX)
        .padding(.top, topClearance + 14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .mobileShimmer()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("正在读取消息…")
    }

    private func userBubble(width: CGFloat, height: CGFloat) -> some View {
        HStack {
            Spacer(minLength: 48)
            RoundedRectangle(cornerRadius: theme.corner(18), style: .continuous)
                .fill(theme.input)
                .frame(width: width, height: height)
        }
    }

    private func assistantBubble(widths: [CGFloat]) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Circle()
                .fill(theme.input)
                .frame(width: 28, height: 28)
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(widths.enumerated()), id: \.offset) { _, lineWidth in
                    RoundedRectangle(cornerRadius: theme.corner(6), style: .continuous)
                        .fill(theme.input)
                        .frame(maxWidth: lineWidth, alignment: .leading)
                        .frame(height: 14)
                }
            }
            .padding(12)
            .background(theme.panel, in: RoundedRectangle(cornerRadius: theme.corner(16), style: .continuous))
            Spacer(minLength: 24)
        }
    }
}
