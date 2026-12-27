import Foundation

extension SideChatStore {
    func abort(id: String, using configuration: GatewayConfiguration) async {
        guard let current = item(for: id), !stoppingIDs.contains(id) else { return }
        stoppingIDs.insert(id)
        defer { stoppingIDs.remove(id) }
        let client = GatewayClient(configuration: configuration)
        do {
            try await client.abortSideChat(id: id, runID: current.runId)
            mutateItem(id) { $0.clarification = nil }
        } catch {
            handleMutationError(id, error: error)
        }
    }

    func updateConfig(id: String, patch: SideChatConfigPatch, using configuration: GatewayConfiguration) async {
        guard endedByID[id] == nil else { return }
        let client = GatewayClient(configuration: configuration)
        do {
            let updated = try await client.patchSideChatConfig(id: id, patch: patch)
            upsert(updated)
            errorByID.removeValue(forKey: id)
        } catch {
            handleMutationError(id, error: error)
        }
    }

    func extend(id: String, using configuration: GatewayConfiguration) async -> Bool {
        guard endedByID[id] == nil else { return false }
        let client = GatewayClient(configuration: configuration)
        do {
            let updated = try await client.extendSideChat(id: id)
            upsert(updated)
            errorByID.removeValue(forKey: id)
            return true
        } catch {
            handleMutationError(id, error: error)
            return false
        }
    }

    func promote(id: String, using configuration: GatewayConfiguration) async -> String? {
        if let existing = promotedConversationByID[id] {
            return existing
        }
        guard canPromote(id) else { return nil }
        promotingIDs.insert(id)
        errorByID.removeValue(forKey: id)
        defer { promotingIDs.remove(id) }
        let client = GatewayClient(configuration: configuration)
        do {
            let result = try await client.promoteSideChat(id: id)
            promotedConversationByID[id] = result.conversationId
            markEnded(id, reason: .promoted)
            return result.conversationId
        } catch {
            handleMutationError(id, error: error)
            return nil
        }
    }

    func dispose(id: String, using configuration: GatewayConfiguration) async -> Bool {
        let alreadyEnded = endedByID[id] != nil
        let client = GatewayClient(configuration: configuration)
        do {
            if !alreadyEnded {
                try await client.disposeSideChat(id: id)
            }
            removeCompletely(id)
            return true
        } catch SideChatClientError.notFound, SideChatClientError.expired {
            removeCompletely(id)
            return true
        } catch {
            errorByID[id] = error.localizedDescription
            return false
        }
    }

    func clearAllIdle(using configuration: GatewayConfiguration) async {
        let idleIDs = activeItems.filter { !$0.isRunning && !$0.needsAttention }.map(\.id)
        for id in idleIDs {
            _ = await dispose(id: id, using: configuration)
        }
    }

    func answerClarification(
        id: String,
        requestID: String,
        action: String,
        submission: ClarificationSubmission?,
        using configuration: GatewayConfiguration
    ) async {
        guard endedByID[id] == nil, !clarifySubmittingIDs.contains(id) else { return }
        clarifySubmittingIDs.insert(id)
        clarifyErrorByID.removeValue(forKey: id)
        defer { clarifySubmittingIDs.remove(id) }
        let client = GatewayClient(configuration: configuration)
        do {
            try await client.answerSideChatClarification(
                id: id,
                requestID: requestID,
                action: action,
                submission: submission
            )
            mutateItem(id) {
                $0.clarification = nil
                $0.status = "running"
            }
            await refreshDetail(id, using: configuration)
        } catch {
            clarifyErrorByID[id] = error.localizedDescription
        }
    }

    func recreateFromEnded(oldID: String, using configuration: GatewayConfiguration) async {
        guard let old = item(for: oldID) else { return }
        let oldDraft = draftsByID[oldID] ?? SideChatDraft()
        removeCompletely(oldID)
        await createAndOpen(parentConversationID: old.parentConversationId, using: configuration)
        if let newID = openID, !oldDraft.text.isEmpty || !oldDraft.attachments.isEmpty {
            draftsByID[newID] = oldDraft
        }
    }
}
