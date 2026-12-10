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
}

protocol GatewayServing: Sendable {
    func fetchAgents() async throws -> AgentCatalog
    func fetchConversationHistory(search: String, offset: Int, scope: ConversationHistoryScope) async throws -> ConversationPage
    func fetchPinnedConversationHistory(offset: Int, scope: ConversationHistoryScope) async throws -> ConversationPage
    func fetchMobileConversations(
        scope: ConversationHistoryScope, cursor: String?, sidebar: Bool, excluding: String?
    ) async throws -> ConversationPage?
    func fetchConversations(search: String, offset: Int) async throws -> ConversationPage
    func cachedHistory(conversationID: String) async -> ConversationHistory?
    func fetchHistory(conversationID: String) async throws -> ConversationHistory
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
    func sendMessage(
        _ text: String,
        attachments: [MessageAttachment],
        references: [ContextReference],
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
    func cachedHistory(conversationID _: String) async -> ConversationHistory? {
        nil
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
        if let historyCacheOverride { return historyCacheOverride }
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

    private func fetchConversationHistory(search: String, offset: Int, scope: ConversationHistoryScope,
                                          pinnedOnly: Bool) async throws -> ConversationPage
    {
        try await request(path: "/api/sessions", queryItems: conversationHistoryQuery(
            search: search, offset: offset, scope: scope, pinnedOnly: pinnedOnly
        ))
    }

    func fetchMobileConversations(
        scope: ConversationHistoryScope, cursor: String?, sidebar: Bool, excluding: String?
    ) async throws -> ConversationPage? {
        var query = conversationHistoryQuery(search: "", offset: 0, scope: scope, pinnedOnly: false)
        query.append(URLQueryItem(name: "view", value: "mobile"))
        if sidebar {
            query.append(URLQueryItem(name: "sidebar", value: "true"))
        }
        if let cursor {
            query.append(URLQueryItem(name: "cursor", value: cursor))
        }
        if let excluding {
            query.append(URLQueryItem(name: "excludeConversationId", value: excluding))
        }
        let response: MobileConversationListResponse = try await request(path: "/api/sessions", queryItems: query)
        guard response.view == "mobile" else {
            if cursor != nil {
                throw GatewayClientError.invalidResponse
            }
            return nil
        }
        guard response.hasMore == (response.nextCursor?.isEmpty == false),
              !response.hasMore || !response.items.isEmpty, response.nextCursor != cursor || cursor == nil
        else { throw GatewayClientError.invalidResponse }
        return ConversationPage(items: response.items, total: response.items.count, hasMore: response.hasMore,
                                childrenByConversationId: response.childrenByConversationId, nextCursor: response.nextCursor)
    }

    private func conversationHistoryQuery(
        search: String, offset: Int, scope: ConversationHistoryScope, pinnedOnly: Bool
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
        query.append(URLQueryItem(name: "excludeAutomationRuns", value: "true"))
        return query
    }

    func cachedHistory(conversationID: String) async -> ConversationHistory? {
        guard let store = historyCacheStore,
              let data = await store.readData(scope: historyCacheScope, conversationID: conversationID)
        else { return nil }
        return try? decoder.decode(ConversationHistory.self, from: data)
    }

    func fetchHistory(conversationID: String) async throws -> ConversationHistory {
        let store = historyCacheStore
        let scope = historyCacheScope
        let cachedData = await store?.readData(scope: scope, conversationID: conversationID)
        var queryItems = [
            URLQueryItem(name: "view", value: "compact"),
            URLQueryItem(name: "limit", value: "50")
        ]
        if let cachedData, let syncToken = ConversationHistoryCacheStore.extractSyncToken(from: cachedData) {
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
            throw GatewayClientError.invalidPayload(error.localizedDescription)
        }
    }

    func fetchExecutionDetail(conversationID: String, turnID: String) async throws -> ExecutionDetail {
        let response: ExecutionDetailEnvelope = try await request(
            path: "/api/sessions/\(conversationID)/execution-detail",
            queryItems: [URLQueryItem(name: "turnId", value: turnID)]
        )
        guard response.detail.turnId == turnID else {
            throw GatewayClientError.invalidResponse
        }
        return response.detail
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

    private func issueRealtimeTicket(clientID: String) async throws -> RealtimeTicket {
        let body = try encoder.encode(RealtimeTicketCommand(
            clientId: clientID,
            clientKind: "mobile",
            protocolVersion: 2
        ))
        let envelope: GatewayEnvelope<RealtimeTicket> = try await request(
            path: "/api/realtime/tickets",
            method: "POST",
            body: body
        )
        guard envelope.isSuccessful, let ticket = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法建立实时连接")
        }
        guard ticket.realtime.minVersion <= 2, ticket.realtime.maxVersion >= 2 else {
            throw GatewayClientError.server("当前 Gateway 与 iOS 客户端的实时协议版本不兼容")
        }
        return ticket
    }
}

private struct MobileConversationListResponse: Decodable, Sendable {
    let view: String?
    let items: [ConversationSummary]
    let hasMore: Bool
    let childrenByConversationId: [String: SidebarTaskGroup]?
    let nextCursor: String?
}

extension GatewayClient {
    func requestRawJSON(
        path: String,
        queryItems: [URLQueryItem] = [],
        method: String = "GET",
        body: Data? = nil,
        idempotencyKey: UUID? = nil,
        timeout: TimeInterval? = nil,
        extraHeaders: [String: String] = [:],
        mapHTTPError: (@Sendable (Int, GatewayErrorPayload?) -> GatewayClientError?)? = nil
    ) async throws -> Data {
        let url = try makeURL(path: path, queryItems: queryItems)
        var request = URLRequest(url: url)
        if let timeout {
            request.timeoutInterval = timeout
        }
        request.httpMethod = method
        request.httpBody = body
        if let idempotencyKey {
            request.setValue(idempotencyKey.uuidString, forHTTPHeaderField: "Idempotency-Key")
        }
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if body != nil {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        request.setValue(Locale.preferredLanguages.first, forHTTPHeaderField: "Accept-Language")
        if !configuration.token.isEmpty {
            request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        for (headerKey, headerValue) in extraHeaders where !headerValue.isEmpty {
            request.setValue(headerValue, forHTTPHeaderField: headerKey)
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(request))
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw GatewayClientError.transport
        }
        guard let httpResponse = response as? HTTPURLResponse else {
            throw GatewayClientError.invalidResponse
        }
        guard (200 ..< 300).contains(httpResponse.statusCode) else {
            let body = (try? decoder.decode(GatewayEnvelope<IgnoredResponse>.self, from: data))?.error
                ?? (try? decoder.decode(GatewayErrorPayload.self, from: data))
            if let mapped = mapHTTPError?(httpResponse.statusCode, body) {
                throw mapped
            }
            throw GatewayClientError.http(
                statusCode: httpResponse.statusCode,
                message: body?.message
            )
        }
        return data
    }

    func request<Response: Decodable>(
        path: String,
        queryItems: [URLQueryItem] = [],
        method: String = "GET",
        body: Data? = nil,
        idempotencyKey: UUID? = nil,
        timeout: TimeInterval? = nil,
        extraHeaders: [String: String] = [:],
        mapHTTPError: (@Sendable (Int, GatewayErrorPayload?) -> GatewayClientError?)? = nil
    ) async throws -> Response {
        let data = try await requestRawJSON(
            path: path,
            queryItems: queryItems,
            method: method,
            body: body,
            idempotencyKey: idempotencyKey,
            timeout: timeout,
            extraHeaders: extraHeaders,
            mapHTTPError: mapHTTPError
        )
        do {
            return try decoder.decode(Response.self, from: data)
        } catch {
            throw GatewayClientError.invalidPayload(error.localizedDescription)
        }
    }

    func requestData(
        path: String,
        queryItems: [URLQueryItem] = [],
        expectedETag: String? = nil
    ) async throws -> Data {
        let url = try makeURL(path: path, queryItems: queryItems)
        var request = URLRequest(url: url)
        request.setValue(Locale.preferredLanguages.first, forHTTPHeaderField: "Accept-Language")
        if !configuration.token.isEmpty {
            request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(request))
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw GatewayClientError.transport
        }
        guard let httpResponse = response as? HTTPURLResponse else {
            throw GatewayClientError.invalidResponse
        }
        guard (200 ..< 300).contains(httpResponse.statusCode) else {
            let body = try? decoder.decode(GatewayErrorPayload.self, from: data)
            throw GatewayClientError.http(statusCode: httpResponse.statusCode, message: body?.message)
        }
        if let expectedETag, httpResponse.value(forHTTPHeaderField: "ETag") != expectedETag {
            throw GatewayClientError.http(statusCode: 409, message: nil)
        }
        return data
    }

    var encoder: JSONEncoder {
        JSONEncoder()
    }

    func pathSegment(_ raw: String) throws -> String {
        guard ChatMessageLink.validResourceID(raw) else { throw GatewayClientError.invalidURL }
        return raw
    }

    func makeURL(path: String, queryItems: [URLQueryItem]) throws -> URL {
        guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("\\"),
              path.rangeOfCharacter(from: .controlCharacters) == nil,
              !path.split(separator: "/", omittingEmptySubsequences: false).dropFirst().contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }),
              var components = URLComponents(
                  url: configuration.baseURL.appending(path: path),
                  resolvingAgainstBaseURL: false
              )
        else {
            throw GatewayClientError.invalidURL
        }
        components.queryItems = queryItems.isEmpty ? nil : queryItems
        guard let url = components.url else {
            throw GatewayClientError.invalidURL
        }
        return url
    }
}
