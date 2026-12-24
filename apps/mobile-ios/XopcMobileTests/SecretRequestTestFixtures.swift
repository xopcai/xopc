import Foundation
@testable import XopcMobile

func makeSecretConversation(
    id: String = "conv-1",
    transcriptId: String = "transcript-1"
) -> ConversationSelection {
    ConversationSelection(summary: ConversationSummary(
        key: id,
        agentId: "main",
        name: "Secrets",
        status: "active",
        updatedAt: "2026-11-28T00:00:00Z",
        messageCount: 1,
        projectId: nil,
        transcriptId: transcriptId
    ))
}

func makeSecretRequest(
    requestId: String = "req-1",
    conversationId: String = "conv-1",
    url: String? = nil,
    reason: String = "Enter API key.",
    delivery: SecretRequestDelivery = .tool,
    fields: [SecretRequestField]? = nil,
    status: SecretRequestStatus = .pending,
    supportsReference: Bool = false
) -> SecretRequestView {
    SecretRequestView(
        requestId: requestId,
        conversationId: conversationId,
        runId: "run-1",
        toolCallId: "tool-1",
        label: "API Key",
        reason: reason,
        url: url,
        placeholder: nil,
        delivery: delivery,
        fields: fields,
        status: status,
        supportsReference: supportsReference,
        createdAt: 1000,
        updatedAt: 1000,
        expiresAt: nil
    )
}

actor SecretRespondGate {
    private var entered = false
    private var released = false
    private var enteredContinuation: CheckedContinuation<Void, Never>?
    private var releaseContinuation: CheckedContinuation<Void, Never>?

    func wait() async {
        entered = true
        enteredContinuation?.resume()
        enteredContinuation = nil
        if released {
            return
        }
        await withCheckedContinuation { continuation in
            releaseContinuation = continuation
        }
    }

    func waitUntilEntered() async {
        if entered {
            return
        }
        await withCheckedContinuation { continuation in
            enteredContinuation = continuation
        }
    }

    func release() {
        released = true
        releaseContinuation?.resume()
        releaseContinuation = nil
    }
}

actor SecretRequestGatewayStub: GatewayServing {
    private var fetchCallCount = 0
    private var initialRequests: [SecretRequestView]
    private var subsequentRequests: [SecretRequestView]?
    private var activeRun: ActiveRun
    private var historyMessages: [WireMessage]
    private let streamEvents: [RunStreamEvent]
    private let taskResultStream: AsyncThrowingStream<RunStreamEvent, Error>?
    private let respondResult: SecretRequestView?
    private let respondError: Error?
    private let respondGate: SecretRespondGate?
    private var activeRunGate: SecretRespondGate?
    private var secretRequestFetchGate: SecretRespondGate?
    private var submissions: [SecretSubmissionPayload] = []

    init(
        fetchedRequests: [SecretRequestView],
        activeRun: ActiveRun = ActiveRun(active: false, runId: nil),
        historyMessages: [WireMessage] = [],
        streamEvents: [RunStreamEvent] = [],
        taskResultStream: AsyncThrowingStream<RunStreamEvent, Error>? = nil,
        respondResult: SecretRequestView? = nil,
        respondError: Error? = nil,
        respondGate: SecretRespondGate? = nil
    ) {
        initialRequests = fetchedRequests
        self.activeRun = activeRun
        self.historyMessages = historyMessages
        self.streamEvents = streamEvents
        self.taskResultStream = taskResultStream
        self.respondResult = respondResult
        self.respondError = respondError
        self.respondGate = respondGate
    }

    func setFetchedOnSubsequentCalls(_ next: [SecretRequestView]) {
        subsequentRequests = next
    }

    func setActiveRun(_ next: ActiveRun) {
        activeRun = next
    }

    func setHistoryMessages(_ next: [WireMessage]) {
        historyMessages = next
    }

    func setActiveRunGate(_ gate: SecretRespondGate?) {
        activeRunGate = gate
    }

    func setSecretRequestFetchGate(_ gate: SecretRespondGate?) {
        secretRequestFetchGate = gate
    }

    func secretRequestFetchCount() -> Int {
        fetchCallCount
    }

    func recordedSubmissions() -> [SecretSubmissionPayload] {
        submissions
    }

    func fetchAgents() async throws -> AgentCatalog {
        AgentCatalog(defaultId: "main", agents: [])
    }

    func fetchConversations(search _: String, offset _: Int) async throws -> ConversationPage {
        ConversationPage(items: [], total: 0, hasMore: false)
    }

    func fetchHistory(conversationID: String) async throws -> ConversationHistory {
        ConversationHistory(
            session: ConversationDetail(key: conversationID, transcriptId: "transcript-1", agentId: "main", messages: historyMessages),
            pagination: HistoryPagination(hasMore: false, nextBeforeCursor: nil)
        )
    }

    func fetchContext(conversationID: String) async throws -> ConversationContextSummary {
        ConversationContextSummary(
            conversationId: conversationID,
            work: ContextWork(project: nil, task: nil, delegatedTasks: nil, delegatedTaskCount: nil),
            sources: [],
            sourcesHasMore: false,
            environment: nil,
            unavailableSections: []
        )
    }

    func fetchModels(agentID _: String) async throws -> ChatModelCatalog {
        ChatModelCatalog(defaultId: "model", models: [])
    }

    func fetchAgentConfiguration(conversationID _: String) async throws -> SessionAgentConfiguration {
        SessionAgentConfiguration(model: "model", thinkingLevel: "off", configVersion: 1)
    }

    func updateAgentConfiguration(
        conversationID _: String,
        model: String,
        thinkingLevel: String,
        configVersion: Int?
    ) async throws -> SessionAgentConfiguration {
        SessionAgentConfiguration(model: model, thinkingLevel: thinkingLevel, configVersion: (configVersion ?? 0) + 1)
    }

    func fetchClarification(conversationID _: String) async throws -> ClarificationRequest? {
        nil
    }

    func respondToClarification(_: ClarificationRequest, command _: ClarificationResponseCommand) async throws {}

    func fetchSecretRequests(conversationID _: String) async throws -> [SecretRequestView] {
        if let secretRequestFetchGate {
            await secretRequestFetchGate.wait()
        }
        fetchCallCount += 1
        if fetchCallCount > 1, let subsequentRequests {
            return subsequentRequests
        }
        return initialRequests
    }

    func respondToSecretRequest(requestID _: String, submission: SecretSubmissionPayload) async throws -> SecretRequestView {
        submissions.append(submission)
        if let respondGate {
            await respondGate.wait()
        }
        if let respondError {
            throw respondError
        }
        if let respondResult {
            if let index = initialRequests.firstIndex(where: { $0.requestId == respondResult.requestId }) {
                initialRequests[index] = respondResult
            } else {
                initialRequests.append(respondResult)
            }
            return respondResult
        }
        throw GatewayClientError.invalidResponse
    }

    // swiftlint:disable:next function_parameter_count
    func sendMessage(
        _: String,
        attachments _: [MessageAttachment],
        references _: [ContextReference],
        replyTo _: MessageReplyToCommand?,
        to conversation: ConversationSelection,
        clientMessageID: String
    ) async throws -> SessionCommandResult {
        SessionCommandResult(
            receipt: InputReceipt(conversationId: conversation.id, clientMessageId: clientMessageID, transcriptId: "transcript-1"),
            session: CommandSession(key: conversation.id, transcriptId: "transcript-1"),
            inputState: InputState(activeRunId: nil)
        )
    }

    func fetchActiveRun(conversationID _: String) async throws -> ActiveRun {
        if let activeRunGate {
            await activeRunGate.wait()
        }
        return activeRun
    }

    @discardableResult
    func abort(runID _: String) async throws -> AbortResult {
        AbortResult(aborted: true, idle: true)
    }

    nonisolated func streamRun(runID _: String) -> AsyncThrowingStream<RunStreamEvent, Error> {
        let events = streamEvents
        return AsyncThrowingStream { continuation in
            for event in events {
                continuation.yield(event)
            }
            continuation.finish()
        }
    }

    nonisolated func streamTaskResults(conversationID _: String) -> AsyncThrowingStream<RunStreamEvent, Error> {
        taskResultStream ?? AsyncThrowingStream { $0.finish() }
    }

    func renameConversation(id _: String, name _: String) async throws {}
    func mutateConversation(id _: String, action _: ConversationMutation) async throws {}
    func deleteConversation(id _: String) async throws {}
}
