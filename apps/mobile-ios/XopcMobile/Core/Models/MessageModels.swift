import Foundation
import OrderedJSON

struct AgentMessageReaction: Decodable, Equatable, Sendable {
    let emoji: String
    let actorName: String
}

struct WireMessage: Decodable, Sendable {
    var display: Bool?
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
    var taskReceipts: [HistoryTaskReceipt] = []
    var productResults: [HistoryProductReference] = []
    var scheduleProposals: [ChatScheduleProposalPresentation] = []
    var projectComparisons: [ChatProjectComparison] = []
    var a2uiSurfaces: [ChatA2uiSurface] = []
    var generatedMediaIds: [String] = []
    var agentReaction: AgentMessageReaction?
    var clientMessageID: String?
    var timestampMs: Int64?

    var scrollID: String {
        clientMessageID ?? id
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
    let projectComparison: ChatProjectComparison?

    enum CodingKeys: CodingKey {
        case operation, primary, presentation, projectComparison
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        operation = try values.decode(String.self, forKey: .operation)
        primary = try values.decodeIfPresent(HistoryProductReference.self, forKey: .primary)
        presentation = try values.decodeIfPresent(HistoryProductPresentation.self, forKey: .presentation)
        projectComparison = try? values.decode(ChatProjectComparison.self, forKey: .projectComparison)
    }
}

struct ChatProjectComparison: Decodable, Equatable, Identifiable, Sendable {
    let surfaceId: String
    let messages: [JSONValue]
    let messagesV1: [JSONValue]?
    var id: String {
        surfaceId
    }
}

struct ChatA2uiSurface: Decodable, Equatable, Identifiable, Sendable {
    let surfaceId: String
    var fallbackMarkdown: String?
    var messagesV1: [JSONValue]?
    var messagesV09: [JSONValue]?
    var revision: Int?
    var status: String?

    var id: String {
        surfaceId
    }

    var canOpen: Bool {
        messagesV1?.isEmpty == false || messagesV09?.isEmpty == false || fallbackMarkdown?.isEmpty == false
    }

    var hasValidID: Bool {
        surfaceId.range(of: #"^[a-zA-Z0-9._:-]{1,128}$"#, options: .regularExpression) != nil
    }

    func merging(_ incoming: Self) -> Self {
        var result = (incoming.revision ?? 0) >= (revision ?? 0) ? incoming : self
        result.fallbackMarkdown = incoming.fallbackMarkdown ?? fallbackMarkdown
        if incoming.messagesV1 == nil || (incoming.revision == nil && messagesV1 != nil) {
            result.messagesV1 = messagesV1
        } else {
            result.messagesV1 = incoming.messagesV1
        }
        if incoming.messagesV09 == nil || (incoming.revision == nil && messagesV09 != nil) {
            result.messagesV09 = messagesV09
        } else {
            result.messagesV09 = incoming.messagesV09
        }
        result.status = result.status ?? status ?? incoming.status
        return result
    }
}

struct HistoryProductPresentation: Decodable, Sendable {
    let kind: String
    let query: String?
    let items: [HistoryProductReference]?
    let chatScheduleProposal: ChatScheduleProposalPresentation?
    let a2uiSurface: ChatA2uiSurface?

    private enum CodingKeys: String, CodingKey {
        case kind
        case query
        case items
    }

    init(
        kind: String,
        query: String? = nil,
        items: [HistoryProductReference]? = nil,
        chatScheduleProposal: ChatScheduleProposalPresentation? = nil
    ) {
        self.kind = kind
        self.query = query
        self.items = items
        self.chatScheduleProposal = chatScheduleProposal
        a2uiSurface = nil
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
