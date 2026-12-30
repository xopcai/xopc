import SwiftUI

// swiftlint:disable file_length

private enum ConversationHistoryMode: String, CaseIterable {
    case recent, projects

    var title: LocalizedStringResource {
        switch self {
        case .recent: "最近"
        case .projects: "projects_tab"
        }
    }
}

// swiftlint:disable:next type_body_length
struct ConversationsView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let configuration: GatewayConfiguration
    let onSelect: (ConversationSummary) -> Void
    let onStartNew: () -> Void
    var onStartWithAgent: ((String) -> Void)?
    var onStartProjectAgent: ((ProjectRecord, String) -> Void)?
    let assistantConversationID: String?
    let onOpenSettings: () -> Void
    var startSearching = false
    var onOpenSidebar: (() -> Void)?
    var onOpenTaskChat: ((String) -> Void)?
    var retapToken = 0
    var refreshToken = 0
    var unreadByConversation: [String: ConversationUnreadItem] = [:]
    var hasUnreadSummary = false
    var totalUnreadCount = 0
    var onMarkRead: ((ConversationSummary, ConversationUnreadItem?) -> Void)?
    var onMarkAllRead: (() -> Void)?
    var onDelete: (String) -> Void = { _ in }

    private var visibleConversations: [ConversationSummary] {
        state.visibleConversations
    }

    @Environment(\.locale) private var locale

    @AppStorage("navigation.conversation-history") private var rememberedMode = ConversationHistoryMode.recent
    @State private var mode = ConversationHistoryMode.recent
    @State private var groupName: String?
    @State private var projects: [ProjectRecord] = []
    @State private var allAgents: [AgentSummary] = []
    @State private var defaultAgentID = "main"
    @State private var catalogLoading = false
    @State private var catalogFailed = false
    @State private var showingAgentPicker = false

    private var agentsByID: [String: AgentSummary] {
        Dictionary(allAgents.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
    }

    private var browsingGroups: Bool {
        mode != .recent && groupName == nil
    }

    @State private var state = ConversationsState()
    @State private var searchOpen = false
    @State private var renameTarget: ConversationSummary?
    @State private var renameText = ""
    @State private var expandedConversations: Set<String> = []
    @State private var deleteTarget: ConversationSummary?

    var body: some View {
        let activeSearchFilter = state.searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        VStack(spacing: 0) {
            if groupName != nil || (!searchOpen && !activeSearchFilter.isEmpty) {
                HStack(spacing: 8) {
                    if let groupName {
                        Button { clearGroup() } label: {
                            Label(groupName, systemImage: "xmark.circle").lineLimit(1)
                        }
                        .buttonStyle(.bordered)
                    }
                    if !searchOpen, !activeSearchFilter.isEmpty {
                        ActiveSearchChip(
                            query: activeSearchFilter,
                            chipID: "conversations-active-search-chip",
                            clearID: "conversations-active-search-clear",
                            onEdit: { MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) { searchOpen = true } },
                            onClear: { state.searchText = "" }
                        )
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 20).padding(.bottom, 8)
            }

            ZStack {
                ForEach(ConversationHistoryMode.allCases, id: \.self) { page in
                    let active = page == mode
                    Group {
                        if page != .recent, page != mode || groupName == nil {
                            groupList(page)
                        } else if page == mode || state.scope == .recent {
                            conversationList(page)
                        } else {
                            ConversationLoadingSkeleton().frame(maxWidth: .infinity, maxHeight: .infinity)
                        }
                    }
                    .opacity(active ? 1 : 0)
                    .allowsHitTesting(active)
                    .accessibilityHidden(!active)
                }
            }
            .background {
                if !searchOpen {
                    HorizontalSwipeCapture(reserveBackEdge: true, respectsHorizontalScroll: true) { _, _ in }
                }
            }
            .accessibilityIdentifier("sessions-mode-pager")
            .pageSelectionSwipe(ConversationHistoryMode.allCases, selected: mode, enabled: searchOpen,
                                prioritizeSelection: true, onSelect: selectMode)
        }
        .background(mobileTheme.canvas)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            BottomActionSearchBar(
                title: searchLabel,
                expanded: $searchOpen,
                query: $state.searchText,
                hasTabBarBelow: onOpenSidebar != nil,
                searchButtonID: "conversations-open-search",
                inputID: "conversations-search-field",
                closeButtonID: "conversations-open-search-close",
                onCollapse: collapseSearchKeepingFilter,
                onClose: closeSearchAndClear
            ) {
                ConversationsCreateActions(
                    onChooseExpert: {
                        collapseSearchKeepingFilter()
                        showingAgentPicker = true
                    },
                    onCreate: {
                        collapseSearchKeepingFilter()
                        onStartNew()
                    }
                )
            }
        }
        .mobileSearchBack(onOpenSidebar == nil && (searchOpen || !activeSearchFilter.isEmpty)) {
            if searchOpen {
                closeSearchAndClear()
            } else {
                state.searchText = ""
            }
        }
        .mobilePageTitle(Text("对话")) {
            MobilePageTitleMenu(options: ConversationHistoryMode.allCases.map {
                SegmentOption(id: $0, title: $0.title, accessibilityID: "sessions-mode-\($0.rawValue)")
            }, selected: mode, identifier: "sessions-mode-menu", onSelect: selectMode)
        }
        .toolbar {
            if let onOpenSidebar {
                ToolbarItem(placement: .topBarLeading) {
                    MobileHeaderIconButton("打开导航", systemImage: "line.3.horizontal", action: onOpenSidebar)
                        .accessibilityIdentifier("chat-header-sidebar")
                }
                .mobileTransparentToolbarItem()
            }
            if totalUnreadCount > 0, let onMarkAllRead {
                ToolbarItem(placement: .topBarTrailing) {
                    MobileHeaderIconButton("全部标为已读", systemImage: "checkmark.message", action: onMarkAllRead)
                        .accessibilityIdentifier("conversations-mark-all-read")
                }
                .mobileTransparentToolbarItem()
            }
        }
        .sheet(isPresented: $showingAgentPicker) {
            AgentPicker(
                configuration: configuration,
                agents: allAgents,
                currentID: nil,
                assistant: nil,
                select: { agentID in
                    if let onStartWithAgent {
                        onStartWithAgent(agentID)
                    } else {
                        onStartNew()
                    }
                },
                onSelectProjectAgent: onStartProjectAgent
            )
        }
        .task(id: configuration) {
            await loadAgentsCatalog()
        }
        .onChange(of: retapToken) {
            guard retapToken > 0 else { return }
            if mode != .recent || groupName != nil || searchOpen {
                clearGroup()
                mode = .recent
                rememberedMode = .recent
            }
        }
        .task {
            if startSearching {
                searchOpen = true
            } else {
                mode = rememberedMode
            }
        }
        .task(id: ConversationSearchKey(configuration: configuration, query: state.searchText,
                                        assistantConversationID: assistantConversationID,
                                        scope: state.scope, loadSessions: !browsingGroups,
                                        refreshToken: refreshToken))
        {
            guard !browsingGroups else { return }
            state.assistantConversationID = assistantConversationID
            state.cacheScope = ComposerDraftStore.accountScope(configuration)
            if !state.searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                try? await Task.sleep(for: .milliseconds(300))
            }
            guard !Task.isCancelled else { return }
            await state.load(using: GatewayClient(configuration: configuration))
        }
        .task(id: mode) {
            if mode != .recent {
                await loadCatalog(mode)
            }
        }
        .alert("重命名对话", isPresented: renamePresented) {
            TextField("对话名称", text: $renameText)
            Button("取消", role: .cancel) { renameTarget = nil }
            Button("保存") { rename() }
                .disabled(renameText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .alert("删除对话？", isPresented: deletePresented) {
            Button("取消", role: .cancel) { deleteTarget = nil }
            Button("删除", role: .destructive) { deleteConversation() }
        } message: {
            Text("这会永久删除对话及其历史记录。")
        }
    }

    private func conversationList(_ page: ConversationHistoryMode) -> AnyView {
        AnyView(Group {
            if state.isAwaitingResults, visibleConversations.isEmpty {
                ConversationLoadingSkeleton()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let errorMessage = state.errorMessage, state.conversations.isEmpty {
                ContentUnavailableView {
                    Label("无法读取对话", systemImage: "network.slash")
                } description: {
                    Text(errorMessage)
                } actions: {
                    Button("连接设置", action: onOpenSettings)
                    Button("重试") { reload() }
                }
            } else if visibleConversations.isEmpty {
                if state.searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    ContentUnavailableView("暂无对话", systemImage: "bubble.left.and.bubble.right")
                } else {
                    ContentUnavailableView.search(text: state.searchText)
                }
            } else {
                conversationListScrollView(page)
            }
        })
    }

    private func conversationListScrollView(_ page: ConversationHistoryMode) -> AnyView {
        AnyView(ScrollViewReader { scroller in
            List {
                Color.clear
                    .frame(height: 0)
                    .id("conversations-list-top")
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                    .listRowSeparator(.hidden)
                if state.searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    conversationDateSections(page)
                } else {
                    ForEach(Array(visibleConversations.enumerated()), id: \.element.id) { itemIndex, conversation in
                        conversationListRow(
                            conversation,
                            page: page,
                            sectionID: "search",
                            isFirst: itemIndex == 0,
                            isLastInSection: itemIndex == visibleConversations.count - 1
                        )
                    }
                }
                conversationListFooter
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .contentMargins(.bottom, 24, for: .scrollContent)
            .background(mobileTheme.canvas)
            .refreshable {
                guard page == mode else { return }
                await state.load(using: GatewayClient(configuration: configuration))
            }
            .onChange(of: retapToken) {
                guard retapToken > 0, page == mode else { return }
                MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                    scroller.scrollTo("conversations-list-top", anchor: .top)
                }
            }
        })
    }

    @ViewBuilder
    private func conversationDateSections(_ page: ConversationHistoryMode) -> some View {
        let sections = ConversationDateSection.group(visibleConversations, locale: locale)
        ForEach(Array(sections.enumerated()), id: \.element.id) { sectionIndex, section in
            Section {
                ForEach(Array(section.conversations.enumerated()), id: \.element.id) { itemIndex, conversation in
                    conversationListRow(
                        conversation,
                        page: page,
                        sectionID: section.id,
                        isFirst: itemIndex == 0,
                        isLastInSection: itemIndex == section.conversations.count - 1
                    )
                }
            } header: {
                Text(section.title)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .textCase(nil)
                    .padding(.top, sectionIndex == 0 ? 6 : 16)
                    .padding(.bottom, 6)
                    .padding(.leading, 4)
                    .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 20))
            }
        }
    }

    @ViewBuilder private var conversationListFooter: some View {
        if state.isLoadingMore {
            ProgressView()
                .frame(maxWidth: .infinity)
                .listRowSeparator(.hidden)
        } else if state.errorMessage != nil, state.hasMore {
            Button("加载更多对话") {
                Task { await state.loadMore(using: GatewayClient(configuration: configuration)) }
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .listRowSeparator(.hidden)
        } else if state.hasMore {
            Color.clear
                .frame(height: 1)
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
                .onAppear {
                    Task { await state.loadMore(using: GatewayClient(configuration: configuration)) }
                }
        }
    }

    private func selectMode(_ next: ConversationHistoryMode) {
        guard next != mode else { return }
        let keepSearching = searchOpen
        clearGroup()
        searchOpen = keepSearching
        mode = next
        rememberedMode = next
    }

    private var searchLabel: LocalizedStringKey {
        if browsingGroups {
            return "搜索项目"
        }
        return "搜索对话"
    }

    private func collapseSearchKeepingFilter() {
        if state.searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            state.searchText = ""
        }
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            searchOpen = false
        }
    }

    private func closeSearchAndClear() {
        state.searchText = ""
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            searchOpen = false
        }
    }

    private func clearGroup() {
        groupName = nil
        state.scope = .recent
        state.searchText = ""
        searchOpen = false
        expandedConversations = []
    }

    private func choose(_ scope: ConversationHistoryScope, name: String) {
        state.searchText = ""
        searchOpen = false
        expandedConversations = []
        state.scope = scope
        groupName = name
    }

    private func groupList(_ page: ConversationHistoryMode) -> AnyView {
        AnyView(Group {
            if page == mode, catalogLoading {
                ConversationLoadingSkeleton().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if page == mode, catalogFailed {
                ContentUnavailableView {
                    Label("加载失败", systemImage: "exclamationmark.circle")
                } actions: {
                    Button("重试") { Task { await loadCatalog(page) } }
                }
            } else {
                let query = page == mode ? state.searchText.trimmingCharacters(in: .whitespacesAndNewlines) : ""
                let unassigned = AppLocalization.string("未分配", locale: locale)
                let projectRows = projects.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }
                let showUnassigned = query.isEmpty || unassigned.localizedCaseInsensitiveContains(query)
                if projectRows.isEmpty, !showUnassigned {
                    if query.isEmpty {
                        ContentUnavailableView("暂无项目", systemImage: "folder")
                    } else {
                        ContentUnavailableView.search(text: query)
                    }
                } else {
                    List {
                        if showUnassigned {
                            Button { choose(.unassigned, name: unassigned) } label: {
                                Label(unassigned, systemImage: "tray")
                            }
                        }
                        ForEach(projectRows) { project in
                            Button { choose(.project(project.id), name: project.name) } label: {
                                Label(project.name, systemImage: "folder")
                            }
                        }
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                    .contentMargins(.bottom, 24, for: .scrollContent)
                }
            }
        })
    }

    private func loadAgentsCatalog() async {
        do {
            let catalog = try await GatewayClient(configuration: configuration).fetchAgents()
            guard !Task.isCancelled else { return }
            allAgents = catalog.agents
            let trimmedDefault = catalog.defaultId.trimmingCharacters(in: .whitespacesAndNewlines)
            defaultAgentID = trimmedDefault.isEmpty ? "main" : trimmedDefault
        } catch {
            // Keep built-in avatar fallback when catalog loading fails.
        }
    }

    private func loadCatalog(_ requestedMode: ConversationHistoryMode) async {
        guard requestedMode == .projects else { return }
        catalogLoading = true
        catalogFailed = false
        let client = GatewayClient(configuration: configuration)
        do {
            let page = try await client.fetchProjects()
            guard !Task.isCancelled, mode == requestedMode else { return }
            projects = page.items.filter { $0.status != "archived" }
        } catch {
            if !Task.isCancelled, mode == requestedMode {
                catalogFailed = true
            }
        }
        if mode == requestedMode {
            catalogLoading = false
        }
    }

    private func conversationButton(
        for conversation: ConversationSummary,
        sectionID: String
    ) -> some View {
        let resolvedAgent = agentsByID[conversation.agentId]
            ?? AgentSummary(id: conversation.agentId, name: nil, description: nil, language: nil, avatar: nil, isDefault: nil)
        let secondaryAgentName = ConversationRowPresentation.secondaryAgentName(
            agentID: conversation.agentId,
            defaultAgentID: defaultAgentID,
            agent: resolvedAgent,
            locale: locale
        )
        let unreadItem = unreadByConversation[conversation.key]
        let rowUnreadCount = ConversationRowPresentation.resolvedUnreadCount(
            live: unreadItem,
            fallback: conversation.unreadCount,
            hasUnreadSummary: hasUnreadSummary
        )
        let rowActiveRun = ConversationRowPresentation.resolvedHasActiveRun(
            live: unreadItem,
            fallback: conversation.hasActiveRun,
            hasUnreadSummary: hasUnreadSummary
        )
        return Button {
            onSelect(conversation)
        } label: {
            ConversationRow(
                configuration: configuration,
                conversation: conversation,
                agent: resolvedAgent,
                secondaryAgentName: secondaryAgentName,
                sectionID: sectionID,
                unreadCount: rowUnreadCount,
                hasActiveRun: rowActiveRun
            )
            .frame(maxWidth: .infinity, minHeight: 56)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("conversation-row-\(conversation.key)")
        .disabled(state.operatingConversationID != nil)
        .contextMenu {
            if rowUnreadCount > 0, let onMarkRead {
                Button("标为已读", systemImage: "checkmark.circle") {
                    onMarkRead(conversation, unreadItem)
                }
            }
            conversationActions(conversation)
        }
    }

    @ViewBuilder
    private func conversationActions(_ conversation: ConversationSummary) -> some View {
        Button("重命名", systemImage: "pencil") {
            renameText = conversation.displayName
            renameTarget = conversation
        }
        Button { togglePin(conversation) } label: {
            Label {
                Text(conversation.status == "pinned"
                    ? LocalizedStringResource("取消置顶")
                    : LocalizedStringResource("置顶"))
            } icon: {
                Image(systemName: conversation.status == "pinned" ? "pin.slash" : "pin")
            }
        }
        Button("归档", systemImage: "archivebox") { archive(conversation) }
        Button("删除", systemImage: "trash", role: .destructive) { deleteTarget = conversation }
    }

    private func groupRowShape(isFirst: Bool, isLast: Bool) -> UnevenRoundedRectangle {
        let radius = mobileTheme.corner(16)
        return UnevenRoundedRectangle(
            topLeadingRadius: isFirst ? radius : 0,
            bottomLeadingRadius: isLast ? radius : 0,
            bottomTrailingRadius: isLast ? radius : 0,
            topTrailingRadius: isFirst ? radius : 0
        )
    }

    private func conversationListRow(
        _ conversation: ConversationSummary,
        page: ConversationHistoryMode,
        sectionID: String,
        isFirst: Bool,
        isLastInSection: Bool
    ) -> some View {
        let taskGroup = state.childrenByConversationID[conversation.id]
        let hasTasks = taskGroup.map { !$0.items.isEmpty } ?? false
        let isExpanded = hasTasks && expandedConversations.contains(conversation.id)
        let rowIsLast = isLastInSection && !isExpanded
        return Group {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    conversationButton(for: conversation, sectionID: sectionID)
                    if hasTasks, let taskGroup {
                        taskTogglePill(for: conversation.id, total: taskGroup.total, isExpanded: isExpanded)
                    }
                }
                .padding(.horizontal, 16)
                if !rowIsLast {
                    Rectangle()
                        .fill(mobileTheme.border.opacity(0.6))
                        .frame(height: 0.5)
                        .padding(.horizontal, 16)
                }
            }
            .background(mobileTheme.panel, in: groupRowShape(isFirst: isFirst, isLast: rowIsLast))
            .contentShape(.hoverEffect, groupRowShape(isFirst: isFirst, isLast: rowIsLast))
            .hoverEffect(.highlight, isEnabled: state.operatingConversationID == nil)

            if isExpanded, let group = taskGroup {
                expandedChildTaskRows(group.items, isLastInSection: isLastInSection)
            }
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 20))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
        .onAppear {
            guard page == mode, conversation.id == visibleConversations.last?.id else { return }
            Task { await state.loadMore(using: GatewayClient(configuration: configuration)) }
        }
    }

    private func taskTogglePill(for conversationID: String, total: Int, isExpanded: Bool) -> some View {
        let isZh = locale.language.languageCode?.identifier.hasPrefix("zh") ?? false
        return Button {
            if !expandedConversations.insert(conversationID).inserted {
                expandedConversations.remove(conversationID)
            }
        } label: {
            HStack(spacing: 3) {
                Text(verbatim: isZh ? "\(total) 任务" : "\(total) tasks")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
            }
            .padding(.leading, 8)
            .padding(.trailing, 6)
            .frame(minHeight: 24)
            .background(mobileTheme.grouped, in: Capsule())
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(AppLocalization.string(isExpanded ? "收起子对话" : "展开子对话", locale: locale))
        .accessibilityIdentifier("conversation-expand-\(conversationID)")
    }

    private func expandedChildTaskRows(_ items: [SidebarTask], isLastInSection: Bool) -> some View {
        ForEach(Array(items.enumerated()), id: \.element.id) { childIndex, child in
            let childIsLast = isLastInSection && childIndex == items.count - 1
            if let onOpenTaskChat {
                Button {
                    onOpenTaskChat(child.taskId)
                } label: {
                    childTaskRowLabel(child, isLast: childIsLast)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("conversation-child-\(child.id)")
            } else {
                NavigationLink {
                    TaskConversationView(configuration: configuration, taskID: child.taskId)
                } label: {
                    childTaskRowLabel(child, isLast: childIsLast)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("conversation-child-\(child.id)")
            }
        }
    }

    private func childTaskRowLabel(_ child: SidebarTask, isLast: Bool) -> some View {
        let shape = groupRowShape(isFirst: false, isLast: isLast)
        return VStack(spacing: 0) {
            HStack(spacing: 10) {
                Circle().fill(mobileTheme.action).frame(width: 6, height: 6)
                Text(child.title)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(AppLocalization.string(childTaskStatusLabel(child), locale: locale))
                    .mobileTextStyle(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
            }
            .padding(.leading, 28)
            .padding(.trailing, 16)
            .frame(minHeight: 44)
            if !isLast {
                Rectangle()
                    .fill(mobileTheme.border.opacity(0.6))
                    .frame(height: 0.5)
                    .padding(.leading, 28)
                    .padding(.trailing, 16)
            }
        }
        .background(mobileTheme.grouped, in: shape)
        .contentShape(.hoverEffect, shape)
        .hoverEffect(.highlight)
    }

    private func childTaskStatusLabel(_ child: SidebarTask) -> String {
        switch child.status {
        case "completed": "已完成"
        case "cancelled": "已取消"
        case "failed": "执行失败"
        case "waiting_user": "需要你处理"
        case "running": "进行中"
        case "queued": "排队中"
        default: child.runStatus == "running" ? "进行中" : "待处理"
        }
    }
}

private extension ConversationsView {
    func reload() {
        Task {
            await state.load(using: GatewayClient(configuration: configuration))
        }
    }

    var renamePresented: Binding<Bool> {
        Binding(
            get: { renameTarget != nil },
            set: {
                if !$0 {
                    renameTarget = nil
                }
            }
        )
    }

    var deletePresented: Binding<Bool> {
        Binding(
            get: { deleteTarget != nil },
            set: {
                if !$0 {
                    deleteTarget = nil
                }
            }
        )
    }

    func rename() {
        guard let target = renameTarget else { return }
        renameTarget = nil
        Task {
            await state.rename(target, to: renameText, using: GatewayClient(configuration: configuration))
        }
    }

    func archive(_ conversation: ConversationSummary) {
        Task {
            await state.archive(conversation, using: GatewayClient(configuration: configuration))
        }
    }

    func togglePin(_ conversation: ConversationSummary) {
        Task {
            await state.togglePin(conversation, using: GatewayClient(configuration: configuration))
        }
    }

    func deleteConversation() {
        guard let target = deleteTarget else { return }
        deleteTarget = nil
        Task {
            if await state.delete(target, using: GatewayClient(configuration: configuration)) {
                onDelete(target.id)
            }
        }
    }
}

private struct ConversationSearchKey: Hashable {
    let configuration: GatewayConfiguration
    let query: String
    let assistantConversationID: String?
    let scope: ConversationHistoryScope
    let loadSessions: Bool
    let refreshToken: Int
}

struct ConversationDateSection: Identifiable {
    let id: String
    let title: String
    let conversations: [ConversationSummary]

    static func group(
        _ conversations: [ConversationSummary],
        now: Date = .now,
        calendar: Calendar = .current,
        locale: Locale = .current,
        bundle: Bundle = .main
    ) -> [ConversationDateSection] {
        let pinned = conversations.filter { $0.status == "pinned" }
        let unpinned = conversations.filter { $0.status != "pinned" }
        let standard = ISO8601DateFormatter()
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let unknownDate = Date.distantPast
        var groups: [Date: [ConversationSummary]] = [:]
        for conversation in unpinned {
            let date = fractional.date(from: conversation.updatedAt)
                ?? standard.date(from: conversation.updatedAt)
                ?? unknownDate
            groups[calendar.startOfDay(for: date), default: []].append(conversation)
        }
        var sections: [ConversationDateSection] = []
        if !pinned.isEmpty {
            sections.append(ConversationDateSection(
                id: "pinned",
                title: AppLocalization.string("已置顶", locale: locale, bundle: bundle),
                conversations: pinned
            ))
        }
        sections += groups.keys.sorted(by: >).map { day in
            let title: String
            let yesterday = calendar.date(byAdding: .day, value: -1, to: calendar.startOfDay(for: now))
            if day == calendar.startOfDay(for: now) {
                title = AppLocalization.string("今天", locale: locale, bundle: bundle)
            } else if day == yesterday {
                title = AppLocalization.string("昨天", locale: locale, bundle: bundle)
            } else if day == calendar.startOfDay(for: unknownDate) {
                title = AppLocalization.string("日期未知", locale: locale, bundle: bundle)
            } else {
                title = day.formatted(.dateTime.year().month().day().locale(locale))
            }
            return ConversationDateSection(id: String(day.timeIntervalSince1970), title: title, conversations: groups[day] ?? [])
        }
        return sections
    }
}

enum ConversationRowPresentation {
    private static let zhWeekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"]
    private static let enWeekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    private static let enMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    static func resolvedUnreadCount(
        live: ConversationUnreadItem?,
        fallback: Int?,
        hasUnreadSummary: Bool
    ) -> Int {
        if let live {
            return max(0, live.unreadCount)
        }
        return hasUnreadSummary ? 0 : max(0, fallback ?? 0)
    }

    static func resolvedHasActiveRun(
        live: ConversationUnreadItem?,
        fallback: Bool?,
        hasUnreadSummary: Bool
    ) -> Bool {
        if let live {
            return live.hasActiveRun
        }
        return hasUnreadSummary ? false : (fallback ?? false)
    }

    static func secondaryAgentName(
        agentID: String?,
        defaultAgentID: String?,
        agent: AgentSummary?,
        locale: Locale
    ) -> String? {
        let normalizedAgent = agentID?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        guard !normalizedAgent.isEmpty else { return nil }
        let normalizedDefaultRaw = defaultAgentID?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        let normalizedDefault = normalizedDefaultRaw.isEmpty ? "main" : normalizedDefaultRaw
        guard normalizedAgent != normalizedDefault, normalizedAgent != "main" else { return nil }
        let label = agent?.localizedName(locale).trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return label.isEmpty ? nil : label
    }

    static func formatTimestamp(
        _ date: Date,
        now: Date = .now,
        calendar: Calendar = .current,
        locale: Locale = .current,
        sectionID: String = ""
    ) -> String {
        let isZh = locale.language.languageCode?.identifier.hasPrefix("zh") ?? false
        let startOfToday = calendar.startOfDay(for: now)
        let startOfDate = calendar.startOfDay(for: date)
        let hour = calendar.component(.hour, from: date)
        let minute = calendar.component(.minute, from: date)
        let clock = String(format: "%02d:%02d", hour, minute)

        if startOfDate >= startOfToday {
            let diffMinutes = Int(now.timeIntervalSince(date) / 60)
            if diffMinutes < 1 {
                return isZh ? "刚刚" : "Now"
            }
            if diffMinutes < 60 {
                return isZh ? "\(diffMinutes)分钟前" : "\(diffMinutes)m"
            }
            return clock
        }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: startOfToday), startOfDate == yesterday {
            if sectionID != "pinned", sectionID != "search", !sectionID.isEmpty {
                return clock
            }
            return isZh ? "昨天 \(clock)" : "Yesterday"
        }
        let weekday = calendar.component(.weekday, from: now) // 1 = Sun, 2 = Mon, ...
        let daysSinceMonday = (weekday + 5) % 7
        if let weekStart = calendar.date(byAdding: .day, value: -daysSinceMonday, to: startOfToday),
           startOfDate >= weekStart
        {
            let index = max(0, min(6, calendar.component(.weekday, from: date) - 1))
            return isZh ? zhWeekdays[index] : enWeekdays[index]
        }
        let nowYear = calendar.component(.year, from: now)
        let year = calendar.component(.year, from: date)
        let month = calendar.component(.month, from: date)
        let day = calendar.component(.day, from: date)
        if year == nowYear {
            return isZh ? "\(month)/\(day)" : "\(enMonths[max(0, min(11, month - 1))]) \(day)"
        }
        return "\(year)/\(month)/\(day)"
    }
}

private struct ConversationsCreateActions: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let onChooseExpert: () -> Void
    let onCreate: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Button(action: onChooseExpert) {
                Label("选专家", systemImage: "person.2")
                    .lineLimit(1)
                    .padding(.horizontal, 12)
                    .frame(height: MobileDockLayout.controlHeight - 8)
                    .contentShape(.capsule)
            }
            .accessibilityIdentifier("conversations-choose-expert")
            Button(action: onCreate) {
                Label("新建对话", systemImage: "square.and.pencil")
                    .lineLimit(1)
                    .padding(.horizontal, 12)
                    .frame(height: MobileDockLayout.controlHeight - 8)
                    .foregroundStyle(mobileTheme.action)
                    .background(mobileTheme.action.opacity(0.12), in: .capsule)
            }
            .accessibilityIdentifier("conversations-new")
        }
        .buttonStyle(.plain)
        .font(.subheadline.weight(.semibold))
        .padding(4)
        .frame(height: MobileDockLayout.controlHeight)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conversations-capture-actions")
    }
}

private struct ConversationRow: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    let configuration: GatewayConfiguration
    let conversation: ConversationSummary
    let agent: AgentSummary?
    let secondaryAgentName: String?
    var sectionID = ""
    var unreadCount = 0
    var hasActiveRun = false

    private var previewText: String {
        conversation.lastMessagePreview?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    private var isUntitledPlaceholder: Bool {
        let raw = conversation.name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return raw.isEmpty || raw == "新对话" || raw.caseInsensitiveCompare("New chat") == .orderedSame
    }

    private var hasSecondLine: Bool {
        hasActiveRun || !previewText.isEmpty || secondaryAgentName != nil || conversation.status == "archived" || unreadCount > 0
    }

    var body: some View {
        HStack(spacing: 10) {
            if secondaryAgentName != nil {
                ConfiguredAgentAvatar(
                    configuration: configuration,
                    agent: agent,
                    size: 28,
                    active: false,
                    resolveUnconfigured: false
                )
            }
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    HStack(spacing: 5) {
                        if conversation.status == "pinned" {
                            Image(systemName: "pin.fill")
                                .font(.caption2)
                                .foregroundStyle(mobileTheme.action)
                                .accessibilityHidden(true)
                        }
                        Text(conversation.displayName)
                            .font(.callout.weight(unreadCount > 0 ? .semibold : .medium))
                            .foregroundStyle((conversation.status == "archived" || isUntitledPlaceholder)
                                ? mobileTheme.secondary : mobileTheme.foreground)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 8)
                    Text(verbatim: ConversationRowPresentation.formatTimestamp(
                        conversation.updatedAtDate,
                        locale: locale,
                        sectionID: sectionID
                    ))
                    .font(.caption)
                    .monospacedDigit()
                    .foregroundStyle(unreadCount > 0 ? mobileTheme.action : mobileTheme.tertiary)
                    .lineLimit(1)
                }
                if hasSecondLine {
                    HStack(spacing: 8) {
                        if hasActiveRun {
                            HStack(spacing: 5) {
                                Circle()
                                    .fill(mobileTheme.action)
                                    .frame(width: 6, height: 6)
                                Text("回复中…")
                                    .font(.footnote)
                                    .foregroundStyle(mobileTheme.action)
                                    .lineLimit(1)
                            }
                        } else {
                            HStack(spacing: 5) {
                                if let secondaryAgentName {
                                    Text(verbatim: secondaryAgentName)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(mobileTheme.secondary)
                                        .lineLimit(1)
                                }
                                if secondaryAgentName != nil, !previewText.isEmpty || conversation.status == "archived" {
                                    Text(verbatim: "·")
                                        .font(.caption)
                                        .foregroundStyle(mobileTheme.tertiary)
                                }
                                if !previewText.isEmpty {
                                    Text(verbatim: previewText)
                                        .font(.footnote)
                                        .foregroundStyle(mobileTheme.secondary)
                                        .lineLimit(1)
                                } else if conversation.status == "archived" {
                                    Text("已归档")
                                        .font(.caption)
                                        .foregroundStyle(mobileTheme.tertiary)
                                        .lineLimit(1)
                                }
                            }
                        }
                        Spacer(minLength: 4)
                        if unreadCount > 0 {
                            Text(verbatim: unreadCount > 99 ? "99+" : String(unreadCount))
                                .font(.caption2.weight(.bold))
                                .monospacedDigit()
                                .foregroundStyle(mobileTheme.onAction)
                                .padding(.horizontal, unreadCount > 9 ? 6 : 5)
                                .frame(minWidth: 18, minHeight: 18)
                                .background(mobileTheme.action, in: Capsule())
                                .accessibilityLabel("\(unreadCount) 条未读消息")
                        }
                    }
                }
            }
        }
        .padding(.vertical, 10)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        .accessibilityHint("打开对话")
    }
}

#Preview {
    NavigationStack {
        ConversationsView(configuration: .local, onSelect: { _ in }, onStartNew: {},
                          assistantConversationID: nil, onOpenSettings: {})
    }
    .environment(RealtimeVoiceCall())
}

private extension ConversationSummary {
    var updatedAtDate: Date {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return parser.date(from: updatedAt) ?? ISO8601DateFormatter().date(from: updatedAt) ?? .now
    }
}

private struct ConversationLoadingSkeleton: View {
    var body: some View {
        VStack(spacing: 0) {
            MobileListSkeleton(rows: 5)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, MobileDesignTokens.pagePaddingX)
        .accessibilityLabel("正在读取对话")
    }
}

struct PageSearchButton: View {
    let title: LocalizedStringKey
    @Binding var isOpen: Bool
    @Binding var query: String
    let accessibilityID: String

    init(_ title: LocalizedStringKey, isOpen: Binding<Bool>, query: Binding<String>, accessibilityID: String) {
        self.title = title
        _isOpen = isOpen
        _query = query
        self.accessibilityID = accessibilityID
    }

    var body: some View {
        MobileHeaderIconButton(isOpen ? "关闭" : title, systemImage: isOpen ? "xmark" : "magnifyingglass") {
            isOpen.toggle()
            if !isOpen {
                query = ""
            }
        }
        .accessibilityIdentifier(isOpen ? accessibilityID + "-close" : accessibilityID)
    }
}

struct PageSearchField: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let prompt: LocalizedStringKey
    @Binding var text: String
    @FocusState.Binding var focused: Bool
    let accessibilityID: String
    var autoFocus: Bool
    var onSubmit: () -> Void

    init(_ prompt: LocalizedStringKey, text: Binding<String>, focused: FocusState<Bool>.Binding,
         accessibilityID: String, autoFocus: Bool = true, onSubmit: @escaping () -> Void = {})
    {
        self.prompt = prompt
        _text = text
        _focused = focused
        self.accessibilityID = accessibilityID
        self.autoFocus = autoFocus
        self.onSubmit = onSubmit
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            TextField(prompt, text: $text)
                .textFieldStyle(.plain)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused($focused)
                .onSubmit { focused = false; onSubmit() }
                .accessibilityIdentifier(accessibilityID)
            if !text.isEmpty {
                Button("清除搜索", systemImage: "xmark.circle.fill") { text = "" }
                    .buttonStyle(.borderless)
                    .labelStyle(.iconOnly)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 46)
        .background(mobileTheme.panel, in: Capsule())
        .task {
            if autoFocus {
                focused = true
            }
        }
        .onDisappear { focused = false }
    }
}
