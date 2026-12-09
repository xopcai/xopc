import Foundation
import Observation

@MainActor
@Observable
final class ConversationsState {
    private(set) var conversations: [ConversationSummary] = []
    private(set) var childrenByConversationID: [String: SidebarTaskGroup] = [:]
    private(set) var isLoading = false
    private(set) var isLoadingMore = false
    private(set) var hasMore = false
    private(set) var errorMessage: String?
    private(set) var operatingConversationID: String?
    var searchText = ""
    var scope: ConversationHistoryScope = .recent
    private var activeScope: ConversationHistoryScope = .recent
    var assistantConversationID: String?
    var cacheScope: String? {
        didSet {
            if oldValue != cacheScope {
                pendingDeleteID = nil
                deletedIDs = []
            }
        }
    }

    private var activeSearch = ""
    private var generation = 0
    private var nextOffset = 0
    private var nextCursor: String?
    private var pendingDeleteID: String?
    private var deletedIDs: Set<String> = []

    var isAwaitingResults: Bool {
        isLoading || normalizedSearch != activeSearch || scope != activeScope
    }

    var visibleConversations: [ConversationSummary] {
        let query = normalizedSearch
        guard query == activeSearch, scope == activeScope else { return [] }
        let history = conversations.filter(isVisible)
        guard !query.isEmpty else { return history }
        var titleMatches: [ConversationSummary] = []
        var otherMatches: [ConversationSummary] = []
        for row in history {
            if row.displayName.localizedCaseInsensitiveContains(query) {
                titleMatches.append(row)
            } else {
                otherMatches.append(row)
            }
        }
        return titleMatches + otherMatches
    }

    private var normalizedSearch: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func isVisible(_ row: ConversationSummary) -> Bool {
        guard row.id != pendingDeleteID, !deletedIDs.contains(row.id), row.messageCount > 0, row.id != assistantConversationID, row.status != "archived" else { return false }
        if case .expert = activeScope {
            return row.customData?.agentSetup != true
        }
        return true
    }

    func load(using gateway: any GatewayServing) async {
        let query = normalizedSearch
        generation += 1
        let current = generation
        let requestedAt = Date.now
        if query != activeSearch || scope != activeScope {
            conversations = []
            childrenByConversationID = [:]
            nextOffset = 0
            nextCursor = nil
            hasMore = false
        }
        activeSearch = query
        activeScope = scope
        let requestedScope = scope
        if query.isEmpty, requestedScope == .recent {
            restoreCachedHistory()
        }
        isLoading = true
        isLoadingMore = false
        errorMessage = nil
        defer {
            if current == generation {
                isLoading = false
            }
        }

        do {
            let batch = try await fetchInitialHistory(query: query, scope: requestedScope, current: current, using: gateway)
            guard current == generation, !Task.isCancelled else { return }
            let rows = (batch.pinned + batch.regular).filter { !deletedIDs.contains($0.id) }
            cacheInitialSnapshot(rows: rows, batch: batch, query: query, scope: requestedScope, requestedAt: requestedAt)
            conversations = rows
            childrenByConversationID = batch.groups
            nextOffset = batch.offset
            nextCursor = batch.nextCursor
            hasMore = batch.hasMore
        } catch is CancellationError {
            return
        } catch {
            guard current == generation, !Task.isCancelled else { return }
            errorMessage = error.localizedDescription
        }
    }

    private func restoreCachedHistory() {
        if conversations.isEmpty, let cacheScope,
           let cached: ConversationPage = MobileListCache.shared.read(.conversations, scope: cacheScope)
        {
            conversations = cached.items
            childrenByConversationID = cached.childrenByConversationId ?? [:]
            nextOffset = cached.items.count
            nextCursor = cached.nextCursor
            hasMore = cached.hasMore && !cached.items.isEmpty
        }
    }

    func loadMore(using gateway: any GatewayServing) async {
        guard hasMore, !isLoading, !isLoadingMore, scope == activeScope,
              activeSearch == normalizedSearch
        else { return }
        let current = generation
        isLoadingMore = true
        defer {
            if current == generation {
                isLoadingMore = false
            }
        }
        do {
            let visibleCount = visibleConversations.count
            repeat {
                let page: ConversationPage = if let nextCursor, let mobile = try await gateway.fetchMobileConversations(
                    scope: activeScope, cursor: nextCursor, sidebar: false, excluding: assistantConversationID
                ) {
                    mobile
                } else {
                    try await gateway.fetchConversationHistory(search: activeSearch, offset: nextOffset, scope: activeScope)
                }
                guard current == generation, !Task.isCancelled else { return }
                let existing = Set(conversations.map(\.id))
                conversations.append(contentsOf: page.items.filter { !existing.contains($0.id) })
                childrenByConversationID.merge(page.childrenByConversationId ?? [:]) { _, new in new }
                nextOffset += page.items.count
                nextCursor = page.nextCursor
                hasMore = page.hasMore && !page.items.isEmpty
            } while hasMore && visibleConversations.count == visibleCount
        } catch is CancellationError {
            return
        } catch {
            guard current == generation, !Task.isCancelled else { return }
            errorMessage = error.localizedDescription
        }
    }

    func rename(_ conversation: ConversationSummary, to name: String, using gateway: any GatewayServing) async {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else { return }
        await perform(on: conversation.id) {
            try await gateway.renameConversation(id: conversation.id, name: trimmedName)
            await load(using: gateway)
        }
    }

    func archive(_ conversation: ConversationSummary, using gateway: any GatewayServing) async {
        await perform(on: conversation.id) {
            try await gateway.mutateConversation(id: conversation.id, action: .archive)
            await removeCachedConversation(conversation.id)
        }
    }

    func togglePin(_ conversation: ConversationSummary, using gateway: any GatewayServing) async {
        let action: ConversationMutation = conversation.status == "pinned" ? .unpin : .pin
        let nextStatus = action == .pin ? "pinned" : "active"
        await perform(on: conversation.id) {
            try await gateway.mutateConversation(id: conversation.id, action: action)
            if let index = conversations.firstIndex(where: { $0.id == conversation.id }) {
                conversations[index].status = nextStatus
            }
            if let cacheScope {
                MobileListCache.shared.remove(.conversations, scope: cacheScope)
                await RecentConversationsStore.shared.remove(scope: cacheScope)
            }
            await load(using: gateway)
        }
    }

    func delete(_ conversation: ConversationSummary, using gateway: any GatewayServing) async -> Bool {
        await perform(on: conversation.id) {
            let id = conversation.id
            let requestedScope = cacheScope
            pendingDeleteID = id
            defer { pendingDeleteID = nil }
            try await gateway.deleteConversation(id: id)
            if let requestedScope {
                MobileListCache.shared.remove(.conversations, scope: requestedScope)
                Task { await RecentConversationsStore.shared.removeConversation(id, scope: requestedScope) }
            }
            guard cacheScope == requestedScope else { throw CancellationError() }
            deletedIDs.insert(id)
            // Overlap one row on the next page if this row came from the separate pinned list.
            if nextCursor == nil, conversations.contains(where: { $0.id == id }) {
                nextOffset = max(0, nextOffset - 1)
            }
            conversations.removeAll { $0.id == id }
        }
    }

    private func removeCachedConversation(_ id: String) async {
        conversations.removeAll { $0.id == id }
        guard let cacheScope else { return }
        MobileListCache.shared.remove(.conversations, scope: cacheScope)
        await RecentConversationsStore.shared.removeConversation(id, scope: cacheScope)
    }

    @discardableResult
    private func perform(on id: String, operation: () async throws -> Void) async -> Bool {
        guard operatingConversationID == nil else { return false }
        operatingConversationID = id
        errorMessage = nil
        defer { operatingConversationID = nil }
        do {
            try await operation()
            return true
        } catch is CancellationError {
            return false
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }
}

private struct LoadedHistoryBatch {
    var pinned: [ConversationSummary] = []
    var regular: [ConversationSummary] = []
    var seen: Set<String> = []
    var groups: [String: SidebarTaskGroup] = [:]
    var offset = 0
    var hasMore = false
    var total = 0
    var nextCursor: String?
}

private extension ConversationsState {
    func fetchInitialHistory(
        query: String,
        scope: ConversationHistoryScope,
        current: Int,
        using gateway: any GatewayServing
    ) async throws -> LoadedHistoryBatch {
        var batch = LoadedHistoryBatch()
        if query.isEmpty {
            if let page = try await gateway.fetchMobileConversations(
                scope: scope, cursor: nil, sidebar: false, excluding: assistantConversationID
            ) {
                batch.regular = page.items
                batch.groups = page.childrenByConversationId ?? [:]
                batch.offset = page.items.count
                batch.hasMore = page.hasMore
                batch.total = page.total
                batch.nextCursor = page.nextCursor
                return batch
            }
            try await fetchPinnedRows(scope: scope, current: current, into: &batch, using: gateway)
            guard current == generation, !Task.isCancelled else { return batch }
        }
        try await fetchRegularPages(query: query, scope: scope, current: current, into: &batch, using: gateway)
        return batch
    }

    func fetchPinnedRows(
        scope: ConversationHistoryScope,
        current: Int,
        into batch: inout LoadedHistoryBatch,
        using gateway: any GatewayServing
    ) async throws {
        var offset = 0
        while true {
            let page = try await gateway.fetchPinnedConversationHistory(offset: offset, scope: scope)
            guard current == generation, !Task.isCancelled else { return }
            for item in page.items where item.status == "pinned" && batch.seen.insert(item.id).inserted {
                batch.pinned.append(item)
            }
            batch.groups.merge(page.childrenByConversationId ?? [:]) { _, new in new }
            offset += page.items.count
            guard page.hasMore, !page.items.isEmpty else { break }
        }
    }

    func fetchRegularPages(
        query: String,
        scope: ConversationHistoryScope,
        current: Int,
        into batch: inout LoadedHistoryBatch,
        using gateway: any GatewayServing
    ) async throws {
        repeat {
            let page = try await gateway.fetchConversationHistory(search: query, offset: batch.offset, scope: scope)
            guard current == generation, !Task.isCancelled else { return }
            if batch.offset == 0 {
                batch.total = page.total
            }
            for item in page.items where batch.seen.insert(item.id).inserted {
                batch.regular.append(item)
            }
            batch.groups.merge(page.childrenByConversationId ?? [:]) { _, new in new }
            batch.offset += page.items.count
            batch.hasMore = page.hasMore && !page.items.isEmpty
        } while batch.hasMore && !batch.regular.contains(where: isVisible)
    }

    func cacheInitialSnapshot(
        rows: [ConversationSummary],
        batch: LoadedHistoryBatch,
        query: String,
        scope: ConversationHistoryScope,
        requestedAt: Date
    ) {
        guard query.isEmpty, scope == .recent, let cacheScope else { return }
        let snapshot = ConversationPage(
            items: rows,
            total: max(batch.total, rows.count),
            hasMore: batch.hasMore,
            childrenByConversationId: batch.groups.isEmpty ? nil : batch.groups,
            nextCursor: batch.nextCursor
        )
        MobileListCache.shared.write(snapshot, to: .conversations, scope: cacheScope, requestedAt: requestedAt)
    }
}
