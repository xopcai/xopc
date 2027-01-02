import CryptoKit
import Foundation
import Observation

struct ChatStarterCacheStore: @unchecked Sendable {
    static let shared = ChatStarterCacheStore()

    private let defaults: UserDefaults
    private let keyPrefix = "xopc.chatStarters.v1"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    static func scopeKey(accountScope: String, projectID: String?, locale: String) -> String {
        let normalizedLocale = locale.lowercased().hasPrefix("zh") ? "zh" : "en"
        let trimmedProject = projectID?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let scopeSegment = trimmedProject.isEmpty ? "global" : "project:\(trimmedProject)"
        let raw = "\(accountScope)|\(scopeSegment)|\(normalizedLocale)"
        return SHA256.hash(data: Data(raw.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    func readResponse(accountScope: String, projectID: String?, locale: String) -> MobileChatStartersResponse? {
        let storageKey = "\(keyPrefix).response.\(Self.scopeKey(accountScope: accountScope, projectID: projectID, locale: locale))"
        guard let data = defaults.data(forKey: storageKey) else { return nil }
        return try? JSONDecoder().decode(MobileChatStartersResponse.self, from: data)
    }

    func writeResponse(_ response: MobileChatStartersResponse, accountScope: String, projectID: String?, locale: String) {
        let storageKey = "\(keyPrefix).response.\(Self.scopeKey(accountScope: accountScope, projectID: projectID, locale: locale))"
        guard let data = try? JSONEncoder().encode(response) else { return }
        defaults.set(data, forKey: storageKey)
    }

    func clearCachedResponses() {
        let responsePrefix = "\(keyPrefix).response."
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(responsePrefix) {
            defaults.removeObject(forKey: key)
        }
    }

    func readDismissedReadinessIDs(accountScope: String) -> Set<String> {
        let storageKey = dismissedStorageKey(accountScope: accountScope)
        let list = defaults.stringArray(forKey: storageKey) ?? []
        return Set(list)
    }

    func dismissReadinessID(_ id: String, accountScope: String) {
        let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var current = readDismissedReadinessIDs(accountScope: accountScope)
        current.insert(trimmed)
        defaults.set(Array(current).sorted(), forKey: dismissedStorageKey(accountScope: accountScope))
    }

    private func dismissedStorageKey(accountScope: String) -> String {
        let hash = SHA256.hash(data: Data(accountScope.utf8)).map { String(format: "%02x", $0) }.joined()
        return "\(keyPrefix).dismissedReadiness.\(hash)"
    }
}

@MainActor
@Observable
final class ChatStarterDeckController {
    var response: MobileChatStartersResponse?
    var mode: ChatStarterDeckMode = .collapsed
    var dismissedReadinessIDs: Set<String> = []
    var sessionRemovedIDs: Set<String> = []
    var isRefreshing = false
    var runningBackgroundCardID: String?
    var selectedCitation: MobileChatStarterCitation?
    var focusedContextCard: MobileChatStarterCard?
    var lastPrefilledPrompt: String?

    @ObservationIgnored private let cacheStore: ChatStarterCacheStore
    @ObservationIgnored private var currentAccountScope: String?
    @ObservationIgnored private var currentProjectID: String?
    @ObservationIgnored private var currentLocale: String?

    init(cacheStore: ChatStarterCacheStore = .shared) {
        self.cacheStore = cacheStore
    }

    var visibleCards: [MobileChatStarterCard] {
        visibleCards(nowMs: Int64(Date().timeIntervalSince1970 * 1000))
    }

    func visibleCards(nowMs: Int64) -> [MobileChatStarterCard] {
        guard let response else { return [] }
        return ChatStarterPresentation.visibleCards(
            from: response.cards,
            dismissedIDs: dismissedReadinessIDs,
            sessionRemovedIDs: sessionRemovedIDs,
            nowMs: nowMs
        )
    }

    var focusedCard: MobileChatStarterCard? {
        guard let cardID = mode.focusedCardID else { return nil }
        return visibleCards.first(where: { $0.id == cardID })
    }

    var activeContextBinding: MobileChatStarterContextBinding? {
        guard let binding = focusedContextCard?.contextBinding, binding.hasVisibleBadge else { return nil }
        return binding
    }

    func hydrate(accountScope: String, projectID: String?, locale: String) {
        let normalizedProject = normalizedProjectID(projectID)
        let scopeChanged = currentAccountScope != accountScope
            || currentProjectID != normalizedProject
            || currentLocale != locale
        currentAccountScope = accountScope
        currentProjectID = normalizedProject
        currentLocale = locale
        dismissedReadinessIDs = cacheStore.readDismissedReadinessIDs(accountScope: accountScope)
        if scopeChanged {
            sessionRemovedIDs = []
            resetPresentationState()
        }
        response = cacheStore.readResponse(accountScope: accountScope, projectID: normalizedProject, locale: locale)
    }

    func refresh(
        configuration: GatewayConfiguration,
        projectID: String?,
        locale: String,
        manual: Bool = false
    ) async {
        guard configuration.isUsableForNetwork else { return }
        let accountScope = ComposerDraftStore.accountScope(configuration)
        let normalizedProject = normalizedProjectID(projectID)
        hydrate(accountScope: accountScope, projectID: normalizedProject, locale: locale)
        if manual {
            sessionRemovedIDs = []
        }
        isRefreshing = true
        defer { isRefreshing = false }
        do {
            let client = GatewayClient(configuration: configuration)
            let fresh: MobileChatStartersResponse
            if manual {
                do {
                    fresh = try await client.refreshChatStarters(
                        locale: locale,
                        projectID: normalizedProject,
                        limit: ChatStarterPresentation.maxVisibleCards
                    )
                } catch {
                    if Task.isCancelled {
                        throw error
                    }
                    fresh = try await client.fetchChatStarters(
                        locale: locale,
                        projectID: normalizedProject,
                        limit: ChatStarterPresentation.maxVisibleCards
                    )
                }
            } else {
                fresh = try await client.fetchChatStarters(
                    locale: locale,
                    projectID: normalizedProject,
                    limit: ChatStarterPresentation.maxVisibleCards
                )
            }
            guard !Task.isCancelled,
                  currentAccountScope == accountScope,
                  currentProjectID == normalizedProject,
                  currentLocale == locale
            else { return }
            response = fresh
            cacheStore.writeResponse(fresh, accountScope: accountScope, projectID: normalizedProject, locale: locale)
            reconcileModeAfterCardUpdate()
        } catch {
            // Keep cached starters silently when background refresh fails.
        }
    }

    func expand() {
        guard !visibleCards.isEmpty else { return }
        mode = .expanded
    }

    func collapse() {
        mode = .collapsed
        focusedContextCard = nil
        lastPrefilledPrompt = nil
        selectedCitation = nil
    }

    func focusCard(_ card: MobileChatStarterCard) {
        mode = .focused(cardID: card.id)
        focusedContextCard = card.contextBinding?.hasVisibleBadge == true ? card : nil
        lastPrefilledPrompt = card.prefillPrompt
    }

    func exitFocus() {
        focusedContextCard = nil
        lastPrefilledPrompt = nil
        if visibleCards.isEmpty {
            mode = .collapsed
        } else {
            mode = .expanded
        }
    }

    func dismissFocusedContextChip() {
        focusedContextCard = nil
    }

    func resetPresentationState() {
        mode = .collapsed
        focusedContextCard = nil
        lastPrefilledPrompt = nil
        selectedCitation = nil
    }

    func markSent(card: MobileChatStarterCard, configuration: GatewayConfiguration) {
        removeCardOptimistically(card)
        resetPresentationState()
        guard configuration.isUsableForNetwork else { return }
        Task {
            let client = GatewayClient(configuration: configuration)
            try? await client.submitChatStarterFeedback(card: card, action: .discussed)
        }
    }

    func submitFeedback(
        _ action: ChatStarterFeedbackAction,
        for card: MobileChatStarterCard,
        configuration: GatewayConfiguration
    ) {
        removeCardOptimistically(card)
        reconcileModeAfterCardUpdate()
        let target = card.feedbackTarget
        if target?.kind == "readiness_idea", action == .alreadyDone || action == .lessLikeThis {
            persistReadinessDismissal(card)
        }
        guard configuration.isUsableForNetwork else { return }
        Task {
            let client = GatewayClient(configuration: configuration)
            try? await client.submitChatStarterFeedback(card: card, action: action)
        }
    }

    func runBackgroundAction(for card: MobileChatStarterCard, configuration: GatewayConfiguration) {
        guard let backgroundAction = card.backgroundAction,
              runningBackgroundCardID == nil,
              configuration.isUsableForNetwork else { return }
        runningBackgroundCardID = card.id
        Task {
            defer {
                if runningBackgroundCardID == card.id {
                    runningBackgroundCardID = nil
                }
            }
            do {
                try await GatewayClient(configuration: configuration).performChatStarterBackgroundAction(backgroundAction)
                removeCardOptimistically(card)
                reconcileModeAfterCardUpdate()
            } catch {
                // Keep card available for retry on failure.
            }
        }
    }

    private func removeCardOptimistically(_ card: MobileChatStarterCard) {
        sessionRemovedIDs.insert(card.id)
        sessionRemovedIDs.insert(card.localDismissKey)
        if focusedContextCard?.id == card.id {
            focusedContextCard = nil
        }
        if let response,
           let accountScope = currentAccountScope,
           let locale = currentLocale
        {
            let updatedCards = response.cards.filter { $0.id != card.id }
            let updated = MobileChatStartersResponse(
                greeting: response.greeting,
                scope: response.scope,
                cards: updatedCards,
                isColdStart: response.isColdStart,
                generatedAt: response.generatedAt
            )
            self.response = updated
            cacheStore.writeResponse(updated, accountScope: accountScope, projectID: currentProjectID, locale: locale)
        }
    }

    private func persistReadinessDismissal(_ card: MobileChatStarterCard) {
        let key = card.localDismissKey
        dismissedReadinessIDs.insert(key)
        if let accountScope = currentAccountScope {
            cacheStore.dismissReadinessID(key, accountScope: accountScope)
        }
    }

    private func reconcileModeAfterCardUpdate() {
        let remaining = visibleCards
        if remaining.isEmpty {
            resetPresentationState()
            return
        }
        if case let .focused(cardID) = mode, !remaining.contains(where: { $0.id == cardID }) {
            focusedContextCard = nil
            lastPrefilledPrompt = nil
            mode = .expanded
        }
    }

    private func normalizedProjectID(_ projectID: String?) -> String? {
        guard let trimmed = projectID?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }
}
