import Foundation

private struct StarterOpportunityFeedbackRequest: Encodable {
    let idempotencyKey: String
    let expectedRevision: Int?
    let kind: String
    let snoozedUntil: Int64?
}

private struct StarterOpportunityActionRequest: Encodable {
    let mode: String
    let expectedRevision: Int?
    let idempotencyKey: String
}

private struct StarterProactiveActRequest: Encodable {
    let action: String
    let idempotencyKey: String
    let untilMs: Int64?
    let mode: String?
}

private struct StarterMatterPatchRequest: Encodable {
    let expectedRevision: Int?
    let status: String
}

private struct StarterAttentionSyncRequest: Encodable {
    let itemKey: String
    let surface: String
    let action: String
    let untilMs: Int64?
}

extension GatewayClient {
    static func chatStartersQueryItems(
        locale: String,
        projectID: String? = nil,
        limit: Int = 5
    ) -> [URLQueryItem] {
        let normalizedLocale = locale.lowercased().hasPrefix("zh") ? "zh" : "en"
        let clampedLimit = min(max(limit, 1), 5)
        var items = [URLQueryItem(name: "locale", value: normalizedLocale)]
        if let projectID = projectID?.trimmingCharacters(in: .whitespacesAndNewlines), !projectID.isEmpty {
            items.append(URLQueryItem(name: "projectId", value: projectID))
        }
        items.append(URLQueryItem(name: "limit", value: String(clampedLimit)))
        return items
    }

    func fetchChatStarters(
        locale: String,
        projectID: String? = nil,
        limit: Int = 5
    ) async throws -> MobileChatStartersResponse {
        let queryItems = Self.chatStartersQueryItems(locale: locale, projectID: projectID, limit: limit)
        let envelope: GatewayEnvelope<MobileChatStartersResponse> = try await request(
            path: "/api/home/starters",
            queryItems: queryItems
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法获取推荐线索")
        }
        return payload
    }

    func submitChatStarterFeedback(
        target: MobileChatStarterFeedbackTarget,
        action: ChatStarterFeedbackAction,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) async throws {
        let segment = try pathSegment(target.targetId)
        switch target.kind {
        case "home_opportunity":
            try await submitOpportunityFeedback(segment: segment, expectedRevision: target.expectedRevision, action: action, nowMs: nowMs)
        case "proactive_item":
            try await submitProactiveItemFeedback(segment: segment, action: action, nowMs: nowMs)
        case "follow_up_matter":
            try await submitFollowUpMatterFeedback(segment: segment, expectedRevision: target.expectedRevision, action: action)
        default:
            return
        }
    }

    private func submitOpportunityFeedback(
        segment: String,
        expectedRevision: Int?,
        action: ChatStarterFeedbackAction,
        nowMs: Int64
    ) async throws {
        if action == .discussed {
            let body = try encoder.encode(StarterOpportunityActionRequest(
                mode: "discuss",
                expectedRevision: expectedRevision,
                idempotencyKey: UUID().uuidString.lowercased()
            ))
            let _: IgnoredResponse = try await request(
                path: "/api/home/opportunities/\(segment)/action",
                method: "POST",
                body: body
            )
            return
        }
        let snoozedUntil: Int64? = action == .snoozed ? nowMs + 86_400_000 : nil
        let body = try encoder.encode(StarterOpportunityFeedbackRequest(
            idempotencyKey: UUID().uuidString.lowercased(),
            expectedRevision: expectedRevision,
            kind: action.rawValue,
            snoozedUntil: snoozedUntil
        ))
        let _: IgnoredResponse = try await request(
            path: "/api/home/opportunities/\(segment)/feedback",
            method: "POST",
            body: body
        )
    }

    private func submitProactiveItemFeedback(
        segment: String,
        action: ChatStarterFeedbackAction,
        nowMs: Int64
    ) async throws {
        guard action != .discussed else { return }
        let idempotencyKey = UUID().uuidString.lowercased()
        let payload: StarterProactiveActRequest = switch action {
        case .snoozed:
            StarterProactiveActRequest(action: "snooze", idempotencyKey: idempotencyKey, untilMs: nowMs + 86_400_000, mode: nil)
        case .alreadyDone:
            StarterProactiveActRequest(action: "snooze", idempotencyKey: idempotencyKey, untilMs: nowMs + 7 * 86_400_000, mode: nil)
        case .lessLikeThis:
            StarterProactiveActRequest(action: "mute_rule", idempotencyKey: idempotencyKey, untilMs: nil, mode: "digest_only")
        case .discussed:
            StarterProactiveActRequest(action: "snooze", idempotencyKey: idempotencyKey, untilMs: nil, mode: nil)
        }
        let body = try encoder.encode(payload)
        let _: IgnoredResponse = try await request(
            path: "/api/proactive/inbox/\(segment)/act",
            method: "POST",
            body: body
        )
    }

    private func submitFollowUpMatterFeedback(
        segment: String,
        expectedRevision: Int?,
        action: ChatStarterFeedbackAction
    ) async throws {
        guard action != .discussed else { return }
        let status = action == .alreadyDone ? "resolved" : "paused"
        let body = try encoder.encode(StarterMatterPatchRequest(expectedRevision: expectedRevision, status: status))
        let _: IgnoredResponse = try await request(
            path: "/api/proactivity/matters/\(segment)",
            method: "PATCH",
            body: body
        )
    }

    func performChatStarterBackgroundAction(_ action: MobileChatStarterBackgroundAction) async throws {
        let segment = try pathSegment(action.targetId)
        let idempotencyKey = UUID().uuidString.lowercased()
        switch action.kind {
        case "start_opportunity":
            let body = try encoder.encode(StarterOpportunityActionRequest(
                mode: "start",
                expectedRevision: action.expectedRevision,
                idempotencyKey: idempotencyKey
            ))
            let _: IgnoredResponse = try await request(
                path: "/api/home/opportunities/\(segment)/action",
                method: "POST",
                body: body
            )
        case "approve_proactive_item":
            let body = try encoder.encode(StarterProactiveActRequest(
                action: "approve",
                idempotencyKey: idempotencyKey,
                untilMs: nil,
                mode: nil
            ))
            let _: IgnoredResponse = try await request(
                path: "/api/proactive/inbox/\(segment)/act",
                method: "POST",
                body: body
            )
        default:
            return
        }
    }

    func consumeChatStarterAttention(
        itemKey: String,
        action: ChatStarterFeedbackAction,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) async throws {
        let syncAction: String = switch action {
        case .discussed: "consumed"
        case .alreadyDone: "done"
        case .snoozed: "snoozed"
        case .lessLikeThis: "muted"
        }
        let untilMs: Int64? = action == .snoozed ? nowMs + 86_400_000 : nil
        let body = try encoder.encode(StarterAttentionSyncRequest(
            itemKey: itemKey,
            surface: "mobile_starter",
            action: syncAction,
            untilMs: untilMs
        ))
        let _: IgnoredResponse = try await request(
            path: "/api/proactivity/attention-sync/consume",
            method: "POST",
            body: body
        )
    }
}
