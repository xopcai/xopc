import Foundation
import Observation
#if canImport(UIKit)
    import UIKit
#endif

@MainActor
@Observable
final class AppState {
    var selectedTab: MobileTab = .conversations
    var tabPaths: [MobileTab: [HomeDestination]] = [:]
    let ordinaryRootRoute = SessionChatRoute()
    var sessionConversations: [UUID: ConversationSelection] = [:]
    var assistantConversation: ConversationSelection?
    var tabRetapRevision: [MobileTab: Int] = [:]
    var sessionPromotionRevision = 0
    var spaces: [SpaceSummary] = []
    var spacesLayout: SpacesLayout = .empty
    var spacesAttentionIDs: Set<String> = []
    let spaceBuildTracker = SpaceBuildTracker()

    var externalIntake: ExternalIntakeBatch?
    private(set) var externalIntakeRevision = 0
    private(set) var listCacheRevision = 0
    var externalIntakeError: String?

    func openExternalIntake(_ batch: ExternalIntakeBatch, conversation: ConversationSelection) {
        guard batch.target?.scope == ComposerDraftStore.accountScope(gatewayConfiguration) else {
            externalIntakeRevision += 1
            return
        }
        externalIntakeError = nil
        if let assistantID = assistantConversation?.id, conversation.id == assistantID {
            openAssistant()
        } else {
            openOrdinaryConversation(conversation)
        }
        externalIntake = batch
    }

    func externalIntakeFinished(_ id: UUID, error: String?) {
        guard externalIntake?.id == id else { return }
        externalIntake = nil
        externalIntakeError = error
        externalIntakeRevision += 1
    }

    private(set) var gatewayConfiguration: GatewayConfiguration {
        didSet { handleGatewayScopeChangeIfNeeded() }
    }

    private var selectionScope = ""
    private(set) var connectionStorageError: String?
    private(set) var gatewayProfiles: [GatewayProfile]
    private(set) var activeGatewayProfileID: String?
    private let configurationStore: GatewayConfigurationStore
    let newSessionPreferences: NewSessionPreferencesStore
    private var gatewayRefreshTask: Task<Void, Never>?
    private var routeEvaluationTask: Task<Void, Never>?
    private var lastNetworkEnvironment: NetworkEnvironment = .other
    private var gatewayTokenExpiry: Date?
    private var gatewayTokenExpiries: [String: Date] = [:]
    private var resolvedGatewayConfigurations: [String: GatewayConfiguration] = [:]
    private nonisolated(unsafe) var lifecycleObservers: [NSObjectProtocol] = []

    init(configurationStore: GatewayConfigurationStore = GatewayConfigurationStore(), newSessionPreferences: NewSessionPreferencesStore = .shared) {
        self.configurationStore = configurationStore
        self.newSessionPreferences = newSessionPreferences
        #if DEBUG
            let e2eConfiguration = Self.bootstrapGatewayForE2EIfNeeded(store: configurationStore)
        #endif
        gatewayProfiles = configurationStore.loadProfiles()
        activeGatewayProfileID = configurationStore.activeProfileID()
        #if DEBUG
            gatewayConfiguration = e2eConfiguration ?? configurationStore.load()
        #else
            gatewayConfiguration = configurationStore.load()
        #endif
        selectionScope = ComposerDraftStore.accountScope(gatewayConfiguration)
        sessionConversations[ordinaryRootRoute.slotID] = makeInitialRootDraft()
        registerLifecycleObservers()
        registerRouteSelectionHandlers()
    }

    deinit {
        lifecycleObservers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    func pairGateway(link: String, onCode: @escaping @MainActor (String) -> Void) async throws {
        let connection = try await GatewayPairingService.shared.pair(link: link, onCode: onCode)
        try Task.checkCancellation()
        let configuration = GatewayConfiguration(baseURL: connection.storedOrigin, token: connection.accessToken)
        if gatewayProfiles.contains(where: {
            $0.baseURL == connection.storedOrigin
                && GatewayPairingService.shared.gatewayID(profileID: $0.id) != nil
                && GatewayPairingService.shared.gatewayID(profileID: $0.id) != connection.gatewayID
        }) {
            throw GatewayPairingError.identityMismatch
        }
        let previousProfile = gatewayProfiles.first {
            let pairedGatewayID = GatewayPairingService.shared.gatewayID(profileID: $0.id)
            return pairedGatewayID == connection.gatewayID
                || (pairedGatewayID == nil && $0.baseURL == connection.storedOrigin)
        }
        let profile: GatewayProfile = if let previousProfile {
            try configurationStore.updateProfile(
                id: previousProfile.id, name: previousProfile.name, configuration: configuration
            )
        } else {
            try configurationStore.saveProfile(name: connection.name, configuration: configuration)
        }
        do {
            try GatewayPairingService.shared.save(connection, profileID: profile.id)
            if let previousProfile {
                let scope = ComposerDraftStore.accountScope(identity: previousProfile.id)
                MobileListCache.shared.remove(scope: scope)
                await RecentConversationsStore.shared.remove(scope: scope)
                await ConversationHistoryCacheStore.shared.remove(scope: scope)
                listCacheRevision += 1
            }
            _ = try configurationStore.activateProfile(id: profile.id)
            let resolved = connection.configuration(profileID: profile.id)
            resolvedGatewayConfigurations[profile.id] = resolved
            gatewayConfiguration = resolved
            gatewayProfiles = configurationStore.loadProfiles()
            activeGatewayProfileID = profile.id
            connectionStorageError = nil
            clearAllStacksForGatewaySwitch()
            GatewayPairingService.shared.clearJournal()
            gatewayTokenExpiries[profile.id] = connection.accessTokenExpiresAt
            scheduleGatewayRefresh(expiry: connection.accessTokenExpiresAt)
        } catch {
            if previousProfile == nil {
                try? configurationStore.removeProfile(id: profile.id)
            }
            throw error
        }
    }

    func refreshGatewayProfile(id: String) async throws -> GatewayConfiguration {
        try await refreshGatewayProfile(id: id, requiredOrigin: nil)
    }

    func gatewayRoutes(id: String) -> [GatewayConnectionRoute] {
        GatewayPairingService.shared.routes(profileID: id)
    }

    func selectGatewayRoute(id: String, origin: URL) async throws {
        guard id == activeGatewayProfileID else { throw GatewayConfigurationStoreError.profileNotFound }
        _ = try await refreshGatewayProfile(id: id, requiredOrigin: origin, pinManualSelection: true)
    }

    private func refreshGatewayProfile(
        id: String,
        requiredOrigin: URL?,
        pinManualSelection: Bool = false
    ) async throws -> GatewayConfiguration {
        guard let connection = try await GatewayPairingService.shared.refresh(
            profileID: id,
            requiredOrigin: requiredOrigin,
            networkEnvironment: lastNetworkEnvironment,
            pinManualSelection: pinManualSelection
        ) else {
            if requiredOrigin != nil {
                throw GatewayPairingError.missingCredentials
            }
            guard let configuration = configurationStore.configuration(profileID: id) else {
                throw GatewayConfigurationStoreError.profileNotFound
            }
            return configuration
        }
        return try applyPairedConnection(connection, profileID: id, clearError: requiredOrigin != nil)
    }

    private func applyPairedConnection(
        _ connection: GatewayPairedConnection,
        profileID id: String,
        clearError: Bool
    ) throws -> GatewayConfiguration {
        _ = try configurationStore.updateProfile(
            id: id, name: gatewayProfiles.first(where: { $0.id == id })?.name ?? connection.name,
            configuration: GatewayConfiguration(baseURL: connection.storedOrigin, token: connection.accessToken)
        )
        let resolved = connection.configuration(profileID: id)
        resolvedGatewayConfigurations[id] = resolved
        gatewayProfiles = configurationStore.loadProfiles()
        gatewayTokenExpiries[id] = connection.accessTokenExpiresAt
        if id == activeGatewayProfileID {
            gatewayConfiguration = resolved
            if clearError {
                connectionStorageError = nil
            }
            scheduleGatewayRefresh(expiry: connection.accessTokenExpiresAt)
        }
        return resolved
    }

    private func refreshActiveGateway() async {
        guard let activeGatewayProfileID else { return }
        do {
            _ = try await refreshGatewayProfile(id: activeGatewayProfileID)
            connectionStorageError = nil
        } catch {
            connectionStorageError = error.localizedDescription
        }
    }

    private func scheduleGatewayRefresh(expiry: Date) {
        gatewayTokenExpiry = expiry
        gatewayRefreshTask?.cancel()
        gatewayRefreshTask = Task {
            let seconds = max(1, expiry.timeIntervalSinceNow - 60)
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            await refreshActiveGateway()
        }
    }

    func activateGatewayProfile(id: String) -> Bool {
        guard id != activeGatewayProfileID else { return false }
        do {
            let stored = try configurationStore.activateProfile(id: id)
            gatewayConfiguration = reusableResolvedConfiguration(for: id) ?? stored
            activeGatewayProfileID = id
            connectionStorageError = nil
            clearAllStacksForGatewaySwitch()
            if let expiry = gatewayTokenExpiries[id], gatewayConfiguration.isUsableForNetwork {
                scheduleGatewayRefresh(expiry: expiry)
            } else {
                Task { await refreshActiveGateway() }
            }
            return true
        } catch {
            connectionStorageError = error.localizedDescription
            return false
        }
    }

    func removeGatewayProfile(id: String) {
        let wasActive = activeGatewayProfileID == id
        do {
            if wasActive {
                gatewayRefreshTask?.cancel()
                gatewayTokenExpiry = nil
            }
            let scope = ComposerDraftStore.accountScope(identity: id)
            try configurationStore.removeProfile(id: id)
            MobileListCache.shared.remove(scope: scope)
            ChatModelOptionsCache.shared.remove(scope: scope)
            Task {
                await RecentConversationsStore.shared.remove(scope: scope)
                await ConversationHistoryCacheStore.shared.remove(scope: scope)
            }
            GatewayPairingService.shared.remove(profileID: id)
            gatewayTokenExpiries.removeValue(forKey: id)
            resolvedGatewayConfigurations.removeValue(forKey: id)
            gatewayProfiles = configurationStore.loadProfiles()
            activeGatewayProfileID = configurationStore.activeProfileID()
            gatewayConfiguration = activeGatewayProfileID.flatMap(reusableResolvedConfiguration(for:)) ?? configurationStore.load()
            if wasActive {
                clearAllStacksForGatewaySwitch()
            }
            connectionStorageError = nil
            Task { await refreshActiveGateway() }
        } catch {
            gatewayProfiles = configurationStore.loadProfiles()
            activeGatewayProfileID = configurationStore.activeProfileID()
            gatewayConfiguration = activeGatewayProfileID.flatMap(reusableResolvedConfiguration(for:)) ?? configurationStore.load()
            if !gatewayProfiles.contains(where: { $0.id == id }) {
                GatewayPairingService.shared.remove(profileID: id)
                gatewayTokenExpiries.removeValue(forKey: id)
                resolvedGatewayConfigurations.removeValue(forKey: id)
            }
            if wasActive {
                clearAllStacksForGatewaySwitch()
            }
            connectionStorageError = error.localizedDescription
        }
    }

    func renameGatewayProfile(id: String, name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        do {
            try configurationStore.renameProfile(id: id, name: trimmed)
            gatewayProfiles = configurationStore.loadProfiles()
            connectionStorageError = nil
        } catch { connectionStorageError = error.localizedDescription }
    }
}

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
        Dictionary(uniqueKeysWithValues: spaces.map { ($0.extensionId, $0.name) })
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

extension AppState {
    func startCapabilityChat(agentId: String, prompt: String, agentSetupLanguage: String?) {
        let draft = makeDraft(agentId: agentId, agentSetupLanguage: agentSetupLanguage)
        do {
            try ComposerDraftStore().save(
                SavedComposerDraft(text: prompt),
                scope: ComposerDraftStore.scope(gatewayConfiguration, conversationID: draft.id)
            )
            openOrdinaryConversation(draft)
        } catch {
            connectionStorageError = error.localizedDescription
        }
    }

    func handleSceneDidEnterBackground() async {
        await GatewayPairingService.shared.handleSceneDidEnterBackground()
    }

    func handleSceneWillEnterForeground() async {
        await GatewayPairingService.shared.handleSceneWillEnterForeground()
    }

    func refreshGatewayOnForeground() async {
        await GatewayPairingService.shared.handleSceneWillEnterForeground()
        guard let activeGatewayProfileID else { return }
        if gatewayConfiguration.isUsableForNetwork,
           let gatewayTokenExpiry, gatewayTokenExpiry > Date().addingTimeInterval(120)
        {
            do {
                _ = try await GatewayClient(configuration: gatewayConfiguration).fetchAgents()
                await evaluateBestRouteForActiveProfile(
                    profileID: activeGatewayProfileID,
                    environment: lastNetworkEnvironment,
                    forceFailover: false
                )
                return
            } catch is CancellationError {
                return
            } catch {}
        }
        await refreshActiveGateway()
    }
}

private extension AppState {
    #if DEBUG
        static func bootstrapGatewayForE2EIfNeeded(store: GatewayConfigurationStore) -> GatewayConfiguration? {
            let environment = ProcessInfo.processInfo.environment
            guard let token = environment["XOPC_E2E_GATEWAY_TOKEN"]?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !token.isEmpty
            else { return nil }
            let baseURL = environment["XOPC_E2E_GATEWAY_URL"].flatMap(URL.init(string:)) ?? URL(string: "http://127.0.0.1:18790")!
            let configuration = GatewayConfiguration(baseURL: baseURL, token: token)
            try? store.save(configuration)
            return configuration
        }
    #endif

    func registerRouteSelectionHandlers() {
        Task { [weak self] in
            await DeviceEndpointPool.shared.setRouteHandlers(
                onNetworkEnvironmentChanged: { [weak self] profileID, environment in
                    await MainActor.run {
                        self?.scheduleRouteEvaluation(profileID: profileID, environment: environment, forceFailover: false)
                    }
                },
                onRouteFailure: { [weak self] profileID, environment in
                    await MainActor.run {
                        self?.scheduleRouteEvaluation(profileID: profileID, environment: environment, forceFailover: true)
                    }
                }
            )
        }
    }

    private func scheduleRouteEvaluation(
        profileID: String,
        environment: NetworkEnvironment,
        forceFailover: Bool
    ) {
        lastNetworkEnvironment = environment
        guard profileID == activeGatewayProfileID else { return }
        routeEvaluationTask?.cancel()
        routeEvaluationTask = Task { [weak self] in
            if !forceFailover {
                try? await Task.sleep(for: .milliseconds(700))
                guard !Task.isCancelled else { return }
            }
            await self?.evaluateBestRouteForActiveProfile(
                profileID: profileID,
                environment: environment,
                forceFailover: forceFailover
            )
        }
    }

    private func evaluateBestRouteForActiveProfile(
        profileID: String,
        environment: NetworkEnvironment,
        forceFailover: Bool
    ) async {
        guard profileID == activeGatewayProfileID else { return }
        guard let next = await GatewayPairingService.shared.evaluateBestRoute(
            profileID: profileID,
            networkEnvironment: environment,
            forceFailover: forceFailover
        ) else { return }
        guard profileID == activeGatewayProfileID,
              next.baseURL != gatewayConfiguration.baseURL
        else { return }
        _ = try? applyPairedConnection(next, profileID: profileID, clearError: true)
    }

    func registerLifecycleObservers() {
        #if canImport(UIKit)
            let center = NotificationCenter.default
            lifecycleObservers = [
                center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
                    Task { await GatewayPairingService.shared.handleSceneDidEnterBackground() }
                },
                center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
                    Task { await GatewayPairingService.shared.handleSceneWillEnterForeground() }
                }
            ]
        #endif
    }

    func reusableResolvedConfiguration(for profileID: String) -> GatewayConfiguration? {
        guard let candidate = resolvedGatewayConfigurations[profileID],
              candidate.isUsableForNetwork
        else { return nil }
        if candidate.baseURL.scheme?.lowercased() == "https" {
            return candidate
        }
        return XopcLinkLoopback.guardToken(for: candidate.baseURL) != nil ? candidate : nil
    }

    func handleGatewayScopeChangeIfNeeded() {
        let scope = ComposerDraftStore.accountScope(gatewayConfiguration)
        guard scope != selectionScope else { return }
        selectionScope = scope
        clearAllStacksForGatewaySwitch()
    }
}
