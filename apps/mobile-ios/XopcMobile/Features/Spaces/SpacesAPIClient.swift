import Foundation

extension GatewayClient {
    func fetchSpaces() async throws -> [SpaceSummary] {
        let envelope: SpacesListEnvelope = try await request(path: "/api/local-apps")
        return envelope.apps
    }

    func createSpace(name: String? = nil, idea: String, description: String? = nil) async throws -> SpaceSummary {
        struct Body: Encodable {
            let name: String?
            let idea: String
            let description: String?
        }
        let cleanedName = name?.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = try JSONEncoder().encode(Body(name: (cleanedName?.isEmpty == false) ? cleanedName : nil, idea: idea, description: description))
        let envelope: SpaceDetailEnvelope = try await request(path: "/api/local-apps", method: "POST", body: body)
        return envelope.app
    }

    func fetchStoreApps() async throws -> [StoreAppItem] {
        let envelope: StoreAppCatalogEnvelope = try await request(path: "/api/local-apps/store")
        return envelope.items
    }

    func installStoreApp(packageName: String, remix: Bool = false) async throws -> SpaceSummary {
        struct Body: Encodable {
            let packageName: String
            let remix: Bool?
        }
        let body = try JSONEncoder().encode(Body(packageName: packageName, remix: remix ? true : nil))
        let envelope: StoreAppInstallEnvelope = try await request(path: "/api/local-apps/store/install", method: "POST", body: body)
        return envelope.app
    }

    func upgradeStoreApp(appID: String) async throws -> SpaceSummary {
        let escaped = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        let envelope: SpaceDetailEnvelope = try await request(path: "/api/local-apps/\(escaped)/upgrade", method: "POST", body: Data("{}".utf8))
        return envelope.app
    }

    func removeStoreApp(appID: String, deleteRecords: Bool = false) async throws {
        struct Result: Decodable {
            let removed: Bool
        }
        let escaped = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        let query = deleteRecords ? [URLQueryItem(name: "deleteRecords", value: "1")] : []
        let _: Result = try await request(path: "/api/local-apps/\(escaped)/store", queryItems: query, method: "DELETE")
    }

    func fetchSpacesLayout() async throws -> SpacesLayout {
        try await request(path: "/api/spaces/layout")
    }

    func patchSpacesLayout(_ patch: SpacesLayoutPatch) async throws -> SpacesLayout {
        let body = try JSONEncoder().encode(patch)
        return try await request(path: "/api/spaces/layout", method: "PATCH", body: body)
    }

    func fetchSpaceBundle(appID: String, releaseID: String) async throws -> SpaceBundleManifest {
        let escapedApp = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        let escapedRel = releaseID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? releaseID
        return try await request(path: "/api/local-apps/\(escapedApp)/bundle/\(escapedRel)")
    }

    func fetchSpaceRecords(
        appOrExtensionID: String,
        collection: String,
        sinceMs: Int64? = nil
    ) async throws -> SpaceRecordsListDTO {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        let escapedCol = collection.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? collection
        var queryItems: [URLQueryItem] = []
        if let sinceMs {
            queryItems.append(URLQueryItem(name: "sinceMs", value: String(sinceMs)))
            queryItems.append(URLQueryItem(name: "includeDeleted", value: "1"))
        }
        return try await request(
            path: "/api/local-apps/\(escapedApp)/records/\(escapedCol)",
            queryItems: queryItems
        )
    }

    func syncSpaceRecordMutations(
        appOrExtensionID: String,
        mutations: [SpaceRecordMutationItem]
    ) async throws -> SpaceRecordsSyncResponseDTO {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        let payload: [[String: Any]] = mutations.map { item in
            var dict: [String: Any] = [
                "clientMutationId": item.clientMutationId,
                "op": item.operation,
                "collection": item.collection,
                "recordId": item.recordId
            ]
            if let expectedVersion = item.expectedVersion {
                dict["expectedVersion"] = expectedVersion
            }
            if item.operation == "upsert" {
                if let raw = item.dataJSON?.data(using: .utf8),
                   let parsed = try? JSONSerialization.jsonObject(with: raw)
                {
                    dict["data"] = parsed
                } else {
                    dict["data"] = [String: Any]()
                }
            }
            return dict
        }
        let body = try JSONSerialization.data(withJSONObject: ["mutations": payload])
        return try await request(
            path: "/api/local-apps/\(escapedApp)/records/sync",
            method: "POST",
            body: body
        )
    }

    func submitSpaceMobileRefine(
        appOrExtensionID: String,
        instruction: String,
        activePath: String? = nil,
        recentError: String? = nil
    ) async throws -> SpaceMobileRefineResponse {
        struct Body: Encodable {
            let instruction: String
            let viewport: String
            let activePath: String?
            let recentError: String?
        }
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        let body = try JSONEncoder().encode(Body(
            instruction: instruction,
            viewport: "mobile",
            activePath: activePath,
            recentError: recentError
        ))
        return try await request(
            path: "/api/local-apps/\(escapedApp)/mobile-refine",
            method: "POST",
            body: body
        )
    }

    func fetchSpaceUiGrant(extensionID: String) async throws -> SpaceUiGrantDTO {
        let escapedExt = extensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? extensionID
        let envelope: SpaceUiGrantEnvelope = try await request(path: "/api/extensions/\(escapedExt)/ui-grant")
        return envelope.grant
    }

    func fetchLocalAppCapabilities(
        extensionID: String,
        manifestDigest: String,
        grantRevision: String
    ) async throws -> [AnyCodableJSON] {
        let escapedExt = extensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? extensionID
        let envelope: SpaceCapabilitiesListEnvelope = try await request(
            path: "/api/local-app-capabilities/\(escapedExt)",
            queryItems: [
                URLQueryItem(name: "manifestDigest", value: manifestDigest),
                URLQueryItem(name: "grantRevision", value: grantRevision)
            ]
        )
        return envelope.capabilities
    }

    func invokeLocalAppCapability(
        extensionID: String,
        capabilityID: String,
        manifestDigest: String,
        grantRevision: String,
        callObject: Any
    ) async throws -> AnyCodableJSON {
        let escapedExt = extensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? extensionID
        let escapedCap = capabilityID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? capabilityID
        let body = try JSONSerialization.data(withJSONObject: [
            "manifestDigest": manifestDigest,
            "grantRevision": grantRevision,
            "call": callObject
        ])
        return try await request(
            path: "/api/local-app-capabilities/\(escapedExt)/\(escapedCap)/invocations",
            method: "POST",
            body: body
        )
    }
}
