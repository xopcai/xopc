import SwiftUI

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
