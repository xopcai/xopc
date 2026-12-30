import SwiftUI
import UIKit

struct SidebarConnectPreviewItem: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let iconUrl: String?
    let symbol: String
    var preferSymbol: Bool = false
}

enum ConnectItemClassification: Equatable, Sendable {
    case ready
    case attention
    case configured
    case disabled
    case available
}

enum ConnectAppsCategory: String, CaseIterable, Identifiable, Sendable {
    case all
    case device
    case connections
    case plugins

    var id: String {
        rawValue
    }
}

private enum ConnectAppsPage: Sendable {
    case discover
    case installed
}

@MainActor
final class SidebarConnectSummaryStore: ObservableObject {
    @Published var connections: [CapabilityCatalogItem] = []
    @Published var plugins: [CapabilityCatalogItem] = []
    @Published var deviceCatalog: DeviceConnectionCatalog?
    @Published var isLoading = false
    @Published var hasLoadedOnce = false
    @Published var loadError = false
    @Published var connectionsFailed = false
    @Published var pluginsFailed = false
    @Published var devicesFailed = false
    @Published var mutatingCapabilityName: String?
    @Published var deviceErrorMessage: String?
    @Published var deviceErrorPermissionDenied = false

    private var currentScope = ""
    private var activeRequestID: UUID?

    var hasPartialLoadFailure: Bool {
        !loadError && (connectionsFailed || pluginsFailed || devicesFailed)
    }

    func configure(scope: String) {
        guard currentScope != scope else { return }
        currentScope = scope
        activeRequestID = nil
        connections = []
        plugins = []
        deviceCatalog = nil
        isLoading = false
        hasLoadedOnce = false
        loadError = false
        connectionsFailed = false
        pluginsFailed = false
        devicesFailed = false
        mutatingCapabilityName = nil
        deviceErrorMessage = nil
        deviceErrorPermissionDenied = false
    }

    func clearDeviceError() {
        deviceErrorMessage = nil
        deviceErrorPermissionDenied = false
    }

    var currentDevice: ConnectedDevice? {
        guard let catalog = deviceCatalog, let currentID = catalog.currentDeviceId else { return nil }
        return catalog.devices.first(where: { $0.id == currentID })
    }

    var deviceCapabilities: [ReportedDeviceCapability] {
        currentDevice?.capabilities ?? []
    }

    var enabledDeviceCapabilities: [ReportedDeviceCapability] {
        deviceCapabilities.filter(\.allowed)
    }

    var hasEnabledDeviceCapability: Bool {
        !enabledDeviceCapabilities.isEmpty
    }

    var visibleConnections: [CapabilityCatalogItem] {
        connections.filter { $0.id != "mcp:setup" }
    }

    var connectedConnectors: [CapabilityCatalogItem] {
        Self.sortConnectedFirst(visibleConnections.filter { Self.isConnectedConnector($0) }, category: .connections)
    }

    var installedPlugins: [CapabilityCatalogItem] {
        Self.sortConnectedFirst(plugins.filter { Self.isInstalledPlugin($0) }, category: .plugins)
    }

    var totalConnectedCount: Int {
        connectedConnectors.count + installedPlugins.count + enabledDeviceCapabilities.count
    }

    var previewItems: [SidebarConnectPreviewItem] {
        let readyConnectors = connectedConnectors
            .filter { !Self.needsAttention($0, category: .connections) }
            .map { SidebarConnectPreviewItem(id: "conn:\($0.id)", name: $0.name, iconUrl: $0.iconUrl, symbol: "link") }
        let readyPlugins = installedPlugins
            .filter { !Self.needsAttention($0, category: .plugins) }
            .map { SidebarConnectPreviewItem(id: "plug:\($0.id)", name: $0.name, iconUrl: $0.iconUrl, symbol: "puzzlepiece") }
        let enabledDeviceTiles = enabledDeviceCapabilities.map {
            SidebarConnectPreviewItem(
                id: "dev:\($0.name)",
                name: $0.title,
                iconUrl: nil,
                symbol: $0.symbolName,
                preferSymbol: true
            )
        }
        let attentionConnectors = connectedConnectors
            .filter { Self.needsAttention($0, category: .connections) }
            .map { SidebarConnectPreviewItem(id: "conn:\($0.id)", name: $0.name, iconUrl: $0.iconUrl, symbol: "link") }
        let attentionPlugins = installedPlugins
            .filter { Self.needsAttention($0, category: .plugins) }
            .map { SidebarConnectPreviewItem(id: "plug:\($0.id)", name: $0.name, iconUrl: $0.iconUrl, symbol: "puzzlepiece") }
        return Array((readyConnectors + readyPlugins + enabledDeviceTiles + attentionConnectors + attentionPlugins).prefix(3))
    }

    func refresh(using configuration: GatewayConfiguration, locale: Locale) async {
        let scope = ComposerDraftStore.accountScope(configuration)
        if currentScope.isEmpty {
            configure(scope: scope)
        } else if currentScope != scope {
            return
        }
        guard configuration.isUsableForNetwork else { return }

        let requestID = UUID()
        activeRequestID = requestID
        isLoading = true
        loadError = false
        connectionsFailed = false
        pluginsFailed = false
        devicesFailed = false
        deviceErrorMessage = nil
        deviceErrorPermissionDenied = false
        defer {
            if activeRequestID == requestID, currentScope == scope {
                isLoading = false
            }
        }

        let client = GatewayClient(configuration: configuration)
        let localeID = locale.identifier

        async let connectionsResult: [CapabilityCatalogItem]? = fetchCatalog(
            client: client, category: "connections", localeID: localeID
        )
        async let pluginsResult: [CapabilityCatalogItem]? = fetchCatalog(
            client: client, category: "plugins", localeID: localeID
        )
        async let devicesResult: DeviceConnectionCatalog? = fetchDevices(client: client)

        let (loadedConnections, loadedPlugins, loadedDevices) = await (connectionsResult, pluginsResult, devicesResult)
        guard !Task.isCancelled, activeRequestID == requestID, currentScope == scope else { return }

        var anySucceeded = false
        if let loadedConnections {
            connections = loadedConnections
            connectionsFailed = false
            anySucceeded = true
        } else {
            connectionsFailed = true
        }
        if let loadedPlugins {
            plugins = loadedPlugins
            pluginsFailed = false
            anySucceeded = true
        } else {
            pluginsFailed = true
        }
        if let loadedDevices {
            deviceCatalog = loadedDevices
            devicesFailed = false
            anySucceeded = true
        } else {
            devicesFailed = true
        }

        hasLoadedOnce = hasLoadedOnce || anySucceeded
        loadError = !anySucceeded
    }

    func toggleDeviceCapability(
        _ capability: ReportedDeviceCapability,
        allowed: Bool,
        configuration: GatewayConfiguration,
        locale: Locale
    ) async {
        let configScope = ComposerDraftStore.accountScope(configuration)
        if currentScope.isEmpty {
            configure(scope: configScope)
        }
        guard currentScope == configScope else { return }
        guard mutatingCapabilityName == nil else { return }
        let startScope = currentScope
        mutatingCapabilityName = capability.name
        deviceErrorMessage = nil
        deviceErrorPermissionDenied = false
        defer {
            if currentScope == startScope, mutatingCapabilityName == capability.name {
                mutatingCapabilityName = nil
            }
        }

        do {
            if allowed {
                try await DeviceDataTools.shared.prepareCapabilityPermission(capability.name)
            }
            guard currentScope == startScope else { return }
            let payload = DeviceCapabilityChange(toolName: capability.name, allowed: allowed)
            let client = GatewayClient(configuration: configuration)
            let result: GatewayEnvelope<DeviceCapabilityChange> = try await client.request(
                path: "/api/endpoint-tools/device-connections",
                method: "PATCH",
                body: JSONEncoder().encode(payload)
            )
            guard currentScope == startScope else { return }
            guard result.isSuccessful else { throw GatewayClientError.invalidResponse }

            applyOptimisticDeviceCapability(name: capability.name, allowed: allowed)
            if let refreshedDevices = await fetchDevices(client: client),
               !Task.isCancelled,
               currentScope == startScope
            {
                deviceCatalog = refreshedDevices
                devicesFailed = false
                hasLoadedOnce = true
            }
        } catch is CancellationError {
            return
        } catch {
            guard currentScope == startScope else { return }
            let denied = Self.isPermissionDeniedError(error)
            deviceErrorPermissionDenied = denied
            deviceErrorMessage = AppLocalization.string(
                denied ? "connect_apps_device_permission_denied" : "connect_apps_device_toggle_failed",
                locale: locale
            )
        }
    }

    private func applyOptimisticDeviceCapability(name: String, allowed: Bool) {
        guard let catalog = deviceCatalog, let currentID = catalog.currentDeviceId else { return }
        let updatedDevices = catalog.devices.map { device -> ConnectedDevice in
            guard device.id == currentID, let caps = device.capabilities else { return device }
            let updatedCaps = caps.map { cap -> ReportedDeviceCapability in
                guard cap.name == name else { return cap }
                return ReportedDeviceCapability(
                    name: cap.name,
                    title: cap.title,
                    titleZh: cap.titleZh,
                    allowed: allowed
                )
            }
            return ConnectedDevice(
                id: device.id,
                name: device.name,
                kind: device.kind,
                platform: device.platform,
                endpointId: device.endpointId,
                availability: device.availability,
                tools: device.tools,
                folders: device.folders,
                capabilities: updatedCaps
            )
        }
        deviceCatalog = DeviceConnectionCatalog(currentDeviceId: currentID, devices: updatedDevices)
    }

    private static func isPermissionDeniedError(_ error: Error) -> Bool {
        if let failure = error as? DeviceDataFailure {
            return failure.code == "PERMISSION_DENIED"
        }
        if let locationFailure = error as? DeviceLocation.LocationFailure {
            return locationFailure.code == "PERMISSION_DENIED"
        }
        return false
    }

    static func effectiveStatus(for item: CapabilityCatalogItem, category: CapabilityCategory) -> String {
        if let status = item.status, !status.isEmpty {
            return status
        }
        switch item.group {
        case "connected", "installed":
            return "ready"
        case "attention":
            return category == .connections ? "auth_expired" : "account_missing"
        case "configured":
            return "account_missing"
        case "disabled":
            return "disabled"
        case "available":
            return category == .plugins ? "not_installed" : "account_missing"
        default:
            return ""
        }
    }

    static func classify(_ item: CapabilityCatalogItem, category: CapabilityCategory) -> ConnectItemClassification {
        let status = effectiveStatus(for: item, category: category)
        if status == "disabled" || item.group == "disabled" {
            return .disabled
        }
        if status == "auth_expired" || status == "device_offline" || item.group == "attention" {
            return .attention
        }
        if status == "ready" {
            return .ready
        }
        if item.group == "configured" || (category == .plugins && item.group == "installed" && status == "account_missing") {
            return .configured
        }
        if item.group == "connected" || item.group == "installed" {
            return .ready
        }
        return .available
    }

    static func isConnectedConnector(_ item: CapabilityCatalogItem) -> Bool {
        guard item.id != "mcp:setup" else { return false }
        let classification = classify(item, category: .connections)
        return classification == .ready || classification == .attention
    }

    static func isInstalledPlugin(_ item: CapabilityCatalogItem) -> Bool {
        let classification = classify(item, category: .plugins)
        return classification == .ready || classification == .attention
    }

    static func needsAttention(_ item: CapabilityCatalogItem, category: CapabilityCategory) -> Bool {
        classify(item, category: category) == .attention
    }

    static func isDisabled(_ item: CapabilityCatalogItem, category: CapabilityCategory) -> Bool {
        classify(item, category: category) == .disabled
    }

    private static func sortConnectedFirst(
        _ items: [CapabilityCatalogItem],
        category: CapabilityCategory
    ) -> [CapabilityCatalogItem] {
        items.sorted { lhs, rhs in
            let leftAttention = needsAttention(lhs, category: category)
            let rightAttention = needsAttention(rhs, category: category)
            if leftAttention != rightAttention {
                return !leftAttention
            }
            return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
        }
    }

    private func fetchCatalog(
        client: GatewayClient,
        category: String,
        localeID: String
    ) async -> [CapabilityCatalogItem]? {
        do {
            let response: GatewayEnvelope<CapabilityCatalogPage> = try await client.request(
                path: "/api/capabilities/mobile-catalog",
                queryItems: [
                    URLQueryItem(name: "category", value: category),
                    URLQueryItem(name: "locale", value: localeID)
                ]
            )
            guard response.isSuccessful, let payload = response.payload else { return nil }
            return payload.items
        } catch {
            return nil
        }
    }

    private func fetchDevices(client: GatewayClient) async -> DeviceConnectionCatalog? {
        do {
            let response: GatewayEnvelope<DeviceConnectionCatalog> = try await client.request(
                path: "/api/endpoint-tools/device-connections"
            )
            guard response.isSuccessful else { return nil }
            return response.payload
        } catch {
            return nil
        }
    }
}

private struct ConnectAppsDetailTarget: Identifiable {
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

    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.locale) private var locale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL

    @State private var page: ConnectAppsPage = .discover
    @State private var selectedCategory: ConnectAppsCategory = .all
    @State private var query = ""
    @State private var installedQuery = ""
    @State private var activeDetail: ConnectAppsDetailTarget?
    @State private var pendingChatPrompt: String?
    @FocusState private var searchFocused: Bool

    private var isZh: Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    private var activeSearchBinding: Binding<String> {
        page == .discover ? $query : $installedQuery
    }

    private var trimmedDiscoverQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var trimmedInstalledQuery: String {
        installedQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        VStack(spacing: 0) {
            if page == .discover {
                discoverHeader
                categoryChipsBar
                discoverScrollContent
            } else {
                installedHeader
                installedScrollContent
            }
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) {
            stickyBottomSearchBar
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

private extension ConnectAppsSheet {
    // MARK: - Headers

    private func switchPage(to target: ConnectAppsPage, category: ConnectAppsCategory? = nil) {
        searchFocused = false
        query = ""
        installedQuery = ""
        MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
            if let category {
                selectedCategory = category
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
                .padding(.horizontal, 112)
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
                    Text(String(format: AppLocalization.string("connect_apps_connected_count", locale: locale), store.totalConnectedCount))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 34)
                        .background(mobileTheme.grouped, in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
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

            Text("connect_apps_installed_title")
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

    // MARK: - Category Chips

    var categoryChipsBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(ConnectAppsCategory.allCases) { category in
                    let isSelected = selectedCategory == category
                    Button {
                        MobileMotion.perform(MobileMotion.microDuration, reduceMotion: reduceMotion) {
                            selectedCategory = category
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Text(categoryTitle(category))
                                .font(.subheadline.weight(.medium))
                                .lineLimit(1)
                            if category == .device, store.hasEnabledDeviceCapability {
                                Circle()
                                    .fill(mobileTheme.success)
                                    .frame(width: 6, height: 6)
                                    .accessibilityHidden(true)
                            }
                        }
                        .foregroundStyle(isSelected ? mobileTheme.panel : mobileTheme.foreground)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 34)
                        .background(isSelected ? mobileTheme.foreground : mobileTheme.grouped, in: Capsule())
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                    .accessibilityIdentifier("connect-apps-tab-\(category.rawValue)")
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 6)
        }
    }

    func categoryTitle(_ category: ConnectAppsCategory) -> LocalizedStringKey {
        switch category {
        case .all: "connect_apps_tab_all"
        case .device: "connect_apps_tab_device"
        case .connections: "connect_apps_tab_connections"
        case .plugins: "connect_apps_tab_plugins"
        }
    }

    // MARK: - View 1: Discover Content

    @ViewBuilder
    var deviceErrorBanner: some View {
        if let error = store.deviceErrorMessage {
            HStack(spacing: 8) {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.danger)
                    .lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if store.deviceErrorPermissionDenied,
                   let settingsURL = URL(string: UIApplication.openSettingsURLString)
                {
                    Button("打开系统设置") {
                        openURL(settingsURL)
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(mobileTheme.danger)
                    .buttonStyle(.plain)
                    .frame(minHeight: 36)
                    .accessibilityIdentifier("connect-apps-open-settings")
                }
                Button {
                    store.clearDeviceError()
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(mobileTheme.danger)
                        .frame(width: 36, height: 36)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭")
                .accessibilityIdentifier("connect-apps-device-error-dismiss")
            }
            .padding(.leading, 14)
            .padding(.trailing, 4)
            .padding(.vertical, 6)
            .background(mobileTheme.dangerSoft, in: .rect(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm)))
        }
    }

    private var showsPartialFailureForDiscoverTab: Bool {
        guard !store.loadError else { return false }
        switch selectedCategory {
        case .all:
            return store.hasPartialLoadFailure
        case .device:
            return store.devicesFailed
        case .connections:
            return store.connectionsFailed
        case .plugins:
            return store.pluginsFailed
        }
    }

    var discoverScrollContent: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                if store.isLoading, !store.hasLoadedOnce {
                    MobileListSkeleton(rows: 5)
                }
                if store.loadError {
                    MobileInlineBanner(
                        message: AppLocalization.string("capability_load_failed", locale: locale),
                        tone: .danger,
                        actionLabel: AppLocalization.string("capability_retry", locale: locale),
                        onAction: {
                            Task { await store.refresh(using: configuration, locale: locale) }
                        }
                    )
                } else if showsPartialFailureForDiscoverTab {
                    MobileInlineBanner(
                        message: AppLocalization.string("connect_apps_partial_load_failed", locale: locale),
                        tone: .warning,
                        actionLabel: AppLocalization.string("capability_retry", locale: locale),
                        onAction: {
                            Task { await store.refresh(using: configuration, locale: locale) }
                        }
                    )
                }
                deviceErrorBanner
                switch selectedCategory {
                case .all:
                    allTabContent
                case .device:
                    deviceTabContent
                case .connections:
                    connectionsTabContent
                case .plugins:
                    pluginsTabContent
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .accessibilityIdentifier("connect-apps-discover-list")
    }

    @ViewBuilder
    var allTabContent: some View {
        let matchedConnections = filteredItems(store.visibleConnections, query: trimmedDiscoverQuery)
        let matchedPlugins = filteredItems(store.plugins, query: trimmedDiscoverQuery)
        let matchedDeviceCaps = trimmedDiscoverQuery.isEmpty
            ? []
            : filteredDeviceCapabilities(store.deviceCapabilities, query: trimmedDiscoverQuery)
        let showAddMCP = matchesCustomMCP(query: trimmedDiscoverQuery)

        if !matchedConnections.isEmpty || showAddMCP {
            sectionTitle("connect_apps_tab_connections")
            ForEach(matchedConnections) { item in
                capabilityRow(item, category: .connections, showKindBadge: true)
            }
            if showAddMCP {
                addCustomMcpRow
            }
        }
        if !matchedPlugins.isEmpty {
            sectionTitle("connect_apps_tab_plugins")
            ForEach(matchedPlugins) { item in
                capabilityRow(item, category: .plugins, showKindBadge: true)
            }
        }
        if !matchedDeviceCaps.isEmpty {
            sectionTitle("connect_apps_tab_device")
            ForEach(matchedDeviceCaps) { cap in
                deviceCapabilityRow(cap)
            }
        }
        if matchedConnections.isEmpty, matchedPlugins.isEmpty, matchedDeviceCaps.isEmpty, !showAddMCP, !store.isLoading, !store.loadError {
            emptySearchState(hasQuery: !trimmedDiscoverQuery.isEmpty) {
                query = ""
            }
        }
    }

    @ViewBuilder
    var deviceTabContent: some View {
        let deviceName = store.currentDevice?.name ?? UIDevice.current.name
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: deviceName)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
            Text("connect_apps_device_subtitle")
                .font(.footnote)
                .foregroundStyle(mobileTheme.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))

        let matchedCaps = filteredDeviceCapabilities(store.deviceCapabilities, query: trimmedDiscoverQuery)
        if matchedCaps.isEmpty, !store.isLoading {
            MobileEmptyState(
                message: AppLocalization.string(
                    trimmedDiscoverQuery.isEmpty ? "connect_apps_device_empty" : "capability_no_matches",
                    locale: locale
                ),
                systemImage: trimmedDiscoverQuery.isEmpty ? "iphone" : "magnifyingglass",
                actionLabel: trimmedDiscoverQuery.isEmpty ? nil : AppLocalization.string("capability_clear", locale: locale),
                onAction: trimmedDiscoverQuery.isEmpty ? nil : { query = "" }
            )
        } else {
            ForEach(matchedCaps) { cap in
                deviceCapabilityRow(cap)
            }
        }
    }

    @ViewBuilder
    var connectionsTabContent: some View {
        let matched = filteredItems(store.visibleConnections, query: trimmedDiscoverQuery)
        ForEach(matched) { item in
            capabilityRow(item, category: .connections, showKindBadge: false)
        }
        let showAddMCP = trimmedDiscoverQuery.isEmpty || matchesCustomMCP(query: trimmedDiscoverQuery)
        if showAddMCP {
            addCustomMcpRow
        }
        if matched.isEmpty, !showAddMCP, !store.isLoading, !store.loadError {
            emptySearchState(hasQuery: !trimmedDiscoverQuery.isEmpty) {
                query = ""
            }
        }
    }

    @ViewBuilder
    var pluginsTabContent: some View {
        let matched = filteredItems(store.plugins, query: trimmedDiscoverQuery)
        if matched.isEmpty, !store.isLoading, !store.loadError {
            emptySearchState(hasQuery: !trimmedDiscoverQuery.isEmpty) {
                query = ""
            }
        } else {
            ForEach(matched) { item in
                capabilityRow(item, category: .plugins, showKindBadge: false)
            }
        }
    }

    // MARK: - View 2: Installed Content

    var installedScrollContent: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                if store.isLoading, !store.hasLoadedOnce {
                    MobileListSkeleton(rows: 5)
                }
                if store.loadError {
                    MobileInlineBanner(
                        message: AppLocalization.string("capability_load_failed", locale: locale),
                        tone: .danger,
                        actionLabel: AppLocalization.string("capability_retry", locale: locale),
                        onAction: {
                            Task { await store.refresh(using: configuration, locale: locale) }
                        }
                    )
                } else if store.hasPartialLoadFailure {
                    MobileInlineBanner(
                        message: AppLocalization.string("connect_apps_partial_load_failed", locale: locale),
                        tone: .warning,
                        actionLabel: AppLocalization.string("capability_retry", locale: locale),
                        onAction: {
                            Task { await store.refresh(using: configuration, locale: locale) }
                        }
                    )
                }
                deviceErrorBanner

                let connectors = filteredItems(store.connectedConnectors, query: trimmedInstalledQuery)
                let plugins = filteredItems(store.installedPlugins, query: trimmedInstalledQuery)
                let deviceCaps = filteredDeviceCapabilities(store.enabledDeviceCapabilities, query: trimmedInstalledQuery)

                if !connectors.isEmpty {
                    sectionTitle("connect_apps_section_external_connectors")
                    ForEach(connectors) { item in
                        capabilityRow(item, category: .connections, showKindBadge: false)
                    }
                }
                if !plugins.isEmpty {
                    sectionTitle("connect_apps_section_installed_plugins")
                    ForEach(plugins) { item in
                        capabilityRow(item, category: .plugins, showKindBadge: false)
                    }
                }
                if !deviceCaps.isEmpty {
                    sectionTitle("connect_apps_section_device_enabled")
                    ForEach(deviceCaps) { cap in
                        installedDeviceCapabilityRow(cap)
                    }
                }
                if connectors.isEmpty, plugins.isEmpty, deviceCaps.isEmpty, !(store.isLoading && !store.hasLoadedOnce), !store.loadError {
                    if trimmedInstalledQuery.isEmpty {
                        MobileEmptyState(
                            message: AppLocalization.string("connect_apps_installed_empty", locale: locale),
                            systemImage: "square.grid.2x2",
                            actionLabel: AppLocalization.string("connect_apps_browse_all", locale: locale),
                            onAction: {
                                switchPage(to: .discover)
                            }
                        )
                    } else {
                        emptySearchState(hasQuery: true) {
                            installedQuery = ""
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .accessibilityIdentifier("connect-apps-installed-list")
    }

    // MARK: - Rows

    func capabilityRow(_ item: CapabilityCatalogItem, category: CapabilityCategory, showKindBadge: Bool) -> some View {
        let cta = rowCTA(for: item, category: category)
        return Button {
            openCapabilityDetail(item, category: category)
        } label: {
            HStack(spacing: 12) {
                CapabilityLogo(
                    reference: item.iconUrl,
                    origin: configuration.baseURL,
                    label: item.name,
                    symbol: category.symbol,
                    extent: 42
                )
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(verbatim: item.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        if showKindBadge {
                            Text(category == .connections ? "connect_apps_badge_connector" : "connect_apps_badge_plugin")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(mobileTheme.secondary)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(mobileTheme.grouped, in: Capsule())
                                .lineLimit(1)
                        }
                    }
                    if let description = item.description, !description.isEmpty {
                        Text(verbatim: description)
                            .font(.footnote)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                Text(cta.label)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(cta.foreground)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 30)
                    .background(cta.background, in: Capsule())
                    .lineLimit(1)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(.rect)
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(16), restingBackground: mobileTheme.panel))
        .accessibilityIdentifier("connect-apps-item-\(category.rawValue)-\(item.id)")
    }

    func deviceCapabilityRow(_ capability: ReportedDeviceCapability) -> some View {
        let title = isZh ? capability.titleZh : capability.title
        let isBusy = store.mutatingCapabilityName == capability.name
        return HStack(spacing: 12) {
            CapabilityLogo(
                reference: nil,
                origin: configuration.baseURL,
                label: "",
                symbol: capability.symbolName,
                extent: 42
            )
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .lineLimit(1)
                Text(capability.allowed ? "connect_apps_device_enabled" : "connect_apps_device_ask_when_needed")
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Button {
                Task {
                    await store.toggleDeviceCapability(
                        capability,
                        allowed: !capability.allowed,
                        configuration: configuration,
                        locale: locale
                    )
                }
            } label: {
                Group {
                    if isBusy {
                        ProgressView().controlSize(.small)
                            .frame(minWidth: 52, minHeight: 30)
                    } else {
                        Text(capability.allowed ? "connect_apps_device_enabled" : "connect_apps_device_allow")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(capability.allowed ? mobileTheme.secondary : mobileTheme.onAction)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 30)
                            .background(capability.allowed ? mobileTheme.grouped : mobileTheme.action, in: Capsule())
                    }
                }
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(store.mutatingCapabilityName != nil)
            .accessibilityIdentifier("connect-apps-device-cap-\(capability.name)")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    func installedDeviceCapabilityRow(_ capability: ReportedDeviceCapability) -> some View {
        let title = isZh ? capability.titleZh : capability.title
        let isBusy = store.mutatingCapabilityName == capability.name
        return HStack(spacing: 12) {
            Button {
                switchPage(to: .discover, category: .device)
            } label: {
                HStack(spacing: 12) {
                    CapabilityLogo(
                        reference: nil,
                        origin: configuration.baseURL,
                        label: "",
                        symbol: capability.symbolName,
                        extent: 42
                    )
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                        Text(verbatim: store.currentDevice?.name ?? UIDevice.current.name)
                            .font(.footnote)
                            .foregroundStyle(mobileTheme.secondary)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)

            Button {
                Task {
                    await store.toggleDeviceCapability(
                        capability,
                        allowed: false,
                        configuration: configuration,
                        locale: locale
                    )
                }
            } label: {
                if isBusy {
                    ProgressView().controlSize(.small)
                        .frame(minWidth: 52, minHeight: 30)
                } else {
                    Text("connect_apps_device_disable")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 30)
                        .background(mobileTheme.grouped, in: Capsule())
                }
            }
            .buttonStyle(.plain)
            .disabled(store.mutatingCapabilityName != nil)
            .accessibilityIdentifier("connect-apps-installed-device-\(capability.name)")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(mobileTheme.panel, in: .rect(cornerRadius: mobileTheme.corner(16)))
    }

    var addCustomMcpRow: some View {
        Button {
            activeDetail = ConnectAppsDetailTarget(
                id: "connections:mcp:setup",
                category: .connections,
                itemID: "mcp:setup",
                name: AppLocalization.string("connect_apps_add_custom_mcp", locale: locale),
                summary: "",
                iconUrl: nil
            )
        } label: {
            HStack(spacing: 12) {
                Image(systemName: "plus")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 42, height: 42)
                    .background(mobileTheme.accentSoft, in: .rect(cornerRadius: mobileTheme.corner(14)))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("connect_apps_add_custom_mcp")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Text("connect_apps_add_custom_mcp_subtitle")
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(.rect)
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(16), restingBackground: mobileTheme.panel))
        .accessibilityIdentifier("connect-apps-add-custom-mcp")
    }

    // MARK: - Sticky Bottom Search Bar

    var stickyBottomSearchBar: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass")
                .font(.body.weight(.medium))
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityHidden(true)
            TextField(
                AppLocalization.string(
                    page == .discover ? "connect_apps_search_placeholder" : "connect_apps_search_installed_placeholder",
                    locale: locale
                ),
                text: activeSearchBinding
            )
            .focused($searchFocused)
            .font(.subheadline)
            .foregroundStyle(mobileTheme.foreground)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.search)
            .accessibilityIdentifier(page == .discover ? "connect-apps-search-input" : "connect-apps-installed-search-input")
            if !activeSearchBinding.wrappedValue.isEmpty {
                Button {
                    activeSearchBinding.wrappedValue = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.tertiary)
                        .frame(width: 40, height: 40)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("清除搜索")
                .accessibilityIdentifier("connect-apps-search-clear")
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, activeSearchBinding.wrappedValue.isEmpty ? 14 : 4)
        .frame(height: 44)
        .background(mobileTheme.panel, in: Capsule())
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 10)
        .background(mobileTheme.canvas.ignoresSafeArea(edges: .bottom))
    }

    // MARK: - Helpers

    func sectionTitle(_ key: LocalizedStringKey) -> some View {
        Text(key)
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.secondary)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, 6)
            .padding(.leading, 4)
    }

    func emptySearchState(hasQuery: Bool, onClear: @escaping () -> Void) -> some View {
        MobileEmptyState(
            message: AppLocalization.string(hasQuery ? "capability_no_matches" : "capability_empty", locale: locale),
            systemImage: "magnifyingglass",
            actionLabel: hasQuery ? AppLocalization.string("capability_clear", locale: locale) : nil,
            onAction: hasQuery ? onClear : nil
        )
    }

    func openCapabilityDetail(_ item: CapabilityCatalogItem, category: CapabilityCategory) {
        let resolvedID = category == .connections ? item.id : (item.targetId ?? item.id)
        activeDetail = ConnectAppsDetailTarget(
            id: "\(category.rawValue):\(resolvedID)",
            category: category,
            itemID: resolvedID,
            name: item.name,
            summary: item.description ?? "",
            iconUrl: item.iconUrl
        )
    }

    func filteredItems(_ items: [CapabilityCatalogItem], query needle: String) -> [CapabilityCatalogItem] {
        guard !needle.isEmpty else { return items }
        return items.filter { item in
            item.name.localizedCaseInsensitiveContains(needle)
                || item.id.localizedCaseInsensitiveContains(needle)
                || (item.description ?? "").localizedCaseInsensitiveContains(needle)
        }
    }

    func filteredDeviceCapabilities(
        _ items: [ReportedDeviceCapability],
        query needle: String
    ) -> [ReportedDeviceCapability] {
        guard !needle.isEmpty else { return items }
        return items.filter { cap in
            cap.title.localizedCaseInsensitiveContains(needle)
                || cap.titleZh.localizedCaseInsensitiveContains(needle)
                || cap.name.localizedCaseInsensitiveContains(needle)
        }
    }

    func matchesCustomMCP(query needle: String) -> Bool {
        guard !needle.isEmpty else { return false }
        return "mcp".localizedCaseInsensitiveContains(needle)
            || "custom mcp".localizedCaseInsensitiveContains(needle)
            || AppLocalization.string("connect_apps_add_custom_mcp", locale: locale).localizedCaseInsensitiveContains(needle)
            || AppLocalization.string("connect_apps_add_custom_mcp_subtitle", locale: locale).localizedCaseInsensitiveContains(needle)
    }

    func rowCTA(
        for item: CapabilityCatalogItem,
        category: CapabilityCategory
    ) -> (label: LocalizedStringKey, foreground: Color, background: Color) {
        switch SidebarConnectSummaryStore.classify(item, category: category) {
        case .disabled:
            return ("capability_disabled", mobileTheme.secondary, mobileTheme.grouped)
        case .attention:
            return ("connect_apps_cta_attention", mobileTheme.warningForeground, mobileTheme.warningFill)
        case .ready:
            return (
                category == .connections ? "connect_apps_cta_connected" : "connect_apps_cta_installed",
                mobileTheme.secondary,
                mobileTheme.grouped
            )
        case .configured:
            return ("capability_configured", mobileTheme.secondary, mobileTheme.grouped)
        case .available:
            return (
                category == .connections ? "connect_apps_cta_connect" : "connect_apps_cta_install",
                mobileTheme.foreground,
                mobileTheme.grouped
            )
        }
    }
}
