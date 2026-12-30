import SwiftUI
import UIKit

extension ConnectAppsSheet {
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

    var showsPartialFailureForDiscoverTab: Bool {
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
}
