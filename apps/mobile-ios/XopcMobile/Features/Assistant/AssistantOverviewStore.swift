import Foundation
import Observation
import SwiftUI

struct AssistantPendingItem: Decodable, Identifiable, Sendable {
    struct Prepared: Decodable, Sendable { let preparedDraft: String? }
    struct Proposal: Decodable, Sendable { let kind: String; let label: String }

    let id: String
    let title: String
    let summary: String
    let preparedPayload: Prepared?
    let proposedAction: Proposal?

    var requiresApproval: Bool {
        preparedPayload?.preparedDraft?.isEmpty == false || proposedAction.map { $0.kind != "acknowledge" } == true
    }
}

private struct AssistantPendingPage: Decodable { let items: [AssistantPendingItem] }

struct AssistantOverviewWork: Decodable, Identifiable, Sendable {
    let id: String
    let title: String
    let phase: String
    let operationalState: String?
    let updatedAt: Double
    let attention: Attention?
    let presentation: Presentation?

    struct Attention: Decodable, Sendable { let kind: String }
    struct Presentation: Decodable, Sendable { let status: String }

    var requiresAttention: Bool {
        let current = presentation?.status ?? operationalState ?? phase
        return attention != nil || ["needsUser", "review", "needs_user", "waiting_for_user", "blocked", "failed"].contains(current)
    }

    var isWorking: Bool {
        guard phase != "closed", !requiresAttention else { return false }
        let current = presentation?.status ?? operationalState ?? phase
        return ["allocating", "queued", "running", "verifying", "waiting", "in_progress"].contains(current)
    }

    var status: LocalizedStringKey {
        let current = presentation?.status ?? operationalState ?? phase
        if current == "review" {
            return "等待验收"
        }
        if current == "failed" {
            return "执行失败"
        }
        if requiresAttention {
            return "需要你处理"
        }
        return switch current {
        case "allocating": "正在分配"
        case "captured", "backlog": "待规划"
        case "ready": "等待开始"
        case "queued": "排队中"
        case "running", "active", "in_progress": "进行中"
        case "verifying": "验证中"
        case "waiting": "等待条件"
        case "paused": "已暂停"
        case "completed", "done": "已完成"
        case "ended", "closed": "已结束"
        case "cancelled": "已取消"
        default: "待处理"
        }
    }
}

struct AssistantOverviewWorkPage: Decodable, Sendable {
    let current: [AssistantOverviewWork]
    let items: [AssistantOverviewWork]
    let total: Int
    let inboxPendingCount: Int?
}

struct AssistantOverviewDelivery: Decodable, Identifiable, Sendable {
    struct Task: Decodable, Sendable { let id: String; let title: String; let conversationId: String? }
    struct Artifact: Decodable, Sendable {
        let artifactId: String
        let title: String
        let mimeType: String?
        let sizeBytes: Int?
        let workspaceRelativePath: String?
        let uri: String?
        let availability: String?

        var attachment: HistoryAttachment? {
            guard availability == "available" else { return nil }
            let managed = uri.flatMap(ChatMessageLink.resolve)
            let isFile = switch managed {
            case .managedFile: true
            default: false
            }
            guard workspaceRelativePath != nil || isFile || uri?.hasPrefix("media://") == true
                || uri?.hasPrefix("xopc-file-version:") == true else { return nil }
            return HistoryAttachment(mediaID: artifactId, type: nil, name: title, mimeType: mimeType, size: sizeBytes,
                                     uri: uri, duration: nil, workspaceRelativePath: workspaceRelativePath, extractedText: nil)
        }
    }

    let id: String
    let task: Task?
    let artifact: Artifact?
    let reference: HistoryProductReference?
}

struct AssistantOverviewDeliveryPage: Decodable, Sendable {
    let items: [AssistantOverviewDelivery]
    let nextOffset: Int?
}

extension GatewayClient {
    private func assistantOverviewPayload<T: Decodable>(path: String, query: [URLQueryItem] = []) async throws -> T {
        let envelope: GatewayEnvelope<T> = try await request(path: path, queryItems: query)
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("无法读取助理概览"))
        }
        return payload
    }

    func assistantOverviewWork(offset: Int, limit: Int = 10) async throws -> AssistantOverviewWorkPage {
        try await assistantOverviewPayload(path: "/api/assistant/activity", query: [
            .init(name: "view", value: "work"), .init(name: "limit", value: String(limit)),
            .init(name: "offset", value: String(offset))
        ])
    }

    func assistantOverviewDeliveries(offset: Int) async throws -> AssistantOverviewDeliveryPage {
        let page: AssistantOverviewDeliveryPage = try await assistantOverviewPayload(path: "/api/assistant/activity", query: [
            .init(name: "view", value: "deliverables"), .init(name: "limit", value: "15"),
            .init(name: "offset", value: String(offset))
        ])
        if let next = page.nextOffset, next <= offset {
            throw GatewayClientError.invalidResponse
        }
        return page
    }

    func assistantOverviewSchedules() async throws -> [AutomationRecord] {
        try await assistantOverviewPayload(path: "/api/assistant/schedules")
    }

    func assistantPendingItems() async throws -> [AssistantPendingItem] {
        let page: AssistantPendingPage = try await assistantOverviewPayload(
            path: "/api/proactive/inbox", query: [URLQueryItem(name: "limit", value: "100")]
        )
        return page.items
    }

    func resolveAssistantPendingItem(id: String, action: String) async throws {
        let body = try encoder.encode(["action": action, "idempotencyKey": "ada-inbox:\(action):\(id)"])
        let _: IgnoredResponse = try await request(path: "/api/proactive/inbox/\(pathSegment(id))/act", method: "POST", body: body)
    }
}

@MainActor
@Observable
final class AssistantOverviewStore {
    var current: [AssistantOverviewWork] = []
    var history: [AssistantOverviewWork] = []
    var total = 0
    var workLoaded = false
    var workLoading = false
    var workError = false
    var pendingItems: [AssistantPendingItem] = []
    var pendingLoaded = false
    var pendingBusy = false
    var pendingError: String?

    var following: ProactiveFollowingSnapshot?
    var promotions: [ProactiveAutonomyPromotion] = []
    var schedules: [AutomationRecord]?
    var focusRules: [ProactiveFocusRule] = []
    var followingLoaded = false
    var followingLoading = false
    var scheduleLoading = false
    var focusRulesLoading = false
    var followingError = false
    var scheduleError = false
    var focusRulesError = false
    var busyItemIDs: Set<String> = []
    var actionNotice: String?
    var actionError: String?

    var deliveries: [AssistantOverviewDelivery] = []
    var nextDelivery: Int?
    var deliveryLoaded = false
    var deliveryLoadingOffset: Int?
    var deliveryRetryReset: Bool?

    var isFollowingInitialLoading: Bool {
        !followingLoaded && (followingLoading || scheduleLoading || focusRulesLoading)
    }

    func taskAttentionCount(fallback: Int) -> Int {
        pendingItems.count + AssistantOverviewMetrics.taskAttentionCount(
            current: current,
            workLoaded: workLoaded,
            fallbackAttention: fallback
        )
    }

    var followingBadgeCount: Int {
        AssistantOverviewMetrics.followingBadgeCount(
            following: following,
            promotions: promotions,
            schedules: schedules
        )
    }

    func refreshAll(configuration: GatewayConfiguration) async {
        async let work: Void = loadWork(reset: true, configuration: configuration)
        async let follow: Void = refreshFollowing(configuration: configuration)
        async let pending: Void = refreshPending(configuration: configuration)
        _ = await (work, follow, pending)
    }

    func refreshPending(configuration: GatewayConfiguration) async {
        guard !pendingBusy else { return }
        pendingBusy = true
        defer { pendingBusy = false }
        await loadPending(client: GatewayClient(configuration: configuration))
    }

    func resolvePending(_ item: AssistantPendingItem, action: String, configuration: GatewayConfiguration) async {
        guard !pendingBusy else { return }
        pendingBusy = true
        defer { pendingBusy = false }
        let client = GatewayClient(configuration: configuration)
        do {
            try await client.resolveAssistantPendingItem(id: item.id, action: action)
            pendingItems.removeAll { $0.id == item.id }
            await loadPending(client: client)
        } catch {
            let message = error.localizedDescription
            await loadPending(client: client)
            pendingError = message
        }
    }

    private func loadPending(client: GatewayClient) async {
        do {
            pendingItems = try await client.assistantPendingItems()
            pendingLoaded = true
            pendingError = nil
        } catch is CancellationError {} catch { pendingError = error.localizedDescription }
    }

    func refreshFollowing(configuration: GatewayConfiguration) async {
        actionError = nil
        async let followingTask: Void = loadFollowingAndPromotions(configuration: configuration)
        async let schedulesTask: Void = loadSchedules(configuration: configuration)
        async let focusTask: Void = loadFocusRules(configuration: configuration)
        _ = await (followingTask, schedulesTask, focusTask)
        followingLoaded = true
    }

    func loadWork(reset: Bool, configuration: GatewayConfiguration) async {
        guard !workLoading else { return }
        workLoading = true
        defer { workLoading = false }
        do {
            let page = try await GatewayClient(configuration: configuration)
                .assistantOverviewWork(offset: reset ? 0 : history.count)
            try Task.checkCancellation()
            current = page.current
            history = reset ? page.items : history + page.items.filter { item in !history.contains { $0.id == item.id } }
            total = page.total
            workError = false
            workLoaded = true
        } catch is CancellationError {} catch {
            workError = true
        }
    }

    func loadFollowingAndPromotions(configuration: GatewayConfiguration) async {
        guard !followingLoading else { return }
        followingLoading = true
        defer { followingLoading = false }
        let client = GatewayClient(configuration: configuration)
        do {
            async let followingRequest = client.fetchProactiveFollowing()
            async let promotionsRequest = client.fetchAutonomyPromotions(status: "pending")
            let (snapshot, promoItems) = try await (followingRequest, promotionsRequest)
            try Task.checkCancellation()
            following = snapshot
            promotions = promoItems.filter { $0.status == "pending" }
            followingError = false
        } catch is CancellationError {} catch {
            followingError = true
        }
    }

    func loadSchedules(configuration: GatewayConfiguration) async {
        guard !scheduleLoading else { return }
        scheduleLoading = true
        defer { scheduleLoading = false }
        do {
            let items = try await GatewayClient(configuration: configuration).assistantOverviewSchedules()
            try Task.checkCancellation()
            schedules = items.sorted {
                let left = $0.state?.nextRunAtMs ?? .max
                let right = $1.state?.nextRunAtMs ?? .max
                return left == right ? $0.updatedAtMs > $1.updatedAtMs : left < right
            }
            scheduleError = false
        } catch is CancellationError {} catch {
            scheduleError = true
        }
    }

    func loadFocusRules(configuration: GatewayConfiguration) async {
        guard !focusRulesLoading else { return }
        focusRulesLoading = true
        defer { focusRulesLoading = false }
        do {
            let items = try await GatewayClient(configuration: configuration).fetchFocusRules()
            try Task.checkCancellation()
            focusRules = items
            focusRulesError = false
        } catch is CancellationError {} catch {
            focusRulesError = true
        }
    }

    func loadDeliveries(reset: Bool, configuration: GatewayConfiguration) async {
        guard deliveryLoadingOffset == nil, let offset = reset ? 0 : nextDelivery else { return }
        deliveryLoadingOffset = offset
        deliveryRetryReset = nil
        defer { deliveryLoadingOffset = nil }
        do {
            let page = try await GatewayClient(configuration: configuration).assistantOverviewDeliveries(offset: offset)
            try Task.checkCancellation()
            deliveries = reset ? page.items : deliveries + page.items.filter { item in !deliveries.contains { $0.id == item.id } }
            nextDelivery = page.nextOffset
            deliveryLoaded = true
        } catch is CancellationError {} catch {
            deliveryRetryReset = reset
        }
    }

    func acceptPromotion(_ promotion: ProactiveAutonomyPromotion, configuration: GatewayConfiguration) async {
        await performMutation(key: "promo:\(promotion.id)") {
            try await GatewayClient(configuration: configuration).acceptAutonomyPromotion(id: promotion.id)
            async let refreshFollow: Void = self.loadFollowingAndPromotions(configuration: configuration)
            async let refreshRules: Void = self.loadFocusRules(configuration: configuration)
            _ = await (refreshFollow, refreshRules)
        }
    }

    func dismissPromotion(_ promotion: ProactiveAutonomyPromotion, configuration: GatewayConfiguration) async {
        await performMutation(key: "promo:\(promotion.id)") {
            try await GatewayClient(configuration: configuration).dismissAutonomyPromotion(id: promotion.id)
            await self.loadFollowingAndPromotions(configuration: configuration)
        }
    }

    func toggleRecurring(_ item: ProactiveRecurringFollowUp, configuration: GatewayConfiguration) async {
        let nextStatus = item.isPaused ? "active" : "paused"
        await performMutation(key: "recurring:\(item.id)") {
            try await GatewayClient(configuration: configuration)
                .updateRecurringAttention(id: item.id, revision: item.revision, status: nextStatus)
            await self.loadFollowingAndPromotions(configuration: configuration)
        }
    }

    func stopRecurring(_ item: ProactiveRecurringFollowUp, configuration: GatewayConfiguration) async {
        await performMutation(key: "recurring:\(item.id)") {
            try await GatewayClient(configuration: configuration)
                .updateRecurringAttention(id: item.id, revision: item.revision, status: "completed")
            await self.loadFollowingAndPromotions(configuration: configuration)
        }
    }

    func toggleSchedule(_ schedule: AutomationRecord, configuration: GatewayConfiguration) async {
        await performMutation(key: "schedule:\(schedule.id)") {
            try await GatewayClient(configuration: configuration).updateAssistantScheduleEnabled(
                id: schedule.id,
                enabled: !schedule.enabled,
                expectedRevision: schedule.updatedAtMs
            )
            await self.loadSchedules(configuration: configuration)
        }
    }

    func runScheduleNow(_ schedule: AutomationRecord, configuration: GatewayConfiguration, locale: Locale) async {
        await performMutation(key: "schedule:\(schedule.id)") {
            try await GatewayClient(configuration: configuration).runAssistantScheduleNow(id: schedule.id)
            self.actionNotice = AppLocalization.resolve("assistant_overview_schedule_run_triggered", locale: locale)
            await self.loadSchedules(configuration: configuration)
        }
    }

    func toggleFocusRule(_ rule: ProactiveFocusRule, configuration: GatewayConfiguration) async {
        await performMutation(key: "focus:\(rule.id)") {
            try await GatewayClient(configuration: configuration).updateFocusRule(
                id: rule.id,
                enabled: !rule.enabled,
                expectedRevision: rule.revision
            )
            await self.loadFocusRules(configuration: configuration)
        }
    }

    func deleteFocusRule(_ rule: ProactiveFocusRule, configuration: GatewayConfiguration) async {
        await performMutation(key: "focus:\(rule.id)") {
            try await GatewayClient(configuration: configuration).deleteFocusRule(id: rule.id)
            await self.loadFocusRules(configuration: configuration)
        }
    }

    private func performMutation(key: String, operation: () async throws -> Void) async {
        guard !busyItemIDs.contains(key) else { return }
        busyItemIDs.insert(key)
        actionError = nil
        actionNotice = nil
        defer { busyItemIDs.remove(key) }
        do {
            try await operation()
        } catch is CancellationError {} catch {
            actionError = error.localizedDescription
        }
    }
}
