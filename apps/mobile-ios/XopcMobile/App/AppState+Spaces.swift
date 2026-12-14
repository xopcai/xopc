import Foundation

extension AppState {
    var resolvedMobileTabLayout: ResolvedMobileTabLayout {
        SpaceScheduleResolver.resolveMobileTabLayout(
            layout: spacesLayout,
            installedExtensionIDs: Set(spaces.filter { $0.enabled && $0.installationState == "installed" }.map(\.extensionId)),
            attentionSpaceIDs: spacesAttentionIDs,
            preferFourCoreTabs: true
        )
    }

    var visibleBottomTabs: [MobileTab] {
        resolvedMobileTabLayout.visibleBottomTabs
    }

    var relocatedCoreTabs: [ReplaceableMobileTab] {
        resolvedMobileTabLayout.relocatedCoreTabs
    }

    var pinnedSpaceTabs: [MobileTab] {
        visibleBottomTabs.filter {
            if case .pinnedSpace = $0 {
                return true
            }
            return false
        }
    }

    var spaceLabels: [String: String] {
        Dictionary(spaces.map { ($0.extensionId, $0.name) }, uniquingKeysWith: { _, latest in latest })
    }

    func space(forExtensionID extensionID: String) -> SpaceSummary? {
        spaces.first { $0.extensionId == extensionID || $0.id == extensionID }
    }

    func loadCachedSpaces() {
        let scope = ComposerDraftStore.accountScope(gatewayConfiguration)
        if let data = UserDefaults.standard.data(forKey: "xopc.spaces.cache.\(scope)"),
           let decoded = try? JSONDecoder().decode([SpaceSummary].self, from: data)
        {
            spaces = decoded
        } else {
            spaces = []
        }
        if let data = UserDefaults.standard.data(forKey: "xopc.spaces.layout.\(scope)"),
           let decoded = try? JSONDecoder().decode(SpacesLayout.self, from: data)
        {
            spacesLayout = decoded
        } else {
            spacesLayout = .empty
        }
    }

    func saveCachedSpaces() {
        let scope = ComposerDraftStore.accountScope(gatewayConfiguration)
        if let encoded = try? JSONEncoder().encode(spaces) {
            UserDefaults.standard.set(encoded, forKey: "xopc.spaces.cache.\(scope)")
        }
        if let encoded = try? JSONEncoder().encode(spacesLayout) {
            UserDefaults.standard.set(encoded, forKey: "xopc.spaces.layout.\(scope)")
        }
    }

    func refreshSpaces() async {
        loadCachedSpaces()
        let config = gatewayConfiguration
        guard config.isUsableForNetwork else { return }
        let client = GatewayClient(configuration: config)
        async let fetchedSpaces = try? client.fetchSpaces()
        async let fetchedLayout = try? client.fetchSpacesLayout()
        let (nextSpaces, nextLayout) = await (fetchedSpaces, fetchedLayout)
        guard config == gatewayConfiguration else { return }
        if let nextSpaces {
            spaces = nextSpaces
        }
        if let nextLayout {
            spacesLayout = nextLayout
        }
        saveCachedSpaces()
        if !MobileTab.primaryTabs.contains(selectedTab), !visibleBottomTabs.contains(selectedTab) {
            selectedTab = .ada
        }
        prefetchPinnedSpaceBundles(using: config)
        await spaceBuildTracker.refresh(using: config)
    }

    private func prefetchPinnedSpaceBundles(using config: GatewayConfiguration) {
        let scope = ComposerDraftStore.accountScope(config)
        let pinnedExtensionIDs = Set(pinnedSpaceTabs.compactMap { tab -> String? in
            if case let .pinnedSpace(extID) = tab {
                return extID
            }
            return nil
        })
        let targets = spaces.filter {
            pinnedExtensionIDs.contains($0.extensionId) && $0.activeReleaseId != nil
        }
        guard !targets.isEmpty else { return }
        Task.detached(priority: .utility) {
            let client = GatewayClient(configuration: config)
            for space in targets {
                guard let releaseID = space.activeReleaseId else { continue }
                if await SpaceBundleCache.shared.hasBundle(
                    scope: scope,
                    extensionID: space.extensionId,
                    releaseID: releaseID
                ) {
                    continue
                }
                if let manifest = try? await client.fetchSpaceBundle(appID: space.id, releaseID: releaseID) {
                    try? await SpaceBundleCache.shared.store(bundle: manifest, scope: scope)
                }
            }
        }
    }

    func applySpacesLayout(_ nextLayout: SpacesLayout) async throws {
        let previousLayout = spacesLayout
        let config = gatewayConfiguration
        spacesLayout = nextLayout
        saveCachedSpaces()
        if case .pinnedSpace = selectedTab, !visibleBottomTabs.contains(selectedTab) {
            selectedTab = .ada
        }
        do {
            let synced = try await GatewayClient(configuration: config).patchSpacesLayout(
                BottomTabLayoutEditor.patch(for: nextLayout)
            )
            guard config == gatewayConfiguration else { return }
            spacesLayout = synced
            saveCachedSpaces()
            if case .pinnedSpace = selectedTab, !visibleBottomTabs.contains(selectedTab) {
                selectedTab = .ada
            }
        } catch {
            if config == gatewayConfiguration {
                spacesLayout = previousLayout
                saveCachedSpaces()
            }
            throw error
        }
    }
}
