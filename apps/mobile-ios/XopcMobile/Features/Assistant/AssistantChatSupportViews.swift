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
