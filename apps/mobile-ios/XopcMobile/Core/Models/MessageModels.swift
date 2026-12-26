import Foundation
import OrderedJSON

struct AgentMessageReaction: Decodable, Equatable, Sendable {
    let emoji: String
    let actorName: String
}

struct MessageReplyTo: Codable, Equatable, Hashable, Sendable {
    let messageId: String
    let role: String
    let authorName: String?
    let preview: String
    let mediaSummary: String?
    let unavailable: Bool?

    init(
        messageId: String,
        role: String,
        authorName: String? = nil,
        preview: String,
        mediaSummary: String? = nil,
        unavailable: Bool? = nil
    ) {
        self.messageId = messageId
        self.role = role
        self.authorName = authorName
        self.preview = preview
        self.mediaSummary = mediaSummary
        self.unavailable = unavailable
    }
}

struct ComposerReplyDraft: Codable, Equatable, Hashable, Sendable {
    static let maxPreviewChars = 140

    let messageId: String?
    let clientMessageId: String?
    let role: String
    let authorName: String?
    let preview: String
    let mediaSummary: String?

    init(
        messageId: String? = nil,
        clientMessageId: String? = nil,
        role: String,
        authorName: String? = nil,
        preview: String,
        mediaSummary: String? = nil
    ) {
        self.messageId = messageId
        self.clientMessageId = clientMessageId
        self.role = role
        self.authorName = authorName
        self.preview = preview
        self.mediaSummary = mediaSummary
    }

    var command: MessageReplyToCommand? {
        let validMessageId = messageId?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        let validClientId = clientMessageId?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        guard validMessageId != nil || validClientId != nil else { return nil }
        return MessageReplyToCommand(messageId: validMessageId, clientMessageId: validClientId)
    }

    var optimisticReplyTo: MessageReplyTo {
        MessageReplyTo(
            messageId: messageId ?? clientMessageId ?? "",
            role: role,
            authorName: authorName,
            preview: preview,
            mediaSummary: mediaSummary,
            unavailable: nil
        )
    }

    static func from(
        message: TimelineMessage,
        authorName: String?,
        locale: Locale
    ) -> ComposerReplyDraft {
        let entryID = message.transcriptEntryId?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        let clientID = message.clientMessageID?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        let includeClientID = message.role == "user" || entryID == nil
        let preview = normalizedPreview(from: message.text)
        let mediaSummary = Self.mediaSummary(for: message.attachments, locale: locale)
        return ComposerReplyDraft(
            messageId: entryID,
            clientMessageId: includeClientID ? clientID : nil,
            role: message.role,
            authorName: authorName?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            preview: preview,
            mediaSummary: mediaSummary
        )
    }

    static func normalizedPreview(from rawText: String) -> String {
        let collapsed = rawText
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        guard collapsed.count > maxPreviewChars else { return collapsed }
        return String(collapsed.prefix(maxPreviewChars - 1)) + "…"
    }

    private static func mediaSummary(for attachments: [HistoryAttachment], locale: Locale) -> String? {
        guard !attachments.isEmpty else { return nil }
        let isChinese = locale.language.languageCode?.identifier == "zh"
        if attachments.count == 1, let first = attachments.first {
            if first.isImage {
                return isChinese ? "[图片]" : "[Image]"
            }
            if first.isAudio {
                return isChinese ? "[语音]" : "[Audio]"
            }
            if let name = first.name?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty {
                return isChinese ? "[文件] \(name)" : "[File] \(name)"
            }
            return isChinese ? "[文件]" : "[File]"
        }
        return isChinese ? "[\(attachments.count) 个附件]" : "[\(attachments.count) attachments]"
    }
}

struct WireMessage: Decodable, Sendable {
    var display: Bool?
    var transcriptEntryId: String?
    let id: String?
    let messageId: String?
    let turnId: String?
    let role: String
    let content: MessageContent
    var deliveries: [HistoryProductDelivery]?
    var generatedMediaIds: [String]?
    var agentReaction: AgentMessageReaction?
    var timestamp: FlexibleTimestamp?
    let rawContent: MessageContent?
    let toolCalls: [HistoryToolCall]?
    let attachments: [HistoryAttachment]?
    let media: [HistoryAttachment]?
    let metadata: WireMessageMetadata?

    var answerText: String {
        let hasTools = !(toolCalls ?? []).isEmpty
        let body: MessageContent = if case let .blocks(blocks)? = rawContent, !blocks.isEmpty {
            .blocks(blocks)
        } else {
            content
        }
        switch body {
        case let .text(text): return hasTools ? "" : text
        case let .blocks(blocks):
            let containsTools = hasTools || blocks.contains { ["toolCall", "tool_use", "tool_call"].contains($0.type) }
            return blocks.filter {
                $0.type == "text" && ($0.presentation == "answer" || ($0.presentation == nil && !containsTools))
            }.compactMap(\.text).joined(separator: "\n")
        }
    }

    var details: [TimelineDetail] {
        let rawDetails = rawContent?.details ?? content.details
        let toolResults = toolCalls?.map { call in
            TimelineDetail(
                id: "\(call.id)-result",
                kind: "tool",
                title: "\(call.name) · \(AppLocalization.resolve(call.isError == true ? "失败" : "完成"))",
                text: call.result?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
                    ?? AppLocalization.resolve("已执行")
            )
        } ?? []
        return rawDetails + toolResults
    }
}

struct HistoryToolCall: Decodable, Sendable {
    let id: String
    let name: String
    let result: String?
    let isError: Bool?
}

struct WireMessageMetadata: Decodable, Sendable {
    var hiddenFromClient: Bool?
    let sourceContexts: [SourceContextMetadata]?
    var turnOutcome: HistoryTurnOutcome?
    var clientMessageId: String?
    var replyTo: MessageReplyTo?
}

struct HistoryTurnOutcome: Decodable, Sendable {
    let deliverables: [HistoryDeliverable]
}

struct HistoryDeliverable: Decodable, Sendable {
    let artifactId: String
    let title: String
    let kind: String
    let mimeType: String?
    let sizeBytes: Int?
    let availability: String
    let uri: String?
    let shareUrl: String?

    var attachment: HistoryAttachment? {
        guard availability == "available", kind != "site", let uri else { return nil }
        return HistoryAttachment(mediaID: artifactId, type: kind, name: title, mimeType: mimeType,
                                 size: sizeBytes, uri: uri, duration: nil, workspaceRelativePath: nil, extractedText: nil)
    }

    var link: HistoryResultLink? {
        guard availability == "available", kind == "site", let url = URL(string: shareUrl ?? uri ?? ""),
              url.scheme == "https", url.user == nil, url.password == nil else { return nil }
        return HistoryResultLink(id: artifactId, title: title, url: url)
    }
}

struct HistoryResultLink: Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let url: URL
}

struct SourceContextMetadata: Decodable, Sendable {
    let kind: String
    let sourceId: String
    let version: String
    let title: String?
}

enum MessageContent: Decodable, Sendable {
    case text(String)
    case blocks([MessageBlock])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let text = try? container.decode(String.self) {
            self = .text(text)
        } else {
            self = try .blocks(container.decode([MessageBlock].self))
        }
    }

    var text: String {
        switch self {
        case let .text(value): value
        case let .blocks(blocks): blocks.filter { $0.type == "text" && $0.presentation != "pending" && $0.presentation != "narration" }.compactMap(\.text).joined(separator: "\n")
        }
    }

    var details: [TimelineDetail] {
        guard case let .blocks(blocks) = self else { return [] }
        return blocks.timelineDetails
    }
}

private extension [MessageBlock] {
    var timelineDetails: [TimelineDetail] {
        enumerated().compactMap { index, block in
            switch block.type {
            case "thinking":
                let content = block.thinking ?? block.text ?? ""
                guard !content.isEmpty else { return nil }
                return TimelineDetail(
                    id: block.id ?? "thinking-\(index)",
                    kind: "thinking",
                    title: "思考过程",
                    text: content
                )
            case "toolCall", "tool_use", "tool_call":
                return TimelineDetail(
                    id: block.id ?? "tool-\(index)",
                    kind: "tool",
                    title: block.name ?? AppLocalization.resolve("工具调用"),
                    text: block.status ?? AppLocalization.resolve("已执行")
                )
            default: return nil
            }
        }
    }
}

private extension String {
    var nonEmpty: String? {
        isEmpty ? nil : self
    }
}

struct MessageBlock: Decodable, Sendable {
    var presentation: String?
    var segmentId: String?
    let type: String
    let text: String?
    let thinking: String?
    let name: String?
    let id: String?
    let status: String?
    let result: String?
}

struct TimelineMessage: Equatable, Identifiable, Sendable {
    let id: String
    let role: String
    var text: String
    var isPending: Bool
    var answerConfirmed = true
    var revealAnswer = false
    var conversationSurface = false
    var executionStepCount = 0
    var turnId: String?
    var markdownParts: [MarkdownPart] = []
    var details: [TimelineDetail] = []
    var attachments: [HistoryAttachment] = []
    var references: [ContextReference] = []
    var resultLinks: [HistoryResultLink] = []
    var unavailableOutputs: [String] = []
    var memoryReceipts: [MemoryReceipt] = []
    var taskReceipts: [HistoryTaskReceipt] = []
    var productResults: [HistoryProductReference] = []
    var scheduleProposals: [ChatScheduleProposalPresentation] = []
    var a2uiSurfaces: [ChatA2uiSurface] = []
    var chatPreviews: [ChatPreviewSurface] = []
    var mcpAppSurfaces: [ChatMcpAppSurface] = []
    var generatedMediaIds: [String] = []
    var agentReaction: AgentMessageReaction?
    var transcriptEntryId: String?
    var replyTo: MessageReplyTo?
    var clientMessageID: String?
    var timestampMs: Int64?
    var isFailed = false

    var scrollID: String {
        clientMessageID ?? id
    }

    var canQuote: Bool {
        guard !isPending, !isFailed, role == "user" || role == "assistant" else { return false }
        if role == "assistant", !answerConfirmed {
            return false
        }
        let hasEntry = transcriptEntryId?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
        let hasClientID = clientMessageID?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
        return hasEntry || hasClientID
    }

    var isVisibleInTimeline: Bool {
        if role != "assistant" {
            return true
        }
        if answerConfirmed {
            return true
        }
        guard conversationSurface else { return false }
        return !Self.isSilentReplyFragment(text, streaming: isPending)
    }

    static func isSilentReplyFragment(_ rawText: String, streaming: Bool) -> Bool {
        if let first = rawText.unicodeScalars.first, first != "N",
           !CharacterSet.whitespacesAndNewlines.contains(first)
        {
            return false
        }
        let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return true }
        if trimmed == "NO_REPLY" {
            return true
        }
        return streaming && "NO_REPLY".hasPrefix(trimmed)
    }
}

struct TimelineDetail: Equatable, Identifiable, Sendable {
    let id: String
    let kind: String
    let title: String
    let text: String
}

struct HistoryProductDelivery: Decodable, Sendable {
    let operation: String
    let primary: HistoryProductReference?
    let presentation: HistoryProductPresentation?

    enum CodingKeys: CodingKey {
        case operation, primary, presentation
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        operation = try values.decode(String.self, forKey: .operation)
        primary = try values.decodeIfPresent(HistoryProductReference.self, forKey: .primary)
        presentation = try values.decodeIfPresent(HistoryProductPresentation.self, forKey: .presentation)
    }
}

struct HistoryProductPresentation: Decodable, Sendable {
    let kind: String
    let query: String?
    let items: [HistoryProductReference]?
    let chatScheduleProposal: ChatScheduleProposalPresentation?
    let a2uiSurface: ChatA2uiSurface?
    let chatPreview: ChatPreviewSurface?
    let mcpAppSurface: ChatMcpAppSurface?

    private enum CodingKeys: String, CodingKey {
        case kind
        case query
        case items
    }

    init(
        kind: String,
        query: String? = nil,
        items: [HistoryProductReference]? = nil,
        chatScheduleProposal: ChatScheduleProposalPresentation? = nil,
        a2uiSurface: ChatA2uiSurface? = nil,
        chatPreview: ChatPreviewSurface? = nil,
        mcpAppSurface: ChatMcpAppSurface? = nil
    ) {
        self.kind = kind
        self.query = query
        self.items = items
        self.chatScheduleProposal = chatScheduleProposal
        self.a2uiSurface = a2uiSurface
        self.chatPreview = chatPreview
        self.mcpAppSurface = mcpAppSurface
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        kind = try container.decode(String.self, forKey: .kind)
        query = try container.decodeIfPresent(String.self, forKey: .query)
        items = try container.decodeIfPresent([HistoryProductReference].self, forKey: .items)
        if kind == "a2ui_surface", let surface = try? ChatA2uiSurface(from: decoder), surface.hasValidID {
            a2uiSurface = surface
        } else {
            a2uiSurface = nil
        }
        if kind == "inline_preview" || kind == "inline_chat_preview",
           let preview = try? ChatPreviewSurface(from: decoder), preview.hasValidIdentifiers
        {
            chatPreview = preview
        } else {
            chatPreview = nil
        }
        if kind == "mcp_app", let app = try? ChatMcpAppSurface(from: decoder), app.hasValidIdentifiers {
            mcpAppSurface = app
        } else {
            mcpAppSurface = nil
        }
        if kind == "chat_schedule_proposal" {
            chatScheduleProposal = try? ChatScheduleProposalPresentation(from: decoder)
        } else {
            chatScheduleProposal = nil
        }
    }
}

struct HistoryProductReference: Decodable, Equatable, Sendable {
    let kind: String
    let id: String
    let title: String
    let status: String?
    let capabilities: [String]?
    let summary: String?
    let projectTitle: String?

    var resultKey: String {
        "\(kind):\(id)"
    }

    func url(taskView: String? = nil) -> URL? {
        var parts = URLComponents()
        parts.scheme = "xopc"
        parts.host = "open"
        parts.queryItems = [URLQueryItem(name: "kind", value: kind), URLQueryItem(name: "id", value: id)]
        if let taskView {
            parts.queryItems?.append(URLQueryItem(name: "view", value: taskView))
        }
        return parts.url
    }
}

struct HistoryTaskReceipt: Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let operation: String
    let canOpen: Bool

    var url: URL? {
        guard canOpen else { return nil }
        var parts = URLComponents()
        parts.scheme = "xopc"; parts.host = "open"
        parts.queryItems = [URLQueryItem(name: "kind", value: "task"), URLQueryItem(name: "id", value: id)]
        return parts.url
    }
}
