import Foundation
import Observation

@MainActor
@Observable
final class ConversationUnreadState {
    struct SessionTitlePatch: Equatable {
        let id: String
        let name: String
        let revision: Int
    }

    private var accountScope: String?
    private(set) var assistant: ConversationUnreadItem?
    private(set) var conversationsTotalUnread = 0
    private(set) var conversationsUnreadCount = 0
    private(set) var conversationsActiveRunCount = 0
    private(set) var byConversation: [String: ConversationUnreadItem] = [:]
    private(set) var hasLoadedSummary = false
    private(set) var listRevision = 0
    private(set) var spacesSyncRevision = 0
    private(set) var latestTitlePatch: SessionTitlePatch?

    func assistantItem(using configuration: GatewayConfiguration) -> ConversationUnreadItem? {
        ComposerDraftStore.accountScope(configuration) == accountScope ? assistant : nil
    }

    func conversationsTotal(using configuration: GatewayConfiguration) -> Int {
        ComposerDraftStore.accountScope(configuration) == accountScope ? conversationsTotalUnread : 0
    }

    func conversationsWorking(using configuration: GatewayConfiguration) -> Bool {
        ComposerDraftStore.accountScope(configuration) == accountScope && conversationsActiveRunCount > 0
    }

    func assistantWorking(using configuration: GatewayConfiguration) -> Bool {
        ComposerDraftStore.accountScope(configuration) == accountScope && (assistant?.hasActiveRun ?? false)
    }

    func itemsByConversation(using configuration: GatewayConfiguration) -> [String: ConversationUnreadItem] {
        ComposerDraftStore.accountScope(configuration) == accountScope ? byConversation : [:]
    }

    func hasSummary(using configuration: GatewayConfiguration) -> Bool {
        ComposerDraftStore.accountScope(configuration) == accountScope && hasLoadedSummary
    }

    func unreadSnapshot(for conversationID: String, using configuration: GatewayConfiguration) -> AssistantUnreadSnapshot? {
        guard ComposerDraftStore.accountScope(configuration) == accountScope else { return nil }
        if assistant?.conversationId == conversationID {
            return assistant?.asAssistantUnreadSnapshot
        }
        return byConversation[conversationID]?.asAssistantUnreadSnapshot
    }

    func reset(for configuration: GatewayConfiguration) {
        let scope = ComposerDraftStore.accountScope(configuration)
        guard scope != accountScope else { return }
        accountScope = scope
        assistant = nil
        conversationsTotalUnread = 0
        conversationsUnreadCount = 0
        conversationsActiveRunCount = 0
        byConversation = [:]
        hasLoadedSummary = false
    }
}

extension ConversationUnreadState {
    func refreshSummary(
        using configuration: GatewayConfiguration,
        viewedAssistant: AssistantReadTarget?,
        viewedSession: AssistantReadTarget?
    ) async {
        reset(for: configuration)
        let scope = ComposerDraftStore.accountScope(configuration)
        let gateway = GatewayClient(configuration: configuration)
        do {
            let summary = try await gateway.fetchUnreadSummary()
            guard !Task.isCancelled, accountScope == scope else { return }
            applySummary(summary)
            await acknowledgeIfViewed(using: configuration, scope: scope, viewedAssistant: viewedAssistant, viewedSession: viewedSession)
        } catch {
            // Keep the last confirmed snapshot until the next refresh.
        }
    }

    func acknowledgeIfViewed(
        using configuration: GatewayConfiguration,
        viewedAssistant: AssistantReadTarget?,
        viewedSession: AssistantReadTarget?
    ) async {
        let scope = ComposerDraftStore.accountScope(configuration)
        guard accountScope == scope else { return }
        await acknowledgeIfViewed(using: configuration, scope: scope, viewedAssistant: viewedAssistant, viewedSession: viewedSession)
    }

    private func acknowledgeIfViewed(
        using configuration: GatewayConfiguration,
        scope: String,
        viewedAssistant: AssistantReadTarget?,
        viewedSession: AssistantReadTarget?
    ) async {
        let gateway = GatewayClient(configuration: configuration)
        if let viewed = viewedAssistant, viewed.lastSeq > 0, let current = assistant,
           current.unreadCount > 0,
           current.conversationId == viewed.conversationID,
           current.transcriptId == viewed.transcriptID
        {
            let targetSeq = min(current.lastSeq, viewed.lastSeq)
            let previous = current
            if targetSeq >= current.lastSeq {
                assistant = ConversationUnreadItem(
                    conversationId: current.conversationId,
                    transcriptId: current.transcriptId,
                    lastSeq: current.lastSeq,
                    unreadCount: 0,
                    hasActiveRun: current.hasActiveRun
                )
            }
            do {
                let confirmed = try await gateway.markAssistantRead(transcriptID: current.transcriptId, lastSeq: targetSeq)
                guard !Task.isCancelled, accountScope == scope else { return }
                if let confirmed {
                    assistant = ConversationUnreadItem(
                        conversationId: confirmed.conversationId,
                        transcriptId: confirmed.transcriptId,
                        lastSeq: confirmed.lastSeq,
                        unreadCount: confirmed.unreadCount,
                        hasActiveRun: assistant?.hasActiveRun ?? false
                    )
                }
            } catch {
                if accountScope == scope {
                    assistant = previous
                }
            }
        }

        if let viewed = viewedSession, viewed.lastSeq > 0, let current = byConversation[viewed.conversationID],
           current.unreadCount > 0,
           current.transcriptId == viewed.transcriptID
        {
            await markSessionRead(using: configuration, conversationID: viewed.conversationID,
                                  transcriptID: current.transcriptId, lastSeq: min(current.lastSeq, viewed.lastSeq))
        }
    }

    func markSessionRead(
        using configuration: GatewayConfiguration,
        conversationID: String,
        transcriptID: String,
        lastSeq: Int
    ) async {
        let scope = ComposerDraftStore.accountScope(configuration)
        guard accountScope == scope, !transcriptID.isEmpty else { return }
        let previousMap = byConversation
        let previousTotal = conversationsTotalUnread
        let previousUnreadConvCount = conversationsUnreadCount
        if var existing = byConversation[conversationID], existing.unreadCount > 0, lastSeq >= existing.lastSeq {
            existing.unreadCount = 0
            if existing.hasActiveRun || !hasLoadedSummary {
                byConversation[conversationID] = existing
            } else {
                byConversation.removeValue(forKey: conversationID)
            }
            recomputeConversationTotals()
        }
        do {
            let confirmed = try await GatewayClient(configuration: configuration)
                .markConversationRead(conversationID: conversationID, transcriptID: transcriptID, lastSeq: lastSeq)
            guard !Task.isCancelled, accountScope == scope else { return }
            if let confirmed {
                let activeRun = byConversation[conversationID]?.hasActiveRun ?? false
                if confirmed.unreadCount > 0 || activeRun || !hasLoadedSummary {
                    byConversation[conversationID] = ConversationUnreadItem(
                        conversationId: confirmed.conversationId,
                        transcriptId: confirmed.transcriptId,
                        lastSeq: confirmed.lastSeq,
                        unreadCount: confirmed.unreadCount,
                        hasActiveRun: activeRun
                    )
                } else {
                    byConversation.removeValue(forKey: conversationID)
                }
                recomputeConversationTotals()
            }
        } catch {
            if accountScope == scope {
                byConversation = previousMap
                conversationsTotalUnread = previousTotal
                conversationsUnreadCount = previousUnreadConvCount
            }
        }
    }

    @discardableResult
    func markAllOrdinaryRead(using configuration: GatewayConfiguration) async -> Bool {
        reset(for: configuration)
        let scope = ComposerDraftStore.accountScope(configuration)
        let previousMap = byConversation
        let previousTotal = conversationsTotalUnread
        let previousUnreadConvCount = conversationsUnreadCount
        let previousHasLoadedSummary = hasLoadedSummary
        byConversation = byConversation.compactMapValues { item in
            guard item.hasActiveRun else { return nil }
            return ConversationUnreadItem(
                conversationId: item.conversationId,
                transcriptId: item.transcriptId,
                lastSeq: item.lastSeq,
                unreadCount: 0,
                hasActiveRun: true
            )
        }
        conversationsTotalUnread = 0
        conversationsUnreadCount = 0
        hasLoadedSummary = true
        do {
            let summary = try await GatewayClient(configuration: configuration).markAllOrdinaryConversationsRead()
            guard !Task.isCancelled, accountScope == scope else { return false }
            applySummary(summary)
            return true
        } catch {
            if accountScope == scope {
                byConversation = previousMap
                conversationsTotalUnread = previousTotal
                conversationsUnreadCount = previousUnreadConvCount
                hasLoadedSummary = previousHasLoadedSummary
            }
            return false
        }
    }

    private enum AssistantReadResolution {
        case alreadyRead
        case pending(transcriptID: String, lastSeq: Int)
    }

    @discardableResult
    func markAssistantAllRead(using configuration: GatewayConfiguration) async -> Bool {
        reset(for: configuration)
        let scope = ComposerDraftStore.accountScope(configuration)
        let gateway = GatewayClient(configuration: configuration)
        let previous = assistant
        optimisticallyClearAssistantUnread()

        do {
            guard let resolution = try await resolveAssistantReadTarget(using: gateway, previous: previous, expectedScope: scope) else {
                restoreAssistantAfterFailure(previous, expectedScope: scope)
                return false
            }
            guard case let .pending(transcriptID, lastSeq) = resolution else { return true }

            let confirmed = try await gateway.markAssistantRead(transcriptID: transcriptID, lastSeq: lastSeq)
            guard !Task.isCancelled, accountScope == scope else { return false }
            if let confirmed {
                applyConfirmedAssistantSnapshot(confirmed, fallbackActiveRun: previous?.hasActiveRun ?? false)
            }
            return true
        } catch {
            restoreAssistantAfterFailure(previous, expectedScope: scope)
            return false
        }
    }

    private func optimisticallyClearAssistantUnread() {
        guard let current = assistant else { return }
        assistant = ConversationUnreadItem(
            conversationId: current.conversationId,
            transcriptId: current.transcriptId,
            lastSeq: current.lastSeq,
            unreadCount: 0,
            hasActiveRun: current.hasActiveRun
        )
    }

    private func resolveAssistantReadTarget(
        using gateway: GatewayClient,
        previous: ConversationUnreadItem?,
        expectedScope: String
    ) async throws -> AssistantReadResolution? {
        if let previous, !previous.transcriptId.isEmpty, previous.lastSeq > 0 {
            return .pending(transcriptID: previous.transcriptId, lastSeq: previous.lastSeq)
        }
        guard let fetched = try await gateway.fetchAssistantUnread(), !Task.isCancelled, accountScope == expectedScope, !fetched.transcriptId.isEmpty else { return nil }
        if fetched.unreadCount == 0 {
            applyConfirmedAssistantSnapshot(fetched, fallbackActiveRun: previous?.hasActiveRun ?? false)
            return .alreadyRead
        }
        return .pending(transcriptID: fetched.transcriptId, lastSeq: fetched.lastSeq)
    }

    private func applyConfirmedAssistantSnapshot(_ snapshot: AssistantUnreadSnapshot, fallbackActiveRun: Bool) {
        assistant = ConversationUnreadItem(
            conversationId: snapshot.conversationId,
            transcriptId: snapshot.transcriptId,
            lastSeq: snapshot.lastSeq,
            unreadCount: snapshot.unreadCount,
            hasActiveRun: assistant?.hasActiveRun ?? fallbackActiveRun
        )
    }

    private func restoreAssistantAfterFailure(_ previous: ConversationUnreadItem?, expectedScope: String) {
        guard accountScope == expectedScope else { return }
        if let previous {
            assistant = ConversationUnreadItem(
                conversationId: previous.conversationId,
                transcriptId: previous.transcriptId,
                lastSeq: previous.lastSeq,
                unreadCount: previous.unreadCount,
                hasActiveRun: assistant?.hasActiveRun ?? previous.hasActiveRun
            )
        } else {
            assistant = nil
        }
    }

    func applyRealtimeEvent(
        _ event: RunStreamEvent,
        using configuration: GatewayConfiguration,
        assistantConversationID: String?
    ) {
        reset(for: configuration)
        switch event.name {
        case "run.started", "run.completed":
            applyRunState(event, assistantConversationID: assistantConversationID)
            if event.conversationId != assistantConversationID {
                listRevision &+= 1
            }
        case "session.updated":
            applySessionTitle(event)
            listRevision &+= 1
        case "session.created", "session.deleted", "project.updated":
            listRevision &+= 1
        case "session.unread.updated":
            applySessionUnread(event)
        case "spaces.layout.updated":
            spacesSyncRevision &+= 1
        case let name where name.hasPrefix("local_app."):
            spacesSyncRevision &+= 1
        default:
            break
        }
    }

    private func applySessionUnread(_ event: RunStreamEvent) {
        guard let payload = event.sessionUnread else { return }
        switch payload.domain {
        case "assistant": applyAssistantUnread(payload)
        case "conversations": applyOrdinaryUnread(payload)
        default: break
        }
    }

    private func applySessionTitle(_ event: RunStreamEvent) {
        if let cid = event.conversationId, !cid.isEmpty,
           let rawName = event.sessionName?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawName.isEmpty
        {
            let nextRev = (latestTitlePatch?.revision ?? 0) &+ 1
            latestTitlePatch = SessionTitlePatch(id: cid, name: rawName, revision: nextRev)
        }
    }

    private func applyRunState(_ event: RunStreamEvent, assistantConversationID: String?) {
        guard let cid = event.conversationId, !cid.isEmpty else { return }
        let active = event.name == "run.started"
        if cid == assistantConversationID || cid == assistant?.conversationId {
            assistant = ConversationUnreadItem(
                conversationId: cid,
                transcriptId: assistant?.transcriptId ?? "",
                lastSeq: assistant?.lastSeq ?? 0,
                unreadCount: assistant?.unreadCount ?? 0,
                hasActiveRun: active
            )
        } else {
            var item = byConversation[cid] ?? ConversationUnreadItem(
                conversationId: cid, transcriptId: "", lastSeq: 0, unreadCount: 0, hasActiveRun: active
            )
            item.hasActiveRun = active
            if item.unreadCount > 0 || item.hasActiveRun || !hasLoadedSummary {
                byConversation[cid] = item
            } else {
                byConversation.removeValue(forKey: cid)
            }
            recomputeConversationTotals()
        }
    }

    private func applyAssistantUnread(_ payload: SessionUnreadEvent) {
        let activeRun = assistant?.hasActiveRun ?? false
        assistant = ConversationUnreadItem(
            conversationId: payload.conversationId,
            transcriptId: payload.transcriptId,
            lastSeq: payload.lastSeq,
            unreadCount: payload.unreadCount,
            hasActiveRun: activeRun
        )
    }

    private func applyOrdinaryUnread(_ payload: SessionUnreadEvent) {
        if payload.conversationId.isEmpty, payload.reason == "marked_read" {
            byConversation = byConversation.compactMapValues { item in
                guard item.hasActiveRun else { return nil }
                return ConversationUnreadItem(
                    conversationId: item.conversationId,
                    transcriptId: item.transcriptId,
                    lastSeq: item.lastSeq,
                    unreadCount: 0,
                    hasActiveRun: true
                )
            }
            conversationsTotalUnread = 0
            conversationsUnreadCount = 0
            hasLoadedSummary = true
            return
        }

        let activeRun = byConversation[payload.conversationId]?.hasActiveRun ?? false
        if payload.reason == "deleted" || payload.reason == "archived" {
            byConversation.removeValue(forKey: payload.conversationId)
        } else if payload.unreadCount > 0 || activeRun || !hasLoadedSummary {
            byConversation[payload.conversationId] = ConversationUnreadItem(
                conversationId: payload.conversationId,
                transcriptId: payload.transcriptId,
                lastSeq: payload.lastSeq,
                unreadCount: payload.unreadCount,
                hasActiveRun: activeRun
            )
        } else {
            byConversation.removeValue(forKey: payload.conversationId)
        }
        conversationsTotalUnread = max(0, payload.totalDomainUnread)
        conversationsUnreadCount = max(0, payload.unreadConversationCount)
        conversationsActiveRunCount = byConversation.values.filter(\.hasActiveRun).count
        let needsListRefresh = ["assistant_reply", "proactive", "task_result", "deleted", "archived", "reset"]
            .contains(payload.reason)
        if needsListRefresh {
            listRevision += 1
        }
    }

    private func applySummary(_ summary: ConversationUnreadSummary) {
        assistant = summary.assistant
        conversationsTotalUnread = summary.conversations.totalUnreadCount
        conversationsUnreadCount = summary.conversations.unreadConversationCount
        conversationsActiveRunCount = summary.conversations.activeRunCount
        byConversation = Dictionary(
            summary.conversations.byConversation.map { ($0.conversationId, $0) },
            uniquingKeysWith: { _, latest in latest }
        )
        hasLoadedSummary = true
    }

    private func recomputeConversationTotals() {
        conversationsTotalUnread = byConversation.values.reduce(0) { $0 + $1.unreadCount }
        conversationsUnreadCount = byConversation.values.filter { $0.unreadCount > 0 }.count
        conversationsActiveRunCount = byConversation.values.filter(\.hasActiveRun).count
    }
}
