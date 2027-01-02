import Foundation

extension AppState {
    var cloudProfile: GatewayProfile? {
        gatewayProfiles.first(where: \.isCloud)
    }

    var isUsingCloudGateway: Bool {
        gatewayConfiguration.isCloud
    }

    func registerCloudTokenRefreshHandler() {
        CloudRuntimeStatus.shared.registerTokenRefreshHandler { [weak self] profileID in
            await MainActor.run {
                self
            }.asyncFlatMap { state in
                try? await state.refreshCloudProfile(id: profileID, force: true).token
            }
        }
    }

    @discardableResult
    func activateCloudSession(
        tokens: CloudMobileTokenResponse,
        name: String = "XOPC Cloud"
    ) throws -> GatewayProfile {
        let baseURL = tokens.resolvedBaseURL
        let profile = try configurationStore.saveCloudProfile(
            name: name,
            baseURL: baseURL,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken
        )
        let configuration = try configurationStore.activateProfile(id: profile.id)
        resolvedGatewayConfigurations[profile.id] = configuration
        gatewayProfiles = configurationStore.loadProfiles()
        activeGatewayProfileID = profile.id
        gatewayConfiguration = configuration
        connectionStorageError = nil
        CloudRuntimeStatus.shared.dismissInsufficientCredits()
        clearAllStacksForGatewaySwitch()
        let expiry = tokens.accessTokenExpiresAt
        gatewayTokenExpiries[profile.id] = expiry
        scheduleGatewayRefresh(expiry: expiry)
        if let bootstrap = tokens.bootstrap {
            // Server already computed bootstrap and fired async prewarm when eligible.
            CloudRuntimeStatus.shared.updateBootstrap(bootstrap)
        } else {
            Task { await warmCloudSession(configuration: configuration) }
        }
        return profile
    }

    @discardableResult
    func activateCloudSessionAndEnsureBootstrap(
        tokens: CloudMobileTokenResponse,
        name: String = "XOPC Cloud"
    ) async throws -> GatewayProfile {
        let profile = try activateCloudSession(tokens: tokens, name: name)
        if tokens.bootstrap == nil {
            await warmCloudSession(configuration: gatewayConfiguration)
        }
        return profile
    }

    // swiftlint:disable:next function_body_length
    func refreshCloudProfile(id: String, force: Bool, failedToken: String? = nil) async throws -> GatewayConfiguration {
        if let inFlight = cloudRefreshTasks[id] {
            return try await inFlight.value
        }
        guard let profile = gatewayProfiles.first(where: { $0.id == id && $0.isCloud }) else {
            throw GatewayConfigurationStoreError.profileNotFound
        }
        let existing = configurationStore.configuration(profileID: id)
        if let existing, existing.isUsableForNetwork {
            let expiry = gatewayTokenExpiries[id]
            if !force, let expiry, expiry > Date().addingTimeInterval(300) {
                return existing
            }
            if force, let failedToken, existing.token != failedToken,
               let expiry, expiry > Date().addingTimeInterval(30)
            {
                return existing
            }
        }
        guard let refreshToken = configurationStore.cloudRefreshToken(profileID: id),
              !refreshToken.isEmpty
        else {
            guard !force, let existing, existing.isUsableForNetwork else {
                throw CloudAuthError.unauthorized(nil)
            }
            return existing
        }

        let profileName = profile.name
        let baseURL = profile.baseURL
        let task = Task<GatewayConfiguration, Error> { @MainActor [weak self] in
            let tokens = try await CloudAuthClient(baseURL: baseURL).refresh(refreshToken: refreshToken)
            guard let self else { throw CancellationError() }
            let updatedProfile = try configurationStore.saveCloudProfile(
                name: profileName,
                baseURL: tokens.resolvedBaseURL,
                accessToken: tokens.accessToken,
                refreshToken: tokens.refreshToken
            )
            let configuration = GatewayConfiguration(
                baseURL: updatedProfile.baseURL,
                token: tokens.accessToken,
                localIdentity: updatedProfile.id,
                kind: .cloud
            )
            resolvedGatewayConfigurations[updatedProfile.id] = configuration
            gatewayProfiles = configurationStore.loadProfiles()
            let expiry = tokens.accessTokenExpiresAt
            gatewayTokenExpiries[updatedProfile.id] = expiry
            if updatedProfile.id == activeGatewayProfileID {
                gatewayConfiguration = configuration
                connectionStorageError = nil
                scheduleGatewayRefresh(expiry: expiry)
            }
            return configuration
        }
        cloudRefreshTasks[id] = task
        defer {
            if cloudRefreshTasks[id] == task {
                cloudRefreshTasks.removeValue(forKey: id)
            }
        }
        return try await task.value
    }

    func refreshCloudOnForeground(profileID: String) async {
        do {
            let configuration = try await refreshCloudProfile(id: profileID, force: false)
            await warmCloudSession(configuration: configuration)
        } catch is CancellationError {
            return
        } catch {
            if let existing = configurationStore.configuration(profileID: profileID), existing.isUsableForNetwork {
                await warmCloudSession(configuration: existing)
            }
        }
    }

    func warmCloudSession(configuration: GatewayConfiguration) async {
        guard configuration.isCloud, configuration.isUsableForNetwork else { return }
        let client = CloudAuthClient(baseURL: configuration.baseURL)
        if let bootstrap = try? await client.bootstrap(accessToken: configuration.token) {
            CloudRuntimeStatus.shared.updateBootstrap(bootstrap)
            if bootstrap.access?.allowed != false {
                Task.detached(priority: .userInitiated) {
                    try? await client.prewarm(accessToken: configuration.token, wait: false)
                }
            }
        } else if !CloudRuntimeStatus.shared.inviteRequired {
            Task.detached(priority: .userInitiated) {
                try? await client.prewarm(accessToken: configuration.token, wait: false)
            }
        }
    }

    func redeemCloudInvite(code: String) async throws {
        guard let profile = cloudProfile else {
            throw CloudAuthError.unauthorized(nil)
        }
        let configuration = try await refreshCloudProfile(id: profile.id, force: false)
        let client = CloudAuthClient(baseURL: configuration.baseURL)
        do {
            try await client.redeemInviteCode(accessToken: configuration.token, code: code)
        } catch CloudAuthError.unauthorized {
            let refreshed = try await refreshCloudProfile(id: profile.id, force: true, failedToken: configuration.token)
            try await client.redeemInviteCode(accessToken: refreshed.token, code: code)
        }
        CloudRuntimeStatus.shared.clearInviteRequired()
        await warmCloudSession(configuration: configuration)
    }

    func joinCloudWaitlist(note: String? = nil) async throws {
        guard let profile = cloudProfile else {
            throw CloudAuthError.unauthorized(nil)
        }
        let configuration = try await refreshCloudProfile(id: profile.id, force: false)
        let client = CloudAuthClient(baseURL: configuration.baseURL)
        do {
            try await client.joinWaitlist(accessToken: configuration.token, note: note)
        } catch CloudAuthError.unauthorized {
            let refreshed = try await refreshCloudProfile(id: profile.id, force: true, failedToken: configuration.token)
            try await client.joinWaitlist(accessToken: refreshed.token, note: note)
        }
        _ = await refreshCloudBootstrap()
    }

    @discardableResult
    func refreshCloudBootstrap() async -> CloudBootstrapPayload? {
        let target: GatewayConfiguration? = if gatewayConfiguration.isCloud, gatewayConfiguration.isUsableForNetwork {
            gatewayConfiguration
        } else if let profile = cloudProfile, let config = configurationStore.configuration(profileID: profile.id), config.isUsableForNetwork {
            config
        } else {
            nil
        }
        guard let target else { return nil }
        let client = CloudAuthClient(baseURL: target.baseURL)
        do {
            let payload = try await client.bootstrap(accessToken: target.token)
            CloudRuntimeStatus.shared.updateBootstrap(payload)
            return payload
        } catch CloudAuthError.unauthorized {
            if let profileID = target.localIdentity,
               let refreshed = try? await refreshCloudProfile(id: profileID, force: true, failedToken: target.token),
               let payload = try? await client.bootstrap(accessToken: refreshed.token)
            {
                CloudRuntimeStatus.shared.updateBootstrap(payload)
                return payload
            }
            return nil
        } catch {
            return nil
        }
    }

    func signOutCloudProfile() async {
        guard let profile = cloudProfile else {
            CloudRuntimeStatus.shared.reset()
            return
        }
        removeGatewayProfile(id: profile.id)
    }

    func scheduleRefreshAfterActivation(id: String) {
        if gatewayConfiguration.isCloud {
            if let expiry = gatewayTokenExpiries[id], expiry > Date().addingTimeInterval(120) {
                scheduleGatewayRefresh(expiry: expiry)
            } else {
                Task { await refreshActiveGateway() }
            }
            Task { await warmCloudSession(configuration: gatewayConfiguration) }
        } else if let expiry = gatewayTokenExpiries[id], gatewayConfiguration.isUsableForNetwork {
            scheduleGatewayRefresh(expiry: expiry)
        } else {
            Task { await refreshActiveGateway() }
        }
    }

    func prepareCloudLogoutCleanup(profileID id: String) -> (() -> Void)? {
        guard let profile = gatewayProfiles.first(where: { $0.id == id && $0.isCloud }) else { return nil }
        let accessToken = configurationStore.configuration(profileID: id)?.token
        let refreshToken = configurationStore.cloudRefreshToken(profileID: id)
        let baseURL = profile.baseURL
        return {
            CloudRuntimeStatus.shared.reset()
            Task {
                try? await CloudAuthClient(baseURL: baseURL).logout(
                    accessToken: accessToken,
                    refreshToken: refreshToken
                )
            }
        }
    }

    func matchingLocalProfileForPairing(_ connection: GatewayPairedConnection) throws -> GatewayProfile? {
        if gatewayProfiles.contains(where: {
            !$0.isCloud
                && $0.baseURL == connection.storedOrigin
                && GatewayPairingService.shared.gatewayID(profileID: $0.id) != nil
                && GatewayPairingService.shared.gatewayID(profileID: $0.id) != connection.gatewayID
        }) {
            throw GatewayPairingError.identityMismatch
        }
        return gatewayProfiles.first {
            guard !$0.isCloud else { return false }
            let pairedGatewayID = GatewayPairingService.shared.gatewayID(profileID: $0.id)
            return pairedGatewayID == connection.gatewayID
                || (pairedGatewayID == nil && $0.baseURL == connection.storedOrigin)
        }
    }

    func deleteCloudAccount() async throws {
        guard let profile = cloudProfile else {
            throw CloudAuthError.unauthorized(nil)
        }
        let configuration = try await refreshCloudProfile(id: profile.id, force: false)
        let client = CloudAuthClient(baseURL: configuration.baseURL)
        do {
            try await client.deleteAccount(accessToken: configuration.token)
        } catch CloudAuthError.unauthorized {
            let refreshed = try await refreshCloudProfile(id: profile.id, force: true, failedToken: configuration.token)
            try await client.deleteAccount(accessToken: refreshed.token)
        }
        removeGatewayProfile(id: profile.id)
    }
}

private extension Optional {
    func asyncFlatMap<T>(_ transform: (Wrapped) async -> T?) async -> T? {
        guard let value = self else { return nil }
        return await transform(value)
    }
}
