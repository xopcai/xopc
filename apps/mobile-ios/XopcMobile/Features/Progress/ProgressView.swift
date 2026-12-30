import SwiftUI

struct TasksView: View {
    @Environment(\.mobileTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let isActive: Bool
    var onNavigate: ((HomeDestination) -> Void)?
    var dockSearchQuery: String?

    @State private var items: [TaskListItem] = []
    @State private var filter = TaskListFilterGroup.all.rawValue
    @State private var pagerProgress = PageScrollProgress()
    @State private var searchText = ""
    @State private var searchOpen = false
    @State private var loadedSearch: String?
    @State private var nextOffset: Int?
    @State private var isLoading = false
    @State private var loadRevision = 0
    @State private var error: String?
    @State private var quickActionError: String?
    @State private var resumingTaskIDs: Set<String> = []
    @State private var creating = false
    @State private var createdTaskID: String?
    @State private var selectedTaskID: String?

    private static let filterOptions: [SegmentOption<String>] = TaskListFilterGroup.allCases.map {
        SegmentOption(id: $0.rawValue, title: $0.title, accessibilityID: $0.accessibilityID)
    }

    private var query: String {
        (dockSearchQuery ?? searchText).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        MobilePagePager(pages: Self.filterOptions.map(\.id), selection: $filter, progress: pagerProgress) { page in
            tasksList(for: page)
        }
        .accessibilityIdentifier("tasks-pager")
        .background(theme.canvas)
        .safeAreaInset(edge: .top, spacing: 0) {
            SegmentedTabs(options: Self.filterOptions, selected: filter, label: "筛选",
                          swipeToSelect: isActive, pagerProgress: pagerProgress)
            { next in
                MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { filter = next }
            }
            .accessibilityIdentifier("tasks-filter-tabs")
            .padding(.horizontal, MobileDesignTokens.pagePaddingX)
            .padding(.bottom, 8)
            .background(theme.canvas)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if dockSearchQuery == nil {
                PageBottomSearchBar(
                    "搜索任务",
                    expanded: $searchOpen,
                    query: $searchText,
                    openID: "tasks-open-search",
                    inputID: "tasks-search",
                    clearID: "tasks-search-clear",
                    closeID: "tasks-open-search-close"
                )
            }
        }
        .mobileSearchBack(isActive && dockSearchQuery == nil && (searchOpen || !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)) {
            searchOpen = false
            searchText = ""
        }
        .onChange(of: isActive) {
            if !isActive {
                searchOpen = false
            }
        }
        .task(id: isActive ? query : nil) {
            guard isActive, loadedSearch != query else { return }
            error = nil
            if !query.isEmpty {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            }
            await load(search: query)
        }
        .toolbar {
            if isActive {
                ToolbarItem(placement: .topBarTrailing) {
                    MobileHeaderIconButton("新建任务", systemImage: "plus", tone: .accent) {
                        searchOpen = false
                        creating = true
                    }
                    .accessibilityIdentifier("tasks-create")
                }
                .mobileTransparentToolbarItem()
            }
        }
        .sheet(isPresented: $creating, onDismiss: {
            guard let taskID = createdTaskID else { return }
            createdTaskID = nil
            if let onNavigate {
                onNavigate(.taskChat(taskID))
            } else {
                selectedTaskID = taskID
            }
            Task { await load(search: query) }
        }) {
            TaskEditorView(configuration: configuration) { createdTaskID = $0.id }
        }
        .navigationDestination(item: $selectedTaskID) { taskID in
            TaskConversationView(configuration: configuration, taskID: taskID)
        }
        .alert("操作失败", isPresented: Binding(get: { quickActionError != nil }, set: {
            if !$0 {
                quickActionError = nil
            }
        })) {
            Button("好", role: .cancel) { quickActionError = nil }
        } message: {
            Text(quickActionError ?? "")
        }
    }

    private func tasksList(for pageFilter: String) -> some View {
        let visible = visibleItems(for: pageFilter)
        return List {
            if visible.isEmpty, isLoading || loadedSearch != query, error == nil {
                ProgressListSkeleton()
            } else if visible.isEmpty, nextOffset == nil, error == nil {
                let filtered = !query.isEmpty || pageFilter != "all"
                VStack(spacing: 8) {
                    Text(filtered ? "没有匹配的任务" : "暂无任务").foregroundStyle(theme.secondary)
                    if !filtered {
                        Button("新建任务") { creating = true }
                    } else if dockSearchQuery == nil || pageFilter != "all" {
                        Button("清除筛选") {
                            MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { filter = "all" }
                            searchText = ""
                        }
                    }
                }
                .frame(maxWidth: .infinity).padding(.vertical, 24)
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
            }
            ForEach(visible) { item in
                taskListRow(item)
            }
            if loadedSearch == query, let offset = nextOffset {
                Button("加载更多") { Task { await load(search: query, offset: offset) } }
                    .disabled(isLoading)
                    .accessibilityIdentifier("tasks-load-more")
                    .task(id: pageFilter == filter ? offset : nil) {
                        guard isActive, pageFilter == filter, nextOffset == offset, !isLoading else { return }
                        await load(search: query, offset: offset)
                    }
            }
            if let error {
                Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
                Button("重试") { Task { await load(search: query) } }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .refreshable { await load(search: query) }
    }

    private func openTask(_ taskID: String) {
        if let onNavigate {
            onNavigate(.taskChat(taskID))
        } else {
            selectedTaskID = taskID
        }
    }

    private func taskListRow(_ item: TaskListItem) -> some View {
        let statusLower = item.displayStatus.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let showsQuickAction = statusLower == "failed" || statusLower == "waiting_user"
        return Group {
            if showsQuickAction {
                VStack(alignment: .leading, spacing: 8) {
                    Button {
                        openTask(item.id)
                    } label: {
                        taskRowHeaderBody(item, statusLower: statusLower)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("task-\(item.id)")

                    HStack(spacing: 8) {
                        if statusLower == "failed" {
                            let isResuming = resumingTaskIDs.contains(item.id)
                            Button {
                                Task { await quickResumeTask(item.id) }
                            } label: {
                                HStack(spacing: 5) {
                                    if isResuming {
                                        ProgressView()
                                            .controlSize(.mini)
                                            .tint(theme.danger)
                                    } else {
                                        Image(systemName: "arrow.clockwise")
                                            .font(.caption2.weight(.semibold))
                                    }
                                    Text("断点续跑")
                                        .font(.caption.weight(.semibold))
                                }
                                .foregroundStyle(theme.danger)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(theme.dangerSoft, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .disabled(isResuming)
                            .accessibilityIdentifier("task-quick-resume-\(item.id)")
                        } else if statusLower == "waiting_user" {
                            Button {
                                openTask(item.id)
                            } label: {
                                HStack(spacing: 4) {
                                    Text("去处理")
                                        .font(.caption.weight(.semibold))
                                    Image(systemName: "arrow.right")
                                        .font(.caption2.weight(.semibold))
                                }
                                .foregroundStyle(theme.onAttention)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(theme.attention, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("task-quick-handle-\(item.id)")
                        }
                        Spacer(minLength: 0)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
                .background(theme.panel, in: .rect(cornerRadius: theme.corner(18)))
            } else {
                Button {
                    openTask(item.id)
                } label: {
                    ProgressRow(
                        title: item.task.title,
                        subtitle: item.presentation?.reason ?? item.task.contract?.objective ?? item.task.body,
                        state: taskPresentationLabel(item.displayStatus),
                        date: item.task.updatedAt.millisecondsDate,
                        symbol: "checkmark.circle", workspaceStyle: true,
                        active: ["queued", "running"].contains(statusLower),
                        priority: item.task.priority
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("task-\(item.id)")
            }
        }
        .listRowInsets(EdgeInsets(top: 4, leading: MobileDesignTokens.pagePaddingX, bottom: 4,
                                  trailing: MobileDesignTokens.pagePaddingX))
        .listRowBackground(Color.clear).listRowSeparator(.hidden)
    }

    private func taskRowHeaderBody(_ item: TaskListItem, statusLower: String) -> some View {
        let subtitle = item.presentation?.reason ?? item.task.contract?.objective ?? item.task.body
        let stateColor: Color = statusLower == "failed" ? theme.danger : theme.onAttention
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                MobileListGlyph(systemImage: statusLower == "failed" ? "exclamationmark.triangle" : "exclamationmark.circle")
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.task.title)
                        .mobileTextStyle(.rowTitle)
                        .foregroundStyle(theme.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(LocalizedStringKey(taskPresentationLabel(item.displayStatus)))
                        .mobileTextStyle(.caption)
                        .foregroundStyle(stateColor)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(theme.secondary)
                    .accessibilityHidden(true)
            }
            if let subtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .mobileTextStyle(.secondary)
                    .foregroundStyle(theme.secondary)
                    .lineLimit(2)
            }
            if let priority = item.task.priority, priority == "critical" || priority == "high" {
                Text(priority == "critical" ? "紧急" : "高优先级")
                    .mobileTextStyle(.caption)
                    .foregroundStyle(theme.warningForeground)
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .background(theme.warningFill, in: Capsule())
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
    }

    @MainActor private func quickResumeTask(_ taskID: String) async {
        guard !resumingTaskIDs.contains(taskID) else { return }
        resumingTaskIDs.insert(taskID)
        defer { resumingTaskIDs.remove(taskID) }
        do {
            try await GatewayClient(configuration: configuration).resumeTask(id: taskID)
            await load(search: query)
        } catch is CancellationError {
        } catch {
            quickActionError = error.localizedDescription
        }
    }

    private func visibleItems(for pageFilter: String) -> [TaskListItem] {
        guard loadedSearch == query else { return [] }
        let group = TaskListFilterGroup(rawValue: pageFilter) ?? .all
        return items.filter { group.matches($0) }
    }

    @MainActor private func load(search: String, offset: Int = 0) async {
        guard search == query, offset == 0 || (!isLoading && nextOffset == offset) else { return }
        loadRevision += 1
        let revision = loadRevision
        isLoading = true
        defer {
            if revision == loadRevision {
                isLoading = false
            }
        }
        do {
            let page = try await GatewayClient(configuration: configuration).fetchTasks(search: search, offset: offset, limit: 40)
            guard !Task.isCancelled, revision == loadRevision, search == query else { return }
            var seen = Set(offset == 0 ? [] : items.map(\.id))
            let incoming = page.items.filter { seen.insert($0.id).inserted }
            items = offset == 0 ? incoming : items + incoming
            loadedSearch = search
            let next = offset + page.items.count
            nextOffset = !page.items.isEmpty && next < page.total ? next : nil
            error = nil
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled, revision == loadRevision, search == query else { return }
            self.error = error.localizedDescription
        }
    }
}

struct ProjectsView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let onOpenConversation: (String, String, String) -> Void

    var isActive = true
    var onNavigate: ((HomeDestination) -> Void)?
    var dockSearchQuery: String?

    @State private var items: [ProjectRecord] = []
    @State private var filter = "all"
    @State private var pagerProgress = PageScrollProgress()
    @State private var searchText = ""
    @State private var searchOpen = false
    @State private var isLoading = true
    @State private var error: String?
    @State private var creating = false
    @State private var selectedProject: String?

    private static let filterOptions: [SegmentOption<String>] = [
        SegmentOption(id: "all", title: "全部", accessibilityID: "projects-filter-all"),
        SegmentOption(id: "active", title: "活跃", accessibilityID: "projects-filter-active"),
        SegmentOption(id: "archived", title: "已归档", accessibilityID: "projects-filter-archived")
    ]

    var body: some View {
        VStack(spacing: 0) {
            SegmentedTabs(options: Self.filterOptions, selected: filter, label: "筛选",
                          swipeToSelect: isActive, pagerProgress: pagerProgress)
            { next in
                MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { filter = next }
            }
            .accessibilityIdentifier("projects-filter-tabs")
            .padding(.horizontal, MobileDesignTokens.pagePaddingX)
            .padding(.bottom, 8)
            MobilePagePager(pages: Self.filterOptions.map(\.id), selection: $filter, progress: pagerProgress) { page in
                projectsList(for: page)
            }
            .accessibilityIdentifier("projects-pager")
        }
        .background(mobileTheme.canvas)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if dockSearchQuery == nil {
                PageBottomSearchBar(
                    "搜索项目",
                    expanded: $searchOpen,
                    query: $searchText,
                    openID: "projects-open-search",
                    inputID: "projects-search",
                    clearID: "projects-search-clear",
                    closeID: "projects-open-search-close"
                )
            }
        }
        .mobileSearchBack(isActive && dockSearchQuery == nil && (searchOpen || !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)) {
            searchOpen = false
            searchText = ""
        }
        .task { await load() }
        .toolbar {
            if isActive {
                ToolbarItem(placement: .topBarTrailing) {
                    MobileHeaderIconButton("新建项目", systemImage: "plus", tone: .accent) { creating = true }
                        .accessibilityIdentifier("project-create")
                }
                .mobileTransparentToolbarItem()
            }
        }
        .onChange(of: isActive) { _, active in
            if !active {
                searchOpen = false
            }
        }
        .navigationDestination(item: $selectedProject) { id in
            ProjectDetailView(configuration: configuration, projectID: id, onOpenConversation: onOpenConversation) { updated in
                if let index = items.firstIndex(where: { $0.id == updated.id }) {
                    items[index] = updated
                }
            }
        }
        .sheet(isPresented: $creating) {
            ProjectManageView(configuration: configuration) { project in
                filter = "all"
                items.insert(project, at: 0)
            }
        }
        .alert("无法读取项目", isPresented: errorBinding) { Button("好", role: .cancel) {} } message: { Text(error ?? "未知错误") }
    }

    private func projectsList(for pageFilter: String) -> some View {
        let visible = visibleItems(for: pageFilter)
        return List {
            if isLoading, items.isEmpty {
                ProgressListSkeleton()
            } else if visible.isEmpty {
                let filtered = pageFilter != "all" || !(dockSearchQuery ?? searchText).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                VStack(spacing: 8) {
                    Text(filtered ? "没有匹配的项目" : "暂无项目").foregroundStyle(mobileTheme.secondary)
                    if !filtered {
                        Button("新建项目") { creating = true }
                    } else if dockSearchQuery == nil || pageFilter != "all" {
                        Button("清除筛选") {
                            MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { filter = "all" }
                            searchText = ""
                        }
                    }
                }
                .frame(maxWidth: .infinity).padding(.vertical, 24)
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
            } else {
                ForEach(visible) { project in
                    Group {
                        if let onNavigate {
                            Button { onNavigate(.projectDetail(project.id)) } label: { projectRow(project) }
                                .buttonStyle(.plain)
                        } else {
                            Button { selectedProject = project.id } label: { projectRow(project) }
                                .buttonStyle(.plain)
                        }
                    }
                    .accessibilityIdentifier("project-\(project.id)")
                    .listRowInsets(EdgeInsets(top: 4, leading: MobileDesignTokens.pagePaddingX, bottom: 4,
                                              trailing: MobileDesignTokens.pagePaddingX))
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .refreshable { await load() }
    }

    private func projectRow(_ project: ProjectRecord) -> some View {
        ProgressRow(title: project.name, subtitle: project.brief ?? project.description,
                    state: "project_status_" + project.status, date: project.updatedAt.millisecondsDate,
                    symbol: "folder", workspaceStyle: true, active: project.status != "archived")
    }

    private func visibleItems(for pageFilter: String) -> [ProjectRecord] {
        let query = (dockSearchQuery ?? searchText).trimmingCharacters(in: .whitespacesAndNewlines)
        return items.filter { project in
            (pageFilter == "all" || (pageFilter == "archived") == (project.status == "archived")) &&
                (query.isEmpty || project.name.localizedCaseInsensitiveContains(query))
        }
        .sorted { lhs, rhs in
            if (lhs.pinnedAt != nil) != (rhs.pinnedAt != nil) {
                return lhs.pinnedAt != nil
            }
            return lhs.updatedAt == rhs.updatedAt ? lhs.id < rhs.id : lhs.updatedAt > rhs.updatedAt
        }
    }

    private var errorBinding: Binding<Bool> {
        Binding(get: { error != nil }, set: {
            if !$0 {
                error = nil
            }
        })
    }

    @MainActor private func load() async {
        let scope = ComposerDraftStore.accountScope(configuration)
        let requestedAt = Date.now
        if items.isEmpty {
            items = MobileListCache.shared.read(.projects, scope: scope) ?? []
        }
        isLoading = true
        defer { isLoading = false }
        do {
            let loaded = try await GatewayClient(configuration: configuration).fetchProjects().items
            try Task.checkCancellation()
            items = loaded
            MobileListCache.shared.write(loaded, to: .projects, scope: scope, requestedAt: requestedAt)
            error = nil
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }
}
