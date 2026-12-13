import Foundation

@MainActor
final class ChatModelOptionsCache {
    static let shared = ChatModelOptionsCache()

    struct CachedAgentCatalog: Codable, Sendable {
        let defaultId: String?
        let models: [ChatModel]
        let savedAt: Date
    }

    struct CachedConversationModel: Codable, Sendable {
        let modelID: String
        let thinkingLevel: String
        let serviceTier: String
        let savedAt: Date
    }

    private struct ScopeBucket: Codable, Sendable {
        var agentCatalogs: [String: CachedAgentCatalog] = [:]
        var conversations: [String: CachedConversationModel] = [:]
    }

    struct ResolvedSnapshot: Sendable {
        let models: [ChatModel]
        let selectedModelID: String
        let thinkingLevel: String
        let serviceTier: String
    }

    private let defaults: UserDefaults
    private let keyPrefix: String
    private let maximumAge: TimeInterval = 7 * 24 * 60 * 60
    private let maxAgentsPerScope = 16
    private let maxConversationsPerScope = 64
    private var buckets: [String: ScopeBucket] = [:]
    private var loadedScopes: Set<String> = []

    init(defaults: UserDefaults = .standard, keyPrefix: String = "chat.model-options-cache.v1.") {
        self.defaults = defaults
        self.keyPrefix = keyPrefix
    }

    func peek(conversation: ConversationSelection, scope: String) -> ResolvedSnapshot? {
        let trimmedScope = scope.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedScope.isEmpty else { return nil }
        let bucket = bucket(for: trimmedScope)
        let agentKey = normalizedAgentKey(conversation.agentId)
        let catalog = bucket.agentCatalogs[agentKey].flatMap { fresh($0.savedAt) ? $0 : nil }
        let savedConversation = conversation.isDraft
            ? nil
            : bucket.conversations[conversation.id].flatMap { fresh($0.savedAt) ? $0 : nil }
        let models = catalog?.models ?? []
        let resolvedModelID = firstNonEmpty(
            savedConversation?.modelID,
            conversation.model,
            catalog?.defaultId,
            models.first?.id
        ) ?? ""
        guard !resolvedModelID.isEmpty || !models.isEmpty else { return nil }
        let thinkingLevel = firstNonEmpty(savedConversation?.thinkingLevel, conversation.thinkingLevel) ?? "off"
        let serviceTier = firstNonEmpty(savedConversation?.serviceTier, conversation.serviceTier) ?? "default"
        return ResolvedSnapshot(
            models: models,
            selectedModelID: resolvedModelID,
            thinkingLevel: thinkingLevel,
            serviceTier: serviceTier
        )
    }

    func saveCatalog(_ catalog: ChatModelCatalog, agentID: String, scope: String) {
        let trimmedScope = scope.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedScope.isEmpty else { return }
        var bucket = bucket(for: trimmedScope)
        let agentKey = normalizedAgentKey(agentID)
        bucket.agentCatalogs[agentKey] = CachedAgentCatalog(
            defaultId: catalog.defaultId,
            models: catalog.models,
            savedAt: .now
        )
        prune(&bucket)
        store(bucket, for: trimmedScope)
    }

    func saveConversation(
        id: String,
        modelID: String,
        thinkingLevel: String,
        serviceTier: String,
        scope: String
    ) {
        let trimmedScope = scope.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedID = id.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedModel = modelID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedScope.isEmpty, !trimmedID.isEmpty, !trimmedModel.isEmpty else { return }
        var bucket = bucket(for: trimmedScope)
        bucket.conversations[trimmedID] = CachedConversationModel(
            modelID: trimmedModel,
            thinkingLevel: firstNonEmpty(thinkingLevel) ?? "off",
            serviceTier: firstNonEmpty(serviceTier) ?? "default",
            savedAt: .now
        )
        prune(&bucket)
        store(bucket, for: trimmedScope)
    }

    func remove(scope: String) {
        let trimmedScope = scope.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedScope.isEmpty else { return }
        buckets.removeValue(forKey: trimmedScope)
        loadedScopes.remove(trimmedScope)
        defaults.removeObject(forKey: keyPrefix + trimmedScope)
    }

    func removeAll() {
        buckets.removeAll()
        loadedScopes.removeAll()
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(keyPrefix) {
            defaults.removeObject(forKey: key)
        }
    }

    var hasMemoryEntries: Bool {
        !buckets.isEmpty
    }

    private func bucket(for scope: String) -> ScopeBucket {
        if let existing = buckets[scope] {
            return existing
        }
        guard !loadedScopes.contains(scope) else { return ScopeBucket() }
        loadedScopes.insert(scope)
        if let data = defaults.data(forKey: keyPrefix + scope),
           var decoded = try? JSONDecoder().decode(ScopeBucket.self, from: data)
        {
            decoded.agentCatalogs = decoded.agentCatalogs.filter { fresh($0.value.savedAt) }
            decoded.conversations = decoded.conversations.filter { fresh($0.value.savedAt) }
            buckets[scope] = decoded
            return decoded
        }
        return ScopeBucket()
    }

    private func store(_ bucket: ScopeBucket, for scope: String) {
        buckets[scope] = bucket
        loadedScopes.insert(scope)
        guard let data = try? JSONEncoder().encode(bucket), data.count <= 256 * 1024 else { return }
        defaults.set(data, forKey: keyPrefix + scope)
    }

    private func prune(_ bucket: inout ScopeBucket) {
        bucket.agentCatalogs = bucket.agentCatalogs.filter { fresh($0.value.savedAt) }
        bucket.conversations = bucket.conversations.filter { fresh($0.value.savedAt) }
        if bucket.agentCatalogs.count > maxAgentsPerScope {
            let keep = bucket.agentCatalogs.sorted { $0.value.savedAt > $1.value.savedAt }.prefix(maxAgentsPerScope)
            bucket.agentCatalogs = Dictionary(uniqueKeysWithValues: keep.map { ($0.key, $0.value) })
        }
        if bucket.conversations.count > maxConversationsPerScope {
            let keep = bucket.conversations.sorted { $0.value.savedAt > $1.value.savedAt }.prefix(maxConversationsPerScope)
            bucket.conversations = Dictionary(uniqueKeysWithValues: keep.map { ($0.key, $0.value) })
        }
    }

    private func fresh(_ date: Date) -> Bool {
        (0 ... maximumAge).contains(Date.now.timeIntervalSince(date))
    }

    private func normalizedAgentKey(_ agentID: String) -> String {
        let trimmed = agentID.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "main" : trimmed
    }

    private func firstNonEmpty(_ candidates: String?...) -> String? {
        for candidate in candidates {
            if let trimmed = candidate?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
                return trimmed
            }
        }
        return nil
    }
}
