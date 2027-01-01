import Foundation
import Observation

// swiftlint:disable file_length

@MainActor
@Observable
// swiftlint:disable:next type_body_length
final class AssistantState {
    private(set) var agents: [AgentSummary] = []
    private(set) var selectedAgentID: String?
    private(set) var defaultAgentID: String?
    private(set) var unavailableConversationID: String?
    private(set) var isLoading = false
    private(set) var errorMessage: String?
    private(set) var historyConnectionError = false
    private var syncAfterHistoryFailure = false
    private var resolvingInitialHistory = false
    private(set) var messages: [TimelineMessage] = []
    private(set) var isLoadingHistory = false
    private(set) var historyBeforeCursor: String?
    private(set) var isLoadingOlderHistory = false
    private(set) var olderHistoryError = false
    var hasOlderHistory: Bool {
        historyBeforeCursor != nil
    }

    private(set) var isSending = false
    private(set) var isStopping = false
    private(set) var runID: String?
    private(set) var musicJobsRevision = 0
    private(set) var suggestionRevision = 0
    private(set) var nextTurnSuggestion: NextTurnSuggestion?
    private var suggestionGateway: GatewayConfiguration?
    private var consumedPrediction: String?

    private(set) var contextSummary: ConversationContextSummary?
    private(set) var isLoadingContext = false
    private(set) var contextError: String?
    private(set) var runProgress = AssistantRunProgress()
    private var clarificationAttempt: (id: String, command: ClarificationResponseCommand)?
    private(set) var clarification: ClarificationRequest?
    private(set) var clarificationError: String?
    private(set) var isRespondingToClarification = false
    private(set) var secretRequests: [SecretRequestView] = []
    private(set) var secretRequestErrors: [String: String] = [:]
    private(set) var submittingSecretRequestIDs: Set<String> = []
    private(set) var browserInputForms: [BrowserInputFormView] = []
    private(set) var browserTakeovers: [BrowserTakeoverView] = []
    var chatScheduleState: ChatScheduleStatePayload?
    var chatScheduleBusy = false
    var chatScheduleNotice: String?
    var chatScheduleError: String?
    @ObservationIgnored var chatScheduleGeneration = 0
    private struct CachedConversationSnapshot {
        let scope: String
        let conversationID: String
        let transcriptID: String?
        let messages: [TimelineMessage]
        let historySeq: Int?
        let historyBeforeCursor: String?
        let handoffFrom: SessionHandoffFromMeta?
        let handoffs: [SessionHandoffLinkMeta]
    }

    private static let maxWarmSnapshots = 5
    private static let maxWarmSnapshotRows = 400

    private var loadedConversationID: String?
    private var loadedTranscriptID: String?
    @ObservationIgnored private var loadedCacheScope = ""
    @ObservationIgnored private var recentSnapshots: [CachedConversationSnapshot] = []
    private(set) var loadedHistorySeq: Int?
    private(set) var handoffFrom: SessionHandoffFromMeta?
    private(set) var handoffs: [SessionHandoffLinkMeta] = []

    var pendingSecretRequests: [SecretRequestView] {
        secretRequests.filter(\.isPending)
    }

    var activePendingSecretRequest: SecretRequestView? {
        pendingSecretRequests.first
    }

    var answeredSecretRequests: [SecretRequestView] {
        secretRequests.filter { !$0.isPending }
    }

    var activeBrowserInputForms: [BrowserInputFormView] {
        browserInputForms.filter(\.isActive)
    }

    var activeBrowserTakeovers: [BrowserTakeoverView] {
        browserTakeovers.filter(\.isOpen)
    }

    var hasActiveBrowserInteraction: Bool {
        !activeBrowserInputForms.isEmpty || !activeBrowserTakeovers.isEmpty
    }

    var hasBrowserInteractions: Bool {
        !browserInputForms.isEmpty || !browserTakeovers.isEmpty
    }

    fileprivate struct SendDraft: Equatable {
        let conversationID: String
        let content: String
        let attachments: [MessageAttachment]
        let references: [ContextReference]
        let replyTo: ComposerReplyDraft?
    }

    @MainActor
    fileprivate final class SendSlot {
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

    @ObservationIgnored private var sendInFlightByConversation: [String: Int] = [:]
    @ObservationIgnored private var sendQueueTailByConversation: [String: SendSlot] = [:]
    @ObservationIgnored private var failedSend: (id: String, draft: SendDraft)?

    private func syncIsSendingForLoadedConversation() {
        let count = loadedConversationID.flatMap { sendInFlightByConversation[$0] } ?? 0
        isSending = count > 0
    }

    func historyTranscriptID(for conversation: ConversationSelection?) -> String? {
        loadedConversationID == conversation?.id ? loadedTranscriptID ?? conversation?.transcriptId : conversation?.transcriptId
    }

    private var historyGeneration = 0
    private var contextGeneration = 0
    @ObservationIgnored private var secretRequestGeneration = 0
    @ObservationIgnored private nonisolated(unsafe) var secretRequestPollTask: Task<Void, Never>?
    @ObservationIgnored private var secretRequestPollConversationID: String?
    @ObservationIgnored private var secretRequestPollNonce = 0
    @ObservationIgnored private nonisolated(unsafe) var secretRequestReconcileTask: Task<Void, Never>?
    @ObservationIgnored private var secretRequestReconcileNonce = 0
    @ObservationIgnored var secretRequestPollInterval: Duration = .milliseconds(3500)
    @ObservationIgnored private var browserInteractionGeneration = 0
    @ObservationIgnored private nonisolated(unsafe) var browserInteractionPollTask: Task<Void, Never>?
    @ObservationIgnored private var browserInteractionPollConversationID: String?
    @ObservationIgnored private var browserInteractionPollNonce = 0
    @ObservationIgnored var browserInteractionPollInterval: Duration = .seconds(4)
    private var runObservation: Task<Void, Never>?
    private var runGeneration = 0
    private var isForeground = true
    @ObservationIgnored private let streamBuffer = ChatStreamBuffer()
    @ObservationIgnored private var streamCommit: Task<Void, Never>?
    @ObservationIgnored private var streamGap = false

    deinit {
        secretRequestPollTask?.cancel()
        secretRequestReconcileTask?.cancel()
        browserInteractionPollTask?.cancel()
    }

    func load(using gateway: any GatewayServing) async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }

        do {
            let catalog = try await gateway.fetchAgents()
            guard !Task.isCancelled else { return }
            agents = catalog.agents
            defaultAgentID = catalog.defaultId
            if !agents.contains(where: { $0.id == selectedAgentID }) {
                selectedAgentID = catalog.defaultId
            }
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            errorMessage = error.localizedDescription
        }
    }

    private func saveCurrentSnapshotToWarmCache() {
        guard let conversationID = loadedConversationID,
              !conversationID.isEmpty,
              unavailableConversationID != conversationID
        else { return }
        let committed = messages.filter { !$0.isPending }
        guard !committed.isEmpty, committed.count <= Self.maxWarmSnapshotRows else { return }
        let snapshot = CachedConversationSnapshot(
            scope: loadedCacheScope,
            conversationID: conversationID,
            transcriptID: loadedTranscriptID,
            messages: committed,
            historySeq: loadedHistorySeq,
            historyBeforeCursor: historyBeforeCursor,
            handoffFrom: handoffFrom,
            handoffs: handoffs
        )
        recentSnapshots.removeAll { $0.scope == loadedCacheScope && $0.conversationID == conversationID }
        recentSnapshots.append(snapshot)
        var totalRows = recentSnapshots.reduce(0) { $0 + $1.messages.count }
        while recentSnapshots.count > Self.maxWarmSnapshots
            || (recentSnapshots.count > 1 && totalRows > Self.maxWarmSnapshotRows)
        {
            totalRows -= recentSnapshots.removeFirst().messages.count
        }
    }

    private func evictWarmSnapshot(conversationID: String, scope: String) {
        recentSnapshots.removeAll { $0.scope == scope && $0.conversationID == conversationID }
    }

    private func restoreWarmSnapshot(for conversation: ConversationSelection, scope: String) -> Bool {
        guard let index = recentSnapshots.firstIndex(where: { snapshot in
            snapshot.scope == scope
                && snapshot.conversationID == conversation.id
                && (conversation.transcriptId == nil || snapshot.transcriptID == conversation.transcriptId)
        }) else { return false }
        let snapshot = recentSnapshots.remove(at: index)
        recentSnapshots.append(snapshot)
        loadedTranscriptID = snapshot.transcriptID ?? conversation.transcriptId
        messages = snapshot.messages
        loadedHistorySeq = snapshot.historySeq
        historyBeforeCursor = snapshot.historyBeforeCursor
        handoffFrom = snapshot.handoffFrom
        handoffs = snapshot.handoffs
        return true
    }

    private func prepareConversation(_ conversation: ConversationSelection?, scope: String) {
        saveCurrentSnapshotToWarmCache()
        runID = nil
        isSending = false
        loadedConversationID = conversation?.id
        loadedTranscriptID = conversation?.transcriptId
        loadedCacheScope = scope
        loadedHistorySeq = nil
        historyBeforeCursor = nil
        isLoadingOlderHistory = false
        olderHistoryError = false
        handoffFrom = nil
        handoffs = []
        contextGeneration += 1
        messages = []
        failedSend = nil
        nextTurnSuggestion = nil
        streamBuffer.reset()
        streamGap = false
        runProgress = AssistantRunProgress()
        errorMessage = nil
        historyConnectionError = false
        syncAfterHistoryFailure = false
        resolvingInitialHistory = false
        contextSummary = nil
        contextError = nil
        clarification = nil
        clarificationError = nil
        cancelSecretRequestPolling()
        cancelSecretRequestReconciliation()
        secretRequestGeneration += 1
        secretRequests = []
        secretRequestErrors = [:]
        submittingSecretRequestIDs = []
        cancelBrowserInteractionPolling()
        browserInteractionGeneration += 1
        browserInputForms = []
        browserTakeovers = []
        chatScheduleGeneration += 1
        chatScheduleState = nil
        chatScheduleBusy = false
        chatScheduleNotice = nil
        chatScheduleError = nil
        syncIsSendingForLoadedConversation()
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    func loadConversation(_ conversation: ConversationSelection?, using gateway: any GatewayServing) async {
        let wasForeground = isForeground
        if let conversation,
           wasForeground,
           !conversation.isDraft,
           conversation.id == loadedConversationID,
           loadedCacheScope == gateway.historyCacheScope,
           conversation.transcriptId == nil || conversation.transcriptId == loadedTranscriptID,
           !messages.isEmpty,
           isSending || runObservation != nil || runID != nil
        {
            return
        }
        isForeground = true
        unavailableConversationID = nil
        historyGeneration += 1
        let generation = historyGeneration
        isLoadingHistory = false
        resolvingInitialHistory = false
        syncAfterHistoryFailure = false
        if let conversation,
           !conversation.isDraft,
           conversation.id == loadedConversationID,
           loadedCacheScope == gateway.historyCacheScope,
           conversation.transcriptId == nil || conversation.transcriptId == loadedTranscriptID,
           !messages.isEmpty
        {
            await resumeConversation(conversation, using: gateway)
            guard generation == historyGeneration, !Task.isCancelled, unavailableConversationID == nil else { return }
            await refreshSecondaryState(for: conversation, using: gateway)
            return
        }
        cancelRunObservation()
        let cacheScope = gateway.historyCacheScope
        prepareConversation(conversation, scope: cacheScope)
        guard let conversation, !conversation.isDraft else { return }
        let restoredFromWarmCache = restoreWarmSnapshot(for: conversation, scope: cacheScope)
        isLoadingHistory = !restoredFromWarmCache
        resolvingInitialHistory = true
        defer {
            if generation == historyGeneration {
                isLoadingHistory = false
                syncAfterHistoryFailure = false
                resolvingInitialHistory = false
            }
        }
        do {
            if !restoredFromWarmCache,
               let cached = await gateway.cachedHistory(conversationID: conversation.id)
            {
                guard generation == historyGeneration, !Task.isCancelled else { return }
                let cachedProjected = await projectHistory(cached)
                guard generation == historyGeneration, !Task.isCancelled else { return }
                loadedTranscriptID = cached.session.transcriptId ?? conversation.transcriptId
                messages = cachedProjected
                loadedHistorySeq = cached.pagination.revision
                historyBeforeCursor = cached.pagination.hasMore ? cached.pagination.nextBeforeCursor : nil
                handoffFrom = cached.session.customData?.handoffFrom
                handoffs = cached.session.customData?.handoffs ?? []
                isLoadingHistory = false
            }
            let history = try await gateway.fetchHistory(conversationID: conversation.id)
            guard generation == historyGeneration, !Task.isCancelled else { return }
            let projected = await projectHistory(history)
            guard generation == historyGeneration, !Task.isCancelled else { return }
            loadedTranscriptID = history.session.transcriptId ?? conversation.transcriptId
            messages = projected
            loadedHistorySeq = history.pagination.revision
            historyBeforeCursor = history.pagination.hasMore ? history.pagination.nextBeforeCursor : nil
            olderHistoryError = false
            handoffFrom = history.session.customData?.handoffFrom
            handoffs = history.session.customData?.handoffs ?? []
            saveCurrentSnapshotToWarmCache()
            isLoadingHistory = false
            let run = try await gateway.fetchActiveRun(conversationID: conversation.id)
            guard generation == historyGeneration, !Task.isCancelled else { return }
            resolvingInitialHistory = false
            runID = run.active ? run.runId : nil
            if let runID {
                runProgress.begin(runID); runProgress.restore(history.session.messages)
            }
            if runID != nil {
                startFollowing(conversation, using: gateway)
            }
            await refreshSecondaryState(for: conversation, using: gateway)
        } catch is CancellationError {
            return
        } catch {
            guard generation == historyGeneration, !Task.isCancelled else { return }
            reportHistoryFailure(error, conversationID: conversation.id)
            if historyConnectionError, syncAfterHistoryFailure {
                syncAfterHistoryFailure = false
                isLoadingHistory = false
                resolvingInitialHistory = false
                await synchronizeAfterConnection(conversation, using: gateway)
            }
        }
    }

    private func refreshSecondaryState(
        for conversation: ConversationSelection,
        using gateway: any GatewayServing,
        includeContext: Bool = true,
        includeClarification: Bool = true
    ) async {
        await withTaskGroup(of: Void.self) { group in
            if includeContext {
                group.addTask { await self.loadContext(for: conversation, using: gateway) }
            }
            if includeClarification {
                group.addTask { await self.refreshClarification(for: conversation, using: gateway) }
            }
            group.addTask {
                await self.refreshSecretRequests(for: conversation, using: gateway, reconcileTransition: false)
            }
            group.addTask { await self.refreshBrowserInteractions(for: conversation, using: gateway) }
            group.addTask { await self.refreshChatSchedule(for: conversation, using: gateway) }
        }
    }

    private func reportHistoryFailure(_ error: Error, conversationID: String) {
        if case .http(statusCode: 404, message: _) = error as? GatewayClientError {
            unavailableConversationID = conversationID
            messages = []
            runID = nil
            evictWarmSnapshot(conversationID: conversationID, scope: loadedCacheScope)
        }
        historyConnectionError = isChatConnectionError(error)
        errorMessage = historyConnectionError ? nil : error.localizedDescription
    }

    private func isChatConnectionError(_ error: Error) -> Bool {
        if let error = error as? GatewayClientError {
            return error.isConnectionInterruption
        }
        guard let error = error as? URLError else { return false }
        return [.notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotFindHost,
                .cannotConnectToHost, .dnsLookupFailed].contains(error.code)
    }

    func synchronizeAfterConnection(_ conversation: ConversationSelection, using gateway: any GatewayServing) async {
        guard loadedConversationID == conversation.id, !conversation.isDraft else { return }
        if resolvingInitialHistory {
            syncAfterHistoryFailure = true
            return
        }
        historyConnectionError = false
        if runID != nil, runObservation != nil {
            // The active stream owns its replay cursor through a reconnect.
            await refreshHistory(conversation, using: gateway, retainLive: true)
            await refreshSecondaryState(
                for: conversation,
                using: gateway,
                includeContext: false,
                includeClarification: false
            )
        } else {
            await resumeConversation(conversation, using: gateway)
        }
    }

    func isCurrentConversation(_ id: String) -> Bool {
        loadedConversationID == id
    }

    func refreshUnreadHistory(_ conversation: ConversationSelection, using gateway: any GatewayServing) async {
        guard isCurrentConversation(conversation.id), !isLoadingHistory else { return }
        await refreshHistory(conversation, using: gateway, retainLive: true)
    }

    struct PreparedSend {
        fileprivate let conversation: ConversationSelection
        fileprivate let input: SendDraft
        fileprivate let optimisticID: String
        fileprivate let previousSend: SendSlot?
        fileprivate let currentSlot: SendSlot
    }

    func prepareSend(
        _ text: String,
        attachments: [MessageAttachment] = [],
        references: [ContextReference] = [],
        replyTo: ComposerReplyDraft? = nil,
        to conversation: ConversationSelection,
        onEnqueued: ((String) -> Void)? = nil
    ) -> PreparedSend? {
        let content = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty || !attachments.isEmpty || !references.isEmpty,
              loadedConversationID == nil || loadedConversationID == conversation.id else { return nil }
        if conversation.isDraft {
            loadedConversationID = conversation.id
        }
        sendInFlightByConversation[conversation.id, default: 0] += 1
        syncIsSendingForLoadedConversation()
        errorMessage = nil
        clarification = nil
        clarificationError = nil
        nextTurnSuggestion = nil
        if runID == nil {
            runProgress = AssistantRunProgress()
        }
        let input = SendDraft(conversationID: conversation.id, content: content, attachments: attachments,
                              references: references, replyTo: replyTo)
        let retryID = failedSend.flatMap { $0.draft == input ? $0.id : nil }
        let optimisticID = retryID ?? UUID().uuidString.lowercased()
        failedSend = nil
        let optimisticText = content.isEmpty
            ? Self.payloadSummary(attachments: attachments, references: references)
            : content
        enqueueOptimisticMessage(
            id: optimisticID,
            text: optimisticText,
            replyTo: replyTo?.optimisticReplyTo,
            retry: retryID != nil,
            onEnqueued: onEnqueued
        )

        let previousSend = sendQueueTailByConversation[conversation.id]
        let currentSlot = SendSlot()
        sendQueueTailByConversation[conversation.id] = currentSlot
        return PreparedSend(
            conversation: conversation,
            input: input,
            optimisticID: optimisticID,
            previousSend: previousSend,
            currentSlot: currentSlot
        )
    }

    func deliverPreparedSend(
        _ prepared: PreparedSend,
        using gateway: any GatewayServing,
        onMaterialized: ((ConversationSelection) -> Void)? = nil,
        onInterrupted: ((String) -> Bool)? = nil
    ) async -> ConversationSelection? {
        let conversation = prepared.conversation
        let input = prepared.input
        let optimisticID = prepared.optimisticID
        let currentSlot = prepared.currentSlot
        await prepared.previousSend?.wait()

        let effectiveConversation = materializeQueuedDraft(conversation)

        let materialized: ConversationSelection
        var followTask: Task<Void, Never>?
        do {
            defer {
                finishSendSlot(currentSlot, conversationID: conversation.id)
            }
            let result = try await gateway.sendMessage(
                input.content,
                attachments: input.attachments,
                references: input.references,
                replyTo: input.replyTo?.command,
                to: effectiveConversation,
                clientMessageID: optimisticID
            )
            materialized = effectiveConversation.materialized(transcriptId: result.receipt.transcriptId)
            guard loadedConversationID == conversation.id else { return materialized }
            loadedTranscriptID = result.receipt.transcriptId
            if let index = messages.firstIndex(where: { $0.id == optimisticID || $0.clientMessageID == optimisticID }) {
                messages[index].isPending = false
                messages[index].isFailed = false
            }
            let activeRunID = result.inputState.activeRunId
            if let activeRunID, activeRunID == runID, runObservation != nil {
                onMaterialized?(materialized)
                await refreshSecretRequests(for: materialized, using: gateway, reconcileTransition: false)
                return materialized
            }
            runID = activeRunID
            if runID != nil, isForeground {
                followTask = startFollowing(materialized, using: gateway)
            }
            onMaterialized?(materialized)
        } catch is CancellationError {
            return nil
        } catch {
            return recoverSendFailure(error, id: optimisticID, draft: input, conversation: effectiveConversation, onInterrupted: onInterrupted)
        }
        if let followTask {
            await followTask.value
        } else {
            await followRun(of: materialized, using: gateway)
        }
        return materialized
    }

    func send(
        _ text: String,
        attachments: [MessageAttachment] = [],
        references: [ContextReference] = [],
        replyTo: ComposerReplyDraft? = nil,
        to conversation: ConversationSelection,
        using gateway: any GatewayServing,
        onMaterialized: ((ConversationSelection) -> Void)? = nil,
        onInterrupted: ((String) -> Bool)? = nil,
        onEnqueued: ((String) -> Void)? = nil
    ) async -> ConversationSelection? {
        guard let prepared = prepareSend(
            text,
            attachments: attachments,
            references: references,
            replyTo: replyTo,
            to: conversation,
            onEnqueued: onEnqueued
        ) else { return nil }
        return await deliverPreparedSend(
            prepared,
            using: gateway,
            onMaterialized: onMaterialized,
            onInterrupted: onInterrupted
        )
    }

    private func materializeQueuedDraft(_ conversation: ConversationSelection) -> ConversationSelection {
        guard conversation.isDraft, loadedConversationID == conversation.id,
              let transcriptID = loadedTranscriptID, !transcriptID.isEmpty else { return conversation }
        return conversation.materialized(transcriptId: transcriptID)
    }

    private func finishSendSlot(_ slot: SendSlot, conversationID: String) {
        let remaining = max(0, (sendInFlightByConversation[conversationID] ?? 1) - 1)
        if remaining == 0 {
            sendInFlightByConversation.removeValue(forKey: conversationID)
        } else {
            sendInFlightByConversation[conversationID] = remaining
        }
        if sendQueueTailByConversation[conversationID] === slot {
            sendQueueTailByConversation.removeValue(forKey: conversationID)
        }
        syncIsSendingForLoadedConversation()
        slot.finish()
    }

    private func recoverSendFailure(
        _ error: Error,
        id: String,
        draft: SendDraft,
        conversation: ConversationSelection,
        onInterrupted: ((String) -> Bool)?
    ) -> ConversationSelection? {
        if isChatConnectionError(error), onInterrupted?(id) == true {
            messages.removeAll { $0.id == id }
            return conversation
        }
        guard loadedConversationID == conversation.id else { return nil }
        failedSend = (id, draft)
        if let index = messages.firstIndex(where: { $0.id == id }) {
            messages[index].isPending = false
            messages[index].isFailed = true
        }
        errorMessage = error.localizedDescription
        return nil
    }

    private func enqueueOptimisticMessage(
        id: String,
        text: String,
        replyTo: MessageReplyTo?,
        retry: Bool,
        onEnqueued: ((String) -> Void)?
    ) {
        if retry, let index = messages.firstIndex(where: { $0.scrollID == id }) {
            messages[index].isPending = true
            messages[index].isFailed = false
            messages[index].replyTo = replyTo ?? messages[index].replyTo
        } else {
            onEnqueued?(id)
            let timestampMs = max(Int64(Date().timeIntervalSince1970 * 1000), messages.compactMap(\.timestampMs).max() ?? 0)
            messages.append(.init(id: id, role: "user", text: text, isPending: true,
                                  turnId: nil, replyTo: replyTo, clientMessageID: id, timestampMs: timestampMs))
        }
    }

    func pauseConversation() {
        isForeground = false
        cancelSecretRequestPolling()
        cancelSecretRequestReconciliation()
        cancelBrowserInteractionPolling()
        cancelRunObservation()
    }

    private func cancelRunObservation() {
        flushStream()
        isStopping = false
        runGeneration += 1
        runObservation?.cancel()
        runObservation = nil
    }

    func resumeConversation(_ conversation: ConversationSelection, using gateway: any GatewayServing) async {
        guard loadedConversationID == conversation.id, !conversation.isDraft else { return }
        isForeground = true
        // Sending an input owns its initial subscription until its receipt arrives.
        guard !isSending || runID != nil else { return }
        cancelRunObservation()
        let generation = runGeneration
        do {
            let run = try await gateway.fetchActiveRun(conversationID: conversation.id)
            guard loadedConversationID == conversation.id, generation == runGeneration, !Task.isCancelled else { return }
            runID = run.active ? run.runId : nil
            await refreshHistory(conversation, using: gateway, retainLive: run.active)
            guard loadedConversationID == conversation.id, generation == runGeneration, !Task.isCancelled else { return }
            await refreshSecondaryState(
                for: conversation,
                using: gateway,
                includeContext: false,
                includeClarification: false
            )
            if runID != nil {
                startFollowing(conversation, using: gateway)
            }
        } catch is CancellationError { return }
        catch {
            guard loadedConversationID == conversation.id, generation == runGeneration, !Task.isCancelled else { return }
            reportHistoryFailure(error, conversationID: conversation.id)
            // A transient REST failure must not disable the existing run's reconnect loop.
            if runID != nil {
                startFollowing(conversation, using: gateway)
            }
        }
    }

    @discardableResult
    private func startFollowing(_ conversation: ConversationSelection, using gateway: any GatewayServing) -> Task<Void, Never> {
        cancelRunObservation()
        let generation = runGeneration
        let observation = Task<Void, Never> { [weak self] in
            guard let self else { return }
            await observeRun(conversation, using: gateway, generation: generation)
        }
        runObservation = observation
        return observation
    }

    private func followRun(of conversation: ConversationSelection, using gateway: any GatewayServing) async {
        if runID == nil {
            let activeRunID = await findActiveRun(in: conversation, using: gateway)
            guard loadedConversationID == conversation.id, !Task.isCancelled else { return }
            runID = activeRunID
        }
        guard loadedConversationID == conversation.id, !Task.isCancelled, isForeground else { return }
        guard runID != nil else { await reload(conversation, using: gateway); return }
        await startFollowing(conversation, using: gateway).value
    }

    private func observeRun(_ conversation: ConversationSelection, using gateway: any GatewayServing, generation: Int) async {
        while isObserving(conversation, generation: generation) {
            guard let activeRunID = runID else { return }
            do {
                if try await consumeRun(activeRunID, in: conversation, using: gateway, generation: generation) {
                    return
                }
            } catch is CancellationError { return }
            catch { /* Reconcile and reconnect the active run after transport loss. */ }
            do {
                let run = try await gateway.fetchActiveRun(conversationID: conversation.id)
                guard isObserving(conversation, generation: generation) else { return }
                runID = run.active ? run.runId : nil
                await refreshHistory(conversation, using: gateway, retainLive: run.active)
                if !run.active {
                    isStopping = false
                    return
                }
                try await Task.sleep(for: .seconds(1))
            } catch is CancellationError { return }
            catch { await waitAfterFailure(error, in: conversation, generation: generation) }
        }
    }

    private func waitAfterFailure(_ error: Error, in conversation: ConversationSelection, generation: Int) async {
        guard isObserving(conversation, generation: generation) else { return }
        if isChatConnectionError(error) {
            reportHistoryFailure(error, conversationID: conversation.id)
        } else {
            errorMessage = error.localizedDescription
        }
        try? await Task.sleep(for: .seconds(2))
    }

    private func isObserving(_ conversation: ConversationSelection, generation: Int) -> Bool {
        !Task.isCancelled && loadedConversationID == conversation.id && generation == runGeneration
    }

    private func consumeRun(_ activeRunID: String, in conversation: ConversationSelection,
                            using gateway: any GatewayServing, generation: Int) async throws -> Bool
    {
        for try await event in gateway.streamRun(runID: activeRunID) {
            guard isObserving(conversation, generation: generation) else { return true }
            apply(event, runID: activeRunID)
            if streamGap {
                streamGap = false
                throw GatewayClientError.server("实时事件中断，正在恢复历史记录")
            }
            if event.name == "clarify_request" {
                await refreshClarification(for: conversation, using: gateway)
            }
            if event.name == "secret_request" {
                await refreshSecretRequests(for: conversation, using: gateway, reconcileTransition: false)
            }
            await applyBrowserInteraction(event, for: conversation, using: gateway)
            if event.name == "tool_end",
               let toolName = event.toolName?.lowercased(),
               toolName.contains("browser_request_input") || toolName.contains("browser_takeover")
            {
                await refreshBrowserInteractions(for: conversation, using: gateway)
            }
            if event.isTerminal {
                await reload(conversation, using: gateway); return true
            }
        }
        return false
    }

    // swiftlint:disable:next cyclomatic_complexity function_body_length
    private func refreshHistory(_ conversation: ConversationSelection, using gateway: any GatewayServing, retainLive: Bool) async {
        let generation = runGeneration
        do {
            let history = try await gateway.fetchHistory(conversationID: conversation.id)
            guard isObserving(conversation, generation: generation) else { return }
            flushStream()
            var saved = await projectHistory(history)
            guard isObserving(conversation, generation: generation) else { return }
            let nextTranscriptID = history.session.transcriptId ?? loadedTranscriptID
            if loadedTranscriptID != nextTranscriptID {
                loadedTranscriptID = nextTranscriptID
            }
            if retainLive {
                for index in saved.indices where streamBuffer.containsLive(saved[index].id) {
                    saved[index].isPending = true
                }
            }
            mergeSavedRichUI(into: &saved)
            if let runID {
                runProgress.begin(runID)
            }
            runProgress.restore(history.session.messages)
            streamBuffer.confirmSavedReplies(saved, visible: messages)
            let live = retainedLiveMessages(saved: saved, retainLive: retainLive)
            streamBuffer.confirm(Set(saved.filter { !$0.isPending }.map(\.id)))
            let savedIDs = Set(saved.map(\.id))
            let preservedOlder: [TimelineMessage] = if let firstSavedID = saved.first?.id,
                                                       let splitIndex = messages.firstIndex(where: { $0.id == firstSavedID }),
                                                       splitIndex > 0
            {
                messages[..<splitIndex].filter { !$0.isPending && !savedIDs.contains($0.id) }
            } else {
                []
            }
            let nextMessages = preservedOlder + saved + live
            if messages != nextMessages {
                messages = nextMessages
            }
            if loadedHistorySeq != history.pagination.revision {
                loadedHistorySeq = history.pagination.revision
            }
            if preservedOlder.isEmpty {
                let nextBeforeCursor = history.pagination.hasMore ? history.pagination.nextBeforeCursor : nil
                if historyBeforeCursor != nextBeforeCursor {
                    historyBeforeCursor = nextBeforeCursor
                }
            }
            let nextHandoffFrom = history.session.customData?.handoffFrom
            if handoffFrom != nextHandoffFrom {
                handoffFrom = nextHandoffFrom
            }
            let nextHandoffs = history.session.customData?.handoffs ?? []
            if handoffs != nextHandoffs {
                handoffs = nextHandoffs
            }
            saveCurrentSnapshotToWarmCache()
            if errorMessage != nil {
                errorMessage = nil
            }
            if historyConnectionError {
                historyConnectionError = false
            }
        } catch is CancellationError { return }
        catch {
            guard loadedConversationID == conversation.id, generation == runGeneration, !Task.isCancelled else { return }
            reportHistoryFailure(error, conversationID: conversation.id)
        }
    }

    private func isActiveOlderHistoryLoad(generation: Int, conversationID: String, before: String) -> Bool {
        generation == historyGeneration
            && loadedConversationID == conversationID
            && historyBeforeCursor == before
            && !Task.isCancelled
    }

    func loadOlderHistory(using gateway: any GatewayServing) async {
        guard !isLoadingHistory, !isLoadingOlderHistory,
              let conversationID = loadedConversationID,
              let before = historyBeforeCursor, !before.isEmpty
        else { return }
        let generation = historyGeneration
        let expectedTranscriptID = loadedTranscriptID
        isLoadingOlderHistory = true
        olderHistoryError = false
        defer {
            if generation == historyGeneration {
                isLoadingOlderHistory = false
            }
        }
        do {
            let older = try await gateway.fetchOlderHistory(conversationID: conversationID, before: before)
            guard isActiveOlderHistoryLoad(generation: generation, conversationID: conversationID, before: before) else { return }
            let invalidPage = (expectedTranscriptID != nil && older.session.transcriptId != nil
                && older.session.transcriptId != expectedTranscriptID) || older.pagination.nextBeforeCursor == before
            if invalidPage {
                olderHistoryError = true
                return
            }
            let projected = await projectHistory(older)
            guard isActiveOlderHistoryLoad(generation: generation, conversationID: conversationID, before: before) else { return }
            var seen = Set(messages.map(\.id))
            let filtered = projected.filter { seen.insert($0.id).inserted }
            messages = filtered + messages
            historyBeforeCursor = older.pagination.hasMore ? older.pagination.nextBeforeCursor : nil
            olderHistoryError = false
            saveCurrentSnapshotToWarmCache()
            await Task.yield()
        } catch is CancellationError {
            return
        } catch {
            if isActiveOlderHistoryLoad(generation: generation, conversationID: conversationID, before: before) {
                olderHistoryError = true
            }
        }
    }

    func flushStream() {
        streamCommit?.cancel(); streamCommit = nil
        if streamBuffer.hasPending {
            streamBuffer.drain(into: &messages)
        }
    }

    func apply(_ event: RunStreamEvent, runID: String) {
        if event.name == "tool_end", event.toolName == "music_generation", event.status == "success" {
            musicJobsRevision += 1
        }
        runProgress.begin(runID)
        runProgress.apply(event)
        if event.name != "assistant_delta" {
            flushStream()
        }
        applyA2uiSurfaces(event.a2uiSurfaces, runID: runID)
        applyChatPreviews(event.chatPreviews, runID: runID)
        applyMcpAppSurfaces(event.mcpAppSurfaces, runID: runID)
        if event.isTerminal {
            runProgress.status = event.name == "error" ? "error" : event.status ?? "success"
            streamGap = false
            messages = streamBuffer.finish(messages)
            self.runID = nil
            isStopping = false
        }
        if event.name == "error" {
            errorMessage = event.errorMessage ?? AppLocalization.resolve("助手执行失败")
            return
        }
        if event.name == "user_message", let userMsg = event.userMessage {
            applyStreamUserMessage(userMsg, runID: runID, sequence: event.sequence)
            return
        }
        handleMessageEnd(event, runID: runID)
        guard event.name == "assistant_delta" else { return }
        applyAssistantDelta(event, runID: runID)
    }

    private func applyAssistantDelta(_ event: RunStreamEvent, runID: String) {
        let isConversationSurface = event.textSurface == "conversation" || runProgress.textSurface == "conversation"
        if isConversationSurface, let deltaID = event.messageId, !deltaID.isEmpty,
           messages.last?.id != deltaID || messages.last?.conversationSurface != true
        {
            let lastUserIndex = messages.lastIndex(where: { $0.role == "user" }) ?? -1
            messages = messages.enumerated().compactMap { index, msg in
                if index > lastUserIndex,
                   msg.role == "assistant", msg.turnId == runID,
                   msg.conversationSurface, !msg.answerConfirmed, msg.id != deltaID
                {
                    return nil
                }
                return msg
            }
        }
        let result = streamBuffer.append(event, runID: runID, visible: messages, conversationSurface: isConversationSurface)
        if result == "gap" {
            streamGap = true
        }
        if result == "first" {
            flushStream()
        } else if result == "accepted", streamCommit == nil {
            streamCommit = Task { [weak self] in
                do { try await Task.sleep(for: .milliseconds(32)) } catch { return }
                self?.flushStream()
            }
        }
    }

    private func mergeSavedRichUI(into saved: inout [TimelineMessage]) {
        let previousSurfaces = Dictionary(messages.flatMap(\.a2uiSurfaces).map { ($0.id, $0) }, uniquingKeysWith: { $0.merging($1) })
        let previousMcpApps = Dictionary(messages.flatMap(\.mcpAppSurfaces).map { ($0.id, $0) }, uniquingKeysWith: { $0.merging($1) })
        for index in saved.indices {
            if !saved[index].a2uiSurfaces.isEmpty {
                saved[index].a2uiSurfaces = saved[index].a2uiSurfaces.map { previousSurfaces[$0.id].map($0.merging) ?? $0 }
            }
            if !saved[index].mcpAppSurfaces.isEmpty {
                saved[index].mcpAppSurfaces = saved[index].mcpAppSurfaces.map { previousMcpApps[$0.id].map($0.merging) ?? $0 }
            }
        }
    }

    private func retainedLiveMessages(saved: [TimelineMessage], retainLive: Bool) -> [TimelineMessage] {
        let savedSurfaces = Set(saved.flatMap(\.a2uiSurfaces).map(\.id))
        let savedPreviewIDs = Set(saved.flatMap(\.chatPreviews).map(\.id))
        let savedMcpApps = Set(saved.flatMap(\.mcpAppSurfaces).map(\.id))
        let savedIDs = Set(saved.flatMap { [$0.id, $0.scrollID] })
        return messages.filter { message in
            guard !savedIDs.contains(message.id), !savedIDs.contains(message.scrollID) else { return false }
            let pendingSurface = message.id.hasPrefix("a2ui:") && message.a2uiSurfaces.contains { !savedSurfaces.contains($0.id) }
            let pendingPreview = message.id.hasPrefix("preview:") && message.chatPreviews.contains { !savedPreviewIDs.contains($0.id) }
            let pendingMcpApp = message.id.hasPrefix("mcp-app:") && message.mcpAppSurfaces.contains { !savedMcpApps.contains($0.id) }
            return pendingSurface || pendingPreview || pendingMcpApp || streamBuffer.containsLive(message.id) || (retainLive && message.isPending)
        }
    }

    private func applyA2uiSurfaces(_ surfaces: [ChatA2uiSurface], runID: String) {
        for surface in surfaces {
            if let index = messages.firstIndex(where: { $0.a2uiSurfaces.contains { $0.id == surface.id } }) {
                messages[index].a2uiSurfaces = messages[index].a2uiSurfaces.map {
                    $0.id == surface.id ? $0.merging(surface) : $0
                }
            } else if surface.canOpen {
                messages.append(TimelineMessage(
                    id: "a2ui:\(surface.id)", role: "assistant", text: "", isPending: false,
                    turnId: runID, a2uiSurfaces: [surface]
                ))
            }
        }
    }

    private func applyChatPreviews(_ previews: [ChatPreviewSurface], runID: String) {
        for preview in previews {
            if let index = messages.firstIndex(where: { $0.chatPreviews.contains { $0.id == preview.id } }) {
                messages[index].chatPreviews = messages[index].chatPreviews.map {
                    $0.id == preview.id ? preview : $0
                }
            } else {
                messages.append(TimelineMessage(
                    id: "preview:\(preview.uniqueKey)", role: "assistant", text: "", isPending: false,
                    turnId: runID, chatPreviews: [preview]
                ))
            }
        }
    }

    private func applyMcpAppSurfaces(_ apps: [ChatMcpAppSurface], runID: String) {
        for app in apps {
            if let index = messages.firstIndex(where: { $0.mcpAppSurfaces.contains { $0.id == app.id } }) {
                messages[index].mcpAppSurfaces = messages[index].mcpAppSurfaces.map {
                    $0.id == app.id ? $0.merging(app) : $0
                }
            } else {
                messages.append(TimelineMessage(
                    id: "mcp-app:\(app.id)", role: "assistant", text: "", isPending: false,
                    turnId: runID, mcpAppSurfaces: [app]
                ))
            }
        }
    }

    private func applyStreamUserMessage(_ userMsg: RunStreamUserMessage, runID: String, sequence: Int) {
        clarification = nil
        clarificationError = nil
        for index in messages.indices where messages[index].role == "assistant" && messages[index].turnId == runID {
            if !messages[index].text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                messages[index].isPending = false
                messages[index].answerConfirmed = true
            }
        }
        let text = userMsg.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let cid = userMsg.clientMessageId, !cid.isEmpty,
           let existingIndex = messages.firstIndex(where: { $0.role == "user" && ($0.id == cid || $0.clientMessageID == cid) })
        {
            messages[existingIndex].isPending = false
            messages[existingIndex].isFailed = false
            messages[existingIndex].turnId = runID
            if let entryID = userMsg.transcriptEntryId {
                messages[existingIndex].transcriptEntryId = entryID
            }
            if let replyTo = userMsg.replyTo {
                messages[existingIndex].replyTo = replyTo
            }
            if !userMsg.attachments.isEmpty {
                if messages[existingIndex].attachments.isEmpty, text.isEmpty {
                    messages[existingIndex].text = ""
                }
                messages[existingIndex].attachments = userMsg.attachments
            }
            return
        }
        guard !text.isEmpty || !userMsg.attachments.isEmpty else { return }
        let id = userMsg.clientMessageId ?? "steer:\(runID):\(sequence)"
        let timestampMs = max(userMsg.timestampMs ?? Int64(Date().timeIntervalSince1970 * 1000),
                              messages.compactMap(\.timestampMs).max() ?? 0)
        messages.append(.init(
            id: id,
            role: "user",
            text: text,
            isPending: false,
            turnId: runID,
            attachments: userMsg.attachments,
            transcriptEntryId: userMsg.transcriptEntryId,
            replyTo: userMsg.replyTo,
            clientMessageID: userMsg.clientMessageId,
            timestampMs: timestampMs
        ))
    }

    private func handleMessageEnd(_ event: RunStreamEvent, runID: String) {
        guard event.name == "assistant_message_end" else { return }
        let id = event.messageId ?? runID
        if event.presentation == "narration" {
            if let index = messages.firstIndex(where: { $0.id == id }) {
                let narration = messages[index]
                if narration.conversationSurface {
                    messages[index].isPending = false
                    streamBuffer.closeNarration(id)
                    return
                }
                runProgress.record(id: id, text: narration.text)
            }
            streamBuffer.closeNarration(id)
            messages.removeAll { $0.id == id }
        } else if event.presentation == "answer", let index = messages.firstIndex(where: { $0.id == id }) {
            let alreadyStreamingLive = messages[index].conversationSurface && messages[index].isVisibleInTimeline
            messages[index].answerConfirmed = true
            messages[index].revealAnswer = !alreadyStreamingLive
            messages[index].executionStepCount = max(messages[index].executionStepCount, runProgress.completedToolCount)
            if let entryID = event.transcriptEntryId {
                messages[index].transcriptEntryId = entryID
            }
        }
    }

    private func reload(_ conversation: ConversationSelection, using gateway: any GatewayServing) async {
        let generation = runGeneration
        await refreshHistory(conversation, using: gateway, retainLive: false)
        guard isObserving(conversation, generation: generation) else { return }
        runID = nil
        await refreshSecondaryState(for: conversation, using: gateway, includeContext: false)
    }

    func stop(using gateway: any GatewayServing) async {
        flushStream()
        guard !isStopping, let targetRunID = runID else { return }
        isStopping = true
        do {
            let result = try await gateway.abort(runID: targetRunID)
            guard runID == targetRunID else {
                isStopping = false
                return
            }
            runProgress.begin(targetRunID)
            runProgress.status = "cancelled"
            if result.idle || runObservation == nil {
                cancelRunObservation()
                runID = nil
                syncIsSendingForLoadedConversation()
                isStopping = false
                if let currentID = loadedConversationID {
                    await refreshSecretRequests(conversationID: currentID, using: gateway)
                }
            } else if let currentID = loadedConversationID {
                await reconcileStoppedRun(targetRunID, conversationID: currentID, using: gateway)
            }
        } catch {
            if runID == targetRunID || runID == nil {
                isStopping = false
            }
            errorMessage = error.localizedDescription
        }
    }

    private func reconcileStoppedRun(_ targetRunID: String, conversationID currentID: String, using gateway: any GatewayServing) async {
        // Fallback reconciliation when abort returns 202 (idle=false) in case the
        // realtime terminal event is delayed or dropped during transport recovery.
        for _ in 0 ..< 40 {
            do { try await Task.sleep(for: .milliseconds(400)) } catch { break }
            guard !Task.isCancelled, isStopping, runID == targetRunID, loadedConversationID == currentID else {
                break
            }
            if let active = try? await gateway.fetchActiveRun(conversationID: currentID) {
                guard !Task.isCancelled, isStopping, runID == targetRunID, loadedConversationID == currentID else {
                    break
                }
                if !active.active || active.runId != targetRunID {
                    cancelRunObservation()
                    runID = active.active ? active.runId : nil
                    syncIsSendingForLoadedConversation()
                    isStopping = false
                    await refreshSecretRequests(conversationID: currentID, using: gateway)
                    break
                }
            }
        }
    }
}

extension AssistantState {
    func refreshTaskResults(in conversation: ConversationSelection, using gateway: any GatewayServing) async {
        do {
            let history = try await gateway.fetchHistory(conversationID: conversation.id)
            guard loadedConversationID == conversation.id, !Task.isCancelled else { return }
            let projected = await projectHistory(history)
            guard loadedConversationID == conversation.id, !Task.isCancelled else { return }
            if let transcript = history.session.transcriptId, transcript == loadedTranscriptID {
                let savedUsers = Dictionary(projected.filter { $0.role == "user" }.map { ($0.id, $0) },
                                            uniquingKeysWith: { _, latest in latest })
                for index in messages.indices where messages[index].role == "user" {
                    if let saved = savedUsers[messages[index].id] {
                        messages[index].agentReaction = saved.agentReaction
                    }
                }
                let visible = Set(messages.map(\.id))
                messages.append(contentsOf: projected.filter { $0.role == "user" && $0.agentReaction != nil && !visible.contains($0.id) })
            }
            let results = projected.filter { $0.turnId?.hasPrefix("task-result:") == true }
            let known = Set(messages.compactMap(\.turnId))
            messages.append(contentsOf: results.filter { !known.contains($0.turnId ?? "") })
        } catch { /* Background refresh must not erase the live reply. */ }
    }

    func loadContext(
        for conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) async {
        guard !conversation.isDraft, loadedConversationID == conversation.id else { return }
        contextGeneration += 1
        let generation = contextGeneration
        isLoadingContext = true
        contextError = nil
        contextSummary = nil
        defer {
            if loadedConversationID == conversation.id, contextGeneration == generation {
                isLoadingContext = false
            }
        }
        do {
            let summary = try await gateway.fetchContext(conversationID: conversation.id)
            guard loadedConversationID == conversation.id,
                  contextGeneration == generation,
                  !Task.isCancelled else { return }
            guard summary.conversationId == conversation.id else {
                contextError = "会话上下文不匹配，请重试"
                return
            }
            contextSummary = summary
        } catch is CancellationError {
            return
        } catch {
            guard loadedConversationID == conversation.id, contextGeneration == generation else { return }
            contextError = error.localizedDescription
        }
    }

    func select(_ agent: AgentSummary) {
        selectedAgentID = agent.id
    }

    func refreshClarification(
        for conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) async {
        guard !conversation.isDraft else {
            clarification = nil
            return
        }
        do {
            let prompt = try await gateway.fetchClarification(conversationID: conversation.id)
            guard loadedConversationID == conversation.id, !Task.isCancelled else { return }
            clarification = prompt
            clarificationError = nil
        } catch is CancellationError {
            return
        } catch {
            guard loadedConversationID == conversation.id, !Task.isCancelled else { return }
            clarificationError = error.localizedDescription
        }
    }

    private func prepareClarificationCommand(_ prompt: ClarificationRequest, action: String,
                                             submission: ClarificationSubmission?) throws -> ClarificationResponseCommand?
    {
        let previous = clarificationAttempt
        let candidate = ClarificationResponseCommand(action: action, response: submission?.response, decision: submission?.decision,
                                                     expectedVersion: prompt.version, idempotencyKey: previous?.command.idempotencyKey ?? UUID().uuidString.lowercased())
        var command = previous?.id == prompt.id && previous?.command == candidate ? candidate
            : ClarificationResponseCommand(action: action, response: submission?.response, decision: submission?.decision,
                                           expectedVersion: prompt.version, idempotencyKey: UUID().uuidString.lowercased())
        guard prompt.schemaVersion == 2 else { return command }
        command.schemaVersion = 2
        command.answers = action == "answer" ? submission?.answers : nil
        if action == "answer", !prompt.accepts(command.answers ?? []) {
            return nil
        }
        if let pending: ClarificationResponseCommand = ClarificationPersistence.read(prompt, "attempt", as: ClarificationResponseCommand.self) {
            return pending
        }
        try ClarificationPersistence.write(prompt, "attempt", command)
        return command
    }

    func respondToClarification(
        action: String,
        submission: ClarificationSubmission?,
        in conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) async {
        guard let clarification, !isRespondingToClarification, !clarification.isExpired else { return }
        if action == "answer", submission == nil {
            return
        }
        if clarification.kind == "approval", action == "agent_decide" {
            return
        }
        let frozenCommand: ClarificationResponseCommand
        do {
            guard let prepared = try prepareClarificationCommand(clarification, action: action, submission: submission) else { return }
            frozenCommand = prepared
        } catch { clarificationError = error.localizedDescription; return }
        clarificationAttempt = (clarification.id, frozenCommand)

        isRespondingToClarification = true
        clarificationError = nil
        do {
            try await gateway.respondToClarification(
                clarification,
                command: frozenCommand
            )
            if clarification.schemaVersion == 2 {
                try? ClarificationPersistence.clear(clarification)
            }
            guard self.clarification?.id == clarification.id else { isRespondingToClarification = false; return }
            self.clarification = nil
            clarificationAttempt = nil
            isSending = true
            runID = await findActiveRun(in: conversation, using: gateway)
            await followRun(of: conversation, using: gateway)
            isSending = false
        } catch is CancellationError {
            isSending = false
        } catch {
            let responseError = error.localizedDescription
            await refreshClarification(for: conversation, using: gateway)
            if self.clarification?.id == clarification.id {
                clarificationError = responseError
            }
            isSending = false
        }
        isRespondingToClarification = false
    }

    func refreshSecretRequests(
        for conversation: ConversationSelection,
        using gateway: any GatewayServing,
        reconcileTransition: Bool = true
    ) async {
        guard !conversation.isDraft else {
            cancelSecretRequestPolling()
            secretRequests = []
            secretRequestErrors = [:]
            return
        }
        let resolvedPendingIDs = await applyFetchedSecretRequests(conversationID: conversation.id, using: gateway)
        guard loadedConversationID == conversation.id, !Task.isCancelled else {
            return
        }
        if reconcileTransition,
           let resolvedPendingIDs,
           !resolvedPendingIDs.isEmpty,
           runID == nil,
           isForeground
        {
            scheduleResolvedSecretRequestReconciliation(in: conversation, using: gateway)
        }
        syncSecretRequestPolling(for: conversation, using: gateway)
    }

    func refreshSecretRequests(
        conversationID: String,
        using gateway: any GatewayServing
    ) async {
        _ = await applyFetchedSecretRequests(conversationID: conversationID, using: gateway)
    }

    private func applyFetchedSecretRequests(
        conversationID: String,
        using gateway: any GatewayServing
    ) async -> Set<String>? {
        guard loadedConversationID == conversationID else { return nil }
        let generation = secretRequestGeneration
        do {
            let fetched = try await gateway.fetchSecretRequests(conversationID: conversationID)
            guard loadedConversationID == conversationID,
                  generation == secretRequestGeneration,
                  !Task.isCancelled else { return nil }
            let previouslyPendingIDs = Set(pendingSecretRequests.map(\.requestId))
            if secretRequests != fetched {
                secretRequests = fetched
            }
            let pendingIDs = Set(fetched.filter(\.isPending).map(\.requestId))
            let filteredErrors = secretRequestErrors.filter { pendingIDs.contains($0.key) }
            if secretRequestErrors != filteredErrors {
                secretRequestErrors = filteredErrors
            }
            return previouslyPendingIDs.subtracting(pendingIDs)
        } catch is CancellationError {
            return nil
        } catch {
            // Keep existing requests on transient refresh failure.
            return nil
        }
    }

    private static let maxSecretRequestPollIterations = 1024

    private func cancelSecretRequestPolling() {
        secretRequestPollNonce += 1
        secretRequestPollTask?.cancel()
        secretRequestPollTask = nil
        secretRequestPollConversationID = nil
    }

    private func shouldPollSecretRequests(for conversationID: String) -> Bool {
        isForeground
            && loadedConversationID == conversationID
            && activePendingSecretRequest != nil
            && (runID == nil || runObservation == nil)
    }

    private func syncSecretRequestPolling(
        for conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) {
        guard !conversation.isDraft, shouldPollSecretRequests(for: conversation.id) else {
            cancelSecretRequestPolling()
            return
        }
        if secretRequestPollTask != nil,
           secretRequestPollConversationID == conversation.id
        {
            return
        }
        cancelSecretRequestPolling()
        let generation = secretRequestGeneration
        let interval = secretRequestPollInterval
        let nonce = secretRequestPollNonce
        secretRequestPollConversationID = conversation.id
        secretRequestPollTask = Task { [weak self] in
            defer {
                if let self, self.secretRequestPollNonce == nonce {
                    self.secretRequestPollTask = nil
                    self.secretRequestPollConversationID = nil
                }
            }
            for _ in 0 ..< Self.maxSecretRequestPollIterations {
                do {
                    try await Task.sleep(for: interval)
                } catch {
                    return
                }
                guard let self,
                      !Task.isCancelled,
                      secretRequestGeneration == generation,
                      shouldPollSecretRequests(for: conversation.id)
                else {
                    return
                }
                await refreshSecretRequests(for: conversation, using: gateway)
            }
        }
    }

    private func cancelSecretRequestReconciliation() {
        secretRequestReconcileNonce += 1
        secretRequestReconcileTask?.cancel()
        secretRequestReconcileTask = nil
    }

    private func scheduleResolvedSecretRequestReconciliation(
        in conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) {
        cancelSecretRequestReconciliation()
        let generation = secretRequestGeneration
        let nonce = secretRequestReconcileNonce
        secretRequestReconcileTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.secretRequestReconcileNonce == nonce {
                    self.secretRequestReconcileTask = nil
                }
            }
            await reconcileResolvedSecretRequests(
                in: conversation,
                generation: generation,
                using: gateway
            )
        }
    }

    private func reconcileResolvedSecretRequests(
        in conversation: ConversationSelection,
        generation: Int,
        using gateway: any GatewayServing
    ) async {
        guard loadedConversationID == conversation.id,
              secretRequestGeneration == generation,
              !conversation.isDraft,
              runID == nil,
              isForeground,
              !Task.isCancelled else { return }
        let activeRunID = await findActiveRun(in: conversation, using: gateway)
        guard loadedConversationID == conversation.id,
              secretRequestGeneration == generation,
              !Task.isCancelled,
              isForeground,
              runID == nil else { return }
        if let activeRunID {
            runID = activeRunID
            await refreshHistory(conversation, using: gateway, retainLive: true)
            guard loadedConversationID == conversation.id,
                  secretRequestGeneration == generation,
                  !Task.isCancelled,
                  isForeground,
                  runID != nil else { return }
            startFollowing(conversation, using: gateway)
        } else {
            await reload(conversation, using: gateway)
        }
    }

    @discardableResult
    func respondToSecretRequest(
        _ request: SecretRequestView,
        submission: SecretSubmissionPayload,
        in conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) async -> Bool {
        guard loadedConversationID == conversation.id,
              request.isPending,
              !submittingSecretRequestIDs.contains(request.requestId)
        else {
            return false
        }
        let generation = secretRequestGeneration
        submittingSecretRequestIDs.insert(request.requestId)
        secretRequestErrors.removeValue(forKey: request.requestId)
        defer {
            if secretRequestGeneration == generation {
                submittingSecretRequestIDs.remove(request.requestId)
            }
        }

        do {
            let updated = try await gateway.respondToSecretRequest(
                requestID: request.requestId,
                submission: submission
            )
            guard loadedConversationID == conversation.id,
                  secretRequestGeneration == generation else { return false }
            upsertSecretRequest(updated)
            secretRequestErrors.removeValue(forKey: request.requestId)
            syncSecretRequestPolling(for: conversation, using: gateway)
            if pendingSecretRequests.isEmpty, clarification == nil {
                await resumeAfterSecretResponse(in: conversation, generation: generation, using: gateway)
            }
            return true
        } catch is CancellationError {
            if loadedConversationID == conversation.id, secretRequestGeneration == generation {
                isSending = false
            }
            return false
        } catch {
            return await handleSecretResponseError(
                error,
                for: request,
                in: conversation,
                generation: generation,
                using: gateway
            )
        }
    }

    private func resumeAfterSecretResponse(
        in conversation: ConversationSelection,
        generation: Int,
        using gateway: any GatewayServing
    ) async {
        isSending = true
        let activeRunID = await findActiveRun(in: conversation, using: gateway)
        guard loadedConversationID == conversation.id,
              secretRequestGeneration == generation else { return }
        runID = activeRunID
        await followRun(of: conversation, using: gateway)
        if loadedConversationID == conversation.id, secretRequestGeneration == generation {
            isSending = false
        }
    }

    private func handleSecretResponseError(
        _ error: Error,
        for request: SecretRequestView,
        in conversation: ConversationSelection,
        generation: Int,
        using gateway: any GatewayServing
    ) async -> Bool {
        guard loadedConversationID == conversation.id,
              secretRequestGeneration == generation else { return false }
        isSending = false
        let safeMessage = SecretRequestClientError.safeFailureMessage(for: error)
        if case let .api(_, code, _) = error as? SecretRequestClientError,
           ["already_answered", "agent_stopped", "not_found", "forbidden"].contains(code ?? "")
        {
            await refreshSecretRequests(for: conversation, using: gateway)
            guard loadedConversationID == conversation.id,
                  secretRequestGeneration == generation else { return false }
            if let refreshed = secretRequests.first(where: { $0.requestId == request.requestId }),
               !refreshed.isPending
            {
                return true
            }
            if code == "not_found", !secretRequests.contains(where: { $0.requestId == request.requestId }) {
                return true
            }
        }
        if secretRequests.contains(where: { $0.requestId == request.requestId && $0.isPending }) {
            secretRequestErrors[request.requestId] = safeMessage
        }
        return false
    }

    private func upsertSecretRequest(_ updated: SecretRequestView) {
        if let index = secretRequests.firstIndex(where: { $0.requestId == updated.requestId }) {
            secretRequests[index] = updated
        } else {
            secretRequests.append(updated)
        }
    }

    // MARK: - Browser Interactions (Two-Tool Protocol)

    func upsertBrowserInputForm(_ incoming: BrowserInputFormView) {
        if let loaded = loadedConversationID, !loaded.isEmpty, incoming.conversationId != loaded {
            return
        }
        if let index = browserInputForms.firstIndex(where: { $0.formId == incoming.formId }) {
            if browserInputForms[index].revision > incoming.revision {
                return
            }
            browserInputForms[index] = incoming
        } else {
            browserInputForms.append(incoming)
            browserInputForms.sort { lhs, rhs in
                if lhs.createdAt != rhs.createdAt {
                    return lhs.createdAt < rhs.createdAt
                }
                return lhs.formId < rhs.formId
            }
        }
    }

    func upsertBrowserTakeover(_ incoming: BrowserTakeoverView) {
        if let loaded = loadedConversationID, !loaded.isEmpty, incoming.conversationId != loaded {
            return
        }
        if let index = browserTakeovers.firstIndex(where: { $0.assistanceId == incoming.assistanceId }) {
            let prev = browserTakeovers[index]
            if prev.revision > incoming.revision {
                return
            }
            if prev.phase == .completed, !incoming.isTerminal {
                return
            }
            browserTakeovers[index] = incoming
        } else {
            browserTakeovers.append(incoming)
        }
        browserTakeovers.sort { lhs, rhs in
            if lhs.createdAt != rhs.createdAt {
                return lhs.createdAt < rhs.createdAt
            }
            return lhs.assistanceId < rhs.assistanceId
        }
    }

    // swiftlint:disable:next cyclomatic_complexity
    func refreshBrowserInteractions(
        for conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) async {
        guard !conversation.isDraft else {
            cancelBrowserInteractionPolling()
            browserInputForms = []
            browserTakeovers = []
            return
        }
        guard loadedConversationID == conversation.id else { return }
        let generation = browserInteractionGeneration
        do {
            let payload = try await gateway.fetchBrowserInteractions(conversationID: conversation.id)
            guard loadedConversationID == conversation.id,
                  generation == browserInteractionGeneration,
                  !Task.isCancelled else { return }
            if !payload.inputForms.isEmpty {
                for form in payload.inputForms {
                    upsertBrowserInputForm(form)
                }
                browserInputForms.sort { lhs, rhs in
                    if lhs.createdAt != rhs.createdAt {
                        return lhs.createdAt < rhs.createdAt
                    }
                    return lhs.formId < rhs.formId
                }
            }
            for takeover in payload.takeovers {
                upsertBrowserTakeover(takeover)
            }
            let serverTakeoverIDs = Set(payload.takeovers.map(\.assistanceId))
            for index in browserTakeovers.indices {
                let existing = browserTakeovers[index]
                if existing.isOpen, !serverTakeoverIDs.contains(existing.assistanceId) {
                    browserTakeovers[index] = existing.withPhase(.expired, revision: existing.revision + 1)
                }
            }
            syncBrowserInteractionPolling(for: conversation, using: gateway)
        } catch is CancellationError {
            return
        } catch {
            // Preserve existing interaction views on transient refresh failure.
        }
    }

    func peekBrowserInputForm(
        formID: String,
        using gateway: any GatewayServing
    ) async throws -> BrowserInputFormStartData {
        try await gateway.peekBrowserInputForm(formID: formID)
    }

    func startBrowserInputForm(
        formID: String,
        using gateway: any GatewayServing
    ) async throws -> BrowserInputFormStartData {
        try await gateway.startBrowserInputForm(formID: formID)
    }

    func stageBrowserInputFormPage(
        formID: String,
        pageID: String,
        values: [String: String],
        saveToVault: Bool?,
        using gateway: any GatewayServing
    ) async throws -> BrowserInputStageResponse {
        try await gateway.stageBrowserInputFormPage(
            formID: formID,
            pageID: pageID,
            values: values,
            saveToVault: saveToVault
        )
    }

    func submitBrowserInputForm(
        formID: String,
        payload: BrowserInputSubmitPayload,
        idempotencyKey: UUID = UUID(),
        in conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) async throws -> BrowserInputSubmitResponse {
        let generation = browserInteractionGeneration
        let response = try await gateway.submitBrowserInputForm(
            formID: formID,
            payload: payload,
            idempotencyKey: idempotencyKey
        )
        guard loadedConversationID == conversation.id, generation == browserInteractionGeneration else {
            return response
        }
        upsertBrowserInputForm(response.view)
        syncBrowserInteractionPolling(for: conversation, using: gateway)
        if response.state == "submitted", runID == nil, isForeground {
            Task { [weak self] in
                guard let self else { return }
                let activeRunID = await findActiveRun(in: conversation, using: gateway)
                guard loadedConversationID == conversation.id,
                      browserInteractionGeneration == generation,
                      runID == nil,
                      isForeground,
                      let activeRunID else { return }
                runID = activeRunID
                startFollowing(conversation, using: gateway)
            }
        }
        return response
    }

    func openBrowserTakeover(
        _ takeover: BrowserTakeoverView,
        clientID: String?,
        using gateway: any GatewayServing
    ) async throws -> BrowserTakeoverOpenResponse {
        let response = try await gateway.openBrowserTakeover(
            assistanceID: takeover.assistanceId,
            conversationID: takeover.conversationId,
            clientID: clientID,
            autoAcquireControl: false
        )
        upsertBrowserTakeover(response.takeover)
        return response
    }

    private func cancelBrowserInteractionPolling() {
        browserInteractionPollNonce += 1
        browserInteractionPollTask?.cancel()
        browserInteractionPollTask = nil
        browserInteractionPollConversationID = nil
    }

    private func shouldPollBrowserInteractions(for conversationID: String) -> Bool {
        isForeground
            && loadedConversationID == conversationID
            && hasActiveBrowserInteraction
    }

    func syncBrowserInteractionPolling(
        for conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) {
        guard !conversation.isDraft, shouldPollBrowserInteractions(for: conversation.id) else {
            cancelBrowserInteractionPolling()
            return
        }
        if browserInteractionPollTask != nil,
           browserInteractionPollConversationID == conversation.id
        {
            return
        }
        cancelBrowserInteractionPolling()
        let generation = browserInteractionGeneration
        let interval = browserInteractionPollInterval
        let nonce = browserInteractionPollNonce
        browserInteractionPollConversationID = conversation.id
        browserInteractionPollTask = Task { [weak self] in
            defer {
                if let self, self.browserInteractionPollNonce == nonce {
                    self.browserInteractionPollTask = nil
                    self.browserInteractionPollConversationID = nil
                }
            }
            for _ in 0 ..< Self.maxSecretRequestPollIterations {
                do {
                    try await Task.sleep(for: interval)
                } catch {
                    return
                }
                guard let self,
                      !Task.isCancelled,
                      browserInteractionGeneration == generation,
                      shouldPollBrowserInteractions(for: conversation.id)
                else {
                    return
                }
                await refreshBrowserInteractions(for: conversation, using: gateway)
            }
        }
    }
}

extension AssistantState {
    func invalidateNextTurnSuggestion() {
        nextTurnSuggestion = nil
        suggestionRevision += 1
    }

    func observeNextTurnSuggestion(in conversation: ConversationSelection?, transcriptID: String?,
                                   locale: String, using gateway: GatewayClient) async
    {
        guard !Task.isCancelled else { return }
        nextTurnSuggestion = nil
        guard let conversation, let transcriptID else { return }
        let revision = suggestionRevision
        do {
            try Task.checkCancellation()
            let response = try await gateway.fetchNextTurnSuggestion(conversationID: conversation.id, locale: locale)
            try Task.checkCancellation()
            guard isCurrentConversation(conversation.id), historyTranscriptID(for: conversation) == transcriptID,
                  suggestionRevision == revision else { return }
            if response.status == "ready", let suggestion = response.suggestion,
               suggestion.conversationId == conversation.id, suggestion.transcriptId == transcriptID,
               suggestion.agentId == conversation.agentId, suggestion.locale == locale, suggestion.isCurrent,
               !suggestion.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            {
                guard consumedPrediction != suggestion.id else { return }
                suggestionGateway = gateway.configuration
                nextTurnSuggestion = suggestion
                let now = Int64(Date.now.timeIntervalSince1970 * 1000)
                try await Task.sleep(for: .milliseconds(max(0, suggestion.expiresAt - now)))
                nextTurnSuggestion = nil
                return
            }
        } catch { /* The ordinary placeholder also covers unavailable Gateways. */ }
    }

    func visibleNextTurnSuggestion(using configuration: GatewayConfiguration) -> NextTurnSuggestion? {
        guard suggestionGateway == configuration else { return nil }
        return nextTurnSuggestion
    }

    func acceptNextTurnSuggestion(_ suggestion: NextTurnSuggestion, using configuration: GatewayConfiguration) -> String? {
        guard suggestion == visibleNextTurnSuggestion(using: configuration), suggestion.isCurrent else { return nil }
        consumedPrediction = suggestion.id
        nextTurnSuggestion = nil
        return suggestion.prompt
    }
}
