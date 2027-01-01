import SwiftUI

struct AssistantOverview: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let agent: AssistantRecord
    let conversation: ConversationSelection
    let allowsConversationSharing: Bool
    let onEdit: (AssistantRecord) -> Void
    let onModelSaved: (ConversationSelection) -> Void
    let onOpenConversation: (String, String, String) -> Void
    var onPrefillChat: (String) -> Void = { _ in }

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.locale) private var locale
    @State private var showingEdit = false
    @State private var tab = AssistantOverviewTab.tasks
    @State private var pagerProgress = PageScrollProgress()
    @State private var collapse: CGFloat = 0
    @State private var libraryOpened = false
    @State private var store = AssistantOverviewStore()
    @State private var pendingApproval: AssistantPendingItem?
    @State private var confirmingPending = false

    var body: some View {
        VStack(spacing: 0) {
            top
            MobilePagePager(pages: AssistantOverviewTab.allCases, selection: $tab, progress: pagerProgress) { page in
                overviewPage(page)
            }
            .accessibilityIdentifier("assistant-overview-pager")
        }
        .background(mobileTheme.canvas)
        .toolbar(.hidden, for: .navigationBar)
        .task { await store.refreshAll(configuration: configuration) }
        .alert("ada_pending_approve", isPresented: $confirmingPending, presenting: pendingApproval) { item in
            Button("取消", role: .cancel) {}
            Button("ada_pending_approve") { resolvePending(item, action: "approve") }
        } message: { item in
            Text([item.title, item.proposedAction?.label, item.preparedPayload?.preparedDraft].compactMap(\.self).joined(separator: "\n\n"))
        }
        .onChange(of: tab) {
            if tab == .library {
                libraryOpened = true
            }
        }
        .task(id: libraryOpened) {
            if libraryOpened, !store.deliveryLoaded, store.deliveryRetryReset == nil {
                await store.loadDeliveries(reset: true, configuration: configuration)
            }
        }
        .sheet(isPresented: $showingEdit) {
            AssistantProfileView(configuration: configuration, record: agent,
                                 conversation: conversation,
                                 onSaved: onEdit, onModelSaved: onModelSaved,
                                 allowsConversationSharing: allowsConversationSharing)
                .mobileSheetPreset(.large, background: mobileTheme.canvas)
        }
    }

    private func overviewPage(_ page: AssistantOverviewTab) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                Color.clear.frame(height: 1)
                    .onGeometryChange(for: CGFloat?.self) { proxy in
                        guard page == tab else { return nil }
                        return min(1, max(0, -proxy.frame(in: .named(page)).minY / 108))
                    } action: {
                        if let amount = $0 {
                            collapse = amount
                        }
                    }
                switch page {
                case .tasks:
                    tasks
                case .following:
                    followingTab
                case .library:
                    library
                }
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 22)
        }
        .coordinateSpace(name: page)
        .accessibilityIdentifier("assistant-overview-scroll")
        .refreshable {
            switch page {
            case .tasks:
                async let work: Void = store.loadWork(reset: true, configuration: configuration)
                async let pending: Void = store.refreshPending(configuration: configuration)
                _ = await (work, pending)
            case .following:
                await store.refreshFollowing(configuration: configuration)
            case .library:
                await store.loadDeliveries(reset: true, configuration: configuration)
            }
        }
    }

    private var top: some View {
        VStack(spacing: 8) {
            MobileHeaderIconButton("关闭", systemImage: "xmark", size: 44) { dismiss() }
                .frame(maxWidth: .infinity, alignment: .trailing)
                .accessibilityIdentifier("assistant-overview-close")
            Button { showingEdit = true } label: {
                AssistantAvatar(configuration: configuration, agent: agent, size: 112 - 48 * collapse, active: !reduceMotion)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("编辑助手")
            .accessibilityIdentifier("assistant-overview-avatar")
            Text(agent.displayName).font(.title2.weight(.semibold)).lineLimit(1)
            let taskAttentionCount = store.taskAttentionCount(fallback: 0)
            if taskAttentionCount > 0 {
                Label { Text("有 \(taskAttentionCount) 项待你处理") } icon: {
                    Circle().fill(mobileTheme.onAttention).frame(width: 6, height: 6)
                }
                .font(.subheadline).foregroundStyle(.secondary)
            }
            let followingBadge = store.followingBadgeCount
            SegmentedTabs(options: [
                SegmentOption(
                    id: AssistantOverviewTab.tasks,
                    title: "任务",
                    icon: "checklist",
                    count: taskAttentionCount > 0 ? taskAttentionCount : nil,
                    accessibilityID: "assistant-overview-tasks-tab"
                ),
                SegmentOption(
                    id: .following,
                    title: "assistant_overview_tab_following",
                    icon: "bell",
                    count: followingBadge > 0 ? followingBadge : nil,
                    accessibilityID: "assistant-overview-following-tab"
                ),
                SegmentOption(
                    id: .library,
                    title: "资料库",
                    icon: "doc.on.doc",
                    accessibilityID: "assistant-overview-library-tab"
                )
            ], selected: tab, label: "助理概览", swipeToSelect: !showingEdit, pagerProgress: pagerProgress) { next in
                MobileMotion.perform(MobileMotion.pagerDuration, reduceMotion: reduceMotion) { tab = next }
            }
            .accessibilityIdentifier("assistant-overview-tabs")
            .padding(.top, 8)
        }
        .padding(.horizontal, 18)
        .padding(.bottom, 8)
    }

    @ViewBuilder private var tasks: some View {
        HStack(spacing: 10) {
            Button {
                handoffToChat(AssistantOverviewDrafts.newTask(locale: locale))
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "plus")
                        .font(.caption.weight(.semibold))
                        .accessibilityHidden(true)
                    Text("新建")
                        .font(.subheadline.weight(.medium))
                        .lineLimit(1)
                }
                .foregroundStyle(mobileTheme.action)
                .padding(.horizontal, 14)
                .frame(minHeight: MobileDesignTokens.buttonHeightSm)
            }
            .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(18), restingBackground: mobileTheme.active))
            .accessibilityIdentifier("assistant-overview-new-task")
            Spacer()
        }
        .padding(.top, 4)

        if !store.workLoaded, !store.workError {
            MobileListSkeleton(rows: 3)
                .padding(.horizontal, 4)
                .accessibilityIdentifier("assistant-overview-work-loading")
        }
        if store.workError {
            Button("重试") { Task { await store.loadWork(reset: !store.workLoaded, configuration: configuration) } }
                .accessibilityIdentifier("assistant-overview-work-retry")
        }
        let attentionItems = store.current.filter(\.requiresAttention)
        let active = store.current.filter { !$0.requiresAttention }
        if !attentionItems.isEmpty || !store.pendingItems.isEmpty || store.pendingError != nil {
            heading("待你处理")
            ForEach(attentionItems) { taskRow($0) }
            ForEach(store.pendingItems) { pendingRow($0) }
            if let error = store.pendingError {
                Text(error).font(.caption).foregroundStyle(.red)
                Button("重试") { Task { await store.refreshPending(configuration: configuration) } }.disabled(store.pendingBusy)
            }
        }
        if !active.isEmpty {
            heading("当前任务")
            ForEach(active) { taskRow($0) }
        }
        if store.workLoaded, store.pendingLoaded, store.pendingItems.isEmpty, store.current.isEmpty, store.history.isEmpty {
            tasksEmptyState
        }
        if !store.history.isEmpty {
            heading("历史记录")
            let grouped = Dictionary(grouping: store.history) {
                Calendar.current.startOfDay(for: Date(timeIntervalSince1970: $0.updatedAt / 1000))
            }
            ForEach(grouped.keys.sorted(by: >), id: \.self) { date in
                Text(date, format: .dateTime.month().day()).font(.caption).foregroundStyle(.secondary)
                ForEach(grouped[date] ?? []) { taskRow($0) }
            }
        }
        if store.history.count < store.total {
            Button("加载更多") { Task { await store.loadWork(reset: false, configuration: configuration) } }
                .disabled(store.workLoading)
        }
    }

    private func pendingRow(_ item: AssistantPendingItem) -> some View {
        MobileCard(background: mobileTheme.grouped, padding: MobileDesignTokens.cardPaddingCompact) {
            VStack(alignment: .leading, spacing: 8) {
                Text(item.title).font(.subheadline.weight(.semibold))
                Text(item.summary).font(.caption).foregroundStyle(.secondary)
                if let draft = item.preparedPayload?.preparedDraft, !draft.isEmpty {
                    DisclosureGroup("review_prepared_draft") { Text(draft).textSelection(.enabled) }
                }
                HStack {
                    let label: LocalizedStringKey = item.requiresApproval ? "ada_pending_approve" : "ada_pending_handled"
                    Button(label) {
                        if item.requiresApproval {
                            pendingApproval = item
                            confirmingPending = true
                        } else {
                            resolvePending(item, action: "approve")
                        }
                    }.accessibilityIdentifier("assistant-pending-approve-\(item.id)")
                    Button("ada_pending_digest") { resolvePending(item, action: "move_to_digest") }
                        .accessibilityIdentifier("assistant-pending-digest-\(item.id)")
                }.buttonStyle(.bordered).disabled(store.pendingBusy || store.pendingError != nil)
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func resolvePending(_ item: AssistantPendingItem, action: String) {
        Task { await store.resolvePending(item, action: action, configuration: configuration) }
    }

    private func handoffToChat(_ draft: String) {
        onPrefillChat(draft)
        dismiss()
    }
}

private extension AssistantOverview {
    var tasksEmptyState: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(spacing: 8) {
                Image(systemName: "checklist")
                    .font(.title3)
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
                Text("暂无任务")
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.secondary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)

            AssistantOverviewStarterChipsView(
                chips: AssistantOverviewDrafts.taskStarterChips(locale: locale),
                idPrefix: "task-starter",
                onSelect: handoffToChat
            )
        }
    }

    var followingTab: some View {
        AssistantOverviewFollowingView(
            configuration: configuration,
            following: store.following,
            promotions: store.promotions,
            schedules: store.schedules,
            projectNames: store.projectNames,
            focusRules: store.focusRules,
            isInitialLoading: store.isFollowingInitialLoading,
            followingError: store.followingError,
            scheduleError: store.scheduleError,
            focusRulesError: store.focusRulesError,
            busyItemIDs: store.busyItemIDs,
            actionNotice: store.actionNotice,
            actionError: store.actionError,
            onRetryFollowing: { Task { await store.loadFollowingAndPromotions(configuration: configuration) } },
            onRetrySchedules: { Task { await store.loadSchedules(configuration: configuration) } },
            onRetryFocusRules: { Task { await store.loadFocusRules(configuration: configuration) } },
            onAcceptPromotion: { item in Task { await store.acceptPromotion(item, configuration: configuration) } },
            onDismissPromotion: { item in Task { await store.dismissPromotion(item, configuration: configuration) } },
            onToggleRecurring: { item in Task { await store.toggleRecurring(item, configuration: configuration) } },
            onStopRecurring: { item in Task { await store.stopRecurring(item, configuration: configuration) } },
            onToggleSchedule: { item in Task { await store.toggleSchedule(item, configuration: configuration) } },
            onRunScheduleNow: { item in Task { await store.runScheduleNow(item, configuration: configuration, locale: locale) } },
            onToggleFocusRule: { item in Task { await store.toggleFocusRule(item, configuration: configuration) } },
            onDeleteFocusRule: { item in Task { await store.deleteFocusRule(item, configuration: configuration) } },
            onOpenConversation: onOpenConversation,
            onPrefillChat: handoffToChat
        )
    }

    @ViewBuilder var library: some View {
        if !store.deliveryLoaded, store.deliveryRetryReset == nil {
            librarySkeleton
        }
        ForEach(store.deliveries) { item in
            let scope = item.task?.conversationId ?? agent.conversationId
            if let attachment = item.artifact?.attachment {
                ChatAttachmentPreview(attachment: attachment, configuration: configuration, conversationID: scope,
                                      capsule: true, showLibraryActions: false)
            } else {
                Button { openDelivery(item, conversationID: scope) } label: {
                    row(item.artifact?.title ?? item.reference?.title ?? item.task?.title ?? "",
                        subtitle: "成果", symbol: "doc")
                }
                .buttonStyle(.plain)
            }
        }
        if let offset = store.deliveryLoadingOffset, offset > 0 {
            ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 44)
                .accessibilityIdentifier("assistant-overview-library-loading-more")
        } else if let reset = store.deliveryRetryReset {
            Button("重试") { Task { await store.loadDeliveries(reset: reset, configuration: configuration) } }
                .frame(maxWidth: .infinity, minHeight: 44)
        } else if store.deliveryLoaded, store.deliveries.isEmpty, store.deliveryLoadingOffset == nil {
            ContentUnavailableView("暂无资料", systemImage: "doc.on.doc")
        } else if store.nextDelivery != nil {
            Button("加载更多") { Task { await store.loadDeliveries(reset: false, configuration: configuration) } }
                .frame(maxWidth: .infinity, minHeight: 44)
                .disabled(store.deliveryLoadingOffset != nil)
        }
    }

    var librarySkeleton: some View {
        MobileListSkeleton(rows: 3)
            .padding(.horizontal, 8)
            .accessibilityLabel("正在读取文件…")
            .accessibilityIdentifier("assistant-overview-library-loading")
    }

    func taskRow(_ task: AssistantOverviewWork) -> some View {
        NavigationLink {
            TaskConversationView(configuration: configuration, taskID: task.id)
        } label: {
            row(task.title, subtitle: task.statusLabel, symbol: "checkmark.circle", attention: task.requiresAttention)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("assistant-overview-task-\(task.id)")
    }

    func row(_ title: String, subtitle: LocalizedStringKey, symbol: String, attention: Bool = false) -> some View {
        Label {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.subheadline.weight(.semibold)).lineLimit(2)
                Text(subtitle).font(.caption).foregroundStyle(attention ? mobileTheme.onAttention : mobileTheme.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } icon: { Image(systemName: symbol).foregroundStyle(.secondary) }
            .frame(minHeight: 48)
            .padding(.horizontal, 10)
            .background(attention ? mobileTheme.attention : Color.clear, in: .rect(cornerRadius: mobileTheme.corner(14)))
            .contentShape(.rect)
    }

    func heading(_ title: LocalizedStringKey) -> some View {
        Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
            .padding(.top, 8).accessibilityAddTraits(.isHeader)
    }

    func openDelivery(_ item: AssistantOverviewDelivery, conversationID: String) {
        if let reference = item.reference, openTarget(reference.kind, id: reference.id) {
            return
        }
        if let artifact = item.artifact, artifact.availability == "available",
           let uri = artifact.uri, uri == "/api/music-generation/sessions/\(conversationID)/jobs/\(artifact.artifactId)/audio",
           UUID(uuidString: conversationID) != nil,
           !artifact.artifactId.isEmpty, artifact.artifactId.utf8.allSatisfy({
               (48 ... 57).contains($0) || (65 ... 90).contains($0) || (97 ... 122).contains($0) || $0 == 45 || $0 == 95
           })
        {
            let playback = GeneratedMusicPlayback.shared
            let track = GeneratedMusicTrack(configurationScope: ComposerDraftStore.accountScope(configuration),
                                            conversationID: conversationID, id: artifact.artifactId, title: artifact.title,
                                            source: item.task?.title ?? agent.displayName, lyrics: nil, duration: nil)
            if playback.track?.key != track.key {
                playback.play(track, streaming: {
                    try await GatewayClient(configuration: configuration).mediaPlaybackURL(path: uri)
                }) {
                    try await GatewayClient(configuration: configuration).downloadGeneratedMedia(path: uri, fileName: "music.mp3")
                }
            }
            playback.expanded = true
        } else if let task = item.task {
            _ = openTarget("task", id: task.id)
        } else {
            onOpenConversation(conversationID, agent.displayName, agent.agentId)
        }
    }

    func openTarget(_ kind: String, id: String) -> Bool {
        var components = URLComponents()
        components.scheme = "xopc"; components.host = "open"
        components.queryItems = [.init(name: "kind", value: kind), .init(name: "id", value: id)]
        guard let url = components.url, ChatMessageLink.resolve(url.absoluteString) != nil else { return false }
        openURL(url)
        return true
    }
}
