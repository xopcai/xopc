import Foundation

struct BrowserVaultLease: Equatable, Sendable {
    let conversationID: String
    let clientID: String
    let epoch: Int
    let origin: String

    init?(status: BrowserPreviewStatus?, conversationID: String?, clientID: String) {
        guard let status, status.available, status.isManaged, status.isOwnControl, !status.isPrivacyPaused,
              let origin = status.vaultOrigin, !origin.isEmpty, let conversationID,
              let epoch = status.controlEpoch, epoch > 0 else { return nil }
        self.conversationID = conversationID
        self.clientID = clientID
        self.epoch = epoch
        self.origin = origin
    }
}

enum BrowserVaultPolicy: String, Codable, CaseIterable, Sendable {
    case manualOnly = "manual_only"
    case ask
    case auto

    var displayName: String {
        switch self {
        case .manualOnly: String(localized: "仅手动填充")
        case .ask: String(localized: "填充前询问")
        case .auto: String(localized: "允许自动填充")
        }
    }
}

struct BrowserVaultLogin: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let label: String
    let username: String?
    let usernameHint: String
    let origin: String
    let policy: BrowserVaultPolicy?
    let sensitiveOrigin: Bool?
    let hasTotp: Bool
    let notes: String?
    let updatedAt: Double?
    let lastUsedAt: Double?
}

struct BrowserVaultKeyProtection: Decodable, Equatable, Sendable {
    let backend: String
    let detail: String
}

struct BrowserVaultListPayload: Decodable, Sendable {
    let entries: [BrowserVaultLogin]
    let canManage: Bool?
    let keyProtection: BrowserVaultKeyProtection?
}

struct BrowserVaultAuditEntry: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let timestamp: Double
    let action: String
    let origin: String?
    let credentialId: String?
    let actorKind: String
    let actorLabel: String?
    let outcome: String
    let detail: String?
}

struct BrowserVaultResult: Decodable, Sendable {
    let filledPassword: Bool?
    let filledUsername: Bool?
    let filled: Bool?
    let remainingSeconds: Int?
}

struct BrowserVaultLoginDraft: Sendable {
    let label: String?
    let username: String
    let password: String
    let totpSecret: String?
    let policy: BrowserVaultPolicy
}

private struct BrowserVaultTakeoverSaveRequest: Encodable, Sendable {
    let clientId: String
    let epoch: Int
    let label: String?
    let username: String
    let password: String
    let totpSecret: String?
    let policy: BrowserVaultPolicy?
}

struct BrowserVaultCreateRequest: Encodable, Sendable {
    let origin: String
    let label: String?
    let username: String
    let password: String
    let totpSecret: String?
    let policy: BrowserVaultPolicy?
    let notes: String?
}

struct BrowserVaultUpdateRequest: Encodable, Sendable {
    let label: String?
    let username: String?
    let password: String?
    let totpSecret: String?
    let policy: BrowserVaultPolicy?
    let notes: String?
}

extension GatewayClient {
    func browserVaultLogins(_ lease: BrowserVaultLease) async throws -> [BrowserVaultLogin] {
        struct Logins: Decodable { let payload: BrowserVaultListPayload }
        let data: Logins = try await request(path: "/api/browser/vault", queryItems: [
            URLQueryItem(name: "origin", value: lease.origin),
            URLQueryItem(name: "conversationId", value: lease.conversationID),
            URLQueryItem(name: "clientId", value: lease.clientID),
            URLQueryItem(name: "epoch", value: String(lease.epoch))
        ], timeout: 10)
        return data.payload.entries.filter { $0.origin == lease.origin }
    }

    func browserVaultFill(_ lease: BrowserVaultLease, login: String, otp: Bool) async throws -> BrowserVaultResult {
        struct Fill: Encodable {
            let clientId: String
            let epoch: Int
            let credentialId: String
        }
        struct Result: Decodable { let payload: BrowserVaultResult }
        let path = try pathSegment(lease.conversationID)
        let action = otp ? "vault-totp" : "vault-fill"
        let result: Result = try await request(
            path: "/api/browser/managed/\(path)/\(action)", method: "POST",
            body: encoder.encode(Fill(clientId: lease.clientID, epoch: lease.epoch, credentialId: login)), timeout: 10
        )
        return result.payload
    }

    func browserVaultSaveDuringTakeover(
        _ lease: BrowserVaultLease,
        draft: BrowserVaultLoginDraft
    ) async throws -> BrowserVaultLogin {
        struct SavePayload: Decodable { let entry: BrowserVaultLogin }
        struct Envelope: Decodable { let payload: SavePayload }
        let path = try pathSegment(lease.conversationID)
        let payload = BrowserVaultTakeoverSaveRequest(
            clientId: lease.clientID,
            epoch: lease.epoch,
            label: draft.label?.isEmpty == true ? nil : draft.label,
            username: draft.username,
            password: draft.password,
            totpSecret: draft.totpSecret?.isEmpty == true ? nil : draft.totpSecret,
            policy: draft.policy
        )
        let result: Envelope = try await request(
            path: "/api/browser/managed/\(path)/vault-save",
            method: "POST",
            body: encoder.encode(payload),
            timeout: 12
        )
        return result.payload.entry
    }

    func browserVaultListAll() async throws -> BrowserVaultListPayload {
        struct Envelope: Decodable { let payload: BrowserVaultListPayload }
        let result: Envelope = try await request(path: "/api/browser/vault", queryItems: [], timeout: 12)
        return result.payload
    }

    func browserVaultCreate(_ input: BrowserVaultCreateRequest) async throws -> BrowserVaultLogin {
        struct Payload: Decodable { let entry: BrowserVaultLogin }
        struct Envelope: Decodable { let payload: Payload }
        let result: Envelope = try await request(
            path: "/api/browser/vault",
            method: "POST",
            body: encoder.encode(input),
            timeout: 12
        )
        return result.payload.entry
    }

    func browserVaultUpdate(id: String, _ input: BrowserVaultUpdateRequest) async throws -> BrowserVaultLogin {
        struct Payload: Decodable { let entry: BrowserVaultLogin }
        struct Envelope: Decodable { let payload: Payload }
        let segment = try pathSegment(id)
        let result: Envelope = try await request(
            path: "/api/browser/vault/\(segment)",
            method: "PATCH",
            body: encoder.encode(input),
            timeout: 12
        )
        return result.payload.entry
    }

    func browserVaultDelete(id: String) async throws {
        struct Envelope: Decodable { let ok: Bool? }
        let segment = try pathSegment(id)
        let _: Envelope = try await request(
            path: "/api/browser/vault/\(segment)",
            method: "DELETE",
            timeout: 12
        )
    }

    func browserVaultAudit(limit: Int = 50) async throws -> [BrowserVaultAuditEntry] {
        struct Payload: Decodable { let entries: [BrowserVaultAuditEntry] }
        struct Envelope: Decodable { let payload: Payload }
        let result: Envelope = try await request(
            path: "/api/browser/vault/audit",
            queryItems: [URLQueryItem(name: "limit", value: String(limit))],
            timeout: 12
        )
        return result.payload.entries
    }
}
