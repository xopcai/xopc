import Foundation

@MainActor
final class ChatSidebarStore: ObservableObject {
    @Published var groupBy: SidebarGroupBy = SidebarPreferencesStore.readGroupBy()
    @Published var sortBy: SidebarSortBy = SidebarPreferencesStore.readSortBy()
    @Published var filter: SidebarSessionFilter = SidebarPreferencesStore.readFilter()
    @Published var archivedOnly = false
    @Published var collapseState = SidebarProjectCollapseState()
    @Published var inboxCollapsed = false
    @Published var pinnedExpanded = false

    @Published var projectGroups: [SidebarProjectGroup] = []
    @Published var inboxSessions: [ConversationSummary] = []
    @Published var pinnedSessions: [ConversationSummary] = []
    @Published var projectNames: [String: String] = [:]
    @Published var layouts: [String: SidebarLayoutEntry] = [:]
    @Published var expandedProjectIDs: Set<String> = []
    @Published var loadingProjectIDs: Set<String> = []
    @Published var projectsLoading = false
    @Published var projectsError = false

    @Published var archivedConversations: [ConversationSummary] = []
    @Published var archivedNextOffset: Int?
    @Published var archivedLoading = false
    @Published var archivedError = false

    private var currentScope = ""
    private var projectsRequestID: UUID?
    private var archivedRequestID: UUID?

    func configure(scope: String) {
        guard currentScope != scope else { return }
        currentScope = scope
        collapseState = SidebarPreferencesStore.readCollapseState(scope: scope)
        resetLoadedData()
    }

    func resetLoadedData() {
        projectsRequestID = nil
        archivedRequestID = nil
        projectGroups = []
        inboxSessions = []
        pinnedSessions = []
        projectNames = [:]
        layouts = [:]
        expandedProjectIDs = []
        loadingProjectIDs = []
        projectsLoading = false
        projectsError = false
        archivedConversations = []
        archivedNextOffset = nil
        archivedLoading = false
        archivedError = false
        archivedOnly = false
        pinnedExpanded = false
    }

    func setGroupBy(_ next: SidebarGroupBy) {
        guard groupBy != next else { return }
        groupBy = next
        SidebarPreferencesStore.writeGroupBy(next)
        if archivedOnly {
            archivedOnly = false
        }
    }

    func setSortBy(_ next: SidebarSortBy) {
        guard sortBy != next else { return }
        sortBy = next
        SidebarPreferencesStore.writeSortBy(next)
        projectGroups = SidebarOrdering.orderProjectGroups(projectGroups, sortBy: next, layouts: layouts)
        inboxSessions = orderedInbox(inboxSessions)
    }

    func setArchivedOnly(_ next: Bool) {
        guard archivedOnly != next else { return }
        archivedOnly = next
    }

    func setFilter(_ next: SidebarSessionFilter) {
        guard filter != next else { return }
        filter = next
        SidebarPreferencesStore.writeFilter(next)
        expandedProjectIDs = []
        archivedNextOffset = nil
    }

    func isProjectCollapsed(_ projectID: String, index: Int, activeProjectID: String?) -> Bool {
        SidebarPreferencesStore.isProjectCollapsed(
            projectID: projectID, index: index, activeProjectID: activeProjectID, state: collapseState
        )
    }

    func allProjectsCollapsed(activeProjectID: String?) -> Bool {
        guard !projectGroups.isEmpty else { return false }
        return projectGroups.enumerated().allSatisfy { idx, group in
            isProjectCollapsed(group.project.id, index: idx, activeProjectID: activeProjectID)
        }
    }

    func toggleProjectCollapsed(_ projectID: String, index: Int, activeProjectID: String?) {
        let currentlyCollapsed = isProjectCollapsed(projectID, index: index, activeProjectID: activeProjectID)
        var next = collapseState
        if currentlyCollapsed {
            next.collapsed.remove(projectID)
            next.expanded.insert(projectID)
        } else {
            next.expanded.remove(projectID)
            next.collapsed.insert(projectID)
            expandedProjectIDs.remove(projectID)
        }
        collapseState = next
        SidebarPreferencesStore.writeCollapseState(next, scope: currentScope)
    }

    func toggleAllProjectsCollapsed(activeProjectID: String?) {
        let ids = Set(projectGroups.map(\.id))
        var next = SidebarProjectCollapseState()
        if allProjectsCollapsed(activeProjectID: activeProjectID) {
            next.expanded = ids
        } else {
            next.collapsed = ids
            expandedProjectIDs.removeAll()
        }
        collapseState = next
        SidebarPreferencesStore.writeCollapseState(next, scope: currentScope)
    }

    func loadProjects(
        gateway: GatewayClient, includeConversationID: String?, assistantID: String?, recentFallback: [ConversationSummary]
    ) async {
        let requestID = UUID()
        projectsRequestID = requestID
        projectsLoading = true
        projectsError = false
        defer {
            if projectsRequestID == requestID {
                projectsLoading = false
            }
        }
        do {
            let activeFilter = filter
            let response = try await gateway.fetchSidebarChatList(
                includeConversationID: includeConversationID, sidebarFilter: activeFilter
            )
            guard projectsRequestID == requestID, !Task.isCancelled else { return }
            applyProjectsResponse(response, assistantID: assistantID, activeFilter: activeFilter)
        } catch {
            guard projectsRequestID == requestID, !Task.isCancelled else { return }
            let activeFilter = filter
            let recents = if recentFallback.isEmpty {
                await (try? gateway.fetchSidebarConversations(
                    startOffset: 0, excluding: assistantID, sidebarFilter: activeFilter
                ))?.items ?? []
            } else {
                recentFallback
            }
            guard projectsRequestID == requestID, !Task.isCancelled else { return }
            await loadProjectsFallback(gateway: gateway, assistantID: assistantID, recentFallback: recents)
        }
    }

    func loadProjectNamesIfNeeded(gateway: GatewayClient) async {
        guard projectNames.isEmpty else { return }
        do {
            let page = try await gateway.fetchProjects()
            guard !Task.isCancelled else { return }
            var names = projectNames
            for project in page.items {
                names[project.id] = project.name
            }
            projectNames = names
        } catch {
            // Optional subtitle metadata; leave empty on failure.
        }
    }

    func toggleProjectExpanded(_ projectID: String, gateway: GatewayClient, assistantID: String?) async {
        if expandedProjectIDs.contains(projectID) {
            expandedProjectIDs.remove(projectID)
            return
        }
        guard let index = projectGroups.firstIndex(where: { $0.id == projectID }) else { return }
        if !projectGroups[index].sessionHasMore {
            expandedProjectIDs.insert(projectID)
            return
        }
        guard !loadingProjectIDs.contains(projectID) else { return }
        loadingProjectIDs.insert(projectID)
        defer { loadingProjectIDs.remove(projectID) }
        do {
            let activeFilter = filter
            let allSessions = try await gateway.fetchProjectSessions(id: projectID, sidebarFilter: activeFilter)
                .filter { $0.key != assistantID && $0.status != "archived" && $0.status != "pinned" && $0.matchesSidebarFilter(activeFilter) }
            guard let refreshedIndex = projectGroups.firstIndex(where: { $0.id == projectID }) else { return }
            let ordered = sortBy == .recent
                ? allSessions.sorted { SidebarOrdering.parseTimestamp($0.updatedAt) > SidebarOrdering.parseTimestamp($1.updatedAt) }
                : SidebarOrdering.orderItems(allSessions, order: layouts["project:\(projectID)"]?.itemIds, idOf: \.key)
            projectGroups[refreshedIndex].sessions = ordered
            projectGroups[refreshedIndex].sessionTotal = ordered.count
            projectGroups[refreshedIndex].sessionHasMore = false
            expandedProjectIDs.insert(projectID)
        } catch {
            expandedProjectIDs.insert(projectID)
        }
    }

    func loadArchived(gateway: GatewayClient, refresh: Bool, assistantID: String?) async {
        let offset = refresh ? 0 : (archivedNextOffset ?? 0)
        if !refresh, archivedNextOffset == nil {
            return
        }
        let requestID = UUID()
        archivedRequestID = requestID
        archivedLoading = true
        archivedError = false
        defer {
            if archivedRequestID == requestID {
                archivedLoading = false
            }
        }
        do {
            let activeFilter = filter
            let page = try await gateway.fetchArchivedConversations(offset: offset, sidebarFilter: activeFilter)
            guard archivedRequestID == requestID, !Task.isCancelled else { return }
            let filtered = page.items.filter { $0.key != assistantID && $0.matchesSidebarFilter(activeFilter) }
            if refresh {
                archivedConversations = filtered
            } else {
                var seen = Set(archivedConversations.map(\.key))
                archivedConversations += filtered.filter { seen.insert($0.key).inserted }
            }
            archivedNextOffset = (page.hasMore && !page.items.isEmpty) ? offset + page.items.count : nil
            await loadProjectNamesIfNeeded(gateway: gateway)
        } catch {
            guard archivedRequestID == requestID, !Task.isCancelled else { return }
            archivedError = true
        }
    }

    func applyLocalMutation(_ action: SidebarConversationAction, conversation: ConversationSummary, title: String = "") {
        switch action {
        case .delete, .archive:
            removeConversation(id: conversation.id)
        case .unarchive:
            archivedConversations.removeAll { $0.id == conversation.id }
        case .pin:
            updateStatus(id: conversation.id, status: "pinned", source: conversation)
        case .unpin:
            updateStatus(id: conversation.id, status: "active", source: conversation)
        case .rename:
            updateName(id: conversation.id, name: title)
        case .markRead, .share:
            break
        }
    }
}

extension ChatSidebarStore {
    func removeConversation(id: String) {
        pinnedSessions.removeAll { $0.id == id }
        inboxSessions.removeAll { $0.id == id }
        let archivedBefore = archivedConversations.count
        archivedConversations.removeAll { $0.id == id }
        if archivedConversations.count < archivedBefore, let offset = archivedNextOffset {
            archivedNextOffset = max(0, offset - (archivedBefore - archivedConversations.count))
        }
        for idx in projectGroups.indices {
            let before = projectGroups[idx].sessions.count
            projectGroups[idx].sessions.removeAll { $0.id == id }
            if projectGroups[idx].sessions.count < before {
                projectGroups[idx].sessionTotal = max(projectGroups[idx].sessions.count, projectGroups[idx].sessionTotal - 1)
            }
        }
    }

    func updateName(id: String, name: String) {
        if let idx = pinnedSessions.firstIndex(where: { $0.id == id }) {
            pinnedSessions[idx].name = name
        }
        if let idx = inboxSessions.firstIndex(where: { $0.id == id }) {
            inboxSessions[idx].name = name
        }
        if let idx = archivedConversations.firstIndex(where: { $0.id == id }) {
            archivedConversations[idx].name = name
        }
        for idx in projectGroups.indices {
            if let sIdx = projectGroups[idx].sessions.firstIndex(where: { $0.id == id }) {
                projectGroups[idx].sessions[sIdx].name = name
            }
        }
    }
}

private extension ChatSidebarStore {
    func applyProjectsResponse(
        _ response: SidebarChatListResponse, assistantID: String?, activeFilter: SidebarSessionFilter
    ) {
        let filteredPinned = response.pinned.filter {
            $0.key != assistantID && $0.status != "archived" && $0.matchesSidebarFilter(activeFilter)
        }
        let rawLayouts = response.layouts ?? [:]
        layouts = rawLayouts
        pinnedSessions = SidebarOrdering.orderItems(filteredPinned, order: rawLayouts["pinned"]?.itemIds, idOf: \.key)
        let rawGroups: [SidebarProjectGroup] = response.projects.items.compactMap { entry -> SidebarProjectGroup? in
            let sessions = entry.sessions.filter {
                $0.key != assistantID && $0.status != "archived" && $0.matchesSidebarFilter(activeFilter)
            }
            if [.automation, .channel].contains(activeFilter), sessions.isEmpty, !entry.sessionHasMore {
                return nil
            }
            return SidebarProjectGroup(
                project: entry.project,
                sessions: sessions,
                sessionTotal: max(entry.sessionTotal ?? sessions.count, sessions.count),
                sessionHasMore: entry.sessionHasMore
            )
        }
        projectGroups = SidebarOrdering.orderProjectGroups(rawGroups, sortBy: sortBy, layouts: rawLayouts)
        let filteredInbox = response.inbox.items.filter {
            $0.key != assistantID && $0.status != "archived" && $0.matchesSidebarFilter(activeFilter)
        }
        inboxSessions = orderedInbox(filteredInbox)
        var names = projectNames
        for group in projectGroups {
            names[group.project.id] = group.project.name
        }
        projectNames = names
    }

    func loadProjectsFallback(
        gateway: GatewayClient, assistantID: String?, recentFallback: [ConversationSummary]
    ) async {
        do {
            let page = try await gateway.fetchProjects()
            guard !Task.isCancelled else { return }
            let activeFilter = filter
            let eligible = recentFallback.filter {
                $0.key != assistantID && $0.status != "archived" && $0.matchesSidebarFilter(activeFilter)
            }
            pinnedSessions = eligible.filter { $0.status == "pinned" }
            let unpinned = eligible.filter { $0.status != "pinned" }
            var byProject: [String: [ConversationSummary]] = [:]
            var unassigned: [ConversationSummary] = []
            for item in unpinned {
                if let pid = item.projectId, !pid.isEmpty {
                    byProject[pid, default: []].append(item)
                } else {
                    unassigned.append(item)
                }
            }
            let groups: [SidebarProjectGroup] = page.items.filter { $0.status != "archived" }.compactMap { project in
                let list = byProject[project.id] ?? []
                if [.automation, .channel].contains(activeFilter), list.isEmpty {
                    return nil
                }
                return SidebarProjectGroup(project: project, sessions: list, sessionTotal: list.count, sessionHasMore: false)
            }
            projectGroups = SidebarOrdering.orderProjectGroups(groups, sortBy: sortBy, layouts: [:])
            inboxSessions = unassigned
            var names = projectNames
            for project in page.items {
                names[project.id] = project.name
            }
            projectNames = names
        } catch {
            projectsError = true
        }
    }

    func orderedInbox(_ items: [ConversationSummary]) -> [ConversationSummary] {
        let sorted = items.sorted { SidebarOrdering.parseTimestamp($0.updatedAt) > SidebarOrdering.parseTimestamp($1.updatedAt) }
        if sortBy == .recent {
            return sorted
        }
        return SidebarOrdering.orderItems(sorted, order: layouts["inbox"]?.itemIds, idOf: \.key)
    }

    func updateStatus(id: String, status: String, source: ConversationSummary) {
        if status == "pinned" {
            var updated = source
            updated.status = "pinned"
            if !pinnedSessions.contains(where: { $0.id == id }) {
                pinnedSessions.insert(updated, at: 0)
            }
        } else {
            pinnedSessions.removeAll { $0.id == id }
        }
        for idx in projectGroups.indices {
            if let sIdx = projectGroups[idx].sessions.firstIndex(where: { $0.id == id }) {
                projectGroups[idx].sessions[sIdx].status = status
            }
        }
        if let iIdx = inboxSessions.firstIndex(where: { $0.id == id }) {
            inboxSessions[iIdx].status = status
        }
    }
}
