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
        let envelope: StoreAppCatalogEnvelope = try await request(path: "/api/local-apps/store?pageSize=100")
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
        do {
            let body = try JSONEncoder().encode(patch)
            return try await request(path: "/api/spaces/layout", method: "PATCH", body: body)
        } catch {
            if let requestedOrder = patch.mobileTabOrder {
                var fallback = patch
                fallback.mobileTabOrder = nil
                let body = try JSONEncoder().encode(fallback)
                var synced: SpacesLayout = try await request(path: "/api/spaces/layout", method: "PATCH", body: body)
                synced.mobileTabOrder = requestedOrder
                return synced
            }
            throw error
        }
    }

    func fetchSpaceBundle(appID: String, releaseID: String) async throws -> SpaceBundleManifest {
        let escapedApp = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        let escapedRel = releaseID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? releaseID
        return try await request(path: "/api/local-apps/\(escapedApp)/bundle/\(escapedRel)")
    }

    func fetchSpaceRecords(
        appOrExtensionID: String,
        collection: String,
        sinceMs: Int64? = nil,
        reviewState: String? = nil
    ) async throws -> SpaceRecordsListDTO {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        let escapedCol = collection.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? collection
        var queryItems: [URLQueryItem] = []
        if let sinceMs {
            queryItems.append(URLQueryItem(name: "sinceMs", value: String(sinceMs)))
            queryItems.append(URLQueryItem(name: "includeDeleted", value: "1"))
        }
        if let reviewState, !reviewState.isEmpty {
            queryItems.append(URLQueryItem(name: "reviewState", value: reviewState))
        }
        return try await request(
            path: "/api/local-apps/\(escapedApp)/records/\(escapedCol)",
            queryItems: queryItems
        )
    }

    func fetchSpaceRecordsRaw(
        appOrExtensionID: String,
        collection: String,
        reviewState: String? = nil,
        limit: Int? = nil,
        offset: Int? = nil
    ) async throws -> AnyCodableJSON {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        let escapedCol = collection.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? collection
        var queryItems: [URLQueryItem] = []
        if let reviewState, !reviewState.isEmpty {
            queryItems.append(URLQueryItem(name: "reviewState", value: reviewState))
        }
        if let limit {
            queryItems.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        if let offset {
            queryItems.append(URLQueryItem(name: "offset", value: String(offset)))
        }
        return try await request(
            path: "/api/local-apps/\(escapedApp)/records/\(escapedCol)",
            queryItems: queryItems
        )
    }

    func reviewSpaceRecord(
        appOrExtensionID: String,
        collection: String,
        recordID: String,
        body: Data
    ) async throws -> AnyCodableJSON {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        let escapedCol = collection.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? collection
        let escapedRec = recordID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? recordID
        return try await request(
            path: "/api/local-apps/\(escapedApp)/records/\(escapedCol)/\(escapedRec)/review",
            method: "POST",
            body: body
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

    func fetchMobileBuildJobs() async throws -> [MobileAppBuildJob] {
        let envelope: MobileAppJobsListEnvelope = try await request(path: "/api/local-apps/mobile-jobs")
        return envelope.jobs
    }

    func mobileCreateApp(
        idea: String,
        name: String? = nil,
        icon: String? = nil,
        recipeID: String? = nil,
        recipeTitle: String? = nil,
        recipeSelections: [String: [String]]? = nil,
        referenceImage: MobileAppImagePayload? = nil,
        remixFromPackage: String? = nil,
        skipStoreMatch: Bool = false,
        locale: String? = nil
    ) async throws -> MobileAppCreateResponse {
        var payload: [String: Any] = [
            "idea": idea,
            "autoPublish": true
        ]
        if let name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["name"] = name.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let icon, !icon.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["icon"] = icon
        }
        if let recipeID, let recipeTitle, let recipeSelections {
            payload["recipe"] = [
                "id": recipeID,
                "title": recipeTitle,
                "selections": recipeSelections
            ]
        }
        if let referenceImage {
            var img: [String: Any] = [
                "mimeType": referenceImage.mimeType,
                "base64": referenceImage.base64
            ]
            if let fileName = referenceImage.fileName {
                img["fileName"] = fileName
            }
            payload["referenceImage"] = img
        }
        if let remixFromPackage {
            payload["remixFromPackage"] = remixFromPackage
        }
        if skipStoreMatch {
            payload["skipStoreMatch"] = true
        }
        if let locale {
            payload["locale"] = locale
        }
        let body = try JSONSerialization.data(withJSONObject: payload)
        return try await request(path: "/api/local-apps/mobile-create", method: "POST", body: body)
    }

    func confirmMobileBlueprint(
        appID: String,
        name: String?,
        icon: String?,
        enabledFeatureIds: [String],
        extraNote: String? = nil
    ) async throws -> MobileAppBuildJob {
        struct Body: Encodable {
            let name: String?
            let icon: String?
            let enabledFeatureIds: [String]
            let extraNote: String?
        }
        let escaped = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        let body = try JSONEncoder().encode(Body(
            name: name,
            icon: icon,
            enabledFeatureIds: enabledFeatureIds,
            extraNote: extraNote?.isEmpty == true ? nil : extraNote
        ))
        let envelope: MobileAppBuildJobEnvelope = try await request(
            path: "/api/local-apps/\(escaped)/blueprint/confirm",
            method: "POST",
            body: body
        )
        return envelope.job
    }

    func confirmMobilePublish(appID: String) async throws -> MobileAppBuildJob {
        let escaped = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        let envelope: MobileAppBuildJobEnvelope = try await request(
            path: "/api/local-apps/\(escaped)/mobile-publish",
            method: "POST",
            body: Data("{}".utf8)
        )
        return envelope.job
    }

    func cancelMobileBuildJob(appID: String) async throws -> MobileAppCancelJobResponse {
        let escaped = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        return try await request(path: "/api/local-apps/\(escaped)/mobile-job", method: "DELETE")
    }

    func updateSpaceQuickSettings(appID: String, patch: SpaceQuickSettingsPatch) async throws -> SpaceSummary {
        let escaped = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        let body = try JSONEncoder().encode(patch)
        let envelope: SpaceDetailEnvelope = try await request(
            path: "/api/local-apps/\(escaped)/quick-settings",
            method: "PATCH",
            body: body
        )
        return envelope.app
    }

    func clearSpaceSeedRecords(appID: String) async throws -> SpaceClearSeedResponse {
        let escaped = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        return try await request(path: "/api/local-apps/\(escaped)/records/seed", method: "DELETE")
    }

    func rollbackSpace(appID: String, releaseID: String? = nil) async throws -> SpaceSummary {
        struct Body: Encodable {
            let releaseId: String?
        }
        let escaped = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        let body = try JSONEncoder().encode(Body(releaseId: releaseID))
        let envelope: SpaceDetailEnvelope = try await request(
            path: "/api/local-apps/\(escaped)/rollback",
            method: "POST",
            body: body
        )
        return envelope.app
    }

    func fetchSpaceDetailWithReleases(appID: String) async throws -> SpaceDetailWithReleases {
        let escaped = appID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appID
        let envelope: SpaceDetailWithReleasesEnvelope = try await request(path: "/api/local-apps/\(escaped)")
        return envelope.app
    }

    func submitSpaceMobileRefine(
        appOrExtensionID: String,
        instruction: String,
        activePath: String? = nil,
        recentError: String? = nil,
        annotatedImage: MobileAppImagePayload? = nil,
        selectionHint: String? = nil,
        autoPublishIfSamePermissions: Bool = true
    ) async throws -> SpaceMobileRefineResponse {
        struct AnnotatedImageBody: Encodable {
            let mimeType: String
            let base64: String
        }
        struct Body: Encodable {
            let instruction: String
            let viewport: String
            let activePath: String?
            let recentError: String?
            let annotatedImage: AnnotatedImageBody?
            let selectionHint: String?
            let autoPublishIfSamePermissions: Bool
        }
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        let body = try JSONEncoder().encode(Body(
            instruction: instruction,
            viewport: "mobile",
            activePath: activePath,
            recentError: recentError,
            annotatedImage: annotatedImage.map { AnnotatedImageBody(mimeType: $0.mimeType, base64: $0.base64) },
            selectionHint: selectionHint,
            autoPublishIfSamePermissions: autoPublishIfSamePermissions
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
        body: Data
    ) async throws -> AnyCodableJSON {
        let escapedExt = extensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? extensionID
        let escapedCap = capabilityID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? capabilityID
        return try await request(
            path: "/api/local-app-capabilities/\(escapedExt)/\(escapedCap)/invocations",
            method: "POST",
            body: body
        )
    }

    func fetchSpaceFeeds(appOrExtensionID: String) async throws -> AnyCodableJSON {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        return try await request(path: "/api/local-apps/\(escapedApp)/feeds")
    }

    func syncSpaceFeed(appOrExtensionID: String, feedID: String) async throws -> AnyCodableJSON {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        let escapedFeed = feedID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? feedID
        return try await request(
            path: "/api/local-apps/\(escapedApp)/feeds/\(escapedFeed)/sync",
            method: "POST",
            body: Data("{}".utf8)
        )
    }

    func fetchSpaceRecipes(appOrExtensionID: String) async throws -> AnyCodableJSON {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        return try await request(path: "/api/local-apps/\(escapedApp)/recipes")
    }

    func runSpaceRecipe(appOrExtensionID: String, recipeID: String, body: Data) async throws -> AnyCodableJSON {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        let escapedRecipe = recipeID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? recipeID
        return try await request(
            path: "/api/local-apps/\(escapedApp)/recipes/\(escapedRecipe)/runs",
            method: "POST",
            body: body
        )
    }

    func fetchSpaceRecipeRuns(appOrExtensionID: String, limit: Int? = nil) async throws -> AnyCodableJSON {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        var queryItems: [URLQueryItem] = []
        if let limit {
            queryItems.append(URLQueryItem(name: "limit", value: String(limit)))
        }
        return try await request(
            path: "/api/local-apps/\(escapedApp)/recipe-runs",
            queryItems: queryItems
        )
    }

    func fetchSpaceDecisionPacks(appOrExtensionID: String, status: String? = nil) async throws -> AnyCodableJSON {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        var queryItems: [URLQueryItem] = []
        if let status, !status.isEmpty {
            queryItems.append(URLQueryItem(name: "status", value: status))
        }
        return try await request(
            path: "/api/local-apps/\(escapedApp)/decision-packs",
            queryItems: queryItems
        )
    }

    func reviewSpaceDecisionPack(appOrExtensionID: String, packID: String, body: Data) async throws -> AnyCodableJSON {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        let escapedPack = packID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? packID
        return try await request(
            path: "/api/local-apps/\(escapedApp)/decision-packs/\(escapedPack)/review",
            method: "POST",
            body: body
        )
    }

    func fetchSpaceMemorySlices(appOrExtensionID: String, slices: [String]) async throws -> AnyCodableJSON {
        let escapedApp = appOrExtensionID.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? appOrExtensionID
        var queryItems: [URLQueryItem] = []
        if !slices.isEmpty {
            queryItems.append(URLQueryItem(name: "slices", value: slices.joined(separator: ",")))
        }
        return try await request(
            path: "/api/local-apps/\(escapedApp)/memory-slices",
            queryItems: queryItems
        )
    }
}
