import Foundation

private struct StarterProactiveActRequest: Encodable {
    let action: String
    let idempotencyKey: String
}

private struct StarterFeedbackRequest: Encodable {
    let cardId: String
    let action: String
    let expectedRevision: Int?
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
            path: "/api/chat/starters",
            queryItems: queryItems
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法获取推荐线索")
        }
        return payload
    }

    func submitChatStarterFeedback(card: MobileChatStarterCard, action: ChatStarterFeedbackAction) async throws {
        let body = try encoder.encode(StarterFeedbackRequest(
            cardId: card.id,
            action: action.rawValue,
            expectedRevision: card.feedbackTarget?.expectedRevision
        ))
        let _: IgnoredResponse = try await request(path: "/api/chat/starters/feedback", method: "POST", body: body)
    }

    func performChatStarterBackgroundAction(_ action: MobileChatStarterBackgroundAction) async throws {
        let segment = try pathSegment(action.targetId)
        let idempotencyKey = UUID().uuidString.lowercased()
        switch action.kind {
        case "approve_proactive_item":
            let body = try encoder.encode(StarterProactiveActRequest(
                action: "approve",
                idempotencyKey: idempotencyKey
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
}
