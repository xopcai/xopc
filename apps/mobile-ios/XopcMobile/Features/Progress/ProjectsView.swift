import SwiftUI

struct ProjectsView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let onOpenConversation: (String, String, String) -> Void

    var isActive = true
    var onNavigate: ((HomeDestination) -> Void)?
    var onOpenSidebar: (() -> Void)?
    var tabBarClearance: CGFloat = 0
    var searchDismissToken = 0
    var onSearchOpenChange: ((Bool) -> Void)?

    @State private var items: [ProjectRecord] = []
    @State private var filter = "active"
    @State private var searchText = ""
    @State private var searchOpen = false
    @State private var isLoading = true
    @State private var error: String?
    @State private var creating = false
    @State private var editingProject: ProjectRecord?
    @State private var selectedProject: String?

    private var query: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var searchedItems: [ProjectRecord] {
        guard !query.isEmpty else { return items }
        return items.filter { project in
            project.name.localizedCaseInsensitiveContains(query)
                || (project.resolvedDescription?.localizedCaseInsensitiveContains(query) == true)
        }
    }

    private var filterOptions: [SegmentOption<String>] {
        let base = searchedItems
        let activeCount = base.filter { $0.status != "archived" }.count
        let archivedCount = base.filter { $0.status == "archived" }.count
        return [
            SegmentOption(id: "active", title: "活跃项目", count: activeCount, accessibilityID: "projects-filter-active"),
            SegmentOption(id: "archived", title: "已归档", count: archivedCount, accessibilityID: "projects-filter-archived"),
            SegmentOption(id: "all", title: "全部项目", count: base.count, accessibilityID: "projects-filter-all")
        ]
    }

    var body: some View {
        projectsList
            .background(mobileTheme.canvas)
            .mobilePageTitle(Text("projects_tab")) {
                MobilePageTitleMenu(
                    options: filterOptions,
                    selected: filter,
                    identifier: "projects-filter-menu"
                ) { next in
                    MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { filter = next }
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                BottomActionSearchBar(
                    title: "搜索项目",
                    expanded: $searchOpen,
                    query: $searchText,
                    hasTabBarBelow: onOpenSidebar != nil,
                    tabBarClearance: tabBarClearance,
                    searchButtonID: "projects-open-search",
                    inputID: "projects-search",
                    clearID: "projects-search-clear",
                    closeButtonID: "projects-open-search-close",
                    onSubmit: collapseSearchKeepingFilter,
                    onCollapse: collapseSearchKeepingFilter,
                    onClose: closeSearchAndClear
                ) {
                    DockCreateButton(title: "新建") {
                        collapseSearchKeepingFilter()
                        creating = true
                    }
                    .padding(4)
                    .accessibilityLabel("新建项目")
                    .accessibilityIdentifier("project-create")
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
            .task { await load() }
            .toolbar {
                if let onOpenSidebar {
                    ToolbarItem(placement: .topBarLeading) {
                        MobileHeaderIconButton("打开导航", systemImage: "line.3.horizontal", action: onOpenSidebar)
                            .accessibilityIdentifier("chat-header-sidebar")
                    }
                    .mobileTransparentToolbarItem()
                }
            }
            .onChange(of: isActive) { _, active in
                if active {
                    Task { await load() }
                } else {
                    searchOpen = false
                }
            }
            .navigationDestination(item: $selectedProject) { id in
                ProjectDetailView(
                    configuration: configuration,
                    projectID: id,
                    onOpenConversation: onOpenConversation,
                    onProjectUpdated: { applyUpdated($0) },
                    onProjectDeleted: {
                        selectedProject = nil
                        items.removeAll { $0.id == id }
                    }
                )
            }
            .sheet(isPresented: $creating) {
                ProjectManageView(configuration: configuration) { project in
                    filter = "active"
                    items.insert(project, at: 0)
                }
            }
            .sheet(item: $editingProject) { project in
                ProjectManageView(
                    configuration: configuration,
                    project: project,
                    onSaved: { applyUpdated($0) },
                    onDeleted: { items.removeAll { $0.id == project.id } }
                )
            }
            .alert("无法读取项目", isPresented: errorBinding) { Button("好", role: .cancel) {} } message: { Text(error ?? "未知错误") }
    }
}

private extension ProjectsView {
    var projectsList: some View {
        let visible = visibleItems
        return List {
            if !searchOpen, !query.isEmpty {
                HStack {
                    ActiveSearchChip(
                        query: query,
                        chipID: "projects-active-search-chip",
                        clearID: "projects-active-search-clear",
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
            if isLoading, items.isEmpty {
                ProgressListSkeleton()
                    .listRowBackground(Color.clear).listRowSeparator(.hidden)
            } else if visible.isEmpty {
                let filtered = filter != "active" || !query.isEmpty
                VStack(spacing: 8) {
                    Text(filtered ? "没有匹配的项目" : "暂无活跃项目").foregroundStyle(mobileTheme.secondary)
                    if !filtered {
                        Button("新建项目") { creating = true }
                    } else {
                        Button("清除筛选") {
                            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { filter = "all" }
                            searchText = ""
                        }
                    }
                }
                .frame(maxWidth: .infinity).padding(.vertical, 24)
                .listRowBackground(Color.clear).listRowSeparator(.hidden)
            } else {
                ForEach(visible) { project in
                    projectRowButton(project)
                        .swipeActions(edge: .leading, allowsFullSwipe: true) {
                            Button {
                                Task { await togglePin(project) }
                            } label: {
                                Label(project.pinnedAt == nil ? "置顶" : "取消置顶",
                                      systemImage: project.pinnedAt == nil ? "pin.fill" : "pin.slash.fill")
                            }
                            .tint(mobileTheme.action)
                        }
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Button {
                                Task { await toggleArchive(project) }
                            } label: {
                                Label(project.status == "archived" ? "恢复" : "归档",
                                      systemImage: project.status == "archived" ? "arrow.uturn.backward" : "archivebox")
                            }
                            .tint(.orange)
                        }
                        .contextMenu {
                            Button {
                                Task { await togglePin(project) }
                            } label: {
                                Label(project.pinnedAt == nil ? "置顶项目" : "取消置顶",
                                      systemImage: project.pinnedAt == nil ? "pin" : "pin.slash")
                            }
                            Button {
                                editingProject = project
                            } label: {
                                Label("项目设置", systemImage: "gearshape")
                            }
                            Button {
                                Task { await toggleArchive(project) }
                            } label: {
                                Label(project.status == "archived" ? "恢复项目" : "归档项目", systemImage: "archivebox")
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

    private func projectRowButton(_ project: ProjectRecord) -> some View {
        Button {
            if let onNavigate {
                onNavigate(.projectDetail(project.id))
            } else {
                selectedProject = project.id
            }
        } label: {
            projectCard(project)
        }
        .buttonStyle(.plain)
    }

    private func projectCard(_ project: ProjectRecord) -> some View {
        let meta = projectMetadataSummary(project)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                MobileListGlyph(systemImage: "folder")
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 5) {
                        if project.pinnedAt != nil {
                            Image(systemName: "pin.fill")
                                .font(.caption2)
                                .foregroundStyle(mobileTheme.action)
                                .accessibilityHidden(true)
                        }
                        Text(project.name)
                            .mobileTextStyle(.rowTitle)
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                        if project.status == "archived" {
                            Text("已归档")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(mobileTheme.secondary)
                                .padding(.horizontal, 7).padding(.vertical, 2)
                                .background(mobileTheme.input, in: Capsule())
                        }
                    }
                    if !meta.isEmpty {
                        Text(verbatim: meta)
                            .mobileTextStyle(.caption)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
            }
            if let desc = project.resolvedDescription {
                Text(desc)
                    .mobileTextStyle(.secondary)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(2)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private func projectMetadataSummary(_ project: ProjectRecord) -> String {
        var parts: [String] = []
        if let sessions = project.sessionCount, sessions > 0 {
            parts.append("\(sessions) 对话")
        }
        if let activeTasks = project.activeTaskCount, activeTasks > 0 {
            parts.append("\(activeTasks) 待办")
        } else if let totalTasks = project.taskCount, totalTasks > 0 {
            parts.append("\(totalTasks) 任务")
        }
        if let folder = project.workspaceFolderName {
            parts.append(folder)
        }
        return parts.joined(separator: " · ")
    }

    private var visibleItems: [ProjectRecord] {
        searchedItems.filter { project in
            switch filter {
            case "active": project.status != "archived"
            case "archived": project.status == "archived"
            default: true
            }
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

    private func applyUpdated(_ updated: ProjectRecord) {
        if let index = items.firstIndex(where: { $0.id == updated.id }) {
            items[index] = updated
        } else {
            items.insert(updated, at: 0)
        }
    }

    @MainActor private func togglePin(_ project: ProjectRecord) async {
        do {
            let updated = try await GatewayClient(configuration: configuration).changeProjectPin(project, pinned: project.pinnedAt == nil)
            applyUpdated(updated)
        } catch { self.error = error.localizedDescription }
    }

    @MainActor private func toggleArchive(_ project: ProjectRecord) async {
        do {
            let updated = try await GatewayClient(configuration: configuration).changeProjectStatus(project, archived: project.status != "archived")
            applyUpdated(updated)
        } catch { self.error = error.localizedDescription }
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
