import Foundation

struct PersonalAgentRecord: Decodable, Equatable, Sendable {
    let agentId: String
    let conversationId: String
    let state: String
    let displayName: String
    let appearance: String
    let revision: Int?
    let userCallName: String?
    var voiceCallPreferences: PersonalVoiceCallPreferences?
    let voicePreference: PersonalVoicePreference?
    let errorMessage: String?

    var isReady: Bool {
        state == "ready"
    }
}

struct PersonalVoiceCallPreferences: Codable, Equatable, Sendable {
    let openingGreetingEnabled: Bool
    let enginePreference: PersonalCallMode?
}

enum PersonalCallMode: String, Codable, CaseIterable, Identifiable, Sendable {
    case auto, natural, assistant

    var id: Self {
        self
    }
}

private struct PersonalVoiceCallPatch: Encodable {
    let openingGreetingEnabled: Bool?
    let enginePreference: PersonalCallMode?
}

struct PersonalVoicePreference: Codable, Equatable, Sendable {
    let provider: String
    let model: String
    let voice: String
}

private struct PersonalProfileUpdate: Encodable {
    let revision: Int
    let displayName: String
    let appearance: String
    let voicePreference: PersonalVoicePreference?

    let voiceCallPreferences: PersonalVoiceCallPatch?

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

struct PersonalVoiceOption: Decodable, Identifiable, Sendable {
    let id: String
    let name: String
    let displayNames: [String: String]?
}

struct PersonalVoiceSelection: Sendable {
    let provider: String
    let model: String
    let voices: [PersonalVoiceOption]
}

private struct PersonalVoiceOptions: Decodable, Sendable {
    let voices: [PersonalVoiceOption]
}

struct PersonalUnreadSnapshot: Decodable, Hashable, Sendable {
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

    var asPersonalUnreadSnapshot: PersonalUnreadSnapshot {
        PersonalUnreadSnapshot(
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
    var ada: ConversationUnreadItem?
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

private struct PersonalReadRequest: Encodable {
    let transcriptId: String
    let lastSeq: Int
}

private struct ReadAllConversationsRequest: Encodable {
    let scope: String
}

extension GatewayClient {
    func fetchPersonalUnread() async throws -> PersonalUnreadSnapshot? {
        let response: GatewayEnvelope<PersonalUnreadSnapshot> = try await request(path: "/api/personal-agent/unread")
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

    func markPersonalRead(transcriptID: String, lastSeq: Int) async throws -> PersonalUnreadSnapshot? {
        let body = try JSONEncoder().encode(PersonalReadRequest(transcriptId: transcriptID, lastSeq: lastSeq))
        let response: GatewayEnvelope<PersonalUnreadSnapshot> = try await request(
            path: "/api/personal-agent/read", method: "POST", body: body
        )
        guard response.isSuccessful else { throw GatewayClientError.server(response.error?.message ?? "无法标记已读") }
        return response.payload
    }

    func markConversationRead(conversationID: String, transcriptID: String, lastSeq: Int) async throws -> PersonalUnreadSnapshot? {
        let body = try JSONEncoder().encode(PersonalReadRequest(transcriptId: transcriptID, lastSeq: lastSeq))
        let encoded = conversationID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? conversationID
        let response: GatewayEnvelope<PersonalUnreadSnapshot> = try await request(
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

    func fetchPersonalAgent() async throws -> PersonalAgentRecord? {
        let response: GatewayEnvelope<PersonalAgentRecord> = try await request(path: "/api/personal-agent")
        guard response.isSuccessful else {
            throw GatewayClientError.server(response.error?.message ?? "无法读取我的助手")
        }
        return response.payload
    }

    func createPersonalAgent() async throws -> PersonalAgentRecord {
        let response: GatewayEnvelope<PersonalAgentRecord> = try await request(
            path: "/api/personal-agent", method: "POST", body: Data("{}".utf8)
        )
        guard response.isSuccessful, let record = response.payload, record.isReady else {
            throw GatewayClientError.server(
                response.error?.message ?? response.payload?.errorMessage ?? "无法创建我的助手"
            )
        }
        return record
    }

    func updatePersonalAgentProfile(
        record: PersonalAgentRecord,
        displayName: String,
        appearance: String,
        voicePreference: PersonalVoicePreference?,
        openingGreetingEnabled: Bool? = nil,
        callMode: PersonalCallMode? = nil
    ) async throws -> PersonalAgentRecord {
        guard let revision = record.revision else { throw GatewayClientError.invalidResponse }
        let greeting = openingGreetingEnabled.flatMap { value in
            record.voiceCallPreferences.map { $0.openingGreetingEnabled != value } == true ? value : nil
        }
        let engine = callMode == (record.voiceCallPreferences?.enginePreference ?? .auto) ? nil : callMode
        let body = try JSONEncoder().encode(PersonalProfileUpdate(
            revision: revision,
            displayName: displayName,
            appearance: appearance,
            voicePreference: voicePreference,
            voiceCallPreferences: greeting != nil || engine != nil
                ? PersonalVoiceCallPatch(openingGreetingEnabled: greeting, enginePreference: engine) : nil
        ))
        let response: GatewayEnvelope<PersonalAgentRecord> = try await request(
            path: "/api/personal-agent/profile", method: "PATCH", body: body
        )
        guard response.isSuccessful, let updated = response.payload else {
            throw GatewayClientError.server(response.error?.message ?? "无法保存助手设置")
        }
        return updated
    }

    func personalVoiceOptions() async throws -> PersonalVoiceSelection? {
        let status: PersonalVoiceStatusEnvelope = try await request(path: "/api/voice/realtime/status")
        guard let route = status.payload.tts else { return nil }
        let response: GatewayEnvelope<PersonalVoiceOptions> = try await request(
            path: "/api/voice/tts-voices",
            queryItems: [URLQueryItem(name: "provider", value: route.provider),
                         URLQueryItem(name: "model", value: route.model),
                         URLQueryItem(name: "purpose", value: "realtime")]
        )
        guard response.isSuccessful else {
            throw GatewayClientError.server(response.error?.message ?? "无法获取声音列表")
        }
        return PersonalVoiceSelection(
            provider: route.provider,
            model: route.model,
            voices: response.payload?.voices ?? []
        )
    }
}

private struct PersonalVoiceStatusEnvelope: Decodable, Sendable {
    let payload: PersonalVoiceStatus
}

private struct PersonalVoiceStatus: Decodable, Sendable {
    let tts: Route?
    struct Route: Decodable, Sendable {
        let provider: String
        let model: String
    }
}

struct PersonalProactivitySettings: Codable, Equatable, Sendable {
    let revision: Int
    var mode: String
    var timezone: String
    var quietStart: Int
    var quietEnd: Int
    let dailyMessages: Int
    let dailyModelCalls: Int
}

extension GatewayClient {
    func fetchPersonalProactivity() async throws -> PersonalProactivitySettings {
        let response: GatewayEnvelope<PersonalProactivitySettings> = try await request(path: "/api/personal-agent/proactivity")
        guard response.isSuccessful, let settings = response.payload else {
            throw GatewayClientError.server(response.error?.message ?? "无法读取主动联系设置")
        }
        return settings
    }

    func updatePersonalProactivity(_ settings: PersonalProactivitySettings) async throws -> PersonalProactivitySettings {
        let response: GatewayEnvelope<PersonalProactivitySettings> = try await request(
            path: "/api/personal-agent/proactivity", method: "PATCH", body: JSONEncoder().encode(settings)
        )
        guard response.isSuccessful, let settings = response.payload else {
            throw GatewayClientError.server(response.error?.message ?? "无法保存主动联系设置")
        }
        return settings
    }

    func uploadPersonalAvatar(data: Data) async throws {
        guard !data.isEmpty, data.count <= 512 * 1024 else { throw GatewayClientError.invalidResponse }
        let body = try JSONSerialization.data(withJSONObject: ["base64": data.base64EncodedString(), "mimeType": "image/jpeg"])
        let response: GatewayEnvelope<[String: String]> = try await request(path: "/api/personal-agent/avatar", method: "PUT", body: body)
        guard response.isSuccessful else { throw GatewayClientError.server(response.error?.message ?? "无法上传头像") }
    }
}
