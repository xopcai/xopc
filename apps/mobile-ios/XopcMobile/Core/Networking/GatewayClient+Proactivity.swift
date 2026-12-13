import Foundation

private struct RecurringAttentionPatchBody: Encodable {
    let revision: Int
    let status: String
}

private struct FocusRuleEnabledPatchBody: Encodable {
    let enabled: Bool
    let expectedRevision: Int
}

private struct AssistantScheduleEnabledPatchBody: Encodable {
    let enabled: Bool
    let expectedRevision: Int64
}

extension GatewayClient {
    private func encodedPathSegment(_ segment: String) -> String {
        segment.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? segment
    }

    func fetchProactiveFollowing() async throws -> ProactiveFollowingSnapshot {
        let envelope: GatewayEnvelope<ProactiveFollowingSnapshot> = try await request(path: "/api/proactivity/following")
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("assistant_overview_error_following"))
        }
        return payload
    }

    func fetchAutonomyPromotions(status: String = "pending") async throws -> [ProactiveAutonomyPromotion] {
        let envelope: GatewayEnvelope<ProactiveAutonomyPromotionsPayload> = try await request(
            path: "/api/proactivity/autonomy-promotions",
            queryItems: [URLQueryItem(name: "status", value: status)]
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("assistant_overview_error_promotions"))
        }
        return payload.items
    }

    @discardableResult
    func acceptAutonomyPromotion(id: String) async throws -> ProactiveAutonomyPromotion {
        let encoded = encodedPathSegment(id)
        let envelope: GatewayEnvelope<ProactiveAutonomyPromotion> = try await request(
            path: "/api/proactivity/autonomy-promotions/\(encoded)/accept",
            method: "POST",
            body: Data("{}".utf8)
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("assistant_overview_error_action"))
        }
        return payload
    }

    @discardableResult
    func dismissAutonomyPromotion(id: String) async throws -> ProactiveAutonomyPromotion {
        let encoded = encodedPathSegment(id)
        let envelope: GatewayEnvelope<ProactiveAutonomyPromotion> = try await request(
            path: "/api/proactivity/autonomy-promotions/\(encoded)/dismiss",
            method: "POST",
            body: Data("{}".utf8)
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("assistant_overview_error_action"))
        }
        return payload
    }

    func updateRecurringAttention(id: String, revision: Int, status: String) async throws {
        let encoded = encodedPathSegment(id)
        let body = try encoder.encode(RecurringAttentionPatchBody(revision: revision, status: status))
        let envelope: GatewayEnvelope<IgnoredResponse> = try await request(
            path: "/api/proactivity/attention/\(encoded)",
            method: "PATCH",
            body: body
        )
        guard envelope.isSuccessful else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("assistant_overview_error_action"))
        }
    }

    func fetchFocusRules() async throws -> [ProactiveFocusRule] {
        let envelope: GatewayEnvelope<ProactiveFocusRulesPayload> = try await request(path: "/api/proactivity/focus-rules")
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("assistant_overview_error_focus_rules"))
        }
        return payload.rules
    }

    @discardableResult
    func updateFocusRule(id: String, enabled: Bool, expectedRevision: Int) async throws -> ProactiveFocusRule {
        let encoded = encodedPathSegment(id)
        let body = try encoder.encode(FocusRuleEnabledPatchBody(enabled: enabled, expectedRevision: expectedRevision))
        let envelope: GatewayEnvelope<ProactiveFocusRule> = try await request(
            path: "/api/proactivity/focus-rules/\(encoded)",
            method: "PATCH",
            body: body
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("assistant_overview_error_action"))
        }
        return payload
    }

    func deleteFocusRule(id: String) async throws {
        let encoded = encodedPathSegment(id)
        let envelope: GatewayEnvelope<IgnoredResponse> = try await request(
            path: "/api/proactivity/focus-rules/\(encoded)",
            method: "DELETE"
        )
        guard envelope.isSuccessful else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("assistant_overview_error_action"))
        }
    }

    @discardableResult
    func updateAssistantScheduleEnabled(id: String, enabled: Bool, expectedRevision: Int64) async throws -> AutomationRecord {
        let encoded = encodedPathSegment(id)
        let body = try encoder.encode(AssistantScheduleEnabledPatchBody(enabled: enabled, expectedRevision: expectedRevision))
        let envelope: GatewayEnvelope<AutomationRecord> = try await request(
            path: "/api/assistant/schedules/\(encoded)",
            method: "PATCH",
            body: body
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("assistant_overview_error_action"))
        }
        return payload
    }

    func runAssistantScheduleNow(id: String) async throws {
        let encoded = encodedPathSegment(id)
        let envelope: GatewayEnvelope<IgnoredResponse> = try await request(
            path: "/api/assistant/schedules/\(encoded)/run",
            method: "POST",
            body: Data("{}".utf8)
        )
        guard envelope.isSuccessful else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("assistant_overview_error_action"))
        }
    }
}
