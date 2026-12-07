import SwiftUI
import UIKit

enum SidebarConversationAction: String {
    case markRead = "mark-read", pin, unpin, rename, share, archive, unarchive, delete
}

private struct SidebarConversationMenuAnchor: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = nextValue() ?? value }
}

private struct SidebarDisplayOptionsAnchor: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = nextValue() ?? value }
}

struct ChatSidebarView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject var store: ChatSidebarStore
    @Binding var menuConversationID: String?
    @State private var menuClosing = false
    @State private var displayOptionsOpen = false
    let onClose: () -> Void
    let onNavigate: (HomeDestination) -> Void
    let onNew: () -> Void
    var onCreateProject: () -> Void = {}
    var recentConversations: [ConversationSummary] = []
    var unreadByConversation: [String: ConversationUnreadItem] = [:]
    var hasUnreadSummary = false
    var selectedConversationID: String?
    var nextOffset: Int?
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
    }

    private var allVisibleConversations: [ConversationSummary] {
        if store.archivedOnly { return store.archivedConversations }
        if store.groupBy == .projects {
            return store.pinnedSessions + store.projectGroups.flatMap(\.sessions) + store.inboxSessions
        }
        return recentConversations
    }

    var body: some View {
        VStack(spacing: 8) {
            topBar
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    if store.archivedOnly {
                        archivedContent
                    } else if store.groupBy == .projects {
                        projectsContent
                    } else {
                        recentContent
                    }
                }
                .padding(.bottom, 8)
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
            if displayOptionsOpen { displayOptionsOpen = false }
            else if menuConversationID != nil { dismissConversationMenu() }
            else { onClose() }
        }
        .onChange(of: allVisibleConversations.map(\.id)) { _, ids in
            if let menuConversationID, !ids.contains(menuConversationID) { self.menuConversationID = nil }
        }
    }

    private var topBar: some View {
        HStack(spacing: 0) {
            Text("对话").font(.title2.weight(.semibold)).lineLimit(1)
            Spacer(minLength: 8)
            sidebarIcon("全部对话", icon: "SidebarHistory", identifier: "chat-sidebar-history") { onNavigate(.conversations) }
            sidebarIcon("更多", icon: "ChatDockMore", identifier: "chat-sidebar-more") { onNavigate(.moreBrowse) }
            circleButton("关闭导航", symbol: "xmark", action: onClose).accessibilityIdentifier("chat-sidebar-close")
        }
        .padding(.leading, 10)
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
            HStack(spacing: 0) {
                sidebarIcon("搜索对话", icon: "SidebarSearch", identifier: "chat-sidebar-search") { onNavigate(.conversationSearch) }
                sidebarIcon("设置", icon: "SidebarSettings", identifier: "chat-sidebar-settings") { onNavigate(.settings) }
            }
            .padding(.horizontal, 4)
            .background(mobileTheme.grouped, in: Capsule())
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-sidebar-toolbar")
    }

    @ViewBuilder
    private var recentContent: some View {
        let pinned = recentConversations.filter { $0.status == "pinned" }
        let unpinned = recentConversations.filter { $0.status != "pinned" }
        if !pinned.isEmpty {
            sectionHeader("置顶", trailingOptions: true)
            ForEach(pinned) { conversation in
                historyRow(conversation, showProjectSubtitle: true)
            }
            Divider().padding(.horizontal, 8).padding(.vertical, 6)
        }
        let periods = SidebarOrdering.groupRecentByPeriod(unpinned)
        if periods.isEmpty {
            sectionHeader("最近对话", trailingOptions: pinned.isEmpty)
        } else {
            ForEach(Array(periods.enumerated()), id: \.element.period.rawValue) { idx, bucket in
                sectionHeader(LocalizedStringKey(bucket.period.title), trailingOptions: pinned.isEmpty && idx == 0)
                ForEach(bucket.items) { conversation in
                    historyRow(conversation, showProjectSubtitle: true)
                }
            }
        }
        paginationFooter
    }

    @ViewBuilder
    private var projectsContent: some View {
        let pinned = store.pinnedSessions
        let pinnedIDs = Set(pinned.map(\.key))
        if !pinned.isEmpty {
            sectionHeader("置顶", trailingOptions: true)
            ForEach(pinned) { conversation in
                historyRow(conversation, showProjectSubtitle: true)
            }
            Divider().padding(.horizontal, 8).padding(.vertical, 6)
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
            if pinned.isEmpty {
                displayOptionsTrigger
            }
        }
        .padding(.horizontal, 10)
        .padding(.top, 8)
        .padding(.bottom, 2)

        if store.projectsLoading && store.projectGroups.isEmpty && store.inboxSessions.isEmpty {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 44)
        } else if store.projectsError && store.projectGroups.isEmpty && store.inboxSessions.isEmpty {
            row("重试", symbol: "arrow.clockwise", action: onReloadProjects)
        } else {
            ForEach(Array(store.projectGroups.enumerated()), id: \.element.id) { idx, group in
                projectGroupView(group: group, index: idx, pinnedIDs: pinnedIDs)
            }
            let inbox = store.inboxSessions.filter { !pinnedIDs.contains($0.key) }
            if !inbox.isEmpty {
                if !store.projectGroups.isEmpty {
                    Divider().padding(.horizontal, 8).padding(.vertical, 6)
                }
                Button { store.inboxCollapsed.toggle() } label: {
                    HStack(spacing: 6) {
                        Text("独立会话").font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.secondary)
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
            if store.projectGroups.isEmpty && inbox.isEmpty && pinned.isEmpty {
                Text("暂无对话").font(.subheadline).foregroundStyle(mobileTheme.secondary).padding(.horizontal, 10).padding(.vertical, 12)
            }
        }
    }

    private func projectGroupView(group: SidebarProjectGroup, index: Int, pinnedIDs: Set<String>) -> some View {
        let unpinned = group.sessions.filter { !pinnedIDs.contains($0.key) }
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
    private var archivedContent: some View {
        sectionHeader("已归档", trailingOptions: true)
        ForEach(store.archivedConversations) { historyRow($0, showProjectSubtitle: true) }
        if store.archivedLoading {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 44)
        } else if store.archivedError {
            row("重试", symbol: "arrow.clockwise", action: onRetryArchived)
        } else if let next = store.archivedNextOffset {
            row("加载更多", symbol: "chevron.down", action: onLoadMoreArchived).onAppear(perform: onLoadMoreArchived).id(next)
        } else if store.archivedConversations.isEmpty {
            Text("暂无已归档对话").font(.subheadline).foregroundStyle(mobileTheme.secondary).padding(.horizontal, 10).padding(.vertical, 12)
        }
    }

    @ViewBuilder
    private var paginationFooter: some View {
        if isLoading {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 44).accessibilityIdentifier("chat-sidebar-loading")
        } else if hasError {
            row("重试", symbol: "arrow.clockwise", action: onRetry).accessibilityIdentifier("chat-sidebar-retry")
        } else if let nextOffset {
            row("加载更多", symbol: "chevron.down", action: onLoadMore)
                .accessibilityIdentifier("chat-sidebar-load-more").onAppear(perform: onLoadMore).id(nextOffset)
        } else if recentConversations.isEmpty {
            Text("暂无对话").font(.subheadline).foregroundStyle(mobileTheme.secondary).padding(.horizontal, 10).padding(.vertical, 12)
        }
    }

    private var displayOptionsTrigger: some View {
        SidebarDisplayOptionsButton(isActiveFilter: store.archivedOnly, isOpen: displayOptionsOpen) {
            displayOptionsOpen.toggle()
        }
        .anchorPreference(key: SidebarDisplayOptionsAnchor.self, value: .bounds) { displayOptionsOpen ? $0 : nil }
    }

    private func sectionHeader(_ title: LocalizedStringKey, trailingOptions: Bool) -> some View {
        HStack(spacing: 4) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(mobileTheme.secondary).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            if trailingOptions { displayOptionsTrigger }
        }
        .padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 2)
    }
}

private extension ChatSidebarView {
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
            HStack(spacing: 8) {
                if running || count > 0 {
                    Circle().fill(mobileTheme.action).frame(width: 7, height: 7).accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: conversation.displayName)
                        .font(.subheadline.weight(selected ? .semibold : .regular))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    if let projectName, !projectName.isEmpty {
                        Text(verbatim: projectName)
                            .font(.caption2)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if !relativeTime.isEmpty {
                    Text(verbatim: relativeTime)
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(mobileTheme.secondary.opacity(0.85))
                }
            }
            .frame(minHeight: projectName == nil ? 42 : 48)
            .padding(.horizontal, 10)
            .contentShape(.rect)
            .background(menuTarget ? mobileTheme.active : selected ? mobileTheme.accentSoft : .clear,
                        in: .rect(cornerRadius: mobileTheme.corner(10)))
        }
        .buttonStyle(SidebarConversationButtonStyle { openConversationMenu(conversation, haptic: true) })
        .background { SidebarSecondaryClick(enabled: menuConversationID == nil && !menuClosing) { openConversationMenu(conversation, haptic: false) } }
        .anchorPreference(key: SidebarConversationMenuAnchor.self, value: .bounds) { menuTarget ? $0 : nil }
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue(count > 0 ? Text("\(count) 条未读消息") : Text(verbatim: ""))
        .accessibilityAction(named: Text("会话操作")) { openConversationMenu(conversation, haptic: false) }
        .accessibilityIdentifier("chat-sidebar-conversation-\(conversation.key)")
    }

    @ViewBuilder
    func displayOptionsOverlay(anchor: Anchor<CGRect>?) -> some View {
        GeometryReader { geometry in
            if let anchor, displayOptionsOpen {
                let rect = geometry[anchor]
                Color.clear.contentShape(Rectangle())
                    .onTapGesture { displayOptionsOpen = false }
                    .accessibilityHidden(true)
                SidebarDisplayOptionsMenu(
                    groupBy: store.groupBy, sortBy: store.sortBy, archivedOnly: store.archivedOnly,
                    canToggleCollapseAll: store.projectGroups.count > 1,
                    allProjectsCollapsed: store.allProjectsCollapsed(activeProjectID: activeProjectID),
                    onSelectGroupBy: { store.setGroupBy($0); onDisplayOptionsChanged() },
                    onSelectSortBy: { store.setSortBy($0) },
                    onToggleArchivedOnly: { store.setArchivedOnly($0); onDisplayOptionsChanged() },
                    onToggleCollapseAll: { store.toggleAllProjectsCollapsed(activeProjectID: activeProjectID) },
                    onDismiss: { displayOptionsOpen = false }
                )
                .position(
                    x: min(max(128, rect.maxX - 116), geometry.size.width - 124),
                    y: min(rect.maxY + 104, geometry.size.height - 130)
                )
            }
        }
        .allowsHitTesting(displayOptionsOpen)
    }

    @ViewBuilder
    func conversationMenuOverlay(anchor: Anchor<CGRect>?) -> some View {
        GeometryReader { geometry in
            if let anchor, let menu = allVisibleConversations.first(where: { $0.key == menuConversationID }) {
                let row = geometry[anchor]
                Color.clear.contentShape(Rectangle()).onTapGesture { dismissConversationMenu() }.accessibilityHidden(true)
                SidebarConversationMenuLayout(row: row) {
                    ViewThatFits(in: .vertical) {
                        conversationMenu(menu)
                        ScrollView { conversationMenu(menu) }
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

    func circleButton(_ title: LocalizedStringKey, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.title3).frame(width: 46, height: 46).background(mobileTheme.card, in: Circle())
        }.buttonStyle(.plain).accessibilityLabel(title)
    }

    func sidebarIcon(_ title: LocalizedStringKey, icon: String, identifier: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            sidebarGlyph(icon, size: 22).foregroundStyle(mobileTheme.foreground).frame(width: 44, height: 44).contentShape(.rect)
        }.buttonStyle(.plain).accessibilityLabel(title).accessibilityIdentifier(identifier)
    }

    func sidebarGlyph(_ icon: String, size: CGFloat) -> some View {
        Image(icon).renderingMode(.template).resizable().frame(width: size, height: size).accessibilityHidden(true)
    }

    func row(_ title: LocalizedStringKey, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: symbol).font(.body.weight(.medium)).foregroundStyle(mobileTheme.secondary)
                    .frame(width: 24, height: 24).accessibilityHidden(true)
                Text(title).lineLimit(1)
                Spacer(minLength: 0)
            }.frame(minHeight: 44).padding(.horizontal, 10).contentShape(.rect)
        }.buttonStyle(.plain)
    }

    func openConversationMenu(_ conversation: ConversationSummary, haptic: Bool) {
        guard menuConversationID == nil, !menuClosing else { return }
        displayOptionsOpen = false
        if haptic { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
        MobileMotion.perform(MobileMotion.exitDuration, reduceMotion: reduceMotion) { menuConversationID = conversation.key }
    }

    func dismissConversationMenu(then action: (() -> Void)? = nil) {
        guard menuConversationID != nil, !menuClosing else { return }
        menuClosing = true
        withAnimation(MobileMotion.animation(MobileMotion.microDuration, reduceMotion: reduceMotion)) { menuConversationID = nil } completion: {
            menuClosing = false
            action?()
        }
    }

    func conversationMenu(_ conversation: ConversationSummary) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if conversation.status == "archived" {
                menuAction(.unarchive, "取消归档", icon: "tray.and.arrow.up", conversation: conversation)
                Divider().padding(.horizontal, 12)
                menuAction(.delete, "删除", icon: "trash", conversation: conversation).disabled(!canDelete(conversation))
            } else {
                if canMarkRead(conversation) { menuAction(.markRead, "标为已读", icon: "checkmark.circle", conversation: conversation) }
                if conversation.status == "pinned" { menuAction(.unpin, "取消置顶", icon: "pin.slash", conversation: conversation) }
                else { menuAction(.pin, "置顶", icon: "pin", conversation: conversation) }
                menuAction(.rename, "重命名", icon: "pencil", conversation: conversation)
                menuAction(.share, "分享", icon: "square.and.arrow.up", conversation: conversation)
                menuAction(.archive, "归档", icon: "archivebox", conversation: conversation)
                Divider().padding(.horizontal, 12)
                menuAction(.delete, "删除", icon: "trash", conversation: conversation).disabled(!canDelete(conversation))
            }
        }
        .padding(.vertical, 6)
    }

    func menuAction(_ action: SidebarConversationAction, _ title: LocalizedStringKey, icon: String, conversation: ConversationSummary) -> some View {
        Button(role: action == .delete ? .destructive : nil) {
            switch action {
            case .markRead, .pin, .unpin, .archive, .unarchive:
                onConversationAction(action, conversation)
                dismissConversationMenu()
            case .rename, .share, .delete:
                dismissConversationMenu { onConversationAction(action, conversation) }
            }
        } label: {
            Label { Text(title) } icon: { Image(systemName: icon).frame(width: 22) }
                .font(.body).foregroundStyle(action == .delete ? mobileTheme.danger : mobileTheme.foreground)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.horizontal, 14).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("chat-sidebar-action-\(action.rawValue)")
    }
}
