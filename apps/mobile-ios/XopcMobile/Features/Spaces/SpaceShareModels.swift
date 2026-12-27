import Foundation

enum SpaceShareMode: String, Codable, CaseIterable, Hashable, Sendable, Identifiable {
    case snapshot
    case collaborative

    var id: String {
        rawValue
    }

    var label: String {
        switch self {
        case .snapshot: "只读快照"
        case .collaborative: "多人协作"
        }
    }

    var detailLabel: String {
        switch self {
        case .snapshot: "只读快照（零算力消耗）"
        case .collaborative: "多人实时协作（云端同步室）"
        }
    }
}

enum SpaceShareAccessPolicy: String, Codable, CaseIterable, Hashable, Sendable, Identifiable {
    case publicRO = "public_ro"
    case linkEdit = "link_edit"
    case inviteOnly = "invite_only"

    var id: String {
        rawValue
    }

    var label: String {
        switch self {
        case .publicRO: "公开只读"
        case .linkEdit: "凭链接可读写"
        case .inviteOnly: "仅受邀邮箱"
        }
    }
}

enum SpaceShareCollaboratorRole: String, Codable, CaseIterable, Hashable, Sendable, Identifiable {
    case editor
    case viewer

    var id: String {
        rawValue
    }

    var label: String {
        switch self {
        case .editor: "可编辑"
        case .viewer: "只读"
        }
    }
}

struct SpaceShareMeta: Codable, Hashable, Sendable {
    let subdomainSlug: String?
    let spaceMode: SpaceShareMode
    let accessPolicy: SpaceShareAccessPolicy
    let allowGuestSandboxPlay: Bool
    let allowRemix: Bool
    let allowedCollections: [String]
    let lastCollabCursorMs: Int64?
    let lastSyncedAtMs: Int64?

    enum CodingKeys: String, CodingKey {
        case subdomainSlug, spaceMode, accessPolicy, allowGuestSandboxPlay
        case allowRemix, allowedCollections, lastCollabCursorMs, lastSyncedAtMs
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        subdomainSlug = try container.decodeIfPresent(String.self, forKey: .subdomainSlug)
        spaceMode = try container.decodeIfPresent(SpaceShareMode.self, forKey: .spaceMode) ?? .snapshot
        accessPolicy = try container.decodeIfPresent(SpaceShareAccessPolicy.self, forKey: .accessPolicy) ?? .publicRO
        allowGuestSandboxPlay = try container.decodeIfPresent(Bool.self, forKey: .allowGuestSandboxPlay) ?? true
        allowRemix = try container.decodeIfPresent(Bool.self, forKey: .allowRemix) ?? true
        allowedCollections = try container.decodeIfPresent([String].self, forKey: .allowedCollections) ?? []
        lastCollabCursorMs = try container.decodeIfPresent(Int64.self, forKey: .lastCollabCursorMs)
        lastSyncedAtMs = try container.decodeIfPresent(Int64.self, forKey: .lastSyncedAtMs)
    }
}

struct SpaceShareBinding: Codable, Hashable, Sendable, Identifiable {
    let id: String
    let shareUrl: String
    let expiresAt: String
    let maxViews: Int?
    let viewCount: Int
    let snapshotRevision: Int
    let title: String
    let description: String?
    let revoked: Bool
    let spaceMeta: SpaceShareMeta?

    enum CodingKeys: String, CodingKey {
        case id, shareUrl, expiresAt, maxViews, viewCount
        case snapshotRevision, title, description, revoked, spaceMeta
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        shareUrl = try container.decode(String.self, forKey: .shareUrl)
        expiresAt = try container.decodeIfPresent(String.self, forKey: .expiresAt) ?? ""
        maxViews = try container.decodeIfPresent(Int.self, forKey: .maxViews)
        viewCount = try container.decodeIfPresent(Int.self, forKey: .viewCount) ?? 0
        snapshotRevision = try container.decodeIfPresent(Int.self, forKey: .snapshotRevision) ?? 1
        title = try container.decodeIfPresent(String.self, forKey: .title) ?? ""
        description = try container.decodeIfPresent(String.self, forKey: .description)
        revoked = try container.decodeIfPresent(Bool.self, forKey: .revoked) ?? false
        spaceMeta = try container.decodeIfPresent(SpaceShareMeta.self, forKey: .spaceMeta)
    }
}

struct SpaceShareCollectionInfo: Codable, Hashable, Sendable, Identifiable {
    var id: String {
        name
    }

    let name: String
    let title: String?

    var displayTitle: String {
        let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? name : trimmed
    }
}

struct SpaceShareCollaborator: Codable, Hashable, Sendable, Identifiable {
    var id: String {
        email
    }

    let email: String
    let role: SpaceShareCollaboratorRole
    let createdAt: String

    enum CodingKeys: String, CodingKey {
        case email, role, createdAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        email = try container.decode(String.self, forKey: .email)
        role = try container.decodeIfPresent(SpaceShareCollaboratorRole.self, forKey: .role) ?? .editor
        createdAt = try container.decodeIfPresent(String.self, forKey: .createdAt) ?? ""
    }
}

struct SpaceShareStatus: Codable, Hashable, Sendable {
    let active: Bool
    let hostedShareConnected: Bool?
    let binding: SpaceShareBinding?
    let collections: [SpaceShareCollectionInfo]
    let collaborators: [SpaceShareCollaborator]

    enum CodingKeys: String, CodingKey {
        case active, hostedShareConnected, binding, collections, collaborators
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        active = try container.decodeIfPresent(Bool.self, forKey: .active) ?? false
        hostedShareConnected = try container.decodeIfPresent(Bool.self, forKey: .hostedShareConnected)
        binding = try container.decodeIfPresent(SpaceShareBinding.self, forKey: .binding)
        collections = try container.decodeIfPresent([SpaceShareCollectionInfo].self, forKey: .collections) ?? []
        collaborators = try container.decodeIfPresent([SpaceShareCollaborator].self, forKey: .collaborators) ?? []
    }
}

struct SpaceSharePublishRequest: Encodable, Sendable {
    let spaceMode: SpaceShareMode
    let accessPolicy: SpaceShareAccessPolicy
    let allowGuestSandboxPlay: Bool
    let allowRemix: Bool
    let includeRealRecords: Bool
    let publicCollections: [String]
    let appSlug: String?
}

struct SpaceSharePolicyPatch: Encodable, Sendable {
    let spaceMode: SpaceShareMode
    let accessPolicy: SpaceShareAccessPolicy
    let allowedCollections: [String]
}

struct SpaceShareBindingEnvelope: Decodable, Sendable {
    let binding: SpaceShareBinding
}

struct SpaceShareRevokeResponse: Decodable, Sendable {
    let revoked: Bool
}

struct SpaceShareInviteResponse: Decodable, Sendable {
    let collaborator: SpaceShareCollaborator
    let inviteCode: String
    let inviteUrl: String?
}

struct SpaceShareSyncResponse: Decodable, Sendable {
    let pulled: Int
    let imported: Int
    let skipped: Int
    let pendingInboxCount: Int
    let cursorMs: Int64
}

struct SpaceRemoteBlueprintPreview: Sendable {
    let name: String
    let description: String
    let slug: String
    let icon: String?
    let uiFileCount: Int
    let collectionCount: Int
    let rawBlueprint: AnyCodableJSON
}

struct SpaceBlueprintImportResponse: Decodable, Sendable {
    let appId: String
    let extensionId: String
    let name: String
    let seededSampleCount: Int
    let openRoute: String
}

enum SpaceShareURLNormalizationError: LocalizedError, Equatable {
    case empty
    case invalidURL
    case unsupportedHost(String)

    var errorDescription: String? {
        switch self {
        case .empty:
            "请输入 *.xopc.space 分享链接"
        case .invalidURL:
            "链接格式无效，请粘贴完整的 https://xxx.xopc.space 链接"
        case let .unsupportedHost(suffix):
            "仅支持来自 *.\(suffix) 的 Space 蓝图链接"
        }
    }
}

enum SpaceShareURLNormalizer {
    static let defaultHostSuffix = "xopc.space"
    static let blueprintPath = "/__space_api__/blueprint"

    /// Accepts either a share URL (`https://slug.xopc.space`), a full blueprint endpoint
    /// (`https://slug.xopc.space/__space_api__/blueprint`), a bare host (`slug.xopc.space`),
    /// or a Remix import wrapper (`xopc://spaces/import?url=...` / `#/spaces/import?url=...`).
    static func normalizeBlueprintURL(
        _ raw: String,
        allowedHostSuffix: String = defaultHostSuffix
    ) throws -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw SpaceShareURLNormalizationError.empty
        }

        let unwrapped = unwrapNestedRemixURL(trimmed)
        let candidateString = unwrapped.contains("://") ? unwrapped : "https://\(unwrapped)"

        guard let parsed = URLComponents(string: candidateString),
              let scheme = parsed.scheme?.lowercased(),
              scheme == "https",
              parsed.user == nil,
              parsed.password == nil,
              let host = parsed.host?.lowercased(),
              !host.isEmpty
        else {
            throw SpaceShareURLNormalizationError.invalidURL
        }

        let suffix = allowedHostSuffix.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
        guard host == suffix || host.hasSuffix(".\(suffix)") else {
            throw SpaceShareURLNormalizationError.unsupportedHost(suffix)
        }

        var components = URLComponents()
        components.scheme = "https"
        components.host = host
        components.port = parsed.port
        components.path = blueprintPath
        guard let normalized = components.url?.absoluteString else {
            throw SpaceShareURLNormalizationError.invalidURL
        }
        return normalized
    }

    static func isValidCollaboratorEmail(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 200 else { return false }
        let parts = trimmed.split(separator: "@", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, !parts[1].isEmpty, !trimmed.contains(where: \.isWhitespace) else { return false }
        let domainParts = parts[1].split(separator: ".", omittingEmptySubsequences: false)
        return domainParts.count >= 2 && domainParts.allSatisfy { !$0.isEmpty }
    }

    private static func unwrapNestedRemixURL(_ raw: String) -> String {
        if let hashRange = raw.range(of: "#/spaces/import?") {
            let queryString = String(raw[hashRange.upperBound...])
            if let components = URLComponents(string: "https://placeholder.invalid?\(queryString)"),
               let nested = components.queryItems?.first(where: { $0.name == "url" })?.value,
               !nested.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            {
                return nested.trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        if let components = URLComponents(string: raw),
           isImportWrapper(components),
           let nested = components.queryItems?.first(where: { $0.name == "url" })?.value,
           !nested.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
            return nested.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return raw
    }

    private static func isImportWrapper(_ components: URLComponents) -> Bool {
        let scheme = components.scheme?.lowercased()
        let host = components.host?.lowercased() ?? ""
        let path = components.path.lowercased()
        if scheme == "xopc", host == "spaces", path == "/import" || path == "/import/" {
            return true
        }
        return path == "/spaces/import" || path == "/spaces/import/"
    }
}
