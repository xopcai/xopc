import Foundation
import Observation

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
    var selectedModelID = ""
    var thinkingLevel = "off"
    var serviceTier = "default"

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

    func load(_ conversation: ConversationSelection, using gateway: any GatewayServing) async {
        isLoading = true
        errorMessage = nil
        failedOperation = nil
        if loadedConversationID != conversation.id {
            loadedConversationID = conversation.id
            configVersion = nil
            selectedModelID = firstNonEmpty(conversation.model) ?? ""
            thinkingLevel = firstNonEmpty(conversation.thinkingLevel) ?? "off"
            serviceTier = firstNonEmpty(conversation.serviceTier) ?? "default"
        } else if selectedModelID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  let preset = firstNonEmpty(conversation.model)
        {
            selectedModelID = preset
        }
        defer { isLoading = false }
        do {
            let catalog = try await gateway.fetchModels(agentID: conversation.agentId)
            models = catalog.models
            let catalogFallback = firstNonEmpty(catalog.defaultId, models.first?.id)
            if conversation.isDraft {
                configVersion = nil
                selectedModelID = firstNonEmpty(conversation.model, catalogFallback) ?? ""
                selectThinking(conversation.thinkingLevel)
                serviceTier = firstNonEmpty(conversation.serviceTier) ?? "default"
            } else {
                do {
                    let configuration = try await gateway.fetchAgentConfiguration(conversationID: conversation.id)
                    configVersion = configuration.configVersion
                    selectedModelID = firstNonEmpty(configuration.model, conversation.model, catalogFallback) ?? ""
                    selectThinking(configuration.thinkingLevel)
                    serviceTier = firstNonEmpty(configuration.serviceTier) ?? "default"
                } catch {
                    if !Task.isCancelled {
                        selectedModelID = firstNonEmpty(selectedModelID, conversation.model, catalogFallback) ?? ""
                        selectThinking(thinkingLevel)
                        errorMessage = error.localizedDescription
                        failedOperation = .load
                    }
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
        refreshingVersion: Bool = false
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

    func toggleFastMode(
        _ enabled: Bool,
        for conversation: ConversationSelection,
        using gateway: any GatewayServing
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

    func retry(_ conversation: ConversationSelection, using gateway: any GatewayServing) async -> ConversationSelection? {
        switch failedOperation {
        case .load:
            await load(conversation, using: gateway)
            return nil
        case let .save(refreshingVersion):
            return await save(conversation, using: gateway, refreshingVersion: refreshingVersion)
        case let .serviceTier(enabled):
            return await toggleFastMode(enabled, for: conversation, using: gateway)
        case nil:
            return nil
        }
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
