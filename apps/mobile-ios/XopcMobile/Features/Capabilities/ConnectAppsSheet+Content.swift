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

    var matchedDiscoverConnections: [CapabilityCatalogItem] {
        filteredItems(store.visibleConnections, query: trimmedDiscoverQuery)
    }

    var discoverMineItems: [CapabilityCatalogItem] {
        matchedDiscoverConnections.filter { $0.group != "available" }.sorted {
            $0.id == recentAppID && $1.id != recentAppID
        }
    }

    var discoverAvailableCategorySections: [CapabilityCategorySection] {
        let available = matchedDiscoverConnections.filter { $0.group == "available" }
        guard !available.isEmpty else { return [] }
        let grouped = CapabilityElevatorLogic.connectionSections(
            items: available,
            includeInstalledSection: false,
            installedTitle: "",
            fallbackCategoryTitle: isZh ? "其他" : "Other"
        )
        if !grouped.isEmpty {
            return grouped
        }
        return [
            CapabilityCategorySection(
                id: CapabilityElevatorLogic.availableSectionID,
                title: AppLocalization.string("connect_apps_add_apps", locale: locale),
                items: available
            )
        ]
    }

    var matchedDiscoverDeviceCapabilities: [ReportedDeviceCapability] {
        filteredDeviceCapabilities(store.deviceCapabilities, query: trimmedDiscoverQuery)
    }

    var showsDiscoverDeviceSection: Bool {
        if !matchedDiscoverDeviceCapabilities.isEmpty {
            return true
        }
        return trimmedDiscoverQuery.isEmpty && !store.devicesFailed && store.hasLoadedOnce
    }

    var discoverElevatorTabs: [ElevatorTab] {
        guard store.hasLoadedOnce else { return [] }
        var tabs: [ElevatorTab] = []
        if !discoverMineItems.isEmpty {
            tabs.append(
                ElevatorTab(
                    id: CapabilityElevatorLogic.installedSectionID,
                    title: AppLocalization.string("connect_apps_mine", locale: locale),
                    accessibilityID: "connect-apps-tab-mine"
                )
            )
        }
        for section in discoverAvailableCategorySections {
            let tabID = section.id == CapabilityElevatorLogic.availableSectionID
                ? "connect-apps-tab-all"
                : "connect-apps-tab-store-\(section.id)"
            tabs.append(
                ElevatorTab(
                    id: section.id,
                    title: section.title,
                    accessibilityID: tabID
                )
            )
        }
        if showsDiscoverDeviceSection {
            tabs.append(
                ElevatorTab(
                    id: CapabilityElevatorLogic.deviceSectionID,
                    title: AppLocalization.string("connect_apps_tab_device", locale: locale),
                    accessibilityID: "connect-apps-tab-device",
                    showIndicatorDot: store.hasEnabledDeviceCapability
                )
            )
        }
        return tabs
    }

    var showsPartialFailureForDiscoverTab: Bool {
        guard !store.loadError else { return false }
        return store.hasPartialLoadFailure
    }

    func discoverScrollContent(scroll: ScrollViewProxy) -> some View {
        let sectionIDs = discoverElevatorTabs.map(\.id)
        return GeometryReader { viewport in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    Color.clear.frame(height: 0).id("connect-apps-top").accessibilityHidden(true)
                    discoverStatusBanners
                    discoverElevatorSections
                }
                .elevatorContentBounds(space: "connect-apps-elevator")
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 16)
            }
            .coordinateSpace(name: "connect-apps-elevator")
            .onElevatorUserScrollStart { clearDiscoverElevatorLock() }
            .onPreferenceChange(ElevatorSectionFramesKey.self) { frames in
                handleDiscoverScrollFrames(frames, sectionIDs: sectionIDs, viewportHeight: viewport.size.height)
            }
            .onAppear { applyPendingDiscoverScroll(sectionIDs: sectionIDs, using: scroll) }
            .onChange(of: pendingScrollSectionID) { _, _ in
                applyPendingDiscoverScroll(sectionIDs: sectionIDs, using: scroll)
            }
            .onChange(of: query) { _, _ in
                clearDiscoverElevatorLock()
                activeElevatorSectionID = sectionIDs.first
                scroll.scrollTo("connect-apps-top", anchor: .top)
            }
            .onChange(of: sectionIDs) { _, ids in
                if applyPendingDiscoverScroll(sectionIDs: ids, using: scroll) {
                    return
                }
                if let current = activeElevatorSectionID, ids.contains(current) {
                    return
                }
                activeElevatorSectionID = ids.first
            }
            .scrollDismissesKeyboard(.interactively)
            .accessibilityIdentifier("connect-apps-discover-list")
        }
    }

    @ViewBuilder
    private var discoverStatusBanners: some View {
        if store.isLoading, !store.hasLoadedOnce {
            MobileListSkeleton(rows: 5)
        }
        if store.loadError {
            MobileInlineBanner(
                message: AppLocalization.string("capability_load_failed", locale: locale),
                tone: .danger,
                actionLabel: AppLocalization.string("capability_retry", locale: locale),
                onAction: { Task { await store.refresh(using: configuration, locale: locale) } }
            )
        } else if showsPartialFailureForDiscoverTab {
            MobileInlineBanner(
                message: AppLocalization.string("connect_apps_partial_load_failed", locale: locale),
                tone: .warning,
                actionLabel: AppLocalization.string("capability_retry", locale: locale),
                onAction: { Task { await store.refresh(using: configuration, locale: locale) } }
            )
        }
        deviceErrorBanner
    }

    private func handleDiscoverScrollFrames(
        _ frames: [String: ElevatorSectionFrame],
        sectionIDs: [String],
        viewportHeight: CGFloat
    ) {
        guard !sectionIDs.isEmpty, elevatorJumpTarget == nil else { return }
        if let resolved = CapabilityElevatorLogic.resolveActiveSection(
            orderedIDs: sectionIDs,
            frames: frames,
            viewportHeight: viewportHeight
        ), resolved != activeElevatorSectionID {
            activeElevatorSectionID = resolved
        }
    }

    @discardableResult
    private func applyPendingDiscoverScroll(sectionIDs: [String], using scroll: ScrollViewProxy) -> Bool {
        guard let target = pendingScrollSectionID else { return false }
        if target == "connect-apps-top" {
            pendingScrollSectionID = nil
            clearDiscoverElevatorLock()
            activeElevatorSectionID = sectionIDs.first
            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                scroll.scrollTo("connect-apps-top", anchor: .top)
            }
            return true
        }
        guard sectionIDs.contains(target) else { return false }
        pendingScrollSectionID = nil
        jumpDiscoverSection(target, using: scroll)
        return true
    }

    var categoryItems: [CapabilityCatalogItem] {
        store.visibleConnections
    }

    @ViewBuilder
    private var discoverElevatorSections: some View {
        let mine = discoverMineItems
        let categorySections = discoverAvailableCategorySections
        let matchedDeviceCaps = matchedDiscoverDeviceCapabilities
        let showDeviceSection = showsDiscoverDeviceSection
        if !mine.isEmpty {
            discoverMineSection(mine)
        }
        ForEach(categorySections) { section in
            discoverCategorySection(section)
        }
        if showDeviceSection {
            VStack(alignment: .leading, spacing: 10) {
                sectionTitle("connect_apps_tab_device")
                deviceSectionContent(matchedCaps: matchedDeviceCaps)
            }
            .id("connect-apps-section-\(CapabilityElevatorLogic.deviceSectionID)")
            .elevatorSectionBounds(id: CapabilityElevatorLogic.deviceSectionID, space: "connect-apps-elevator")
        }
        if mine.isEmpty, categorySections.isEmpty, !showDeviceSection, !store.isLoading, !store.loadError, !showsPartialFailureForDiscoverTab {
            emptySearchState(hasQuery: !trimmedDiscoverQuery.isEmpty) { query = "" }
        }
    }

    private func discoverMineSection(_ mine: [CapabilityCatalogItem]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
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
        .id("connect-apps-section-\(CapabilityElevatorLogic.installedSectionID)")
        .elevatorSectionBounds(id: CapabilityElevatorLogic.installedSectionID, space: "connect-apps-elevator")
    }

    private func discoverCategorySection(_ section: CapabilityCategorySection) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: section.title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
                .accessibilityAddTraits(.isHeader)
                .padding(.top, 6)
                .padding(.leading, 4)
            ForEach(section.items) { item in
                capabilityRow(item)
            }
        }
        .id("connect-apps-section-\(section.id)")
        .elevatorSectionBounds(id: section.id, space: "connect-apps-elevator")
    }

    @ViewBuilder
    func deviceSectionContent(matchedCaps: [ReportedDeviceCapability]) -> some View {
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
