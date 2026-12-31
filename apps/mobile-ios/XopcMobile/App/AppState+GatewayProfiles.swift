import Foundation

extension AppState {
    func refreshActiveGateway() async {
        guard let activeGatewayProfileID else { return }
        do {
            _ = try await refreshGatewayProfile(id: activeGatewayProfileID)
            connectionStorageError = nil
        } catch {
            connectionStorageError = error.localizedDescription
        }
    }

    func scheduleGatewayRefresh(expiry: Date) {
        gatewayTokenExpiry = expiry
        gatewayRefreshTask?.cancel()
        gatewayRefreshTask = Task {
            let seconds = max(1, expiry.timeIntervalSinceNow - 60)
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            await refreshActiveGateway()
        }
    }

    func removeGatewayProfile(id: String) {
        let wasActive = activeGatewayProfileID == id
        let cloudCleanup = prepareCloudLogoutCleanup(profileID: id)
        do {
            if wasActive {
                gatewayRefreshTask?.cancel()
                gatewayTokenExpiry = nil
            }
            let scope = ComposerDraftStore.accountScope(identity: id)
            try configurationStore.removeProfile(id: id)
            cloudCleanup?()
            MobileListCache.shared.remove(scope: scope)
            ChatModelOptionsCache.shared.remove(scope: scope)
            newSessionPreferences.remove(scope: scope)
            Task {
                await RecentConversationsStore.shared.remove(scope: scope)
                await ConversationHistoryCacheStore.shared.remove(scope: scope)
            }
            GatewayPairingService.shared.remove(profileID: id)
            gatewayTokenExpiries.removeValue(forKey: id)
            resolvedGatewayConfigurations.removeValue(forKey: id)
            reloadActiveGatewaySnapshot(wasActive: wasActive, clearError: true)
            Task { await refreshActiveGateway() }
        } catch {
            reloadActiveGatewaySnapshot(wasActive: wasActive, clearError: false)
            if !gatewayProfiles.contains(where: { $0.id == id }) {
                GatewayPairingService.shared.remove(profileID: id)
                gatewayTokenExpiries.removeValue(forKey: id)
                resolvedGatewayConfigurations.removeValue(forKey: id)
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

    private func reloadActiveGatewaySnapshot(wasActive: Bool, clearError: Bool) {
        gatewayProfiles = configurationStore.loadProfiles()
        activeGatewayProfileID = configurationStore.activeProfileID()
        gatewayConfiguration = activeGatewayProfileID.flatMap(reusableResolvedConfiguration(for:)) ?? configurationStore.load()
        if wasActive {
            clearAllStacksForGatewaySwitch()
        }
        if clearError {
            connectionStorageError = nil
        }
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
}
