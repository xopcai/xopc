import SwiftUI

enum ConnectAppsPage: Sendable {
    case discover
    case installed
}

struct ConnectAppsDetailTarget: Identifiable {
    let id: String
    let category: CapabilityCategory
    let itemID: String
    let name: String
    let summary: String
    let iconUrl: String?
}

struct ConnectAppsSheet: View {
    let configuration: GatewayConfiguration
    @ObservedObject var store: SidebarConnectSummaryStore
    let onClose: () -> Void
    var onUseInChat: (String) -> Void = { _ in }

    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.locale) var locale
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @Environment(\.openURL) var openURL

    @State var recentAppID: String?
    @State var page: ConnectAppsPage = .discover
    @State var selectedCategory: ConnectAppsCategory = .all
    @State var activeElevatorSectionID: String?
    @State var elevatorJumpTarget: String?
    @State var elevatorUnlockTask: Task<Void, Never>?
    @State var pendingScrollSectionID: String?
    @State var query = ""
    @State var scopedList = false
    @State var installedQuery = ""
    @State var activeDetail: ConnectAppsDetailTarget?
    @State var pendingChatPrompt: String?
    @State var searchOpen = false

    var isZh: Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    var activeSearchBinding: Binding<String> {
        page == .discover ? $query : $installedQuery
    }

    var trimmedDiscoverQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var trimmedInstalledQuery: String {
        installedQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        VStack(spacing: 0) {
            if page == .discover {
                ScrollViewReader { scroll in
                    VStack(spacing: 0) {
                        discoverHeader
                        categoryChipsBar(scroll: scroll)
                        activeSearchChip
                        discoverScrollContent(scroll: scroll)
                    }
                }
            } else {
                installedHeader
                activeSearchChip
                installedScrollContent
            }
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            stickyBottomSearchBar
        }
        .onChange(of: store.visibleConnections.filter { $0.group != "available" }.map(\.id)) { old, new in
            if !old.isEmpty, let added = new.first(where: { !old.contains($0) }) {
                recentAppID = added
            }
        }
        .onChange(of: categories) { _, values in
            if !values.contains(selectedCategory) {
                selectedCategory = .all
            }
        }
        .onDisappear {
            elevatorUnlockTask?.cancel()
            elevatorUnlockTask = nil
        }
        .task(id: "\(ComposerDraftStore.accountScope(configuration))|\(locale.identifier)") {
            await store.refresh(using: configuration, locale: locale)
        }
        .sheet(item: $activeDetail, onDismiss: {
            guard let prompt = pendingChatPrompt else { return }
            pendingChatPrompt = nil
            onUseInChat(prompt)
        }) { target in
            CapabilitySettingsPanel(
                configuration: configuration,
                category: target.category.id,
                itemID: target.itemID,
                name: target.name,
                summary: target.summary,
                onChanged: {
                    if target.itemID == "mcp:setup" {
                        switchPage(to: .discover, category: .all)
                    }
                    Task { await store.refresh(using: configuration, locale: locale) }
                },
                onClose: { activeDetail = nil },
                onUseInChat: { prompt in
                    pendingChatPrompt = prompt
                    activeDetail = nil
                }
            ) {
                CapabilityLogo(
                    reference: target.iconUrl,
                    origin: configuration.baseURL,
                    label: target.itemID == "mcp:setup" ? "" : target.name,
                    symbol: target.category.symbol,
                    extent: 44
                )
            }
            .mobileSheetPreset(.large)
        }
    }
}

extension ConnectAppsSheet {
    func switchPage(to target: ConnectAppsPage, category: ConnectAppsCategory? = nil, scoped: Bool = false) {
        searchOpen = false
        if category != nil {
            query = ""
        }
        scopedList = scoped
        installedQuery = scoped ? query : ""
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            if let category {
                selectedCategory = category
                switch category {
                case .all:
                    pendingScrollSectionID = "connect-apps-top"
                case .device:
                    pendingScrollSectionID = CapabilityElevatorLogic.deviceSectionID
                case let .store(id):
                    pendingScrollSectionID = id
                }
            }
            page = target
        }
    }

    var discoverHeader: some View {
        ZStack {
            Text("connect_apps_title")
                .font(.headline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
                .padding(.horizontal, 56)
                .accessibilityAddTraits(.isHeader)

            HStack(spacing: 10) {
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 36, height: 36)
                        .background(mobileTheme.grouped, in: Circle())
                        .frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭")
                .accessibilityIdentifier("connect-apps-close")

                Spacer(minLength: 4)

                Button {
                    switchPage(to: .installed)
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 36, height: 36)
                        .background(mobileTheme.grouped, in: Circle())
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("connect_apps_mine")
                .accessibilityIdentifier("connect-apps-installed-pill")
            }
        }
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .padding(.bottom, 8)
    }

    var installedHeader: some View {
        HStack(spacing: 10) {
            Button {
                switchPage(to: .discover)
            } label: {
                Image(systemName: "chevron.left")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 36, height: 36)
                    .background(mobileTheme.grouped, in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("返回")
            .accessibilityIdentifier("connect-apps-back")

            Spacer(minLength: 4)

            Text("connect_apps_mine")
                .font(.headline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
                .accessibilityAddTraits(.isHeader)

            Spacer(minLength: 4)

            Color.clear
                .frame(width: 44, height: 44)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 14)
        .padding(.top, 10)
        .padding(.bottom, 8)
    }

    @ViewBuilder
    func categoryChipsBar(scroll: ScrollViewProxy) -> some View {
        let tabs = discoverElevatorTabs
        if !tabs.isEmpty {
            let ids = tabs.map(\.id)
            let effectiveActive = activeElevatorSectionID.flatMap { ids.contains($0) ? $0 : nil } ?? ids.first
            ElevatorCategoryBar(
                tabs: tabs,
                activeID: effectiveActive,
                horizontalPadding: 16,
                verticalPadding: 6
            ) { id in
                jumpDiscoverSection(id, using: scroll)
            }
            .accessibilityIdentifier("connect-apps-elevator-bar")
        }
    }

    func jumpDiscoverSection(_ id: String, using scroll: ScrollViewProxy) {
        activeElevatorSectionID = id
        elevatorJumpTarget = id
        elevatorUnlockTask?.cancel()
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            scroll.scrollTo("connect-apps-section-\(id)", anchor: .top)
        }
        elevatorUnlockTask = Task { @MainActor in
            do { try await Task.sleep(for: .milliseconds(420)) } catch { return }
            if elevatorJumpTarget == id {
                elevatorJumpTarget = nil
            }
        }
    }

    func clearDiscoverElevatorLock() {
        guard elevatorJumpTarget != nil else { return }
        elevatorUnlockTask?.cancel()
        elevatorUnlockTask = nil
        elevatorJumpTarget = nil
    }

    var categories: [ConnectAppsCategory] {
        var seen = Set<String>()
        return [.all, .device] + store.visibleConnections.compactMap { item in
            guard let id = item.storeCategory, seen.insert(id).inserted else { return nil }
            return .store(id)
        }
    }

    func categoryTitle(_ category: ConnectAppsCategory) -> String {
        switch category {
        case .all: AppLocalization.string("connect_apps_tab_all", locale: locale)
        case .device: AppLocalization.string("connect_apps_tab_device", locale: locale)
        case let .store(id): store.visibleConnections.first { $0.storeCategory == id }?.storeCategoryLabel ?? id
        }
    }

    @ViewBuilder
    var activeSearchChip: some View {
        let active = page == .discover ? trimmedDiscoverQuery : trimmedInstalledQuery
        if !searchOpen, !active.isEmpty {
            HStack {
                ActiveSearchChip(
                    query: active,
                    chipID: "connect-apps-active-search-chip",
                    clearID: "connect-apps-active-search-clear",
                    onEdit: { searchOpen = true },
                    onClear: { activeSearchBinding.wrappedValue = "" }
                )
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
        }
    }

    var stickyBottomSearchBar: some View {
        BottomActionSearchBar(
            title: page == .discover ? "connect_apps_search_placeholder" : "connect_apps_search_installed_placeholder",
            expanded: $searchOpen,
            query: activeSearchBinding,
            searchButtonID: "connect-apps-open-search",
            inputID: "connect-apps-search-input",
            closeButtonID: "connect-apps-search-clear",
            onSubmit: { searchOpen = false },
            onCollapse: { searchOpen = false },
            onClose: {
                searchOpen = false
                activeSearchBinding.wrappedValue = ""
            }
        ) {
            DockCreateButton(title: "connect_apps_create") {
                activeDetail = ConnectAppsDetailTarget(
                    id: "connections:mcp:setup", category: .connections, itemID: "mcp:setup",
                    name: AppLocalization.string("connect_apps_add_custom_mcp", locale: locale), summary: "", iconUrl: nil
                )
            }
            .padding(4)
            .accessibilityIdentifier("connect-apps-add-custom-mcp")
        }
    }
}
