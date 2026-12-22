import Foundation

enum ChatProjectScope: Codable, Equatable, Sendable {
    case none
    case project(String)

    private enum CodingKeys: String, CodingKey {
        case kind
        case projectId
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        if kind == "project",
           let raw = try container.decodeIfPresent(String.self, forKey: .projectId),
           let projectID = NewSessionPreferences.normalized(raw)
        {
            self = .project(projectID)
        } else {
            self = .none
        }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .none:
            try container.encode("none", forKey: .kind)
        case let .project(projectID):
            try container.encode("project", forKey: .kind)
            try container.encode(projectID, forKey: .projectId)
        }
    }

    var projectID: String? {
        if case let .project(projectID) = self {
            return projectID
        }
        return nil
    }
}

enum NewSessionProjectIntent: Equatable, Sendable {
    case project(String)
    case none
    case inheritCurrent
    case rememberLast
}

struct AgentModelPreference: Codable, Equatable, Sendable {
    let modelRef: String
    let thinkingLevel: String?
    let thinkingByModel: [String: String]?

    func thinkingLevel(for modelID: String) -> String? {
        if let remembered = thinkingByModel?[modelID],
           let normalized = NewSessionPreferences.normalized(remembered)
        {
            return normalized
        }
        if modelRef == modelID {
            return NewSessionPreferences.normalized(thinkingLevel)
        }
        return nil
    }
}

enum LastChatTab: String, Codable, Equatable, Sendable {
    case conversations
    case ada
}

struct LastConversationReference: Codable, Equatable, Sendable {
    let id: String
    let title: String?
    let agentId: String?
    let projectId: String?

    func sanitized() -> LastConversationReference? {
        guard let normalizedID = NewSessionPreferences.normalized(id) else { return nil }
        return LastConversationReference(
            id: normalizedID,
            title: NewSessionPreferences.normalized(title),
            agentId: NewSessionPreferences.normalizedAgentID(agentId),
            projectId: NewSessionPreferences.normalized(projectId)
        )
    }
}

struct NewSessionPreferences: Codable, Equatable, Sendable {
    static let currentVersion = 1

    let version: Int
    var selectedAgentId: String?
    var modelByAgent: [String: AgentModelPreference]
    var lastChatScope: ChatProjectScope
    var lastConversation: LastConversationReference?
    var lastChatTab: LastChatTab?

    init(
        version: Int,
        selectedAgentId: String?,
        modelByAgent: [String: AgentModelPreference],
        lastChatScope: ChatProjectScope,
        lastConversation: LastConversationReference? = nil,
        lastChatTab: LastChatTab? = nil
    ) {
        self.version = version
        self.selectedAgentId = selectedAgentId
        self.modelByAgent = modelByAgent
        self.lastChatScope = lastChatScope
        self.lastConversation = lastConversation
        self.lastChatTab = lastChatTab
    }

    static var `default`: NewSessionPreferences {
        NewSessionPreferences(
            version: currentVersion,
            selectedAgentId: nil,
            modelByAgent: [:],
            lastChatScope: .none,
            lastConversation: nil,
            lastChatTab: nil
        )
    }

    static func normalized(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }

    static func normalizedAgentID(_ value: String?) -> String? {
        normalized(value)?.lowercased()
    }

    func sanitized() -> NewSessionPreferences {
        guard version == Self.currentVersion else { return .default }
        var normalizedModels: [String: AgentModelPreference] = [:]
        for (rawAgent, pref) in modelByAgent {
            guard let agentKey = Self.normalizedAgentID(rawAgent),
                  let modelRef = Self.normalized(pref.modelRef) else { continue }
            let thinkingLevel = Self.normalized(pref.thinkingLevel)
            let cleanedThinkingByModel = pref.thinkingByModel?.reduce(into: [String: String]()) { result, entry in
                if let modelKey = Self.normalized(entry.key), let level = Self.normalized(entry.value) {
                    result[modelKey] = level
                }
            }
            normalizedModels[agentKey] = AgentModelPreference(
                modelRef: modelRef,
                thinkingLevel: thinkingLevel,
                thinkingByModel: cleanedThinkingByModel?.isEmpty == false ? cleanedThinkingByModel : nil
            )
        }
        let cleanedScope: ChatProjectScope = switch lastChatScope {
        case .none:
            .none
        case let .project(rawID):
            Self.normalized(rawID).map { .project($0) } ?? .none
        }
        return NewSessionPreferences(
            version: Self.currentVersion,
            selectedAgentId: Self.normalizedAgentID(selectedAgentId),
            modelByAgent: normalizedModels,
            lastChatScope: cleanedScope,
            lastConversation: lastConversation?.sanitized(),
            lastChatTab: lastChatTab
        )
    }

    func withSelectedAgent(_ agentID: String?) -> NewSessionPreferences {
        var copy = self
        copy.selectedAgentId = Self.normalizedAgentID(agentID)
        return copy
    }

    func withLastChatScope(projectID: String?) -> NewSessionPreferences {
        var copy = self
        copy.lastChatScope = Self.normalized(projectID).map { .project($0) } ?? .none
        return copy
    }

    func withLastConversation(_ reference: LastConversationReference?) -> NewSessionPreferences {
        var copy = self
        copy.lastConversation = reference?.sanitized()
        return copy
    }

    func withUpdatedLastConversationTitle(id: String, title: String?) -> NewSessionPreferences {
        guard let normalizedID = Self.normalized(id),
              let existing = lastConversation,
              existing.id == normalizedID
        else { return self }
        var copy = self
        copy.lastConversation = LastConversationReference(
            id: existing.id,
            title: Self.normalized(title),
            agentId: existing.agentId,
            projectId: existing.projectId
        )
        return copy
    }

    func clearingLastConversation(matchingID id: String) -> NewSessionPreferences {
        guard let normalizedID = Self.normalized(id),
              lastConversation?.id == normalizedID
        else { return self }
        var copy = self
        copy.lastConversation = nil
        return copy
    }

    func withLastChatTab(_ tab: LastChatTab?) -> NewSessionPreferences {
        var copy = self
        copy.lastChatTab = tab
        return copy
    }

    func withAgentModelPreference(agentID: String, modelRef: String?, thinkingLevel: String?) -> NewSessionPreferences {
        guard let agentKey = Self.normalizedAgentID(agentID) else { return self }
        var copy = self
        guard let normalizedModel = Self.normalized(modelRef) else {
            copy.modelByAgent.removeValue(forKey: agentKey)
            return copy
        }
        let existing = copy.modelByAgent[agentKey]
        let normalizedThinking = Self.normalized(thinkingLevel)
        var thinkingByModel = existing?.thinkingByModel ?? [:]
        if let existing, let previousThinking = Self.normalized(existing.thinkingLevel) {
            thinkingByModel[existing.modelRef] = previousThinking
        }
        if let normalizedThinking {
            thinkingByModel[normalizedModel] = normalizedThinking
        }
        copy.modelByAgent[agentKey] = AgentModelPreference(
            modelRef: normalizedModel,
            thinkingLevel: normalizedThinking,
            thinkingByModel: thinkingByModel.isEmpty ? nil : thinkingByModel
        )
        return copy
    }

    func modelPreference(forAgent agentID: String) -> AgentModelPreference? {
        guard let agentKey = Self.normalizedAgentID(agentID) else { return nil }
        return modelByAgent[agentKey]
    }

    static func resolveProjectScope(
        _ intent: NewSessionProjectIntent,
        currentProjectID: String? = nil,
        lastChatScope: ChatProjectScope? = nil
    ) -> ChatProjectScope {
        switch intent {
        case let .project(projectID):
            normalized(projectID).map { .project($0) } ?? .none
        case .none:
            .none
        case .inheritCurrent:
            normalized(currentProjectID).map { .project($0) } ?? .none
        case .rememberLast:
            lastChatScope ?? .none
        }
    }

    static func resolveAgentID(
        intentProject: NewSessionProjectIntent,
        explicitAgentID: String? = nil,
        currentAgentID: String? = nil,
        projectDefaultAgentID: String? = nil,
        selectedAgentID: String? = nil,
        defaultAgentID: String? = nil
    ) -> String {
        if let explicit = normalizedAgentID(explicitAgentID) {
            return explicit
        }
        if intentProject == .inheritCurrent, let current = normalizedAgentID(currentAgentID) {
            return current
        }
        if let projectDefault = normalizedAgentID(projectDefaultAgentID) {
            return projectDefault
        }
        if let selected = normalizedAgentID(selectedAgentID) {
            return selected
        }
        if let fallback = normalizedAgentID(defaultAgentID) {
            return fallback
        }
        return "main"
    }

    static func chooseModelThinking(
        options: [String],
        initialValue: String?,
        current: String? = nil,
        remembered: String? = nil
    ) -> String {
        for candidate in [normalized(remembered), normalized(current)] {
            if let candidate, options.contains(candidate) {
                return candidate
            }
        }
        if let initial = normalized(initialValue), options.isEmpty || options.contains(initial) {
            return initial
        }
        return options.first ?? "off"
    }
}

@MainActor
final class NewSessionPreferencesStore {
    static let shared = NewSessionPreferencesStore()

    private let defaults: UserDefaults
    private let keyPrefix: String
    private var cache: [String: NewSessionPreferences] = [:]

    init(defaults: UserDefaults = .standard, keyPrefix: String = "chat.new-session-preferences.v1.") {
        self.defaults = defaults
        self.keyPrefix = keyPrefix
    }

    func read(scope: String) -> NewSessionPreferences {
        guard let trimmedScope = NewSessionPreferences.normalized(scope) else { return .default }
        if let cached = cache[trimmedScope] {
            return cached
        }
        let loaded: NewSessionPreferences = if let data = defaults.data(forKey: keyPrefix + trimmedScope),
                                               let decoded = try? JSONDecoder().decode(NewSessionPreferences.self, from: data)
        {
            decoded.sanitized()
        } else {
            .default
        }
        cache[trimmedScope] = loaded
        return loaded
    }

    @discardableResult
    func rememberSelectedAgent(_ agentID: String?, scope: String) -> NewSessionPreferences {
        update(scope: scope) { $0.withSelectedAgent(agentID) }
    }

    @discardableResult
    func rememberLastChatScope(projectID: String?, scope: String) -> NewSessionPreferences {
        update(scope: scope) { $0.withLastChatScope(projectID: projectID) }
    }

    @discardableResult
    func rememberLastConversation(_ reference: LastConversationReference?, scope: String) -> NewSessionPreferences {
        update(scope: scope) { $0.withLastConversation(reference) }
    }

    @discardableResult
    func updateLastConversationTitle(id: String, title: String?, scope: String) -> NewSessionPreferences {
        update(scope: scope) { $0.withUpdatedLastConversationTitle(id: id, title: title) }
    }

    @discardableResult
    func clearLastConversation(matchingID id: String, scope: String) -> NewSessionPreferences {
        update(scope: scope) { $0.clearingLastConversation(matchingID: id) }
    }

    @discardableResult
    func rememberLastChatTab(_ tab: LastChatTab?, scope: String) -> NewSessionPreferences {
        update(scope: scope) { $0.withLastChatTab(tab) }
    }

    @discardableResult
    func rememberAgentModel(
        agentID: String,
        modelRef: String?,
        thinkingLevel: String?,
        scope: String
    ) -> NewSessionPreferences {
        update(scope: scope) {
            $0.withAgentModelPreference(agentID: agentID, modelRef: modelRef, thinkingLevel: thinkingLevel)
        }
    }

    func modelPreference(forAgent agentID: String, scope: String) -> AgentModelPreference? {
        read(scope: scope).modelPreference(forAgent: agentID)
    }

    func remove(scope: String) {
        guard let trimmedScope = NewSessionPreferences.normalized(scope) else { return }
        cache.removeValue(forKey: trimmedScope)
        defaults.removeObject(forKey: keyPrefix + trimmedScope)
    }

    private func update(
        scope: String,
        mutate: (NewSessionPreferences) -> NewSessionPreferences
    ) -> NewSessionPreferences {
        guard let trimmedScope = NewSessionPreferences.normalized(scope) else { return .default }
        let updated = mutate(read(scope: trimmedScope)).sanitized()
        cache[trimmedScope] = updated
        if let data = try? JSONEncoder().encode(updated) {
            defaults.set(data, forKey: keyPrefix + trimmedScope)
        }
        return updated
    }
}
