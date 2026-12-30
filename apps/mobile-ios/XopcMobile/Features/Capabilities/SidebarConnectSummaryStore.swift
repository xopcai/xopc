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
        guard ensureScopeMatches(scope), configuration.isUsableForNetwork else { return }

        let requestID = beginRefresh()
        defer {
            if activeRequestID == requestID, currentScope == scope {
                isLoading = false
            }
        }

        let client = GatewayClient(configuration: configuration)
        let localeID = locale.identifier

        async let connectionsResult = fetchCatalog(client: client, category: "connections", localeID: localeID)
        async let pluginsResult = fetchCatalog(client: client, category: "plugins", localeID: localeID)
        async let devicesResult = fetchDevices(client: client)

        let (loadedConnections, loadedPlugins, loadedDevices) = await (connectionsResult, pluginsResult, devicesResult)
        guard !Task.isCancelled, activeRequestID == requestID, currentScope == scope else { return }

        applyRefreshResults(
            connections: loadedConnections,
            plugins: loadedPlugins,
            devices: loadedDevices
        )
    }

    func toggleDeviceCapability(
        _ capability: ReportedDeviceCapability,
        allowed: Bool,
        configuration: GatewayConfiguration,
        locale: Locale
    ) async {
        let configScope = ComposerDraftStore.accountScope(configuration)
        guard ensureScopeMatches(configScope), mutatingCapabilityName == nil else { return }
        let startScope = currentScope
        mutatingCapabilityName = capability.name
        clearDeviceError()
        defer {
            if currentScope == startScope, mutatingCapabilityName == capability.name {
                mutatingCapabilityName = nil
            }
        }

        do {
            try await performDeviceCapabilityToggle(
                capability,
                allowed: allowed,
                configuration: configuration,
                startScope: startScope
            )
        } catch is CancellationError {
            return
        } catch {
            handleDeviceCapabilityToggleError(error, startScope: startScope, locale: locale)
        }
    }

    private func ensureScopeMatches(_ scope: String) -> Bool {
        if currentScope.isEmpty {
            configure(scope: scope)
        }
        return currentScope == scope
    }

    private func beginRefresh() -> UUID {
        let requestID = UUID()
        activeRequestID = requestID
        isLoading = true
        loadError = false
        connectionsFailed = false
        pluginsFailed = false
        devicesFailed = false
        clearDeviceError()
        return requestID
    }

    private func applyRefreshResults(
        connections loadedConnections: [CapabilityCatalogItem]?,
        plugins loadedPlugins: [CapabilityCatalogItem]?,
        devices loadedDevices: DeviceConnectionCatalog?
    ) {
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

    private func performDeviceCapabilityToggle(
        _ capability: ReportedDeviceCapability,
        allowed: Bool,
        configuration: GatewayConfiguration,
        startScope: String
    ) async throws {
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
    }

    private func handleDeviceCapabilityToggleError(_ error: Error, startScope: String, locale: Locale) {
        guard currentScope == startScope else { return }
        let denied = Self.isPermissionDeniedError(error)
        deviceErrorPermissionDenied = denied
        deviceErrorMessage = AppLocalization.string(
            denied ? "connect_apps_device_permission_denied" : "connect_apps_device_toggle_failed",
            locale: locale
        )
    }
}

extension SidebarConnectSummaryStore {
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
