import SwiftUI
import UIKit

struct ChatSidebarView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject var store: ChatSidebarStore
    @Binding var menuConversationID: String?
    @Binding var displayOptionsOpen: Bool
    @State private var menuClosing = false
    let onClose: () -> Void
    let onNavigate: (HomeDestination) -> Void
    let onNew: () -> Void
    var onCreateProject: () -> Void = {}
    var userDisplayName: String = "XOPC"
    var userInitials: String = "X"
    var gatewayBaseURL: URL = URL(string: "http://127.0.0.1")!
    var connectPreviewItems: [SidebarConnectPreviewItem] = []
    var onOpenConnectApps: () -> Void = {}
    var recentConversations: [ConversationSummary] = []
    var hiddenConversationIDs: Set<String> = []
    var unreadByConversation: [String: ConversationUnreadItem] = [:]
    var hasUnreadSummary = false
    var selectedConversationID: String?
    var nextOffset: Int?
    var isPresented = true
    var isLoading = false
    var hasError = false
    var onOpenRecent: (ConversationSummary) -> Void = { _ in }
    var onLoadMore: () -> Void = {}
    var onRetry: () -> Void = {}
    var onReloadProjects: () -> Void = {}
    var onToggleProjectExpanded: (String) -> Void = { _ in }
    var onLoadMoreArchived: () -> Void = {}
    var onRetryArchived: () -> Void = {}
    var onDisplayOptionsChanged: () -> Void = {}
    var canDelete: (ConversationSummary) -> Bool = { _ in true }
    var onConversationAction: (SidebarConversationAction, ConversationSummary) -> Void = { _, _ in }

    private var activeProjectID: String? {
        guard let selectedConversationID else { return nil }
        return allVisibleConversations.first(where: { $0.key == selectedConversationID })?.projectId
            ?? store.projectGroups.first(where: { $0.sessions.contains(where: { $0.id == selectedConversationID }) })?.id
    }

    private var filteredRecentConversations: [ConversationSummary] {
        recentConversations.filter { isVisible($0) && $0.matchesSidebarFilter(store.filter) }
    }

    private var allVisibleConversations: [ConversationSummary] {
        if store.archivedOnly {
            return archivedRows
        }
        if store.groupBy == .projects {
            return (store.pinnedSessions + store.projectGroups.flatMap(\.sessions) + store.inboxSessions).filter(isVisible)
        }
        return filteredRecentConversations
    }

    private var archivedRows: [ConversationSummary] {
        store.archivedConversations.filter(isVisible)
    }

    private func isVisible(_ row: ConversationSummary) -> Bool {
        !hiddenConversationIDs.contains(row.id)
    }

    var body: some View {
        VStack(spacing: 8) {
            topBar
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    SidebarActiveFilterChip(
                        filter: store.filter,
                        archivedOnly: store.archivedOnly,
                        onClearFilter: { store.setFilter(.all); onDisplayOptionsChanged() },
                        onClearArchived: { store.setArchivedOnly(false); onDisplayOptionsChanged() }
                    )
                    if store.archivedOnly {
                        archivedContent
                    } else if store.groupBy == .projects {
                        projectsContent
                    } else {
                        recentContent
                    }
                }
                .padding(.bottom, 8)
                .transaction { $0.animation = nil }
            }
            .scrollIndicators(.hidden)
            .accessibilityIdentifier("chat-sidebar-list")
            bottomToolbar
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(mobileTheme.panel.ignoresSafeArea(edges: .vertical))
        .accessibilityHidden(menuConversationID != nil || displayOptionsOpen)
        .overlayPreferenceValue(SidebarDisplayOptionsAnchor.self) { anchor in
            displayOptionsOverlay(anchor: anchor)
        }
        .overlayPreferenceValue(SidebarConversationMenuAnchor.self) { anchor in
            conversationMenuOverlay(anchor: anchor)
        }
        .accessibilityAction(.escape) {
            if displayOptionsOpen {
                displayOptionsOpen = false
            } else if menuConversationID != nil {
                dismissConversationMenu()
            } else {
                onClose()
            }
        }
        .onChange(of: isPresented) { _, presented in
            if !presented {
                displayOptionsOpen = false
            }
        }
        .onChange(of: menuConversationExists) { _, exists in
            guard !exists else { return }
            menuConversationID = nil
        }
    }
}

private extension ChatSidebarView {
    var topBar: some View {
        HStack(spacing: 8) {
            Button {
                onNavigate(.settings)
            } label: {
                HStack(spacing: 10) {
                    Text(verbatim: userInitials)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                        .frame(width: 34, height: 34)
                        .background(mobileTheme.accentSoft, in: Circle())
                    Text(verbatim: userDisplayName)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .padding(.trailing, 8)
                .frame(minHeight: 44)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("设置") + Text(verbatim: " · \(userDisplayName)"))
            .accessibilityIdentifier("chat-sidebar-settings")

            Spacer(minLength: 4)

            HStack(spacing: 8) {
                Button {
                    onNavigate(.conversationSearch)
                } label: {
                    sidebarGlyph("SidebarSearch", size: 19)
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 44, height: 44)
                        .background(mobileTheme.grouped, in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("搜索对话")
                .accessibilityIdentifier("chat-sidebar-search")

                displayOptionsTrigger
            }
        }
        .padding(.leading, 4)
        .padding(.trailing, 2)
    }

    private var bottomToolbar: some View {
        HStack(spacing: 12) {
            Button(action: onNew) {
                HStack(spacing: 8) {
                    sidebarGlyph("SidebarCompose", size: 20)
                    Text("新建").font(.subheadline.weight(.semibold)).lineLimit(1)
                }
                .foregroundStyle(mobileTheme.action)
                .padding(.horizontal, 14)
                .frame(minWidth: 44, minHeight: 44)
                .background(mobileTheme.accentSoft, in: Capsule())
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("新建对话")
            .accessibilityIdentifier("chat-sidebar-new")

            Spacer(minLength: 0)

            connectAppsCapsule
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-sidebar-toolbar")
    }

    private var connectAppsCapsule: some View {
        Button(action: onOpenConnectApps) {
            HStack(spacing: 6) {
                if !connectPreviewItems.isEmpty {
                    HStack(spacing: -7) {
                        ForEach(Array(connectPreviewItems.prefix(3).enumerated()), id: \.element.id) { idx, item in
                            CapabilityLogo(
                                reference: item.iconUrl,
                                origin: gatewayBaseURL,
                                label: item.preferSymbol ? "" : item.name,
                                symbol: item.symbol,
                                extent: 22,
                                cornerRadius: 6
                            )
                            .padding(1.5)
                            .background(mobileTheme.grouped, in: .rect(cornerRadius: 7.5))
                            .zIndex(Double(3 - idx))
                        }
                    }
                } else {
                    Image(systemName: "link")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(width: 22, height: 22)
                        .accessibilityHidden(true)
                }
                Image(systemName: "plus")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(mobileTheme.panel)
                    .frame(width: 22, height: 22)
                    .background(mobileTheme.foreground, in: Circle())
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 10)
            .frame(minWidth: 44, minHeight: 44)
            .background(mobileTheme.grouped, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("connect_apps_title")
        .accessibilityIdentifier("chat-sidebar-connect-apps")
    }

    @ViewBuilder
    private var recentContent: some View {
        let visible = filteredRecentConversations
        let pinned = visible.filter { $0.status == "pinned" }
        let unpinned = visible.filter { $0.status != "pinned" }
        if !pinned.isEmpty {
            pinnedSection(pinned)
        }
        let periods = SidebarOrdering.groupRecentByPeriod(unpinned)
        if periods.isEmpty {
            sectionHeader("最近对话")
        } else {
            ForEach(Array(periods.enumerated()), id: \.element.period.rawValue) { _, bucket in
                sectionHeader(LocalizedStringKey(bucket.period.title))
                ForEach(bucket.items) { conversation in
                    historyRow(conversation, showProjectSubtitle: true)
                }
            }
        }
        paginationFooter(isEmpty: visible.isEmpty)
    }

    @ViewBuilder
    private var projectsContent: some View {
        let pinned = store.pinnedSessions.filter(isVisible)
        let pinnedIDs = Set(pinned.map(\.key))
        if !pinned.isEmpty {
            pinnedSection(pinned)
        }
        HStack(spacing: 4) {
            Text("项目")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            Button(action: onCreateProject) {
                Image(systemName: "folder.badge.plus")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 30, height: 30)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("新建项目")
            .accessibilityIdentifier("chat-sidebar-new-project")
        }
        .padding(.horizontal, 10)
        .padding(.top, 8)
        .padding(.bottom, 2)

        if store.projectsLoading, store.projectGroups.isEmpty, store.inboxSessions.isEmpty {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 44)
        } else if store.projectsError, store.projectGroups.isEmpty, store.inboxSessions.isEmpty {
            row("重试", symbol: "arrow.clockwise", action: onReloadProjects)
        } else {
            ForEach(Array(store.projectGroups.enumerated()), id: \.element.id) { idx, group in
                projectGroupView(group: group, index: idx, pinnedIDs: pinnedIDs)
            }
            let inbox = SidebarOrdering.filterUnpinned(store.inboxSessions.filter(isVisible), pinnedIDs: pinnedIDs)
            if !inbox.isEmpty {
                if !store.projectGroups.isEmpty {
                    Divider().padding(.horizontal, 8).padding(.vertical, 6)
                }
                Button { store.inboxCollapsed.toggle() } label: {
                    HStack(spacing: 6) {
                        Text("其他对话").font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.secondary)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(mobileTheme.secondary)
                            .rotationEffect(.degrees(store.inboxCollapsed ? 0 : 90))
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                if !store.inboxCollapsed {
                    ForEach(inbox) { conversation in
                        historyRow(conversation, showProjectSubtitle: false)
                    }
                }
            }
            if store.projectGroups.isEmpty, inbox.isEmpty, pinned.isEmpty {
                Text("暂无对话").font(.subheadline).foregroundStyle(mobileTheme.secondary).padding(.horizontal, 10).padding(.vertical, 12)
            }
        }
    }

    @ViewBuilder
    private func paginationFooter(isEmpty: Bool) -> some View {
        if isLoading {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 44).accessibilityIdentifier("chat-sidebar-loading")
        } else if hasError {
            row("重试", symbol: "arrow.clockwise", action: onRetry).accessibilityIdentifier("chat-sidebar-retry")
        } else if let nextOffset {
            row("加载更多", symbol: "chevron.down", action: onLoadMore)
                .accessibilityIdentifier("chat-sidebar-load-more")
                .onAppear {
                    if isPresented {
                        onLoadMore()
                    }
                }
                .id(nextOffset)
        } else if isEmpty {
            Text("暂无对话").font(.subheadline).foregroundStyle(mobileTheme.secondary).padding(.horizontal, 10).padding(.vertical, 12)
        }
    }

    var displayOptionsTrigger: some View {
        SidebarDisplayOptionsButton(isActiveFilter: store.archivedOnly || store.filter != .all, isOpen: displayOptionsOpen) {
            displayOptionsOpen.toggle()
        }
        .anchorPreference(key: SidebarDisplayOptionsAnchor.self, value: .bounds) { displayOptionsOpen ? $0 : nil }
    }

    var menuConversationExists: Bool {
        menuConversationID.map { id in allVisibleConversations.contains { $0.id == id } } ?? true
    }

    @ViewBuilder
    func pinnedSection(_ pinned: [ConversationSummary]) -> some View {
        let slice = SidebarPreferencesStore.resolvePinnedVisibility(
            pinned,
            activeID: selectedConversationID,
            isExpanded: store.pinnedExpanded,
            idOf: \.key
        )
        sectionHeader("置顶")
        ForEach(slice.visibleItems) { conversation in
            historyRow(conversation, showProjectSubtitle: true)
        }
        if slice.canToggle {
            Button {
                store.pinnedExpanded.toggle()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: slice.showLess ? "chevron.up" : "chevron.down")
                        .font(.caption2.weight(.semibold))
                    Text(slice.showLess ? "收起" : "展开其余 \(slice.remainingCount) 条")
                        .font(.caption.weight(.medium))
                    Spacer(minLength: 0)
                }
                .foregroundStyle(mobileTheme.secondary)
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat-sidebar-pinned-toggle")
        }
        Divider().padding(.horizontal, 8).padding(.vertical, 6)
    }

    func sectionHeader(_ title: LocalizedStringKey) -> some View {
        HStack(spacing: 4) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.secondary).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
        }
        .padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 2)
    }

    func projectGroupView(group: SidebarProjectGroup, index: Int, pinnedIDs: Set<String>) -> some View {
        var group = group
        let visible = group.sessions.filter(isVisible)
        group.sessionTotal = max(visible.count, group.sessionTotal - (group.sessions.count - visible.count))
        group.sessions = visible
        let unpinned = SidebarOrdering.filterUnpinned(visible, pinnedIDs: pinnedIDs)
        return SidebarProjectGroupBlock(
            group: group,
            isCollapsed: store.isProjectCollapsed(group.id, index: index, activeProjectID: activeProjectID),
            isExpanded: store.expandedProjectIDs.contains(group.id),
            isLoadingMore: store.loadingProjectIDs.contains(group.id),
            unpinned: unpinned,
            selectedConversationID: selectedConversationID,
            hasRunning: unpinned.contains { isRunning($0) },
            hasUnread: unpinned.contains { unreadCount(for: $0) > 0 },
            onToggleCollapsed: { store.toggleProjectCollapsed(group.id, index: index, activeProjectID: activeProjectID) },
            onToggleExpanded: { onToggleProjectExpanded(group.id) },
            rowContent: { historyRow($0, showProjectSubtitle: false) }
        )
    }

    @ViewBuilder
    var archivedContent: some View {
        sectionHeader("已归档")
        ForEach(archivedRows) { historyRow($0, showProjectSubtitle: true) }
        if store.archivedLoading {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 44)
        } else if store.archivedError {
            row("重试", symbol: "arrow.clockwise", action: onRetryArchived)
        } else if let next = store.archivedNextOffset {
            row("加载更多", symbol: "chevron.down", action: onLoadMoreArchived).onAppear(perform: onLoadMoreArchived).id(next)
        } else if archivedRows.isEmpty {
            Text("暂无已归档对话").font(.subheadline).foregroundStyle(mobileTheme.secondary).padding(.horizontal, 10).padding(.vertical, 12)
        }
    }

    func historyRow(_ conversation: ConversationSummary, showProjectSubtitle: Bool) -> some View {
        let selected = selectedConversationID == conversation.key
        let menuTarget = menuConversationID == conversation.key
        let count = unreadCount(for: conversation)
        let running = isRunning(conversation)
        let projectName = showProjectSubtitle ? conversation.projectId.flatMap { store.projectNames[$0] } : nil
        let relativeTime = SidebarOrdering.compactRelativeTime(isoString: conversation.updatedAt)
        return Button {
            onOpenRecent(conversation)
        } label: {
            SidebarConversationRowLabel(
                name: conversation.displayName, projectName: projectName, relativeTime: relativeTime,
                selected: selected, menuTarget: menuTarget, showsIndicator: running || count > 0,
                isAutomationRun: conversation.isAutomationRun,
                isAutomationSetup: conversation.isAutomationSetup,
                activeScheduleMode: conversation.activeSchedule?.mode
            )
        }
        .buttonStyle(SidebarConversationButtonStyle { openConversationMenu(conversation, haptic: true) })
        .background { SidebarSecondaryClick(enabled: isPresented && menuConversationID == nil && !menuClosing) { openConversationMenu(conversation, haptic: false) } }
        .anchorPreference(key: SidebarConversationMenuAnchor.self, value: .bounds) { menuTarget ? $0 : nil }
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue(count > 0 ? Text("\(count) 条未读消息") : Text(verbatim: ""))
        .accessibilityAction(named: Text("会话操作")) { openConversationMenu(conversation, haptic: false) }
        .accessibilityIdentifier("chat-sidebar-conversation-\(conversation.key)")
    }

    func displayOptionsOverlay(anchor: Anchor<CGRect>?) -> some View {
        GeometryReader { geometry in
            if let anchor, displayOptionsOpen {
                let rect = geometry[anchor]
                Color.clear.contentShape(Rectangle())
                    .onTapGesture { displayOptionsOpen = false }
                    .accessibilityHidden(true)
                SidebarDisplayOptionsMenuLayout(anchor: rect) {
                    SidebarDisplayOptionsMenu(
                        groupBy: store.groupBy, sortBy: store.sortBy, filter: store.filter, archivedOnly: store.archivedOnly,
                        canToggleCollapseAll: store.projectGroups.count > 1,
                        allProjectsCollapsed: store.allProjectsCollapsed(activeProjectID: activeProjectID),
                        onSelectGroupBy: { store.setGroupBy($0); onDisplayOptionsChanged() },
                        onSelectSortBy: { store.setSortBy($0) },
                        onSelectFilter: { store.setFilter($0); onDisplayOptionsChanged() },
                        onToggleArchivedOnly: { store.setArchivedOnly($0); onDisplayOptionsChanged() },
                        onToggleCollapseAll: { store.toggleAllProjectsCollapsed(activeProjectID: activeProjectID) },
                        onDismiss: { displayOptionsOpen = false }
                    )
                }
            }
        }
        .allowsHitTesting(displayOptionsOpen)
    }

    func conversationMenuOverlay(anchor: Anchor<CGRect>?) -> some View {
        GeometryReader { geometry in
            if let anchor, let menu = allVisibleConversations.first(where: { $0.key == menuConversationID }) {
                let row = geometry[anchor]
                Color.clear.contentShape(Rectangle()).onTapGesture { dismissConversationMenu() }.accessibilityHidden(true)
                SidebarConversationMenuLayout(row: row) {
                    let menuContent = SidebarConversationMenu(
                        conversation: menu,
                        canMarkRead: canMarkRead(menu),
                        canDelete: canDelete(menu),
                        onAction: { performConversationAction($0, conversation: menu) }
                    )
                    ViewThatFits(in: .vertical) {
                        menuContent
                        ScrollView { menuContent }
                    }
                    .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("chat-sidebar-conversation-menu")
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape) { dismissConversationMenu() }
                }
                .transition(reduceMotion ? .identity : .opacity.combined(with: .scale(scale: 0.97, anchor: UnitPoint(
                    x: row.minX / max(1, geometry.size.width), y: row.midY / max(1, geometry.size.height)
                ))))
            }
        }
        .allowsHitTesting(menuConversationID != nil || menuClosing)
    }

    func isRunning(_ conversation: ConversationSummary) -> Bool {
        unreadByConversation[conversation.key]?.hasActiveRun ?? (hasUnreadSummary ? false : conversation.hasActiveRun ?? false)
    }

    func unreadCount(for conversation: ConversationSummary) -> Int {
        ConversationRowPresentation.resolvedUnreadCount(
            live: unreadByConversation[conversation.key], fallback: conversation.unreadCount, hasUnreadSummary: hasUnreadSummary
        )
    }

    func canMarkRead(_ conversation: ConversationSummary) -> Bool {
        let transcriptID = unreadByConversation[conversation.key]?.transcriptId ?? conversation.transcriptId ?? ""
        return unreadCount(for: conversation) > 0 && !transcriptID.isEmpty
    }

    func row(_ title: LocalizedStringKey, symbol: String, action: @escaping () -> Void) -> some View {
        SidebarActionRow(title: title, symbol: symbol, action: action)
    }

    func openConversationMenu(_ conversation: ConversationSummary, haptic: Bool) {
        guard menuConversationID == nil, !menuClosing else { return }
        displayOptionsOpen = false
        if haptic {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
        }
        MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) { menuConversationID = conversation.key }
    }

    func dismissConversationMenu(then action: (() -> Void)? = nil) {
        guard menuConversationID != nil, !menuClosing else { return }
        menuClosing = true
        withAnimation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion)) { menuConversationID = nil } completion: {
            menuClosing = false; action?()
        }
    }

    func performConversationAction(_ action: SidebarConversationAction, conversation: ConversationSummary) {
        switch action {
        case .markRead, .pin, .unpin, .archive, .unarchive:
            onConversationAction(action, conversation)
            dismissConversationMenu()
        case .rename, .share, .delete:
            dismissConversationMenu { onConversationAction(action, conversation) }
        }
    }
}
