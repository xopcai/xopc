import SwiftUI

struct AgentStoreView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let configuration: GatewayConfiguration
    @Binding var query: String
    @Binding var searchOpen: Bool
    let revision: Int
    let onInstalled: () -> Void
    let onExitStore: () -> Void
    let onOpenAgent: (String) -> Void

    @State private var result: StoreAgentCatalogPage?
    @State private var page = 1
    @State private var loading = false
    @State private var loadingMore = false
    @State private var failed = false
    @State private var loadMoreFailed = false
    @State private var hasMore = false
    @State private var localRevision = 0
    @State private var loadMoreTask: Task<Void, Never>?
    @State private var activeSection: String?
    @State private var elevatorTarget: String?
    @State private var elevatorUnlockTask: Task<Void, Never>?
    @State private var selectedItem: StoreAgentCatalogItem?

    private var requestKey: [String] {
        [query, String(revision), String(localRevision), locale.identifier]
    }

    private var fallbackCategoryTitle: String {
        locale.identifier.lowercased().hasPrefix("zh") ? "其他" : "Other"
    }

    private var sections: [AgentStoreCategorySection] {
        guard !loading, !failed, let result else { return [] }
        return AgentStoreElevatorLogic.sections(
            items: result.items,
            categories: result.categories,
            fallbackCategoryTitle: fallbackCategoryTitle
        )
    }

    private var elevatorTabs: [ElevatorTab] {
        sections.map { section in
            ElevatorTab(
                id: section.id,
                title: section.title,
                accessibilityID: "agent-store-tab-\(section.id)",
                showIndicatorDot: section.items.contains(where: \.isInstalled)
            )
        }
    }

    var body: some View {
        let currentSections = sections
        let sectionIDs = currentSections.map(\.id)
        let effectiveActive = activeSection.flatMap { sectionIDs.contains($0) ? $0 : nil } ?? sectionIDs.first

        ScrollViewReader { scroll in
            VStack(spacing: 0) {
                if !searchOpen, !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    HStack {
                        ActiveSearchChip(
                            query: query,
                            chipID: "capability-active-search-chip",
                            clearID: "capability-active-search-clear",
                            onEdit: { searchOpen = true },
                            onClear: { query = "" }
                        )
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                    .padding(.bottom, 6)
                }

                if !currentSections.isEmpty {
                    ElevatorCategoryBar(
                        tabs: elevatorTabs,
                        activeID: effectiveActive,
                        horizontalPadding: 18,
                        verticalPadding: 6
                    ) { sectionID in
                        jumpSection(sectionID, using: scroll)
                    }
                    .accessibilityIdentifier("agent-store-elevator-bar")
                }

                GeometryReader { viewport in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 8) {
                            Color.clear.frame(height: 0).id("agent-store-top").accessibilityHidden(true)
                            storeContent(sections: currentSections)
                        }
                        .elevatorContentBounds(space: "agent-store-elevator")
                        .padding(.horizontal, 18)
                        .padding(.top, 4)
                        .padding(.bottom, 16)
                    }
                    .coordinateSpace(name: "agent-store-elevator")
                    .onElevatorUserScrollStart { clearElevatorLock() }
                    .onPreferenceChange(ElevatorSectionFramesKey.self) { frames in
                        guard !sectionIDs.isEmpty, elevatorTarget == nil else { return }
                        if let resolved = CapabilityElevatorLogic.resolveActiveSection(
                            orderedIDs: sectionIDs,
                            frames: frames,
                            viewportHeight: viewport.size.height
                        ), resolved != activeSection {
                            activeSection = resolved
                        }
                    }
                    .accessibilityIdentifier("capability-catalog-agent-store")
                    .scrollDismissesKeyboard(.interactively)
                }
            }
            .onChange(of: sectionIDs) { _, ids in
                if let current = activeSection, ids.contains(current) {
                    return
                }
                activeSection = ids.first
            }
        }
        .task(id: requestKey) {
            await loadFirstPage()
        }
        .onDisappear {
            clearElevatorLock()
            loadMoreTask?.cancel()
            loadMoreTask = nil
            loadingMore = false
        }
        .sheet(item: $selectedItem) { item in
            AgentStoreDetailSheet(
                configuration: configuration,
                item: item,
                onInstalled: { agentId, version in
                    markItemInstalled(packageName: item.name, agentId: agentId, version: version)
                    onInstalled()
                },
                onViewInstalled: {
                    onExitStore()
                },
                onStartChat: { agentId in
                    onOpenAgent(agentId)
                }
            )
            .mobileSheetPreset(.large)
        }
    }
}

private extension AgentStoreView {
    @ViewBuilder
    func storeContent(sections currentSections: [AgentStoreCategorySection]) -> some View {
        let rows = result?.items ?? []
        if loading || (result == nil && !failed) {
            ProgressListSkeleton()
                .accessibilityIdentifier("agent-store-loading")
        } else if failed {
            MobileInlineBanner(
                message: AppLocalization.string("capability_load_failed", locale: locale),
                tone: .warning,
                actionLabel: AppLocalization.string("capability_retry", locale: locale),
                onAction: { localRevision += 1 }
            )
        } else if rows.isEmpty {
            ContentUnavailableView {
                Label(query.isEmpty ? "capability_empty" : "capability_no_matches", systemImage: "magnifyingglass")
            } actions: {
                if !query.isEmpty {
                    Button("capability_clear") { query = "" }
                }
            }
            .accessibilityIdentifier("agent-store-empty")
        } else if !currentSections.isEmpty {
            ForEach(currentSections) { section in
                VStack(alignment: .leading, spacing: 8) {
                    Text(verbatim: section.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.top, 10)
                        .padding(.bottom, 2)
                        .padding(.leading, 4)
                    ForEach(section.items) { item in
                        agentStoreRow(item)
                    }
                }
                .id("agent-store-section-\(section.id)")
                .elevatorSectionBounds(id: section.id, space: "agent-store-elevator")
            }
            paginationFooter
        } else {
            ForEach(rows) { item in
                agentStoreRow(item)
            }
            paginationFooter
        }
    }

    @ViewBuilder
    var paginationFooter: some View {
        if hasMore {
            HStack {
                Spacer()
                if loadingMore {
                    ProgressView()
                } else if loadMoreFailed {
                    Button("capability_retry") { loadMore() }
                        .font(.subheadline.weight(.medium))
                } else {
                    Color.clear
                        .frame(height: 1)
                        .onAppear { loadMore() }
                }
                Spacer()
            }
            .padding(.vertical, 12)
        }
    }

    func agentStoreRow(_ item: StoreAgentCatalogItem) -> some View {
        let title = item.localizedTitle(locale)
        let description = item.localizedDescription(locale)
        return Button {
            searchOpen = false
            selectedItem = item
        } label: {
            HStack(spacing: 12) {
                AgentStoreAvatar(
                    iconUrl: item.branding?.iconUrl,
                    emoji: item.agentMeta?.emoji,
                    origin: configuration.baseURL,
                    label: title,
                    extent: 48
                )
                agentStoreRowMeta(item, title: title, description: description)
                Spacer(minLength: 8)
                Text(item.isInstalled ? "capability_installed" : "capability_action_install")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(item.isInstalled ? mobileTheme.success : mobileTheme.actionFg)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(item.isInstalled ? mobileTheme.successSoft : mobileTheme.accentSoft, in: Capsule())
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 13)
            .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(18)))
        .accessibilityIdentifier("agent-store-row-\(item.name)")
    }

    func agentStoreRowMeta(_ item: StoreAgentCatalogItem, title: String, description: String) -> some View {
        let playbookCount = item.agentMeta?.playbooks?.count ?? 0
        let hasRoutines = !(item.agentMeta?.routines?.isEmpty ?? true)
        return VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 5) {
                Text(verbatim: title)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                if item.isVerified {
                    Image(systemName: "checkmark.seal.fill")
                        .font(.caption)
                        .foregroundStyle(mobileTheme.action)
                        .accessibilityLabel(Text("agent_store_verified"))
                }
            }
            if !description.isEmpty {
                Text(verbatim: description)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(2)
            }
            if playbookCount > 0 || hasRoutines {
                agentStoreBadges(playbookCount: playbookCount, hasRoutines: hasRoutines)
            }
        }
    }

    func agentStoreBadges(playbookCount: Int, hasRoutines: Bool) -> some View {
        HStack(spacing: 6) {
            if playbookCount > 0 {
                Text(verbatim: String(format: AppLocalization.string("agent_store_playbooks_count_fmt", locale: locale), playbookCount))
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(mobileTheme.canvas, in: Capsule())
            }
            if hasRoutines {
                Text("agent_store_has_routines")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(mobileTheme.secondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(mobileTheme.canvas, in: Capsule())
            }
        }
        .padding(.top, 2)
    }

    func jumpSection(_ sectionID: String, using scroll: ScrollViewProxy) {
        elevatorTarget = sectionID
        activeSection = sectionID
        elevatorUnlockTask?.cancel()
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            scroll.scrollTo("agent-store-section-\(sectionID)", anchor: .top)
        }
        elevatorUnlockTask = Task { @MainActor in
            do { try await Task.sleep(for: .milliseconds(420)) } catch { return }
            if elevatorTarget == sectionID {
                elevatorTarget = nil
            }
        }
    }

    func clearElevatorLock() {
        guard elevatorTarget != nil else { return }
        elevatorUnlockTask?.cancel()
        elevatorUnlockTask = nil
        elevatorTarget = nil
    }

    func loadFirstPage() async {
        clearElevatorLock()
        activeSection = nil
        loadMoreTask?.cancel()
        loadMoreTask = nil
        loadingMore = false
        loadMoreFailed = false
        let expectedKey = requestKey
        page = 1
        loading = true
        failed = false
        hasMore = false
        do {
            if !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                try await Task.sleep(for: .milliseconds(300))
            }
            let incoming = try await GatewayClient(configuration: configuration).fetchAgentStoreCatalog(
                query: query,
                page: 1,
                locale: locale.identifier
            )
            try Task.checkCancellation()
            guard requestKey == expectedKey else { return }
            result = StoreAgentCatalogPage.merge(current: nil, incoming: incoming, page: 1)
            page = 1
            hasMore = StoreAgentCatalogPage.hasMore(incoming: incoming, page: 1)
        } catch {
            if Task.isCancelled {
                return
            }
            if requestKey == expectedKey {
                failed = true
            }
        }
        if requestKey == expectedKey {
            loading = false
        }
    }

    func loadMore() {
        guard hasMore, !loading, !loadingMore, !failed else { return }
        let expectedKey = requestKey
        let nextPage = page + 1
        loadingMore = true
        loadMoreFailed = false
        loadMoreTask?.cancel()
        loadMoreTask = Task { @MainActor in
            do {
                let incoming = try await GatewayClient(configuration: configuration).fetchAgentStoreCatalog(
                    query: query,
                    page: nextPage,
                    locale: locale.identifier
                )
                try Task.checkCancellation()
                guard requestKey == expectedKey else { return }
                result = StoreAgentCatalogPage.merge(current: result, incoming: incoming, page: nextPage)
                page = nextPage
                hasMore = StoreAgentCatalogPage.hasMore(incoming: incoming, page: nextPage)
            } catch {
                if Task.isCancelled {
                    return
                }
                if requestKey == expectedKey {
                    loadMoreFailed = true
                }
            }
            if requestKey == expectedKey {
                loadingMore = false
            }
        }
    }

    func markItemInstalled(packageName: String, agentId: String, version: String?) {
        guard let current = result else { return }
        let updated = current.items.map { item in
            item.name == packageName ? item.markingInstalled(agentId: agentId, version: version) : item
        }
        result = StoreAgentCatalogPage(items: updated, categories: current.categories, meta: current.meta)
    }
}
