import Foundation

struct AssistantRecord: Decodable, Equatable, Sendable {
    let agentId: String
    let conversationId: String
    let state: String
    let displayName: String
    let appearance: String
    let revision: Int?
    let userCallName: String?
    var voiceCallPreferences: AssistantVoiceCallPreferences?
    let voicePreference: AssistantVoicePreference?
    let errorMessage: String?

    var isReady: Bool {
        state == "ready"
    }
}

struct AssistantVoiceCallPreferences: Codable, Equatable, Sendable {
    let openingGreetingEnabled: Bool
    let enginePreference: AssistantCallMode?

    enum CodingKeys: String, CodingKey {
        case openingGreetingEnabled
        case enginePreference
    }

    init(openingGreetingEnabled: Bool = true, enginePreference: AssistantCallMode? = nil) {
        self.openingGreetingEnabled = openingGreetingEnabled
        self.enginePreference = enginePreference
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        openingGreetingEnabled = try container.decodeIfPresent(Bool.self, forKey: .openingGreetingEnabled) ?? true
        enginePreference = try container.decodeIfPresent(String.self, forKey: .enginePreference)
            .flatMap(AssistantCallMode.init(rawValue:))
    }
}

enum AssistantCallMode: String, Codable, CaseIterable, Identifiable, Sendable {
    case auto, natural, assistant

    var id: Self {
        self
    }
}

private struct AssistantVoiceCallPatch: Encodable {
    let openingGreetingEnabled: Bool?
    let enginePreference: AssistantCallMode?
}

struct AssistantVoicePreference: Codable, Equatable, Sendable {
    let provider: String
    let model: String
    let voice: String
}

private struct AssistantProfileUpdate: Encodable {
    let revision: Int
    let displayName: String
    let appearance: String
    let voicePreference: AssistantVoicePreference?

    let voiceCallPreferences: AssistantVoiceCallPatch?

    enum CodingKeys: String, CodingKey {
        case revision, displayName, appearance, voicePreference, voiceCallPreferences
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(voiceCallPreferences, forKey: .voiceCallPreferences)
        try container.encode(revision, forKey: .revision)
        try container.encode(displayName, forKey: .displayName)
        try container.encode(appearance, forKey: .appearance)
        if let voicePreference {
            try container.encode(voicePreference, forKey: .voicePreference)
        } else {
            try container.encodeNil(forKey: .voicePreference)
        }
    }
}

struct AssistantVoiceOption: Decodable, Identifiable, Sendable {
    let id: String
    let name: String
    let displayNames: [String: String]?
}

struct AssistantVoiceSelection: Sendable {
    let provider: String
    let model: String
    let voices: [AssistantVoiceOption]
}

private struct AssistantVoiceOptions: Decodable, Sendable {
    let voices: [AssistantVoiceOption]
}

struct AssistantUnreadSnapshot: Decodable, Hashable, Sendable {
    let conversationId: String
    let transcriptId: String
    let lastSeq: Int
    let unreadCount: Int
}

struct ConversationUnreadItem: Decodable, Hashable, Sendable {
    let conversationId: String
    let transcriptId: String
    let lastSeq: Int
    var unreadCount: Int
    var hasActiveRun: Bool

    var asAssistantUnreadSnapshot: AssistantUnreadSnapshot {
        AssistantUnreadSnapshot(
            conversationId: conversationId,
            transcriptId: transcriptId,
            lastSeq: lastSeq,
            unreadCount: unreadCount
        )
    }
}

struct ConversationUnreadBucket: Decodable, Hashable, Sendable {
    var totalUnreadCount: Int
    var unreadConversationCount: Int
    var activeRunCount: Int
    var byConversation: [ConversationUnreadItem]
}

struct ConversationUnreadSummary: Decodable, Hashable, Sendable {
    var assistant: ConversationUnreadItem?
    var conversations: ConversationUnreadBucket
}

struct ConversationUnreadPreview: Decodable, Hashable, Sendable {
    let title: String
    let text: String
}

struct SessionUnreadEvent: Equatable, Sendable {
    let conversationId: String
    let domain: String
    let transcriptId: String
    let lastSeq: Int
    let unreadCount: Int
    let totalDomainUnread: Int
    let unreadConversationCount: Int
    let preview: ConversationUnreadPreview?
    let reason: String
}

private struct AssistantReadRequest: Encodable {
    let transcriptId: String
    let lastSeq: Int
}

private struct ReadAllConversationsRequest: Encodable {
    let scope: String
}

extension GatewayClient {
    func fetchAssistantUnread() async throws -> AssistantUnreadSnapshot? {
        let response: GatewayEnvelope<AssistantUnreadSnapshot> = try await request(path: "/api/assistant/unread")
        guard response.isSuccessful else { throw GatewayClientError.server(response.error?.message ?? "无法读取未读消息") }
        return response.payload
    }

    func fetchUnreadSummary() async throws -> ConversationUnreadSummary {
        let response: GatewayEnvelope<ConversationUnreadSummary> = try await request(path: "/api/sessions/unread-summary")
        guard response.isSuccessful, let payload = response.payload else {
            throw GatewayClientError.server(response.error?.message ?? "无法读取未读消息")
        }
        return payload
    }

    func markAssistantRead(transcriptID: String, lastSeq: Int) async throws -> AssistantUnreadSnapshot? {
        let body = try JSONEncoder().encode(AssistantReadRequest(transcriptId: transcriptID, lastSeq: lastSeq))
        let response: GatewayEnvelope<AssistantUnreadSnapshot> = try await request(
            path: "/api/assistant/read", method: "POST", body: body
        )
        guard response.isSuccessful else { throw GatewayClientError.server(response.error?.message ?? "无法标记已读") }
        return response.payload
    }

    func markConversationRead(conversationID: String, transcriptID: String, lastSeq: Int) async throws -> AssistantUnreadSnapshot? {
        let body = try JSONEncoder().encode(AssistantReadRequest(transcriptId: transcriptID, lastSeq: lastSeq))
        let encoded = conversationID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? conversationID
        let response: GatewayEnvelope<AssistantUnreadSnapshot> = try await request(
            path: "/api/sessions/\(encoded)/read", method: "POST", body: body
        )
        guard response.isSuccessful else { throw GatewayClientError.server(response.error?.message ?? "无法标记已读") }
        return response.payload
    }

    func markAllOrdinaryConversationsRead() async throws -> ConversationUnreadSummary {
        let body = try JSONEncoder().encode(ReadAllConversationsRequest(scope: "conversations"))
        let response: GatewayEnvelope<ConversationUnreadSummary> = try await request(
            path: "/api/sessions/read-all", method: "POST", body: body
        )
        guard response.isSuccessful, let payload = response.payload else {
            throw GatewayClientError.server(response.error?.message ?? "无法全部标为已读")
        }
        return payload
    }

    func fetchAssistant() async throws -> AssistantRecord? {
        let response: GatewayEnvelope<AssistantRecord> = try await request(path: "/api/assistant")
        guard response.isSuccessful else {
            throw GatewayClientError.server(response.error?.message ?? "无法读取我的助手")
        }
        return response.payload
    }

    func createAssistant() async throws -> AssistantRecord {
        let response: GatewayEnvelope<AssistantRecord> = try await request(
            path: "/api/assistant", method: "POST", body: Data("{}".utf8)
        )
        guard response.isSuccessful, let record = response.payload, record.isReady else {
            throw GatewayClientError.server(
                response.error?.message ?? response.payload?.errorMessage ?? "无法创建我的助手"
            )
        }
        return record
    }

    func updateAssistantProfile(
        record: AssistantRecord,
        displayName: String,
        appearance: String,
        voicePreference: AssistantVoicePreference?,
        openingGreetingEnabled: Bool? = nil,
        callMode: AssistantCallMode? = nil
    ) async throws -> AssistantRecord {
        guard let revision = record.revision else { throw GatewayClientError.invalidResponse }
        let greeting = openingGreetingEnabled.flatMap { value in
            record.voiceCallPreferences.map { $0.openingGreetingEnabled != value } == true ? value : nil
        }
        let engine = callMode == (record.voiceCallPreferences?.enginePreference ?? .auto) ? nil : callMode
        let body = try JSONEncoder().encode(AssistantProfileUpdate(
            revision: revision,
            displayName: displayName,
            appearance: appearance,
            voicePreference: voicePreference,
            voiceCallPreferences: greeting != nil || engine != nil
                ? AssistantVoiceCallPatch(openingGreetingEnabled: greeting, enginePreference: engine) : nil
        ))
        let response: GatewayEnvelope<AssistantRecord> = try await request(
            path: "/api/assistant/profile", method: "PATCH", body: body
        )
        guard response.isSuccessful, let updated = response.payload else {
            throw GatewayClientError.server(response.error?.message ?? "无法保存助手设置")
        }
        return updated
    }

    func assistantVoiceOptions() async throws -> AssistantVoiceSelection? {
        let status: AssistantVoiceStatusEnvelope = try await request(path: "/api/voice/realtime/status")
        guard let route = status.payload.tts else { return nil }
        let response: GatewayEnvelope<AssistantVoiceOptions> = try await request(
            path: "/api/voice/tts-voices",
            queryItems: [URLQueryItem(name: "provider", value: route.provider),
                         URLQueryItem(name: "model", value: route.model),
                         URLQueryItem(name: "purpose", value: "realtime")]
        )
        guard response.isSuccessful else {
            throw GatewayClientError.server(response.error?.message ?? "无法获取声音列表")
        }
        return AssistantVoiceSelection(
            provider: route.provider,
            model: route.model,
            voices: response.payload?.voices ?? []
        )
    }
}

private struct AssistantVoiceStatusEnvelope: Decodable, Sendable {
    let payload: AssistantVoiceStatus
}

private struct AssistantVoiceStatus: Decodable, Sendable {
    let tts: Route?
    struct Route: Decodable, Sendable {
        let provider: String
        let model: String
    }
}

struct ProactivitySettings: Codable, Equatable, Sendable {
    let revision: Int
    var mode: String
    var timezone: String
    var quietStart: Int
    var quietEnd: Int
    let dailyMessages: Int
    let dailyModelCalls: Int
}

extension GatewayClient {
    func fetchProactivitySettings() async throws -> ProactivitySettings {
        let response: GatewayEnvelope<ProactivitySettings> = try await request(path: "/api/proactivity/settings")
        guard response.isSuccessful, let settings = response.payload else {
            throw GatewayClientError.server(response.error?.message ?? "无法读取主动联系设置")
        }
        return settings
    }

    func updateProactivitySettings(_ settings: ProactivitySettings) async throws -> ProactivitySettings {
        let response: GatewayEnvelope<ProactivitySettings> = try await request(
            path: "/api/proactivity/settings", method: "PATCH", body: JSONEncoder().encode(settings)
        )
        guard response.isSuccessful, let settings = response.payload else {
            throw GatewayClientError.server(response.error?.message ?? "无法保存主动联系设置")
        }
        return settings
    }

    func uploadAssistantAvatar(data: Data) async throws {
        guard !data.isEmpty, data.count <= 512 * 1024 else { throw GatewayClientError.invalidResponse }
        let body = try JSONSerialization.data(withJSONObject: ["base64": data.base64EncodedString(), "mimeType": "image/jpeg"])
        let response: GatewayEnvelope<[String: String]> = try await request(path: "/api/assistant/avatar", method: "PUT", body: body)
        guard response.isSuccessful else { throw GatewayClientError.server(response.error?.message ?? "无法上传头像") }
    }
}
