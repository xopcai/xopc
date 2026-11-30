import Foundation
import Observation

struct PersonalReadTarget: Hashable {
    let conversationID: String
    let transcriptID: String
    let lastSeq: Int
}

struct InAppMessageBannerItem: Equatable, Identifiable, Sendable {
    let id: String
    let conversationID: String
    let domain: String
    let title: String
    let previewText: String
    let unreadCount: Int
}

@MainActor
@Observable
final class ConversationUnreadState {
    private var accountScope: String?
    private(set) var ada: ConversationUnreadItem?
    private(set) var conversationsTotalUnread = 0
    private(set) var conversationsUnreadCount = 0
    private(set) var conversationsActiveRunCount = 0
    private(set) var byConversation: [String: ConversationUnreadItem] = [:]
    private(set) var activeBanner: InAppMessageBannerItem?
    private(set) var listRevision = 0
    private var bannerDismissTask: Task<Void, Never>?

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

    func unreadSnapshot(for conversationID: String, using configuration: GatewayConfiguration) -> PersonalUnreadSnapshot? {
        guard ComposerDraftStore.accountScope(configuration) == accountScope else { return nil }
        if ada?.conversationId == conversationID { return ada?.asPersonalUnreadSnapshot }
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
        dismissBanner()
    }

    func dismissBanner() {
        bannerDismissTask?.cancel()
        bannerDismissTask = nil
        activeBanner = nil
    }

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
            if activeBanner?.conversationID == current.conversationId { dismissBanner() }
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
                if accountScope == scope { ada = previous }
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
            if existing.hasActiveRun {
                byConversation[conversationID] = existing
            } else {
                byConversation.removeValue(forKey: conversationID)
            }
            recomputeConversationTotals()
        }
        if activeBanner?.conversationID == conversationID { dismissBanner() }
        do {
            let confirmed = try await GatewayClient(configuration: configuration)
                .markConversationRead(conversationID: conversationID, transcriptID: transcriptID, lastSeq: lastSeq)
            guard !Task.isCancelled, accountScope == scope else { return }
            if let confirmed {
                let activeRun = byConversation[conversationID]?.hasActiveRun ?? false
                if confirmed.unreadCount > 0 || activeRun {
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
        let scope = ComposerDraftStore.accountScope(configuration)
        guard accountScope == scope else { return }
        let previousMap = byConversation
        let previousTotal = conversationsTotalUnread
        let previousUnreadConvCount = conversationsUnreadCount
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
        if activeBanner?.domain == "conversations" { dismissBanner() }
        do {
            let summary = try await GatewayClient(configuration: configuration).markAllOrdinaryConversationsRead()
            guard !Task.isCancelled, accountScope == scope else { return }
            applySummary(summary)
        } catch {
            if accountScope == scope {
                byConversation = previousMap
                conversationsTotalUnread = previousTotal
                conversationsUnreadCount = previousUnreadConvCount
            }
        }
    }

    func applyRealtimeEvent(
        _ event: RunStreamEvent,
        using configuration: GatewayConfiguration,
        adaConversationID: String?,
        viewedAda: PersonalReadTarget?,
        viewedSession: PersonalReadTarget?,
        suppressBanner: Bool
    ) {
        reset(for: configuration)
        if event.name == "run.started" || event.name == "run.completed" {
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
                if item.unreadCount > 0 || item.hasActiveRun {
                    byConversation[cid] = item
                } else {
                    byConversation.removeValue(forKey: cid)
                }
                recomputeConversationTotals()
            }
            return
        }

        guard event.name == "session.unread.updated", let payload = event.sessionUnread else { return }
        let isIncomingNewMessage = ["assistant_reply", "proactive", "task_result"].contains(payload.reason)
            && payload.unreadCount > 0

        if payload.domain == "ada" {
            let activeRun = ada?.hasActiveRun ?? false
            ada = ConversationUnreadItem(
                conversationId: payload.conversationId,
                transcriptId: payload.transcriptId,
                lastSeq: payload.lastSeq,
                unreadCount: payload.unreadCount,
                hasActiveRun: activeRun
            )
            let isViewingAda = viewedAda?.conversationID == payload.conversationId
            if isViewingAda || payload.unreadCount == 0 {
                if activeBanner?.conversationID == payload.conversationId { dismissBanner() }
            } else if isIncomingNewMessage, !suppressBanner {
                showBanner(from: payload)
            }
        } else if payload.domain == "conversations" {
            if payload.conversationId.isEmpty && payload.reason == "marked_read" {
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
                if activeBanner?.domain == "conversations" { dismissBanner() }
                return
            }

            let activeRun = byConversation[payload.conversationId]?.hasActiveRun ?? false
            if payload.reason == "deleted" || payload.reason == "archived" {
                byConversation.removeValue(forKey: payload.conversationId)
            } else if payload.unreadCount > 0 || activeRun {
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
            listRevision += 1

            let isViewingSession = viewedSession?.conversationID == payload.conversationId
            if isViewingSession || payload.unreadCount == 0 {
                if activeBanner?.conversationID == payload.conversationId { dismissBanner() }
            } else if isIncomingNewMessage, !suppressBanner {
                showBanner(from: payload)
            }
        }
    }

    private func applySummary(_ summary: ConversationUnreadSummary) {
        ada = summary.ada
        conversationsTotalUnread = summary.conversations.totalUnreadCount
        conversationsUnreadCount = summary.conversations.unreadConversationCount
        conversationsActiveRunCount = summary.conversations.activeRunCount
        byConversation = Dictionary(uniqueKeysWithValues: summary.conversations.byConversation.map { ($0.conversationId, $0) })
    }

    private func recomputeConversationTotals() {
        conversationsTotalUnread = byConversation.values.reduce(0) { $0 + $1.unreadCount }
        conversationsUnreadCount = byConversation.values.filter { $0.unreadCount > 0 }.count
        conversationsActiveRunCount = byConversation.values.filter(\.hasActiveRun).count
    }

    private func showBanner(from payload: SessionUnreadEvent) {
        let previewText = payload.preview?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let title = payload.preview?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let displayTitle = title.isEmpty ? (payload.domain == "ada" ? "Ada" : "新消息") : title
        let displayBody = previewText.isEmpty ? "收到一条新消息" : previewText
        let banner = InAppMessageBannerItem(
            id: "\(payload.conversationId):\(payload.lastSeq):\(payload.unreadCount)",
            conversationID: payload.conversationId,
            domain: payload.domain,
            title: displayTitle,
            previewText: displayBody,
            unreadCount: payload.unreadCount
        )
        activeBanner = banner
        bannerDismissTask?.cancel()
        bannerDismissTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(3.5)) } catch { return }
            guard !Task.isCancelled else { return }
            if self?.activeBanner?.id == banner.id {
                self?.activeBanner = nil
            }
        }
    }
}

@MainActor
@Observable
final class PersonalAgentState {
    private(set) var record: PersonalAgentRecord?
    private(set) var isLoading = false
    private(set) var isOpening = false
    private(set) var errorMessage: String?
    private var generation = 0
    private var accountScope: String?
    private var unreadScope: String?
    private var unreadSnapshot: PersonalUnreadSnapshot?

    func record(using configuration: GatewayConfiguration) -> PersonalAgentRecord? {
        ComposerDraftStore.accountScope(configuration) == accountScope ? record : nil
    }

    func unread(using configuration: GatewayConfiguration) -> PersonalUnreadSnapshot? {
        guard ComposerDraftStore.accountScope(configuration) == unreadScope else { return nil }
        return unreadSnapshot
    }

    func refreshUnread(using configuration: GatewayConfiguration, viewed: PersonalReadTarget?) async {
        let scope = ComposerDraftStore.accountScope(configuration)
        if scope != unreadScope {
            unreadScope = scope
            unreadSnapshot = nil
        }
        let gateway = GatewayClient(configuration: configuration)
        do {
            let snapshot = try await gateway.fetchPersonalUnread()
            guard !Task.isCancelled, unreadScope == scope else { return }
            unreadSnapshot = snapshot
            guard let snapshot, snapshot.unreadCount > 0, let viewed, viewed.lastSeq > 0,
                  viewed.conversationID == snapshot.conversationId,
                  viewed.transcriptID == snapshot.transcriptId else { return }
            let confirmed = try await gateway.markPersonalRead(transcriptID: snapshot.transcriptId,
                                                               lastSeq: min(snapshot.lastSeq, viewed.lastSeq))
            guard !Task.isCancelled, unreadScope == scope else { return }
            unreadSnapshot = confirmed
        } catch {
            // Keep the last server-confirmed count until the next refresh.
        }
    }

    func applyProfile(_ updated: PersonalAgentRecord, using configuration: GatewayConfiguration) {
        guard !isOpening, ComposerDraftStore.accountScope(configuration) == accountScope else { return }
        generation += 1
        isLoading = false
        errorMessage = nil
        record = updated
    }

    func refresh(using configuration: GatewayConfiguration) async {
        let scope = ComposerDraftStore.accountScope(configuration)
        if scope != accountScope {
            accountScope = scope
            record = nil
            isOpening = false
        }
        guard !isOpening else { return }
        generation += 1
        let current = generation
        errorMessage = nil
        isLoading = true
        defer {
            if current == generation {
                isLoading = false
            }
        }
        do {
            let result = try await GatewayClient(configuration: configuration).fetchPersonalAgent()
            guard current == generation, !Task.isCancelled else { return }
            record = result
        } catch is CancellationError {
            return
        } catch {
            guard current == generation, !Task.isCancelled else { return }
            errorMessage = error.localizedDescription
        }
    }

    func open(using configuration: GatewayConfiguration) async -> PersonalAgentRecord? {
        guard !isOpening else { return nil }
        if ComposerDraftStore.accountScope(configuration) == accountScope, let record, record.isReady {
            return record
        }
        generation += 1
        let current = generation
        accountScope = ComposerDraftStore.accountScope(configuration)
        isOpening = true
        isLoading = false
        errorMessage = nil
        defer {
            if current == generation {
                isOpening = false
            }
        }
        do {
            let result = try await GatewayClient(configuration: configuration).createPersonalAgent()
            guard current == generation, !Task.isCancelled else { return nil }
            record = result
            return result
        } catch is CancellationError {
            return nil
        } catch {
            guard current == generation else { return nil }
            errorMessage = error.localizedDescription
            return nil
        }
    }
}
