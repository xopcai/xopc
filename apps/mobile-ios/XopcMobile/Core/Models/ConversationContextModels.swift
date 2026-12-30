struct ConversationContextResponse: Decodable, Sendable {
    let summary: ConversationContextSummary
}

struct ConversationContextSummary: Decodable, Equatable, Sendable {
    let conversationId: String
    let work: ContextWork
    let sources: [ContextSource]
    let sourcesHasMore: Bool
    let environment: ChatEnvironment?
    let unavailableSections: [String]
}

struct ContextWork: Decodable, Equatable, Sendable {
    let project: ContextWorkItem?
    let task: ContextWorkItem?
    let delegatedTasks: [ContextDelegatedTask]?
    let delegatedTaskCount: Int?
}

struct ContextWorkItem: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let status: String?
}

struct ContextSource: Decodable, Equatable, Identifiable, Sendable {
    let kind: String?
    let id: String
    let title: String?
    let unavailable: Bool?
    let fileKind: String?
    let origins: [ContextSourceOrigin]?
}

struct ContextSourceOrigin: Decodable, Equatable, Sendable {
    let kind: String
}

struct ContextDelegatedTask: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let title: String
    let status: String
    let runStatus: String?
}

struct ChatEnvironment: Decodable, Equatable, Sendable {
    let kind: String
    let rootPath: String
    let available: Bool
    let branch: String?
    let headSha: String?
}

struct SessionHandoffFromMeta: Codable, Equatable, Sendable {
    let conversationId: String
    let agentId: String
    let agentName: String?
    let name: String?
    let contextPreview: String?
    let createdAt: String?
    let selectedCount: Int?
    let omittedCount: Int?
}

struct SessionHandoffLinkMeta: Codable, Equatable, Sendable {
    let conversationId: String
    let targetAgentId: String
    let targetAgentName: String?
    let createdAt: String?
}

struct ConversationCustomData: Decodable, Equatable, Sendable {
    let handoffFrom: SessionHandoffFromMeta?
    let handoffs: [SessionHandoffLinkMeta]?
}

struct SessionHandoffResponse: Decodable, Sendable {
    let ok: Bool
    let conversationId: String
    let sourceConversationId: String
    let sourceAgentId: String
    let targetAgentId: String
    let selectedCount: Int
    let omittedCount: Int
    let session: ConversationDetail?
}
