// swiftlint:disable file_length
import Foundation
import Observation

@MainActor
@Observable
final class SideChatStore {
    static let shared = SideChatStore()

    var items: [SideChatView] = []
    var limit = 100
    var openID: String?
    var sheetPresented = false
    var quotaSheetPresented = false
    var quotaError: String?
    var isCreating = false
    var clockOffset: TimeInterval = 0

    var rowsByID: [String: [TimelineMessage]] = [:]
    var runProgressByID: [String: AssistantRunProgress] = [:]
    var draftsByID: [String: SideChatDraft] = [:]
    var endedByID: [String: SideChatEndedReason] = [:]
    var promotedConversationByID: [String: String] = [:]
    var unreadIDs: Set<String> = []
    var sendingIDs: Set<String> = []
    var promotingIDs: Set<String> = []
    var stoppingIDs: Set<String> = []
    var clarifySubmittingIDs: Set<String> = []
    var clarifyErrorByID: [String: String] = [:]
    var errorByID: [String: String] = [:]

    @MainActor
    private final class SideChatSendSlot {
        private var completed = false
        private var waiters: [CheckedContinuation<Void, Never>] = []

        func wait() async {
            guard !completed else { return }
            await withCheckedContinuation { continuation in
                waiters.append(continuation)
            }
        }

        func finish() {
            guard !completed else { return }
            completed = true
            let pending = waiters
            waiters.removeAll()
            for waiter in pending {
                waiter.resume()
            }
        }
    }

    @ObservationIgnored var streamBuffersByID: [String: ChatStreamBuffer] = [:]
    @ObservationIgnored var streamCommitsByID: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var gatewayScope = ""
    @ObservationIgnored private var runTasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var runTaskRunIDs: [String: String] = [:]
    @ObservationIgnored private var sendInFlightByID: [String: Int] = [:]
    @ObservationIgnored private var sendSlotByID: [String: SideChatSendSlot] = [:]
    @ObservationIgnored private var heartbeatTask: Task<Void, Never>?
    @ObservationIgnored private var pendingCreateAfterQuota: (parentID: String, selections: [SideChatSelection])?
    @ObservationIgnored private var isSyncing = false

    func reset() {
        heartbeatTask?.cancel()
        heartbeatTask = nil
        for task in runTasks.values {
            task.cancel()
        }
        runTasks.removeAll()
        runTaskRunIDs.removeAll()
        for task in streamCommitsByID.values {
            task.cancel()
        }
        streamCommitsByID.removeAll()
        streamBuffersByID.removeAll()
        for slot in sendSlotByID.values {
            slot.finish()
        }
        sendInFlightByID.removeAll()
        sendSlotByID.removeAll()
        items = []
        openID = nil
        sheetPresented = false
        quotaSheetPresented = false
        quotaError = nil
        isCreating = false
        rowsByID.removeAll()
        runProgressByID.removeAll()
        draftsByID.removeAll()
        endedByID.removeAll()
        promotedConversationByID.removeAll()
        unreadIDs.removeAll()
        sendingIDs.removeAll()
        promotingIDs.removeAll()
        stoppingIDs.removeAll()
        clarifySubmittingIDs.removeAll()
        clarifyErrorByID.removeAll()
        errorByID.removeAll()
        pendingCreateAfterQuota = nil
    }

    private func ensureScope(for configuration: GatewayConfiguration) {
        let scope = configuration.localIdentity ?? configuration.baseURL.absoluteString
        if !gatewayScope.isEmpty, gatewayScope != scope {
            reset()
        }
        gatewayScope = scope
    }

    var activeItems: [SideChatView] {
        items.filter { endedByID[$0.id] == nil }
    }

    func items(for parentConversationID: String?) -> [SideChatView] {
        guard let parentConversationID, !parentConversationID.isEmpty else { return [] }
        let filtered = items.filter { $0.parentConversationId == parentConversationID }
        return SideChatPresentation.sortedForCollar(filtered, unreadIDs: unreadIDs)
    }

    func hasAttention(for parentConversationID: String?) -> Bool {
        guard let parentConversationID, !parentConversationID.isEmpty else { return false }
        return items.contains {
            $0.parentConversationId == parentConversationID && endedByID[$0.id] == nil && $0.needsAttention
        }
    }

    func item(for id: String) -> SideChatView? {
        items.first { $0.id == id }
    }

    func rows(for id: String) -> [TimelineMessage] {
        rowsByID[id] ?? []
    }

    func runProgress(for id: String) -> AssistantRunProgress {
        runProgressByID[id] ?? AssistantRunProgress()
    }

    func streamBuffer(for id: String) -> ChatStreamBuffer {
        if let existing = streamBuffersByID[id] {
            return existing
        }
        let created = ChatStreamBuffer()
        streamBuffersByID[id] = created
        return created
    }

    func flushStream(for id: String) {
        streamCommitsByID.removeValue(forKey: id)?.cancel()
        guard let buffer = streamBuffersByID[id], buffer.hasPending else { return }
        var current = rowsByID[id] ?? []
        buffer.drain(into: &current)
        rowsByID[id] = current
    }

    func hasMessages(for id: String) -> Bool {
        !(rowsByID[id]?.isEmpty ?? true) || (item(for: id)?.messageCount ?? 0) > 0
    }

    func isBusyForPromote(_ id: String) -> Bool {
        guard let activeItem = item(for: id) else { return false }
        return activeItem.isRunning || activeItem.needsAttention || activeItem.status != "idle" || sendingIDs.contains(id)
    }

    func hasDraft(for id: String) -> Bool {
        let draft = draftsByID[id]
        return !(draft?.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
            || !(draft?.attachments.isEmpty ?? true)
    }

    func canPromote(_ id: String) -> Bool {
        guard item(for: id) != nil else { return false }
        return endedByID[id] == nil && !promotingIDs.contains(id) && !isBusyForPromote(id) && hasMessages(for: id)
    }

    func isEmpty(_ id: String) -> Bool {
        let hasRows = !(rowsByID[id]?.isEmpty ?? true)
        let draft = draftsByID[id]
        let hasDraft = !(draft?.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
            || !(draft?.attachments.isEmpty ?? true)
        let activeItem = item(for: id)
        return !hasRows && !hasDraft && (activeItem?.messageCount ?? 0) == 0 && activeItem?.isRunning != true
    }

    func open(_ id: String, using configuration: GatewayConfiguration) {
        ensureScope(for: configuration)
        openID = id
        sheetPresented = true
        unreadIDs.remove(id)
        if endedByID[id] == nil {
            Task { await refreshDetail(id, using: configuration) }
        }
    }

    func collapse() {
        guard sheetPresented else { return }
        sheetPresented = false
    }

    func closeQuotaSheet() {
        guard quotaSheetPresented || quotaError != nil || pendingCreateAfterQuota != nil else { return }
        quotaSheetPresented = false
        quotaError = nil
        pendingCreateAfterQuota = nil
    }

    func syncAll(using configuration: GatewayConfiguration) async {
        ensureScope(for: configuration)
        guard configuration.isUsableForNetwork, !isSyncing else { return }
        isSyncing = true
        defer { isSyncing = false }
        let client = GatewayClient(configuration: configuration)
        do {
            let response = try await client.listSideChats()
            if let serverDate = SideChatPresentation.parseISO8601(response.serverNow) {
                clockOffset = serverDate.timeIntervalSinceNow
            }
            if response.limit > 0 {
                limit = response.limit
            }
            let incomingIDs = Set(response.sideChats.map(\.id))
            var merged = response.sideChats
            for existing in items where !incomingIDs.contains(existing.id) {
                if endedByID[existing.id] != nil || (sheetPresented && openID == existing.id) {
                    if endedByID[existing.id] == nil {
                        markEnded(existing.id, reason: .unavailable)
                    }
                    merged.append(existing)
                } else {
                    cleanupLocal(existing.id)
                }
            }
            items = merged
            for item in merged where item.isRunning {
                if let runID = item.runId {
                    ensureRunStream(sideChatID: item.id, runID: runID, using: configuration)
                }
            }
            syncHeartbeat(using: configuration)
        } catch {
            // Keep existing local state on transient failures.
        }
    }

    func createAndOpen(
        parentConversationID: String,
        selections: [SideChatSelection] = [],
        using configuration: GatewayConfiguration
    ) async {
        ensureScope(for: configuration)
        guard !parentConversationID.isEmpty, !isCreating else { return }
        isCreating = true
        defer { isCreating = false }
        let client = GatewayClient(configuration: configuration)
        do {
            let created = try await client.createSideChat(parentConversationID: parentConversationID, selections: selections)
            upsert(created)
            rowsByID[created.id] = []
            runProgressByID.removeValue(forKey: created.id)
            open(created.id, using: configuration)
            syncHeartbeat(using: configuration)
        } catch SideChatClientError.limitReached {
            pendingCreateAfterQuota = (parentConversationID, selections)
            quotaError = nil
            quotaSheetPresented = true
            await syncAll(using: configuration)
        } catch {
            errorByID[openID ?? parentConversationID] = error.localizedDescription
        }
    }

    func retryPendingCreateAfterCleanup(using configuration: GatewayConfiguration) async {
        guard let pending = pendingCreateAfterQuota else { return }
        pendingCreateAfterQuota = nil
        quotaSheetPresented = false
        await createAndOpen(parentConversationID: pending.parentID, selections: pending.selections, using: configuration)
    }
}

extension SideChatStore {
    func upsert(_ view: SideChatView) {
        if let serverDate = SideChatPresentation.parseISO8601(view.serverNow) {
            clockOffset = serverDate.timeIntervalSinceNow
        }
        if let idx = items.firstIndex(where: { $0.id == view.id }) {
            items[idx] = view
        } else {
            items.insert(view, at: 0)
        }
    }

    func mutateItem(_ id: String, _ transform: (inout SideChatView) -> Void) {
        guard let idx = items.firstIndex(where: { $0.id == id }) else { return }
        transform(&items[idx])
    }

    func markEnded(_ id: String, reason: SideChatEndedReason) {
        endedByID[id] = reason
        runTasks[id]?.cancel()
        runTasks.removeValue(forKey: id)
        runTaskRunIDs.removeValue(forKey: id)
        streamCommitsByID.removeValue(forKey: id)?.cancel()
        streamBuffersByID.removeValue(forKey: id)
        runProgressByID.removeValue(forKey: id)
        if let rows = rowsByID[id], rows.count > SideChatPresentation.maxReadingMessages {
            rowsByID[id] = Array(rows.suffix(SideChatPresentation.maxReadingMessages))
        }
        mutateItem(id) {
            $0.status = "idle"
            $0.runId = nil
            $0.clarification = nil
        }
    }

    func removeCompletely(_ id: String) {
        items.removeAll { $0.id == id }
        cleanupLocal(id)
        if openID == id {
            openID = nil
            sheetPresented = false
        }
    }

    private func cleanupLocal(_ id: String) {
        runTasks[id]?.cancel()
        runTasks.removeValue(forKey: id)
        runTaskRunIDs.removeValue(forKey: id)
        streamCommitsByID.removeValue(forKey: id)?.cancel()
        streamBuffersByID.removeValue(forKey: id)
        sendInFlightByID.removeValue(forKey: id)
        sendSlotByID.removeValue(forKey: id)?.finish()
        rowsByID.removeValue(forKey: id)
        runProgressByID.removeValue(forKey: id)
        draftsByID.removeValue(forKey: id)
        endedByID.removeValue(forKey: id)
        promotedConversationByID.removeValue(forKey: id)
        unreadIDs.remove(id)
        sendingIDs.remove(id)
        promotingIDs.remove(id)
        stoppingIDs.remove(id)
        clarifySubmittingIDs.remove(id)
        clarifyErrorByID.removeValue(forKey: id)
        errorByID.removeValue(forKey: id)
    }

    func handleMutationError(_ id: String, error: Error) {
        if let scError = error as? SideChatClientError {
            switch scError {
            case let .expired(reason):
                markEnded(id, reason: reason == "waiting" ? .waiting : .idle)
                return
            case .notFound:
                markEnded(id, reason: .unavailable)
                return
            default:
                break
            }
        }
        errorByID[id] = error.localizedDescription
    }
}

extension SideChatStore {
    func sendMessage(id: String, using configuration: GatewayConfiguration) async {
        guard let current = item(for: id), endedByID[id] == nil, !promotingIDs.contains(id) else { return }
        let draft = draftsByID[id] ?? SideChatDraft()
        let trimmed = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !draft.attachments.isEmpty else { return }

        let clientMessageID = "sc-ios-\(UUID().uuidString.lowercased())"
        stageOptimisticSend(id: id, current: current, trimmed: trimmed, attachments: draft.attachments, clientMessageID: clientMessageID)
        let currentSlot = SideChatSendSlot()
        let previousSlot = sendSlotByID[id]
        sendSlotByID[id] = currentSlot
        await previousSlot?.wait()
        defer { finishSendSlot(currentSlot, for: id) }

        guard let latest = item(for: id), endedByID[id] == nil else { return }
        do {
            let result = try await GatewayClient(configuration: configuration).sendSideChatInput(
                id: id, content: trimmed, attachments: draft.attachments,
                delivery: latest.isRunning ? "steer" : "next", clientMessageID: clientMessageID
            )
            mutateItem(id) { $0.status = "running"; $0.runId = result.runId; $0.clarification = nil; $0.expiresAt = nil }
            var progress = runProgress(for: id)
            progress.begin(result.runId)
            runProgressByID[id] = progress
            ensureRunStream(sideChatID: id, runID: result.runId, using: configuration)
        } catch {
            restoreFailedSend(id: id, draft: draft, clientMessageID: clientMessageID, error: error)
        }
    }

    private func stageOptimisticSend(
        id: String, current: SideChatView, trimmed: String, attachments: [MessageAttachment], clientMessageID: String
    ) {
        draftsByID[id] = SideChatDraft()
        errorByID.removeValue(forKey: id)
        sendInFlightByID[id, default: 0] += 1
        sendingIDs.insert(id)
        flushStream(for: id)
        sealLiveAssistants(for: id)
        rowsByID[id, default: []].append(TimelineMessage(
            id: clientMessageID, role: "user", text: trimmed, isPending: false,
            clientMessageID: clientMessageID, timestampMs: Int64(Date().timeIntervalSince1970 * 1000)
        ))
        if (current.preview ?? "").isEmpty {
            let previewSource = trimmed.isEmpty ? (attachments.first?.name ?? "") : trimmed
            if !previewSource.isEmpty {
                mutateItem(id) { $0.preview = String(previewSource.prefix(80)) }
            }
        }
    }

    private func restoreFailedSend(id: String, draft: SideChatDraft, clientMessageID: String, error: Error) {
        let existing = draftsByID[id] ?? SideChatDraft()
        let restoredText = existing.text.isEmpty ? draft.text : "\(draft.text)\n\(existing.text)"
        draftsByID[id] = SideChatDraft(text: restoredText, attachments: draft.attachments + existing.attachments)
        rowsByID[id]?.removeAll { $0.id == clientMessageID }
        handleMutationError(id, error: error)
    }

    private func sealLiveAssistants(for id: String) {
        guard var current = rowsByID[id] else { return }
        for index in current.indices where current[index].role == "assistant" && current[index].isPending && !current[index].text.isEmpty {
            current[index].answerConfirmed = true
            current[index].isPending = false
        }
        rowsByID[id] = current
    }

    private func finishSendSlot(_ slot: SideChatSendSlot, for id: String) {
        let remaining = max(0, (sendInFlightByID[id] ?? 1) - 1)
        if remaining == 0 {
            sendInFlightByID.removeValue(forKey: id)
            sendingIDs.remove(id)
        } else {
            sendInFlightByID[id] = remaining
        }
        if sendSlotByID[id] === slot {
            sendSlotByID.removeValue(forKey: id)
        }
        slot.finish()
    }

    func refreshDetail(_ id: String, using configuration: GatewayConfiguration) async {
        guard endedByID[id] == nil else { return }
        let client = GatewayClient(configuration: configuration)
        do {
            async let detailTask = client.fetchSideChat(id: id)
            async let messagesTask = client.fetchSideChatMessages(id: id)
            let (detail, wireMessages) = try await (detailTask, messagesTask)
            guard endedByID[id] == nil else { return }
            upsert(detail)
            flushStream(for: id)
            let previous = rowsByID[id] ?? []
            var saved = AssistantState.timeline(from: wireMessages, previous: previous)
            let buffer = streamBuffer(for: id)
            buffer.confirmSavedReplies(saved, visible: previous)
            buffer.confirm(Set(saved.filter { !$0.isPending }.map(\.id)))
            if detail.isRunning {
                let savedIDs = Set(saved.flatMap { [$0.id, $0.scrollID] })
                let retained = previous.filter { message in
                    !savedIDs.contains(message.id) && !savedIDs.contains(message.scrollID)
                        && (buffer.containsLive(message.id) || message.isPending)
                }
                saved.append(contentsOf: retained)
                var progress = runProgress(for: id)
                if let runID = detail.runId {
                    progress.begin(runID)
                    progress.restore(wireMessages)
                    runProgressByID[id] = progress
                    ensureRunStream(sideChatID: id, runID: runID, using: configuration)
                }
            } else {
                streamBuffersByID.removeValue(forKey: id)
                if runProgress(for: id).terminalStatus == nil {
                    runProgressByID.removeValue(forKey: id)
                }
            }
            rowsByID[id] = saved
            errorByID.removeValue(forKey: id)
        } catch {
            handleMutationError(id, error: error)
        }
    }
}

private extension SideChatStore {
    private func ensureRunStream(sideChatID: String, runID: String, using configuration: GatewayConfiguration) {
        if runTasks[sideChatID] != nil, runTaskRunIDs[sideChatID] == runID {
            return
        }
        runTasks[sideChatID]?.cancel()
        runTaskRunIDs[sideChatID] = runID
        let client = GatewayClient(configuration: configuration)
        runTasks[sideChatID] = Task { [weak self] in
            defer {
                Task { @MainActor [weak self] in
                    if self?.runTaskRunIDs[sideChatID] == runID {
                        self?.runTasks.removeValue(forKey: sideChatID)
                        self?.runTaskRunIDs.removeValue(forKey: sideChatID)
                    }
                }
            }
            do {
                for try await event in client.streamRun(runID: runID) {
                    guard !Task.isCancelled else { return }
                    await MainActor.run { [weak self] in
                        self?.applyStreamEvent(event, runID: runID, sideChatID: sideChatID, using: configuration)
                    }
                    if event.isTerminal {
                        break
                    }
                }
            } catch {
                if Task.isCancelled {
                    return
                }
            }
            guard !Task.isCancelled else { return }
            await self?.refreshDetail(sideChatID, using: configuration)
        }
    }

    private func syncHeartbeat(using configuration: GatewayConfiguration) {
        if activeItems.isEmpty {
            heartbeatTask?.cancel()
            heartbeatTask = nil
            return
        }
        guard heartbeatTask == nil else { return }
        heartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                guard let self, !Task.isCancelled else { break }
                if activeItems.isEmpty {
                    break
                }
                if sheetPresented, let id = openID, endedByID[id] == nil {
                    let client = GatewayClient(configuration: configuration)
                    do {
                        let updated = try await client.heartbeatSideChat(id: id)
                        upsert(updated)
                    } catch {
                        handleMutationError(id, error: error)
                    }
                } else {
                    await syncAll(using: configuration)
                }
            }
        }
    }
}
