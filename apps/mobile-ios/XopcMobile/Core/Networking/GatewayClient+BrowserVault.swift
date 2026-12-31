// swiftlint:disable file_length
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
    case ask
    case manualOnly = "manual_only"
    case auto

    var displayName: String {
        switch self {
        case .manualOnly: String(localized: "仅手动")
        case .ask: String(localized: "每次询问")
        case .auto: String(localized: "自动填")
        }
    }

    var explanationHint: String {
        switch self {
        case .ask: String(localized: "以后助手填入前会先征求你的同意。")
        case .manualOnly: String(localized: "仅在你亲自接管网页时由你点选填入。")
        case .auto: String(localized: "助手可在此网站自动填入此账号，无需每次打扰。")
        }
    }
}

enum BrowserVaultSecurity {
    private static let highRiskDomains: [String] = [
        "alipay.com", "paypal.com", "stripe.com",
        "icbc.com.cn", "cmbchina.com", "ccb.com", "boc.cn", "bankofchina.com",
        "abchina.com", "bankcomm.com", "psbc.com", "cgbchina.com.cn", "spdb.com.cn",
        "cebbank.com", "citicbank.com", "pingan.com", "unionpay.com", "95516.com",
        "chase.com", "bankofamerica.com", "wellsfargo.com", "citi.com", "citibank.com",
        "capitalone.com", "americanexpress.com", "hsbc.com", "barclays.co.uk",
        "schwab.com", "fidelity.com", "vanguard.com", "interactivebrokers.com",
        "futunn.com", "moomoo.com", "eastmoney.com",
        "coinbase.com", "binance.com", "okx.com", "kraken.com", "wise.com", "revolut.com"
    ]

    private static let highRiskHostLabels: Set<String> = [
        "bank", "ebank", "mybank", "netbank", "onlinebank",
        "pay", "payment", "cashier", "wallet", "checkout",
        "billing", "broker", "trading", "crypto"
    ]

    static func isSensitiveFinancialOrigin(_ originOrUrl: String) -> Bool {
        let trimmed = originOrUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let candidate = trimmed.contains("://") ? trimmed : "https://\(trimmed)"
        guard let host = URL(string: candidate)?.host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")),
              !host.isEmpty
        else { return false }
        if highRiskDomains.contains(where: { host == $0 || host.hasSuffix(".\($0)") }) {
            return true
        }
        let labels = host.split(separator: ".").map(String.init)
        return labels.contains(where: { highRiskHostLabels.contains($0) })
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

enum BrowserVaultItemKind: String, Codable, Equatable, Sendable {
    case login
    case credential
    case personalInfo = "personal_info"
}

enum BrowserVaultPersonalDetailKind: String, Codable, Equatable, CaseIterable, Sendable {
    case name
    case phone
    case email
    case address
    case idNumber = "id_number"
    case birthDate = "birth_date"
    case custom

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = BrowserVaultPersonalDetailKind(rawValue: raw) ?? .custom
    }

    var displayName: String {
        switch self {
        case .name: String(localized: "姓名")
        case .phone: String(localized: "手机号")
        case .email: String(localized: "邮箱")
        case .address: String(localized: "地址")
        case .idNumber: String(localized: "证件号")
        case .birthDate: String(localized: "出生日期")
        case .custom: String(localized: "自定义")
        }
    }
}

struct BrowserVaultGenericCredential: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let revision: Int
    let title: String
    let owner: String
    let accountHint: String?
    let website: String?
    let boundOrigin: String?
    let hasPassword: Bool
    let hasTotp: Bool
    let notes: String?
    let createdAt: Double
    let updatedAt: Double
    let lastUsedAt: Double?
}

struct BrowserVaultPersonalInfo: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let revision: Int
    let detailKind: BrowserVaultPersonalDetailKind
    let fieldLabel: String?
    let owner: String?
    let valueHint: String
    let createdAt: Double
    let updatedAt: Double
    let lastUsedAt: Double?

    static func isSelfOwner(_ owner: String?) -> Bool {
        let trimmed = owner?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if trimmed.isEmpty {
            return true
        }
        let lower = trimmed.lowercased()
        return trimmed == "我" || trimmed == "本人" || lower == "me" || lower == "self"
    }

    var resolvedOwner: String {
        if Self.isSelfOwner(owner) {
            return String(localized: "本人")
        }
        return owner?.trimmingCharacters(in: .whitespacesAndNewlines) ?? String(localized: "本人")
    }

    var resolvedTitle: String {
        if detailKind == .custom, let fieldLabel = fieldLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !fieldLabel.isEmpty {
            return fieldLabel
        }
        return detailKind.displayName
    }
}

struct BrowserVaultItemsPayload: Decodable, Equatable, Sendable {
    let logins: [BrowserVaultLogin]
    let credentials: [BrowserVaultGenericCredential]
    let personalInfo: [BrowserVaultPersonalInfo]
    let canManage: Bool?
    let keyProtection: BrowserVaultKeyProtection?
}

struct BrowserVaultGenericCredentialDraft: Encodable, Equatable, Sendable {
    let revision: Int?
    let title: String?
    let owner: String?
    let account: String?
    let password: String?
    let totpSecret: String?
    let website: String?
    let notes: String?

    init(
        revision: Int? = nil,
        title: String? = nil,
        owner: String? = nil,
        account: String? = nil,
        password: String? = nil,
        totpSecret: String? = nil,
        website: String? = nil,
        notes: String? = nil
    ) {
        self.revision = revision
        self.title = title
        self.owner = owner
        self.account = account
        self.password = password
        self.totpSecret = totpSecret
        self.website = website
        self.notes = notes
    }
}

struct BrowserVaultPersonalInfoDraft: Encodable, Equatable, Sendable {
    let revision: Int?
    let detailKind: BrowserVaultPersonalDetailKind?
    let value: String?
    let owner: String?
    let fieldLabel: String?

    init(
        revision: Int? = nil,
        detailKind: BrowserVaultPersonalDetailKind? = nil,
        value: String? = nil,
        owner: String? = nil,
        fieldLabel: String? = nil
    ) {
        self.revision = revision
        self.detailKind = detailKind
        self.value = value
        self.owner = owner
        self.fieldLabel = fieldLabel
    }
}

private struct BrowserVaultCreateGenericCredentialBody: Encodable, Sendable {
    let kind = "credential"
    let title: String
    let owner: String?
    let account: String?
    let password: String?
    let totpSecret: String?
    let website: String?
    let notes: String?
}

private struct BrowserVaultCreatePersonalInfoBody: Encodable, Sendable {
    let kind = "personal_info"
    let detailKind: BrowserVaultPersonalDetailKind
    let value: String
    let owner: String?
    let fieldLabel: String?
}

struct BrowserVaultUpdatePersonalInfoBody: Encodable, Equatable, Sendable {
    let revision: Int?
    let value: String?
    let owner: String?
    let fieldLabel: String?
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

    func browserVaultListItems() async throws -> BrowserVaultItemsPayload {
        struct Envelope: Decodable { let payload: BrowserVaultItemsPayload }
        let result: Envelope = try await request(path: "/api/browser/vault/items", queryItems: [], timeout: 12)
        return result.payload
    }

    func browserVaultCreateGenericCredential(
        _ draft: BrowserVaultGenericCredentialDraft
    ) async throws -> BrowserVaultGenericCredential {
        struct Payload: Decodable { let item: BrowserVaultGenericCredential }
        struct Envelope: Decodable { let payload: Payload }
        let title = (draft.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let body = BrowserVaultCreateGenericCredentialBody(
            title: title,
            owner: draft.owner?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            account: draft.account?.nilIfEmpty,
            password: draft.password?.nilIfEmpty,
            totpSecret: draft.totpSecret?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            website: draft.website?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            notes: draft.notes?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        )
        let result: Envelope = try await request(
            path: "/api/browser/vault/items",
            method: "POST",
            body: encoder.encode(body),
            timeout: 12
        )
        return result.payload.item
    }

    static func normalizedUpdateGenericCredentialBody(
        _ draft: BrowserVaultGenericCredentialDraft
    ) -> BrowserVaultGenericCredentialDraft {
        BrowserVaultGenericCredentialDraft(
            revision: draft.revision,
            title: draft.title?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            owner: draft.owner?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            account: draft.account?.nilIfEmpty,
            password: draft.password?.nilIfEmpty,
            totpSecret: draft.totpSecret?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            website: draft.website?.trimmingCharacters(in: .whitespacesAndNewlines),
            notes: draft.notes?.trimmingCharacters(in: .whitespacesAndNewlines)
        )
    }

    func browserVaultUpdateGenericCredential(
        id: String,
        _ draft: BrowserVaultGenericCredentialDraft
    ) async throws -> BrowserVaultGenericCredential {
        struct Payload: Decodable { let item: BrowserVaultGenericCredential }
        struct Envelope: Decodable { let payload: Payload }
        let segment = try pathSegment(id)
        let body = Self.normalizedUpdateGenericCredentialBody(draft)
        let result: Envelope = try await request(
            path: "/api/browser/vault/items/credential/\(segment)",
            method: "PUT",
            body: encoder.encode(body),
            timeout: 12
        )
        return result.payload.item
    }

    func browserVaultCreatePersonalInfo(
        _ draft: BrowserVaultPersonalInfoDraft
    ) async throws -> BrowserVaultPersonalInfo {
        struct Payload: Decodable { let item: BrowserVaultPersonalInfo }
        struct Envelope: Decodable { let payload: Payload }
        let body = BrowserVaultCreatePersonalInfoBody(
            detailKind: draft.detailKind ?? .custom,
            value: draft.value ?? "",
            owner: draft.owner?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            fieldLabel: draft.fieldLabel?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        )
        let result: Envelope = try await request(
            path: "/api/browser/vault/items",
            method: "POST",
            body: encoder.encode(body),
            timeout: 12
        )
        return result.payload.item
    }

    static func normalizedUpdatePersonalInfoBody(
        _ draft: BrowserVaultPersonalInfoDraft
    ) -> BrowserVaultUpdatePersonalInfoBody {
        BrowserVaultUpdatePersonalInfoBody(
            revision: draft.revision,
            value: draft.value?.nilIfEmpty,
            owner: draft.owner?.trimmingCharacters(in: .whitespacesAndNewlines),
            fieldLabel: draft.fieldLabel?.trimmingCharacters(in: .whitespacesAndNewlines)
        )
    }

    func browserVaultUpdatePersonalInfo(
        id: String,
        _ draft: BrowserVaultPersonalInfoDraft
    ) async throws -> BrowserVaultPersonalInfo {
        struct Payload: Decodable { let item: BrowserVaultPersonalInfo }
        struct Envelope: Decodable { let payload: Payload }
        let segment = try pathSegment(id)
        let body = Self.normalizedUpdatePersonalInfoBody(draft)
        let result: Envelope = try await request(
            path: "/api/browser/vault/items/personal_info/\(segment)",
            method: "PUT",
            body: encoder.encode(body),
            timeout: 12
        )
        return result.payload.item
    }

    func browserVaultDeleteItem(
        kind: BrowserVaultItemKind,
        id: String,
        revision: Int? = nil
    ) async throws {
        struct Envelope: Decodable { let ok: Bool? }
        let segment = try pathSegment(id)
        var queryItems: [URLQueryItem] = []
        if let revision {
            queryItems.append(URLQueryItem(name: "revision", value: String(revision)))
        }
        let _: Envelope = try await request(
            path: "/api/browser/vault/items/\(kind.rawValue)/\(segment)",
            queryItems: queryItems,
            method: "DELETE",
            timeout: 12
        )
    }
}

private extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}
