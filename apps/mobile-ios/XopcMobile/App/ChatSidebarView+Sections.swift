import SwiftUI
import UIKit

extension ChatSidebarView {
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
        let hasRunning = unpinned.contains { isRunning($0) }
        let hasUnread = !hasRunning && unpinned.contains { unreadCount(for: $0) > 0 }
        return SidebarProjectGroupBlock(
            group: group,
            isCollapsed: store.isProjectCollapsed(group.id, index: index, activeProjectID: activeProjectID),
            isExpanded: store.expandedProjectIDs.contains(group.id),
            isLoadingMore: store.loadingProjectIDs.contains(group.id),
            unpinned: unpinned,
            selectedConversationID: selectedConversationID,
            hasRunning: hasRunning,
            hasUnread: hasUnread,
            animateIndicator: isPresented,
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
        let indicator = SidebarConversationIndicator.resolve(isRunning: running, unreadCount: count)
        let projectName = showProjectSubtitle ? conversation.projectId.flatMap { store.projectNames[$0] } : nil
        let relativeTime = SidebarOrdering.compactRelativeTime(isoString: conversation.updatedAt)
        return Button {
            onOpenRecent(conversation)
        } label: {
            SidebarConversationRowLabel(
                name: conversation.displayName, projectName: projectName, relativeTime: relativeTime,
                selected: selected, menuTarget: menuTarget, indicator: indicator,
                animateIndicator: isPresented,
                isAutomationRun: conversation.isAutomationRun,
                isAutomationSetup: conversation.isAutomationSetup,
                activeScheduleMode: conversation.activeSchedule?.mode,
                channelIconPath: conversation.sidebarChannelIconPath,
                gatewayOrigin: gatewayBaseURL
            )
        }
        .buttonStyle(SidebarConversationButtonStyle { openConversationMenu(conversation, haptic: true) })
        .background { SidebarSecondaryClick(enabled: isPresented && menuConversationID == nil && !menuClosing) { openConversationMenu(conversation, haptic: false) } }
        .anchorPreference(key: SidebarConversationMenuAnchor.self, value: .bounds) { menuTarget ? $0 : nil }
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue(running ? Text("正在回答") : (count > 0 ? Text("\(count) 条未读消息") : Text(verbatim: "")))
        .accessibilityAction(named: Text("会话操作")) { openConversationMenu(conversation, haptic: false) }
        .accessibilityIdentifier("chat-sidebar-conversation-\(conversation.key)")
    }

    func displayOptionsOverlay(anchor: Anchor<CGRect>?) -> some View {
        GeometryReader { geometry in
            if let anchor, displayOptionsOpen {
                let rect = geometry[anchor]
                MobileFloatingMenuScrim(edges: .vertical) {
                    displayOptionsOpen = false
                }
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
                .transition(reduceMotion ? .identity : .opacity.combined(with: .scale(scale: 0.96, anchor: .topTrailing)))
            }
        }
        .allowsHitTesting(displayOptionsOpen)
    }

    // swiftlint:disable:next function_body_length
    func conversationMenuOverlay(anchor: Anchor<CGRect>?) -> some View {
        GeometryReader { geometry in
            if let anchor, let menu = allVisibleConversations.first(where: { $0.key == menuConversationID }) {
                let row = geometry[anchor]
                let showProjectSubtitle = store.archivedOnly || store.groupBy != .projects || menu.status == "pinned"
                let projectName = showProjectSubtitle ? menu.projectId.flatMap { store.projectNames[$0] } : nil
                let relativeTime = SidebarOrdering.compactRelativeTime(isoString: menu.updatedAt)
                let running = isRunning(menu)
                let unread = unreadCount(for: menu)
                let indicator = SidebarConversationIndicator.resolve(isRunning: running, unreadCount: unread)
                MobileFloatingMenuScrim(edges: .vertical) {
                    dismissConversationMenu()
                }

                SidebarConversationMenuLayout(row: row) {
                    SidebarConversationRowLabel(
                        name: menu.displayName,
                        projectName: projectName,
                        relativeTime: relativeTime,
                        selected: true,
                        menuTarget: false,
                        indicator: indicator,
                        animateIndicator: isPresented,
                        isAutomationRun: menu.isAutomationRun,
                        isAutomationSetup: menu.isAutomationSetup,
                        activeScheduleMode: menu.activeSchedule?.mode,
                        channelIconPath: menu.sidebarChannelIconPath,
                        gatewayOrigin: gatewayBaseURL,
                        spotlight: true
                    )
                    .scaleEffect(reduceMotion ? 1.0 : 1.015)
                    .onTapGesture { dismissConversationMenu() }
                    .accessibilityHidden(true)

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
                    .mobileFloatingMenuSurface()
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("chat-sidebar-conversation-menu")
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape) { dismissConversationMenu() }
                }
                .transition(reduceMotion ? .identity : .opacity.combined(with: .scale(scale: 0.96, anchor: UnitPoint(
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
        guard menuConversationID != nil, !menuClosing else { return }
        switch action {
        case .markRead, .pin, .unpin, .archive, .unarchive:
            onConversationAction(action, conversation)
            dismissConversationMenu()
        case .rename, .share, .delete:
            dismissConversationMenu { onConversationAction(action, conversation) }
        }
    }
}
