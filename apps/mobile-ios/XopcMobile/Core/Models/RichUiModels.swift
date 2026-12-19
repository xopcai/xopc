import Foundation
import OrderedJSON

struct ChatA2uiSubmissionReceipt: Decodable, Equatable, Sendable {
    let actionId: String
    let actionName: String
    let sourceComponentId: String
    let summaryText: String?
    let submittedAtMs: Int64
    let triggeredRunId: String?

    init(
        actionId: String,
        actionName: String,
        sourceComponentId: String,
        summaryText: String? = nil,
        submittedAtMs: Int64,
        triggeredRunId: String? = nil
    ) {
        self.actionId = actionId
        self.actionName = actionName
        self.sourceComponentId = sourceComponentId
        self.summaryText = summaryText
        self.submittedAtMs = submittedAtMs
        self.triggeredRunId = triggeredRunId
    }
}

struct ChatA2uiSurface: Decodable, Equatable, Identifiable, Sendable {
    let surfaceId: String
    var title: String?
    var preferredDisplayMode: String?
    var fallbackMarkdown: String?
    var messagesV1: [JSONValue]?
    var messagesV09: [JSONValue]?
    var revision: Int?
    var status: String?
    var closeReason: String?
    var lastSubmission: ChatA2uiSubmissionReceipt?

    init(
        surfaceId: String,
        title: String? = nil,
        preferredDisplayMode: String? = nil,
        fallbackMarkdown: String? = nil,
        messagesV1: [JSONValue]? = nil,
        messagesV09: [JSONValue]? = nil,
        revision: Int? = nil,
        status: String? = nil,
        closeReason: String? = nil,
        lastSubmission: ChatA2uiSubmissionReceipt? = nil
    ) {
        self.surfaceId = surfaceId
        self.title = title
        self.preferredDisplayMode = preferredDisplayMode
        self.fallbackMarkdown = fallbackMarkdown
        self.messagesV1 = messagesV1
        self.messagesV09 = messagesV09
        self.revision = revision
        self.status = status
        self.closeReason = closeReason
        self.lastSubmission = lastSubmission
    }

    var id: String {
        surfaceId
    }

    var canOpen: Bool {
        messagesV1?.isEmpty == false || messagesV09?.isEmpty == false || fallbackMarkdown?.isEmpty == false
    }

    var hasValidID: Bool {
        Self.isValidSurfaceID(surfaceId)
    }

    static func isValidSurfaceID(_ value: String) -> Bool {
        value != "." && value != ".."
            && value.range(of: #"^[a-zA-Z0-9._:-]{1,128}$"#, options: .regularExpression) != nil
    }

    func merging(_ incoming: Self) -> Self {
        let incomingIsNewerOrEqual = (incoming.revision ?? 0) >= (revision ?? 0)
        var result = incomingIsNewerOrEqual ? incoming : self
        result.revision = [revision, incoming.revision].compactMap(\.self).max()
        result.title = incomingIsNewerOrEqual ? (incoming.title ?? title) : (title ?? incoming.title)
        result.preferredDisplayMode = incomingIsNewerOrEqual
            ? (incoming.preferredDisplayMode ?? preferredDisplayMode)
            : (preferredDisplayMode ?? incoming.preferredDisplayMode)
        result.fallbackMarkdown = incomingIsNewerOrEqual
            ? (incoming.fallbackMarkdown ?? fallbackMarkdown)
            : (fallbackMarkdown ?? incoming.fallbackMarkdown)
        if incomingIsNewerOrEqual {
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
        } else {
            result.messagesV1 = messagesV1 ?? incoming.messagesV1
            result.messagesV09 = messagesV09 ?? incoming.messagesV09
        }
        result.status = incomingIsNewerOrEqual
            ? (incoming.status ?? status)
            : (status ?? incoming.status)
        if result.status == "active" {
            result.closeReason = nil
        } else {
            result.closeReason = incomingIsNewerOrEqual
                ? (incoming.closeReason ?? closeReason)
                : (closeReason ?? incoming.closeReason)
        }
        result.lastSubmission = incomingIsNewerOrEqual
            ? (incoming.lastSubmission ?? lastSubmission)
            : (lastSubmission ?? incoming.lastSubmission)
        return result
    }
}

struct ChatA2uiSnapshot: Decodable, Equatable, Sendable {
    let surfaceId: String
    let kind: String?
    let title: String?
    let preferredDisplayMode: String?
    let revision: Int
    let status: String
    let closeReason: String?
    let fallbackMarkdown: String?
    let lastSubmission: ChatA2uiSubmissionReceipt?
    let spec: [JSONValue]?
    let dataPatches: [JSONValue]?
    let messagesV09: [JSONValue]?
}

struct ChatA2uiSnapshotResponse: Decodable, Sendable {
    let surface: ChatA2uiSnapshot
}

struct ChatA2uiActionResponse: Decodable, Equatable, Sendable {
    let surfaceId: String
    let revision: Int
    let status: String
    let closeReason: String?
    let lastSubmission: ChatA2uiSubmissionReceipt?
}

struct ChatA2uiActionErrorPayload: Decodable, Equatable, Sendable {
    let ok: Bool?
    let code: String?
    let error: String?
}

struct ChatPreviewSurface: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let sourceHash: String
    let preferredHeight: Int

    var uniqueKey: String {
        "\(id):\(sourceHash)"
    }

    var hasValidIdentifiers: Bool {
        ChatA2uiSurface.isValidSurfaceID(id)
            && sourceHash.range(of: #"^[a-fA-F0-9]{16,128}$"#, options: .regularExpression) != nil
    }

    var clampedPreferredHeight: Int {
        min(720, max(240, preferredHeight))
    }

    private struct Reference: Decodable {
        let id: String
        let title: String?
        let revision: String?
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case previewId
        case title
        case sourceHash
        case preferredHeight
        case reference
    }

    init(id: String, title: String, sourceHash: String, preferredHeight: Int = 480) {
        self.id = id
        self.title = title
        self.sourceHash = sourceHash
        self.preferredHeight = min(720, max(240, preferredHeight))
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let ref = try container.decodeIfPresent(Reference.self, forKey: .reference)
        let resolvedID = (try container.decodeIfPresent(String.self, forKey: .id)
            ?? container.decodeIfPresent(String.self, forKey: .previewId)
            ?? ref?.id ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !resolvedID.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: container, debugDescription: "Missing chat preview id")
        }
        let resolvedHash = (try container.decodeIfPresent(String.self, forKey: .sourceHash) ?? ref?.revision ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !resolvedHash.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .sourceHash, in: container, debugDescription: "Missing chat preview sourceHash")
        }
        let rawTitle = (try container.decodeIfPresent(String.self, forKey: .title) ?? ref?.title ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let rawHeight = try container.decodeIfPresent(Int.self, forKey: .preferredHeight) ?? 480
        id = resolvedID
        title = rawTitle
        sourceHash = resolvedHash
        preferredHeight = min(720, max(240, rawHeight))
    }
}

struct ChatPreviewRevisionPayload: Decodable, Equatable, Sendable {
    let previewId: String
    let sourceHash: String
    let markup: String
    let styles: String
    let script: String
    let createdAt: Int64?

    private enum CodingKeys: String, CodingKey {
        case previewId, sourceHash, markup, styles, script, createdAt
    }

    init(
        previewId: String,
        sourceHash: String,
        markup: String,
        styles: String = "",
        script: String = "",
        createdAt: Int64? = nil
    ) {
        self.previewId = previewId
        self.sourceHash = sourceHash
        self.markup = markup
        self.styles = styles
        self.script = script
        self.createdAt = createdAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        previewId = try container.decode(String.self, forKey: .previewId)
        sourceHash = try container.decode(String.self, forKey: .sourceHash)
        markup = try container.decodeIfPresent(String.self, forKey: .markup) ?? ""
        styles = try container.decodeIfPresent(String.self, forKey: .styles) ?? ""
        script = try container.decodeIfPresent(String.self, forKey: .script) ?? ""
        createdAt = try container.decodeIfPresent(Int64.self, forKey: .createdAt)
    }
}

struct ChatPreviewRevisionResponse: Decodable, Sendable {
    let revision: ChatPreviewRevisionPayload
}

struct ChatPreviewPromotedApp: Decodable, Equatable, Sendable {
    let id: String
    let title: String?
}

struct ChatPreviewPromoteResponse: Decodable, Sendable {
    let app: ChatPreviewPromotedApp
}

struct ChatMcpAppSurface: Decodable, Equatable, Identifiable, Sendable {
    let surfaceId: String
    let serverName: String
    let toolName: String
    let resourceUri: String
    var title: String
    var preferredDisplayMode: String?
    var preferredHeight: Int
    var status: String
    var fallbackMarkdown: String

    var id: String {
        surfaceId
    }

    var hasValidIdentifiers: Bool {
        ChatA2uiSurface.isValidSurfaceID(surfaceId) && resourceUri.hasPrefix("ui://")
    }

    var clampedPreferredHeight: Int {
        min(960, max(200, preferredHeight))
    }

    private enum CodingKeys: String, CodingKey {
        case surfaceId, serverName, toolName, resourceUri, title
        case preferredDisplayMode, preferredHeight, status, fallbackMarkdown
    }

    init(
        surfaceId: String,
        serverName: String,
        toolName: String,
        resourceUri: String,
        title: String,
        preferredDisplayMode: String? = "inline",
        preferredHeight: Int = 440,
        status: String = "active",
        fallbackMarkdown: String = ""
    ) {
        self.surfaceId = surfaceId
        self.serverName = serverName
        self.toolName = toolName
        self.resourceUri = resourceUri
        self.title = title
        self.preferredDisplayMode = preferredDisplayMode
        self.preferredHeight = min(960, max(200, preferredHeight))
        self.status = status
        self.fallbackMarkdown = fallbackMarkdown
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        surfaceId = try container.decode(String.self, forKey: .surfaceId)
        serverName = try container.decodeIfPresent(String.self, forKey: .serverName) ?? ""
        toolName = try container.decodeIfPresent(String.self, forKey: .toolName) ?? ""
        resourceUri = try container.decode(String.self, forKey: .resourceUri)
        title = try container.decodeIfPresent(String.self, forKey: .title) ?? ""
        preferredDisplayMode = try container.decodeIfPresent(String.self, forKey: .preferredDisplayMode)
        let rawHeight = try container.decodeIfPresent(Int.self, forKey: .preferredHeight) ?? 440
        preferredHeight = min(960, max(200, rawHeight))
        status = try container.decodeIfPresent(String.self, forKey: .status) ?? "active"
        fallbackMarkdown = try container.decodeIfPresent(String.self, forKey: .fallbackMarkdown) ?? ""
    }

    func merging(_ incoming: Self) -> Self {
        ChatMcpAppSurface(
            surfaceId: surfaceId,
            serverName: incoming.serverName.isEmpty ? serverName : incoming.serverName,
            toolName: incoming.toolName.isEmpty ? toolName : incoming.toolName,
            resourceUri: incoming.resourceUri.isEmpty ? resourceUri : incoming.resourceUri,
            title: incoming.title.isEmpty ? title : incoming.title,
            preferredDisplayMode: incoming.preferredDisplayMode ?? preferredDisplayMode,
            preferredHeight: incoming.preferredHeight,
            status: incoming.status.isEmpty ? status : incoming.status,
            fallbackMarkdown: incoming.fallbackMarkdown.isEmpty ? fallbackMarkdown : incoming.fallbackMarkdown
        )
    }
}

struct ChatMcpAppErrorPayload: Decodable, Equatable, Sendable {
    let ok: Bool?
    let code: String?
    let error: String?
    let serverName: String?
    let toolName: String?
    let destructiveHint: Bool?
}

enum ChatA2uiFormatting {
    static func formatReceiptTime(_ timestampMs: Int64, timeZone: TimeZone = .current) -> String {
        guard timestampMs > 0 else { return "" }
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "HH:mm"
        return formatter.string(from: Date(timeIntervalSince1970: Double(timestampMs) / 1000.0))
    }

    static func statusBadgeKey(status: String, closeReason: String?) -> String? {
        if status == "submitted" {
            return "rich_ui_status_submitted"
        }
        if status == "closed" && closeReason == "superseded" {
            return "rich_ui_status_superseded"
        }
        if status == "closed" {
            return "rich_ui_status_closed"
        }
        return nil
    }

    static func shouldCollapseInline(displayMode: String?, status: String) -> Bool {
        status == "active" && (displayMode == "sidepane" || displayMode == "modal")
    }

    static func isInteractive(status: String) -> Bool {
        status == "active"
    }

    static func surfaceContentOpacity(status: String) -> Double {
        isInteractive(status: status) ? 1.0 : 0.62
    }
}

struct ChatMcpAppApprovalNotice: Equatable, Identifiable, Sendable {
    let id = UUID()
    let toolName: String
    let serverName: String
    let destructiveHint: Bool
    let errorMessage: String
}

enum ChatMcpAppRpcID: Equatable, Sendable {
    case string(String)
    case integer(Int64)
    case number(Double)

    var jsonValue: Any {
        switch self {
        case let .string(value): value
        case let .integer(value): value
        case let .number(value): value
        }
    }

    static func parse(_ raw: Any) -> Self? {
        if let string = raw as? String {
            return .string(string)
        }
        guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let doubleValue = number.doubleValue
        guard doubleValue.isFinite else { return nil }
        if floor(doubleValue) == doubleValue,
           doubleValue >= Double(Int64.min), doubleValue <= Double(Int64.max)
        {
            return .integer(number.int64Value)
        }
        return .number(doubleValue)
    }
}

struct ChatMcpAppIncomingRPC {
    let id: ChatMcpAppRpcID?
    let method: String
    let params: [String: Any]
}

enum ChatMcpAppToolCallHTTPOutcome: Equatable, Sendable {
    case success(resultJSON: Data)
    case approvalRequired(serverName: String, toolName: String, destructiveHint: Bool, message: String)
    case failure(code: String?, message: String)
}
