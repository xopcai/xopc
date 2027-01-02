// swiftlint:disable file_length
import CoreImage.CIFilterBuiltins
import Photos
import SwiftUI
import UIKit

private let capabilityQrContext = CIContext()
private let capabilityExpandedDetent = PresentationDetent.fraction(0.82)

enum CapabilityBadgeTone: Sendable {
    case ready, warning, neutral
}

struct CapabilityStatusBadge: Sendable {
    let key: String
    let tone: CapabilityBadgeTone
}

struct CapabilityCardLabel<Leading: View, Trailing: View>: View {
    @Environment(\.mobileTheme) private var theme
    let title: String
    let description: String?
    var statusBadge: CapabilityStatusBadge?
    var hoverEnabled = true
    @ViewBuilder let leading: () -> Leading
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        HStack(spacing: 14) {
            leading()
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(verbatim: title).font(.body.weight(.medium)).lineLimit(1)
                    if let statusBadge {
                        Text(LocalizedStringKey(statusBadge.key))
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(badgeForeground(statusBadge.tone))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(badgeBackground(statusBadge.tone), in: .capsule)
                            .lineLimit(1)
                    }
                }
                if let description, !description.isEmpty {
                    Text(verbatim: description).font(.footnote).foregroundStyle(theme.secondary).lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            trailing()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(minHeight: 76)
        .contentShape(.rect)
        .contentShape(.hoverEffect, .rect(cornerRadius: theme.corner(18)))
        .hoverEffect(.highlight, isEnabled: hoverEnabled)
    }

    private func badgeForeground(_ tone: CapabilityBadgeTone) -> Color {
        switch tone {
        case .ready: theme.success
        case .warning: theme.warningForeground
        case .neutral: theme.secondary
        }
    }

    private func badgeBackground(_ tone: CapabilityBadgeTone) -> Color {
        switch tone {
        case .ready: theme.successSoft
        case .warning: theme.warningFill
        case .neutral: theme.grouped
        }
    }
}

enum CapabilityCategory: String, CaseIterable, Identifiable, Sendable {
    case skills, connections, devices, agents, channels

    var id: String {
        rawValue
    }

    var titleKey: String {
        switch self {
        case .skills: "capability_skills"
        case .connections: "capability_connections"
        case .devices: "device_connection_devices"
        case .agents: "capability_agents"
        case .channels: "capability_channels"
        }
    }

    var title: LocalizedStringResource {
        switch self {
        case .skills: "capability_skills"
        case .connections: "capability_connections"
        case .devices: "device_connection_devices"
        case .agents: "capability_agents"
        case .channels: "capability_channels"
        }
    }

    var symbol: String {
        switch self {
        case .skills: "checklist"
        case .connections: "link"
        case .devices: "iphone"
        case .agents: "person.2"
        case .channels: "bubble.left"
        }
    }
}

struct CapabilityCatalogPage: Decodable, Sendable {
    let items: [CapabilityCatalogItem]
    let incomplete: Bool?
}

struct CapabilityCatalogItem: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let description: String?
    let group: String
    var status: String?
    let avatar: String?
    var targetId: String?
    var version: String?
    var issue: String?
    var iconUrl: String?
    var storeCategory: String?
    var storeCategoryLabel: String?

    var agent: AgentSummary {
        AgentSummary(id: id, name: name, description: description, language: nil, avatar: avatar, isDefault: nil)
    }
}

// swiftlint:disable:next type_body_length
struct CapabilitiesView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let configuration: GatewayConfiguration
    let assistant: AssistantRecord?
    let initialCategory: String?
    let onOpenAgent: (String, Bool) -> Void
    let onSetupChat: (String, String?) -> Void
    let onAssistantChanged: () -> Void
    let onOpenDeviceChat: (String, String) -> Void
    let onShareDeviceFile: (MessageAttachment) async throws -> Void
    let onPairDevice: () -> Void
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let category: CapabilityCategory
    @State private var query = ""
    @State private var searchOpen = false
    @State private var activeConnectionSection: String?
    @State private var connectionElevatorTarget: String?
    @State private var connectionElevatorUnlockTask: Task<Void, Never>?
    @State private var activeMarketSection: String?
    @State private var marketElevatorTarget: String?
    @State private var marketElevatorUnlockTask: Task<Void, Never>?
    @State private var page: CapabilityCatalogPage?
    @State private var failed = false
    @State private var request: Task<Void, Never>?
    @State private var detail: CapabilityCatalogItem?
    @State private var pendingChatPrompt: String?
    @State private var market = false
    @State private var agentStore = false
    @State private var agentStoreRevision = 0
    @State private var marketCategory = ""
    @State private var marketPage = 1
    @State private var marketResult: SkillStorePage?
    @State private var marketLoading = false
    @State private var marketLoadingMore = false
    @State private var marketFailed = false
    @State private var marketLoadMoreFailed = false
    @State private var marketHasMore = false
    @State private var marketRevision = 0
    @State private var marketLoadMoreTask: Task<Void, Never>?
    @State private var savingSkill = false
    @State private var saveFailed = false
    @State private var undoSkill: CapabilityCatalogItem?

    init(
        configuration: GatewayConfiguration,
        assistant: AssistantRecord?,
        initialCategory: String? = nil,
        onOpenAgent: @escaping (String, Bool) -> Void,
        onSetupChat: @escaping (String, String?) -> Void,
        onAssistantChanged: @escaping () -> Void = {},
        onOpenDeviceChat: @escaping (String, String) -> Void = { _, _ in },
        onShareDeviceFile: @escaping (MessageAttachment) async throws -> Void = { _ in },
        onPairDevice: @escaping () -> Void = {}
    ) {
        self.configuration = configuration
        self.assistant = assistant
        self.initialCategory = initialCategory
        self.onOpenAgent = onOpenAgent
        self.onSetupChat = onSetupChat
        self.onAssistantChanged = onAssistantChanged
        self.onOpenDeviceChat = onOpenDeviceChat
        self.onShareDeviceFile = onShareDeviceFile
        self.onPairDevice = onPairDevice
        category = initialCategory.flatMap(CapabilityCategory.init(rawValue:)) ?? .skills
    }

    var body: some View {
        Group {
            if category == .devices {
                DeviceConnectionsView(configuration: configuration, active: true,
                                      onOpenChat: onOpenDeviceChat, onShareFile: onShareDeviceFile,
                                      onLocalTool: openDeviceTool, onPair: onPairDevice)
                    .id(ComposerDraftStore.accountScope(configuration))
            } else {
                if category == .skills {
                    skillLibrary
                } else if category == .agents, agentStore {
                    AgentStoreView(
                        configuration: configuration,
                        query: $query,
                        searchOpen: $searchOpen,
                        revision: agentStoreRevision,
                        onInstalled: {
                            load(refresh: true)
                            onAssistantChanged()
                        },
                        onExitStore: { selectAgentStore(false) },
                        onOpenAgent: { id in onOpenAgent(id, false) }
                    )
                } else {
                    catalogPage
                }
            }
        }
        .background(mobileTheme.canvas)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if category == .skills {
                skillDock
            } else if category == .connections || category == .agents {
                BottomActionSearchBar(
                    verbatim: searchPlaceholder,
                    expanded: $searchOpen,
                    query: $query,
                    searchButtonID: "capability-open-search",
                    inputID: "capability-search",
                    clearID: "capability-search-clear",
                    closeButtonID: "capability-search-close",
                    onSubmit: { searchOpen = false },
                    onCollapse: collapseSearchKeepingFilter,
                    onClose: { searchOpen = false; query = "" }
                ) {
                    if category == .connections {
                        DockCreateButton(title: "connect_apps_create", action: startSetup)
                            .padding(4)
                            .accessibilityLabel(setupLabel)
                            .accessibilityIdentifier("capability-add-mcp")
                    } else {
                        HStack(spacing: 4) {
                            if !agentStore {
                                Button {
                                    selectAgentStore(true)
                                } label: {
                                    Label("agent_store_tab", systemImage: "square.grid.2x2")
                                        .lineLimit(1)
                                        .foregroundStyle(mobileTheme.foreground)
                                        .padding(.horizontal, 12)
                                        .frame(height: MobileDockLayout.controlHeight - 8)
                                        .contentShape(.capsule)
                                }
                                .accessibilityIdentifier("capability-open-agent-store")
                            }
                            DockCreateButton(title: "新建", action: startSetup)
                                .accessibilityLabel("capability_create_agent")
                                .accessibilityIdentifier("capability-chat-setup-agents")
                        }
                        .buttonStyle(.plain)
                        .font(.subheadline.weight(.semibold))
                        .padding(4)
                        .frame(height: MobileDockLayout.controlHeight)
                    }
                }
            } else if category != .devices {
                PageBottomSearchBar(
                    verbatim: searchPlaceholder,
                    expanded: $searchOpen,
                    query: $query,
                    openID: "capability-open-search",
                    inputID: "capability-search",
                    clearID: "capability-search-clear",
                    closeID: "capability-search-close"
                )
            }
        }
        .mobileSearchBack(
            category != .devices && (
                searchOpen ||
                    !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                    (category == .skills && market) ||
                    (category == .agents && agentStore)
            )
        ) {
            if searchOpen || !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                searchOpen = false
                query = ""
            } else if category == .skills, market {
                selectSkills(false)
            } else if category == .agents, agentStore {
                selectAgentStore(false)
            }
        }
        .mobilePageTitle(pageTitleText)
        .onAppear { load() }
        .onChange(of: locale.identifier) { reloadCatalog() }
        .onChange(of: configuration) { reloadCatalog() }
        .onDisappear {
            cancelRequest()
            connectionElevatorUnlockTask?.cancel()
            connectionElevatorUnlockTask = nil
            marketElevatorUnlockTask?.cancel()
            marketElevatorUnlockTask = nil
        }
        .sheet(item: $detail, onDismiss: {
            guard let prompt = pendingChatPrompt else { return }
            pendingChatPrompt = nil
            onSetupChat(prompt, nil)
        }) { item in
            detailView(item)
                .mobileSheetPreset(.large)
        }
    }

    private func openDeviceTool(_ tool: String) {
        let key = switch tool {
        case "mobile.contacts.pick": "device_connection_contact_prompt"
        case "mobile.calendar.query_events": "device_connection_calendar_prompt"
        default: "device_connection_location_prompt"
        }
        onSetupChat(AppLocalization.string(key, locale: locale), nil)
    }

    private var setupLabel: LocalizedStringKey {
        switch category {
        case .agents: "capability_create_agent"
        case .skills: "capability_create_skill"
        default: "capability_add_mcp"
        }
    }

    private func openSkillMarket() {
        searchOpen = false
        detail = CapabilityCatalogItem(id: "marketplace:search", name: AppLocalization.string("capability_skill_market", locale: locale),
                                       description: nil, group: "available", avatar: nil)
    }

    private func startSetup() {
        searchOpen = false
        if category == .connections {
            detail = CapabilityCatalogItem(id: "mcp:setup", name: AppLocalization.string("capability_add_mcp", locale: locale),
                                           description: nil, group: "available", avatar: nil)
            return
        }
        let key = category == .agents ? "capability_agent_setup_prompt" : "capability_skill_setup_prompt"
        onSetupChat(AppLocalization.string(key, locale: locale),
                    category == .agents ? (locale.identifier.hasPrefix("zh") ? "zh-CN" : "en") : nil)
    }

    private var pageTitleText: Text {
        if category == .skills, market {
            return Text("skill_market_tab")
        }
        if category == .agents, agentStore {
            return Text("agent_store_tab")
        }
        return Text(category.title)
    }

    private func selectAgentStore(_ store: Bool, keepQuery: Bool = false) {
        guard agentStore != store else { return }
        searchOpen = false
        if !keepQuery {
            query = ""
        }
        if store {
            agentStoreRevision += 1
        }
        agentStore = store
    }

    private var searchPlaceholder: String {
        if category == .agents, agentStore {
            return AppLocalization.string("agent_search_store", locale: locale)
        }
        let localizedCategory = AppLocalization.string("capability_\(category.id)", locale: locale)
        return category == .skills
            ? AppLocalization.string("capability_search_installed_skills", locale: locale)
            : String(format: AppLocalization.string("capability_search", locale: locale), localizedCategory)
    }

    private var hasBottomCreateDock: Bool {
        category == .connections || category == .agents
    }

    private var connectionSections: [CapabilityCategorySection] {
        guard category == .connections else { return [] }
        return CapabilityElevatorLogic.connectionSections(
            items: matches,
            includeInstalledSection: true,
            installedTitle: AppLocalization.string("connect_apps_mine", locale: locale),
            fallbackCategoryTitle: localized("其他", "Other")
        )
    }

    private var connectionElevatorTabs: [ElevatorTab] {
        connectionSections.map { section in
            ElevatorTab(
                id: section.id,
                title: section.title,
                accessibilityID: "capability-connection-tab-\(section.id)"
            )
        }
    }

    private func jumpConnectionSection(_ id: String, using scroll: ScrollViewProxy) {
        activeConnectionSection = id
        connectionElevatorTarget = id
        connectionElevatorUnlockTask?.cancel()
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            scroll.scrollTo("elevator-section-\(id)", anchor: .top)
        }
        connectionElevatorUnlockTask = Task { @MainActor in
            do { try await Task.sleep(for: .milliseconds(420)) } catch { return }
            if connectionElevatorTarget == id {
                connectionElevatorTarget = nil
            }
        }
    }

    private func clearConnectionElevatorLock() {
        guard connectionElevatorTarget != nil else { return }
        connectionElevatorUnlockTask?.cancel()
        connectionElevatorUnlockTask = nil
        connectionElevatorTarget = nil
    }

    private var catalogPage: some View {
        let sections = connectionSections
        let sectionIDs = sections.map(\.id)
        let effectiveActive = activeConnectionSection.flatMap { sectionIDs.contains($0) ? $0 : nil } ?? sectionIDs.first
        return ScrollViewReader { scroll in
            VStack(spacing: 0) {
                if category == .connections, !sections.isEmpty {
                    ElevatorCategoryBar(
                        tabs: connectionElevatorTabs,
                        activeID: effectiveActive,
                        horizontalPadding: 18,
                        verticalPadding: 6
                    ) { id in
                        jumpConnectionSection(id, using: scroll)
                    }
                    .accessibilityIdentifier("capability-connections-elevator-bar")
                }
                if hasBottomCreateDock,
                   !searchOpen,
                   !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                {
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
                    .padding(.bottom, 8)
                }
                GeometryReader { viewport in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 10) {
                            Color.clear.frame(height: 0).id("capability-top").accessibilityHidden(true)
                            catalogContent(connectionSections: sections)
                        }
                        .elevatorContentBounds(space: "connections-elevator")
                        .padding(.horizontal, 18)
                        .padding(.bottom, 16)
                    }
                    .coordinateSpace(name: "connections-elevator")
                    .onElevatorUserScrollStart { clearConnectionElevatorLock() }
                    .onPreferenceChange(ElevatorSectionFramesKey.self) { frames in
                        guard category == .connections, !sectionIDs.isEmpty, connectionElevatorTarget == nil else { return }
                        if let resolved = CapabilityElevatorLogic.resolveActiveSection(
                            orderedIDs: sectionIDs,
                            frames: frames,
                            viewportHeight: viewport.size.height
                        ), resolved != activeConnectionSection {
                            activeConnectionSection = resolved
                        }
                    }
                    .background {
                        // Cancel pressed rows when a sideways drag ends inside the button.
                        HorizontalSwipeCapture(reserveBackEdge: true, respectsHorizontalScroll: true) { _, _ in }
                    }
                    .accessibilityIdentifier("capability-catalog-\(category.id)")
                    .onChange(of: query) { _, _ in
                        clearConnectionElevatorLock()
                        activeConnectionSection = sectionIDs.first
                        scroll.scrollTo("capability-top", anchor: .top)
                    }
                    .onChange(of: sectionIDs) { _, ids in
                        if let current = activeConnectionSection, ids.contains(current) {
                            return
                        }
                        activeConnectionSection = ids.first
                    }
                    .scrollDismissesKeyboard(.interactively)
                }
            }
        }
    }

    @ViewBuilder private func catalogContent(connectionSections: [CapabilityCategorySection]) -> some View {
        let loading = request != nil || (page == nil && !failed)
        let groups = Dictionary(grouping: matches, by: \.group)
        if loading, page == nil {
            VStack(alignment: .leading, spacing: 10) {
                ProgressListSkeleton()
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("加载中")
            .accessibilityIdentifier("capability-loading")
        }
        if failed || page?.incomplete == true {
            MobileInlineBanner(
                message: AppLocalization.string(failed ? "capability_load_failed" : "capability_partial", locale: locale),
                tone: failed ? .danger : .warning,
                actionLabel: AppLocalization.string("capability_retry", locale: locale),
                onAction: { load(refresh: true) }
            )
        }
        if groups.isEmpty, !loading, !failed {
            ContentUnavailableView {
                Label(query.isEmpty ? "capability_empty" : "capability_no_matches", systemImage: "magnifyingglass")
            } actions: {
                if !query.isEmpty {
                    Button("capability_clear") { query = "" }
                }
            }
            .accessibilityIdentifier("capability-empty")
        }
        if category == .connections, !connectionSections.isEmpty {
            connectionCategorySectionsView(connectionSections)
        } else {
            defaultGroupedCatalogView(groups)
        }
        if category == .agents, !agentStore, !loading,
           (!query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || groups.isEmpty)
        {
            Button("agent_search_store") {
                selectAgentStore(true, keepQuery: true)
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(mobileTheme.action)
            .padding(.top, 8)
            .frame(maxWidth: .infinity)
            .accessibilityIdentifier("capability-search-agent-store")
        }
    }

    private func connectionCategorySectionsView(_ sections: [CapabilityCategorySection]) -> some View {
        ForEach(sections) { section in
            VStack(alignment: .leading, spacing: 10) {
                Text(verbatim: section.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.top, 14)
                    .padding(.bottom, 2)
                    .padding(.leading, 4)
                ForEach(section.items) { item in
                    catalogRow(item).id("capability-item-\(item.id)")
                }
            }
            .id("elevator-section-\(section.id)")
            .elevatorSectionBounds(id: section.id, space: "connections-elevator")
        }
    }

    private func defaultGroupedCatalogView(_ groups: [String: [CapabilityCatalogItem]]) -> some View {
        ForEach(["attention", "assistant", "expert", "connected", "installed", "configured", "disabled", "available"], id: \.self) { group in
            if let rows = groups[group] {
                Text(groupTitle(group))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.top, 14)
                    .padding(.bottom, 2)
                    .padding(.leading, 4)
                    .id("capability-group-\(group)")
                ForEach(rows) { item in
                    catalogRow(item).id("capability-item-\(item.id)")
                }
            }
        }
    }

    private var matches: [CapabilityCatalogItem] {
        guard var rows = page?.items else { return [] }
        if category == .agents {
            rows = rows.map { item in
                CapabilityCatalogItem(id: item.id, name: item.agent.localizedName(locale),
                                      description: item.agent.localizedDescription(locale), group: item.group, avatar: item.avatar)
            }
        }
        if category == .agents, let assistant, assistant.state == "ready" {
            rows.removeAll { $0.id == assistant.agentId }
            rows.insert(CapabilityCatalogItem(id: assistant.agentId, name: assistant.displayName,
                                              description: AppLocalization.string("capability_assistant_description", locale: locale),
                                              group: "assistant", avatar: nil), at: 0)
        }
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return needle.isEmpty ? rows : rows.filter { item in
            [item.name, item.id, item.description ?? "", item.storeCategoryLabel ?? ""].contains { $0.localizedCaseInsensitiveContains(needle) }
        }
    }

    private func openDetails(_ item: CapabilityCatalogItem) {
        searchOpen = false
        detail = item
    }

    private func collapseSearchKeepingFilter() {
        if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            query = ""
        }
        searchOpen = false
    }

    private func catalogRow(_ item: CapabilityCatalogItem) -> some View {
        HStack(spacing: 0) {
            Button {
                searchOpen = false
                if category == .agents {
                    onOpenAgent(item.id, assistant?.agentId == item.id)
                } else {
                    openDetails(item)
                }
            } label: {
                CapabilityCardLabel(title: item.name, description: item.description,
                                    statusBadge: statusBadge(for: item),
                                    hoverEnabled: category != .agents || item.group != "disabled")
                {
                    icon(item)
                } trailing: {
                    if let actionKey = rowActionKey(for: item) {
                        Text(LocalizedStringKey(actionKey)).font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.action).padding(.trailing, 8)
                    }
                    if category != .agents {
                        Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary).accessibilityHidden(true)
                    }
                }
            }
            .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(18)))
            .accessibilityIdentifier("capability-row-\(item.id)")
            .disabled(category == .agents && item.group == "disabled")

            if category == .agents {
                Button {
                    openDetails(item)
                } label: {
                    Image(systemName: "ellipsis.circle").font(.body.weight(.regular))
                        .foregroundStyle(mobileTheme.secondary).frame(width: 44, height: 44).contentShape(.rect)
                        .contentShape(.hoverEffect, .circle)
                        .hoverEffect(.highlight)
                }
                .buttonStyle(MobilePressStyle(radius: 22))
                .accessibilityLabel("设置")
                .accessibilityValue(item.name)
                .accessibilityIdentifier("capability-settings-\(item.id)")
                .padding(.trailing, 8)
            }
        }
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
    }

    @ViewBuilder private func icon(_ item: CapabilityCatalogItem, extent: CGFloat = 48) -> some View {
        if category == .agents, assistant?.agentId == item.id {
            AssistantAvatar(configuration: configuration, agent: assistant, size: extent, active: false)
        } else if category == .agents {
            ConfiguredAgentAvatar(configuration: configuration, agent: item.agent, size: extent, active: false)
        } else {
            CapabilityLogo(reference: item.iconUrl, origin: configuration.baseURL,
                           label: ["marketplace:search", "mcp:setup"].contains(item.id) ? "" : item.name,
                           symbol: category.symbol, extent: extent)
        }
    }

    private func detailView(_ item: CapabilityCatalogItem) -> some View {
        CapabilitySettingsPanel(configuration: configuration, category: category.id,
                                itemID: category == .connections ? item.id : item.targetId ?? item.id, name: item.name,
                                summary: item.description ?? "", onChanged: {
                                    if market, item.group == "available" {
                                        selectSkills(false)
                                    }
                                    marketRevision += 1
                                    load(refresh: true)
                                    if item.id == assistant?.agentId {
                                        onAssistantChanged()
                                    }
                                },
                                onClose: { detail = nil },
                                onUseInChat: { prompt in
                                    pendingChatPrompt = prompt
                                    detail = nil
                                }) { icon(item, extent: 44) }
    }

    // swiftlint:disable:next identifier_name
    private func localized(_ zh: String, _ en: String) -> String {
        locale.identifier.hasPrefix("zh") ? zh : en
    }

    private func effectiveStatus(for item: CapabilityCatalogItem) -> String? {
        guard category != .agents else { return nil }
        if let status = item.status, !status.isEmpty {
            return status
        }
        switch item.group {
        case "connected", "installed": return "ready"
        case "attention": return category == .connections ? "auth_expired" : "account_missing"
        case "configured": return "account_missing"
        case "disabled": return "disabled"
        case "available": return "account_missing"
        default: return nil
        }
    }

    private func statusBadge(for item: CapabilityCatalogItem) -> CapabilityStatusBadge? {
        switch effectiveStatus(for: item) {
        case "ready": CapabilityStatusBadge(key: "capability_state_ready", tone: .ready)
        case "auth_expired": CapabilityStatusBadge(key: "capability_state_auth_expired", tone: .warning)
        case "device_offline": CapabilityStatusBadge(key: "capability_state_offline", tone: .warning)
        case "account_missing": CapabilityStatusBadge(key: "capability_state_account_missing", tone: .neutral)
        case "not_installed": CapabilityStatusBadge(key: "capability_state_not_installed", tone: .neutral)
        case "disabled": CapabilityStatusBadge(key: "capability_disabled", tone: .neutral)
        default: nil
        }
    }

    private func rowActionKey(for item: CapabilityCatalogItem) -> String? {
        guard category == .connections || category == .channels else { return nil }
        switch effectiveStatus(for: item) {
        case "auth_expired": return "capability_action_renew"
        case "account_missing": return "capability_action_connect"
        case "not_installed": return "capability_action_install"
        case "device_offline": return "capability_action_inspect"
        default: return nil
        }
    }

    private func groupTitle(_ group: String) -> LocalizedStringKey {
        switch group {
        case "assistant": "capability_my_assistants"
        case "expert": "capability_experts"
        case "installed": "capability_installed"
        case "connected": "capability_connected"
        case "configured": "capability_configured"
        case "attention": "capability_attention"
        case "disabled": "capability_disabled"
        default: "capability_available"
        }
    }

    private func cancelRequest() {
        request?.cancel()
        request = nil
    }

    private func reloadCatalog() {
        cancelRequest()
        page = nil
        failed = false
        load()
    }

    private func load(refresh: Bool = false) {
        guard category != .devices, request == nil, refresh || (page == nil && !failed) else { return }
        failed = false
        request = Task { @MainActor in
            do {
                let response: GatewayEnvelope<CapabilityCatalogPage> = try await GatewayClient(configuration: configuration).request(
                    path: "/api/capabilities/mobile-catalog",
                    queryItems: [URLQueryItem(name: "category", value: category.id), URLQueryItem(name: "locale", value: locale.identifier)]
                )
                guard response.isSuccessful, let loaded = response.payload else { throw GatewayClientError.invalidResponse }
                try Task.checkCancellation()
                page = loaded
            } catch {
                if !Task.isCancelled {
                    failed = true
                }
            }
            if !Task.isCancelled {
                request = nil
            }
        }
    }
}

struct SkillStorePage: Decodable, Sendable {
    struct Category: Decodable, Identifiable, Equatable, Sendable {
        let id: String
        let label: String
    }

    let items: [CapabilityCatalogItem]
    let categories: [Category]
    let totalPages: Int
    let incomplete: Bool

    static func merge(current: SkillStorePage?, incoming: SkillStorePage, page: Int) -> SkillStorePage {
        var seen = Set<String>()
        var merged: [CapabilityCatalogItem] = []
        if page > 1, let current {
            for item in current.items where seen.insert(item.id).inserted {
                merged.append(item)
            }
        }
        for item in incoming.items where seen.insert(item.id).inserted {
            merged.append(item)
        }
        let categories = incoming.categories.isEmpty ? (current?.categories ?? []) : incoming.categories
        let incomplete = (page > 1 && current != nil) ? ((current?.incomplete ?? false) || incoming.incomplete) : incoming.incomplete
        return SkillStorePage(items: merged, categories: categories, totalPages: incoming.totalPages, incomplete: incomplete)
    }

    static func hasMore(incoming: SkillStorePage, page: Int) -> Bool {
        !incoming.items.isEmpty && page < incoming.totalPages
    }
}

private extension CapabilitiesView {
    var skillDock: some View {
        VStack(spacing: 0) {
            if let undoSkill {
                MobileUndoBar(
                    message: undoSkill.name + " · " + AppLocalization.string(
                        undoSkill.group == "disabled" ? "skill_enabled" : "capability_disabled", locale: locale
                    ),
                    undoLabel: AppLocalization.string("skill_undo", locale: locale),
                    disabled: savingSkill || request != nil
                ) { saveSkill(undoSkill, reverting: true) }
                    .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                    .padding(.bottom, 8)
                    .zIndex(1)
                    .id(undoSkill.id)
                    .task(id: savingSkill || request != nil) {
                        guard !savingSkill, request == nil else { return }
                        do { try await Task.sleep(for: .seconds(5)) } catch { return }
                        self.undoSkill = nil
                    }
            }
            BottomActionSearchBar(
                title: market ? "skill_search_store" : "capability_search_installed_skills",
                expanded: $searchOpen, query: $query, searchButtonID: "capability-open-search",
                inputID: "capability-search", clearID: "capability-search-clear", closeButtonID: "capability-search-close",
                onSubmit: { searchOpen = false }, onCollapse: collapseSearchKeepingFilter,
                onClose: { searchOpen = false; query = "" }
            ) {
                HStack(spacing: 4) {
                    if !market {
                        Button {
                            selectSkills(true)
                        } label: {
                            Label("skill_market_tab", systemImage: "square.grid.2x2")
                                .lineLimit(1)
                                .foregroundStyle(mobileTheme.foreground)
                                .padding(.horizontal, 12)
                                .frame(height: MobileDockLayout.controlHeight - 8)
                                .contentShape(.capsule)
                        }
                        .accessibilityIdentifier("capability-add-skills")
                    }
                    DockCreateButton(title: "skill_create", action: startSetup)
                        .accessibilityIdentifier("capability-chat-setup-skills")
                }
                .buttonStyle(.plain)
                .font(.subheadline.weight(.semibold))
                .padding(4)
                .frame(height: MobileDockLayout.controlHeight)
            }
        }
    }

    func selectSkills(_ store: Bool, keepQuery: Bool = false) {
        guard market != store else { return }
        searchOpen = false
        undoSkill = nil
        if !keepQuery {
            query = ""
        }
        marketLoadMoreTask?.cancel()
        marketLoadMoreTask = nil
        marketCategory = ""
        marketPage = 1
        marketResult = nil
        marketLoading = false
        marketLoadingMore = false
        marketFailed = false
        marketLoadMoreFailed = false
        marketHasMore = false
        market = store
    }

    var marketKey: [String] {
        [String(market), query, marketCategory, String(marketRevision), locale.identifier]
    }

    var marketSections: [CapabilityCategorySection] {
        guard market, !marketLoading, !marketFailed, let result = marketResult else { return [] }
        return CapabilityElevatorLogic.skillStoreSections(
            items: result.items,
            categories: result.categories,
            fallbackCategoryTitle: localized("其他", "Other")
        )
    }

    var marketElevatorTabs: [ElevatorTab] {
        marketSections.map { section in
            ElevatorTab(
                id: section.id,
                title: section.title,
                accessibilityID: "skill-market-tab-\(section.id)"
            )
        }
    }

    func jumpMarketSection(_ id: String, using scroll: ScrollViewProxy) {
        activeMarketSection = id
        marketElevatorTarget = id
        marketElevatorUnlockTask?.cancel()
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            scroll.scrollTo("skill-section-\(id)", anchor: .top)
        }
        marketElevatorUnlockTask = Task { @MainActor in
            do { try await Task.sleep(for: .milliseconds(420)) } catch { return }
            if marketElevatorTarget == id {
                marketElevatorTarget = nil
            }
        }
    }

    func clearMarketElevatorLock() {
        guard marketElevatorTarget != nil else { return }
        marketElevatorUnlockTask?.cancel()
        marketElevatorUnlockTask = nil
        marketElevatorTarget = nil
    }

    var skillLibrary: some View {
        let sections = marketSections
        let sectionIDs = sections.map(\.id)
        let effectiveActive = activeMarketSection.flatMap { sectionIDs.contains($0) ? $0 : nil } ?? sectionIDs.first
        return ScrollViewReader { scroll in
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
                if market, !sections.isEmpty {
                    ElevatorCategoryBar(
                        tabs: marketElevatorTabs,
                        activeID: effectiveActive,
                        horizontalPadding: 18,
                        verticalPadding: 6
                    ) { id in
                        jumpMarketSection(id, using: scroll)
                    }
                    .accessibilityIdentifier("skill-market-elevator-bar")
                } else if market, !marketLoading, !marketFailed, let result = marketResult {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack {
                            skillChip("", AppLocalization.string("connect_apps_tab_all", locale: locale))
                            ForEach(result.categories) { skillChip($0.id, $0.label) }
                        }.padding(.horizontal, 18).padding(.vertical, 6)
                    }
                }
                GeometryReader { viewport in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 8) {
                            Color.clear.frame(height: 0).id("skill-market-top").accessibilityHidden(true)
                            if saveFailed {
                                MobileInlineBanner(message: AppLocalization.string("skill_save_failed", locale: locale), tone: .danger)
                            }
                            skillContent(marketSections: sections)
                        }
                        .elevatorContentBounds(space: "skill-market-elevator")
                        .padding(.horizontal, 18)
                        .padding(.top, 4)
                        .padding(.bottom, 16)
                    }
                    .coordinateSpace(name: "skill-market-elevator")
                    .onElevatorUserScrollStart { clearMarketElevatorLock() }
                    .onPreferenceChange(ElevatorSectionFramesKey.self) { frames in
                        guard market, !sectionIDs.isEmpty, marketElevatorTarget == nil else { return }
                        if let resolved = CapabilityElevatorLogic.resolveActiveSection(
                            orderedIDs: sectionIDs,
                            frames: frames,
                            viewportHeight: viewport.size.height
                        ), resolved != activeMarketSection {
                            activeMarketSection = resolved
                        }
                    }
                    .id(marketKey)
                    .accessibilityIdentifier("capability-catalog-skills")
                    .scrollDismissesKeyboard(.interactively)
                }
            }
            .onChange(of: sectionIDs) { _, ids in
                if let current = activeMarketSection, ids.contains(current) {
                    return
                }
                activeMarketSection = ids.first
            }
        }
        .task(id: marketKey) {
            clearMarketElevatorLock()
            activeMarketSection = nil
            marketLoadMoreTask?.cancel()
            marketLoadMoreTask = nil
            marketLoadingMore = false
            marketLoadMoreFailed = false
            guard market else {
                marketHasMore = false
                return
            }
            let expectedKey = marketKey
            marketPage = 1
            marketLoading = true
            marketFailed = false
            marketHasMore = false
            do {
                if !query.isEmpty {
                    try await Task.sleep(for: .milliseconds(350))
                }
                let result: SkillStorePage = try await skillCommand("marketplace:browse", "browse", [
                    "category": marketCategory, "query": query, "page": "1"
                ])
                try Task.checkCancellation()
                guard marketKey == expectedKey else { return }
                marketResult = SkillStorePage.merge(current: marketResult, incoming: result, page: 1)
                marketPage = 1
                marketHasMore = SkillStorePage.hasMore(incoming: result, page: 1)
            } catch {
                if Task.isCancelled {
                    return
                }
                if marketKey == expectedKey {
                    marketFailed = true
                }
            }
            if marketKey == expectedKey {
                marketLoading = false
            }
        }
        .onDisappear {
            clearMarketElevatorLock()
            marketLoadMoreTask?.cancel()
            marketLoadMoreTask = nil
            marketLoadingMore = false
        }
    }

    func loadMoreMarket() {
        guard market, marketHasMore, !marketLoading, !marketLoadingMore, !marketFailed else { return }
        let expectedKey = marketKey
        let nextPage = marketPage + 1
        let category = marketCategory
        let search = query
        marketLoadingMore = true
        marketLoadMoreFailed = false
        marketLoadMoreTask?.cancel()
        marketLoadMoreTask = Task { @MainActor in
            do {
                let result: SkillStorePage = try await skillCommand("marketplace:browse", "browse", [
                    "category": category, "query": search, "page": String(nextPage)
                ])
                try Task.checkCancellation()
                guard marketKey == expectedKey else { return }
                marketResult = SkillStorePage.merge(current: marketResult, incoming: result, page: nextPage)
                marketPage = nextPage
                marketHasMore = SkillStorePage.hasMore(incoming: result, page: nextPage)
            } catch {
                if Task.isCancelled {
                    return
                }
                if marketKey == expectedKey {
                    marketLoadMoreFailed = true
                }
            }
            if marketKey == expectedKey {
                marketLoadingMore = false
            }
        }
    }

    func skillChip(_ id: String, _ title: String) -> some View {
        Button {
            marketCategory = id
        } label: {
            Text(verbatim: title).font(.subheadline.weight(.medium)).lineLimit(1)
                .foregroundStyle(marketCategory == id ? mobileTheme.panel : mobileTheme.foreground)
                .padding(.horizontal, 14).frame(minHeight: 36)
                .background(marketCategory == id ? mobileTheme.foreground : mobileTheme.grouped, in: Capsule())
        }
        .accessibilityAddTraits(marketCategory == id ? .isSelected : [])
    }

    @ViewBuilder func skillContent(marketSections: [CapabilityCategorySection]) -> some View {
        let rows = market ? marketResult?.items ?? [] : matches
        let error = market ? marketFailed : failed
        if market ? (marketLoading || (marketResult == nil && !marketFailed)) : (page == nil && !failed) {
            ProgressListSkeleton()
        } else {
            skillStatusBanner(error: error)
            if market, error {
                Button("skill_search_store", action: openSkillMarket)
            } else {
                skillRowsContent(rows: rows, marketSections: marketSections, error: error)
                if !market, !query.isEmpty || rows.isEmpty {
                    Button("skill_search_store") { selectSkills(true, keepQuery: true) }
                }
                skillMarketFooter
            }
        }
    }

    @ViewBuilder private func skillStatusBanner(error: Bool) -> some View {
        if error || (market && marketResult?.incomplete == true) {
            MobileInlineBanner(
                message: AppLocalization.string(error ? "capability_load_failed" : "capability_partial", locale: locale),
                tone: .warning,
                actionLabel: AppLocalization.string("capability_retry", locale: locale)
            ) {
                if market {
                    marketRevision += 1
                } else {
                    load(refresh: true)
                }
            }
        }
    }

    @ViewBuilder private func skillRowsContent(
        rows: [CapabilityCatalogItem],
        marketSections: [CapabilityCategorySection],
        error: Bool
    ) -> some View {
        if !market, !rows.isEmpty {
            HStack {
                Text("skill_enabled")
                Text("\(rows.filter { $0.group != "disabled" }.count) / \(rows.count)")
            }.font(.subheadline.weight(.medium)).foregroundStyle(mobileTheme.secondary)
        }
        if rows.isEmpty, !error {
            Text(LocalizedStringKey(query.isEmpty ? "capability_empty" : "capability_no_matches"))
                .foregroundStyle(mobileTheme.secondary).padding(.vertical, 16)
        }
        if market, !marketSections.isEmpty {
            ForEach(marketSections) { section in
                VStack(alignment: .leading, spacing: 8) {
                    Text(verbatim: section.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.top, 10)
                        .padding(.bottom, 2)
                        .padding(.leading, 4)
                    ForEach(section.items) { item in
                        skillRow(item)
                    }
                }
                .id("skill-section-\(section.id)")
                .elevatorSectionBounds(id: section.id, space: "skill-market-elevator")
            }
        } else {
            ForEach(Array(rows.enumerated()), id: \.element.id) { index, item in
                skillRow(item)
                    .onAppear {
                        if market, marketHasMore, !marketLoadMoreFailed, index >= rows.count - 2 {
                            loadMoreMarket()
                        }
                    }
            }
        }
    }

    @ViewBuilder private var skillMarketFooter: some View {
        if market, marketHasMore {
            if marketLoadingMore {
                ProgressView()
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .accessibilityIdentifier("skill-market-loading-more")
            } else if marketLoadMoreFailed {
                Button("capability_retry") { loadMoreMarket() }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .accessibilityIdentifier("skill-market-retry-more")
            } else {
                Color.clear
                    .frame(height: 1)
                    .id("skill-market-more-\(marketPage)")
                    .onAppear { loadMoreMarket() }
            }
        }
    }

    func skillRow(_ item: CapabilityCatalogItem) -> some View {
        HStack(spacing: 0) {
            Button {
                undoSkill = nil
                openDetails(item)
            } label: {
                CapabilityCardLabel(title: item.name, description: item.description, statusBadge: nil, hoverEnabled: true) {
                    icon(item, extent: 42)
                } trailing: {
                    if market {
                        Text(LocalizedStringKey(item.group == "available" ? "capability_action_install" : "capability_installed"))
                            .font(.subheadline.weight(.medium)).foregroundStyle(mobileTheme.action)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("capability-row-\(item.id)")
            if !market {
                Toggle(item.name, isOn: Binding(get: { item.group != "disabled" }, set: { _ in saveSkill(item) }))
                    .labelsHidden().tint(mobileTheme.action).padding(.trailing, 12)
                    .accessibilityIdentifier("skill-toggle-\(item.id)").disabled(request != nil)
            }
        }
        .disabled(savingSkill)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(18)))
    }

    func saveSkill(_ item: CapabilityCatalogItem, reverting: Bool = false) {
        guard !savingSkill else { return }
        undoSkill = nil
        saveFailed = false
        savingSkill = true
        let enable = (item.group == "disabled") != reverting
        Task { @MainActor in
            do {
                let _: CapabilityPanelPayload = try await skillCommand(item.id, "save", ["enabled": String(enable)])
                if !reverting {
                    undoSkill = item
                }
            } catch { saveFailed = true }
            savingSkill = false
            cancelRequest()
            load(refresh: true)
        }
    }

    func skillCommand<T: Decodable & Sendable>(_ id: String, _ action: String, _ values: [String: String]) async throws -> T {
        let client = GatewayClient(configuration: configuration)
        let command = CapabilityPanelCommand(action: action, values: values, flow: nil, revision: nil)
        let response: GatewayEnvelope<T> = try await client.request(
            path: "/api/capabilities/mobile-actions/panel/skills",
            queryItems: [URLQueryItem(name: "id", value: id), URLQueryItem(name: "locale", value: locale.identifier)],
            method: "POST", body: client.encoder.encode(command)
        )
        guard response.isSuccessful, let payload = response.payload else { throw GatewayClientError.invalidResponse }
        return payload
    }
}

private struct CapabilityPanelPayload: Decodable {
    let available: Bool?
    struct Choice: Decodable, Identifiable {
        let id: String
        let label: String
    }

    struct Visibility: Decodable { let field: String; let value: String }

    struct Link: Decodable, Identifiable {
        let label: String
        let url: URL
        let visibleWhen: Visibility?
        var id: String {
            url.absoluteString + ":" + label
        }
    }

    struct Copyable: Decodable {
        let label: String
        let content: String
        let note: String?
        let visibleWhen: Visibility?
    }

    struct Field: Decodable, Identifiable {
        let id: String
        let label: String
        let type: String
        let value: String?
        let hint: String?
        let description: String?
        let required: Bool?
        let format: String?
        let addLabel: String?
        let keyLabel: String?
        let valueLabel: String?
        let keyPlaceholder: String?
        let maxItems: Int?
        let advanced: Bool?
        let options: [Choice]?
        let visibleWhen: Visibility?
        let presentation: String?
        let retain: Bool?
        let pasteable: Bool?
    }

    struct InlineCard: Decodable {
        let title: String
        let subtitle: String?
        let phase: String
        let actionLabel: String
        let actionId: String?
        let tone: String?
    }

    struct Action: Decodable, Identifiable {
        let id: String
        let label: String
        let confirmation: String?
        let inlineReview: Bool?
        let advanced: Bool?
        let destructive: Bool?
        let visibleWhen: Visibility?
        let dismiss: Bool?

        var isDestructive: Bool {
            destructive == true || id == "remove" || id.hasPrefix("disconnect:")
        }
    }

    struct Result: Decodable, Identifiable {
        let id: String
        let name: String
        let summary: String?
        let source: String
        let iconUrl: String?
        let action: Action?
    }

    let fields: [Field]?
    let actions: [Action]?
    let headline: String?
    let subtitle: String?
    let steps: [String]?
    let links: [Link]?
    let copyable: Copyable?
    let reviewText: String?
    let tone: String?
    let advancedLabel: String?
    let detailsLabel: String?
    let message: String?
    let details: String?
    let authorizationUrl: URL?
    let autoOpen: Bool?
    let deviceVerificationCode: String?
    let qrUrl: String?
    let expiresAt: Double?
    let flow: String?
    let revision: Int?
    let pollAction: String?
    let results: [Result]?
    let chatPrompt: String?
    let inlineCard: InlineCard?
}

struct ConversationMcpAction: View {
    let configuration: GatewayConfiguration
    let conversationID: String
    let activeRun: Bool

    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var theme
    @State private var available = false
    @State private var card: CapabilityPanelPayload.InlineCard?
    @State private var panelConversationID: String?
    @State private var revision = 0
    private var title: String {
        card?.title ?? AppLocalization.string("capability_mcp_continue", locale: locale)
    }

    var body: some View {
        Group {
            if available {
                if let card {
                    HStack(spacing: 12) {
                        Image(systemName: card.tone == "success" ? "checkmark.circle.fill" : "link.circle.fill")
                            .font(.title3)
                            .foregroundStyle(card.tone == "success" ? Color.green : theme.action)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: card.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(theme.foreground)
                                .lineLimit(1)
                            if let subtitle = card.subtitle, !subtitle.isEmpty {
                                Text(verbatim: subtitle)
                                    .font(.caption)
                                    .foregroundStyle(theme.secondary)
                                    .lineLimit(1)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Button {
                            panelConversationID = conversationID
                        } label: {
                            Text(verbatim: card.actionLabel)
                                .font(.footnote.weight(.semibold))
                        }
                        .buttonStyle(.borderedProminent)
                        .buttonBorderShape(.capsule)
                        .controlSize(.small)
                        .tint(theme.action)
                        .accessibilityIdentifier("chat-mcp-setup")
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))
                    .padding(.horizontal, 16)
                    .padding(.bottom, 6)
                } else {
                    Button("capability_mcp_continue", systemImage: "link") { panelConversationID = conversationID }
                        .buttonStyle(.bordered)
                        .controlSize(.large)
                        .accessibilityIdentifier("chat-mcp-setup")
                        .padding(.bottom, 6)
                }
            }
        }
        .task(id: "\(conversationID):\(activeRun):\(revision)") {
            guard !activeRun else { return }
            let response: GatewayEnvelope<CapabilityPanelPayload>? = try? await GatewayClient(configuration: configuration).request(
                path: "/api/capabilities/mobile-actions/panel/connections",
                queryItems: [.init(name: "id", value: "conversation:" + conversationID),
                             .init(name: "locale", value: locale.identifier)]
            )
            if !Task.isCancelled {
                available = response?.payload?.available == true
                card = available ? response?.payload?.inlineCard : nil
            }
        }
        .onChange(of: conversationID) { available = false; card = nil; panelConversationID = nil }
        .sheet(isPresented: Binding(get: { panelConversationID != nil }, set: {
            if !$0 {
                panelConversationID = nil; revision += 1
            }
        })) {
            if let panelConversationID {
                CapabilitySettingsPanel(configuration: configuration, category: "connections",
                                        itemID: "conversation:" + panelConversationID, name: title, summary: "",
                                        onChanged: {}, onClose: { self.panelConversationID = nil; revision += 1 },
                                        onUseInChat: { _ in self.panelConversationID = nil; revision += 1 })
                {
                    CapabilityLogo(reference: nil, origin: configuration.baseURL, label: "", symbol: "link", extent: 44)
                }
                .mobileSheetPreset(.large)
            }
        }
    }
}

struct LinkedMcpSetupView: View {
    @Environment(\.locale) private var locale
    let configuration: GatewayConfiguration
    let name: String
    let serverURL: String
    let onClose: () -> Void
    let onUseInChat: (String) -> Void

    var body: some View {
        CapabilitySettingsPanel(configuration: configuration, category: "connections", itemID: "mcp:setup",
                                name: AppLocalization.string("capability_add_mcp", locale: locale), summary: "",
                                onChanged: {}, onClose: onClose, onUseInChat: onUseInChat,
                                initialFields: ["id": name, "target": serverURL, "url": serverURL])
        {
            CapabilityLogo(reference: nil, origin: configuration.baseURL, label: "", symbol: "link", extent: 44)
        }
    }
}

private struct CapabilityPanelCommand: Encodable {
    let action: String
    let values: [String: String]
    let flow: String?
    let revision: Int?
}

// swiftlint:disable:next type_body_length
struct CapabilitySettingsPanel<Icon: View>: View {
    let configuration: GatewayConfiguration
    let category: String
    let itemID: String
    let name: String
    let summary: String
    let onChanged: () -> Void
    let onClose: () -> Void
    let onUseInChat: (String) -> Void
    var initialFields: [String: String] = [:]
    @ViewBuilder let icon: () -> Icon

    @Environment(\.mobileTheme) private var theme
    @Environment(\.locale) private var locale
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var panel: CapabilityPanelPayload?
    @State private var values: [String: String] = [:]
    @State private var retainedValues: [String: String] = [:]
    @State private var busy = false
    @State private var activeActionID: String?
    @State private var errorMessage: String?
    @State private var advanced = false
    @State private var detailsOpen = false
    @State private var newGroup = ""
    @State private var openWhenReady = false
    @State private var openedURL: URL?
    @State private var pollingNow = false
    @State private var showQr = false
    @State private var drawerDetent = capabilityExpandedDetent
    @State private var savingQr = false
    @State private var qrFeedback: String?
    @State private var confirmation: CapabilityPanelPayload.Action?
    @State private var confirmationOpen = false
    @State private var requestRevision = 0
    @State private var copiedBlock = false
    @FocusState private var focusedField: String?
    @State private var focusedCredential: String?

    private var panelHeader: some View {
        HStack(spacing: 10) {
            icon()
            Text(verbatim: name).font(.title3.weight(.bold)).lineLimit(2)
                .foregroundStyle(theme.foreground)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
            panelHeaderButton(LocalizedStringKey(t("关闭", "Close")), symbol: "xmark", tint: theme.foreground, fill: theme.input, action: onClose)
                .accessibilityIdentifier("capability-panel-close")
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(theme.canvas)
        .overlay(alignment: .bottom) {
            if isSubmitting, !hasFooter {
                MobileSubmittingHairline()
            }
        }
    }

    private func panelHeaderButton(_ label: LocalizedStringKey, symbol: String, tint: Color, fill: Color,
                                   action: @escaping () -> Void) -> some View
    {
        Button(action: action) {
            Image(systemName: symbol).foregroundStyle(tint)
                .frame(width: 44, height: 44).background(fill, in: .circle).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    private var panelNavigation: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    panelStatus
                    if isInitialLoading {
                        MobilePanelSkeleton()
                    }
                    if let errorMessage {
                        Text(verbatim: errorMessage).font(.subheadline).foregroundStyle(theme.danger)
                        if panel == nil {
                            Button(t("重试", "Retry")) { Task { await load() } }
                        }
                        if let action = panel?.pollAction {
                            Button(t("刷新状态", "Refresh status")) { Task { await load(action) } }
                        }
                    }
                    if panel != nil {
                        VStack(alignment: .leading, spacing: 14) {
                            panelSteps
                            panelCopyable
                            panelLinks
                            if let review = panel?.reviewText {
                                Text(verbatim: review)
                                    .font(.system(.footnote, design: .monospaced))
                                    .foregroundStyle(theme.foreground)
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(14)
                                    .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))
                                    .accessibilityIdentifier("capability-panel-review-text")
                            }
                            setupOptions
                            if itemID != "mcp:setup" {
                                panelDetails
                            }
                            if !mainFields.isEmpty {
                                VStack(spacing: 14) {
                                    ForEach(mainFields) { field in input(field) }
                                }
                                .padding(14)
                                .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))
                            }
                            if itemID == "mcp:setup" {
                                panelDetails
                            }
                            ForEach(mainActions.filter { $0.id != primaryAction?.id && $0.id != cancelPairing?.id }) { action in
                                actionButton(action, prominent: false)
                            }
                            ForEach(panel?.results ?? []) { result in
                                HStack(spacing: 12) {
                                    CapabilityLogo(reference: result.iconUrl, origin: configuration.baseURL, label: result.name,
                                                   symbol: "checklist", extent: 40)
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(verbatim: result.name).font(.subheadline.weight(.semibold))
                                        if let summary = result.summary {
                                            Text(verbatim: summary).font(.caption).lineLimit(2)
                                        }
                                        Text(verbatim: result.source).font(.caption2)
                                    }
                                    .foregroundStyle(theme.foreground)
                                    Spacer(minLength: 0)
                                    if let action = result.action {
                                        let actionLoading = isSubmitting && activeActionID == action.id
                                        Button { perform(action) } label: {
                                            HStack(spacing: 6) {
                                                if actionLoading {
                                                    ProgressView().controlSize(.small)
                                                }
                                                Text(verbatim: action.label)
                                            }
                                        }
                                        .buttonStyle(.bordered).accessibilityIdentifier("capability-panel-\(action.id)")
                                    } else {
                                        Text(t("已安装", "Installed")).font(.caption).foregroundStyle(theme.secondary)
                                    }
                                }
                                .padding(12).background(theme.panel, in: .rect(cornerRadius: theme.corner(14)))
                            }
                            if !extraFields.isEmpty || !extraActions.isEmpty {
                                DisclosureGroup(isExpanded: $advanced) {
                                    VStack(spacing: 10) {
                                        ForEach(extraFields) { field in input(field) }
                                        ForEach(extraActions) { action in actionButton(action, prominent: false) }
                                    }
                                    .padding(.top, 10)
                                    .tint(theme.action)
                                } label: {
                                    Text(verbatim: panel?.advancedLabel ?? t("更多选项", "More options"))
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(theme.foreground)
                                }
                                .tint(theme.secondary)
                                .padding(14).background(theme.panel, in: .rect(cornerRadius: theme.corner(14)))
                                .accessibilityIdentifier("capability-panel-more")
                                .onChange(of: advanced) {
                                    dismissPanelKeyboard()
                                }
                            }
                        }
                        .opacity(isSubmitting ? 0.58 : 1)
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.14), value: isSubmitting)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.top, 4)
                .padding(.bottom, 24)
                .disabled(busy)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(theme.canvas)
            .toolbar(.hidden, for: .navigationBar)
            .safeAreaInset(edge: .top, spacing: 0) { panelHeader }
            .safeAreaInset(edge: .bottom, spacing: 0) { panelFooter }
            .alert(confirmation?.label ?? "", isPresented: $confirmationOpen, presenting: confirmation) { action in
                Button(t("确认", "Confirm"), role: action.isDestructive ? .destructive : nil) { Task { await load(action.id) } }
                Button(t("取消", "Cancel"), role: .cancel) {}
            } message: { action in Text(verbatim: action.confirmation ?? "") }
        }
    }

    private var panelPresentation: some View {
        panelNavigation
            .presentationDetents([capabilityExpandedDetent, .large], selection: $drawerDetent)
            .presentationContentInteraction(.scrolls)
            .presentationDragIndicator(.visible)
            .presentationBackground(theme.canvas)
            .onChange(of: panel?.qrUrl) { qrFeedback = nil }
            .onChange(of: panel?.copyable?.content) { copiedBlock = false }
            .onChange(of: verifiedURL) { showQr = false }
    }

    private var pollIdentity: String {
        (panel?.pollAction ?? "") + ":" + (panel?.flow ?? "")
    }

    var body: some View {
        panelPresentation
            .onDisappear {
                requestRevision += 1
                values.removeAll()
                retainedValues.removeAll()
            }
            .task { await load() }
            .onChange(of: scenePhase) { refreshActiveSetup() }
            .task(id: pollIdentity) { await pollSetupStatus() }
    }

    private func refreshActiveSetup() {
        guard scenePhase == .active, let action = panel?.pollAction else { return }
        Task { await load(action, polling: true) }
    }

    private func pollSetupStatus() async {
        guard let action = panel?.pollAction else { return }
        for attempt in 0 ..< 90 {
            let interval: Double = attempt < 10 ? 1.5 : 3.0
            do { try await Task.sleep(for: .seconds(interval)) } catch { return }
            guard panel?.pollAction == action else { return }
            await load(action, polling: true)
        }
        if panel?.pollAction == action {
            errorMessage = t("等待时间过长，可以刷新状态或重新开始。", "This is taking longer than expected. Refresh or start again.")
        }
    }

    @ViewBuilder private var setupOptions: some View {
        if verifiedURL != nil, let code = panel?.deviceVerificationCode {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(t("验证码", "Verification code")).font(.caption).foregroundStyle(theme.secondary)
                    Text(verbatim: code).font(.headline.monospaced()).foregroundStyle(theme.foreground)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    UIPasteboard.general.setItems([["public.utf8-plain-text": code]], options: [.localOnly: true])
                } label: {
                    Label(t("复制", "Copy"), systemImage: "document.on.document").frame(minHeight: 34)
                }
                .buttonStyle(.bordered).buttonBorderShape(.capsule).tint(theme.action)
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))
        }
        if verifiedURL != nil, panel?.qrUrl != nil {
            Button { showQr.toggle() } label: {
                HStack {
                    Text(showQr ? t("收起二维码", "Hide QR code") : t("其他方式", "Other ways"))
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: showQr ? "chevron.up" : "chevron.down").accessibilityHidden(true)
                }
                .font(.subheadline.weight(.medium)).foregroundStyle(theme.action)
                .padding(.horizontal, 14).frame(minHeight: 44)
                .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("capability-panel-other-methods")
        }
        if let code = panel?.qrUrl, verifiedURL == nil || showQr, let image = qrImage(code) {
            VStack(spacing: 12) {
                Image(uiImage: image).interpolation(.none).resizable().scaledToFit()
                    .frame(width: 180, height: 180).padding(4)
                    .background(.white).clipShape(.rect(cornerRadius: 16))
                    .accessibilityLabel(t("授权二维码", "Authorization QR code"))
                    .accessibilityIdentifier("capability-panel-qr")
                Text(t("从扫一扫的相册入口选图，或用另一台设备扫码。",
                       "Select the saved image if the scanner supports Photos, or scan with another device."))
                    .font(.footnote).foregroundStyle(theme.secondary)
                    .multilineTextAlignment(.center)
                if verifiedURL != nil {
                    qrSaveAction(code, prominent: false)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(16)
            .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))
        }
    }

    @ViewBuilder private func qrSaveAction(_ code: String, prominent: Bool) -> some View {
        let button = Button {
            guard let image = qrImage(code) else {
                qrFeedback = t("无法生成二维码。", "Could not generate the QR code.")
                return
            }
            Task { await saveQr(image, code: code) }
        } label: {
            Label(savingQr ? t("正在保存…", "Saving…") : t("保存二维码", "Save QR code"),
                  systemImage: "square.and.arrow.down")
                .font(.headline).foregroundStyle(prominent ? theme.onAction : theme.action)
                .frame(maxWidth: .infinity, minHeight: 40)
        }
        .disabled(savingQr || busy)
        .accessibilityIdentifier("capability-panel-save-qr")
        if prominent {
            button.buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
        } else {
            button.buttonStyle(.bordered).buttonBorderShape(.capsule).tint(theme.action)
        }
        if let qrFeedback {
            Text(verbatim: qrFeedback).font(.footnote).foregroundStyle(theme.secondary)
                .frame(maxWidth: .infinity, alignment: .center)
        }
    }

    private var readyPrompt: String? {
        guard panel?.pollAction == nil, errorMessage == nil, let prompt = panel?.chatPrompt, !prompt.isEmpty else { return nil }
        let changed = (panel?.fields ?? []).contains { field in
            (values[field.id] ?? "") != (field.type == "secret" ? "" : field.value ?? "")
        }
        return changed ? nil : prompt
    }

    private var primaryAction: CapabilityPanelPayload.Action? {
        guard readyPrompt == nil, verifiedURL == nil, panel?.qrUrl == nil, panel?.pollAction == nil else { return nil }
        return mainActions.first
    }

    private var cancelPairing: CapabilityPanelPayload.Action? {
        mainActions.first { $0.id == "pair-cancel" }
    }

    private var distinctHeadline: String? {
        guard let headline = panel?.headline?.trimmingCharacters(in: .whitespacesAndNewlines),
              !headline.isEmpty,
              headline != name.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        return headline
    }

    @ViewBuilder private var panelStatus: some View {
        if distinctHeadline != nil || panel?.subtitle != nil {
            VStack(alignment: .leading, spacing: 4) {
                if let headline = distinctHeadline {
                    Text(verbatim: headline)
                        .font(.title3.weight(.semibold))
                        .foregroundStyle(theme.foreground)
                        .accessibilityAddTraits(.isHeader)
                }
                if let subtitle = panel?.subtitle {
                    Text(verbatim: subtitle).font(.footnote).foregroundStyle(theme.secondary)
                        .textSelection(.enabled)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
        }
        if panel?.message != nil || readyPrompt != nil || panel?.pollAction != nil {
            HStack(spacing: 10) {
                if panel?.pollAction != nil {
                    MobilePulsingDot(color: theme.action)
                } else if readyPrompt != nil || panel?.tone == "success" {
                    Image(systemName: "checkmark.circle").foregroundStyle(.green).accessibilityHidden(true)
                }
                Text(verbatim: panel?.message ?? t("可在对话中使用", "Ready to use in chat"))
                    .font(.subheadline).foregroundStyle(theme.foreground)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
            .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))
            .accessibilityIdentifier("capability-panel-status")
        } else if !summary.isEmpty, category != "agents" {
            Text(verbatim: summary).font(.subheadline).foregroundStyle(theme.secondary)
        }
    }

    @ViewBuilder private var panelSteps: some View {
        let steps = (panel?.steps ?? []).filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if !steps.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                    HStack(alignment: .top, spacing: 8) {
                        if steps.count > 1 {
                            Text("\(index + 1).")
                                .font(.footnote.weight(.semibold).monospacedDigit())
                                .foregroundStyle(theme.action)
                        }
                        Text(verbatim: step)
                            .font(.footnote)
                            .foregroundStyle(theme.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(14)
            .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))
            .accessibilityIdentifier("capability-panel-steps")
        }
    }

    private var visibleCopyable: CapabilityPanelPayload.Copyable? {
        guard let block = panel?.copyable, !block.content.isEmpty, isVisible(block.visibleWhen) else { return nil }
        return block
    }

    @ViewBuilder private var panelCopyable: some View {
        if let block = visibleCopyable {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Text(verbatim: block.label)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(theme.foreground)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button {
                        UIPasteboard.general.setItems([["public.utf8-plain-text": block.content]], options: [.localOnly: true])
                        copiedBlock = true
                    } label: {
                        Label(copiedBlock ? t("已复制", "Copied") : t("复制", "Copy"),
                              systemImage: copiedBlock ? "checkmark" : "document.on.document")
                            .font(.footnote.weight(.medium))
                            .frame(minHeight: 30)
                    }
                    .buttonStyle(.bordered).buttonBorderShape(.capsule).tint(theme.action)
                    .accessibilityIdentifier("capability-panel-copy-block")
                }
                ScrollView(.vertical) {
                    Text(verbatim: block.content)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(theme.foreground)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 136)
                .padding(10)
                .background(theme.input, in: .rect(cornerRadius: theme.corner(12)))
                if let note = block.note, !note.isEmpty {
                    Text(verbatim: note)
                        .font(.caption)
                        .foregroundStyle(theme.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(14)
            .background(theme.panel, in: .rect(cornerRadius: theme.corner(16)))
            .accessibilityIdentifier("capability-panel-copyable")
        }
    }

    private var visibleLinks: [CapabilityPanelPayload.Link] {
        (panel?.links ?? []).filter { link in
            isVisible(link.visibleWhen) && link.url.scheme == "https" && link.url.host != nil && link.url.user == nil && link.url.password == nil
        }
    }

    @ViewBuilder private var panelLinks: some View {
        if !visibleLinks.isEmpty {
            VStack(spacing: 8) {
                ForEach(visibleLinks) { link in
                    Button { openURL(link.url) } label: {
                        HStack(spacing: 8) {
                            Text(verbatim: link.label)
                                .font(.subheadline.weight(.medium))
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Image(systemName: "arrow.up.right")
                                .font(.caption.weight(.semibold))
                                .accessibilityHidden(true)
                        }
                        .foregroundStyle(theme.action)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 44)
                        .background(theme.panel, in: .rect(cornerRadius: theme.corner(14)))
                    }
                    .buttonStyle(.plain)
                }
            }
            .accessibilityIdentifier("capability-panel-links")
        }
    }

    @ViewBuilder private var panelDetails: some View {
        if let details = panel?.details, !details.isEmpty {
            DisclosureGroup(isExpanded: $detailsOpen) {
                Text(verbatim: details).font(.footnote).foregroundStyle(theme.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6)
                    .tint(theme.action)
            } label: {
                Text(verbatim: panel?.detailsLabel ?? t("查看详情", "View details"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(theme.foreground)
            }
            .tint(theme.secondary)
            .padding(14)
            .background(theme.panel, in: .rect(cornerRadius: theme.corner(14)))
            .accessibilityIdentifier("capability-panel-review-details")
            .onChange(of: detailsOpen) {
                dismissPanelKeyboard()
            }
        }
    }

    private var isInitialLoading: Bool {
        panel == nil && errorMessage == nil
    }

    private var isSubmitting: Bool {
        panel != nil && busy
    }

    private func isActionSubmitting(_ action: CapabilityPanelPayload.Action, prominent: Bool) -> Bool {
        guard isSubmitting else { return false }
        return activeActionID == action.id || (prominent && activeActionID == nil)
    }

    private var hasFooter: Bool {
        readyPrompt != nil || primaryAction != nil || verifiedURL != nil || panel?.qrUrl != nil || cancelPairing != nil
    }

    @ViewBuilder private var panelFooter: some View {
        if isInitialLoading {
            MobilePanelFooterSkeleton()
        } else if hasFooter {
            VStack(spacing: 4) {
                if let prompt = readyPrompt {
                    Button {
                        dismissPanelKeyboard()
                        onUseInChat(prompt)
                    } label: {
                        Label(t(itemID.hasPrefix("conversation:") ? "返回对话" : "通过对话使用",
                                itemID.hasPrefix("conversation:") ? "Back to chat" : "Use in chat"),
                              systemImage: "bubble.left")
                            .font(.headline).foregroundStyle(theme.onAction)
                            .frame(maxWidth: .infinity, minHeight: 40)
                    }
                    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    .disabled(busy)
                    .accessibilityIdentifier("capability-use-in-chat")
                } else if let url = verifiedURL {
                    Button { openAuthorization(url) } label: {
                        Label(authorizationLabel, systemImage: "arrow.up.right")
                            .font(.headline).foregroundStyle(theme.onAction).frame(maxWidth: .infinity, minHeight: 40)
                    }
                    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
                    .disabled(busy)
                    .accessibilityIdentifier("capability-panel-open-authorization")
                } else if let code = panel?.qrUrl {
                    qrSaveAction(code, prominent: true)
                } else if let action = primaryAction {
                    actionButton(action, prominent: true)
                }
                if let cancel = cancelPairing, cancel.id != primaryAction?.id {
                    actionButton(cancel, prominent: false)
                }
            }
            .tint(theme.action)
            .padding(.horizontal, 20)
            .padding(.top, 10)
            .padding(.bottom, 12)
            .background(theme.canvas)
            .overlay(alignment: .top) {
                if isSubmitting {
                    MobileSubmittingHairline()
                } else {
                    Divider().accessibilityHidden(true)
                }
            }
        }
    }

    private var visibleFields: [CapabilityPanelPayload.Field] {
        (panel?.fields ?? []).filter { isVisible($0.visibleWhen) }
    }

    private var mainFields: [CapabilityPanelPayload.Field] {
        visibleFields.filter { $0.advanced != true }
    }

    private var extraFields: [CapabilityPanelPayload.Field] {
        visibleFields.filter { $0.advanced == true }
    }

    private var mainActions: [CapabilityPanelPayload.Action] {
        (panel?.actions ?? []).filter { $0.advanced != true && isVisible($0.visibleWhen) }
    }

    private var extraActions: [CapabilityPanelPayload.Action] {
        (panel?.actions ?? []).filter { $0.advanced == true && isVisible($0.visibleWhen) }
    }

    private func isVisible(_ rule: CapabilityPanelPayload.Visibility?) -> Bool {
        guard let rule else { return true }
        return (values[rule.field] ?? "") == rule.value
    }

    private var verifiedURL: URL? {
        guard let url = panel?.authorizationUrl, url.scheme == "https", url.host != nil, url.user == nil, url.password == nil else { return nil }
        return url
    }

    private var authorizationLabel: String {
        if let openedURL, openedURL == verifiedURL {
            return t("重新打开授权页", "Reopen authorization")
        }
        if panel?.deviceVerificationCode != nil {
            return t("打开验证页", "Open verification page")
        }
        return t("前往授权", "Open authorization")
    }

    private func openAuthorization(_ url: URL) {
        openURL(url) { accepted in
            if accepted {
                openedURL = url
            } else {
                errorMessage = t("无法打开授权页面，请重试。", "Could not open authorization. Try again.")
            }
        }
    }

    private func perform(_ action: CapabilityPanelPayload.Action) {
        guard !busy else { return }
        dismissPanelKeyboard()
        if action.dismiss == true {
            onClose()
        } else if action.confirmation != nil, action.inlineReview != true {
            confirmation = action; confirmationOpen = true
        } else {
            Task { await load(action.id) }
        }
    }

    private func dismissPanelKeyboard() {
        focusedField = nil
        focusedCredential = nil
    }

    @ViewBuilder private func actionButton(_ action: CapabilityPanelPayload.Action, prominent: Bool) -> some View {
        let submittingAction = isActionSubmitting(action, prominent: prominent)
        let destructive = action.isDestructive
        let isCancel = !prominent && action.id == "pair-cancel"
        let labelColor = prominent
            ? theme.onAction
            : (isCancel ? theme.secondary : (destructive ? theme.danger : theme.action))
        let radius = theme.corner(MobileDesignTokens.radiusSm)
        let button = Button { perform(action) } label: {
            HStack(spacing: 8) {
                if submittingAction {
                    ProgressView()
                        .controlSize(.small)
                        .tint(labelColor)
                }
                Text(verbatim: action.label)
                    .font(prominent ? .headline : .subheadline.weight(.medium))
                    .multilineTextAlignment(.center)
            }
            .foregroundStyle(labelColor)
            .padding(.horizontal, prominent ? 0 : 16)
            .frame(maxWidth: .infinity, minHeight: prominent ? 40 : MobileDesignTokens.buttonHeightMd)
            .contentShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        }.accessibilityIdentifier("capability-panel-\(action.id)")
        if prominent {
            button
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .tint(destructive ? theme.danger : theme.action)
                .allowsHitTesting(!busy)
                .opacity(submittingAction ? 0.86 : (busy ? 0.45 : 1))
        } else if isCancel {
            button
                .buttonStyle(.plain)
                .foregroundStyle(labelColor)
                .frame(minHeight: MobileDesignTokens.buttonHeightMd)
                .disabled(busy && !submittingAction)
                .allowsHitTesting(!busy)
        } else {
            let fill = destructive ? theme.dangerSoft : theme.accentSoft
            button
                .buttonStyle(MobilePressStyle(radius: radius, restingBackground: fill))
                .opacity(submittingAction ? 0.86 : (busy ? MobileDesignTokens.disabledOpacity : 1))
                .disabled(busy && !submittingAction)
                .allowsHitTesting(!busy)
        }
    }

    private func fieldTitle(_ field: CapabilityPanelPayload.Field) -> some View {
        HStack(spacing: 4) {
            Text(verbatim: field.label).font(.subheadline.weight(.medium)).foregroundStyle(theme.foreground)
            if field.required == true {
                Text("*").font(.subheadline.weight(.semibold)).foregroundStyle(theme.action).accessibilityLabel(t("必填", "Required"))
            }
        }
    }

    @ViewBuilder private func fieldDescription(_ field: CapabilityPanelPayload.Field) -> some View {
        if let description = field.description, !description.isEmpty {
            Text(verbatim: description)
                .font(.caption)
                .foregroundStyle(theme.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder private func input(_ field: CapabilityPanelPayload.Field) -> some View {
        let value = fieldValueBinding(field)
        VStack(alignment: .leading, spacing: 6) {
            if field.type == "toggle" {
                Toggle(isOn: Binding(get: { value.wrappedValue == "true" }, set: { value.wrappedValue = String($0) })) {
                    Text(verbatim: field.label)
                }
            } else if field.presentation == "segmented" {
                SegmentedTabs(
                    options: (field.options ?? []).map { option in
                        SegmentOption(
                            id: option.id,
                            title: LocalizedStringResource(stringLiteral: option.label),
                            accessibilityID: "capability-field-\(field.id)-\(option.id)"
                        )
                    },
                    selected: value.wrappedValue,
                    label: LocalizedStringKey(field.label),
                    swipeToSelect: true
                ) { next in
                    value.wrappedValue = next
                }
                .accessibilityIdentifier("capability-field-\(field.id)")
            } else if field.type == "select" {
                selectInput(field, value: value)
            } else if field.type == "list" {
                groupList(field, selection: value)
            } else if field.type == "headers" {
                VStack(alignment: .leading, spacing: 6) {
                    fieldTitle(field)
                    CapabilityKeyValueEditor(
                        encoded: value, focus: $focusedField, credentialFocus: $focusedCredential,
                        isEnvironment: field.id == "mcp-env",
                        keyLabel: field.keyLabel, valueLabel: field.valueLabel,
                        keyPlaceholder: field.keyPlaceholder, addLabel: field.addLabel, maxItems: field.maxItems
                    )
                }
            } else if field.format == "json" || field.id == "mcp-json" {
                jsonInput(field, value: value)
            } else {
                textInput(field, value: value)
            }
            fieldDescription(field)
        }
    }

    private func fieldValueBinding(_ field: CapabilityPanelPayload.Field) -> Binding<String> {
        Binding(get: { values[field.id] ?? "" }, set: {
            values[field.id] = $0
            if field.retain == true {
                retainedValues[field.id] = $0
            }
            if field.presentation == "segmented" {
                dismissPanelKeyboard()
                errorMessage = nil
            }
        })
    }

    @ViewBuilder private func selectInput(_ field: CapabilityPanelPayload.Field, value: Binding<String>) -> some View {
        let picker = Picker(selection: value) {
            ForEach(field.options ?? []) { option in Text(verbatim: option.label).tag(option.id) }
        } label: { Text(verbatim: field.label) }
        if itemID == "mcp:setup" {
            HStack(spacing: 8) {
                fieldTitle(field).accessibilityHidden(true)
                Spacer(minLength: 0)
                picker
                    .pickerStyle(.menu)
                    .labelsHidden()
                    .accessibilityLabel(Text(verbatim: field.label))
                    .accessibilityIdentifier("capability-field-\(field.id)")
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(theme.input, in: .rect(cornerRadius: theme.corner(14)))
        } else {
            picker
        }
    }

    private func jsonInput(_ field: CapabilityPanelPayload.Field, value: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            fieldTitle(field)
            ZStack(alignment: .topLeading) {
                if value.wrappedValue.isEmpty, let hint = field.hint {
                    Text(verbatim: hint).foregroundStyle(theme.secondary)
                        .padding(.top, 8).padding(.leading, 5)
                        .accessibilityHidden(true)
                }
                TextEditor(text: value)
                    .scrollContentBackground(.hidden)
                    .focused($focusedField, equals: field.id)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityLabel(Text(verbatim: field.label))
                    .accessibilityIdentifier("capability-field-\(field.id)")
            }
            .font(.system(.footnote, design: .monospaced))
            .frame(height: 144)
        }
        .padding(12).background(theme.input, in: .rect(cornerRadius: theme.corner(14)))
    }

    private func textInput(_ field: CapabilityPanelPayload.Field, value: Binding<String>) -> some View {
        let isUrl = field.format == "url" || (itemID == "mcp:setup" && (field.id == "url" || field.id == "target"))
        let isCode = field.format == "code" || isUrl || itemID == "mcp:setup"
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                fieldTitle(field)
                Spacer(minLength: 0)
                if field.pasteable == true {
                    Button {
                        if let text = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
                            value.wrappedValue = text
                        }
                    } label: {
                        Label(t("粘贴", "Paste"), systemImage: "doc.on.clipboard")
                            .font(.caption.weight(.medium))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(theme.action)
                    .accessibilityIdentifier("capability-paste-\(field.id)")
                }
            }
            if field.type == "secret", itemID == "mcp:setup" {
                McpCredentialInput(
                    label: field.label, placeholder: field.hint ?? field.label,
                    text: value, focus: $focusedCredential, fieldID: field.id
                )
            } else if field.type == "secret" {
                SecureField(field.hint ?? field.label, text: value).textContentType(nil)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .focused($focusedField, equals: field.id)
            } else {
                TextField(field.hint ?? field.label, text: value, axis: field.type == "multiline" ? .vertical : .horizontal)
                    .lineLimit(field.type == "multiline" ? 3 ... 6 : 1 ... 1)
                    .keyboardType(isUrl ? .URL : .default)
                    .textInputAutocapitalization(isCode ? .never : nil)
                    .autocorrectionDisabled(isCode)
                    .submitLabel(field.id == "query" ? .search : .done)
                    .focused($focusedField, equals: field.id)
                    .onSubmit {
                        if field.id == "query" {
                            Task { await load("search") }
                        }
                    }
            }
        }
        .textFieldStyle(.plain)
        .padding(12).background(theme.input, in: .rect(cornerRadius: theme.corner(14)))
        .accessibilityIdentifier("capability-field-\(field.id)")
    }

    private func groupList(_ field: CapabilityPanelPayload.Field, selection: Binding<String>) -> some View {
        let groups = selection.wrappedValue.split(separator: "\n").map(String.init).reduce(into: [String]()) { result, item in
            if !item.isEmpty, !result.contains(item) {
                result.append(item)
            }
        }
        let addGroup = {
            let group = newGroup.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !group.isEmpty, group.count <= 160, group.rangeOfCharacter(from: CharacterSet(charactersIn: ",\r\n")) == nil else { return }
            if !groups.contains(group) {
                selection.wrappedValue = (groups + [group]).joined(separator: "\n")
            }
            newGroup = ""
        }
        return VStack(alignment: .leading, spacing: 8) {
            fieldTitle(field)
            ForEach(groups, id: \.self) { group in
                HStack {
                    Text(verbatim: group)
                    Spacer(minLength: 8)
                    Button(t("移除", "Remove")) { selection.wrappedValue = groups.filter { $0 != group }.joined(separator: "\n") }
                        .accessibilityLabel(t("移除 ", "Remove ") + group)
                }
            }
            HStack {
                TextField(field.hint ?? field.label, text: $newGroup).submitLabel(.done).onSubmit(addGroup)
                    .onChange(of: newGroup) { _, value in
                        if value.count > 160 {
                            newGroup = String(value.prefix(160))
                        }
                    }
                Button(field.addLabel ?? t("添加项目", "Add item"), action: addGroup)
                    .disabled(newGroup.trimmingCharacters(in: .whitespaces).isEmpty)
            }
        }
        .padding(12).background(theme.input, in: .rect(cornerRadius: theme.corner(14)))
        .accessibilityIdentifier("capability-field-\(field.id)")
    }

    // swiftlint:disable:next identifier_name
    private func t(_ zh: String, _ en: String) -> String {
        locale.identifier.hasPrefix("zh") ? zh : en
    }

    private func qrImage(_ value: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(value.utf8)
        guard let output = filter.outputImage else { return nil }
        let bounds = output.extent.insetBy(dx: -4, dy: -4)
        let scale = CGAffineTransform(scaleX: 8, y: 8)
        let padded = output.composited(over: CIImage(color: .white).cropped(to: bounds)).transformed(by: scale)
        return capabilityQrContext.createCGImage(padded, from: bounds.applying(scale)).map { UIImage(cgImage: $0) }
    }

    @MainActor private func saveQr(_ image: UIImage, code: String) async {
        guard !savingQr, panel?.qrUrl == code else { return }
        if let expiresAt = panel?.expiresAt, Date().timeIntervalSince1970 * 1000 >= expiresAt {
            qrFeedback = t("二维码已过期，请刷新状态。", "The QR code expired. Refresh its status.")
            return
        }
        savingQr = true
        defer { savingQr = false }
        let failure = t("未能保存二维码，请检查相册权限后重试。", "Could not save the QR code. Check photo access and try again.")
        let access = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard panel?.qrUrl == code else { return }
        guard access == .authorized || access == .limited, let data = image.pngData() else {
            qrFeedback = failure
            return
        }
        do {
            try await PHPhotoLibrary.shared().performChanges { @Sendable in
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
            }
            if panel?.qrUrl == code {
                qrFeedback = t("已保存到相册。", "Saved to Photos.")
            }
        } catch {
            if panel?.qrUrl == code {
                qrFeedback = failure
            }
        }
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    private func load(_ action: String? = nil, polling: Bool = false) async {
        guard !busy, !polling || !pollingNow else { return }
        if polling {
            pollingNow = true
        }
        busy = !polling
        if !polling {
            activeActionID = action
            errorMessage = nil
        }
        if action?.hasPrefix("authorize") == true || action?.hasPrefix("status:") == true || action?.hasPrefix("status-server:") == true, !polling {
            openWhenReady = true; openedURL = nil
        }
        requestRevision += 1
        let revision = requestRevision
        let before = panel?.pollAction
        defer {
            if polling {
                pollingNow = false
            } else {
                busy = false
                activeActionID = nil
            }
        }
        do {
            let client = GatewayClient(configuration: configuration)
            let path = "/api/capabilities/mobile-actions/panel/\(category)"
            let submitted = itemID == "mcp:setup" ? values.filter { entry in
                visibleFields.contains { $0.id == entry.key }
            } : values
            let body = try action.map { try client.encoder.encode(CapabilityPanelCommand(
                action: $0, values: polling ? [:] : submitted, flow: panel?.flow, revision: panel?.revision
            )) }
            let response: GatewayEnvelope<CapabilityPanelPayload> = try await client.request(
                path: path, queryItems: [URLQueryItem(name: "id", value: itemID), URLQueryItem(name: "locale", value: locale.identifier)],
                method: action == nil ? "GET" : "POST", body: body
            )
            guard let result = response.payload, response.isSuccessful else { throw GatewayClientError.invalidResponse }
            try Task.checkCancellation()
            guard revision == requestRevision else { return }
            if polling && (busy || panel?.pollAction != action) {
                return
            }
            let currentValues = values
            let prefill = panel == nil && action == nil ? initialFields : [:]
            panel = result
            if result.actions?.contains(where: { $0.dismiss == true }) == true,
               result.actions?.contains(where: { $0.id == "add-another" }) != true
            {
                retainedValues.removeAll()
            }
            values = Dictionary((result.fields ?? []).map { ($0.id,
                                                             (polling ? currentValues[$0.id] : nil)
                                                                 ?? (itemID == "mcp:setup" && $0.retain == true ? retainedValues[$0.id] : nil)
                                                                 ?? prefill[$0.id]
                                                                 ?? ($0.type == "secret" ? "" : $0.value ?? "")) },
                                uniquingKeysWith: { first, _ in first })
            errorMessage = nil
            if openWhenReady || result.autoOpen == true, let url = verifiedURL, url != openedURL {
                openWhenReady = false
                openAuthorization(url)
            }
            if itemID == "mcp:setup" {
                if result.tone == "success" || (action == "save" && result.actions?.contains(where: { $0.dismiss == true }) == true) {
                    onChanged()
                }
            } else if !polling && action != "search" && action != nil || polling && before != nil && result.pollAction == nil {
                onChanged()
            }
        } catch is CancellationError {
        } catch {
            if !polling, revision == requestRevision {
                if case let GatewayClientError.http(status, message?) = error, status == 400 || status == 409 {
                    errorMessage = message
                } else {
                    errorMessage = t("暂时无法完成，请重试。", "Could not complete this action. Try again.")
                }
            }
        }
    }
}

private struct McpCredentialInput: UIViewRepresentable {
    let label: String
    let placeholder: String
    @Binding var text: String
    @Binding var focus: String?
    let fieldID: String
    @Environment(\.mobileTheme) private var theme

    func makeUIView(context: Context) -> UITextField {
        let input = UITextField()
        input.delegate = context.coordinator
        input.font = .preferredFont(forTextStyle: .body)
        input.adjustsFontForContentSizeCategory = true
        input.autocapitalizationType = .none
        input.autocorrectionType = .no
        input.spellCheckingType = .no
        input.smartQuotesType = .no
        input.smartDashesType = .no
        input.smartInsertDeleteType = .no
        input.keyboardType = .asciiCapable
        input.returnKeyType = .done
        input.setContentHuggingPriority(.defaultLow, for: .horizontal)
        input.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return input
    }

    func updateUIView(_ input: UITextField, context: Context) {
        context.coordinator.field = self
        let masked = String(repeating: "•", count: text.count)
        if input.text != masked {
            input.text = masked
        }
        input.placeholder = placeholder
        input.accessibilityLabel = label
        input.textColor = UIColor(theme.foreground)
        if input.isFirstResponder, focus != fieldID {
            input.resignFirstResponder()
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(field: self)
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var field: McpCredentialInput

        init(field: McpCredentialInput) {
            self.field = field
        }

        func textFieldDidBeginEditing(_: UITextField) {
            field.focus = field.fieldID
        }

        func textFieldDidEndEditing(_: UITextField) {
            if field.focus == field.fieldID {
                field.focus = nil
            }
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            textField.resignFirstResponder()
            return false
        }

        func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
            let credential = field.text
            guard let start = credential.index(credential.startIndex, offsetBy: range.location, limitedBy: credential.endIndex),
                  let end = credential.index(start, offsetBy: range.length, limitedBy: credential.endIndex) else { return false }
            // Keep the credential in form state so the system input only ever contains bullets.
            let updated = credential.replacingCharacters(in: start ..< end, with: string)
            field.text = updated
            textField.text = String(repeating: "•", count: updated.count)
            let offset = min(range.location + string.count, updated.count)
            if let cursor = textField.position(from: textField.beginningOfDocument, offset: offset) {
                textField.selectedTextRange = textField.textRange(from: cursor, to: cursor)
            }
            return false
        }
    }
}

private struct CapabilityKeyValueEditor: View {
    @Binding var encoded: String
    let focus: FocusState<String?>.Binding
    @Binding var credentialFocus: String?
    let isEnvironment: Bool
    var keyLabel: String?
    var valueLabel: String?
    var keyPlaceholder: String?
    var addLabel: String?
    var maxItems: Int?
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var theme

    private var prefix: String {
        isEnvironment ? "mcp-env" : "mcp-header"
    }

    private var resolvedNameLabel: String {
        keyLabel ?? (isEnvironment ? t("变量名", "Variable name") : t("请求头名称", "Header name"))
    }

    private var resolvedValueLabel: String {
        valueLabel ?? (isEnvironment ? t("变量值", "Variable value") : t("请求头值", "Header value"))
    }

    private var resolvedKeyPlaceholder: String {
        keyPlaceholder ?? (isEnvironment ? "API_KEY" : "X-API-Key")
    }

    private var resolvedAddLabel: String {
        addLabel ?? (isEnvironment ? t("添加变量", "Add variable") : t("添加请求头", "Add header"))
    }

    private var resolvedMaxItems: Int {
        maxItems ?? (isEnvironment ? 32 : 16)
    }

    private var rows: [[String]] {
        let decoded = try? JSONDecoder().decode([[String]].self, from: Data(encoded.utf8))
        let pairs = (decoded ?? []).filter { $0.count == 2 }
        return pairs.isEmpty ? [["", ""]] : pairs
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(rows.indices, id: \.self) { index in
                HStack(alignment: .top, spacing: 4) {
                    VStack(spacing: 0) {
                        TextField(resolvedKeyPlaceholder, text: cell(index, 0))
                            .focused(focus, equals: "\(prefix)-name-\(index)")
                            .accessibilityLabel(resolvedNameLabel)
                            .accessibilityIdentifier("\(prefix)-name-\(index)")
                            .padding(10)
                        Divider().padding(.horizontal, 10)
                        McpCredentialInput(
                            label: resolvedValueLabel, placeholder: resolvedValueLabel, text: cell(index, 1),
                            focus: $credentialFocus, fieldID: "\(prefix)-value-\(index)"
                        )
                        .accessibilityIdentifier("\(prefix)-value-\(index)")
                        .padding(10)
                    }
                    .textFieldStyle(.plain)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .background(theme.input, in: .rect(cornerRadius: theme.corner(12)))
                    if rows.count > 1 {
                        Button {
                            var pairs = rows
                            pairs.remove(at: index)
                            write(pairs)
                        } label: {
                            Image(systemName: "minus.circle")
                                .frame(width: 44, height: 44)
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(theme.secondary)
                        .accessibilityLabel(isEnvironment ? t("移除变量", "Remove variable") : t("移除请求头", "Remove header"))
                    }
                }
            }
            if rows.count < resolvedMaxItems {
                Button {
                    write(rows + [["", ""]])
                } label: {
                    Label(resolvedAddLabel, systemImage: "plus")
                        .frame(minHeight: 44)
                }
                .buttonStyle(.plain)
                .foregroundStyle(theme.action)
            }
        }
    }

    private func cell(_ index: Int, _ column: Int) -> Binding<String> {
        Binding(get: { rows.indices.contains(index) ? rows[index][column] : "" }, set: { value in
            var pairs = rows
            guard pairs.indices.contains(index) else { return }
            pairs[index][column] = value
            write(pairs)
        })
    }

    private func write(_ pairs: [[String]]) {
        guard let data = try? JSONEncoder().encode(pairs),
              let json = String(bytes: data, encoding: .utf8) else { return }
        encoded = json
    }

    private func t(_ chinese: String, _ english: String) -> String {
        locale.identifier.hasPrefix("zh") ? chinese : english
    }
}
