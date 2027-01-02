// swiftlint:disable file_length
import SwiftUI
import UIKit

// swiftlint:disable:next type_body_length
struct SideChatSheetView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var store: SideChatStore
    let configuration: GatewayConfiguration
    var agents: [AgentSummary] = []
    var readAloud: ChatReadAloud = .init()
    let sideChatID: String
    let parentConversationID: String
    let onCollapse: () -> Void
    let onQuoteToMainChat: (String) -> Void
    let onOpenPromotedChat: (String) -> Void

    @State private var showingSettings = false
    @State private var showingPromoteDraftConfirm = false
    @State private var saveHintMessage: String?
    @State private var saveHintTask: Task<Void, Never>?
    @State private var selectionExpanded = false
    @State private var showingPhotoPicker = false
    @State private var showingFilePicker = false
    @State private var showingCameraPicker = false
    @State private var importingPhotos = false
    @State private var attachmentError: String?
    @State private var followBottom = true
    @State private var now = Date()
    @FocusState private var isComposerFocused: Bool

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var item: SideChatView? {
        store.item(for: sideChatID)
    }

    private var siblings: [SideChatView] {
        store.items(for: parentConversationID)
    }

    private var visibleRows: VisibleTimeline {
        VisibleTimeline(store.rows(for: sideChatID))
    }

    private var runProgress: AssistantRunProgress {
        store.runProgress(for: sideChatID)
    }

    private var endedReason: SideChatEndedReason? {
        store.endedByID[sideChatID]
    }

    private var currentAgent: AgentSummary? {
        let agentID = item?.config.agentId ?? "main"
        return agents.first { $0.id == agentID }
    }

    private var showLiveStatus: Bool {
        endedReason == nil && (item?.isRunning == true || runProgress.terminalStatus != nil)
    }

    private var hasMessages: Bool {
        store.hasMessages(for: sideChatID)
    }

    private var isPromoting: Bool {
        store.promotingIDs.contains(sideChatID)
    }

    private var isPromoteBusy: Bool {
        store.isBusyForPromote(sideChatID)
    }

    private var showSavePill: Bool {
        item != nil && endedReason == nil && hasMessages && !(store.sendingIDs.contains(sideChatID) && (item?.messageCount ?? 0) == 0)
    }

    private var canSaveNow: Bool {
        showSavePill && !isPromoteBusy && !isPromoting
    }

    private var draftTextBinding: Binding<String> {
        Binding(
            get: { store.draftsByID[sideChatID]?.text ?? "" },
            set: {
                var next = store.draftsByID[sideChatID] ?? SideChatDraft()
                next.text = $0
                store.draftsByID[sideChatID] = next
            }
        )
    }

    private var draftAttachmentsBinding: Binding<[MessageAttachment]> {
        Binding(
            get: { store.draftsByID[sideChatID]?.attachments ?? [] },
            set: {
                var next = store.draftsByID[sideChatID] ?? SideChatDraft()
                next.attachments = $0
                store.draftsByID[sideChatID] = next
            }
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Rectangle().fill(mobileTheme.border).frame(height: 0.5)

            if let selection = item?.context.selections.first, !selection.summaryText.isEmpty {
                selectionAnchor(selection.summaryText)
            }

            timelineArea

            if let item, endedReason == nil,
               SideChatPresentation.isExpiringSoon(item, now: now, clockOffset: store.clockOffset)
            {
                expiringWarningBar(item)
            }

            if let clarify = item?.clarification, endedReason == nil {
                ClarificationCard(
                    clarification: clarify.toClarificationRequest(sideChatID: sideChatID, clockOffset: store.clockOffset),
                    isSubmitting: store.clarifySubmittingIDs.contains(sideChatID),
                    errorMessage: store.clarifyErrorByID[sideChatID]
                ) { action, submission in
                    Task {
                        await store.answerClarification(
                            id: sideChatID,
                            requestID: clarify.requestId,
                            action: action,
                            submission: submission,
                            using: configuration
                        )
                    }
                }
                .padding(.horizontal, MobileDockLayout.horizontalPadding)
                .padding(.vertical, 6)
            }

            if let error = attachmentError ?? store.errorByID[sideChatID], !error.isEmpty {
                Text(error)
                    .font(.caption)
                    .foregroundStyle(mobileTheme.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, ChatAppearance.timelineHorizontalPadding)
                    .padding(.vertical, 6)
            }

            bottomBar
        }
        .background(mobileTheme.canvas)
        .modifier(AttachmentPickerModifier(
            scopeID: "side-chat:\(sideChatID)",
            attachments: draftAttachmentsBinding,
            errorMessage: $attachmentError,
            showingPhotoPicker: $showingPhotoPicker,
            showingFilePicker: $showingFilePicker,
            showingCameraPicker: $showingCameraPicker,
            importingPhotos: $importingPhotos
        ))
        .sheet(isPresented: $showingSettings) {
            SideChatSettingsSheet(
                store: store,
                configuration: configuration,
                sideChatID: sideChatID,
                parentConversationID: parentConversationID,
                quotaMode: false,
                onClose: { showingSettings = false },
                onOpenSideChat: { nextID in store.open(nextID, using: configuration) },
                onPromoted: { _ in
                    showingSettings = false
                }
            )
        }
        .alert(
            isZh ? "保存已发送的内容？" : "Save sent messages?",
            isPresented: $showingPromoteDraftConfirm
        ) {
            Button(isZh ? "仍然保存" : "Save anyway") {
                Task { _ = await store.promote(id: sideChatID, using: configuration) }
            }
            Button(isZh ? "取消" : "Cancel", role: .cancel) {}
        } message: {
            Text(isZh ? "当前未发送草稿不会保存。你可以取消并先发送草稿。"
                : "The current unsent draft will not be saved. Cancel if you want to send it first.")
        }
        .onDisappear {
            saveHintTask?.cancel()
            saveHintTask = nil
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                now = Date()
            }
        }
        .mobileSheetPreset(.immersive, background: mobileTheme.canvas)
        .presentationDragIndicator(.visible)
    }

    private var timelineArea: some View {
        let rows = visibleRows
        let tailSignature = rows.last.map { row -> String in
            let msg = rows.message(at: row.offset)
            return "\(msg.scrollID):\(msg.text.count)"
        } ?? ""

        return GeometryReader { viewport in
            let maximumMessageWidth = ChatAppearance.maximumMessageWidth(in: viewport.size.width)
            let sideChatViewportBounds = viewport.frame(in: .global)
            ScrollViewReader { proxy in
                ScrollView {
                    if rows.isEmpty, !showLiveStatus, endedReason == nil {
                        emptyState
                    } else {
                        VStack(spacing: ChatAppearance.messageSpacing) {
                            ForEach(rows) { entry in
                                let message = rows.message(at: entry.offset)
                                MessageBubble(
                                    message: message,
                                    configuration: configuration,
                                    conversationID: sideChatID,
                                    assistantState: nil,
                                    readAloud: readAloud,
                                    canReadAloud: true,
                                    previewEligible: false,
                                    onReuseUserText: { draftTextBinding.wrappedValue = $0 },
                                    maximumWidth: maximumMessageWidth,
                                    animateStreaming: followBottom && item?.isRunning == true,
                                    onReading: {
                                        if item?.isRunning == true {
                                            followBottom = false
                                        }
                                    },
                                    onQuoteToMainChat: { text in
                                        onQuoteToMainChat(text)
                                        onCollapse()
                                    },
                                    canSwipeToReply: false,
                                    canStopRun: item?.isRunning == true && message.role == "assistant" && message.turnId == item?.runId,
                                    isStoppingRun: store.stoppingIDs.contains(sideChatID),
                                    onStopRun: {
                                        Task { await store.abort(id: sideChatID, using: configuration) }
                                    }
                                )
                                .id(message.scrollID)
                            }
                            if showLiveStatus {
                                LiveExecutionStatusBar(
                                    configuration: configuration,
                                    isAssistantConversation: false,
                                    assistantRecord: nil,
                                    agent: currentAgent,
                                    progress: runProgress,
                                    paused: item?.clarification != nil,
                                    connected: true
                                )
                                .id("side-chat-live-status")
                            }
                            Color.clear.frame(height: 1).id("side-chat-bottom")
                        }
                        .padding(.horizontal, ChatAppearance.timelineHorizontalPadding)
                        .padding(.top, showSavePill ? 48 : 14)
                        .padding(.bottom, 14)
                        .frame(maxWidth: 720)
                        .frame(maxWidth: .infinity)
                    }
                }
                .overlay(alignment: .topTrailing) {
                    if showSavePill {
                        saveAsChatPill
                    }
                }
                .environment(\.chatMessageViewportBounds, sideChatViewportBounds)
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: tailSignature) {
                    guard followBottom else { return }
                    MobileMotion.perform(0.18, reduceMotion: reduceMotion) {
                        proxy.scrollTo("side-chat-bottom", anchor: .bottom)
                    }
                }
                .onChange(of: showLiveStatus) {
                    guard followBottom else { return }
                    MobileMotion.perform(0.18, reduceMotion: reduceMotion) {
                        proxy.scrollTo("side-chat-bottom", anchor: .bottom)
                    }
                }
                .onChange(of: viewport.size.height) { oldHeight, newHeight in
                    guard followBottom, oldHeight > 0, newHeight < oldHeight - 1 else { return }
                    MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                        proxy.scrollTo("side-chat-bottom", anchor: .bottom)
                    }
                }
            }
        }
    }

    private var emptyState: some View {
        VStack(spacing: 8) {
            Image(systemName: "bubble.left.and.bubble.right")
                .font(.largeTitle)
                .foregroundStyle(mobileTheme.secondary.opacity(0.6))
            Text(isZh ? "侧边对话" : "Side chat")
                .font(.headline)
                .foregroundStyle(mobileTheme.foreground)
            Text(isZh ? "无需打断主任务，随时在这里追问。" : "Ask side questions without interrupting your main task.")
                .font(.subheadline)
                .foregroundStyle(mobileTheme.secondary)
                .multilineTextAlignment(.center)
            Text(isZh ? "连续 6 小时无对话后自动结束。重要内容可保存为正式对话或笔记。"
                : "Ends after 6 hours of inactivity. Save as a regular chat or note to keep important content.")
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary.opacity(0.8))
                .multilineTextAlignment(.center)
                .frame(maxWidth: 280)
        }
        .padding(.top, 72)
        .padding(.horizontal, 24)
    }
}

private extension SideChatSheetView {
    private var header: some View {
        HStack(spacing: 8) {
            Button(action: onCollapse) {
                Image(systemName: "chevron.down")
                    .font(.body.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 38, height: 38)
                    .background(mobileTheme.panel, in: Circle())
            }
            .accessibilityIdentifier("side-chat-collapse")

            Spacer(minLength: 4)

            if siblings.count > 1 {
                Menu {
                    ForEach(Array(siblings.enumerated()), id: \.element.id) { index, entry in
                        Button {
                            store.open(entry.id, using: configuration)
                        } label: {
                            let label = SideChatPresentation.pillTitle(for: entry, locale: locale, emptyOrdinal: index + 1, maxChars: 20)
                            if entry.id == sideChatID {
                                Label(label, systemImage: "checkmark")
                            } else {
                                Text(label)
                            }
                        }
                    }
                } label: {
                    headerTitleContent(showChevron: true)
                }
            } else {
                headerTitleContent(showChevron: false)
            }

            Spacer(minLength: 4)

            Button {
                showingSettings = true
            } label: {
                Image(systemName: "gearshape")
                    .font(.body.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 38, height: 38)
                    .background(mobileTheme.panel, in: Circle())
            }
            .accessibilityLabel(isZh ? "侧边对话设置" : "Side chat settings")
            .accessibilityIdentifier("side-chat-settings-button")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private func headerTitleContent(showChevron: Bool) -> some View {
        HStack(spacing: 6) {
            Text(item.map { SideChatPresentation.pillTitle(for: $0, locale: locale, maxChars: 14) }
                ?? (isZh ? "侧边对话" : "Side chat"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
            Text(isZh ? "临时" : "Temp")
                .font(.caption2.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(mobileTheme.panel, in: Capsule())
            if showChevron {
                Image(systemName: "chevron.down")
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.secondary)
            }
        }
    }

    private func selectionAnchor(_ summary: String) -> some View {
        VStack(spacing: 0) {
            Button {
                selectionExpanded.toggle()
            } label: {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: "text.quote")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.action)
                        .padding(.top, 2)
                    Text(summary)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(selectionExpanded ? 8 : 1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, ChatAppearance.timelineHorizontalPadding)
                .padding(.vertical, 8)
                .background(mobileTheme.panel)
            }
            .buttonStyle(.plain)
            Rectangle().fill(mobileTheme.border).frame(height: 0.5)
        }
    }

    private func expiringWarningBar(_ item: SideChatView) -> some View {
        HStack(spacing: 8) {
            Text(SideChatPresentation.formattedRemaining(
                SideChatPresentation.remainingSeconds(for: item, now: now, clockOffset: store.clockOffset),
                locale: locale
            ))
            .font(.caption)
            .foregroundStyle(mobileTheme.secondary)
            Spacer()
            Button(isZh ? "继续保留" : "Keep alive") {
                Task {
                    if await store.extend(id: sideChatID, using: configuration) {
                        now = Date()
                    }
                }
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(mobileTheme.action)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(mobileTheme.accentSoft, in: Capsule())
        }
        .padding(.horizontal, ChatAppearance.timelineHorizontalPadding)
        .padding(.vertical, 8)
        .background(mobileTheme.panel)
    }

    @ViewBuilder
    private var bottomBar: some View {
        if endedReason == .promoted, let cid = store.promotedConversationByID[sideChatID] {
            VStack(alignment: .leading, spacing: 10) {
                Text(isZh ? "已保存为正式对话" : "Saved as regular chat")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Text(isZh ? "这段侧边对话已保存，可以独立继续。主任务不会被修改。"
                    : "This side chat is now saved as an independent conversation.")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                Button {
                    onCollapse()
                    onOpenPromotedChat(cid)
                } label: {
                    Text(isZh ? "打开对话" : "Open chat")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 11)
                        .background(mobileTheme.action, in: .rect(cornerRadius: 12))
                }
            }
            .padding(16)
            .background(mobileTheme.panel)
        } else if endedReason != nil {
            VStack(alignment: .leading, spacing: 10) {
                Text(endedReason == .unavailable
                    ? (isZh ? "此临时对话已不可用" : "Side chat unavailable")
                    : (isZh ? "临时对话已结束" : "Temporary chat ended"))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Text(isZh ? "长时间没有新对话，此临时对话已结束。本页已显示的内容仍可复制或保存。"
                    : "Ended after inactivity. You can still copy or save messages shown here.")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                let draft = store.draftsByID[sideChatID]
                let hasDraft = !(draft?.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                    || !(draft?.attachments.isEmpty ?? true)
                Button {
                    Task { await store.recreateFromEnded(oldID: sideChatID, using: configuration) }
                } label: {
                    Text(hasDraft
                        ? (isZh ? "新建并带入草稿" : "New side chat with draft")
                        : (isZh ? "新建侧边对话" : "New side chat"))
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.onAction)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 11)
                        .background(mobileTheme.action, in: .rect(cornerRadius: 12))
                }
            }
            .padding(16)
            .background(mobileTheme.panel)
        } else {
            composerBar
        }
    }

    private var composerBar: some View {
        let attachments = draftAttachmentsBinding.wrappedValue
        let hasPayload = !draftTextBinding.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty
        let showsStop = !hasPayload && item?.isRunning == true && item?.clarification == nil && !isPromoting
        let expanded = isComposerFocused || hasPayload
        let canAttach = attachments.count < AttachmentPolicy.maximumCount && !importingPhotos && !isPromoting

        return VStack(alignment: .leading, spacing: 8) {
            if importingPhotos {
                ProgressView()
                    .controlSize(.small)
                    .padding(.horizontal, 4)
            }
            ChatComposerShell(
                expanded: expanded,
                header: {
                    if !attachments.isEmpty {
                        ComposerAttachmentStrip(
                            attachments: draftAttachmentsBinding,
                            imagePreviewIdentifier: "side-chat-attachment-preview",
                            imageRemoveIdentifier: "side-chat-attachment-remove",
                            filePreviewIdentifier: "side-chat-file-preview"
                        )
                    }
                },
                leading: { attachButton(canAttach: canAttach) },
                input: {
                    TextField(
                        isZh ? "围绕主任务追问…" : "Ask a side question…",
                        text: draftTextBinding,
                        axis: .vertical
                    )
                    .focused($isComposerFocused)
                    .foregroundStyle(.primary)
                    .lineLimit(1 ... 5)
                    .submitLabel(.send)
                    .onSubmit {
                        if hasPayload, !isPromoting {
                            sendDraft()
                        }
                    }
                    .padding(.horizontal, expanded ? 6 : 4)
                    .accessibilityIdentifier("side-chat-composer-input")
                },
                trailing: {
                    ZStack {
                        if showsStop {
                            ComposerStopButton(
                                isStopping: store.stoppingIDs.contains(sideChatID),
                                accessibilityID: "side-chat-stop"
                            ) {
                                Task { await store.abort(id: sideChatID, using: configuration) }
                            }
                            .transition(reduceMotion ? .opacity : .scale(scale: 0.78).combined(with: .opacity))
                        } else {
                            ComposerSendButton(
                                enabled: hasPayload && !importingPhotos && !isPromoting,
                                accessibilityID: "side-chat-send"
                            ) {
                                sendDraft()
                            }
                            .transition(reduceMotion ? .opacity : .scale(scale: 0.78).combined(with: .opacity))
                        }
                    }
                    .animation(MobileMotion.composerSpring(reduceMotion: reduceMotion), value: showsStop)
                }
            )
            .animation(MobileMotion.animation(MobileMotion.standardDuration, reduceMotion: reduceMotion), value: expanded)
            ChatComplianceNotice()
        }
        .padding(.horizontal, MobileDockLayout.horizontalPadding)
        .padding(.top, MobileDockLayout.topPadding)
        .padding(.bottom, 4)
        .mobileDockBackdrop(mobileTheme.canvas, extendsToBottomSafeArea: false)
    }

    private func attachButton(canAttach: Bool) -> some View {
        Menu {
            Button(isZh ? "照片" : "Photos", systemImage: "photo") {
                isComposerFocused = false
                showingPhotoPicker = true
            }
            Button(isZh ? "本地文件" : "Local files", systemImage: "folder") {
                isComposerFocused = false
                showingFilePicker = true
            }
        } label: {
            Image(systemName: "plus.circle")
                .font(.title2)
                .foregroundStyle(canAttach ? mobileTheme.foreground : mobileTheme.secondary.opacity(0.45))
                .frame(width: 44, height: 44)
        }
        .disabled(!canAttach)
        .accessibilityLabel(isZh ? "添加附件" : "Add attachment")
        .accessibilityIdentifier("side-chat-attach")
    }

    private func sendDraft() {
        followBottom = true
        Task { await store.sendMessage(id: sideChatID, using: configuration) }
    }

    private var saveAsChatPill: some View {
        VStack(alignment: .trailing, spacing: 6) {
            Button {
                requestSaveAsChat()
            } label: {
                HStack(spacing: 6) {
                    if isPromoting {
                        ProgressView()
                            .controlSize(.mini)
                    } else {
                        Image(systemName: "tray.and.arrow.down")
                            .font(.caption.weight(.medium))
                    }
                    Text(isPromoting
                        ? (isZh ? "正在保存…" : "Saving…")
                        : (isZh ? "保存为对话" : "Save as chat"))
                        .font(.caption.weight(.medium))
                }
                .foregroundStyle(canSaveNow ? mobileTheme.foreground : mobileTheme.secondary)
                .padding(.horizontal, 11)
                .padding(.vertical, 7)
                .background(mobileTheme.panel.opacity(0.94), in: Capsule())
                .opacity(canSaveNow ? 1 : 0.65)
            }
            .buttonStyle(.plain)
            .disabled(isPromoting)
            .accessibilityLabel(isZh ? "保存为对话" : "Save as chat")
            .accessibilityIdentifier("side-chat-save-pill")

            if let hint = saveHintMessage, !hint.isEmpty {
                Text(hint)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(mobileTheme.foreground)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(mobileTheme.panel.opacity(0.96), in: Capsule())
                    .transition(.opacity)
            }
        }
        .padding(.top, 8)
        .padding(.trailing, 12)
    }

    private func requestSaveAsChat() {
        guard !isPromoting else { return }
        if isPromoteBusy {
            showSaveHint(isZh ? "回答完成后可保存" : "Save after the response finishes")
            return
        }
        guard hasMessages else {
            showSaveHint(isZh ? "发送消息后可保存" : "Send a message first")
            return
        }
        if store.hasDraft(for: sideChatID) {
            showingPromoteDraftConfirm = true
            return
        }
        Task { _ = await store.promote(id: sideChatID, using: configuration) }
    }

    private func showSaveHint(_ message: String) {
        saveHintTask?.cancel()
        saveHintMessage = message
        saveHintTask = Task {
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            saveHintMessage = nil
        }
    }
}
