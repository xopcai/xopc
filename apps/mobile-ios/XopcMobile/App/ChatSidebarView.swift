import SwiftUI
import UIKit

struct ChatSidebarView: View {
    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @ObservedObject var store: ChatSidebarStore
    @Binding var menuConversationID: String?
    @Binding var displayOptionsOpen: Bool
    @State var menuClosing = false
    let onClose: () -> Void
    let onNavigate: (HomeDestination) -> Void
    let onNew: () -> Void
    var onCreateProject: () -> Void = {}
    var userDisplayName: String = "XOPC"
    var userInitials: String = "X"
    var gatewayBaseURL: URL = .init(string: "http://127.0.0.1")!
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

    var activeProjectID: String? {
        guard let selectedConversationID else { return nil }
        return allVisibleConversations.first(where: { $0.key == selectedConversationID })?.projectId
            ?? store.projectGroups.first(where: { $0.sessions.contains(where: { $0.id == selectedConversationID }) })?.id
    }

    var filteredRecentConversations: [ConversationSummary] {
        recentConversations.filter { isVisible($0) && $0.matchesSidebarFilter(store.filter) }
    }

    var allVisibleConversations: [ConversationSummary] {
        if store.archivedOnly {
            return archivedRows
        }
        if store.groupBy == .projects {
            return (store.pinnedSessions + store.projectGroups.flatMap(\.sessions) + store.inboxSessions).filter(isVisible)
        }
        return filteredRecentConversations
    }

    var archivedRows: [ConversationSummary] {
        store.archivedConversations.filter(isVisible)
    }

    func isVisible(_ row: ConversationSummary) -> Bool {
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
        .blur(radius: (menuConversationID != nil || displayOptionsOpen) ? 2.5 : 0)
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
                HStack(spacing: 9) {
                    Text(verbatim: userInitials)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                        .frame(width: 30, height: 30)
                        .background(mobileTheme.accentSoft, in: Circle())
                    Text(verbatim: userDisplayName)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .padding(.trailing, 6)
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
                    sidebarGlyph("SidebarSearch", size: 21)
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 44, height: 44)
                        .background(mobileTheme.canvas, in: Circle())
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("搜索对话")
                .accessibilityIdentifier("chat-sidebar-search")

                displayOptionsTrigger
            }
        }
        .padding(.leading, 2)
    }

    private var bottomToolbar: some View {
        HStack(spacing: 10) {
            Button(action: onNew) {
                HStack(spacing: 8) {
                    sidebarGlyph("SidebarCompose", size: 20)
                    Text("新建").font(.subheadline.weight(.semibold)).lineLimit(1)
                }
                .foregroundStyle(mobileTheme.action)
                .padding(.leading, 14)
                .padding(.trailing, 16)
                .padding(.vertical, 8)
                .frame(minHeight: 44)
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
            HStack(spacing: 5) {
                if !connectPreviewItems.isEmpty {
                    HStack(spacing: -5) {
                        ForEach(Array(connectPreviewItems.prefix(3).enumerated()), id: \.element.id) { idx, item in
                            CapabilityLogo(
                                reference: item.iconUrl,
                                origin: gatewayBaseURL,
                                label: item.preferSymbol ? "" : item.name,
                                symbol: item.symbol,
                                extent: 28,
                                cornerRadius: 8,
                                symbolSize: 16
                            )
                            .padding(1.5)
                            .background(mobileTheme.canvas, in: .rect(cornerRadius: 9.5))
                            .zIndex(Double(3 - idx))
                        }
                    }
                } else {
                    Image(systemName: "link")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .frame(width: 28, height: 28)
                        .background(mobileTheme.panel, in: .rect(cornerRadius: 8))
                        .accessibilityHidden(true)
                }
                Image(systemName: "plus")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .frame(width: 28, height: 28)
                    .background(mobileTheme.input, in: .rect(cornerRadius: 8))
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 8)
            .frame(height: 44)
            .background(mobileTheme.canvas, in: Capsule())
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
}
