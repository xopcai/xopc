import Foundation

private actor SessionAppendConfigCache {
    static let shared = SessionAppendConfigCache()
    private var entries: [String: (transcriptId: String, configVersion: Int)] = [:]

    func get(_ key: String) -> (transcriptId: String, configVersion: Int)? {
        entries[key]
    }

    func set(_ key: String, transcriptId: String, configVersion: Int) {
        entries[key] = (transcriptId, configVersion)
    }

    func invalidate(_ key: String) {
        entries.removeValue(forKey: key)
    }
}

extension GatewayClient {
    private func appendConfigCacheKey(for conversationID: String) -> String {
        "\(configuration.baseURL.absoluteString)|\(conversationID)"
    }

    func sendMessage(
        _ text: String,
        attachments: [MessageAttachment],
        references: [ContextReference],
        replyTo: MessageReplyToCommand? = nil,
        to conversation: ConversationSelection,
        clientMessageID: String
    ) async throws -> SessionCommandResult {
        if !conversation.isDraft, Self.isTaskDestructiveCommand(text) {
            let context = try await fetchContext(conversationID: conversation.id)
            guard !context.unavailableSections.contains("work") else {
                throw GatewayClientError.server("会话任务归属暂不可用，请稍后重试")
            }
            if context.work.task != nil {
                throw GatewayClientError.server("任务需要保留连续对话，不能在这里重置或归档")
            }
        }
        let body = try await messageBody(
            text,
            attachments: attachments,
            references: references,
            replyTo: replyTo,
            conversation: conversation,
            clientMessageID: clientMessageID,
            allowCachedConfig: true
        )
        do {
            return try await submitMessageBody(body, conversation: conversation, clientMessageID: clientMessageID)
        } catch GatewayClientError.http(409, _) where !conversation.isDraft {
            await SessionAppendConfigCache.shared.invalidate(appendConfigCacheKey(for: conversation.id))
            let refreshedBody = try await messageBody(
                text,
                attachments: attachments,
                references: references,
                replyTo: replyTo,
                conversation: conversation,
                clientMessageID: clientMessageID,
                allowCachedConfig: false
            )
            return try await submitMessageBody(refreshedBody, conversation: conversation, clientMessageID: clientMessageID)
        }
    }

    func submitMessageBody(
        _ body: Data, conversation: ConversationSelection, clientMessageID: String
    ) async throws -> SessionCommandResult {
        let sessionPath = "/api/sessions/\(conversation.id)"
        let inputPath = conversation.taskID.map { "/api/tasks/\($0)/inputs" } ?? "\(sessionPath)/inputs"
        let compact = [URLQueryItem(name: "view", value: "compact")]
        let envelope: GatewayEnvelope<SessionCommandResult>
        do {
            let headers = conversation.taskID == nil ? [:] : ["X-Xopc-Expected-Session-Key": conversation.id]
            envelope = try await request(path: inputPath, queryItems: compact, method: "POST", body: body, extraHeaders: headers)
        } catch let error as GatewayClientError where error.isConnectionInterruption {
            try Task.checkCancellation()
            let receiptPath = try "\(sessionPath)/input-receipts/\(pathSegment(clientMessageID))"
            let saved: GatewayEnvelope<SessionCommandResult>? = try? await request(path: receiptPath, queryItems: compact, timeout: 4)
            try Task.checkCancellation()
            guard let saved, saved.isSuccessful, let result = saved.payload,
                  result.receipt.conversationId == conversation.id, result.receipt.clientMessageId == clientMessageID
            else { throw error }
            return result
        }
        guard envelope.isSuccessful, let result = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "消息未被 Gateway 接受")
        }
        return result
    }

    func deliverQueuedInput(_ item: QueuedChatInput) async throws -> String {
        let conversation = item.conversation
        let transcript = conversation.transcriptId
        guard (conversation.isDraft && conversation.taskID == nil) || transcript?.isEmpty == false,
              !item.draft.text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/")
        else {
            throw GatewayClientError.invalidResponse
        }
        var result: SessionCommandResult?
        if item.attempted {
            do {
                let path = try "/api/sessions/\(conversation.id)/input-receipts/\(pathSegment(item.id))"
                let saved: GatewayEnvelope<SessionCommandResult> = try await request(
                    path: path, queryItems: [URLQueryItem(name: "view", value: "compact")], timeout: 5
                )
                guard saved.isSuccessful, let payload = saved.payload else { throw GatewayClientError.invalidResponse }
                result = payload
            } catch GatewayClientError.http(404, _) { /* No durable receipt yet. */ }
        }
        if result == nil {
            try Task.checkCancellation()
            let body = try await messageBody(
                item.draft.text, attachments: item.draft.attachments, references: item.draft.references,
                replyTo: item.draft.replyTo?.command,
                conversation: conversation, clientMessageID: item.id, expectedTranscript: transcript
            )
            try Task.checkCancellation()
            result = try await submitMessageBody(body, conversation: conversation, clientMessageID: item.id)
        }
        guard let result, result.receipt.clientMessageId == item.id, result.receipt.conversationId == conversation.id,
              !result.receipt.transcriptId.isEmpty, conversation.isDraft || result.receipt.transcriptId == transcript
        else { throw GatewayClientError.invalidResponse }
        return result.receipt.transcriptId
    }

    static func isTaskDestructiveCommand(_ text: String) -> Bool {
        let token = text.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
        guard token.hasPrefix("/") else { return false }
        let name = token.dropFirst().split(separator: "@", maxSplits: 1).first?.lowercased() ?? ""
        return ["new", "reset", "restart", "clear", "archive"].contains(name)
    }

    // swiftlint:disable:next function_parameter_count
    private func messageBody(
        _ text: String,
        attachments: [MessageAttachment],
        references: [ContextReference],
        replyTo: MessageReplyToCommand?,
        conversation: ConversationSelection,
        clientMessageID: String,
        expectedTranscript: String? = nil,
        allowCachedConfig: Bool = false
    ) async throws -> Data {
        async let origin = DeviceEndpointPool.shared.origin(for: self)
        if conversation.isDraft {
            let selection = try await startModelSelection(for: conversation)
            let readyOrigin = try await origin
            let input = inputCommand(text: text, attachments: attachments, references: references, replyTo: replyTo, origin: readyOrigin)
            return try encoder.encode(StartMessageCommand(
                clientMessageId: clientMessageID,
                creation: .init(
                    agentId: conversation.agentId,
                    projectId: conversation.projectId,
                    execution: conversation.executionMode.map { ExecutionCommand(mode: $0, baseRef: nil) },
                    temporary: false,
                    model: selection.model,
                    thinkingLevel: selection.thinking,
                    serviceTier: conversation.serviceTier,
                    agentSetupLanguage: conversation.agentSetupLanguage
                ),
                input: input,
                origin: readyOrigin
            ))
        }
        let resolvedConfig = try await resolveAppendConfig(for: conversation, preferCache: allowCachedConfig && expectedTranscript == nil)
        if let expectedTranscript, resolvedConfig.transcriptId != expectedTranscript {
            throw GatewayClientError.http(statusCode: 409, message: nil)
        }
        let readyOrigin = try await origin
        let input = inputCommand(text: text, attachments: attachments, references: references, replyTo: replyTo, origin: readyOrigin)
        return try encoder.encode(AppendMessageCommand(
            clientMessageId: clientMessageID,
            expectedTranscriptId: resolvedConfig.transcriptId,
            configVersion: resolvedConfig.configVersion,
            input: input,
            origin: readyOrigin
        ))
    }

    private func resolveAppendConfig(
        for conversation: ConversationSelection, preferCache: Bool
    ) async throws -> (transcriptId: String, configVersion: Int) {
        let cacheKey = appendConfigCacheKey(for: conversation.id)
        if preferCache, let cached = await SessionAppendConfigCache.shared.get(cacheKey) {
            return cached
        }
        let config = try await fetchAgentConfiguration(conversationID: conversation.id)
        let transcriptID: String?
        if let current = config.transcriptId {
            transcriptID = current
        } else {
            let history = try await fetchHistory(conversationID: conversation.id)
            transcriptID = history.session.transcriptId ?? conversation.transcriptId
        }
        guard let transcriptID, let configVersion = config.configVersion else {
            throw GatewayClientError.server("会话配置尚未就绪")
        }
        await SessionAppendConfigCache.shared.set(cacheKey, transcriptId: transcriptID, configVersion: configVersion)
        return (transcriptID, configVersion)
    }

    private func startModelSelection(for conversation: ConversationSelection) async throws -> (model: String, thinking: String) {
        if let model = conversation.model, let thinking = conversation.thinkingLevel {
            return (model, thinking)
        }
        let catalog = try await fetchModels(agentID: conversation.agentId)
        guard let model = conversation.model ?? catalog.defaultId ?? catalog.models.first?.id else {
            throw GatewayClientError.server("当前助手没有可用模型")
        }
        let thinking = conversation.thinkingLevel
            ?? catalog.models.first(where: { $0.id == model })?.thinking?.initialValue
            ?? "off"
        return (model, thinking)
    }

    func supportsMultiQuestion(_ versions: [Int]?) async -> Bool {
        if let versions {
            return versions.contains(2)
        }
        let health: ClarificationHealth? = try? await request(path: "/api/health")
        return health?.clarificationVersions?.contains(2) == true
    }

    private func inputCommand(
        text: String,
        attachments: [MessageAttachment],
        references: [ContextReference],
        replyTo: MessageReplyToCommand?,
        origin: DeviceEndpointOrigin
    ) -> MessageInputCommand {
        var input = MessageInputCommand(
            content: text,
            attachments: attachments.isEmpty ? nil : attachments.map {
                MessageAttachmentCommand(
                    type: $0.type,
                    name: $0.name,
                    mimeType: $0.mimeType,
                    size: $0.size,
                    data: $0.data
                )
            },
            contextRefs: references.isEmpty ? nil : references.map {
                ContextReferenceCommand(
                    kind: $0.kind.rawValue,
                    sourceId: $0.sourceId,
                    expectedVersion: $0.expectedVersion
                )
            },
            replyTo: replyTo
        )
        if origin.supportsMultiQuestion {
            input.interactionCapabilities = ClarificationCapabilities()
        }
        return input
    }
}

struct NextTurnSuggestion: Decodable, Equatable {
    let id: String
    let conversationId: String
    let transcriptId: String
    let agentId: String
    let locale: String
    let prompt: String
    let expiresAt: Int64

    var isCurrent: Bool {
        expiresAt > Int64(Date.now.timeIntervalSince1970 * 1000)
    }
}

extension GatewayClient {
    struct NextTurnSuggestionResponse: Decodable {
        let status: String
        let suggestion: NextTurnSuggestion?
    }

    func fetchNextTurnSuggestion(conversationID: String, locale: String) async throws -> NextTurnSuggestionResponse {
        try await request(path: "/api/sessions/\(conversationID)/next-turn-suggestion",
                          queryItems: [URLQueryItem(name: "locale", value: locale)])
    }

    func reportNextTurnSuggestion(_ suggestion: NextTurnSuggestion, impressionID: UUID,
                                  event: String, edited: Bool? = nil) async
    {
        struct Feedback: Encodable {
            let suggestionId: String
            let impressionId: UUID
            let event: String
            let edited: Bool?
        }
        let path = "/api/sessions/\(suggestion.conversationId)/next-turn-suggestion-feedback"
        let feedback = Feedback(suggestionId: suggestion.id, impressionId: impressionID, event: event, edited: edited)
        struct Receipt: Decodable { let ok: Bool }
        do {
            let _: Receipt = try await request(path: path, method: "POST", body: encoder.encode(feedback))
        } catch { /* Feedback is optional. */ }
    }
}
