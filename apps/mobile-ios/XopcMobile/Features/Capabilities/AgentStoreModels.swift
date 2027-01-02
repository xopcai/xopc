import Foundation

struct StoreAgentPlaybook: Decodable, Equatable, Sendable, Identifiable {
    let name: String
    let title: String?
    let summary: String?

    var id: String {
        name
    }

    var displayTitle: String {
        let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? name : trimmed
    }
}

struct StoreAgentRoutine: Decodable, Equatable, Sendable, Identifiable {
    let id: String
    let name: String
    let scheduleSummary: String?
}

struct StoreAgentPackageMeta: Decodable, Equatable, Sendable {
    let role: String?
    let emoji: String?
    let language: String?
    let oneJob: String?
    let antiJobs: [String]?
    let playbooks: [StoreAgentPlaybook]?
    let routines: [StoreAgentRoutine]?
    let specialties: [String]?
    let riskTier: String?
}

struct StoreAgentDependencyStatus: Decodable, Equatable, Sendable, Identifiable {
    let kind: String
    let name: String
    let displayName: String?
    let required: Bool
    let reason: String?
    let status: String

    var id: String {
        "\(kind):\(name)"
    }

    var title: String {
        let trimmed = displayName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? name : trimmed
    }
}

struct StoreAgentBranding: Decodable, Equatable, Sendable {
    let iconUrl: String?
}

struct StoreAgentLocalization: Decodable, Equatable, Sendable {
    let displayName: String?
    let description: String?
}

struct StoreAgentAuthor: Decodable, Equatable, Sendable {
    let username: String?
}

struct StoreAgentCategory: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let label: String
}

struct StoreAgentPageMeta: Decodable, Equatable, Sendable {
    let page: Int
    let pageSize: Int
    let total: Int
    let totalPages: Int
}

struct StoreAgentCatalogItem: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let description: String?
    let localizations: [String: StoreAgentLocalization]?
    let downloads: Int?
    let author: StoreAgentAuthor?
    let latestVersion: String?
    let category: String?
    let categories: [String]?
    let branding: StoreAgentBranding?
    let agentMeta: StoreAgentPackageMeta?
    let verified: Bool?
    let installed: Bool?
    let installedAgentId: String?
    let installedVersion: String?
    let updateAvailable: Bool?

    var isVerified: Bool {
        verified == true
    }

    var isInstalled: Bool {
        installed == true
    }

    var primaryCategoryID: String {
        let direct = category?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !direct.isEmpty {
            return direct
        }
        let first = categories?.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return first
    }

    func localizedTitle(_ locale: Locale) -> String {
        let isZh = locale.identifier.lowercased().hasPrefix("zh")
        let preferred = isZh ? ["zh-CN", "zh", "en"] : ["en", "zh-CN", "zh"]
        for key in preferred {
            if let value = localizations?[key]?.displayName?.trimmingCharacters(in: .whitespacesAndNewlines),
               !value.isEmpty
            {
                return value
            }
        }
        return name
    }

    func localizedDescription(_ locale: Locale) -> String {
        let isZh = locale.identifier.lowercased().hasPrefix("zh")
        let preferred = isZh ? ["zh-CN", "zh", "en"] : ["en", "zh-CN", "zh"]
        for key in preferred {
            if let value = localizations?[key]?.description?.trimmingCharacters(in: .whitespacesAndNewlines),
               !value.isEmpty
            {
                return value
            }
        }
        return description?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    func markingInstalled(agentId: String, version: String?) -> StoreAgentCatalogItem {
        StoreAgentCatalogItem(
            id: id,
            name: name,
            description: description,
            localizations: localizations,
            downloads: downloads,
            author: author,
            latestVersion: latestVersion,
            category: category,
            categories: categories,
            branding: branding,
            agentMeta: agentMeta,
            verified: verified,
            installed: true,
            installedAgentId: agentId,
            installedVersion: version ?? installedVersion ?? latestVersion,
            updateAvailable: false
        )
    }
}

struct StoreAgentCatalogPage: Decodable, Sendable {
    let items: [StoreAgentCatalogItem]
    let categories: [StoreAgentCategory]
    let meta: StoreAgentPageMeta?

    var totalPages: Int {
        max(meta?.totalPages ?? 1, 1)
    }

    static func merge(current: StoreAgentCatalogPage?, incoming: StoreAgentCatalogPage, page: Int) -> StoreAgentCatalogPage {
        var seen = Set<String>()
        var merged: [StoreAgentCatalogItem] = []
        if page > 1, let current {
            for item in current.items where seen.insert(item.name).inserted {
                merged.append(item)
            }
        }
        for item in incoming.items where seen.insert(item.name).inserted {
            merged.append(item)
        }
        let mergedCategories = incoming.categories.isEmpty ? (current?.categories ?? []) : incoming.categories
        return StoreAgentCatalogPage(items: merged, categories: mergedCategories, meta: incoming.meta)
    }

    static func hasMore(incoming: StoreAgentCatalogPage, page: Int) -> Bool {
        !incoming.items.isEmpty && page < incoming.totalPages
    }
}

struct StoreAgentLatestVersionDetail: Decodable, Equatable, Sendable {
    let version: String?
    let changelog: String?
}

struct StoreAgentDetail: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let description: String?
    let localizations: [String: StoreAgentLocalization]?
    let downloads: Int?
    let author: StoreAgentAuthor?
    let latestVersion: StoreAgentLatestVersionDetail?
    let category: String?
    let categories: [String]?
    let branding: StoreAgentBranding?
    let agentMeta: StoreAgentPackageMeta?
    let verified: Bool?
    let installed: Bool?
    let installedAgentId: String?
    let installedVersion: String?
    let dependencyStatus: [StoreAgentDependencyStatus]?

    var isVerified: Bool {
        verified == true
    }

    var isInstalled: Bool {
        installed == true
    }

    var versionLabel: String? {
        let value = latestVersion?.version?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return value.isEmpty ? installedVersion : value
    }

    func localizedTitle(_ locale: Locale) -> String {
        let isZh = locale.identifier.lowercased().hasPrefix("zh")
        let preferred = isZh ? ["zh-CN", "zh", "en"] : ["en", "zh-CN", "zh"]
        for key in preferred {
            if let value = localizations?[key]?.displayName?.trimmingCharacters(in: .whitespacesAndNewlines),
               !value.isEmpty
            {
                return value
            }
        }
        return name
    }

    func localizedDescription(_ locale: Locale) -> String {
        let isZh = locale.identifier.lowercased().hasPrefix("zh")
        let preferred = isZh ? ["zh-CN", "zh", "en"] : ["en", "zh-CN", "zh"]
        for key in preferred {
            if let value = localizations?[key]?.description?.trimmingCharacters(in: .whitespacesAndNewlines),
               !value.isEmpty
            {
                return value
            }
        }
        return description?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }
}

private struct StoreAgentDetailEnvelope: Decodable, Sendable {
    let agent: StoreAgentDetail
}

struct StoreAgentInstalledSummary: Decodable, Sendable {
    let id: String
    let storeVersion: String?
}

struct StoreAgentInstallPayload: Decodable, Sendable {
    let agent: StoreAgentInstalledSummary
    let alreadyInstalled: Bool?
    let dependencyStatus: [StoreAgentDependencyStatus]?
}

private struct StoreAgentInstallRequest: Encodable {
    let packageName: String
    let locale: String
    let includeRoutines: Bool
}

struct AgentStoreCategorySection: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let items: [StoreAgentCatalogItem]
}

enum AgentStoreElevatorLogic {
    static func sections(
        items: [StoreAgentCatalogItem],
        categories: [StoreAgentCategory],
        fallbackCategoryTitle: String
    ) -> [AgentStoreCategorySection] {
        guard !items.isEmpty else { return [] }
        let hasAnyCategory = items.contains { !$0.primaryCategoryID.isEmpty }
        guard hasAnyCategory else { return [] }

        let knownIDs = Set(categories.map(\.id))
        var grouped: [String: [StoreAgentCatalogItem]] = [:]
        var extraOrder: [String] = []

        for item in items {
            let rawID = item.primaryCategoryID
            let resolvedID = rawID.isEmpty ? CapabilityElevatorLogic.fallbackCategoryID : rawID
            if !knownIDs.contains(resolvedID),
               resolvedID != CapabilityElevatorLogic.fallbackCategoryID,
               grouped[resolvedID] == nil
            {
                extraOrder.append(resolvedID)
            }
            grouped[resolvedID, default: []].append(item)
        }

        var result: [AgentStoreCategorySection] = []
        for category in categories {
            if let rows = grouped[category.id], !rows.isEmpty {
                result.append(AgentStoreCategorySection(id: category.id, title: category.label, items: rows))
            }
        }
        for extraID in extraOrder {
            if let rows = grouped[extraID], !rows.isEmpty {
                result.append(AgentStoreCategorySection(id: extraID, title: extraID, items: rows))
            }
        }
        if let fallbackRows = grouped[CapabilityElevatorLogic.fallbackCategoryID],
           !fallbackRows.isEmpty,
           !knownIDs.contains(CapabilityElevatorLogic.fallbackCategoryID)
        {
            result.append(AgentStoreCategorySection(
                id: CapabilityElevatorLogic.fallbackCategoryID,
                title: fallbackCategoryTitle,
                items: fallbackRows
            ))
        }
        return result
    }
}

extension GatewayClient {
    func fetchAgentStoreCatalog(
        query: String,
        page: Int,
        pageSize: Int = 50,
        locale: String
    ) async throws -> StoreAgentCatalogPage {
        var queryItems = [
            URLQueryItem(name: "page", value: String(page)),
            URLQueryItem(name: "pageSize", value: String(pageSize)),
            URLQueryItem(name: "locale", value: locale)
        ]
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            queryItems.append(URLQueryItem(name: "q", value: trimmed))
        }
        let response: GatewayEnvelope<StoreAgentCatalogPage> = try await request(
            path: "/api/agents/store",
            queryItems: queryItems
        )
        guard response.isSuccessful, let payload = response.payload else {
            throw GatewayClientError.invalidResponse
        }
        return payload
    }

    func fetchAgentStoreDetail(packageName: String) async throws -> StoreAgentDetail {
        let encoded = try pathSegment(packageName)
        let response: GatewayEnvelope<StoreAgentDetailEnvelope> = try await request(
            path: "/api/agents/store/\(encoded)"
        )
        guard response.isSuccessful, let agent = response.payload?.agent else {
            throw GatewayClientError.invalidResponse
        }
        return agent
    }

    func installAgentFromStore(
        packageName: String,
        locale: String,
        includeRoutines: Bool = false
    ) async throws -> StoreAgentInstallPayload {
        let body = try encoder.encode(StoreAgentInstallRequest(
            packageName: packageName,
            locale: locale,
            includeRoutines: includeRoutines
        ))
        let response: GatewayEnvelope<StoreAgentInstallPayload> = try await request(
            path: "/api/agents/store/install",
            method: "POST",
            body: body
        )
        guard response.isSuccessful, let payload = response.payload else {
            throw GatewayClientError.invalidResponse
        }
        return payload
    }
}
