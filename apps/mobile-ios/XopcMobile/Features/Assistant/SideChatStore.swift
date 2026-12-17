import Foundation
import Observation

@MainActor
@Observable
final class SideChatStore {
    static let shared = SideChatStore()

    var items: [SideChatView] = []
    var limit = 5
    var openID: String?
    var sheetPresented = false
    var quotaSheetPresented = false
    var quotaError: String?
    var isCreating = false
    var clockOffset: TimeInterval = 0

    var rowsByID: [String: [SideChatMessageRow]] = [:]
    var liveTextByID: [String: String] = [:]
    var draftsByID: [String: SideChatDraft] = [:]
    var endedByID: [String: SideChatEndedReason] = [:]
    var promotedConversationByID: [String: String] = [:]
    var unreadIDs: Set<String> = []
    var sendingIDs: Set<String> = []
    var stoppingIDs: Set<String> = []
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

    private var gatewayScope = ""
    private var runTasks: [String: Task<Void, Never>] = [:]
    private var runTaskRunIDs: [String: String] = [:]
    private var sendInFlightByID: [String: Int] = [:]
    private var sendSlotByID: [String: SideChatSendSlot] = [:]
    private var heartbeatTask: Task<Void, Never>?
    private var pendingCreateAfterQuota: (parentID: String, selections: [SideChatSelection])?
    private var isSyncing = false

    func reset() {
        heartbeatTask?.cancel()
        heartbeatTask = nil
        for task in runTasks.values {
            task.cancel()
        }
        runTasks.removeAll()
        runTaskRunIDs.removeAll()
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
        liveTextByID.removeAll()
        draftsByID.removeAll()
        endedByID.removeAll()
        promotedConversationByID.removeAll()
        unreadIDs.removeAll()
        sendingIDs.removeAll()
        stoppingIDs.removeAll()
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

    func rows(for id: String) -> [SideChatMessageRow] {
        var list = rowsByID[id] ?? []
        if let live = liveTextByID[id], !live.isEmpty {
            list.append(SideChatMessageRow(id: "live:\(id)", role: "assistant", text: live, isStreaming: true, timestamp: .now))
        }
        return list
    }

    func isEmpty(_ id: String) -> Bool {
        let hasRows = !(rowsByID[id]?.isEmpty ?? true)
        let hasLive = !(liveTextByID[id]?.isEmpty ?? true)
        let hasDraft = !(draftsByID[id]?.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        let activeItem = item(for: id)
        return !hasRows && !hasLive && !hasDraft && (activeItem?.messageCount ?? 0) == 0 && activeItem?.isRunning != true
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
        liveTextByID.removeValue(forKey: id)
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
        sendInFlightByID.removeValue(forKey: id)
        sendSlotByID.removeValue(forKey: id)?.finish()
        rowsByID.removeValue(forKey: id)
        liveTextByID.removeValue(forKey: id)
        draftsByID.removeValue(forKey: id)
        endedByID.removeValue(forKey: id)
        promotedConversationByID.removeValue(forKey: id)
        unreadIDs.remove(id)
        sendingIDs.remove(id)
        stoppingIDs.remove(id)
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
    private func convertWireMessages(_ messages: [WireMessage], sideChatID: String) -> [SideChatMessageRow] {
        var rows: [SideChatMessageRow] = []
        var indexByID: [String: Int] = [:]
        for (index, msg) in messages.enumerated() {
            guard msg.display != false, msg.metadata?.hiddenFromClient != true, msg.role == "user" || msg.role == "assistant" else { continue }
            let text: String = if msg.role == "assistant" {
                msg.answerText
            } else {
                switch msg.content {
                case let .text(raw): raw
                case let .blocks(blocks): blocks.compactMap(\.text).joined(separator: "\n")
                }
            }
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            let id = msg.metadata?.clientMessageId ?? msg.id ?? msg.messageId ?? "\(sideChatID):\(index)"
            let row = SideChatMessageRow(id: id, role: msg.role, text: text, timestamp: .now)
            if let existing = indexByID[id] {
                rows[existing] = row
            } else {
                indexByID[id] = rows.count
                rows.append(row)
            }
        }
        return rows
    }

    private func freezeLiveAssistantText(for id: String) {
        guard let live = liveTextByID.removeValue(forKey: id) else { return }
        let trimmed = live.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        rowsByID[id, default: []].append(
            SideChatMessageRow(id: "live-frozen-\(UUID().uuidString.lowercased())", role: "assistant", text: live, timestamp: .now)
        )
    }

    func sendMessage(id: String, using configuration: GatewayConfiguration) async {
        guard let current = item(for: id), endedByID[id] == nil else { return }
        let draftText = draftsByID[id]?.text ?? ""
        let trimmed = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }

        let clientMessageID = "sc-ios-\(UUID().uuidString.lowercased())"
        draftsByID[id] = SideChatDraft(text: "")
        errorByID.removeValue(forKey: id)
        sendInFlightByID[id, default: 0] += 1
        sendingIDs.insert(id)

        freezeLiveAssistantText(for: id)
        let optimistic = SideChatMessageRow(id: clientMessageID, role: "user", text: trimmed, timestamp: .now)
        rowsByID[id, default: []].append(optimistic)
        if (current.preview ?? "").isEmpty {
            mutateItem(id) { $0.preview = String(trimmed.prefix(80)) }
        }

        let previousSlot = sendSlotByID[id]
        let currentSlot = SideChatSendSlot()
        sendSlotByID[id] = currentSlot
        await previousSlot?.wait()
        defer {
            let remaining = max(0, (sendInFlightByID[id] ?? 1) - 1)
            sendInFlightByID[id] = remaining
            if remaining == 0 {
                sendInFlightByID.removeValue(forKey: id)
                sendingIDs.remove(id)
            }
            if sendSlotByID[id] === currentSlot {
                sendSlotByID.removeValue(forKey: id)
            }
            currentSlot.finish()
        }

        guard let latest = item(for: id), endedByID[id] == nil else { return }
        let isSteer = latest.isRunning
        let client = GatewayClient(configuration: configuration)
        do {
            let result = try await client.sendSideChatInput(
                id: id,
                content: trimmed,
                delivery: isSteer ? "steer" : "next",
                clientMessageID: clientMessageID
            )
            mutateItem(id) {
                $0.status = "running"
                $0.runId = result.runId
                $0.clarification = nil
                $0.expiresAt = nil
            }
            ensureRunStream(sideChatID: id, runID: result.runId, using: configuration)
        } catch {
            let existing = draftsByID[id]?.text ?? ""
            draftsByID[id] = SideChatDraft(text: existing.isEmpty ? draftText : "\(draftText)\n\(existing)")
            rowsByID[id]?.removeAll { $0.id == clientMessageID }
            handleMutationError(id, error: error)
        }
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
            rowsByID[id] = convertWireMessages(wireMessages, sideChatID: id)
            if !detail.isRunning {
                liveTextByID.removeValue(forKey: id)
            } else if let runID = detail.runId {
                ensureRunStream(sideChatID: id, runID: runID, using: configuration)
            }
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
                        self?.applyStreamEvent(event, sideChatID: sideChatID, using: configuration)
                    }
                    if event.isTerminal {
                        break
                    }
                }
            } catch {
                if Task.isCancelled { return }
                // Reconcile on disconnect via refreshDetail below.
            }
            guard !Task.isCancelled else { return }
            await self?.refreshDetail(sideChatID, using: configuration)
        }
    }

    private func applyStreamEvent(_ event: RunStreamEvent, sideChatID: String, using configuration: GatewayConfiguration) {
        if !(sheetPresented && openID == sideChatID) {
            unreadIDs.insert(sideChatID)
        }
        switch event.name {
        case "user_message":
            if let userMsg = event.userMessage {
                freezeLiveAssistantText(for: sideChatID)
                let cid = userMsg.clientMessageId
                if let cid, !cid.isEmpty,
                   rowsByID[sideChatID]?.contains(where: { $0.id == cid }) == true
                {
                    break
                }
                let trimmed = userMsg.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    let rowID = cid ?? "sc-steer-\(event.sequence)"
                    rowsByID[sideChatID, default: []].append(
                        SideChatMessageRow(id: rowID, role: "user", text: trimmed, timestamp: .now)
                    )
                }
            }
        case "assistant_delta":
            if let delta = event.delta {
                liveTextByID[sideChatID, default: ""] += delta
            }
        case "clarify_request":
            Task { await refreshDetail(sideChatID, using: configuration) }
        case "error":
            if let message = event.errorMessage, !message.isEmpty {
                errorByID[sideChatID] = message
            }
        case "run_end":
            mutateItem(sideChatID) {
                $0.status = "idle"
                $0.runId = nil
                $0.clarification = nil
            }
            liveTextByID.removeValue(forKey: sideChatID)
        default:
            break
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
