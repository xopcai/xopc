// swiftlint:disable file_length
import AVFAudio
import Observation
import SwiftUI

enum ChatAppearance {
    static let messageWidthRatio: CGFloat = 0.84
    static let timelineHorizontalPadding: CGFloat = 16
    static let bubbleHorizontalPadding: CGFloat = 14
    static let messageSpacing: CGFloat = 16
    static let reactionTopClearance: CGFloat = 14

    static func maximumMessageWidth(in viewportWidth: CGFloat) -> CGFloat {
        max(0, min(viewportWidth, 720) - timelineHorizontalPadding * 2) * messageWidthRatio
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
    var showExecutionSummary = false
    var onReading: () -> Void = {}
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var parentOpenURL
    @ScaledMetric(relativeTo: .body) private var previewHeight: CGFloat = 184
    @ScaledMetric(relativeTo: .body) private var userPreviewHeight: CGFloat = 104
    @State private var copyHapticCount = 0
    @ScaledMetric(relativeTo: .body) private var previewFadeHeight: CGFloat = 48
    @ScaledMetric(relativeTo: .body) private var assistantTextSize = MobileTextStyle.body.size
    @State private var isActionsPresented = false
    @State private var isDetailPresented = false
    @State private var isSelectingText = false
    @State private var isExecutionPresented = false
    @State private var isSavingNote = false
    @State private var isSaveFeedbackPresented = false
    @State private var saveFeedback = ""

    var body: some View {
        if !message.text.isEmpty || !message.references.isEmpty || !message.attachments.isEmpty
            || !message.resultLinks.isEmpty || !message.unavailableOutputs.isEmpty || !message.taskReceipts.isEmpty || !message.productResults.isEmpty
        {
            messageContent
        }
    }

    private var messageContent: some View {
        VStack(alignment: message.role == "user" ? .trailing : .leading, spacing: 4) {
            if showExecutionSummary, message.role == "assistant", !message.isPending,
               message.executionStepCount > 0, conversationID != nil
            {
                completedExecutionSummaryButton
            }
            VStack(alignment: .leading, spacing: 8) {
                messageText
                references
                attachments
                ForEach(message.taskReceipts) { receipt in
                    if let url = receipt.url {
                        Link(destination: url) { taskReceiptLabel(receipt) }
                    } else {
                        taskReceiptLabel(receipt)
                    }
                }
                ForEach(message.productResults, id: \.resultKey) { result in
                    productResult(result)
                }
                ForEach(message.resultLinks) { result in
                    Link(destination: result.url) { ChatResultCapsuleLabel(title: result.title, systemImage: "doc", canOpen: true) }
                        .buttonStyle(.plain)
                }
                ForEach(message.unavailableOutputs, id: \.self) { title in
                    ChatResultCapsuleLabel(title: title, systemImage: "exclamationmark.triangle", canOpen: false)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, isUserAudioBubble ? 4 : ChatAppearance.bubbleHorizontalPadding)
            .padding(.vertical, isUserAudioBubble ? 0 : message.role == "user" ? 11 : 13)
            .frame(width: bubbleWidth, alignment: .leading)
            .foregroundStyle(mobileTheme.foreground)
            .background(message.role == "user" ? mobileTheme.bubble : mobileTheme.assistantBubble)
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
            .modifier(MessageContextMenu(enabled: hasMessageActions && !isSelectingText, onOpen: { isActionsPresented = true }) {
                messageMenuActions
            })
        }
        .padding(.top, showsReaction ? ChatAppearance.reactionTopClearance : 0)
        // Keep accessibility bounds on the bubble before expanding its alignment frame.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-message-\(message.role)-\(message.id)")
        .sensoryFeedback(.success, trigger: copyHapticCount)
        .frame(maxWidth: .infinity, alignment: message.role == "user" ? .trailing : .leading)
        .onChange(of: isDetailPresented || isExecutionPresented || isActionsPresented || isSelectingText) { _, presented in
            if presented {
                onReading()
            }
        }
        .sheet(isPresented: $isDetailPresented) {
            MessageDetailView(
                message: message,
                configuration: configuration,
                conversationID: conversationID,
                assistantState: assistantState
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
        .sheet(isPresented: $isExecutionPresented) {
            if let conversationID {
                NavigationStack {
                    ExecutionProcessView(configuration: configuration, conversationID: conversationID,
                                         turnID: message.turnId ?? message.id, assistantState: assistantState)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("完成") { isExecutionPresented = false }
                            }
                        }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .mobileSheetPreset(.immersive)
                .presentationContentInteraction(.scrolls)
            }
        }
        .confirmationDialog("消息操作", isPresented: $isActionsPresented, titleVisibility: .visible) {
            messageMenuActions
            Button("取消", role: .cancel) {}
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
        let maximumWidth = message.role == "user" ? min(availableWidth, 360) : availableWidth
        if !message.attachments.isEmpty || !message.references.isEmpty || !message.taskReceipts.isEmpty
            || !message.resultLinks.isEmpty || !message.productResults.isEmpty || !message.unavailableOutputs.isEmpty || showsPreview
        {
            return maximumWidth
        }
        if message.role == "assistant" {
            if message.text.range(of: #"[\r\n#`*_~\[\]<>|$\\]|^(?:[-+]\s|\d+[.)]\s)"#, options: .regularExpression) != nil {
                return maximumWidth
            }
            let width = (message.text as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: assistantTextSize)]).width
            return min(maximumWidth, max(44, ceil(width) + 2 * ChatAppearance.bubbleHorizontalPadding + 2))
        }
        let longest = message.text.split(separator: "\n").map { line in
            line.reduce(0.0) { $0 + ($1.isASCII ? 8.8 : 16) }
        }.max() ?? 0
        return min(maximumWidth, max(44, ceil(longest) + 2 * ChatAppearance.bubbleHorizontalPadding + 2))
    }

    private var completedExecutionSummaryButton: some View {
        let label = String(
            format: AppLocalization.string("已完成 %lld 个步骤", locale: locale),
            locale: locale,
            Int64(message.executionStepCount)
        )
        return Button {
            isExecutionPresented = true
        } label: {
            HStack(spacing: 6) {
                Circle()
                    .fill(Color.green.opacity(0.8))
                    .frame(width: 6, height: 6)
                    .accessibilityHidden(true)
                Text(verbatim: label)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.tertiary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 34)
            .background(Color.secondary.opacity(0.08), in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityHint(AppLocalization.string("查看执行过程", locale: locale))
        .accessibilityIdentifier("chat-execution-summary-\(message.id)")
    }

    private var hasMessageActions: Bool {
        (message.role == "assistant" && !message.isPending) || (message.role == "user" && !message.text.isEmpty)
    }

    @ViewBuilder
    private var messageMenuActions: some View {
        if message.role == "assistant", !message.isPending {
            assistantMenuActions
        }
        if message.role == "user", !message.text.isEmpty {
            Button("复制", systemImage: "doc.plaintext") {
                UIPasteboard.general.string = message.text
                copyHapticCount += 1
            }
            .accessibilityIdentifier("chat-user-copy-\(message.id)")
            if message.attachments.isEmpty, message.references.isEmpty {
                Button("再次编辑", systemImage: "pencil") { onReuseUserText(message.text) }
                    .accessibilityIdentifier("chat-user-reuse-\(message.id)")
            }
        }
    }

    @ViewBuilder private func productResult(_ result: HistoryProductReference) -> some View {
        let isTask = result.kind == "task"
        let icon = switch result.kind {
        case "task": "checkmark.circle"
        case "session": "bubble.left"
        case "project": "folder"
        default: "note.text"
        }
        let kindLabel = switch result.kind {
        case "task": AppLocalization.resolve("查看任务")
        case "session": AppLocalization.resolve("对话")
        case "project": AppLocalization.resolve("项目")
        default: AppLocalization.resolve("笔记")
        }
        let status = [kindLabel, result.projectTitle, result.summary].compactMap(\.self).joined(separator: " · ")
        if let url = result.url(taskView: isTask ? "detail" : nil) {
            Link(destination: url) {
                ChatResultCapsuleLabel(title: result.title, systemImage: icon, status: status)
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
        ChatResultCapsuleLabel(
            title: receipt.title,
            systemImage: "checklist",
            status: receipt.operation == "completed" ? String(localized: "已完成")
                : receipt.operation == "failed" ? String(localized: "失败")
                : receipt.operation == "started" ? String(localized: "正在进行")
                : String(localized: "查看任务"),
            canOpen: receipt.canOpen
        )
        .accessibilityIdentifier("chat-task-receipt-\(receipt.id)")
    }

    private var showsReaction: Bool {
        message.role == "user" && message.agentReaction != nil && !message.isPending
    }

    private var isUserAudioBubble: Bool {
        message.role == "user" && message.text.isEmpty && message.attachments.contains(where: \.isAudio)
    }

    @ViewBuilder
    private var assistantMenuActions: some View {
        if !message.text.isEmpty {
            Button("复制", systemImage: "doc.on.doc") {
                UIPasteboard.general.string = message.text
                copyHapticCount += 1
            }
            .accessibilityIdentifier("chat-copy-\(message.id)")
            Button("选择文本", systemImage: "text.cursor") { isSelectingText = true }
                .accessibilityIdentifier("chat-select-text-\(message.id)")
            Button("保存到笔记", systemImage: "bookmark") { Task { await saveAsNote() } }
                .disabled(isSavingNote)
                .accessibilityIdentifier("chat-save-note-\(message.id)")
            if !message.attachments.contains(where: \.isAudio), !ChatSpeechText.chunks(from: message.text).isEmpty {
                Button {
                    readAloud.toggle(id: message.id, text: message.text, locale: locale,
                                     gateway: GatewayClient(configuration: configuration), conversationID: conversationID)
                } label: {
                    Label {
                        Text(readAloud.sourceID == message.id && readAloud.state == .playing
                            ? LocalizedStringResource("暂停朗读")
                            : readAloud.sourceID == message.id && readAloud.state == .paused
                            ? LocalizedStringResource("继续朗读") : LocalizedStringResource("朗读"))
                    } icon: {
                        Image(systemName: readAloud.sourceID == message.id && readAloud.state == .playing ? "pause" : "speaker.wave.2")
                    }
                }
                .disabled(!canReadAloud || (readAloud.sourceID == message.id && readAloud.state == .loading))
                .accessibilityIdentifier("chat-read-aloud-\(message.id)")
            }
            ShareLink(item: message.text) { Label("分享", systemImage: "square.and.arrow.up") }
        }
        Button("消息详情", systemImage: "info.circle") { isDetailPresented = true }
        if conversationID != nil {
            Button("执行过程", systemImage: "list.bullet.rectangle") { isExecutionPresented = true }
        }
        if !codeBlocks.isEmpty {
            Button("复制代码", systemImage: "chevron.left.forwardslash.chevron.right") {
                UIPasteboard.general.string = codeBlocks
            }
        }
    }

    @ViewBuilder
    private var messageText: some View {
        if !message.text.isEmpty {
            if isSelectingText {
                ChatSelectableText(message: message) { isSelectingText = false }
            } else if showsPreview {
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
                if message.isPending, message.conversationSurface {
                    MarkdownBodyView(
                        parts: [],
                        configuration: configuration,
                        conversationID: conversationID,
                        markdown: message.text,
                        streaming: true
                    )
                } else {
                    ConfirmedAnswerView(message: message, configuration: configuration, conversationID: conversationID,
                                        animate: animateStreaming)
                }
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
    var attachments: some View {
        if !message.attachments.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                let images = message.attachments.filter(\.isImage)
                if images.count == 1, let attachment = images.first,
                   let source = attachment.imageSource
                {
                    MarkdownImageView(alt: attachment.name ?? AppLocalization.string("图片", locale: locale), source: source,
                                      configuration: configuration, conversationID: conversationID, gallery: images)
                } else if !images.isEmpty {
                    let columnCount = images.count == 1 ? 1 : images.count == 2 || images.count == 4 ? 2 : 3
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: columnCount), spacing: 6) {
                        ForEach(images) { attachment in
                            GeometryReader { geometry in
                                if let uri = attachment.imageSource {
                                    MarkdownImageView(
                                        alt: attachment.name ?? AppLocalization.string("图片", locale: locale),
                                        source: uri, configuration: configuration,
                                        conversationID: conversationID, compact: true,
                                        tileSize: geometry.size.width, gallery: images
                                    )
                                } else {
                                    ChatAttachmentPreview(attachment: attachment,
                                                          configuration: configuration, conversationID: conversationID)
                                }
                            }
                            .aspectRatio(1, contentMode: .fit)
                            .clipShape(.rect(cornerRadius: mobileTheme.corner(10)))
                        }
                    }
                    .accessibilityIdentifier("chat-image-grid")
                }
                ForEach(message.attachments.filter { !$0.isImage }) { attachment in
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

private struct MessageContextMenu<Items: View>: ViewModifier {
    let enabled: Bool
    let onOpen: () -> Void
    @ViewBuilder let items: () -> Items

    func body(content: Content) -> some View {
        if enabled {
            content
                .contentShape(.rect)
                .contextMenu(menuItems: items)
                .accessibilityHint("长按显示消息操作")
                .accessibilityAction(named: Text("消息操作"), onOpen)
        } else {
            content
        }
    }
}

struct ChatAudioAttachmentView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let attachment: HistoryAttachment
    let configuration: GatewayConfiguration
    let conversationID: String
    var compact = false

    @State private var playback = ChatAudioPlayback()

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                playback.toggle(attachment: attachment, conversationID: conversationID, configuration: configuration)
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: playback.isPlaying ? "stop.circle.fill" : "speaker.wave.2.fill")
                        .font(.title3)
                    Image(systemName: "waveform")
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let duration = attachment.duration, duration > 0 {
                        Text("\(Int(duration.rounded(.up)))″")
                            .font(.caption.monospacedDigit())
                    }
                }
                .frame(width: compact ? 104 : nil)
                .frame(maxWidth: compact ? nil : .infinity, minHeight: 48)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(playback.isLoading)
            .accessibilityLabel(playback.isPlaying ? "停止播放语音" : "播放语音")
            .accessibilityIdentifier("chat-audio-\(attachment.id)")
            if playback.isLoading {
                ProgressView("正在加载语音…").font(.caption)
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

@MainActor
@Observable
private final class ChatAudioPlayback: NSObject, AVAudioPlayerDelegate {
    private(set) var isLoading = false
    private(set) var isPlaying = false
    private(set) var errorMessage: String?
    private var player: AVAudioPlayer?
    private var fetchTask: Task<Void, Never>?
    private var generation = 0
    private var ownsAudioSession = false

    func toggle(attachment: HistoryAttachment, conversationID: String, configuration: GatewayConfiguration) {
        if isPlaying {
            stop()
            return
        }
        if let player {
            do {
                try AVAudioSession.sharedInstance().setActive(true)
                ownsAudioSession = true
                guard player.play() else { throw ChatImageError.invalidResponse }
                isPlaying = true
                errorMessage = nil
            } catch {
                errorMessage = error.localizedDescription
            }
            return
        }
        retry(attachment: attachment, conversationID: conversationID, configuration: configuration)
    }

    func retry(attachment: HistoryAttachment, conversationID: String, configuration: GatewayConfiguration) {
        stop()
        isLoading = true
        let current = generation
        fetchTask = Task {
            do {
                let data = try await ChatAttachmentLoader(configuration: configuration)
                    .load(attachment, conversationID: conversationID)
                guard current == generation, !Task.isCancelled else { return }
                GeneratedMusicPlayback.shared.yieldAudioSession()
                try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
                try AVAudioSession.sharedInstance().setActive(true)
                ownsAudioSession = true
                let player = try AVAudioPlayer(data: data)
                player.delegate = self
                player.prepareToPlay()
                guard player.play() else { throw ChatImageError.invalidResponse }
                self.player = player
                isPlaying = true
                errorMessage = nil
            } catch is CancellationError {
            } catch {
                guard current == generation else { return }
                errorMessage = error.localizedDescription
            }
            if current == generation {
                isLoading = false
            }
        }
    }

    func stop() {
        generation += 1
        fetchTask?.cancel()
        fetchTask = nil
        player?.stop()
        player = nil
        isLoading = false
        isPlaying = false
        if ownsAudioSession {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            ownsAudioSession = false
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully _: Bool) {
        let identity = ObjectIdentifier(player)
        Task { @MainActor in
            guard self.player.map(ObjectIdentifier.init) == identity else { return }
            self.stop()
        }
    }
}
