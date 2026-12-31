// swiftlint:disable file_length
import Foundation

enum ConversationHistoryScope: Equatable, Hashable, Sendable {
    case recent, unassigned, project(String), expert(String)
}

extension GatewayServing {
    func fetchConversationHistory(search: String, offset: Int, scope _: ConversationHistoryScope) async throws -> ConversationPage {
        try await fetchConversations(search: search, offset: offset)
    }

    func fetchPinnedConversationHistory(offset _: Int, scope _: ConversationHistoryScope) async throws -> ConversationPage {
        ConversationPage(items: [], total: 0, hasMore: false)
    }

    func fetchMobileConversations(
        scope _: ConversationHistoryScope, cursor _: String?, sidebar _: Bool, excluding _: String?
    ) async throws -> ConversationPage? {
        nil
    }

    func fetchOlderHistory(conversationID: String, before _: String) async throws -> ConversationHistory {
        try await fetchHistory(conversationID: conversationID)
    }
}

protocol GatewayServing: Sendable {
    var historyCacheScope: String { get }
    func fetchAgents() async throws -> AgentCatalog
    func fetchConversationHistory(search: String, offset: Int, scope: ConversationHistoryScope) async throws -> ConversationPage
    func fetchPinnedConversationHistory(offset: Int, scope: ConversationHistoryScope) async throws -> ConversationPage
    func fetchMobileConversations(
        scope: ConversationHistoryScope, cursor: String?, sidebar: Bool, excluding: String?
    ) async throws -> ConversationPage?
    func fetchConversations(search: String, offset: Int) async throws -> ConversationPage
    func cachedHistory(conversationID: String) async -> ConversationHistory?
    func fetchHistory(conversationID: String) async throws -> ConversationHistory
    func fetchOlderHistory(conversationID: String, before: String) async throws -> ConversationHistory
    func fetchContext(conversationID: String) async throws -> ConversationContextSummary
    func fetchModels(agentID: String) async throws -> ChatModelCatalog
    func fetchAgentConfiguration(conversationID: String) async throws -> SessionAgentConfiguration
    func updateAgentConfiguration(conversationID: String, model: String, thinkingLevel: String, configVersion: Int?) async throws -> SessionAgentConfiguration
    func updateAgentServiceTier(conversationID: String, serviceTier: String) async throws -> SessionAgentConfiguration
    func fetchInteractionPolicy(conversationID: String) async throws -> SessionInteractionPolicyPayload
    func updateInteractionPolicy(conversationID: String, approvalTier: String?, mode: String?) async throws -> SessionInteractionPolicyPayload
    func revokeSessionApprovalGrant(conversationID: String, grantID: String) async throws -> [SessionApprovalGrant]
    func fetchTrustPolicy() async throws -> TrustPolicyPayload
    func updateDefaultApprovalTier(_ tier: String) async throws -> TrustPolicyPayload
    func fetchClarification(conversationID: String) async throws -> ClarificationRequest?
    func respondToClarification(_ clarification: ClarificationRequest, command: ClarificationResponseCommand) async throws
    func fetchSecretRequests(conversationID: String) async throws -> [SecretRequestView]
    func respondToSecretRequest(requestID: String, submission: SecretSubmissionPayload) async throws -> SecretRequestView
    func fetchBrowserInteractions(conversationID: String) async throws -> ConversationBrowserInteractionsPayload
    func peekBrowserInputForm(formID: String) async throws -> BrowserInputFormStartData
    func startBrowserInputForm(formID: String) async throws -> BrowserInputFormStartData
    func stageBrowserInputFormPage(
        formID: String,
        pageID: String,
        values: [String: String],
        saveToVault: Bool?
    ) async throws -> BrowserInputStageResponse
    func submitBrowserInputForm(
        formID: String,
        payload: BrowserInputSubmitPayload,
        idempotencyKey: UUID
    ) async throws -> BrowserInputSubmitResponse
    func openBrowserTakeover(
        assistanceID: String,
        conversationID: String,
        clientID: String?,
        autoAcquireControl: Bool
    ) async throws -> BrowserTakeoverOpenResponse
    @discardableResult
    func dismissBrowserTakeover(
        assistanceID: String,
        conversationID: String,
        clientID: String?
    ) async throws -> BrowserTakeoverView?
    @discardableResult
    func completeBrowserTakeover(
        assistanceID: String,
        conversationID: String,
        clientID: String?
    ) async throws -> BrowserTakeoverView?
    func streamBrowserInteractions(conversationID: String) -> AsyncThrowingStream<RunStreamEvent, Error>
    func fetchChatScheduleState(conversationID: String, limit: Int) async throws -> ChatScheduleStatePayload
    func createChatSchedule(conversationID: String, input: CreateChatScheduleInput) async throws -> ChatScheduleMutationPayload
    func updateChatSchedule(conversationID: String, scheduleID: String, patch: UpdateChatScheduleInput) async throws -> ChatScheduleMutationPayload
    func deleteChatSchedule(conversationID: String, scheduleID: String) async throws -> ChatScheduleDeletePayload
    func activateChatScheduleDraft(conversationID: String, scheduleID: String) async throws -> ChatScheduleMutationPayload
    func cancelChatScheduleDraft(conversationID: String, scheduleID: String) async throws -> ChatScheduleMutationPayload
    func triggerChatScheduleNow(conversationID: String, scheduleID: String) async throws -> ChatScheduleTriggerResult
    func searchReferences(
        kind: ContextReferenceKind,
        query: String,
        conversationID: String?
    ) async throws -> [ReferenceItem]
    // swiftlint:disable:next function_parameter_count
    func sendMessage(
        _ text: String,
        attachments: [MessageAttachment],
        references: [ContextReference],
        replyTo: MessageReplyToCommand?,
        to conversation: ConversationSelection,
        clientMessageID: String
    ) async throws -> SessionCommandResult
    func fetchActiveRun(conversationID: String) async throws -> ActiveRun
    @discardableResult
    func abort(runID: String) async throws -> AbortResult
    func streamRun(runID: String) -> AsyncThrowingStream<RunStreamEvent, Error>
    func streamTaskResults(conversationID: String) -> AsyncThrowingStream<RunStreamEvent, Error>
    func renameConversation(id: String, name: String) async throws
    func mutateConversation(id: String, action: ConversationMutation) async throws
    func deleteConversation(id: String) async throws
}

extension GatewayServing {
    var historyCacheScope: String {
        ""
    }

    func cachedHistory(conversationID _: String) async -> ConversationHistory? {
        nil
    }

    func sendMessage(
        _ text: String,
        attachments: [MessageAttachment],
        references: [ContextReference],
        to conversation: ConversationSelection,
        clientMessageID: String
    ) async throws -> SessionCommandResult {
        try await sendMessage(
            text,
            attachments: attachments,
            references: references,
            replyTo: nil,
            to: conversation,
            clientMessageID: clientMessageID
        )
    }

    func streamTaskResults(conversationID _: String) -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { $0.finish() }
    }

    func fetchSecretRequests(conversationID _: String) async throws -> [SecretRequestView] {
        []
    }

    func respondToSecretRequest(requestID _: String, submission _: SecretSubmissionPayload) async throws -> SecretRequestView {
        throw GatewayClientError.invalidResponse
    }

    func fetchBrowserInteractions(conversationID _: String) async throws -> ConversationBrowserInteractionsPayload {
        .empty
    }

    func peekBrowserInputForm(formID _: String) async throws -> BrowserInputFormStartData {
        throw GatewayClientError.invalidResponse
    }

    func startBrowserInputForm(formID _: String) async throws -> BrowserInputFormStartData {
        throw GatewayClientError.invalidResponse
    }

    func stageBrowserInputFormPage(
        formID _: String,
        pageID _: String,
        values _: [String: String],
        saveToVault _: Bool?
    ) async throws -> BrowserInputStageResponse {
        throw GatewayClientError.invalidResponse
    }

    func submitBrowserInputForm(
        formID _: String,
        payload _: BrowserInputSubmitPayload,
        idempotencyKey _: UUID
    ) async throws -> BrowserInputSubmitResponse {
        throw GatewayClientError.invalidResponse
    }

    func openBrowserTakeover(
        assistanceID _: String,
        conversationID _: String,
        clientID _: String?,
        autoAcquireControl _: Bool
    ) async throws -> BrowserTakeoverOpenResponse {
        throw GatewayClientError.invalidResponse
    }

    @discardableResult
    func dismissBrowserTakeover(
        assistanceID _: String,
        conversationID _: String,
        clientID _: String?
    ) async throws -> BrowserTakeoverView? {
        nil
    }

    @discardableResult
    func completeBrowserTakeover(
        assistanceID _: String,
        conversationID _: String,
        clientID _: String?
    ) async throws -> BrowserTakeoverView? {
        nil
    }

    func streamBrowserInteractions(conversationID _: String) -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { $0.finish() }
    }

    func updateAgentServiceTier(conversationID: String, serviceTier: String) async throws -> SessionAgentConfiguration {
        let current = try await fetchAgentConfiguration(conversationID: conversationID)
        return SessionAgentConfiguration(
            model: current.model,
            thinkingLevel: current.thinkingLevel,
            configVersion: current.configVersion,
            serviceTier: serviceTier,
            transcriptId: current.transcriptId,
            workingDirectoryLocked: current.workingDirectoryLocked,
            effectiveWorkspacePath: current.effectiveWorkspacePath
        )
    }

    func fetchInteractionPolicy(conversationID _: String) async throws -> SessionInteractionPolicyPayload {
        SessionInteractionPolicyPayload(
            policy: SessionInteractionPolicyDetail(mode: "default", access: "configured", approvalTier: "auto"),
            approvalTier: "auto",
            nativeSandboxAvailable: nil,
            grants: []
        )
    }

    func updateInteractionPolicy(
        conversationID _: String,
        approvalTier: String?,
        mode: String?
    ) async throws -> SessionInteractionPolicyPayload {
        let tier = approvalTier ?? "auto"
        let resolvedMode = mode ?? "default"
        return SessionInteractionPolicyPayload(
            policy: SessionInteractionPolicyDetail(
                mode: resolvedMode,
                access: resolvedMode == "plan" ? "read-only" : "configured",
                approvalTier: tier
            ),
            approvalTier: tier,
            nativeSandboxAvailable: nil,
            grants: []
        )
    }

    func revokeSessionApprovalGrant(conversationID _: String, grantID _: String) async throws -> [SessionApprovalGrant] {
        []
    }

    func fetchTrustPolicy() async throws -> TrustPolicyPayload {
        TrustPolicyPayload(defaultActionLevel: "confirm", defaultApprovalTier: "auto", nativeSandboxAvailable: nil)
    }

    func updateDefaultApprovalTier(_ tier: String) async throws -> TrustPolicyPayload {
        TrustPolicyPayload(defaultActionLevel: "confirm", defaultApprovalTier: tier, nativeSandboxAvailable: nil)
    }
}

struct GatewayClient: GatewayServing, Sendable {
    nonisolated(unsafe) static var cloudWakeRetryDelayOverride: Double?
    nonisolated(unsafe) static var selfHostedRetryDelaysOverride: [Double]?

    let configuration: GatewayConfiguration
    let session: URLSession
    let decoder: JSONDecoder
    private let historyCacheOverride: ConversationHistoryCacheStore?

    init(
        configuration: GatewayConfiguration,
        session: URLSession = .shared,
        historyCache: ConversationHistoryCacheStore? = nil
    ) {
        self.configuration = configuration
        self.session = session === URLSession.shared && XopcLinkLoopback.guardToken(for: configuration.baseURL) != nil
            ? XopcLinkLoopback.session : session
        decoder = JSONDecoder()
        historyCacheOverride = historyCache
    }

    var historyCacheStore: ConversationHistoryCacheStore? {
        if let historyCacheOverride {
            return historyCacheOverride
        }
        return configuration.localIdentity != nil ? ConversationHistoryCacheStore.shared : nil
    }

    var historyCacheScope: String {
        ComposerDraftStore.accountScope(identity: configuration.localIdentity ?? configuration.baseURL.absoluteString)
    }

    func fetchAgents() async throws -> AgentCatalog {
        let envelope: GatewayEnvelope<AgentCatalog> = try await request(path: "/api/agents")
        guard envelope.isSuccessful, let catalog = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法读取助手列表")
        }
        return catalog
    }

    func fetchConversations(search: String = "", offset: Int = 0) async throws -> ConversationPage {
        var query = [
            URLQueryItem(name: "limit", value: "50"),
            URLQueryItem(name: "offset", value: String(offset)),
            URLQueryItem(name: "channel", value: "webchat"),
            URLQueryItem(name: "sortBy", value: "updatedAt"),
            URLQueryItem(name: "sortOrder", value: "desc")
        ]
        if !search.isEmpty {
            query.append(URLQueryItem(name: "search", value: search))
        } else {
            query.append(URLQueryItem(name: "rootConversationsOnly", value: "true"))
        }
        return try await request(path: "/api/sessions", queryItems: query)
    }

    func fetchConversationHistory(search: String, offset: Int, scope: ConversationHistoryScope) async throws -> ConversationPage {
        try await fetchConversationHistory(search: search, offset: offset, scope: scope, pinnedOnly: false)
    }

    func fetchPinnedConversationHistory(offset: Int, scope: ConversationHistoryScope) async throws -> ConversationPage {
        try await fetchConversationHistory(search: "", offset: offset, scope: scope, pinnedOnly: true)
    }

    func fetchConversationHistory(search: String, offset: Int, scope: ConversationHistoryScope,
                                  pinnedOnly: Bool, sidebarFilter: SidebarSessionFilter = .all) async throws -> ConversationPage
    {
        try await request(path: "/api/sessions", queryItems: conversationHistoryQuery(
            search: search, offset: offset, scope: scope, pinnedOnly: pinnedOnly, sidebarFilter: sidebarFilter
        ))
    }

    func fetchMobileConversations(
        scope: ConversationHistoryScope, cursor: String?, sidebar: Bool, excluding: String?
    ) async throws -> ConversationPage? {
        try await fetchMobileConversations(
            scope: scope, cursor: cursor, sidebar: sidebar, excluding: excluding, sidebarFilter: .all
        )
    }

    func conversationHistoryQuery(
        search: String, offset: Int, scope: ConversationHistoryScope, pinnedOnly: Bool,
        sidebarFilter: SidebarSessionFilter = .all
    ) -> [URLQueryItem] {
        var query = [
            URLQueryItem(name: "limit", value: "50"),
            URLQueryItem(name: "offset", value: String(offset)),
            URLQueryItem(name: "excludeArchived", value: "true")
        ]
        if pinnedOnly {
            query.append(URLQueryItem(name: "status", value: "pinned"))
        }
        if !search.isEmpty {
            query.append(URLQueryItem(name: "search", value: search))
        }
        if search.isEmpty {
            query.append(URLQueryItem(name: "rootConversationsOnly", value: "true"))
        }
        switch scope {
        case .recent:
            break
        case .unassigned:
            query.append(URLQueryItem(name: "unassigned", value: "true"))
        case let .project(id):
            query.append(URLQueryItem(name: "projectId", value: id))
        case let .expert(id):
            query += [
                URLQueryItem(name: "agentId", value: id),
                URLQueryItem(name: "sources", value: "workbench"),
                URLQueryItem(name: "purposes", value: "chat"),
                URLQueryItem(name: "activity", value: "manual")
            ]
            if !search.isEmpty {
                query.append(URLQueryItem(name: "rootConversationsOnly", value: "true"))
            }
            return query
        }
        if sidebarFilter != .all {
            query.append(URLQueryItem(name: "sidebarFilter", value: sidebarFilter.rawValue))
        }
        return query
    }

    func cachedHistory(conversationID: String) async -> ConversationHistory? {
        guard let store = historyCacheStore,
              let data = await store.readData(scope: historyCacheScope, conversationID: conversationID)
        else { return nil }
        if let decoded = try? decoder.decode(ConversationHistory.self, from: data) {
            return decoded
        }
        await store.removeConversation(conversationID, scope: historyCacheScope)
        return nil
    }

    func fetchOlderHistory(conversationID: String, before: String) async throws -> ConversationHistory {
        let data = try await requestRawJSON(
            path: "/api/sessions/\(conversationID)/history",
            queryItems: [
                URLQueryItem(name: "view", value: "compact"),
                URLQueryItem(name: "limit", value: "50"),
                URLQueryItem(name: "before", value: before)
            ]
        )
        return try decoder.decode(ConversationHistory.self, from: data)
    }

    func fetchHistory(conversationID: String) async throws -> ConversationHistory {
        let store = historyCacheStore
        let scope = historyCacheScope
        let cachedData = await store?.readData(scope: scope, conversationID: conversationID)
        let syncToken = cachedData.flatMap { ConversationHistoryCacheStore.extractSyncToken(from: $0) }
        var queryItems = [
            URLQueryItem(name: "view", value: "compact"),
            URLQueryItem(name: "limit", value: "50")
        ]
        if let syncToken {
            queryItems.append(URLQueryItem(name: "syncToken", value: syncToken))
        }
        let incomingData = try await requestRawJSON(
            path: "/api/sessions/\(conversationID)/history",
            queryItems: queryItems
        )
        let effectiveData = if let cachedData {
            ConversationHistoryCacheStore.mergeIncrementalWire(cached: cachedData, incoming: incomingData)
        } else {
            incomingData
        }
        do {
            let decoded = try decoder.decode(ConversationHistory.self, from: effectiveData)
            if let store, decoded.session.transcriptId != nil {
                await store.writeData(effectiveData, scope: scope, conversationID: conversationID)
            }
            return decoded
        } catch {
            if cachedData != nil {
                await store?.removeConversation(conversationID, scope: scope)
                if syncToken != nil {
                    let freshData = try await requestRawJSON(
                        path: "/api/sessions/\(conversationID)/history",
                        queryItems: [
                            URLQueryItem(name: "view", value: "compact"),
                            URLQueryItem(name: "limit", value: "50")
                        ]
                    )
                    do {
                        let decoded = try decoder.decode(ConversationHistory.self, from: freshData)
                        if let store, decoded.session.transcriptId != nil {
                            await store.writeData(freshData, scope: scope, conversationID: conversationID)
                        }
                        return decoded
                    } catch {
                        throw GatewayClientError.invalidPayload(error.localizedDescription)
                    }
                }
            }
            throw GatewayClientError.invalidPayload(error.localizedDescription)
        }
    }

    func fetchContext(conversationID: String) async throws -> ConversationContextSummary {
        let response: ConversationContextResponse = try await request(
            path: "/api/sessions/\(conversationID)/context-summary"
        )
        return response.summary
    }

    func fetchActiveRun(conversationID: String) async throws -> ActiveRun {
        let envelope: GatewayEnvelope<ActiveRun> = try await request(path: "/api/sessions/\(conversationID)/run")
        guard envelope.isSuccessful, let run = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法读取执行状态")
        }
        return run
    }

    @discardableResult
    func abort(runID: String) async throws -> AbortResult {
        let body = try encoder.encode(AbortCommand(runId: runID))
        let envelope: GatewayEnvelope<AbortResult> = try await request(
            path: "/api/agent/abort",
            method: "POST",
            body: body
        )
        guard envelope.isSuccessful else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法停止执行")
        }
        return envelope.payload ?? AbortResult(aborted: true, idle: true)
    }
}

struct MobileConversationListResponse: Decodable, Sendable {
    let view: String?
    let items: [ConversationSummary]
    let hasMore: Bool
    let childrenByConversationId: [String: SidebarTaskGroup]?
    let nextCursor: String?
}
