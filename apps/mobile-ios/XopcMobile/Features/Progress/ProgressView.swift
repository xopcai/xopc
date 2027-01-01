import SwiftUI

struct TasksView: View {
    @Environment(\.mobileTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let isActive: Bool
    var onNavigate: ((HomeDestination) -> Void)?
    var onOpenSidebar: (() -> Void)?
    var tabBarClearance: CGFloat = 0
    var searchDismissToken = 0
    var onSearchOpenChange: ((Bool) -> Void)?

    @State private var items: [TaskListItem] = []
    @State private var projectNames: [String: String] = [:]
    @State private var filter = TaskListFilterGroup.all.rawValue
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

    private var query: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var attentionCount: Int {
        items.filter { TaskListFilterGroup.attention.matches($0) }.count
    }

    private var filterOptions: [SegmentOption<String>] {
        TaskListFilterGroup.allCases.map { group in
            SegmentOption(
                id: group.rawValue,
                title: group.title,
                count: loadedSearch == query ? items.filter { group.matches($0) }.count : nil,
                accessibilityID: group.accessibilityID
            )
        }
    }

    var body: some View {
        tasksList
            .background(theme.canvas)
            .mobilePageTitle(Text("任务")) {
                MobilePageTitleMenu(
                    options: filterOptions,
                    selected: filter,
                    identifier: "tasks-filter-menu",
                    attentionDot: attentionCount > 0 && filter != TaskListFilterGroup.attention.rawValue
                ) { next in
                    MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { filter = next }
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                BottomActionSearchBar(
                    title: "搜索任务",
                    expanded: $searchOpen,
                    query: $searchText,
                    hasTabBarBelow: onOpenSidebar != nil,
                    tabBarClearance: tabBarClearance,
                    searchButtonID: "tasks-open-search",
                    inputID: "tasks-search",
                    clearID: "tasks-search-clear",
                    closeButtonID: "tasks-open-search-close",
                    onSubmit: collapseSearchKeepingFilter,
                    onCollapse: collapseSearchKeepingFilter,
                    onClose: closeSearchAndClear
                ) {
                    DockCreateButton(title: "新建") {
                        collapseSearchKeepingFilter()
                        creating = true
                    }
                    .padding(4)
                    .accessibilityLabel("新建任务")
                    .accessibilityIdentifier("tasks-create")
                }
            }
            .mobileSearchBack(onOpenSidebar == nil && isActive && (searchOpen || !query.isEmpty)) {
                if searchOpen {
                    closeSearchAndClear()
                } else {
                    searchText = ""
                }
            }
            .onChange(of: searchOpen) { _, open in onSearchOpenChange?(open) }
            .onChange(of: searchDismissToken) { _, _ in searchOpen = false }
            .onDisappear {
                searchOpen = false
                onSearchOpenChange?(false)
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
                async let loadTasks: Void = load(search: query)
                async let loadProjects: Void = loadProjectNames()
                _ = await (loadTasks, loadProjects)
            }
            .toolbar {
                if let onOpenSidebar {
                    ToolbarItem(placement: .topBarLeading) {
                        MobileHeaderIconButton("打开导航", systemImage: "line.3.horizontal", action: onOpenSidebar)
                            .accessibilityIdentifier("chat-header-sidebar")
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
}

private extension TasksView {
    var tasksList: some View {
        let visible = visibleItems
        let attentionItems = filter == TaskListFilterGroup.all.rawValue
            ? visible.filter { TaskListFilterGroup.attention.matches($0) }
            : []
        let remainingItems = attentionItems.isEmpty
            ? visible
            : visible.filter { !TaskListFilterGroup.attention.matches($0) }

        return List {
            if !searchOpen, !query.isEmpty {
                HStack {
                    ActiveSearchChip(
                        query: query,
                        chipID: "tasks-active-search-chip",
                        clearID: "tasks-active-search-clear",
                        onEdit: {
                            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                                searchOpen = true
                            }
                        },
                        onClear: { searchText = "" }
                    )
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .padding(.bottom, 8)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            }
            if visible.isEmpty, isLoading || loadedSearch != query, error == nil {
                ProgressListSkeleton()
                    .listRowBackground(Color.clear).listRowSeparator(.hidden)
            } else if visible.isEmpty, nextOffset == nil, error == nil {
                let filtered = !query.isEmpty || filter != TaskListFilterGroup.all.rawValue
                VStack(spacing: 8) {
                    Text(filtered ? "没有匹配的任务" : "暂无任务").foregroundStyle(theme.secondary)
                    if !filtered {
                        Button("新建任务") { creating = true }
                    } else {
                        Button("清除筛选") {
                            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { filter = TaskListFilterGroup.all.rawValue }
                            searchText = ""
                        }
                    }
                }
                .frame(maxWidth: .infinity).padding(.vertical, 24)
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
            } else {
                if !attentionItems.isEmpty {
                    sectionHeaderRow("需要处理", count: attentionItems.count, emphasized: true)
                    ForEach(attentionItems) { taskListRow($0) }
                    if !remainingItems.isEmpty {
                        sectionHeaderRow("进行中与近期", count: remainingItems.count, emphasized: false)
                    }
                }
                ForEach(remainingItems) { taskListRow($0) }
            }
            if loadedSearch == query, let offset = nextOffset {
                Button("加载更多") { Task { await load(search: query, offset: offset) } }
                    .disabled(isLoading)
                    .accessibilityIdentifier("tasks-load-more")
                    .task(id: offset) {
                        guard isActive, nextOffset == offset, !isLoading else { return }
                        await load(search: query, offset: offset)
                    }
                    .listRowBackground(Color.clear).listRowSeparator(.hidden)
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

    private func sectionHeaderRow(_ title: LocalizedStringKey, count: Int, emphasized: Bool) -> some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(theme.secondary)
            Text("\(count)")
                .font(.caption2.weight(.bold))
                .monospacedDigit()
                .foregroundStyle(emphasized ? theme.warningForeground : theme.secondary)
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(emphasized ? theme.warningFill : theme.input, in: Capsule())
            Spacer(minLength: 0)
        }
        .listRowInsets(EdgeInsets(top: 10, leading: MobileDesignTokens.pagePaddingX + 4, bottom: 2,
                                  trailing: MobileDesignTokens.pagePaddingX))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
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
        let isFailed = statusLower == "failed"
        let isWaiting = statusLower == "waiting_user"
        let projectName = item.task.projectId.flatMap { projectNames[$0] }
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                openTask(item.id)
            } label: {
                taskCardBody(item, statusLower: statusLower)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("task-\(item.id)")

            if projectName != nil || item.task.dueAt != nil || isFailed || isWaiting {
                HStack(spacing: 8) {
                    taskMetadataLine(projectName: projectName, dueAt: item.task.dueAt)
                    Spacer(minLength: 4)
                    if isFailed {
                        quickResumeButton(for: item)
                    } else if isWaiting {
                        quickHandleButton(for: item)
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        .background(theme.panel, in: .rect(cornerRadius: theme.corner(18)))
        .listRowInsets(EdgeInsets(top: 4, leading: MobileDesignTokens.pagePaddingX, bottom: 4,
                                  trailing: MobileDesignTokens.pagePaddingX))
        .listRowBackground(Color.clear).listRowSeparator(.hidden)
    }

    private func taskCardBody(_ item: TaskListItem, statusLower: String) -> some View {
        let subtitle = item.presentation?.reason ?? item.task.contract?.objective ?? item.task.body
        let stateColor: Color = switch statusLower {
        case "failed": theme.danger
        case "waiting_user": theme.onAttention
        case "completed": theme.success
        case "running", "queued": theme.action
        default: theme.secondary
        }
        let symbol = statusLower == "failed" ? "exclamationmark.triangle"
            : statusLower == "waiting_user" ? "exclamationmark.circle" : "checkmark.circle"
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                MobileListGlyph(systemImage: symbol)
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.task.title)
                        .mobileTextStyle(.rowTitle)
                        .foregroundStyle(theme.foreground)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 6) {
                        Text(LocalizedStringKey(taskPresentationLabel(item.displayStatus)))
                            .mobileTextStyle(.caption)
                            .foregroundStyle(stateColor)
                        if let priority = item.task.priority, priority == "critical" || priority == "high" {
                            Text(priority == "critical" ? "紧急" : "高优先级")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(theme.warningForeground)
                                .padding(.horizontal, 7).padding(.vertical, 1.5)
                                .background(theme.warningFill, in: Capsule())
                        }
                    }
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
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
    }

    private func taskMetadataLine(projectName: String?, dueAt: Int64?) -> some View {
        HStack(spacing: 8) {
            if let projectName, !projectName.isEmpty {
                Label(projectName, systemImage: "folder")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(theme.secondary)
                    .lineLimit(1)
                    .padding(.horizontal, 7).padding(.vertical, 3)
                    .background(theme.canvas, in: .rect(cornerRadius: theme.corner(7)))
            }
            if let dueAt {
                Label {
                    Text(dueAt.millisecondsDate, format: .dateTime.month().day().hour().minute())
                } icon: {
                    Image(systemName: "calendar")
                }
                .font(.caption2)
                .foregroundStyle(theme.secondary)
                .lineLimit(1)
            }
        }
    }

    private func quickResumeButton(for item: TaskListItem) -> some View {
        let isResuming = resumingTaskIDs.contains(item.id)
        return Button {
            Task { await quickResumeTask(item.id) }
        } label: {
            HStack(spacing: 5) {
                if isResuming {
                    ProgressView().controlSize(.mini).tint(theme.danger)
                } else {
                    Image(systemName: "arrow.clockwise").font(.caption2.weight(.semibold))
                }
                Text("断点续跑").font(.caption.weight(.semibold))
            }
            .foregroundStyle(theme.danger)
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(theme.dangerSoft, in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(isResuming)
        .accessibilityIdentifier("task-quick-resume-\(item.id)")
    }

    private func quickHandleButton(for item: TaskListItem) -> some View {
        Button {
            openTask(item.id)
        } label: {
            HStack(spacing: 4) {
                Text("去处理").font(.caption.weight(.semibold))
                Image(systemName: "arrow.right").font(.caption2.weight(.semibold))
            }
            .foregroundStyle(theme.onAttention)
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(theme.attention, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("task-quick-handle-\(item.id)")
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

    private var visibleItems: [TaskListItem] {
        guard loadedSearch == query else { return [] }
        let group = TaskListFilterGroup(rawValue: filter) ?? .all
        return items.filter { group.matches($0) }
    }

    private func collapseSearchKeepingFilter() {
        if searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            searchText = ""
        }
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = false }
    }

    private func closeSearchAndClear() {
        searchText = ""
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = false }
    }

    @MainActor private func loadProjectNames() async {
        let scope = ComposerDraftStore.accountScope(configuration)
        if let cached: [ProjectRecord] = MobileListCache.shared.read(.projects, scope: scope) {
            projectNames = Dictionary(uniqueKeysWithValues: cached.map { ($0.id, $0.name) })
        }
        if let loaded = try? await GatewayClient(configuration: configuration).fetchProjects().items {
            projectNames = Dictionary(uniqueKeysWithValues: loaded.map { ($0.id, $0.name) })
        }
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
