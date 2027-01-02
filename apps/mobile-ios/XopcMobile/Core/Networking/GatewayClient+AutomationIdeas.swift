import Foundation

struct AutomationIdeaDraft: Codable, Hashable, Sendable {
    let name: String
    let description: String?
    let cron: String
    let timeZone: String?
    let cadenceLabel: String
    let instruction: String
    let projectId: String?

    private enum CodingKeys: String, CodingKey {
        case name, description, cron, cadenceLabel, instruction, projectId
        case timeZone = "tz"
    }
}

struct AutomationIdeaRequiredCapability: Codable, Hashable, Sendable, Identifiable {
    let id: String
    let label: String
    let connected: Bool
    let setupHref: String?
}

struct AutomationIdeaItem: Codable, Hashable, Sendable, Identifiable {
    let id: String
    let intentKey: String
    let source: String
    let category: String
    let icon: String
    let title: String
    let summary: String
    let cadenceLabel: String
    let reason: String?
    let prompt: String
    let activationMode: String
    let draft: AutomationIdeaDraft?
    let requiredCapabilities: [AutomationIdeaRequiredCapability]
    let projectId: String?
    let projectName: String?
    let graduated: Bool
    let score: Double

    var isPersonalized: Bool {
        source == "personalized" || source == "autonomy_promotion"
    }

    var systemImageName: String {
        switch icon {
        case "sun": "sun.max"
        case "clock": "clock"
        case "list": "checklist"
        case "book": "book"
        case "folder": "folder"
        case "bell": "bell"
        case "radar": "antenna.radiowaves.left.and.right"
        case "shield": "checkmark.shield"
        case "calendar": "calendar"
        case "mail": "envelope"
        case "code": "chevron.left.forwardslash.chevron.right"
        default: "sparkles"
        }
    }
}

struct AutomationIdeaCategoryOption: Codable, Hashable, Sendable, Identifiable {
    let id: String
    let label: String
    let count: Int
}

struct AutomationIdeasScope: Codable, Hashable, Sendable {
    let kind: String
    let projectId: String?
    let projectName: String?
}

struct AutomationIdeasResponse: Codable, Hashable, Sendable {
    let scope: AutomationIdeasScope
    let catalogSource: String
    let featured: [AutomationIdeaItem]
    let catalog: [AutomationIdeaItem]
    let categories: [AutomationIdeaCategoryOption]
    let personalizedCount: Int
    let generatedAt: Int64
}

private struct AutomationIdeaFeedbackBody: Encodable {
    let ideaId: String
    let intentKey: String?
    let action: String
}

private struct AutomationIdeaActivateDraftBody: Encodable {
    let name: String
    let description: String?
    let cron: String
    let timeZone: String?
    let instruction: String
    let projectId: String?

    private enum CodingKeys: String, CodingKey {
        case name, description, cron, instruction, projectId
        case timeZone = "tz"
    }
}

private struct AutomationIdeaActivateBody: Encodable {
    let ideaId: String
    let intentKey: String?
    let draft: AutomationIdeaActivateDraftBody
}

private struct AutomationIdeaActivateEnvelope: Decodable {
    let ok: Bool?
    let automation: AutomationRecord?
}

extension GatewayClient {
    static func automationIdeasQueryItems(
        locale: String,
        projectID: String? = nil,
        limit: Int = 3
    ) -> [URLQueryItem] {
        let normalizedLocale = locale.lowercased().hasPrefix("zh") ? "zh" : "en"
        let clampedLimit = min(max(limit, 1), 6)
        var items = [
            URLQueryItem(name: "locale", value: normalizedLocale),
            URLQueryItem(name: "limit", value: String(clampedLimit))
        ]
        if let projectID = projectID?.trimmingCharacters(in: .whitespacesAndNewlines), !projectID.isEmpty {
            items.append(URLQueryItem(name: "projectId", value: projectID))
        }
        return items
    }

    func fetchAutomationIdeas(
        locale: String,
        projectID: String? = nil,
        limit: Int = 3
    ) async throws -> AutomationIdeasResponse {
        let queryItems = Self.automationIdeasQueryItems(locale: locale, projectID: projectID, limit: limit)
        let envelope: GatewayEnvelope<AutomationIdeasResponse> = try await request(
            path: "/api/automations/ideas",
            queryItems: queryItems
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法获取自动化灵感")
        }
        return payload
    }

    func refreshAutomationIdeas(
        locale: String,
        projectID: String? = nil,
        limit: Int = 3
    ) async throws -> AutomationIdeasResponse {
        let queryItems = Self.automationIdeasQueryItems(locale: locale, projectID: projectID, limit: limit)
        let envelope: GatewayEnvelope<AutomationIdeasResponse> = try await request(
            path: "/api/automations/ideas/refresh",
            queryItems: queryItems,
            method: "POST"
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? "无法刷新自动化灵感")
        }
        return payload
    }

    func submitAutomationIdeaFeedback(
        ideaID: String,
        intentKey: String?,
        action: String
    ) async throws {
        let body = try encoder.encode(AutomationIdeaFeedbackBody(
            ideaId: ideaID,
            intentKey: intentKey,
            action: action
        ))
        let _: IgnoredResponse = try await request(
            path: "/api/automations/ideas/feedback",
            method: "POST",
            body: body
        )
    }

    // swiftlint:disable:next function_parameter_count
    func activateAutomationIdea(
        ideaID: String,
        intentKey: String?,
        name: String,
        description: String?,
        cron: String,
        timeZone: String?,
        instruction: String,
        projectID: String?
    ) async throws -> AutomationRecord {
        let body = try encoder.encode(AutomationIdeaActivateBody(
            ideaId: ideaID,
            intentKey: intentKey,
            draft: AutomationIdeaActivateDraftBody(
                name: name,
                description: description,
                cron: cron,
                timeZone: timeZone,
                instruction: instruction,
                projectId: projectID
            )
        ))
        let response: AutomationIdeaActivateEnvelope = try await request(
            path: "/api/automations/ideas/activate",
            method: "POST",
            body: body
        )
        guard let automation = response.automation else {
            throw GatewayClientError.server("未能创建定时任务")
        }
        return automation
    }
}
