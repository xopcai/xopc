import Foundation
import Observation

@MainActor
@Observable
final class AppState {
    var selectedTab: MobileTab = .ada
    var tabPaths: [MobileTab: [HomeDestination]] = [:]
    var sessionConversations: [UUID: ConversationSelection] = [:]
    var personalConversation: ConversationSelection?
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
        if let personalID = personalConversation?.id, conversation.id == personalID {
            openPersonalAgent()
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
    private var gatewayRefreshTask: Task<Void, Never>?
    private var gatewayTokenExpiry: Date?
    private var gatewayTokenExpiries: [String: Date] = [:]

    init(configurationStore: GatewayConfigurationStore = GatewayConfigurationStore()) {
        self.configurationStore = configurationStore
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
    }

    #if DEBUG
        private static func bootstrapGatewayForE2EIfNeeded(store: GatewayConfigurationStore) -> GatewayConfiguration? {
            let environment = ProcessInfo.processInfo.environment
            guard let token = environment["XOPC_E2E_GATEWAY_TOKEN"]?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !token.isEmpty
            else {
                return nil
            }
            let baseURL = environment["XOPC_E2E_GATEWAY_URL"].flatMap(URL.init(string:)) ?? URL(string: "http://127.0.0.1:18790")!
            let configuration = GatewayConfiguration(baseURL: baseURL, token: token)
            try? store.save(configuration)
            return configuration
        }
    #endif

    func pairGateway(link: String, onCode: @escaping @MainActor (String) -> Void) async throws {
        let connection = try await GatewayPairingService.shared.pair(link: link, onCode: onCode)
        try Task.checkCancellation()
        let configuration = GatewayConfiguration(baseURL: connection.baseURL, token: connection.accessToken)
        if gatewayProfiles.contains(where: {
            $0.baseURL == connection.baseURL
                && GatewayPairingService.shared.gatewayID(profileID: $0.id) != nil
                && GatewayPairingService.shared.gatewayID(profileID: $0.id) != connection.gatewayID
        }) {
            throw GatewayPairingError.identityMismatch
        }
        let previousProfile = gatewayProfiles.first {
            let pairedGatewayID = GatewayPairingService.shared.gatewayID(profileID: $0.id)
            return pairedGatewayID == connection.gatewayID
                || (pairedGatewayID == nil && $0.baseURL == connection.baseURL)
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
                listCacheRevision += 1
            }
            gatewayConfiguration = try configurationStore.activateProfile(id: profile.id)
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
        guard let connection = try await GatewayPairingService.shared.refresh(profileID: id) else {
            guard let configuration = configurationStore.configuration(profileID: id) else {
                throw GatewayConfigurationStoreError.profileNotFound
            }
            return configuration
        }
        _ = try configurationStore.updateProfile(
            id: id, name: gatewayProfiles.first(where: { $0.id == id })?.name ?? connection.name,
            configuration: GatewayConfiguration(baseURL: connection.baseURL, token: connection.accessToken)
        )
        gatewayProfiles = configurationStore.loadProfiles()
        gatewayTokenExpiries[id] = connection.accessTokenExpiresAt
        if id == activeGatewayProfileID {
            gatewayConfiguration = configurationStore.load()
            scheduleGatewayRefresh(expiry: connection.accessTokenExpiresAt)
        }
        return GatewayConfiguration(baseURL: connection.baseURL, token: connection.accessToken, localIdentity: id)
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

    func refreshGatewayOnForeground() async {
        guard activeGatewayProfileID != nil else { return }
        if let gatewayTokenExpiry, gatewayTokenExpiry > Date().addingTimeInterval(120) {
            do {
                _ = try await GatewayClient(configuration: gatewayConfiguration).fetchAgents()
                return
            } catch is CancellationError {
                return
            } catch {}
        }
        await refreshActiveGateway()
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
            gatewayConfiguration = try configurationStore.activateProfile(id: id)
            activeGatewayProfileID = id
            connectionStorageError = nil
            clearAllStacksForGatewaySwitch()
            if let expiry = gatewayTokenExpiries[id] {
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
            Task { await RecentConversationsStore.shared.remove(scope: scope) }
            GatewayPairingService.shared.remove(profileID: id)
            gatewayTokenExpiries.removeValue(forKey: id)
            gatewayProfiles = configurationStore.loadProfiles()
            activeGatewayProfileID = configurationStore.activeProfileID()
            gatewayConfiguration = configurationStore.load()
            if wasActive {
                clearAllStacksForGatewaySwitch()
            }
            connectionStorageError = nil
            Task { await refreshActiveGateway() }
        } catch {
            gatewayProfiles = configurationStore.loadProfiles()
            activeGatewayProfileID = configurationStore.activeProfileID()
            gatewayConfiguration = configurationStore.load()
            if !gatewayProfiles.contains(where: { $0.id == id }) {
                GatewayPairingService.shared.remove(profileID: id)
                gatewayTokenExpiries.removeValue(forKey: id)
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
            attentionSpaceIDs: spacesAttentionIDs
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
        guard !config.token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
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
        if !visibleBottomTabs.contains(selectedTab) {
            selectedTab = .ada
        }
        prefetchPinnedSpaceBundles(using: config)
        await spaceBuildTracker.refresh(using: config)
    }

    private func prefetchPinnedSpaceBundles(using config: GatewayConfiguration) {
        let scope = ComposerDraftStore.accountScope(config)
        let pinnedExtensionIDs = Set(pinnedSpaceTabs.compactMap { tab -> String? in
            if case let .pinnedSpace(extID) = tab { return extID }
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
        if !visibleBottomTabs.contains(selectedTab) {
            selectedTab = .ada
        }
        do {
            let synced = try await GatewayClient(configuration: config).patchSpacesLayout(
                BottomTabLayoutEditor.patch(for: nextLayout)
            )
            guard config == gatewayConfiguration else { return }
            spacesLayout = synced
            saveCachedSpaces()
            if !visibleBottomTabs.contains(selectedTab) {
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
    func syncPersonalAgent(_ record: PersonalAgentRecord?) {
        guard let record, record.isReady else {
            personalConversation = nil
            return
        }
        if var existing = personalConversation, existing.id == record.conversationId {
            existing.title = record.displayName
            personalConversation = existing
        } else {
            personalConversation = .existing(id: record.conversationId, title: record.displayName, agentId: record.agentId)
        }
    }

    func updatePersonalConversation(_ conversation: ConversationSelection) {
        guard personalConversation?.id == conversation.id else { return }
        personalConversation = conversation
    }

    func open(_ conversation: ConversationSummary) {
        openOrdinaryConversation(ConversationSelection(summary: conversation))
    }

    func openConversation(id: String, title: String, agentId: String) {
        openOrdinaryConversation(.existing(id: id, title: title, agentId: agentId))
    }

    func conversationUnavailable(_ id: String) {
        guard id != personalConversation?.id else { return }
        let draftScope = ComposerDraftStore.scope(gatewayConfiguration, conversationID: id)
        try? ComposerDraftStore().save(SavedComposerDraft(), scope: draftScope)
        let tabs = Array(tabPaths.keys)
        for tab in tabs {
            guard var stack = tabPaths[tab] else { continue }
            let previousCount = stack.count
            stack.removeAll { destination in
                guard let route = destination.sessionChatRoute else { return false }
                return sessionConversations[route.slotID]?.id == id
            }
            if stack.count != previousCount {
                if stack.isEmpty {
                    tabPaths.removeValue(forKey: tab)
                } else {
                    tabPaths[tab] = stack
                }
            }
        }
        pruneOrphanedSessionConversations()
    }

    func startConversation(agentId: String) {
        openOrdinaryConversation(.draft(agentId: agentId))
    }

    func startCapabilityChat(agentId: String, prompt: String, agentSetupLanguage: String?) {
        let draft = ConversationSelection.draft(agentId: agentId, agentSetupLanguage: agentSetupLanguage)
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

    func startScopedConversation(project: ProjectRecord?, executionMode: String?, agentId: String) {
        let draft: ConversationSelection = project.map {
            .projectDraft(project: $0, executionMode: executionMode, agentId: agentId)
        } ?? .draft(agentId: agentId)
        openOrdinaryConversation(draft)
    }

    func startLibraryConversation(configuration: GatewayConfiguration, agentID: String, attachment: MessageAttachment,
                                  origin: LibraryOrigin?) async throws
    {
        var draft = ConversationSelection.draft(agentId: agentID)
        if origin?.available == true, let projectID = origin?.projectId {
            let project = try await GatewayClient(configuration: configuration).fetchProject(id: projectID)
            draft = .projectDraft(project: project)
        }
        guard configuration == gatewayConfiguration else { throw CancellationError() }
        try ComposerDraftStore().save(
            SavedComposerDraft(attachments: [attachment]),
            scope: ComposerDraftStore.scope(configuration, conversationID: draft.id)
        )
        openOrdinaryConversation(draft)
    }

    func pruneOrphanedSessionConversations() {
        var liveSlots = Set<UUID>()
        for stack in tabPaths.values {
            for destination in stack {
                if let route = destination.sessionChatRoute {
                    liveSlots.insert(route.slotID)
                }
            }
        }
        sessionConversations = sessionConversations.filter { liveSlots.contains($0.key) }
    }
}

private extension AppState {
    func handleGatewayScopeChangeIfNeeded() {
        let scope = ComposerDraftStore.accountScope(gatewayConfiguration)
        guard scope != selectionScope else { return }
        selectionScope = scope
        clearAllStacksForGatewaySwitch()
    }
}
