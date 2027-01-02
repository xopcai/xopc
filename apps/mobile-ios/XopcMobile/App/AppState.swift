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
    var pendingExternalPairingLink: String?
    var assistantDraftHandoff: AssistantDraftHandoff?

    var gatewayConfiguration: GatewayConfiguration {
        didSet { handleGatewayScopeChangeIfNeeded() }
    }

    private var selectionScope = ""
    var connectionStorageError: String?
    var gatewayProfiles: [GatewayProfile]
    var activeGatewayProfileID: String?
    let configurationStore: GatewayConfigurationStore
    let newSessionPreferences: NewSessionPreferencesStore
    var gatewayRefreshTask: Task<Void, Never>?
    var cloudRefreshTasks: [String: Task<GatewayConfiguration, Error>] = [:]
    private var routeEvaluationTask: Task<Void, Never>?
    private var p2pPromotionTask: Task<Void, Never>?
    private var p2pPromotionAttempt = 0
    private var isAppForeground = true
    private var lastNetworkEnvironment: NetworkEnvironment = .other
    var gatewayTokenExpiry: Date?
    var gatewayTokenExpiries: [String: Date] = [:]
    var resolvedGatewayConfigurations: [String: GatewayConfiguration] = [:]
    private nonisolated(unsafe) var lifecycleObservers: [NSObjectProtocol] = []

    init(
        configurationStore: GatewayConfigurationStore = GatewayConfigurationStore(),
        newSessionPreferences: NewSessionPreferencesStore = .shared,
        launchEnvironment: [String: String] = ProcessInfo.processInfo.environment
    ) {
        self.configurationStore = configurationStore
        self.newSessionPreferences = newSessionPreferences
        #if DEBUG
            let e2eConfiguration = Self.bootstrapGatewayForE2EIfNeeded(store: configurationStore, environment: launchEnvironment)
        #endif
        gatewayProfiles = configurationStore.loadProfiles()
        activeGatewayProfileID = configurationStore.activeProfileID()
        #if DEBUG
            gatewayConfiguration = e2eConfiguration ?? configurationStore.load()
        #else
            gatewayConfiguration = configurationStore.load()
        #endif
        selectionScope = ComposerDraftStore.accountScope(gatewayConfiguration)
        sessionConversations[ordinaryRootRoute.slotID] = makeInitialRootConversation()
        selectedTab = initialStartupTab()
        registerLifecycleObservers()
        registerRouteSelectionHandlers()
        registerCloudTokenRefreshHandler()
        if let profileID = activeGatewayProfileID, !gatewayConfiguration.isCloud {
            Task { [weak self] in
                await self?.prewarmAndBootstrapP2pIfNeeded(profileID: profileID)
            }
        }
    }

    deinit {
        lifecycleObservers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    func pairGateway(link: String, onCode: @escaping @MainActor (String) -> Void) async throws {
        let connection = try await GatewayPairingService.shared.pair(link: link, onCode: onCode)
        try Task.checkCancellation()
        let configuration = GatewayConfiguration(baseURL: connection.storedOrigin, token: connection.accessToken)
        let previousProfile = try matchingLocalProfileForPairing(connection)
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
            CloudRuntimeStatus.shared.clearTransientSessionState()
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
        if let profile = gatewayProfiles.first(where: { $0.id == id }), profile.isCloud {
            return try await refreshCloudProfile(id: id, force: false)
        }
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
            if !resolved.isCloud {
                if GatewayPairingService.shared.isOnP2pRoute(profileID: id) {
                    p2pPromotionAttempt = 0
                    p2pPromotionTask?.cancel()
                    p2pPromotionTask = nil
                } else {
                    schedulePeriodicP2pPromotionIfNeeded(profileID: id)
                }
            }
        }
        return resolved
    }

    func activateGatewayProfile(id: String) -> Bool {
        guard id != activeGatewayProfileID else { return false }
        do {
            let stored = try configurationStore.activateProfile(id: id)
            gatewayConfiguration = reusableResolvedConfiguration(for: id) ?? stored
            activeGatewayProfileID = id
            connectionStorageError = nil
            if gatewayConfiguration.isCloud {
                CloudRuntimeStatus.shared.dismissInsufficientCredits()
            } else {
                CloudRuntimeStatus.shared.clearTransientSessionState()
            }
            clearAllStacksForGatewaySwitch()
            scheduleRefreshAfterActivation(id: id)
            if !gatewayConfiguration.isCloud {
                p2pPromotionAttempt = 0
                Task { [weak self] in
                    await self?.prewarmAndBootstrapP2pIfNeeded(profileID: id)
                }
            }
            return true
        } catch {
            connectionStorageError = error.localizedDescription
            return false
        }
    }
}

extension AppState {
    func notifyCacheCleared(_ result: MobileCacheClearResult) {
        if result.clearedCategories.contains(.chatAndMetadata) {
            listCacheRevision += 1
        }
    }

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

    func startCapabilityChat(agentId _: String, prompt: String, agentSetupLanguage: String?) {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let seeded: String = if agentSetupLanguage != nil, !trimmed.hasPrefix("/skill:") {
            trimmed.isEmpty ? "/skill:design-agent " : "/skill:design-agent \(trimmed)"
        } else {
            trimmed
        }
        rememberLastChatTab(.ada)
        handoffAssistantDraft(seeded)
    }

    func handleSceneDidEnterBackground() async {
        await GatewayPairingService.shared.handleSceneDidEnterBackground()
    }

    func handleSceneWillEnterForeground() async {
        await GatewayPairingService.shared.handleSceneWillEnterForeground()
    }

    func refreshGatewayOnForeground() async {
        isAppForeground = true
        await GatewayPairingService.shared.handleSceneWillEnterForeground()
        guard let activeGatewayProfileID else { return }
        if gatewayConfiguration.isCloud {
            await refreshCloudOnForeground(profileID: activeGatewayProfileID)
            return
        }
        Task { [weak self] in
            await self?.prewarmAndBootstrapP2pIfNeeded(profileID: activeGatewayProfileID)
        }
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
                schedulePeriodicP2pPromotionIfNeeded(profileID: activeGatewayProfileID)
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
        static func bootstrapGatewayForE2EIfNeeded(store: GatewayConfigurationStore, environment: [String: String]) -> GatewayConfiguration? {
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
        if lastNetworkEnvironment != environment {
            p2pPromotionAttempt = 0
        }
        lastNetworkEnvironment = environment
        guard profileID == activeGatewayProfileID, !gatewayConfiguration.isCloud else { return }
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
            await self?.schedulePeriodicP2pPromotionIfNeeded(profileID: profileID)
        }
    }

    private func evaluateBestRouteForActiveProfile(
        profileID: String,
        environment: NetworkEnvironment,
        forceFailover: Bool
    ) async {
        guard !gatewayConfiguration.isCloud, profileID == activeGatewayProfileID, let next = await GatewayPairingService.shared.evaluateBestRoute(
                  profileID: profileID,
                  networkEnvironment: environment,
                  forceFailover: forceFailover
              ),
              profileID == activeGatewayProfileID,
              next.baseURL != gatewayConfiguration.baseURL,
              let resolved = try? applyPairedConnection(next, profileID: profileID, clearError: true) else { return }
        if XopcLinkLoopback.guardToken(for: resolved.baseURL) != nil {
            let preferredClient = GatewayClient(configuration: resolved, session: XopcLinkLoopback.session)
            _ = await DeviceEndpointPool.shared.migrateProfileToPreferredClientIfIdle(
                profileID: profileID,
                nextClient: preferredClient
            )
        }
    }

    private func prewarmAndBootstrapP2pIfNeeded(profileID: String) async {
        guard profileID == activeGatewayProfileID, !gatewayConfiguration.isCloud else { return }
        await GatewayPairingService.shared.prewarmP2pIfAvailable(profileID: profileID)
        guard gatewayConfiguration.isUsableForNetwork, !gatewayConfiguration.token.isEmpty else { return }
        let upgraded = await GatewayPairingService.shared.bootstrapP2pIfNeeded(
            profileID: profileID,
            accessToken: gatewayConfiguration.token,
            activeBaseURL: gatewayConfiguration.baseURL
        )
        if upgraded, profileID == activeGatewayProfileID, !GatewayPairingService.shared.isOnP2pRoute(profileID: profileID) {
            await evaluateBestRouteForActiveProfile(
                profileID: profileID,
                environment: lastNetworkEnvironment,
                forceFailover: false
            )
        }
    }

    // swiftlint:disable:next function_body_length
    private func schedulePeriodicP2pPromotionIfNeeded(profileID: String) {
        p2pPromotionTask?.cancel()
        p2pPromotionTask = nil
        guard isAppForeground,
              profileID == activeGatewayProfileID,
              !gatewayConfiguration.isCloud,
              GatewayPairingService.shared.p2pLink(profileID: profileID) != nil,
              !GatewayPairingService.shared.isRoutePinned(profileID: profileID)
        else { return }

        let attempt = p2pPromotionAttempt
        p2pPromotionTask = Task { [weak self] in
            guard let self else { return }
            let routeOnP2p = GatewayPairingService.shared.isOnP2pRoute(profileID: profileID)
            let realtimeOnP2p = await DeviceEndpointPool.shared.isProfileRealtimeOnP2p(profileID: profileID)
            if routeOnP2p, realtimeOnP2p {
                p2pPromotionAttempt = 0
                return
            }
            let delay = await XopcNetBridge.shared.nextP2pPromotionDelay(attempt: attempt)
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled,
                  isAppForeground,
                  activeGatewayProfileID == profileID,
                  !gatewayConfiguration.isCloud,
                  !GatewayPairingService.shared.isRoutePinned(profileID: profileID)
            else { return }

            let idle = await DeviceEndpointPool.shared.isProfileIdleForRouteMigration(profileID: profileID)
            let canAttempt = await XopcNetBridge.shared.shouldAttemptP2pPromotion(
                foreground: isAppForeground,
                busy: !idle
            )
            if canAttempt {
                if GatewayPairingService.shared.isOnP2pRoute(profileID: profileID) {
                    if XopcLinkLoopback.guardToken(for: gatewayConfiguration.baseURL) != nil {
                        let preferredClient = GatewayClient(configuration: gatewayConfiguration, session: XopcLinkLoopback.session)
                        _ = await DeviceEndpointPool.shared.migrateProfileToPreferredClientIfIdle(
                            profileID: profileID,
                            nextClient: preferredClient
                        )
                    }
                } else {
                    await evaluateBestRouteForActiveProfile(
                        profileID: profileID,
                        environment: lastNetworkEnvironment,
                        forceFailover: false
                    )
                }
            }
            let nowRouteOnP2p = GatewayPairingService.shared.isOnP2pRoute(profileID: profileID)
            let nowRealtimeOnP2p = await DeviceEndpointPool.shared.isProfileRealtimeOnP2p(profileID: profileID)
            if !(nowRouteOnP2p && nowRealtimeOnP2p) {
                p2pPromotionAttempt += 1
                schedulePeriodicP2pPromotionIfNeeded(profileID: profileID)
            } else {
                p2pPromotionAttempt = 0
            }
        }
    }

    func registerLifecycleObservers() {
        #if canImport(UIKit)
            let center = NotificationCenter.default
            lifecycleObservers = [
                center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                    Task { @MainActor in
                        self?.isAppForeground = false
                        self?.p2pPromotionTask?.cancel()
                        self?.p2pPromotionTask = nil
                    }
                    Task { await GatewayPairingService.shared.handleSceneDidEnterBackground() }
                },
                center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
                    Task { @MainActor in
                        self?.isAppForeground = true
                        if let profileID = self?.activeGatewayProfileID {
                            self?.schedulePeriodicP2pPromotionIfNeeded(profileID: profileID)
                        }
                    }
                    Task { await GatewayPairingService.shared.handleSceneWillEnterForeground() }
                }
            ]
        #endif
    }

    func handleGatewayScopeChangeIfNeeded() {
        let scope = ComposerDraftStore.accountScope(gatewayConfiguration)
        guard scope != selectionScope else { return }
        selectionScope = scope
        clearAllStacksForGatewaySwitch()
    }
}
