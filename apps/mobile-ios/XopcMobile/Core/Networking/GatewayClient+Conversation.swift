import Foundation

struct RecentConversationPage {
    let items: [ConversationSummary]
    let nextOffset: Int?
    var nextCursor: String?
}

extension GatewayServing {
    func fetchRecentConversations(startOffset: Int = 0) async throws -> RecentConversationPage {
        var recent: [ConversationSummary] = []
        var seen: Set<String> = []
        var offset = startOffset
        repeat {
            try Task.checkCancellation()
            let page = try await fetchConversationHistory(search: "", offset: offset, scope: .recent)
            recent.append(contentsOf: page.items.filter { $0.isRecentSidebarCandidate && seen.insert($0.id).inserted })
            offset += page.items.count
            let more = page.hasMore && !page.items.isEmpty
            if recent.count >= 7 || !more {
                return RecentConversationPage(items: recent, nextOffset: more ? offset : nil)
            }
        } while true
    }
}

extension GatewayClient {
    func fetchMobileConversations(
        scope: ConversationHistoryScope,
        cursor: String?,
        sidebar: Bool,
        excluding: String?,
        sidebarFilter: SidebarSessionFilter
    ) async throws -> ConversationPage? {
        var query = conversationHistoryQuery(
            search: "", offset: 0, scope: scope, pinnedOnly: false, sidebarFilter: sidebarFilter
        )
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

    func fetchSidebarConversations(
        startOffset: Int,
        cursor: String? = nil,
        excluding: String? = nil,
        sidebarFilter: SidebarSessionFilter = .all
    ) async throws -> RecentConversationPage {
        if startOffset == 0 || cursor != nil, let page = try await fetchMobileConversations(
            scope: .recent, cursor: cursor, sidebar: true, excluding: excluding, sidebarFilter: sidebarFilter
        ) {
            return RecentConversationPage(
                items: page.items.filter { $0.matchesSidebarFilter(sidebarFilter) },
                nextOffset: page.hasMore ? startOffset + page.items.count : nil,
                nextCursor: page.nextCursor
            )
        }
        guard startOffset == 0 else {
            return try await fetchFilteredRecentConversations(startOffset: startOffset, sidebarFilter: sidebarFilter)
        }
        async let recents = fetchFilteredRecentConversations(sidebarFilter: sidebarFilter)
        var pinned: [ConversationSummary] = []
        var seen: Set<String> = []
        var offset = 0
        while true {
            try Task.checkCancellation()
            let page = try await fetchConversationHistory(
                search: "", offset: offset, scope: .recent, pinnedOnly: true, sidebarFilter: sidebarFilter
            )
            pinned += page.items.filter {
                $0.status == "pinned" && $0.isRecentSidebarCandidate && $0.matchesSidebarFilter(sidebarFilter) && seen.insert($0.id).inserted
            }
            guard page.hasMore, !page.items.isEmpty else { break }
            offset += page.items.count
        }
        let recent = try await recents
        return RecentConversationPage(items: pinned + recent.items.filter { seen.insert($0.id).inserted },
                                      nextOffset: recent.nextOffset)
    }

    private func fetchFilteredRecentConversations(
        startOffset: Int = 0, sidebarFilter: SidebarSessionFilter
    ) async throws -> RecentConversationPage {
        var recent: [ConversationSummary] = []
        var seen: Set<String> = []
        var offset = startOffset
        repeat {
            try Task.checkCancellation()
            let page = try await fetchConversationHistory(
                search: "", offset: offset, scope: .recent, pinnedOnly: false, sidebarFilter: sidebarFilter
            )
            recent.append(contentsOf: page.items.filter {
                $0.isRecentSidebarCandidate && $0.matchesSidebarFilter(sidebarFilter) && seen.insert($0.id).inserted
            })
            offset += page.items.count
            let more = page.hasMore && !page.items.isEmpty
            if recent.count >= 7 || !more {
                return RecentConversationPage(items: recent, nextOffset: more ? offset : nil)
            }
        } while true
    }

    func fetchSidebarChatList(
        projectLimit: Int = 12,
        projectOffset: Int = 0,
        sessionPreviewLimit: Int = 5,
        inboxLimit: Int = 20,
        staleDays: Int = 60,
        includeConversationID: String? = nil,
        sidebarFilter: SidebarSessionFilter = .all
    ) async throws -> SidebarChatListResponse {
        var query = [
            URLQueryItem(name: "projectLimit", value: String(projectLimit)),
            URLQueryItem(name: "projectOffset", value: String(projectOffset)),
            URLQueryItem(name: "sessionPreviewLimit", value: String(sessionPreviewLimit)),
            URLQueryItem(name: "inboxLimit", value: String(inboxLimit)),
            URLQueryItem(name: "inboxOffset", value: "0"),
            URLQueryItem(name: "staleDays", value: String(staleDays))
        ]
        if let includeConversationID, !includeConversationID.isEmpty {
            query.append(URLQueryItem(name: "includeConversationId", value: includeConversationID))
        }
        if sidebarFilter != .all {
            query.append(URLQueryItem(name: "sidebarFilter", value: sidebarFilter.rawValue))
        }
        return try await request(path: "/api/sidebar/chat-list", queryItems: query)
    }

    func fetchArchivedConversations(
        offset: Int = 0, limit: Int = 20, sidebarFilter: SidebarSessionFilter = .all
    ) async throws -> ConversationPage {
        var query = [
            URLQueryItem(name: "status", value: "archived"),
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "offset", value: String(offset)),
            URLQueryItem(name: "rootConversationsOnly", value: "true")
        ]
        if sidebarFilter != .all {
            query.append(URLQueryItem(name: "sidebarFilter", value: sidebarFilter.rawValue))
        }
        return try await request(path: "/api/sessions", queryItems: query)
    }

    func ensureTaskConversation(taskID: String) async throws -> String {
        let response: TaskConversationCreation = try await request(
            path: "/api/tasks/\(taskID)/conversation", method: "POST"
        )
        guard response.ok, !response.conversationId.isEmpty else {
            throw GatewayClientError.server("无法创建任务对话")
        }
        return response.conversationId
    }

    func fetchClarification(conversationID: String) async throws -> ClarificationRequest? {
        let envelope: GatewayEnvelope<ClarificationSnapshot> = try await request(
            path: "/api/sessions/\(conversationID)/clarification"
        )
        guard envelope.isSuccessful, let snapshot = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法读取澄清请求")
        }
        guard var prompt = snapshot.clarification, prompt.isOpen else { return nil }
        guard [1, 2].contains(prompt.schemaVersion ?? 1), prompt.schemaVersion != 2 || prompt.validQuestions else { throw GatewayClientError.server("不支持的澄清请求") }
        prompt.clockOffset = snapshot.serverTime - Int(Date().timeIntervalSince1970 * 1000)
        if prompt.schemaVersion == 2 {
            let identity: GatewayEnvelope<ClarificationPrincipal> = try await request(path: "/api/endpoint-tools/compatibility")
            prompt.scope = ClarificationPersistence.scope(configuration.baseURL.absoluteString + ":" + (identity.payload?.deviceId ?? configuration.token))
        }
        return prompt
    }

    func respondToClarification(
        _ clarification: ClarificationRequest,
        command: ClarificationResponseCommand
    ) async throws {
        let body = try encoder.encode(command)
        let envelope: GatewayEnvelope<IgnoredResponse> = try await request(
            path: "/api/clarifications/\(clarification.id)/responses",
            method: "POST",
            body: body
        )
        guard envelope.isSuccessful else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法提交澄清回答")
        }
    }

    func fetchModels(agentID: String) async throws -> ChatModelCatalog {
        let envelope: GatewayEnvelope<ChatModelCatalog> = try await request(
            path: "/api/models",
            queryItems: [URLQueryItem(name: "agentId", value: agentID)]
        )
        guard envelope.isSuccessful, let catalog = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法读取模型列表")
        }
        return catalog
    }

    func fetchAgentConfiguration(conversationID: String) async throws -> SessionAgentConfiguration {
        let envelope: GatewayEnvelope<SessionAgentConfiguration> = try await request(
            path: "/api/sessions/\(conversationID)/agent-config"
        )
        guard envelope.isSuccessful, let configuration = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法读取会话配置")
        }
        return configuration
    }

    func updateAgentConfiguration(
        conversationID: String,
        model: String,
        thinkingLevel: String,
        configVersion: Int?
    ) async throws -> SessionAgentConfiguration {
        let body = try encoder.encode(AgentConfigurationCommand(
            model: model, thinkingLevel: thinkingLevel, serviceTier: nil, configVersion: configVersion
        ))
        let envelope: GatewayEnvelope<SessionAgentConfiguration> = try await request(
            path: "/api/sessions/\(conversationID)/agent-config",
            method: "PATCH",
            body: body
        )
        guard envelope.isSuccessful, let saved = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法更新会话配置")
        }
        return saved
    }

    func updateAgentServiceTier(
        conversationID: String,
        serviceTier: String
    ) async throws -> SessionAgentConfiguration {
        let body = try encoder.encode(AgentConfigurationCommand(
            model: nil, thinkingLevel: nil, serviceTier: serviceTier, configVersion: nil
        ))
        let envelope: GatewayEnvelope<SessionAgentConfiguration> = try await request(
            path: "/api/sessions/\(conversationID)/agent-config",
            method: "PATCH",
            body: body
        )
        guard envelope.isSuccessful, let saved = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法更新速度档位")
        }
        return saved
    }

    func fetchInteractionPolicy(conversationID: String) async throws -> SessionInteractionPolicyPayload {
        let envelope: GatewayEnvelope<SessionInteractionPolicyPayload> = try await request(
            path: "/api/sessions/\(conversationID)/interaction-policy"
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法读取审批策略")
        }
        return payload
    }

    func updateInteractionPolicy(
        conversationID: String,
        approvalTier: String?,
        mode: String?
    ) async throws -> SessionInteractionPolicyPayload {
        struct PatchBody: Encodable {
            let approvalTier: String?
            let mode: String?
        }
        let body = try encoder.encode(PatchBody(approvalTier: approvalTier, mode: mode))
        let envelope: GatewayEnvelope<SessionInteractionPolicyPayload> = try await request(
            path: "/api/sessions/\(conversationID)/interaction-policy",
            method: "PATCH",
            body: body
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法更新审批策略")
        }
        return payload
    }

    func revokeSessionApprovalGrant(conversationID: String, grantID: String) async throws -> [SessionApprovalGrant] {
        let escaped = grantID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? grantID
        let envelope: GatewayEnvelope<SessionApprovalRevokePayload> = try await request(
            path: "/api/sessions/\(conversationID)/approvals/\(escaped)",
            method: "DELETE"
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法撤销授权")
        }
        return payload.grants ?? []
    }

    func fetchTrustPolicy() async throws -> TrustPolicyPayload {
        let envelope: GatewayEnvelope<TrustPolicyPayload> = try await request(
            path: "/api/settings/trust-policy"
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法读取默认审批策略")
        }
        return payload
    }

    func updateDefaultApprovalTier(_ tier: String) async throws -> TrustPolicyPayload {
        struct PatchBody: Encodable {
            let defaultApprovalTier: String
        }
        let body = try encoder.encode(PatchBody(defaultApprovalTier: tier))
        let envelope: GatewayEnvelope<TrustPolicyPayload> = try await request(
            path: "/api/settings/trust-policy",
            method: "PATCH",
            body: body
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法保存默认审批策略")
        }
        return payload
    }

    func fetchProjectEnvironmentOptions(projectID: String) async throws -> ProjectEnvironmentOptions {
        let response: ProjectEnvironmentOptionsResponse = try await request(
            path: "/api/projects/\(projectID)/environment-options"
        )
        guard response.ok else { throw GatewayClientError.invalidResponse }
        return response.options
    }

    func listHostDirectories(path: String) async throws -> HostDirectories {
        let envelope: GatewayEnvelope<HostDirectories> = try await request(
            path: "/api/host/fs/list",
            queryItems: path.isEmpty ? [] : [URLQueryItem(name: "path", value: path)]
        )
        guard envelope.isSuccessful, let directories = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法读取工作目录")
        }
        return directories
    }

    func setSessionWorkingDirectory(conversationID: String, path: String) async throws {
        let body = try encoder.encode(WorkingDirectoryCommand(workingDirectory: path))
        let envelope: GatewayEnvelope<SessionAgentConfiguration> = try await request(
            path: "/api/sessions/\(conversationID)/agent-config", method: "PATCH", body: body
        )
        guard envelope.isSuccessful else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法更新工作目录")
        }
    }

    private func encodedSessionPathSegment(_ id: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/")
        return id.addingPercentEncoding(withAllowedCharacters: allowed) ?? id
    }

    func renameConversation(id: String, name: String) async throws {
        let body = try encoder.encode(RenameConversationCommand(name: name))
        let encodedID = encodedSessionPathSegment(id)
        let _: IgnoredResponse = try await request(
            path: "/api/sessions/\(encodedID)/rename",
            method: "POST",
            body: body
        )
    }

    func mutateConversation(id: String, action: ConversationMutation) async throws {
        let encodedID = encodedSessionPathSegment(id)
        let _: IgnoredResponse = try await request(
            path: "/api/sessions/\(encodedID)/\(action.rawValue)",
            method: "POST",
            body: encoder.encode(EmptyCommand())
        )
    }

    func deleteConversation(id: String) async throws {
        let encodedID = encodedSessionPathSegment(id)
        let response: ConversationDeleteResponse = try await request(path: "/api/sessions/\(encodedID)", method: "DELETE")
        guard response.deleted else { throw GatewayClientError.server("无法删除对话") }
        await historyCacheStore?.removeConversation(id, scope: historyCacheScope)
    }

    func handoffConversation(
        id: String,
        targetAgentID: String,
        confirmRestrictedContext: Bool = true
    ) async throws -> SessionHandoffResponse {
        let body = try encoder.encode(SessionHandoffCommand(
            targetAgentId: targetAgentID,
            confirmRestrictedContext: confirmRestrictedContext
        ))
        let response: SessionHandoffResponse = try await request(
            path: "/api/sessions/\(id)/handoff",
            method: "POST",
            body: body
        )
        guard response.ok else {
            throw GatewayClientError.invalidResponse
        }
        return response
    }
}

private struct SessionHandoffCommand: Encodable {
    let targetAgentId: String
    let confirmRestrictedContext: Bool
}

private struct TaskConversationCreation: Decodable {
    let ok: Bool
    let conversationId: String
}

struct ProjectEnvironmentOptions: Decodable, Sendable {
    let localAvailable: Bool
    let worktreeUnavailableReason: String?
}

private struct ConversationDeleteResponse: Decodable {
    let deleted: Bool
}

private struct ProjectEnvironmentOptionsResponse: Decodable {
    let ok: Bool
    let options: ProjectEnvironmentOptions
}

struct HostDirectories: Decodable, Sendable {
    let currentPath: String
    let parentPath: String?
    let entries: [HostDirectoryEntry]
}

struct HostDirectoryEntry: Decodable, Identifiable, Sendable {
    let name: String
    let absolutePath: String
    let isDirectory: Bool

    var id: String {
        absolutePath
    }
}

private struct WorkingDirectoryCommand: Encodable {
    let workingDirectory: String
}

private extension ConversationSummary {
    var isRecentSidebarCandidate: Bool {
        status != "archived" && messageCount > 0
    }
}
