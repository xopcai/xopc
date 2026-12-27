import Foundation

extension GatewayClient {
    private func escapeSpacePathSegment(_ value: String) -> String {
        let allowed = CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "/+?#%"))
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }

    func fetchSpaceShareStatus(appID: String) async throws -> SpaceShareStatus {
        let escaped = escapeSpacePathSegment(appID)
        return try await request(path: "/api/local-apps/\(escaped)/share")
    }

    func publishSpaceShare(appID: String, input: SpaceSharePublishRequest) async throws -> SpaceShareBinding {
        let escaped = escapeSpacePathSegment(appID)
        let body = try JSONEncoder().encode(input)
        let envelope: SpaceShareBindingEnvelope = try await request(
            path: "/api/local-apps/\(escaped)/share/publish",
            method: "POST",
            body: body
        )
        return envelope.binding
    }

    func updateSpaceSharePolicy(appID: String, patch: SpaceSharePolicyPatch) async throws -> SpaceShareBinding {
        let escaped = escapeSpacePathSegment(appID)
        let body = try JSONEncoder().encode(patch)
        let envelope: SpaceShareBindingEnvelope = try await request(
            path: "/api/local-apps/\(escaped)/share/policy",
            method: "PATCH",
            body: body
        )
        return envelope.binding
    }

    func revokeSpaceShare(appID: String) async throws -> SpaceShareRevokeResponse {
        let escaped = escapeSpacePathSegment(appID)
        return try await request(path: "/api/local-apps/\(escaped)/share", method: "DELETE")
    }

    func inviteSpaceShareCollaborator(
        appID: String,
        email: String,
        role: SpaceShareCollaboratorRole
    ) async throws -> SpaceShareInviteResponse {
        struct Body: Encodable {
            let email: String
            let role: SpaceShareCollaboratorRole
        }
        let escaped = escapeSpacePathSegment(appID)
        let body = try JSONEncoder().encode(Body(email: email, role: role))
        return try await request(
            path: "/api/local-apps/\(escaped)/share/collaborators",
            method: "POST",
            body: body
        )
    }

    func revokeSpaceShareCollaborator(appID: String, email: String) async throws {
        struct OkResult: Decodable {
            let ok: Bool?
        }
        let escapedApp = escapeSpacePathSegment(appID)
        let escapedEmail = escapeSpacePathSegment(email)
        let _: OkResult = try await request(
            path: "/api/local-apps/\(escapedApp)/share/collaborators/\(escapedEmail)",
            method: "DELETE"
        )
    }

    func syncSpaceShareCollabRecords(
        appID: String,
        reviewMode: String = "inbox",
        pushOwnerRecords: Bool = false
    ) async throws -> SpaceShareSyncResponse {
        struct Body: Encodable {
            let reviewMode: String
            let pushOwnerRecords: Bool
        }
        let escaped = escapeSpacePathSegment(appID)
        let body = try JSONEncoder().encode(Body(reviewMode: reviewMode, pushOwnerRecords: pushOwnerRecords))
        return try await request(
            path: "/api/local-apps/\(escaped)/share/sync",
            method: "POST",
            body: body
        )
    }

    func fetchRemoteSpaceBlueprint(url: String) async throws -> SpaceRemoteBlueprintPreview {
        struct RequestBody: Encodable {
            let url: String
        }
        struct Envelope: Decodable {
            let blueprint: AnyCodableJSON
        }
        let body = try JSONEncoder().encode(RequestBody(url: url))
        let envelope: Envelope = try await request(
            path: "/api/local-apps/blueprint/fetch-remote",
            method: "POST",
            body: body
        )
        let dict = envelope.blueprint.foundationObject as? [String: Any] ?? [:]
        let name = (dict["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "Space"
        let description = (dict["description"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let slug = (dict["slug"] as? String) ?? ""
        let icon = (dict["icon"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let uiFiles = dict["uiFiles"] as? [Any] ?? []
        let collections = dict["collections"] as? [Any] ?? []
        return SpaceRemoteBlueprintPreview(
            name: name.isEmpty ? "Space" : name,
            description: description,
            slug: slug,
            icon: (icon?.isEmpty == false) ? icon : nil,
            uiFileCount: uiFiles.count,
            collectionCount: collections.count,
            rawBlueprint: envelope.blueprint
        )
    }

    func importSpaceBlueprint(
        rawBlueprint: AnyCodableJSON,
        name: String?,
        seedSampleRecords: Bool
    ) async throws -> SpaceBlueprintImportResponse {
        struct Body: Encodable {
            let blueprint: AnyCodableJSON
            let name: String?
            let seedSampleRecords: Bool
            let autoPinDesktop: Bool
        }
        let body = try JSONEncoder().encode(Body(
            blueprint: rawBlueprint,
            name: name,
            seedSampleRecords: seedSampleRecords,
            autoPinDesktop: false
        ))
        return try await request(
            path: "/api/local-apps/blueprint/import",
            method: "POST",
            body: body
        )
    }
}
