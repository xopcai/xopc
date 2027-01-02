// swiftlint:disable file_length
import AVFoundation
import Combine
import Observation
import SwiftUI

enum ChatAppearance {
    static let messageWidthRatio: CGFloat = 0.84
    static let timelineHorizontalPadding: CGFloat = 16
    static let bubbleHorizontalPadding: CGFloat = 14
    static let bubbleTextHorizontalSlack: CGFloat = 8
    static var bubbleTextHorizontalAllowance: CGFloat {
        bubbleHorizontalPadding * 2 + bubbleTextHorizontalSlack
    }

    static let messageSpacing: CGFloat = 16
    static let reactionTopClearance: CGFloat = 14
    static let collapseLongMessagesKey = "app.collapseLongMessages"
    static let defaultCollapseLongMessages = false

    static func isPreviewEligible(messageID: String, latestMessageID: String?, collapseLongMessages: Bool) -> Bool {
        collapseLongMessages && messageID != latestMessageID
    }

    static func maximumMessageWidth(in viewportWidth: CGFloat) -> CGFloat {
        max(0, min(viewportWidth, 720) - timelineHorizontalPadding * 2) * messageWidthRatio
    }

    static func hasWideUserMarkdown(_ text: String) -> Bool {
        text.range(
            of: #"(?:^|\n)\s*(?:#{1,6}\s|[-+*]\s|\d+[.)]\s|>\s|```)|\|.*\||\$\$"#,
            options: .regularExpression
        ) != nil
    }

    static func measuredUserBubbleWidth(
        text: String,
        replySummary: String?,
        maxBubbleWidth: CGFloat,
        minimumWidth: CGFloat = 44,
        measureBodyLine: (String) -> CGFloat,
        measureQuoteLine: (String) -> CGFloat
    ) -> CGFloat {
        let safeMax = max(minimumWidth, maxBubbleWidth)
        if !text.isEmpty, hasWideUserMarkdown(text) {
            return safeMax
        }
        var widestBody: CGFloat = 0
        if !text.isEmpty {
            for rawLine in text.split(omittingEmptySubsequences: true, whereSeparator: \.isNewline) {
                if rawLine.count > 80 {
                    return safeMax
                }
                let line = String(rawLine)
                let rawMeasured = measureBodyLine(line)
                let measured = line.contains("`") ? rawMeasured * 1.2 : rawMeasured
                if measured > widestBody {
                    widestBody = measured
                }
                if ceil(widestBody) + bubbleTextHorizontalAllowance >= safeMax {
                    return safeMax
                }
            }
        }
        var computedWidth: CGFloat = widestBody > 0 ? ceil(widestBody) + bubbleTextHorizontalAllowance : 0
        if let replySummary {
            let normalizedSummary = replySummary
                .replacingOccurrences(of: "\r", with: " ")
                .replacingOccurrences(of: "\n", with: " ")
                .trimmingCharacters(in: .whitespaces)
            if !normalizedSummary.isEmpty {
                let clampedSummary = String(normalizedSummary.prefix(32))
                let quoteMeasured = measureQuoteLine(clampedSummary)
                let quoteWidth = max(168, ceil(quoteMeasured) + bubbleTextHorizontalAllowance + 28)
                computedWidth = max(computedWidth, quoteWidth)
            }
        }
        if computedWidth <= 0 {
            return minimumWidth
        }
        return min(safeMax, max(minimumWidth, computedWidth))
    }
}

// swiftlint:disable:next type_body_length
struct MessageBubble: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let message: TimelineMessage
    let configuration: GatewayConfiguration
    let conversationID: String?
    let assistantState: AssistantState?
    let readAloud: ChatReadAloud
    let canReadAloud: Bool
    let previewEligible: Bool
    let onReuseUserText: (String) -> Void
    var maximumWidth: CGFloat?
    var animateStreaming = false
    var onReading: () -> Void = {}
    var onEditScheduleProposal: ((ChatScheduleProposalPresentation) -> Void)?
    var onAskInSideChat: ((String) -> Void)?
    var onQuoteToMainChat: ((String) -> Void)?
    var onReply: ((TimelineMessage) -> Void)?
    var onJumpToMessage: ((String) -> Void)?
    var isHighlighted = false
    var canSwipeToReply = true
    var canStopRun = false
    var isStoppingRun = false
    var onStopRun: (() -> Void)?
    var dismissKeyboardIfNeeded: (() -> Bool)?
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var parentOpenURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var previewHeight: CGFloat = 184
    @ScaledMetric(relativeTo: .body) private var userPreviewHeight: CGFloat = 104
    @ScaledMetric(relativeTo: .body) private var previewFadeHeight: CGFloat = 48
    @ScaledMetric(relativeTo: .body) private var assistantTextSize = MobileTextStyle.body.size
    @State private var isActionsPresented = false
    @State private var isDetailPresented = false
    @State private var isSelectingText = false
    @State private var selectionSnapshotText = ""
    @State private var selectionSnapshotParts: [MarkdownPart] = []
    @State private var isSavingNote = false
    @State private var isSaveFeedbackPresented = false
    @State private var saveFeedback = ""
    @State private var displayedAssistantText: String?
    @State private var peakStreamingBubbleWidth: CGFloat = 0
    @State private var isMemoryRefsPresented = false
    @State private var inspectingMemoryDoc: MemoryReceipt?
    @State private var inlineSelectionSegmentID: UUID?
    @State private var inlineSelectedText = ""
    @State private var inlineCanExpandParagraph = false
    @State private var inlineIsAllSelected = false
    @State private var inlineSelectionCommand: ChatInlineSelectionCommand?
    @State private var inlineCommandSeq = 0
    @State private var copiedWholeMessage = false
    @State private var copyFeedbackTask: Task<Void, Never>?
    @State private var inlineShareItem: InlineSharePayload?
    @Environment(\.chatMessageViewportBounds) private var chatMessageViewportBounds
    @State private var frameBox = BubbleFrameBox()
    @State private var presentedAnchorRect: CGRect = .zero
    @State private var presentedTapPoint: CGPoint?
    @State private var presentedViewportBounds: CGRect?
    @State private var lastKeyboardDismissUptime: TimeInterval = 0

    var body: some View {
        if !message.text.isEmpty || !message.references.isEmpty || !message.attachments.isEmpty
            || !message.resultLinks.isEmpty || !message.unavailableOutputs.isEmpty
            || !message.taskReceipts.isEmpty || !message.productResults.isEmpty
            || !message.scheduleProposals.isEmpty || !message.a2uiSurfaces.isEmpty
            || !message.chatPreviews.isEmpty || !message.mcpAppSurfaces.isEmpty
            || !message.memoryReceipts.isEmpty || message.replyTo != nil
            || message.voiceCallSummary != nil
        {
            messageContent
        }
    }

    private var messageContent: some View {
        VStack(alignment: message.role == "user" ? .trailing : .leading, spacing: 2) {
            if message.role == "assistant", !message.memoryReceipts.isEmpty {
                MemoryReceiptPillsView(
                    configuration: configuration,
                    receipts: message.memoryReceipts
                ) { receipt in
                    inspectingMemoryDoc = receipt
                }
                .frame(maxWidth: bubbleWidth, alignment: .leading)
                .padding(.bottom, 4)
            }
            if hasBubbleBody {
                Group {
                    if hasUserImages {
                        userImageBubbleBody
                    } else {
                        VStack(alignment: .leading, spacing: 8) {
                            if let replyTo = message.replyTo {
                                quotedMessageBlock(replyTo)
                            }
                            if let voiceCallSummary = message.voiceCallSummary {
                                VoiceCallSummaryCard(summary: voiceCallSummary)
                            } else {
                                messageText
                            }
                            references
                            attachments
                            auxiliaryMessageBlocks
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, isUserAudioBubble ? 4 : ChatAppearance.bubbleHorizontalPadding)
                        .padding(.vertical, isUserAudioBubble ? 0 : message.role == "user" ? 11 : 13)
                    }
                }
                .frame(width: isUserSingleStandalonePhoto ? nil : bubbleWidth, alignment: .leading)
                .frame(maxWidth: isUserSingleStandalonePhoto ? bubbleWidth : nil, alignment: .trailing)
                .foregroundStyle(mobileTheme.foreground)
                .background(isUserImageOnlyBubble ? Color.clear : (message.role == "user" ? mobileTheme.bubble : mobileTheme.assistantBubble))
                .overlay {
                    RoundedRectangle(cornerRadius: mobileTheme.corner(message.role == "user" ? 18 : 20), style: .continuous)
                        .fill(mobileTheme.action.opacity(isHighlighted ? (colorScheme == .dark ? 0.26 : 0.16) : 0))
                        .allowsHitTesting(false)
                        .animation(
                            MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion),
                            value: isHighlighted
                        )
                }
                .clipShape(.rect(cornerRadius: mobileTheme.corner(message.role == "user" ? 18 : 20)))
                .overlay(alignment: .topLeading) {
                    if let reaction = message.agentReaction, !message.isPending {
                        ZStack(alignment: .topLeading) {
                            Text(verbatim: reaction.emoji)
                                .font(.subheadline)
                                .frame(width: 26, height: 26)
                                .background(mobileTheme.reaction, in: Circle())
                                .offset(x: 4)
                                .accessibilityLabel(Text(verbatim: "\(reaction.actorName) \(reaction.emoji)"))
                            Circle().fill(mobileTheme.reaction).frame(width: 5, height: 5)
                                .offset(x: 3, y: 23).accessibilityHidden(true)
                            Circle().fill(mobileTheme.reaction).frame(width: 3, height: 3)
                                .offset(y: 28).accessibilityHidden(true)
                        }
                        .frame(width: 30, height: 31, alignment: .topLeading)
                        .offset(x: -16, y: -16)
                        .allowsHitTesting(false)
                    }
                }
                .environment(\.chatTextSelectionEnabled, false)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
                    if frame.width > 0, frame.height > 0 {
                        frameBox.rect = frame
                    }
                }
                .scaleEffect(isActionsPresented && !reduceMotion ? 1.012 : 1.0)
                .animation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion), value: isActionsPresented)
                .modifier(MessageBubbleTapAndPressModifier(
                    tapEnabled: hasMessageActions && !showsPreview && !hasInlineSelection,
                    longPressEnabled: hasMessageActions && !usesDirectInlineSelection && !hasInlineSelection,
                    onTap: { location in openMessageActions(triggeredByLongPress: false, tapPoint: location) },
                    onLongPress: { openMessageActions(triggeredByLongPress: true, tapPoint: nil) }
                ))
                .background {
                    if hasMessageActions {
                        MessageActionPopoverPresenter(
                            isPresented: $isActionsPresented,
                            anchorRect: presentedAnchorRect,
                            tapPoint: presentedTapPoint,
                            visibleBounds: presentedViewportBounds,
                            alignTrailing: message.role == "user",
                            quickActions: popoverQuickActions,
                            listActions: popoverListActions
                        )
                        .allowsHitTesting(false)
                    }
                }
            }
            if showsInlineSelectionBar {
                inlineSelectionToolbar
            } else if showsSpeakingPill {
                MessageSpeakingPill(
                    isPlaying: readAloud.sourceID == message.id && readAloud.state == .playing,
                    isLoading: readAloud.sourceID == message.id && readAloud.state == .loading,
                    isZh: locale.language.languageCode?.identifier == "zh",
                    messageID: message.id,
                    onToggle: toggleReadAloud
                )
            }
            if !detachedChatPreviews.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(detachedChatPreviews, id: \.uniqueKey) { preview in
                        ChatPreviewPanel(preview: preview, configuration: configuration)
                    }
                }
                .frame(maxWidth: 672, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, hasBubbleBody ? 8 : 0)
            }
        }
        .padding(.top, showsReaction ? ChatAppearance.reactionTopClearance : 0)
        // Keep accessibility bounds on the bubble before expanding its alignment frame.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-message-\(message.role)-\(message.id)")
        .frame(maxWidth: .infinity, alignment: message.role == "user" ? .trailing : .leading)
        .swipeToReply(
            enabled: canSwipeToReply && onReply != nil && message.canQuote && !isSelectingText && !hasInlineSelection && !isDetailPresented && !isActionsPresented
        ) {
            onReply?(message)
        }
        .onChange(of: isDetailPresented || isActionsPresented || isSelectingText || hasInlineSelection) { _, presented in
            if presented {
                onReading()
            }
        }
        .onChange(of: message.id) {
            displayedAssistantText = nil
            peakStreamingBubbleWidth = 0
            isActionsPresented = false
            resetInlineSelectionState()
        }
        .onChange(of: hasMessageActions) { _, available in
            if !available, isActionsPresented {
                isActionsPresented = false
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active, isActionsPresented {
                isActionsPresented = false
            }
        }
        .onDisappear {
            isActionsPresented = false
            copyFeedbackTask?.cancel()
            copyFeedbackTask = nil
        }
        .onChange(of: displayedAssistantText) { _, nextText in
            guard message.role == "assistant" else { return }
            let activelyStreaming = message.isPending || (nextText != nil && nextText != message.text)
            if activelyStreaming, let width = measuredAssistantBubbleWidth(for: nextText ?? message.text) {
                if width > peakStreamingBubbleWidth {
                    peakStreamingBubbleWidth = width
                }
            } else if !activelyStreaming {
                peakStreamingBubbleWidth = 0
            }
        }
        .onChange(of: message.isPending) { _, pending in
            if !pending, displayedAssistantText == nil || displayedAssistantText == message.text {
                peakStreamingBubbleWidth = 0
            }
        }
        .sheet(isPresented: $isMemoryRefsPresented) {
            if let turnId = message.turnId, !turnId.isEmpty {
                MemoryReferencesSheet(configuration: configuration, turnId: turnId)
                    .mobileSheetPreset(.medium)
            }
        }
        .sheet(item: Binding(
            get: { inspectingMemoryDoc.map { MemoryDocSheetTarget(docId: $0.docId, title: $0.docTitle) } },
            set: {
                if $0 == nil {
                    inspectingMemoryDoc = nil
                }
            }
        )) { target in
            NavigationStack {
                MemoryDocumentDetailView(configuration: configuration, docId: target.docId, initialTitle: target.title)
            }
            .mobileSheetPreset(.large)
        }
        .sheet(isPresented: $isSelectingText) {
            ChatTextSelectionSheet(
                sourceText: selectionSnapshotText,
                markdownParts: selectionSnapshotParts,
                onAskInSideChat: message.role == "assistant" ? onAskInSideChat : nil,
                onDismiss: { isSelectingText = false }
            )
        }
        .sheet(isPresented: $isDetailPresented) {
            MessageDetailView(
                message: message,
                configuration: configuration,
                conversationID: conversationID,
                assistantState: assistantState,
                onAskInSideChat: message.role == "assistant" ? onAskInSideChat : nil
            )
            .environment(\.openURL, OpenURLAction { url in
                if ChatMessageLink.resolve(url.absoluteString) != nil {
                    isDetailPresented = false
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(250))
                        parentOpenURL(url)
                    }
                    return .handled
                }
                parentOpenURL(url)
                return .handled
            })
        }
        .sheet(item: $inlineShareItem) { payload in
            InlineActivityShareSheet(text: payload.text)
                .presentationDetents([.medium, .large])
        }
        .alert(saveFeedback, isPresented: $isSaveFeedbackPresented) {
            Button("好", role: .cancel) {}
        }
    }

    private var bubbleWidth: CGFloat? {
        guard let availableWidth = maximumWidth else { return nil }
        if isUserAudioBubble {
            return min(availableWidth, 132)
        }
        if hasUserImages {
            let measuredTextWidth = measuredUserTextWidth(maxBubbleWidth: min(availableWidth, 360), minimumWidth: 0)
            return ChatImageLayout.userPhotoBubbleWidth(
                maxBubbleWidth: availableWidth,
                textWidth: measuredTextWidth,
                imageCount: imageAttachments.count,
                imageOnly: isUserImageOnlyBubble
            )
        }
        let maximumWidth = message.role == "user" ? min(availableWidth, 360) : availableWidth
        if !message.attachments.isEmpty || !message.references.isEmpty || !message.taskReceipts.isEmpty
            || !message.resultLinks.isEmpty || !message.productResults.isEmpty
            || !message.scheduleProposals.isEmpty || !message.a2uiSurfaces.isEmpty
            || (message.role == "user" && !message.chatPreviews.isEmpty) || !message.mcpAppSurfaces.isEmpty
            || !message.unavailableOutputs.isEmpty || message.voiceCallSummary != nil || showsPreview
        {
            return maximumWidth
        }
        if message.role == "assistant" {
            let activeText = (message.isPending || displayedAssistantText != nil)
                ? (displayedAssistantText ?? message.text)
                : message.text
            let computed = measuredAssistantBubbleWidth(for: activeText) ?? maximumWidth
            let activelyStreaming = message.isPending || (displayedAssistantText != nil && displayedAssistantText != message.text)
            return activelyStreaming ? min(maximumWidth, max(computed, peakStreamingBubbleWidth)) : computed
        }
        return measuredUserTextWidth(maxBubbleWidth: maximumWidth, minimumWidth: 44)
    }

    private func measuredUserTextWidth(maxBubbleWidth: CGFloat, minimumWidth: CGFloat) -> CGFloat {
        let bodyFont = UIFont.systemFont(ofSize: assistantTextSize)
        let quoteFont = UIFont.preferredFont(forTextStyle: .caption1)
        let replySummary = message.replyTo.map { replyTo in
            replyTo.preview.isEmpty ? (replyTo.mediaSummary ?? "") : replyTo.preview
        }
        return ChatAppearance.measuredUserBubbleWidth(
            text: message.text,
            replySummary: replySummary,
            maxBubbleWidth: maxBubbleWidth,
            minimumWidth: minimumWidth,
            measureBodyLine: { line in
                (line as NSString).size(withAttributes: [.font: bodyFont]).width
            },
            measureQuoteLine: { line in
                (line as NSString).size(withAttributes: [.font: quoteFont]).width
            }
        )
    }

    private func measuredAssistantBubbleWidth(for text: String) -> CGFloat? {
        guard let availableWidth = maximumWidth else { return nil }
        if text.range(of: #"[\r\n#`*_~\[\]<>|$\\]|^(?:[-+]\s|\d+[.)]\s)"#, options: .regularExpression) != nil {
            return availableWidth
        }
        let width = (text as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: assistantTextSize)]).width
        return min(availableWidth, max(44, ceil(width) + ChatAppearance.bubbleTextHorizontalAllowance))
    }

    private var detachedChatPreviews: [ChatPreviewSurface] {
        message.role == "assistant" ? message.chatPreviews : []
    }

    private var hasBubbleBody: Bool {
        if detachedChatPreviews.isEmpty {
            return true
        }
        return !message.text.isEmpty || !message.references.isEmpty || !message.attachments.isEmpty
            || !message.resultLinks.isEmpty || !message.unavailableOutputs.isEmpty
            || !message.taskReceipts.isEmpty || !message.productResults.isEmpty
            || !message.scheduleProposals.isEmpty || !message.a2uiSurfaces.isEmpty
            || !message.mcpAppSurfaces.isEmpty || message.replyTo != nil
            || message.voiceCallSummary != nil
    }

    private var hasMessageActions: Bool {
        (message.role == "assistant" && (!message.isPending || !message.text.isEmpty || (canStopRun && !isStoppingRun && onStopRun != nil)))
            || (message.role == "user" && (!message.text.isEmpty || (onReply != nil && message.canQuote)))
    }

    private var hasInlineSelection: Bool {
        !inlineSelectedText.isEmpty
    }

    private var isActivelyStreamingAssistant: Bool {
        message.role == "assistant" && (message.isPending || (displayedAssistantText != nil && displayedAssistantText != message.text))
    }

    private var usesDirectInlineSelection: Bool {
        message.role == "assistant" && !showsPreview && !isActivelyStreamingAssistant
            && !message.text.isEmpty && message.voiceCallSummary == nil
    }

    private var showsInlineSelectionBar: Bool {
        message.role == "assistant" && !showsPreview && !isActivelyStreamingAssistant && hasInlineSelection
    }

    private var isReadAloudActiveForThisMessage: Bool {
        readAloud.sourceID == message.id
            && (readAloud.state == .playing || readAloud.state == .paused || readAloud.state == .loading)
    }

    private var showsSpeakingPill: Bool {
        message.role == "assistant" && !showsPreview && !isActivelyStreamingAssistant
            && !hasInlineSelection && isReadAloudActiveForThisMessage
    }

    private var canReadAloudThisMessage: Bool {
        !message.text.isEmpty
            && !message.attachments.contains(where: \.isAudio)
            && !ChatSpeechText.chunks(from: message.text).isEmpty
    }

    private func toggleReadAloud() {
        readAloud.toggle(
            id: message.id,
            text: message.text,
            locale: locale,
            gateway: GatewayClient(configuration: configuration),
            conversationID: conversationID
        )
    }

    private func openMessageActions(triggeredByLongPress: Bool, tapPoint: CGPoint? = nil) {
        guard hasMessageActions, !hasInlineSelection, !isActionsPresented else { return }
        let now = ProcessInfo.processInfo.systemUptime
        if !triggeredByLongPress, now - lastKeyboardDismissUptime < 0.25 {
            return
        }
        if let dismissKeyboardIfNeeded, dismissKeyboardIfNeeded() {
            lastKeyboardDismissUptime = now
            if !triggeredByLongPress {
                return
            }
        }
        if triggeredByLongPress {
            let haptic = UIImpactFeedbackGenerator(style: .light)
            haptic.impactOccurred(intensity: 0.7)
        }
        presentedAnchorRect = frameBox.rect
        presentedTapPoint = tapPoint
        presentedViewportBounds = chatMessageViewportBounds.height > 0 ? chatMessageViewportBounds : nil
        isActionsPresented = true
    }

    private func resetInlineSelectionState() {
        inlineSelectionSegmentID = nil
        inlineSelectedText = ""
        inlineCanExpandParagraph = false
        inlineIsAllSelected = false
        inlineSelectionCommand = nil
    }

    private func sendInlineSelectionCommand(_ kind: ChatInlineSelectionCommandKind) {
        inlineCommandSeq += 1
        inlineSelectionCommand = ChatInlineSelectionCommand(
            id: inlineCommandSeq,
            targetSegmentID: inlineSelectionSegmentID,
            kind: kind
        )
    }

    private func triggerCopyFeedback() {
        copiedWholeMessage = true
        copyFeedbackTask?.cancel()
        copyFeedbackTask = Task {
            try? await Task.sleep(for: .milliseconds(1500))
            guard !Task.isCancelled else { return }
            copiedWholeMessage = false
        }
    }

    private var inlineSelectionConfig: InlineMarkdownSelectionConfig? {
        guard usesDirectInlineSelection else { return nil }
        return InlineMarkdownSelectionConfig(
            activeSegmentID: inlineSelectionSegmentID,
            command: inlineSelectionCommand,
            onSelectionChanged: { segmentID, selected, canExpand, isAll in
                if selected.isEmpty {
                    if inlineSelectionSegmentID == segmentID {
                        inlineSelectionSegmentID = nil
                        inlineSelectedText = ""
                        inlineCanExpandParagraph = false
                        inlineIsAllSelected = false
                    }
                } else {
                    inlineSelectionSegmentID = segmentID
                    inlineSelectedText = selected
                    inlineCanExpandParagraph = canExpand
                    inlineIsAllSelected = isAll
                }
            },
            onCopySelection: { _ in
                triggerCopyFeedback()
            },
            onAskInSideChat: onAskInSideChat,
            onReply: (onReply != nil && message.canQuote) ? { onReply?(message) } : nil,
            onShareSelection: { text in
                inlineShareItem = InlineSharePayload(text: text)
            },
            onOpenMoreActions: {
                openMessageActions(triggeredByLongPress: false)
            },
            onTapBubble: { location in
                openMessageActions(triggeredByLongPress: false, tapPoint: location)
            }
        )
    }

    @ViewBuilder
    private var inlineSelectionToolbar: some View {
        let isZh = locale.language.languageCode?.identifier == "zh"
        HStack(spacing: 6) {
            Text(isZh ? "已选 \(inlineSelectedText.count) 字" : "\(inlineSelectedText.count) selected")
                .font(.caption.monospacedDigit())
                .foregroundStyle(mobileTheme.secondary)
                .lineLimit(1)

            if inlineCanExpandParagraph {
                Button(isZh ? "选此段" : "Paragraph") {
                    sendInlineSelectionCommand(.selectParagraph)
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .padding(.horizontal, 8)
                .frame(height: 26)
                .background(mobileTheme.input, in: .capsule)
                .buttonStyle(.plain)
                .accessibilityIdentifier("chat-inline-select-paragraph-\(message.id)")
            }

            Button(inlineIsAllSelected ? (isZh ? "取消" : "Clear") : (isZh ? "全选" : "All")) {
                sendInlineSelectionCommand(inlineIsAllSelected ? .clearSelection : .selectAll)
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(mobileTheme.foreground)
            .padding(.horizontal, 8)
            .frame(height: 26)
            .background(mobileTheme.input, in: .capsule)
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-inline-select-all-\(message.id)")

            Button {
                UIPasteboard.general.string = inlineSelectedText
                sendInlineSelectionCommand(.clearSelection)
                triggerCopyFeedback()
            } label: {
                Label(isZh ? "复制" : "Copy", systemImage: "doc.on.doc")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.onAction)
                    .padding(.horizontal, 10)
                    .frame(height: 26)
                    .background(mobileTheme.action, in: .capsule)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-inline-select-copy-\(message.id)")

            Button {
                sendInlineSelectionCommand(.clearSelection)
            } label: {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 26, height: 26)
                    .background(mobileTheme.input, in: .circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isZh ? "取消选择" : "Clear selection")
            .accessibilityIdentifier("chat-inline-select-clear-\(message.id)")
        }
        .accessibilityIdentifier("chat-inline-selection-toolbar-\(message.id)")
        .frame(height: 30, alignment: .leading)
        .padding(.leading, 4)
        .padding(.top, 2)
    }

    private func presentTextSelection() {
        let snapshot = message.role == "assistant" ? (displayedAssistantText ?? message.text) : message.text
        guard !snapshot.isEmpty else { return }
        selectionSnapshotText = snapshot
        selectionSnapshotParts = snapshot == message.text ? message.markdownParts : []
        isSelectingText = true
    }

    private var popoverQuickActions: [MessagePopoverQuickAction] {
        let isZh = locale.language.languageCode?.identifier == "zh"
        var items: [MessagePopoverQuickAction] = []

        if message.role == "assistant" {
            if message.isPending {
                if !message.text.isEmpty {
                    let snapshot = displayedAssistantText ?? message.text
                    items.append(MessagePopoverQuickAction(
                        id: "copy",
                        title: isZh ? "复制" : "Copy",
                        systemImage: "doc.on.doc",
                        accessibilityIdentifier: "chat-copy-\(message.id)"
                    ) {
                        UIPasteboard.general.string = snapshot
                        triggerCopyFeedback()
                    })
                    items.append(MessagePopoverQuickAction(
                        id: "select-text",
                        title: isZh ? "选词" : "Select",
                        systemImage: "text.cursor",
                        accessibilityIdentifier: "chat-select-text-\(message.id)"
                    ) {
                        presentTextSelection()
                    })
                }
                return items
            }

            if !message.text.isEmpty {
                items.append(MessagePopoverQuickAction(
                    id: "copy",
                    title: isZh ? "复制" : "Copy",
                    systemImage: copiedWholeMessage ? "checkmark" : "doc.on.doc",
                    isActive: copiedWholeMessage,
                    accessibilityIdentifier: "chat-copy-\(message.id)"
                ) {
                    UIPasteboard.general.string = message.text
                    triggerCopyFeedback()
                })

                if canReadAloudThisMessage, canReadAloud, readAloud.state != .loading {
                    let isPlaying = readAloud.sourceID == message.id && readAloud.state == .playing
                    let isPaused = readAloud.sourceID == message.id && readAloud.state == .paused
                    items.append(MessagePopoverQuickAction(
                        id: "read-aloud",
                        title: isPlaying ? (isZh ? "暂停" : "Pause") : isPaused ? (isZh ? "继续" : "Resume") : (isZh ? "朗读" : "Read"),
                        systemImage: isPlaying ? "pause" : "speaker.wave.2",
                        isActive: isPlaying || isPaused,
                        accessibilityIdentifier: "chat-read-aloud-\(message.id)",
                        action: toggleReadAloud
                    ))
                }
            }

            if let onReply, message.canQuote {
                items.append(MessagePopoverQuickAction(
                    id: "reply",
                    title: isZh ? "引用" : "Reply",
                    systemImage: "arrowshape.turn.up.left",
                    accessibilityIdentifier: "chat-reply-\(message.id)"
                ) {
                    onReply(message)
                })
            }

            if !message.text.isEmpty {
                if let onAskInSideChat {
                    items.append(MessagePopoverQuickAction(
                        id: "side-chat",
                        title: isZh ? "追问" : "Side chat",
                        systemImage: "bubble.left.and.bubble.right",
                        accessibilityIdentifier: "chat-side-chat-\(message.id)"
                    ) {
                        onAskInSideChat(message.text)
                    })
                } else if let onQuoteToMainChat {
                    items.append(MessagePopoverQuickAction(
                        id: "quote-main",
                        title: isZh ? "引用到主对话" : "To main",
                        systemImage: "arrow.uturn.left",
                        accessibilityIdentifier: "side-chat-quote-\(message.id)"
                    ) {
                        onQuoteToMainChat(message.text)
                    })
                }
            }
            return items
        }

        if message.role == "user" {
            if !message.text.isEmpty {
                items.append(MessagePopoverQuickAction(
                    id: "user-copy",
                    title: isZh ? "复制" : "Copy",
                    systemImage: "doc.on.doc",
                    accessibilityIdentifier: "chat-user-copy-\(message.id)"
                ) {
                    UIPasteboard.general.string = message.text
                    triggerCopyFeedback()
                })
            }
            if let onReply, message.canQuote {
                items.append(MessagePopoverQuickAction(
                    id: "user-reply",
                    title: isZh ? "引用" : "Reply",
                    systemImage: "arrowshape.turn.up.left",
                    accessibilityIdentifier: "chat-reply-\(message.id)"
                ) {
                    onReply(message)
                })
            }
            if !message.text.isEmpty, message.attachments.isEmpty, message.references.isEmpty {
                items.append(MessagePopoverQuickAction(
                    id: "user-reuse",
                    title: isZh ? "再编辑" : "Edit",
                    systemImage: "pencil",
                    accessibilityIdentifier: "chat-user-reuse-\(message.id)"
                ) {
                    onReuseUserText(message.text)
                })
            }
        }
        return items
    }

    private var popoverListActions: [MessagePopoverListAction] {
        let isZh = locale.language.languageCode?.identifier == "zh"
        var items: [MessagePopoverListAction] = []

        if message.role == "assistant" {
            if !message.isPending {
                if !message.text.isEmpty {
                    items.append(MessagePopoverListAction(
                        id: "select-text",
                        title: isZh ? "选择文本" : "Select Text",
                        systemImage: "text.cursor",
                        accessibilityIdentifier: "chat-select-text-\(message.id)"
                    ) {
                        presentTextSelection()
                    })
                    if !isSavingNote {
                        items.append(MessagePopoverListAction(
                            id: "save-note",
                            title: isZh ? "保存到笔记" : "Save to Notes",
                            systemImage: "bookmark",
                            accessibilityIdentifier: "chat-save-note-\(message.id)"
                        ) {
                            Task { await saveAsNote() }
                        })
                    }
                    items.append(MessagePopoverListAction(
                        id: "share",
                        title: isZh ? "分享" : "Share",
                        systemImage: "square.and.arrow.up",
                        accessibilityIdentifier: "chat-share-\(message.id)"
                    ) {
                        inlineShareItem = InlineSharePayload(text: message.text)
                    })
                }
                if let turnId = message.turnId, !turnId.isEmpty {
                    items.append(MessagePopoverListAction(
                        id: "memory-refs",
                        title: isZh ? "参考记忆" : "Memory References",
                        systemImage: "brain",
                        accessibilityIdentifier: "chat-memory-refs-\(message.id)"
                    ) {
                        isMemoryRefsPresented = true
                    })
                }
                items.append(MessagePopoverListAction(
                    id: "detail",
                    title: isZh ? "消息详情" : "Message Details",
                    systemImage: "info.circle",
                    accessibilityIdentifier: "chat-detail-\(message.id)"
                ) {
                    isDetailPresented = true
                })
                if !codeBlocks.isEmpty {
                    items.append(MessagePopoverListAction(
                        id: "copy-code",
                        title: isZh ? "复制代码" : "Copy Code",
                        systemImage: "chevron.left.forwardslash.chevron.right",
                        accessibilityIdentifier: "chat-copy-code-\(message.id)"
                    ) {
                        UIPasteboard.general.string = codeBlocks
                    })
                }
            }
            if canStopRun, !isStoppingRun, let onStopRun {
                items.append(MessagePopoverListAction(
                    id: "stop-run",
                    title: AppLocalization.string("停止回答", locale: locale),
                    systemImage: "stop.circle",
                    isDestructive: true,
                    accessibilityIdentifier: "chat-stop-run-\(message.id)",
                    action: onStopRun
                ))
            }
            return items
        }

        if message.role == "user", !message.text.isEmpty {
            items.append(MessagePopoverListAction(
                id: "user-select-text",
                title: isZh ? "选择文本" : "Select Text",
                systemImage: "text.cursor",
                accessibilityIdentifier: "chat-user-select-text-\(message.id)"
            ) {
                presentTextSelection()
            })
        }
        return items
    }

    // swiftlint:disable:next cyclomatic_complexity
    @ViewBuilder private func productResult(_ result: HistoryProductReference) -> some View {
        let isTask = result.kind == "task"
        let icon = switch result.kind {
        case "task": "checkmark.circle"
        case "session": "bubble.left"
        case "project": "folder"
        default: "note.text"
        }
        let kindLabel = switch result.kind {
        case "task": AppLocalization.resolve("任务")
        case "session": AppLocalization.resolve("对话")
        case "project": AppLocalization.resolve("项目")
        default: AppLocalization.resolve("笔记")
        }
        let status = [kindLabel, result.projectTitle, result.summary].compactMap(\.self).joined(separator: " · ")
        if let url = result.url(taskView: isTask ? "detail" : nil) {
            Link(destination: url) {
                if isTask {
                    let presentation = ChatTaskStripPresentation.resolve(status: result.status, operation: nil)
                    let detail = [result.projectTitle, result.summary]
                        .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
                        .first { !$0.isEmpty } ?? kindLabel
                    ChatTaskStripLabel(
                        title: result.title,
                        statusText: presentation.statusText,
                        statusIcon: presentation.statusIcon,
                        detailText: detail,
                        tone: presentation.tone
                    )
                } else {
                    ChatResultCapsuleLabel(title: result.title, systemImage: icon, status: status)
                }
            }.buttonStyle(.plain)
        }
        if isTask, result.capabilities?.contains("continue_in_chat") == true, let url = result.url(taskView: "chat") {
            Link("继续任务", destination: url)
                .font(.subheadline)
                .padding(.horizontal, 12)
                .frame(minHeight: 44, alignment: .leading)
        }
    }

    private func taskReceiptLabel(_ receipt: HistoryTaskReceipt) -> some View {
        let presentation = ChatTaskStripPresentation.resolve(status: receipt.status, operation: receipt.operation)
        let trimmedProject = receipt.projectTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
        let detail = (trimmedProject?.isEmpty == false ? trimmedProject : nil)
            ?? AppLocalization.resolve("任务")
        return ChatTaskStripLabel(
            title: receipt.title,
            statusText: presentation.statusText,
            statusIcon: presentation.statusIcon,
            detailText: detail,
            tone: presentation.tone,
            canOpen: receipt.canOpen
        )
        .accessibilityIdentifier("chat-task-receipt-\(receipt.id)")
    }

    private var showsReaction: Bool {
        message.role == "user" && message.agentReaction != nil && !message.isPending
    }

    private var isUserAudioBubble: Bool {
        message.role == "user" && message.text.isEmpty && message.replyTo == nil && message.attachments.contains(where: \.isAudio)
    }

    private var imageAttachments: [HistoryAttachment] {
        message.attachments.filter(\.isImage)
    }

    private var nonImageAttachments: [HistoryAttachment] {
        message.attachments.filter { !$0.isImage }
    }

    private var hasUserImages: Bool {
        message.role == "user" && !imageAttachments.isEmpty
    }

    private var hasUserBodyBelowImages: Bool {
        hasUserImages && (
            !message.text.isEmpty || !message.references.isEmpty || !nonImageAttachments.isEmpty
                || !message.a2uiSurfaces.isEmpty || !message.chatPreviews.isEmpty || !message.mcpAppSurfaces.isEmpty
                || !message.taskReceipts.isEmpty || !message.productResults.isEmpty || !message.scheduleProposals.isEmpty
                || !message.resultLinks.isEmpty || !message.unavailableOutputs.isEmpty
        )
    }

    private var isUserImageOnlyBubble: Bool {
        hasUserImages && message.replyTo == nil && !hasUserBodyBelowImages
    }

    private var isUserSingleStandalonePhoto: Bool {
        isUserImageOnlyBubble && imageAttachments.count == 1
    }

    private func quotedAuthorLabel(for replyTo: MessageReplyTo) -> String {
        let isChinese = locale.language.languageCode?.identifier == "zh"
        if let trimmed = replyTo.authorName?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
            return trimmed
        }
        return replyTo.role == "user" ? (isChinese ? "我" : "You") : (isChinese ? "助手" : "Assistant")
    }

    private func quotedPreviewText(for replyTo: MessageReplyTo) -> String {
        let trimmed = replyTo.preview.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            return trimmed
        }
        if let media = replyTo.mediaSummary?.trimmingCharacters(in: .whitespacesAndNewlines), !media.isEmpty {
            return media
        }
        return AppLocalization.string(replyTo.unavailable == true ? "原消息不可用" : "原消息", locale: locale)
    }

    @ViewBuilder
    private func quotedMessageBlock(_ replyTo: MessageReplyTo) -> some View {
        let isUnavailable = replyTo.unavailable == true
        let authorLabel = quotedAuthorLabel(for: replyTo)
        let previewText = quotedPreviewText(for: replyTo)
        let shape = RoundedRectangle(cornerRadius: mobileTheme.corner(10), style: .continuous)
        let card = HStack(alignment: .top, spacing: 8) {
            Capsule()
                .fill(mobileTheme.action.opacity(isUnavailable ? 0.35 : 0.85))
                .frame(width: 3)
                .padding(.vertical, 2)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Image(systemName: "arrowshape.turn.up.left.fill")
                        .font(.caption2)
                        .foregroundStyle(isUnavailable ? mobileTheme.secondary : mobileTheme.action)
                        .accessibilityHidden(true)
                    Text(authorLabel)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(isUnavailable ? mobileTheme.secondary : mobileTheme.action)
                        .lineLimit(1)
                }
                Text(previewText)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.secondary)
                    .italic(isUnavailable)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 9)
        .padding(.vertical, 7)
        .background(mobileTheme.canvas.opacity(colorScheme == .dark ? 0.34 : 0.65), in: shape)

        if !isUnavailable, let onJumpToMessage, !replyTo.messageId.isEmpty {
            Button { onJumpToMessage(replyTo.messageId) } label: { card.contentShape(shape) }
                .buttonStyle(.plain)
                .accessibilityLabel("\(authorLabel): \(previewText)")
                .accessibilityHint(AppLocalization.string("跳转到被引用消息", locale: locale))
                .accessibilityIdentifier("chat-reply-quote-\(message.id)")
        } else {
            card
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(authorLabel): \(previewText)")
                .accessibilityIdentifier("chat-reply-quote-\(message.id)")
        }
    }

    @ViewBuilder
    private var messageText: some View {
        if !message.text.isEmpty {
            if showsPreview {
                Button {
                    isDetailPresented = true
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        MarkdownBodyView(parts: Array(message.markdownParts.prefix(message.role == "user" ? 4 : 8)),
                                         configuration: configuration, conversationID: conversationID,
                                         markdown: message.markdownParts.isEmpty ? message.text : nil)
                            .frame(height: message.role == "user" ? userPreviewHeight : previewHeight, alignment: .top)
                            .clipped()
                            .mask {
                                VStack(spacing: 0) {
                                    Color.black
                                    LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                                        .frame(height: previewFadeHeight)
                                }
                            }
                            .allowsHitTesting(false)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chat-message-preview-\(message.id)")
                .accessibilityHint("打开完整消息")
                if message.role == "user" {
                    Button("查看更多") { isDetailPresented = true }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.action)
                        .frame(minHeight: 44)
                }
            } else if message.role == "assistant" {
                ConfirmedAnswerView(
                    message: message,
                    configuration: configuration,
                    conversationID: conversationID,
                    animate: animateStreaming,
                    inlineSelection: inlineSelectionConfig,
                    onDisplayedTextChange: { text in
                        if displayedAssistantText != text {
                            displayedAssistantText = text
                        }
                    }
                )
            } else if message.role == "user" {
                MarkdownBodyView(
                    parts: message.markdownParts,
                    configuration: configuration,
                    conversationID: conversationID,
                    markdown: message.markdownParts.isEmpty ? message.text : nil
                )
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("chat-user-text-\(message.id)")
            }
        }
    }

    private var showsPreview: Bool {
        guard message.role == "assistant" || message.role == "user", previewEligible, !message.isPending else { return false }
        let lineLimit = message.role == "user" ? 4 : 8
        var lines = 0
        for rawLine in message.text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            if line.isEmpty {
                continue
            }
            let units = line.reduce(0.0) { $0 + ($1.isASCII ? 0.55 : 1) }
            lines += max(1, Int(ceil(units / 15)))
            if lines > lineLimit {
                return true
            }
        }
        return false
    }

    private var codeBlocks: String {
        let blocks = message.markdownParts.isEmpty ? MarkdownBlock.parse(message.text) : message.markdownParts.map(\.block)
        return blocks.compactMap { block in
            if case let .code(code) = block {
                return code
            }
            return nil
        }.joined(separator: "\n\n")
    }

    @ViewBuilder
    private var references: some View {
        if !message.references.isEmpty {
            VStack(spacing: 6) {
                ForEach(message.references) { reference in
                    Label(reference.title, systemImage: reference.kind.systemImage)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10)
                        .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                        .background(.background, in: .rect(cornerRadius: mobileTheme.corner(10)))
                        .accessibilityLabel(referenceAccessibilityLabel(reference))
                }
            }
        }
    }
}

private extension MessageBubble {
    @ViewBuilder
    var auxiliaryMessageBlocks: some View {
        ForEach(message.a2uiSurfaces) { surface in
            ChatA2uiPanel(surface: surface, configuration: configuration)
        }
        if message.role == "user" {
            ForEach(message.chatPreviews, id: \.uniqueKey) { preview in
                ChatPreviewPanel(preview: preview, configuration: configuration)
            }
        }
        ForEach(message.mcpAppSurfaces) { app in
            ChatMcpAppPanel(surface: app, configuration: configuration, conversationID: conversationID)
        }
        ForEach(message.taskReceipts) { receipt in
            if let url = receipt.url {
                Link(destination: url) { taskReceiptLabel(receipt) }
                    .buttonStyle(.plain)
            } else {
                taskReceiptLabel(receipt)
            }
        }
        ForEach(message.productResults, id: \.resultKey) { result in
            productResult(result)
        }
        ForEach(message.scheduleProposals) { proposal in
            ChatScheduleProposalCard(
                proposal: proposal,
                configuration: configuration,
                assistantState: assistantState,
                onEdit: { onEditScheduleProposal?(proposal) }
            )
        }
        ForEach(message.resultLinks) { result in
            Link(destination: result.url) { ChatResultCapsuleLabel(title: result.title, systemImage: "doc", canOpen: true) }
                .buttonStyle(.plain)
        }
        ForEach(message.unavailableOutputs, id: \.self) { title in
            ChatResultCapsuleLabel(title: title, systemImage: "exclamationmark.triangle", canOpen: false)
        }
    }

    @ViewBuilder
    var userImageBubbleBody: some View {
        let isSinglePhoto = imageAttachments.count == 1
        let inset = (isUserImageOnlyBubble || isSinglePhoto) ? 0 : ChatImageLayout.userMediaInset
        let verticalPad: CGFloat = (isUserImageOnlyBubble || isSinglePhoto) ? 0 : ChatImageLayout.userMultiPhotoVerticalPadding
        let outerWidth = bubbleWidth ?? ChatImageLayout.userPhotoMaxWidth
        let mediaWidth = max(1, outerWidth - inset * 2)
        let topCorner = mobileTheme.corner(isUserImageOnlyBubble ? 18 : (message.replyTo != nil ? 0 : 18))
        let bottomCorner = mobileTheme.corner(isUserImageOnlyBubble ? 18 : (hasUserBodyBelowImages ? 0 : 18))
        VStack(alignment: .leading, spacing: 0) {
            if let replyTo = message.replyTo {
                quotedMessageBlock(replyTo)
                    .padding(.horizontal, 12)
                    .padding(.top, 10)
                    .padding(.bottom, 8)
            }
            ChatPhotoGalleryView(
                images: imageAttachments,
                availableWidth: mediaWidth,
                fillWidth: !isUserSingleStandalonePhoto,
                topCornerRadius: topCorner,
                bottomCornerRadius: bottomCorner,
                compact: true,
                configuration: configuration,
                conversationID: conversationID
            )
            .padding(.horizontal, inset)
            .padding(.top, message.replyTo != nil ? 0 : verticalPad)
            .padding(.bottom, hasUserBodyBelowImages ? 0 : verticalPad)
            if hasUserBodyBelowImages {
                if isSinglePhoto {
                    Rectangle()
                        .fill(mobileTheme.border.opacity(0.6))
                        .frame(height: 0.5)
                }
                VStack(alignment: .leading, spacing: 8) {
                    messageText
                    references
                    nonImageAttachmentList
                    auxiliaryMessageBlocks
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, ChatAppearance.bubbleHorizontalPadding)
                .padding(.top, 10)
                .padding(.bottom, 11)
            }
        }
    }

    var nonImageAttachmentList: some View {
        ForEach(nonImageAttachments) { attachment in
            if attachment.isAudio, let conversationID,
               attachment.uri != nil || attachment.managedFileID != nil || attachment.workspaceRelativePath != nil
            {
                ChatAudioAttachmentView(
                    attachment: attachment,
                    configuration: configuration,
                    conversationID: conversationID, compact: message.role == "user"
                )
            } else {
                ChatAttachmentPreview(
                    attachment: attachment,
                    configuration: configuration,
                    conversationID: conversationID,
                    capsule: message.role == "assistant"
                )
            }
        }
    }

    @ViewBuilder
    var attachments: some View {
        if !message.attachments.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                let images = imageAttachments
                if images.count == 1, let attachment = images.first,
                   let source = attachment.imageSource
                {
                    MarkdownImageView(alt: attachment.name ?? AppLocalization.string("图片", locale: locale), source: source,
                                      configuration: configuration, conversationID: conversationID, gallery: images)
                } else if !images.isEmpty {
                    let collageWidth = max(1, (bubbleWidth ?? 288) - ChatAppearance.bubbleHorizontalPadding * 2)
                    ChatPhotoGalleryView(
                        images: images,
                        availableWidth: collageWidth,
                        fillWidth: true,
                        topCornerRadius: mobileTheme.corner(12),
                        bottomCornerRadius: mobileTheme.corner(12),
                        configuration: configuration,
                        conversationID: conversationID
                    )
                }
                nonImageAttachmentList
            }
        }
    }

    func referenceAccessibilityLabel(_ reference: ContextReference) -> String {
        let format = AppLocalization.string("引用%@：%@", locale: locale)
        return String(
            format: format,
            locale: locale,
            AppLocalization.resolve(reference.kind.title, locale: locale),
            reference.title
        )
    }

    @MainActor
    func saveAsNote() async {
        guard !isSavingNote else { return }
        isSavingNote = true
        defer { isSavingNote = false }
        do {
            _ = try await GatewayClient(configuration: configuration).saveMessageAsNote(message.text)
            saveFeedback = String(localized: "已保存到笔记")
        } catch {
            saveFeedback = String(format: String(localized: "保存失败：%@"), error.localizedDescription)
        }
        isSaveFeedbackPresented = true
    }
}

private struct InlineSharePayload: Identifiable {
    let id = UUID()
    let text: String
}

private struct InlineActivityShareSheet: UIViewControllerRepresentable {
    let text: String

    func makeUIViewController(context _: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [text], applicationActivities: nil)
    }

    func updateUIViewController(_: UIActivityViewController, context _: Context) {}
}

private final class BubbleFrameBox {
    var rect: CGRect = .zero
}

private struct MessageBubbleTapAndPressModifier: ViewModifier {
    let tapEnabled: Bool
    let longPressEnabled: Bool
    let onTap: (CGPoint?) -> Void
    let onLongPress: () -> Void

    func body(content: Content) -> some View {
        let base = content
            .contentShape(.rect)
            .accessibilityAction(named: Text("消息操作")) { onTap(nil) }

        if tapEnabled, longPressEnabled {
            base
                .onTapGesture(coordinateSpace: .global) { location in onTap(location) }
                .onLongPressGesture(minimumDuration: 0.35, perform: onLongPress)
        } else if tapEnabled {
            base.onTapGesture(coordinateSpace: .global) { location in onTap(location) }
        } else if longPressEnabled {
            base.onLongPressGesture(minimumDuration: 0.35, perform: onLongPress)
        } else {
            content
        }
    }
}

struct ChatAudioAttachmentView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let attachment: HistoryAttachment
    let configuration: GatewayConfiguration
    let conversationID: String?
    var compact = false

    @State private var playback = ChatAudioPlayback()
    @State private var scrubFraction: Double?

    private var effectiveDuration: Double {
        if playback.duration > 0 {
            return playback.duration
        }
        if let duration = attachment.duration, duration.isFinite, duration > 0 {
            return min(duration, 86400 * 365)
        }
        return 0
    }

    private var progressFraction: Double {
        if let scrubFraction {
            return scrubFraction
        }
        guard playback.duration > 0 else { return 0 }
        return min(1, max(0, playback.position / playback.duration))
    }

    private var displaySeconds: Int {
        guard effectiveDuration > 0 else { return 0 }
        if playback.isPlaying {
            let remaining = max(0, effectiveDuration - progressFraction * effectiveDuration)
            return max(1, Int(remaining.rounded(.up)))
        }
        return max(1, Int(effectiveDuration.rounded(.up)))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Button {
                    playback.toggle(attachment: attachment, conversationID: conversationID, configuration: configuration)
                } label: {
                    Image(systemName: playback.isPlaying ? "pause.circle.fill" : "speaker.wave.2.fill")
                        .font(.title3)
                        .frame(minWidth: compact ? 32 : 44, minHeight: 48)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(playback.isLoading)
                .accessibilityLabel(playback.isPlaying ? "暂停播放" : "播放音频")
                .accessibilityIdentifier("chat-audio-\(attachment.id)")

                ChatVoiceWaveformStrip(
                    seed: "\(attachment.id):\(attachment.name ?? "")",
                    barCount: compact ? 12 : 24,
                    progress: progressFraction,
                    canScrub: playback.duration > 0,
                    activeColor: mobileTheme.action,
                    inactiveColor: mobileTheme.secondary.opacity(0.45),
                    onScrubChanged: { scrubFraction = $0 },
                    onScrubEnded: { fraction in
                        scrubFraction = nil
                        if playback.duration > 0 {
                            playback.seek(fraction * playback.duration)
                        }
                    }
                )
                .frame(maxWidth: .infinity)

                if displaySeconds > 0 {
                    Text("\(displaySeconds)″")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(mobileTheme.secondary)
                }
            }
            .frame(width: compact ? 104 : nil)
            .frame(maxWidth: compact ? nil : .infinity, minHeight: 48)

            if playback.isLoading {
                ProgressView("正在加载音频…").font(.caption)
            }
            if let error = playback.errorMessage {
                Text(error).font(.caption).foregroundStyle(.red)
                Button("重试") {
                    playback.retry(attachment: attachment, conversationID: conversationID, configuration: configuration)
                }
                .frame(minHeight: 44)
            }
        }
        .padding(.horizontal, 10)
        .background(Color.secondary.opacity(compact ? 0 : 0.08), in: .rect(cornerRadius: mobileTheme.corner(12)))
        .onDisappear { playback.stop() }
    }
}

private struct ChatVoiceWaveformStrip: View {
    let seed: String
    var barCount = 24
    let progress: Double
    let canScrub: Bool
    let activeColor: Color
    let inactiveColor: Color
    let onScrubChanged: (Double) -> Void
    let onScrubEnded: (Double) -> Void

    private var bars: [CGFloat] {
        var hash: UInt64 = 14_695_981_039_346_656_037
        for byte in seed.utf8 {
            hash ^= UInt64(byte)
            hash &*= 1_099_511_628_211
        }
        return (0 ..< barCount).map { idx in
            let sample = Double((hash >> (idx % 48)) & 0xFF) / 255.0
            let wave = abs(sin(Double(idx) * 0.52 + sample * .pi))
            return CGFloat(min(0.96, max(0.24, 0.24 + wave * 0.72)))
        }
    }

    var body: some View {
        GeometryReader { proxy in
            let heights = bars
            let activeCutoff = Int((progress * Double(heights.count)).rounded(.down))
            HStack(spacing: barCount <= 14 ? 2 : 2.5) {
                ForEach(heights.indices, id: \.self) { index in
                    Capsule()
                        .fill(progress > 0 && index <= activeCutoff ? activeColor : inactiveColor)
                        .frame(maxWidth: .infinity)
                        .frame(height: max(4, proxy.size.height * 0.85 * heights[index]))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(.rect)
            .gesture(
                canScrub
                    ? DragGesture(minimumDistance: 8)
                    .onChanged { value in
                        guard proxy.size.width > 0,
                              abs(value.translation.width) >= abs(value.translation.height)
                        else { return }
                        let fraction = min(1, max(0, Double(value.location.x / proxy.size.width)))
                        onScrubChanged(fraction)
                    }
                    .onEnded { value in
                        guard proxy.size.width > 0,
                              abs(value.translation.width) >= abs(value.translation.height)
                        else { return }
                        let fraction = min(1, max(0, Double(value.location.x / proxy.size.width)))
                        onScrubEnded(fraction)
                    }
                    : nil
            )
        }
        .frame(height: 28)
        .accessibilityIdentifier("chat-audio-progress")
    }
}

@MainActor
@Observable
private final class ChatAudioPlayback {
    private(set) var isLoading = false
    private(set) var isPlaying = false
    private(set) var errorMessage: String?
    private(set) var duration = 0.0
    private(set) var position = 0.0
    @ObservationIgnored private var player: AVPlayer?
    @ObservationIgnored private var playbackItem: GatewayPlaybackItem?
    @ObservationIgnored private var fetchTask: Task<Void, Never>?
    @ObservationIgnored private var updates: Any?
    @ObservationIgnored private var events: AnyCancellable?
    private var localURL: URL?
    private var generation = 0
    private var ownsAudioSession = false

    func toggle(attachment: HistoryAttachment, conversationID: String?, configuration: GatewayConfiguration) {
        if isPlaying {
            player?.pause()
            isPlaying = false
        } else if let player {
            if duration > 0, position >= duration {
                seek(0)
            }
            GeneratedMusicPlayback.shared.yieldAudioSession()
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: attachment.type == "voice" ? .spokenAudio : .default)
            try? AVAudioSession.sharedInstance().setActive(true)
            ownsAudioSession = true
            player.play()
            isPlaying = true
        } else {
            retry(attachment: attachment, conversationID: conversationID, configuration: configuration)
        }
    }

    func seek(_ seconds: Double) {
        guard let player, duration > 0, seconds.isFinite else { return }
        let target = min(max(seconds, 0), duration)
        position = target
        player.seek(to: CMTime(seconds: target, preferredTimescale: 600))
    }

    func retry(attachment: HistoryAttachment, conversationID: String?, configuration: GatewayConfiguration) {
        stop()
        errorMessage = nil
        isLoading = true
        let current = generation
        fetchTask = Task {
            do {
                let loader = ChatAttachmentLoader(configuration: configuration)
                var url = try await loader.playbackURL(attachment, conversationID: conversationID)
                if url == nil {
                    url = try await loader.localAudioPlaybackURL(attachment, conversationID: conversationID)
                }
                guard let url else { throw ChatImageError.invalidResponse }
                guard current == generation, !Task.isCancelled else {
                    GatewayClient.cleanupTemporaryPlaybackURL(url)
                    return
                }
                localURL = url.isFileURL ? url : nil
                let source = GatewayPlaybackItem(url: url)
                playbackItem = source
                let player = AVPlayer(playerItem: source.item)
                self.player = player
                while source.item.status == .unknown {
                    try await Task.sleep(for: .milliseconds(50))
                }
                guard source.item.status == .readyToPlay else {
                    throw source.item.error ?? ChatImageError.invalidResponse
                }
                try Task.checkCancellation()
                GeneratedMusicPlayback.shared.yieldAudioSession()
                try AVAudioSession.sharedInstance().setCategory(.playback, mode: attachment.type == "voice" ? .spokenAudio : .default)
                try AVAudioSession.sharedInstance().setActive(true)
                ownsAudioSession = true
                let seconds = source.item.duration.seconds
                duration = seconds.isFinite ? max(0, seconds) : 0
                observe(player, source.item)
                isLoading = false
                player.play()
                isPlaying = true
            } catch is CancellationError {
            } catch {
                guard current == generation else { return }
                self.fail(error)
            }
        }
    }

    private func observe(_ player: AVPlayer, _ item: AVPlayerItem) {
        updates = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.2, preferredTimescale: 600), queue: .main) { [weak self] time in
            MainActor.assumeIsolated {
                guard let self else { return }
                let itemDuration = item.duration.seconds
                if itemDuration.isFinite, itemDuration > 0, itemDuration != self.duration {
                    self.duration = itemDuration
                }
                if time.seconds.isFinite {
                    self.position = max(0, time.seconds)
                }
            }
        }
        let center = NotificationCenter.default
        let itemEvents = center.publisher(for: AVPlayerItem.didPlayToEndTimeNotification, object: item)
            .merge(with: center.publisher(for: AVPlayerItem.failedToPlayToEndTimeNotification, object: item))
        let sessionEvents = center.publisher(for: AVAudioSession.interruptionNotification)
            .merge(with: center.publisher(for: AVAudioSession.routeChangeNotification))
        events = itemEvents
            .merge(with: sessionEvents)
            .receive(on: DispatchQueue.main).sink { [weak self] notification in
                self?.handlePlaybackEvent(notification)
            }
    }

    private func handlePlaybackEvent(_ notification: Notification) {
        switch notification.name {
        case AVPlayerItem.didPlayToEndTimeNotification:
            isPlaying = false
            position = duration
        case AVPlayerItem.failedToPlayToEndTimeNotification:
            fail(notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? any Error ?? ChatImageError.invalidResponse)
        case AVAudioSession.interruptionNotification:
            if let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
               AVAudioSession.InterruptionType(rawValue: raw) == .began
            {
                player?.pause()
                isPlaying = false
            }
        case AVAudioSession.routeChangeNotification:
            if let raw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
               AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable
            {
                player?.pause()
                isPlaying = false
            }
        default:
            break
        }
    }

    private func fail(_ error: any Error) {
        stop()
        errorMessage = error.localizedDescription
    }

    func stop() {
        generation += 1
        fetchTask?.cancel()
        fetchTask = nil
        events?.cancel()
        events = nil
        if let updates {
            player?.removeTimeObserver(updates)
        }
        updates = nil
        player?.pause()
        player = nil
        playbackItem = nil
        GatewayClient.cleanupTemporaryPlaybackURL(localURL)
        localURL = nil
        isLoading = false
        isPlaying = false
        duration = 0
        position = 0
        if ownsAudioSession {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            ownsAudioSession = false
        }
    }
}
