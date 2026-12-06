import Foundation

enum ApprovalTier: String, CaseIterable, Codable, Identifiable, Sendable {
    case ask
    case auto
    case full

    var id: String {
        rawValue
    }
}

struct SessionApprovalGrant: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let signature: String
    let label: String
    let grantedAt: Int64?
    let toolName: String?
}

struct SessionInteractionPolicyDetail: Decodable, Equatable, Sendable {
    let mode: String
    let access: String
    let approvalTier: String?
}

struct SessionInteractionPolicyPayload: Decodable, Equatable, Sendable {
    let policy: SessionInteractionPolicyDetail?
    let approvalTier: String
    let nativeSandboxAvailable: Bool?
    let grants: [SessionApprovalGrant]?
}

struct SessionApprovalRevokePayload: Decodable, Equatable, Sendable {
    let revoked: Bool
    let grants: [SessionApprovalGrant]?
}

struct TrustPolicyPayload: Decodable, Equatable, Sendable {
    let defaultActionLevel: String?
    let defaultApprovalTier: String?
    let nativeSandboxAvailable: Bool?
}
