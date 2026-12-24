struct RunToolActivity: Decodable, Equatable, Sendable {
    let id: String?
    let category: String?
    let action: String?
    let status: String?
}

struct RunLiveExecutionStatus: Decodable, Equatable, Sendable {
    let seq: Int
    let phase: String
    let text: String
    let ambientText: String?
    let carouselHints: [String]?
    let ambientHints: [String]?
    let locale: String?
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
