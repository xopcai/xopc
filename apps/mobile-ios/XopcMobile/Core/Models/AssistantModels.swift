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
    let errorMessage: String?
    var transcriptId: String?
    var messageReactionsEnabled: Bool?
    var messageReactionsAvailable: Bool?

    init(agentId: String, conversationId: String, state: String, displayName: String, appearance: String,
         revision: Int?, userCallName: String?, voiceCallPreferences: AssistantVoiceCallPreferences?,
         errorMessage: String?, transcriptId: String? = nil, messageReactionsEnabled: Bool? = nil,
         messageReactionsAvailable: Bool? = nil)
    {
        self.agentId = agentId; self.conversationId = conversationId; self.state = state
        self.displayName = displayName; self.appearance = appearance; self.revision = revision
        self.userCallName = userCallName; self.voiceCallPreferences = voiceCallPreferences
        self.errorMessage = errorMessage; self.transcriptId = transcriptId
        self.messageReactionsEnabled = messageReactionsEnabled; self.messageReactionsAvailable = messageReactionsAvailable
    }

    var isReady: Bool {
        state == "ready"
    }
}

struct AssistantVoiceCallPreferences: Codable, Equatable, Sendable {
    static let higgsRealtimeRef = "boson/higgs-realtime"
    static let higgsVoices = ["default", "chloe", "oliver"]

    let naturalModel: String?
    let higgsVoice: String?

    enum CodingKeys: String, CodingKey {
        case naturalModel
        case higgsVoice
    }

    init(naturalModel: String? = nil, higgsVoice: String? = nil) {
        self.naturalModel = naturalModel
        self.higgsVoice = higgsVoice
    }
}

struct AssistantVoiceCallPatch: Encodable, Equatable, Sendable {
    enum Value<T: Encodable & Equatable & Sendable>: Equatable, Sendable {
        case set(T)
        case clear
    }

    var naturalModel: Value<String>?
    var higgsVoice: Value<String>?

    var isEmpty: Bool {
        naturalModel == nil && higgsVoice == nil
    }

    enum CodingKeys: String, CodingKey {
        case naturalModel
        case higgsVoice
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch naturalModel {
        case let .set(value):
            try container.encode(value, forKey: .naturalModel)
        case .clear:
            try container.encodeNil(forKey: .naturalModel)
        case nil:
            break
        }
        switch higgsVoice {
        case let .set(value):
            try container.encode(value, forKey: .higgsVoice)
        case .clear:
            try container.encodeNil(forKey: .higgsVoice)
        case nil:
            break
        }
    }
}

struct AssistantProfileUpdate: Encodable, Equatable, Sendable {
    let revision: Int
    let displayName: String
    let appearance: String
    let voiceCallPreferences: AssistantVoiceCallPatch?
    let messageReactionsEnabled: Bool?

    init(
        revision: Int,
        displayName: String,
        appearance: String,
        voiceCallPreferences: AssistantVoiceCallPatch?,
        messageReactionsEnabled: Bool? = nil
    ) {
        self.revision = revision
        self.displayName = displayName
        self.appearance = appearance
        self.voiceCallPreferences = voiceCallPreferences
        self.messageReactionsEnabled = messageReactionsEnabled
    }

    enum CodingKeys: String, CodingKey {
        case revision, displayName, appearance, voiceCallPreferences, messageReactionsEnabled
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(revision, forKey: .revision)
        try container.encode(displayName, forKey: .displayName)
        try container.encode(appearance, forKey: .appearance)
        if let voiceCallPreferences, !voiceCallPreferences.isEmpty {
            try container.encode(voiceCallPreferences, forKey: .voiceCallPreferences)
        }
        if let messageReactionsEnabled {
            try container.encode(messageReactionsEnabled, forKey: .messageReactionsEnabled)
        }
    }
}

struct BosonNaturalModelOption: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let tools: Bool?
}

struct BosonVoiceSettings: Decodable, Equatable, Sendable {
    let credentialSource: String?
    let defaultForNatural: Bool
    let voice: String
    let legacyModel: String?
    let legacyModelLabel: String?
    let naturalModels: [BosonNaturalModelOption]?

    var resolvedNaturalModels: [BosonNaturalModelOption] {
        if let naturalModels {
            return naturalModels
        }
        if let legacyModel, !legacyModel.isEmpty {
            return [BosonNaturalModelOption(id: legacyModel, name: legacyModelLabel ?? legacyModel, tools: nil)]
        }
        return []
    }

    var defaultModelID: String? {
        defaultForNatural ? AssistantVoiceCallPreferences.higgsRealtimeRef : legacyModel
    }

    /// Deduplicated model options for the Call Model picker, including Higgs Realtime at most once.
    func pickerNaturalModels(selectedModelID: String?) -> [BosonNaturalModelOption] {
        var seen = Set<String>()
        var options: [BosonNaturalModelOption] = []
        for model in resolvedNaturalModels where seen.insert(model.id).inserted {
            options.append(model)
        }
        let higgsRef = AssistantVoiceCallPreferences.higgsRealtimeRef
        let includeHiggs = credentialSource != nil || selectedModelID == higgsRef
        if includeHiggs, !seen.contains(higgsRef) {
            options.append(BosonNaturalModelOption(id: higgsRef, name: "Higgs Realtime", tools: nil))
        }
        return options
    }
}

struct AssistantProfileDraft: Equatable, Sendable {
    var displayName: String
    var appearance: String
    var naturalModel: String?
    var higgsVoice: String?
    var messageReactionsEnabled: Bool?

    init(record: AssistantRecord) {
        displayName = record.displayName
        appearance = record.appearance
        naturalModel = record.voiceCallPreferences?.naturalModel
        higgsVoice = record.voiceCallPreferences?.higgsVoice
        messageReactionsEnabled = record.messageReactionsEnabled
    }

    init(
        displayName: String,
        appearance: String,
        naturalModel: String?,
        higgsVoice: String?,
        messageReactionsEnabled: Bool? = nil
    ) {
        self.displayName = displayName
        self.appearance = appearance
        self.naturalModel = naturalModel
        self.higgsVoice = higgsVoice
        self.messageReactionsEnabled = messageReactionsEnabled
    }

    func hasChanges(from base: AssistantRecord) -> Bool {
        displayName != base.displayName
            || appearance != base.appearance
            || naturalModel != base.voiceCallPreferences?.naturalModel
            || higgsVoice != base.voiceCallPreferences?.higgsVoice
            || (messageReactionsEnabled != nil && messageReactionsEnabled != base.messageReactionsEnabled)
    }

    func voiceCallPatch(from base: AssistantRecord) -> AssistantVoiceCallPatch? {
        var patch = AssistantVoiceCallPatch()
        if naturalModel != base.voiceCallPreferences?.naturalModel {
            patch.naturalModel = naturalModel.map { .set($0) } ?? .clear
        }
        if higgsVoice != base.voiceCallPreferences?.higgsVoice {
            patch.higgsVoice = higgsVoice.map { .set($0) } ?? .clear
        }
        return patch.isEmpty ? nil : patch
    }

    func rebased(from base: AssistantRecord, onto latest: AssistantRecord) -> AssistantProfileDraft {
        AssistantProfileDraft(
            displayName: displayName != base.displayName ? displayName : latest.displayName,
            appearance: appearance != base.appearance ? appearance : latest.appearance,
            naturalModel: naturalModel != base.voiceCallPreferences?.naturalModel
                ? naturalModel
                : latest.voiceCallPreferences?.naturalModel,
            higgsVoice: higgsVoice != base.voiceCallPreferences?.higgsVoice
                ? higgsVoice
                : latest.voiceCallPreferences?.higgsVoice,
            messageReactionsEnabled: messageReactionsEnabled != base.messageReactionsEnabled
                ? messageReactionsEnabled
                : latest.messageReactionsEnabled
        )
    }
}

struct AssistantProfileSaveResult: Equatable, Sendable {
    let record: AssistantRecord
    let draft: AssistantProfileDraft
}

@MainActor
enum AssistantProfileSaver {
    static func isRevisionConflict(_ error: Error) -> Bool {
        if case .http(statusCode: 409, message: _) = error as? GatewayClientError {
            return true
        }
        return false
    }

    static func save(
        base: AssistantRecord,
        draft: AssistantProfileDraft,
        fetchLatest: () async throws -> AssistantRecord?,
        onRebased: ((AssistantRecord, AssistantProfileDraft) -> Void)? = nil,
        update: (AssistantRecord, AssistantProfileDraft, AssistantVoiceCallPatch?) async throws -> AssistantRecord
    ) async throws -> AssistantProfileSaveResult {
        do {
            let updated = try await update(base, draft, draft.voiceCallPatch(from: base))
            return AssistantProfileSaveResult(record: updated, draft: AssistantProfileDraft(record: updated))
        } catch {
            guard isRevisionConflict(error), let latest = try await fetchLatest() else {
                throw error
            }
            let rebased = draft.rebased(from: base, onto: latest)
            onRebased?(latest, rebased)
            guard rebased.hasChanges(from: latest) else {
                return AssistantProfileSaveResult(record: latest, draft: rebased)
            }
            let updated = try await update(latest, rebased, rebased.voiceCallPatch(from: latest))
            return AssistantProfileSaveResult(record: updated, draft: AssistantProfileDraft(record: updated))
        }
    }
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
        voiceCallPreferences: AssistantVoiceCallPatch? = nil,
        messageReactionsEnabled: Bool? = nil
    ) async throws -> AssistantRecord {
        guard let revision = record.revision else { throw GatewayClientError.invalidResponse }
        let patch = voiceCallPreferences?.isEmpty == false ? voiceCallPreferences : nil
        let body = try JSONEncoder().encode(AssistantProfileUpdate(
            revision: revision,
            displayName: displayName,
            appearance: appearance,
            voiceCallPreferences: patch,
            messageReactionsEnabled: messageReactionsEnabled
        ))
        let response: GatewayEnvelope<AssistantRecord> = try await request(
            path: "/api/assistant/profile", method: "PATCH", body: body
        )
        guard response.isSuccessful, let updated = response.payload else {
            throw GatewayClientError.server(response.error?.message ?? "无法保存助手设置")
        }
        return updated
    }

    func resetAssistantConversation(expectedTranscriptId: String? = nil) async throws -> AssistantRecord? {
        struct ResetRequest: Encodable {
            let expectedTranscriptId: String?
        }
        struct ResetPayload: Decodable {
            let profile: AssistantRecord?
        }
        let body = try JSONEncoder().encode(ResetRequest(expectedTranscriptId: expectedTranscriptId))
        let response: GatewayEnvelope<ResetPayload> = try await request(
            path: "/api/assistant/conversation/reset", method: "POST", body: body
        )
        guard response.isSuccessful else {
            throw GatewayClientError.server(response.error?.message ?? "无法开启新对话")
        }
        return response.payload?.profile
    }

    func fetchBosonVoiceSettings() async throws -> BosonVoiceSettings {
        let response: GatewayEnvelope<BosonVoiceSettings> = try await request(path: "/api/voice/boson")
        guard response.isSuccessful, let payload = response.payload else {
            throw GatewayClientError.server(response.error?.message ?? "无法读取语音通话设置")
        }
        return payload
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
