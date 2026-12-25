import ImageIO
import SwiftUI

struct ChatScrollEdgeEffect: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content.scrollEdgeEffectHidden(true, for: .top)
        } else {
            content
        }
    }
}

struct ErrorBanner: View {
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

struct ChatConnectionObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let active: Bool
}

struct ChatConnectionNoticeKey: Equatable {
    let interrupted: Bool
    let retry: Int
}

struct ConversationLoadKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let transcriptID: String?
    let isDraft: Bool?
    let isForeground: Bool
}

struct NextTurnObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let transcriptID: String?
    let locale: String
    let revision: Int
}

struct TaskResultObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let isActive: Bool
}

struct GeneratedMediaObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let transcriptID: String?
    let busy: Bool
    let visible: Bool
    let musicJobsRevision: Int
}

extension AssistantView {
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

enum PendingConversationStart {
    case agent(String)
    case scoped(ProjectRecord?, String?, String)
}

struct ChatMessageSearchView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let messages: [TimelineMessage]
    let configuration: GatewayConfiguration
    let conversationID: String?
    let assistantState: AssistantState
    let readAloud: ChatReadAloud
    let canReadAloud: Bool
    var onJumpToMessage: ((String) -> Void)?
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

    private var imageEntries: [ChatSearchImageEntry] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return results.flatMap { message in
            message.attachments.filter { attachment in
                attachment.isImage && (needle.isEmpty || (attachment.name ?? "Image").localizedCaseInsensitiveContains(needle))
            }.enumerated().map { index, attachment in
                ChatSearchImageEntry(
                    id: "\(message.id)-\(index)-\(attachment.imageSource ?? attachment.name ?? "")",
                    message: message,
                    title: attachment.name ?? "Image",
                    source: attachment.imageSource
                )
            }
        }
    }

    var body: some View {
        ScrollView {
            if category == "images" {
                imageGridBody
            } else {
                listResultsBody
            }
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) { searchFooterBar }
        .task { focused = true }
        .sheet(item: $selectedMessage) { message in
            searchDetailSheet(for: message)
        }
    }
}

private extension ChatMessageSearchView {
    var listResultsBody: some View {
        LazyVStack(alignment: .leading, spacing: 12) {
            ForEach(results) { message in
                Button {
                    selectSearchResult(message)
                } label: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(highlightedSearchText(content(message)))
                            .lineLimit(4)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let timestampMs = message.timestampMs {
                            Text(verbatim: ChatTimestamp.formatSeparator(timestampMs, locale: locale))
                                .mobileTextStyle(.caption)
                                .monospacedDigit()
                                .foregroundStyle(mobileTheme.tertiary)
                                .accessibilityIdentifier("chat-search-time-\(message.id)")
                        }
                    }
                    .padding(16)
                    .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chat-search-result-\(message.id)")
            }
            if !query.isEmpty, results.isEmpty {
                emptySearchText
            }
        }
        .padding(20)
    }

    var imageGridBody: some View {
        let columns = [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)]
        return LazyVGrid(columns: columns, spacing: 8) {
            ForEach(imageEntries) { entry in
                Button {
                    selectSearchResult(entry.message)
                } label: {
                    ChatSearchImageTile(
                        title: entry.title,
                        source: entry.source,
                        configuration: configuration,
                        conversationID: conversationID
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chat-search-result-\(entry.message.id)")
            }
            if !query.isEmpty, imageEntries.isEmpty {
                emptySearchText
            }
        }
        .padding(16)
    }

    var emptySearchText: some View {
        Text(locale.language.languageCode?.identifier == "zh" ? "没有找到相关内容" : "No results")
            .foregroundStyle(.secondary)
    }

    var searchFooterBar: some View {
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
                }
                .padding(.horizontal, 16)
                .frame(minHeight: 48)
                .background(mobileTheme.panel, in: .capsule)
                Button { focused = false; dismiss() } label: {
                    Image(systemName: "xmark").frame(width: 48, height: 48)
                        .background(mobileTheme.panel, in: .circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭")
                .accessibilityIdentifier("chat-search-close")
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(mobileTheme.canvas)
    }

    func searchDetailSheet(for message: TimelineMessage) -> some View {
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
                }
                .padding()
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { selectedMessage = nil } }
            }
        }
        .mobileSheetPreset(.immersive)
    }

    func selectSearchResult(_ message: TimelineMessage) {
        focused = false
        MobileHaptics.selection()
        if let onJumpToMessage {
            onJumpToMessage(message.id)
        } else {
            selectedMessage = message
        }
    }

    func highlightedSearchText(_ raw: String) -> AttributedString {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        var attributed = AttributedString(raw)
        guard !needle.isEmpty else { return attributed }
        var searchStart = attributed.startIndex
        var count = 0
        while searchStart < attributed.endIndex, count < 24,
              let range = attributed[searchStart...].range(of: needle, options: [.caseInsensitive, .diacriticInsensitive])
        {
            attributed[range].foregroundColor = mobileTheme.action
            attributed[range].backgroundColor = mobileTheme.action.opacity(0.18)
            attributed[range].font = .body.weight(.semibold)
            searchStart = range.upperBound
            count += 1
        }
        return attributed
    }
}

private struct ChatSearchImageEntry: Identifiable {
    let id: String
    let message: TimelineMessage
    let title: String
    let source: String?
}

private struct ChatSearchImageTile: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let title: String
    let source: String?
    let configuration: GatewayConfiguration
    let conversationID: String?
    @State private var thumbnail: UIImage?

    var body: some View {
        GeometryReader { proxy in
            ZStack {
                mobileTheme.panel
                if let thumbnail {
                    Image(uiImage: thumbnail)
                        .resizable()
                        .scaledToFill()
                        .frame(width: proxy.size.width, height: proxy.size.width)
                        .clipped()
                } else {
                    VStack(spacing: 4) {
                        Image(systemName: "photo")
                            .font(.title3)
                            .foregroundStyle(mobileTheme.secondary)
                        Text(title)
                            .font(.caption2)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(2)
                            .multilineTextAlignment(.center)
                    }
                    .padding(6)
                }
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .clipShape(.rect(cornerRadius: mobileTheme.corner(12)))
        .task(id: source) {
            guard let source,
                  let resolved = ChatImageSource.resolve(source, conversationID: conversationID) else { return }
            do {
                let data = try await ChatImageLoader(configuration: configuration).load(resolved)
                try Task.checkCancellation()
                let decoded = await Task.detached(priority: .utility) {
                    Self.decodeThumbnail(data)
                }.value
                try Task.checkCancellation()
                thumbnail = decoded.map(UIImage.init(cgImage:))
            } catch {}
        }
    }

    private nonisolated static func decodeThumbnail(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
            return nil
        }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 320
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }
}

struct OptionsObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let conversationID: String?
    let agentID: String?
    let isDraft: Bool?
    let model: String?
    let thinkingLevel: String?
    let serviceTier: String?
    let isActive: Bool
}

struct DraftProjectKey: Equatable {
    let configuration: GatewayConfiguration
    let projectID: String?
    let isActive: Bool
}

struct ChatStarterObservationKey: Equatable {
    let configuration: GatewayConfiguration
    let projectID: String?
    let locale: String
    let eligible: Bool
}

struct DesktopChatTarget: Decodable {
    let deviceName: String?
    let deviceState: String?
    let reselectEndpointId: String?
}

struct DesktopChatTargetSelection: Encodable {
    let endpointId: String
}
