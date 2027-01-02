import Foundation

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
    let status: String?
    let projectTitle: String?
    let canOpen: Bool

    init(
        id: String,
        title: String,
        operation: String,
        status: String? = nil,
        projectTitle: String? = nil,
        canOpen: Bool
    ) {
        self.id = id
        self.title = title
        self.operation = operation
        self.status = status
        self.projectTitle = projectTitle
        self.canOpen = canOpen
    }

    var url: URL? {
        guard canOpen else { return nil }
        var parts = URLComponents()
        parts.scheme = "xopc"
        parts.host = "open"
        parts.queryItems = [URLQueryItem(name: "kind", value: "task"), URLQueryItem(name: "id", value: id)]
        return parts.url
    }
}
