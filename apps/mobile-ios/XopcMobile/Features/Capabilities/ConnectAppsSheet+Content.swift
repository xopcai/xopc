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
        case .store:
            return store.connectionsFailed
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
                case .device:
                    deviceTabContent
                case .all, .store:
                    allTabContent
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .id(selectedCategory)
        .accessibilityIdentifier("connect-apps-discover-list")
    }

    var categoryItems: [CapabilityCatalogItem] {
        store.visibleConnections.filter { item in
            if case let .store(id) = selectedCategory {
                return item.storeCategory == id
            }
            return true
        }
    }

    @ViewBuilder
    var allTabContent: some View {
        let matchedConnections = filteredItems(categoryItems, query: trimmedDiscoverQuery)
        let matchedDeviceCaps = trimmedDiscoverQuery.isEmpty || selectedCategory != .all
            ? []
            : filteredDeviceCapabilities(store.deviceCapabilities, query: trimmedDiscoverQuery)
        let mine = matchedConnections.filter { $0.group != "available" }.sorted {
            $0.id == recentAppID && $1.id != recentAppID
        }
        let available = matchedConnections.filter { $0.group == "available" }
        if !mine.isEmpty {
            HStack {
                sectionTitle("connect_apps_mine")
                Spacer()
                if mine.count > 4 {
                    Button("connect_apps_view_all") { switchPage(to: .installed, scoped: true) }
                        .font(.caption)
                        .foregroundStyle(mobileTheme.action)
                }
            }
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(alignment: .top, spacing: 8) {
                    ForEach(mine) { item in
                        appTile(item)
                    }
                }
            }
            .id(recentAppID)
        }
        if !available.isEmpty {
            sectionTitle("connect_apps_add_apps")
            ForEach(available) { item in
                capabilityRow(item)
            }
        }
        if !matchedDeviceCaps.isEmpty {
            sectionTitle("connect_apps_tab_device")
            ForEach(matchedDeviceCaps) { cap in
                deviceCapabilityRow(cap)
            }
        }
        if matchedConnections.isEmpty, matchedDeviceCaps.isEmpty, !store.isLoading, !store.loadError, !showsPartialFailureForDiscoverTab {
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
        if matchedCaps.isEmpty, !store.isLoading, !store.devicesFailed {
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
                } else if scopedList ? store.connectionsFailed : store.hasPartialLoadFailure {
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

                let apps = scopedList ? categoryItems : store.visibleConnections
                let connectors = filteredItems(apps.filter { $0.group != "available" }, query: trimmedInstalledQuery)
                let deviceCaps = scopedList ? [] : filteredDeviceCapabilities(store.enabledDeviceCapabilities, query: trimmedInstalledQuery)

                if !connectors.isEmpty {
                    ForEach(connectors) { item in
                        capabilityRow(item)
                    }
                }
                if !deviceCaps.isEmpty {
                    sectionTitle("connect_apps_section_device_enabled")
                    ForEach(deviceCaps) { cap in
                        installedDeviceCapabilityRow(cap)
                    }
                }
                if connectors.isEmpty, deviceCaps.isEmpty, !(store.isLoading && !store.hasLoadedOnce), !store.loadError, !store.connectionsFailed, scopedList || !store.devicesFailed {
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
