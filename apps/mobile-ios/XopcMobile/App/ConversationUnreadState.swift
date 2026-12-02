import Foundation
import Observation

@MainActor
@Observable
final class ConversationUnreadState {
    private var accountScope: String?
    private(set) var ada: ConversationUnreadItem?
    private(set) var conversationsTotalUnread = 0
    private(set) var conversationsUnreadCount = 0
    private(set) var conversationsActiveRunCount = 0
    private(set) var byConversation: [String: ConversationUnreadItem] = [:]
    private(set) var hasLoadedSummary = false
    private(set) var listRevision = 0
    private(set) var spacesSyncRevision = 0

    func adaItem(using configuration: GatewayConfiguration) -> ConversationUnreadItem? {
        ComposerDraftStore.accountScope(configuration) == accountScope ? ada : nil
    }

    func conversationsTotal(using configuration: GatewayConfiguration) -> Int {
        ComposerDraftStore.accountScope(configuration) == accountScope ? conversationsTotalUnread : 0
    }

    func conversationsWorking(using configuration: GatewayConfiguration) -> Bool {
        ComposerDraftStore.accountScope(configuration) == accountScope && conversationsActiveRunCount > 0
    }

    func adaWorking(using configuration: GatewayConfiguration) -> Bool {
        ComposerDraftStore.accountScope(configuration) == accountScope && (ada?.hasActiveRun ?? false)
    }

    func itemsByConversation(using configuration: GatewayConfiguration) -> [String: ConversationUnreadItem] {
        ComposerDraftStore.accountScope(configuration) == accountScope ? byConversation : [:]
    }

    func hasSummary(using configuration: GatewayConfiguration) -> Bool {
        ComposerDraftStore.accountScope(configuration) == accountScope && hasLoadedSummary
    }

    func unreadSnapshot(for conversationID: String, using configuration: GatewayConfiguration) -> PersonalUnreadSnapshot? {
        guard ComposerDraftStore.accountScope(configuration) == accountScope else { return nil }
        if ada?.conversationId == conversationID {
            return ada?.asPersonalUnreadSnapshot
        }
        return byConversation[conversationID]?.asPersonalUnreadSnapshot
    }

    func reset(for configuration: GatewayConfiguration) {
        let scope = ComposerDraftStore.accountScope(configuration)
        guard scope != accountScope else { return }
        accountScope = scope
        ada = nil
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
        viewedAda: PersonalReadTarget?,
        viewedSession: PersonalReadTarget?
    ) async {
        reset(for: configuration)
        let scope = ComposerDraftStore.accountScope(configuration)
        let gateway = GatewayClient(configuration: configuration)
        do {
            let summary = try await gateway.fetchUnreadSummary()
            guard !Task.isCancelled, accountScope == scope else { return }
            applySummary(summary)
            await acknowledgeIfViewed(using: configuration, scope: scope, viewedAda: viewedAda, viewedSession: viewedSession)
        } catch {
            // Keep the last confirmed snapshot until the next refresh.
        }
    }

    func acknowledgeIfViewed(
        using configuration: GatewayConfiguration,
        viewedAda: PersonalReadTarget?,
        viewedSession: PersonalReadTarget?
    ) async {
        let scope = ComposerDraftStore.accountScope(configuration)
        guard accountScope == scope else { return }
        await acknowledgeIfViewed(using: configuration, scope: scope, viewedAda: viewedAda, viewedSession: viewedSession)
    }

    private func acknowledgeIfViewed(
        using configuration: GatewayConfiguration,
        scope: String,
        viewedAda: PersonalReadTarget?,
        viewedSession: PersonalReadTarget?
    ) async {
        let gateway = GatewayClient(configuration: configuration)
        if let viewed = viewedAda, viewed.lastSeq > 0, let current = ada,
           current.unreadCount > 0,
           current.conversationId == viewed.conversationID,
           current.transcriptId == viewed.transcriptID
        {
            let targetSeq = min(current.lastSeq, viewed.lastSeq)
            let previous = current
            if targetSeq >= current.lastSeq {
                ada = ConversationUnreadItem(
                    conversationId: current.conversationId,
                    transcriptId: current.transcriptId,
                    lastSeq: current.lastSeq,
                    unreadCount: 0,
                    hasActiveRun: current.hasActiveRun
                )
            }
            do {
                let confirmed = try await gateway.markPersonalRead(transcriptID: current.transcriptId, lastSeq: targetSeq)
                guard !Task.isCancelled, accountScope == scope else { return }
                if let confirmed {
                    ada = ConversationUnreadItem(
                        conversationId: confirmed.conversationId,
                        transcriptId: confirmed.transcriptId,
                        lastSeq: confirmed.lastSeq,
                        unreadCount: confirmed.unreadCount,
                        hasActiveRun: ada?.hasActiveRun ?? false
                    )
                }
            } catch {
                if accountScope == scope {
                    ada = previous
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

    func markAllOrdinaryRead(using configuration: GatewayConfiguration) async {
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
            guard !Task.isCancelled, accountScope == scope else { return }
            applySummary(summary)
        } catch {
            if accountScope == scope {
                byConversation = previousMap
                conversationsTotalUnread = previousTotal
                conversationsUnreadCount = previousUnreadConvCount
                hasLoadedSummary = previousHasLoadedSummary
            }
        }
    }

    func applyRealtimeEvent(
        _ event: RunStreamEvent,
        using configuration: GatewayConfiguration,
        adaConversationID: String?
    ) {
        reset(for: configuration)
        switch event.name {
        case "run.started", "run.completed":
            applyRunState(event, adaConversationID: adaConversationID)
        case "session.unread.updated":
            guard let payload = event.sessionUnread else { return }
            switch payload.domain {
            case "ada": applyAdaUnread(payload)
            case "conversations": applyOrdinaryUnread(payload)
            default: break
            }
        case "spaces.layout.updated":
            spacesSyncRevision &+= 1
        case let name where name.hasPrefix("local_app."):
            spacesSyncRevision &+= 1
        default:
            break
        }
    }

    private func applyRunState(_ event: RunStreamEvent, adaConversationID: String?) {
        guard let cid = event.conversationId, !cid.isEmpty else { return }
        let active = event.name == "run.started"
        if cid == adaConversationID || cid == ada?.conversationId {
            ada = ConversationUnreadItem(
                conversationId: cid,
                transcriptId: ada?.transcriptId ?? "",
                lastSeq: ada?.lastSeq ?? 0,
                unreadCount: ada?.unreadCount ?? 0,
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

    private func applyAdaUnread(_ payload: SessionUnreadEvent) {
        let activeRun = ada?.hasActiveRun ?? false
        ada = ConversationUnreadItem(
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
        ada = summary.ada
        conversationsTotalUnread = summary.conversations.totalUnreadCount
        conversationsUnreadCount = summary.conversations.unreadConversationCount
        conversationsActiveRunCount = summary.conversations.activeRunCount
        byConversation = Dictionary(uniqueKeysWithValues: summary.conversations.byConversation.map { ($0.conversationId, $0) })
        hasLoadedSummary = true
    }

    private func recomputeConversationTotals() {
        conversationsTotalUnread = byConversation.values.reduce(0) { $0 + $1.unreadCount }
        conversationsUnreadCount = byConversation.values.filter { $0.unreadCount > 0 }.count
        conversationsActiveRunCount = byConversation.values.filter(\.hasActiveRun).count
    }
}
