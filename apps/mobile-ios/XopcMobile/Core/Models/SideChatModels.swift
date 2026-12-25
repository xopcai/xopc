import Foundation

enum SideChatEndedReason: String, Equatable, Sendable {
    case idle
    case waiting
    case unavailable
    case promoted
}

struct SideChatSelection: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let type: String
    var messageId: String?
    var role: String?
    var content: String?
    var text: String?
    var sourceMessageId: String?
    var path: String?
    var startLine: Int?
    var endLine: Int?
    var diff: String?
    var label: String?

    var summaryText: String {
        let raw = text ?? content ?? label ?? path ?? diff ?? ""
        return raw.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

struct SideChatContextSnapshot: Decodable, Equatable, Sendable {
    let parentConversationId: String
    let parentTranscriptId: String
    let parentMessageCount: Int
    let createdAt: String
    let selections: [SideChatSelection]
    let contentHash: String
}

struct SideChatConfig: Codable, Equatable, Sendable {
    let agentId: String
    let modelRef: String
    let thinkingLevel: String
    let serviceTier: String?
}

struct SideChatClarification: Decodable, Equatable, Sendable {
    let requestId: String
    let kind: String
    let question: String
    let expiresAt: Int?
    let interactionMode: String?
    let choiceDetails: [ClarificationChoice]?
    let recommendedChoiceId: String?
    let approval: ClarificationApproval?
    var schemaVersion: Int?
    var questions: [ClarificationQuestion]?

    func toClarificationRequest(sideChatID: String, clockOffset: TimeInterval = 0) -> ClarificationRequest {
        ClarificationRequest(
            id: requestId,
            conversationId: sideChatID,
            kind: kind,
            status: "open",
            question: question,
            choiceDetails: choiceDetails,
            interactionMode: interactionMode,
            recommendedChoiceId: recommendedChoiceId,
            approval: approval,
            version: 1,
            expiresAt: expiresAt,
            schemaVersion: schemaVersion,
            questions: questions,
            scope: "side-chat:\(sideChatID)",
            clockOffset: Int(clockOffset * 1000)
        )
    }
}

struct SideChatView: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let parentConversationId: String
    let parentTitle: String?
    var preview: String?
    let clientInstanceId: String
    var status: String
    let createdAt: String
    var lastActiveAt: String
    var lastSeenAt: String
    var expiresAt: String?
    let serverNow: String?
    var runId: String?
    var clarification: SideChatClarification?
    var messageCount: Int
    let context: SideChatContextSnapshot
    var config: SideChatConfig

    var needsAttention: Bool {
        status == "waiting-input" || status == "waiting-approval" || clarification != nil
    }

    var isRunning: Bool {
        status == "running" || (runId != nil && !(runId ?? "").isEmpty)
    }
}

struct SideChatListResponse: Decodable, Sendable {
    let ok: Bool
    let sideChats: [SideChatView]
    let limit: Int
    let serverNow: String?
}

struct SideChatViewResponse: Decodable, Sendable {
    let ok: Bool
    let sideChat: SideChatView
}

struct SideChatMessagesResponse: Decodable, Sendable {
    let ok: Bool
    let messages: [WireMessage]
}

struct SideChatInputResult: Decodable, Sendable {
    let runId: String
    let delivery: String?
}

struct SideChatInputResponse: Decodable, Sendable {
    let ok: Bool
    let payload: SideChatInputResult
}

struct SideChatPromoteResponse: Decodable, Sendable {
    let ok: Bool
    let conversationId: String
    let created: Bool
}

struct SideChatConfigPatch: Encodable, Sendable {
    var agentId: String?
    var modelRef: String?
    var thinkingLevel: String?
    var serviceTier: String?
}

struct SideChatMessageRow: Equatable, Identifiable, Sendable {
    let id: String
    let role: String
    var text: String
    var isStreaming: Bool = false
    let timestamp: Date
}

struct SideChatDraft: Equatable, Sendable {
    var text: String = ""
    var attachments: [MessageAttachment] = []
}

enum SideChatClientError: LocalizedError, Equatable, Sendable {
    case expired(reason: String?)
    case limitReached(message: String?)
    case capacityReached(message: String?)
    case notFound(message: String?)
    case conflict(message: String?)
    case api(statusCode: Int, message: String)

    var errorDescription: String? {
        switch self {
        case .expired:
            AppLocalization.resolve("临时对话已结束")
        case let .limitReached(message):
            message ?? AppLocalization.resolve("已有 100 个临时对话，请先删除一个。")
        case let .capacityReached(message):
            message ?? AppLocalization.resolve("暂时无法新建，请稍后重试。")
        case let .notFound(message):
            message ?? AppLocalization.resolve("此侧边对话已不可用。")
        case let .conflict(message):
            message ?? AppLocalization.resolve("侧边对话正忙，请稍候。")
        case let .api(_, message):
            message
        }
    }
}

enum SideChatPresentation {
    static let warningWindowSeconds: TimeInterval = 5 * 60
    static let maxReadingItems = 5
    static let maxReadingMessages = 20

    static func pillTitle(
        for item: SideChatView,
        locale: Locale,
        emptyOrdinal: Int = 1,
        maxChars: Int = 10
    ) -> String {
        let isZh = locale.language.languageCode?.identifier == "zh"
        let raw = (item.preview ?? "")
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let source = raw.isEmpty ? (item.context.selections.first?.summaryText ?? "") : raw
        if !source.isEmpty {
            if source.count <= maxChars {
                return source
            }
            return String(source.prefix(max(4, maxChars - 1))).trimmingCharacters(in: .whitespaces) + "…"
        }
        let base = isZh ? "侧边对话" : "Side chat"
        return emptyOrdinal > 1 ? "\(base) \(emptyOrdinal)" : base
    }

    static func sortedForCollar(
        _ items: [SideChatView],
        unreadIDs: Set<String>
    ) -> [SideChatView] {
        items.sorted { lhs, rhs in
            let lScore = priorityScore(lhs, unreadIDs: unreadIDs)
            let rScore = priorityScore(rhs, unreadIDs: unreadIDs)
            if lScore != rScore {
                return lScore > rScore
            }
            return lhs.lastActiveAt > rhs.lastActiveAt
        }
    }

    private static func priorityScore(_ item: SideChatView, unreadIDs: Set<String>) -> Int {
        if item.needsAttention {
            return 4
        }
        if item.isRunning {
            return 3
        }
        if unreadIDs.contains(item.id) {
            return 2
        }
        return 1
    }

    static func parseISO8601(_ value: String?) -> Date? {
        guard let value, !value.isEmpty else { return nil }
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFrac.date(from: value) {
            return date
        }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: value)
    }

    static func remainingSeconds(for item: SideChatView, now: Date, clockOffset: TimeInterval) -> TimeInterval? {
        guard !item.isRunning, let expiresDate = parseISO8601(item.expiresAt) else { return nil }
        return expiresDate.timeIntervalSince(now.addingTimeInterval(clockOffset))
    }

    static func isExpiringSoon(_ item: SideChatView, now: Date, clockOffset: TimeInterval) -> Bool {
        guard let remaining = remainingSeconds(for: item, now: now, clockOffset: clockOffset) else { return false }
        return remaining <= warningWindowSeconds
    }

    static func formattedRemaining(_ remaining: TimeInterval?, locale: Locale) -> String {
        let isZh = locale.language.languageCode?.identifier == "zh"
        guard let remaining else {
            return isZh ? "运行中（暂停空闲计时）" : "Active (idle timer paused)"
        }
        if remaining <= 0 {
            return isZh ? "即将结束" : "Ending soon"
        }
        let totalMinutes = max(1, Int(ceil(remaining / 60)))
        if totalMinutes < 60 {
            return isZh ? "约 \(totalMinutes) 分钟后结束" : "Ends in ~\(totalMinutes)m"
        }
        let hours = totalMinutes / 60
        let mins = totalMinutes % 60
        if mins == 0 {
            return isZh ? "约 \(hours) 小时后结束" : "Ends in ~\(hours)h"
        }
        return isZh ? "约 \(hours) 小时 \(mins) 分钟后结束" : "Ends in ~\(hours)h \(mins)m"
    }

    static func formatQuoteForMainChat(_ rawText: String, existingDraft: String) -> String {
        let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return existingDraft }
        let quoted = trimmed.split(separator: "\n", omittingEmptySubsequences: false)
            .map { "> \($0)" }
            .joined(separator: "\n")
        let current = existingDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        if current.isEmpty {
            return "\(quoted)\n\n"
        }
        return "\(current)\n\n\(quoted)\n\n"
    }
}
