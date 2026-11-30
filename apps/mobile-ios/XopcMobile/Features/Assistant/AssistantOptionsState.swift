import Foundation
import Observation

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

@MainActor
@Observable
final class AssistantOptionsState {
    enum FailedOperation: Equatable {
        case load
        case save(refreshingVersion: Bool)
        case serviceTier(Bool)
    }

    private(set) var models: [ChatModel] = []
    private(set) var isLoading = false
    private(set) var isSaving = false
    private(set) var errorMessage: String?
    private(set) var failedOperation: FailedOperation?
    private var configVersion: Int?
    private var loadedConversationID: String?
    private let cache: ChatModelOptionsCache
    var selectedModelID = ""
    var thinkingLevel = "off"
    var serviceTier = "default"

    init(cache: ChatModelOptionsCache = .shared) {
        self.cache = cache
    }

    var selectedModel: ChatModel? {
        let target = selectedModelID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !target.isEmpty else { return nil }
        if let exact = models.first(where: { $0.id == target }) {
            return exact
        }
        let matches = models.filter { $0.id.hasSuffix("/\(target)") }
        return matches.count == 1 ? matches.first : nil
    }

    var thinkingOptions: [String] {
        selectedModel?.thinking?.options ?? ["off"]
    }

    var fastTier: ChatModelServiceTier? {
        selectedModel?.fastServiceTier
    }

    var isFastModeEnabled: Bool {
        guard let fastTier else { return false }
        let normalized = serviceTier.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty, normalized != "default" else { return false }
        return normalized == fastTier.id || selectedModel?.serviceTiers?.contains(where: { $0.id == normalized }) == true
    }

    func fastModeSubtitle(_ locale: Locale) -> String {
        let isZh = locale.language.languageCode?.identifier == "zh"
        let desc = fastTier?.description ?? ""
        let speed: String
        if let range = desc.range(of: #"\d+(?:\.\d+)?x\s*speed"#, options: [.regularExpression, .caseInsensitive]) {
            let token = desc[range].replacingOccurrences(of: "speed", with: "", options: .caseInsensitive)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            speed = isZh ? "\(token) 极速" : "\(token) speed"
        } else {
            speed = isZh ? "1.5x 极速" : "1.5x speed"
        }
        return isZh ? "\(speed) · 消耗更多额度" : "\(speed) · More usage"
    }

    func hydrate(for conversation: ConversationSelection, scope: String?) {
        let cached = scope.flatMap { cache.peek(conversation: conversation, scope: $0) }
        if loadedConversationID != conversation.id {
            loadedConversationID = conversation.id
            configVersion = nil
            models = cached?.models ?? []
            selectedModelID = firstNonEmpty(cached?.selectedModelID, conversation.model) ?? ""
            thinkingLevel = firstNonEmpty(cached?.thinkingLevel, conversation.thinkingLevel) ?? "off"
            serviceTier = firstNonEmpty(cached?.serviceTier, conversation.serviceTier) ?? "default"
            return
        }
        if models.isEmpty, let cachedModels = cached?.models, !cachedModels.isEmpty {
            models = cachedModels
        }
        if selectedModelID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           let preset = firstNonEmpty(cached?.selectedModelID, conversation.model)
        {
            selectedModelID = preset
        }
    }

    func load(
        _ conversation: ConversationSelection,
        using gateway: any GatewayServing,
        cacheScope: String? = nil
    ) async {
        isLoading = true
        errorMessage = nil
        failedOperation = nil
        hydrate(for: conversation, scope: cacheScope)
        defer { isLoading = false }
        do {
            if conversation.isDraft {
                let catalog = try await gateway.fetchModels(agentID: conversation.agentId)
                let catalogFallback = updateCatalog(catalog, for: conversation, cacheScope: cacheScope)
                applyDraftPreferences(conversation, catalogFallback: catalogFallback)
            } else {
                async let catalogRequest = gateway.fetchModels(agentID: conversation.agentId)
                async let configurationRequest: Result<SessionAgentConfiguration, Error> = {
                    do {
                        return try await .success(gateway.fetchAgentConfiguration(conversationID: conversation.id))
                    } catch {
                        return .failure(error)
                    }
                }()
                let catalog = try await catalogRequest
                let catalogFallback = updateCatalog(catalog, for: conversation, cacheScope: cacheScope)
                switch await configurationRequest {
                case let .success(configuration):
                    configVersion = configuration.configVersion
                    selectedModelID = firstNonEmpty(configuration.model, conversation.model, catalogFallback) ?? ""
                    selectThinking(configuration.thinkingLevel)
                    serviceTier = firstNonEmpty(configuration.serviceTier) ?? "default"
                    if let cacheScope, !selectedModelID.isEmpty {
                        cache.saveConversation(
                            id: conversation.id,
                            modelID: selectedModelID,
                            thinkingLevel: thinkingLevel,
                            serviceTier: serviceTier,
                            scope: cacheScope
                        )
                    }
                case let .failure(error):
                    useCachedPreferencesAfterLoadError(error, conversation: conversation, fallback: catalogFallback)
                }
            }
        } catch {
            if !Task.isCancelled {
                errorMessage = error.localizedDescription
                failedOperation = .load
            }
        }
    }

    private func firstNonEmpty(_ candidates: String?...) -> String? {
        for candidate in candidates {
            if let trimmed = candidate?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty {
                return trimmed
            }
        }
        return nil
    }

    func selectModel(_ id: String) {
        selectedModelID = id
        selectThinking(thinkingLevel)
    }

    func save(
        _ conversation: ConversationSelection,
        using gateway: any GatewayServing,
        refreshingVersion: Bool = false,
        cacheScope: String? = nil
    ) async -> ConversationSelection? {
        guard !isSaving, !isLoading, !selectedModelID.isEmpty else { return nil }
        isSaving = true
        errorMessage = nil
        failedOperation = nil
        defer { isSaving = false }
        do {
            if !conversation.isDraft {
                if refreshingVersion {
                    configVersion = try await gateway.fetchAgentConfiguration(conversationID: conversation.id).configVersion
                }
                let saved = try await gateway.updateAgentConfiguration(
                    conversationID: conversation.id,
                    model: selectedModelID,
                    thinkingLevel: thinkingLevel,
                    configVersion: configVersion
                )
                configVersion = saved.configVersion
                selectedModelID = saved.model ?? selectedModelID
                selectThinking(saved.thinkingLevel ?? thinkingLevel)
                serviceTier = saved.serviceTier ?? serviceTier
                if let cacheScope {
                    cache.saveConversation(
                        id: conversation.id,
                        modelID: selectedModelID,
                        thinkingLevel: thinkingLevel,
                        serviceTier: serviceTier,
                        scope: cacheScope
                    )
                }
            }
            return conversation.configured(model: selectedModelID, thinkingLevel: thinkingLevel, serviceTier: serviceTier)
        } catch {
            errorMessage = error.localizedDescription
            if case .http(statusCode: 409, message: _) = error as? GatewayClientError {
                failedOperation = .save(refreshingVersion: true)
            } else {
                failedOperation = .save(refreshingVersion: refreshingVersion)
            }
            return nil
        }
    }
}

extension AssistantOptionsState {
    func toggleFastMode(
        _ enabled: Bool,
        for conversation: ConversationSelection,
        using gateway: any GatewayServing,
        cacheScope: String? = nil
    ) async -> ConversationSelection? {
        guard !isSaving, !isLoading, let fastTier else { return nil }
        let previous = serviceTier
        let nextTier = enabled ? fastTier.id : "default"
        serviceTier = nextTier
        isSaving = true
        errorMessage = nil
        failedOperation = nil
        defer { isSaving = false }
        do {
            if !conversation.isDraft {
                let saved = try await gateway.updateAgentServiceTier(
                    conversationID: conversation.id,
                    serviceTier: nextTier
                )
                configVersion = saved.configVersion ?? configVersion
                serviceTier = saved.serviceTier ?? nextTier
                if let cacheScope, !selectedModelID.isEmpty {
                    cache.saveConversation(
                        id: conversation.id,
                        modelID: selectedModelID,
                        thinkingLevel: thinkingLevel,
                        serviceTier: serviceTier,
                        scope: cacheScope
                    )
                }
            }
            let effectiveModel = selectedModelID.isEmpty ? (conversation.model ?? "") : selectedModelID
            return conversation.configured(
                model: effectiveModel.isEmpty ? (conversation.model ?? "") : effectiveModel,
                thinkingLevel: thinkingLevel,
                serviceTier: serviceTier
            )
        } catch {
            serviceTier = previous
            errorMessage = error.localizedDescription
            failedOperation = .serviceTier(enabled)
            return nil
        }
    }

    func retry(
        _ conversation: ConversationSelection,
        using gateway: any GatewayServing,
        cacheScope: String? = nil
    ) async -> ConversationSelection? {
        switch failedOperation {
        case .load:
            await load(conversation, using: gateway, cacheScope: cacheScope)
            return nil
        case let .save(refreshingVersion):
            return await save(conversation, using: gateway, refreshingVersion: refreshingVersion, cacheScope: cacheScope)
        case let .serviceTier(enabled):
            return await toggleFastMode(enabled, for: conversation, using: gateway, cacheScope: cacheScope)
        case nil:
            return nil
        }
    }

    private func useCachedPreferencesAfterLoadError(_ error: Error, conversation: ConversationSelection, fallback: String?) {
        if !Task.isCancelled {
            selectedModelID = firstNonEmpty(selectedModelID, conversation.model, fallback) ?? ""
            selectThinking(thinkingLevel)
            errorMessage = error.localizedDescription
            failedOperation = .load
        }
    }

    private func updateCatalog(_ catalog: ChatModelCatalog, for conversation: ConversationSelection, cacheScope: String?) -> String? {
        models = catalog.models
        if let cacheScope {
            cache.saveCatalog(catalog, agentID: conversation.agentId, scope: cacheScope)
        }
        return firstNonEmpty(catalog.defaultId, models.first?.id)
    }

    private func applyDraftPreferences(_ conversation: ConversationSelection, catalogFallback: String?) {
        configVersion = nil
        selectedModelID = firstNonEmpty(conversation.model, catalogFallback) ?? ""
        selectThinking(conversation.thinkingLevel)
        serviceTier = firstNonEmpty(conversation.serviceTier) ?? "default"
    }

    private func selectThinking(_ preferred: String?) {
        let options = thinkingOptions
        if let preferred, options.contains(preferred) {
            thinkingLevel = preferred
        } else {
            thinkingLevel = selectedModel?.thinking?.initialValue ?? options.first ?? "off"
        }
    }
}
