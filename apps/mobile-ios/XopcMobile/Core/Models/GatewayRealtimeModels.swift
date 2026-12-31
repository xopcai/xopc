struct RunToolActivity: Decodable, Equatable, Sendable {
    let id: String?
    let category: String?
    let action: String?
    let status: String?
    let label: String?
    let ambientLabel: String?
    let target: String?
    let detail: String?
    let durationMs: Int?
    let isInternal: Bool?

    enum CodingKeys: String, CodingKey {
        case id, category, action, status, label, ambientLabel, target, detail, durationMs
        case isInternal = "internal"
    }

    init(
        id: String? = nil,
        category: String? = nil,
        action: String? = nil,
        status: String? = nil,
        label: String? = nil,
        ambientLabel: String? = nil,
        target: String? = nil,
        detail: String? = nil,
        durationMs: Int? = nil,
        isInternal: Bool? = nil
    ) {
        self.id = id
        self.category = category
        self.action = action
        self.status = status
        self.label = label
        self.ambientLabel = ambientLabel
        self.target = target
        self.detail = detail
        self.durationMs = durationMs
        self.isInternal = isInternal
    }
}

struct RunLiveExecutionStatus: Decodable, Equatable, Sendable {
    let seq: Int
    let phase: String
    let source: String?
    let text: String
    let ambientText: String?
    let carouselHints: [String]?
    let ambientHints: [String]?
    let locale: String?

    init(
        seq: Int,
        phase: String,
        source: String? = nil,
        text: String,
        ambientText: String? = nil,
        carouselHints: [String]? = nil,
        ambientHints: [String]? = nil,
        locale: String? = nil
    ) {
        self.seq = seq
        self.phase = phase
        self.source = source
        self.text = text
        self.ambientText = ambientText
        self.carouselHints = carouselHints
        self.ambientHints = ambientHints
        self.locale = locale
    }
}

struct RunStreamUserMessage: Equatable, Sendable {
    let clientMessageId: String?
    let text: String
    let timestampMs: Int64?
    let steered: Bool
    var attachments: [HistoryAttachment] = []
    var transcriptEntryId: String?
    var replyTo: MessageReplyTo?
}

struct RunStreamEvent: Equatable, Sendable {
    let name: String
    let sequence: Int
    let messageId: String?
    let delta: String?
    let offset: Int?
    let status: String?
    let errorMessage: String?
    let toolName: String?
    let stage: String?
    var presentation: String?
    var conversationId: String?
    var sessionUnread: SessionUnreadEvent?
    var toolCallId: String?
    var toolActivity: RunToolActivity?
    var liveStatus: RunLiveExecutionStatus?
    var textSurface: String?
    var a2uiSurfaces: [ChatA2uiSurface] = []
    var chatPreviews: [ChatPreviewSurface] = []
    var mcpAppSurfaces: [ChatMcpAppSurface] = []
    var userMessage: RunStreamUserMessage?
    var transcriptEntryId: String?
    var section: String?
    var sessionName: String?
    var browserInputForm: BrowserInputFormView?
    var browserTakeover: BrowserTakeoverView?

    var isTerminal: Bool {
        name == "run_end" || name == "error"
    }
}

struct ExecutionActivityItem: Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    var status: String
}

struct RealtimeTicket: Decodable, Sendable {
    let ticket: String
    let realtime: RealtimeCompatibility
}

struct RealtimeCompatibility: Decodable, Sendable {
    let minVersion: Int
    let maxVersion: Int
    let capabilities: [String]
}
