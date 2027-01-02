// swiftlint:disable file_length
import SwiftUI

struct AutomationsView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let configuration: GatewayConfiguration
    let onOpenConversation: (String, String, String) -> Void
    var onOpenSidebar: (() -> Void)?
    var onOpenDetail: ((String) -> Void)?
    var onOpenDetailSettings: ((String) -> Void)?
    var retapToken = 0
    var refreshToken = 0
    var tabBarClearance: CGFloat = 0
    var searchDismissToken = 0
    var onSearchOpenChange: ((Bool) -> Void)?

    @State private var items: [AutomationRecord] = []
    @AppStorage("navigation.automation-filter") private var filter = "all"
    @State private var filterMenuOpen = false
    @State private var searchText = ""
    @State private var searchOpen = false
    @State private var setupPrompt: String?
    @State private var selectedRoute: SelectedAutomationRoute?
    @State private var workingID: String?
    @State private var isLoading = true
    @State private var loadError: String?
    @State private var error: String?

    private struct SelectedAutomationRoute: Hashable, Identifiable {
        let automationID: String
        let openControlSheet: Bool
        var id: String {
            "\(automationID):\(openControlSheet)"
        }
    }

    private var isZh: Bool {
        locale.language.languageCode?.identifier == "zh"
    }

    private var activeSearchQuery: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        ScrollViewReader { proxy in
            automationsList(for: filter)
                .onChange(of: retapToken) { _, _ in
                    if reduceMotion {
                        proxy.scrollTo("automations-top", anchor: .top)
                    } else {
                        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                            proxy.scrollTo("automations-top", anchor: .top)
                        }
                    }
                }
        }
        .background(mobileTheme.canvas)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            BottomActionSearchBar(
                title: "搜索定时任务",
                expanded: $searchOpen,
                query: $searchText,
                hasTabBarBelow: onOpenSidebar != nil,
                tabBarClearance: tabBarClearance,
                searchButtonID: "automation-open-search",
                inputID: "automation-search",
                clearID: "automation-search-clear",
                closeButtonID: "automation-open-search-close",
                onCollapse: collapseSearchKeepingFilter,
                onClose: closeSearchAndClear
            ) {
                DockCreateButton(title: "新建") {
                    collapseSearchKeepingFilter()
                    setupPrompt = ""
                }
                .disabled(setupPrompt != nil)
                .padding(4)
                .accessibilityLabel(Text("新建定时任务"))
                .accessibilityIdentifier("automation-create-in-chat")
            }
        }
        .onChange(of: searchOpen) { _, open in onSearchOpenChange?(open) }
        .onChange(of: searchDismissToken) { _, _ in searchOpen = false }
        .onChange(of: refreshToken) { _, _ in
            Task { await load() }
        }
        .onChange(of: ComposerDraftStore.accountScope(configuration)) { _, _ in
            searchText = ""
            searchOpen = false
            items = []
            loadError = nil
            Task { await load() }
        }
        .onDisappear {
            searchOpen = false
            onSearchOpenChange?(false)
        }
        .task { await load() }
        .mobilePageTitle(Text("定时任务"))
        .mobileSearchBack(onOpenSidebar == nil && (searchOpen || !activeSearchQuery.isEmpty)) {
            if searchOpen {
                closeSearchAndClear()
            } else {
                searchText = ""
            }
        }
        .toolbar {
            if let onOpenSidebar {
                ToolbarItem(placement: .topBarLeading) {
                    MobileHeaderIconButton("侧栏", systemImage: "line.3.horizontal", action: onOpenSidebar)
                        .accessibilityIdentifier("automations-header-sidebar")
                }
                .mobileTransparentToolbarItem()
            }
            ToolbarItem(placement: .topBarTrailing) {
                trailingFilterButton
            }
            .mobileTransparentToolbarItem()
        }
        .navigationDestination(item: $selectedRoute) { route in
            AutomationConversationView(
                configuration: configuration,
                automationID: route.automationID,
                openControlSheet: route.openControlSheet,
                onChanged: { Task { await load() } }
            )
        }
        .modifier(AutomationSetupPresentation(
            configuration: configuration,
            scope: .workspace,
            prompt: $setupPrompt,
            onClosed: { Task { await load() } }
        ))
        .alert("无法读取定时任务", isPresented: errorBinding) {
            Button("好", role: .cancel) {}
        } message: {
            Text(error ?? "未知错误")
        }
    }
}

private extension AutomationsView {
    var trailingFilterButton: some View {
        Button {
            if searchOpen {
                collapseSearchKeepingFilter()
            }
            filterMenuOpen.toggle()
        } label: {
            MobileHeaderIconLabel(
                systemImage: "line.3.horizontal.decrease",
                tone: filter == "all" ? .neutral : .accent
            )
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: isZh ? "筛选定时任务" : "Filter scheduled tasks"))
        .accessibilityIdentifier("automation-filter-button")
        .popover(isPresented: $filterMenuOpen, attachmentAnchor: .rect(.bounds), arrowEdge: .top) {
            filterPopoverContent
                .presentationCompactAdaptation(.popover)
        }
    }

    var filterPopoverContent: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(filterOptions) { option in
                let isSelected = filter == option.id
                let count = filterCount(for: option.id)
                Button {
                    filter = option.id
                    filterMenuOpen = false
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "checkmark")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.action)
                            .opacity(isSelected ? 1 : 0)
                            .frame(width: 16)
                            .accessibilityHidden(true)
                        Text(option.title)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                        Spacer(minLength: 12)
                        Text("\(count)")
                            .font(.caption.weight(.medium))
                            .monospacedDigit()
                            .foregroundStyle(mobileTheme.secondary)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityIdentifier(option.accessibilityID)
            }
        }
        .padding(.vertical, 8)
        .frame(minWidth: 196)
        .background(mobileTheme.panel)
        .accessibilityIdentifier("automation-filter-menu")
    }

    func filterCount(for key: String) -> Int {
        items.filter { matchesFilter($0, pageFilter: key) }.count
    }

    // swiftlint:disable:next function_body_length
    func automationsList(for pageFilter: String) -> some View {
        let visible = visibleItems(for: pageFilter)
        return List {
            Color.clear
                .frame(height: 0)
                .id("automations-top")
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)

            if !searchOpen, !activeSearchQuery.isEmpty {
                HStack {
                    ActiveSearchChip(
                        query: activeSearchQuery,
                        chipID: "automation-active-search-chip",
                        clearID: "automation-active-search-clear",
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
                .padding(.vertical, 4)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            }

            if isLoading, items.isEmpty {
                ProgressListSkeleton()
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
            } else if let loadError, items.isEmpty {
                MobileErrorView(
                    message: loadError,
                    retryLabel: AppLocalization.string("重试", locale: locale),
                    onRetry: { Task { await load() } }
                )
                .frame(maxWidth: .infinity)
                .padding(.vertical, 24)
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            } else if visible.isEmpty, pageFilter != "all" || !activeSearchQuery.isEmpty {
                noMatchingAutomationsRow
            } else {
                ForEach(visible) { automation in
                    automationRow(automation)
                }
            }

            if !isLoading, loadError == nil, items.isEmpty, pageFilter == "all", activeSearchQuery.isEmpty {
                automationEmptyStateRow
            }

            if !isLoading, activeSearchQuery.isEmpty {
                starterListRow
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .refreshable { await load() }
    }

    var noMatchingAutomationsRow: some View {
        VStack(spacing: 8) {
            Text("没有匹配的定时任务")
                .font(.subheadline)
                .foregroundStyle(mobileTheme.secondary)
            Button("清除筛选") {
                filter = "all"
                closeSearchAndClear()
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(mobileTheme.action)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 32)
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    var starterListRow: some View {
        AutomationStarterSection(
            scope: .workspace,
            configuration: configuration,
            refreshToken: refreshToken,
            automationsSignature: items.filter(\.enabled).map(\.id).sorted().joined(separator: ","),
            disabled: setupPrompt != nil,
            onSelectPrompt: { prompt in
                collapseSearchKeepingFilter()
                setupPrompt = prompt
            },
            onActivated: { _ in
                Task { await load() }
            }
        )
        .padding(.top, items.isEmpty ? 4 : 10)
        .padding(.bottom, 12)
        .listRowInsets(EdgeInsets(
            top: 4,
            leading: MobileDesignTokens.pagePaddingX,
            bottom: 8,
            trailing: MobileDesignTokens.pagePaddingX
        ))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    func automationRow(_ automation: AutomationRecord) -> some View {
        AutomationTaskCard(
            automation: automation,
            busy: workingID != nil,
            onOpen: { openAutomation(automation.id, openControlSheet: false) },
            onRunNow: { Task { await runNowAndOpen(automation) } },
            onEditRules: { openAutomation(automation.id, openControlSheet: true) },
            onToggle: { Task { await toggle(automation) } },
            onDelete: { Task { await delete(automation) } }
        )
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(
            top: 6,
            leading: MobileDesignTokens.pagePaddingX,
            bottom: 6,
            trailing: MobileDesignTokens.pagePaddingX
        ))
    }

    var automationEmptyStateRow: some View {
        VStack(spacing: 8) {
            Image(systemName: "clock.arrow.circlepath")
                .font(.title2)
                .foregroundStyle(mobileTheme.secondary)
                .frame(width: 48, height: 48)
                .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(14)))
            Text("还没有定时任务")
                .font(.headline)
                .foregroundStyle(mobileTheme.foreground)
            Text("让 Ada 按计划为你整理简报、跟进项目或提醒重要事项。直接选下方模板开始，或点击下方新建。")
                .font(.footnote)
                .foregroundStyle(mobileTheme.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 280)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 24)
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("automation-empty-state")
    }

    func openAutomation(_ id: String, openControlSheet: Bool) {
        if searchOpen {
            collapseSearchKeepingFilter()
        }
        if openControlSheet, let onOpenDetailSettings {
            onOpenDetailSettings(id)
        } else if !openControlSheet, let onOpenDetail {
            onOpenDetail(id)
        } else {
            selectedRoute = SelectedAutomationRoute(automationID: id, openControlSheet: openControlSheet)
        }
    }

    func collapseSearchKeepingFilter() {
        if searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            searchText = ""
        }
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = false }
    }

    func closeSearchAndClear() {
        searchText = ""
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = false }
    }

    var filterOptions: [SegmentOption<String>] {
        [
            SegmentOption(id: "all", title: "全部", accessibilityID: "automation-filter-all"),
            SegmentOption(id: "enabled", title: "已启用", accessibilityID: "automation-filter-enabled"),
            SegmentOption(id: "attention", title: "需关注", accessibilityID: "automation-filter-attention"),
            SegmentOption(id: "paused", title: "已暂停", accessibilityID: "automation-filter-paused")
        ]
    }

    func matchesFilter(_ item: AutomationRecord, pageFilter: String) -> Bool {
        switch pageFilter {
        case "enabled": item.enabled && !item.needsAttention
        case "paused": !item.enabled && !item.isCompletedOneTimeTask
        case "attention": item.needsAttention
        default: true
        }
    }

    func visibleItems(for pageFilter: String) -> [AutomationRecord] {
        searchedItems.filter { matchesFilter($0, pageFilter: pageFilter) }
    }

    var searchedItems: [AutomationRecord] {
        let query = activeSearchQuery
        guard !query.isEmpty else { return items }
        return items.filter { item in
            if item.name.localizedCaseInsensitiveContains(query) {
                return true
            }
            if AutomationPreviewSanitizer.preview(for: item).localizedCaseInsensitiveContains(query) {
                return true
            }
            if let instruction = item.action.instruction, instruction.localizedCaseInsensitiveContains(query) {
                return true
            }
            if let goal = item.action.goal, goal.localizedCaseInsensitiveContains(query) {
                return true
            }
            return false
        }
    }

    var errorBinding: Binding<Bool> {
        Binding(get: { error != nil }, set: {
            if !$0 {
                error = nil
            }
        })
    }

    @MainActor
    func runNowAndOpen(_ automation: AutomationRecord) async {
        guard workingID == nil else { return }
        workingID = automation.id
        defer { workingID = nil }
        do {
            _ = try await GatewayClient(configuration: configuration).runAutomation(id: automation.id)
            openAutomation(automation.id, openControlSheet: false)
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    func toggle(_ automation: AutomationRecord) async {
        guard workingID == nil else { return }
        workingID = automation.id
        defer { workingID = nil }
        do {
            let updated = try await GatewayClient(configuration: configuration)
                .setAutomation(automation, enabled: !automation.enabled)
            if let index = items.firstIndex(where: { $0.id == updated.id }) {
                items[index] = updated
            }
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    func delete(_ automation: AutomationRecord) async {
        guard workingID == nil else { return }
        workingID = automation.id
        defer { workingID = nil }
        do {
            try await GatewayClient(configuration: configuration).deleteAutomation(automation)
            items.removeAll { $0.id == automation.id }
            await load()
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor
    func load() async {
        let scope = ComposerDraftStore.accountScope(configuration)
        let requestedAt = Date.now
        if items.isEmpty {
            items = (MobileListCache.shared.read(.automations, scope: scope) ?? []).visibleUserAutomations
        }
        isLoading = true
        defer { isLoading = false }
        do {
            let loaded = try await GatewayClient(configuration: configuration).fetchAutomations().visibleUserAutomations
            try Task.checkCancellation()
            items = loaded
            MobileListCache.shared.write(loaded, to: .automations, scope: scope, requestedAt: requestedAt)
            loadError = nil
            error = nil
        } catch is CancellationError {
        } catch {
            if items.isEmpty {
                loadError = error.localizedDescription
            } else {
                self.error = error.localizedDescription
            }
        }
    }
}
