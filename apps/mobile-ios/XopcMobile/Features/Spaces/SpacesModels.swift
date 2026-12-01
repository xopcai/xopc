import Foundation

enum ReplaceableMobileTab: String, Codable, Hashable, Sendable, CaseIterable {
    case conversations
    case workbench
    case notes
    case library

    var mobileTab: MobileTab {
        switch self {
        case .conversations: .conversations
        case .workbench: .workbench
        case .notes: .notes
        case .library: .library
        }
    }

    var destination: HomeDestination {
        switch self {
        case .conversations: .conversations
        case .workbench: .progress
        case .notes: .notes
        case .library: .library
        }
    }
}

struct SpaceVisibilitySchedule: Codable, Hashable, Sendable, Identifiable {
    let id: String
    var enabled: Bool
    /// 0 = Sunday .. 6 = Saturday
    var weekdays: [Int]
    var startMinute: Int
    var endMinute: Int
    var timezone: String?
    var priorityOnAttention: Bool
}

struct SpaceMobilePinEntry: Codable, Hashable, Sendable {
    var slot: Int
    var extensionId: String
    var mode: String
}

struct SpacesLayout: Codable, Hashable, Sendable {
    var desktopPins: [String]
    var mobilePins: [SpaceMobilePinEntry]
    var replacedMobileTabs: [ReplaceableMobileTab]
    var dynamicSlotIndex: Int?
    var schedules: [String: [SpaceVisibilitySchedule]]
    var updatedAtMs: Int64

    static let empty = SpacesLayout(
        desktopPins: [],
        mobilePins: [],
        replacedMobileTabs: [],
        dynamicSlotIndex: nil,
        schedules: [:],
        updatedAtMs: 0
    )
}

struct SpacesLayoutPatch: Encodable, Sendable {
    var desktopPins: [String]?
    var mobilePins: [SpaceMobilePinEntry]?
    var replacedMobileTabs: [ReplaceableMobileTab]?
    var dynamicSlotIndex: Int?
    var schedules: [String: [SpaceVisibilitySchedule]]?
}

struct SpaceSummary: Codable, Hashable, Sendable, Identifiable {
    let id: String
    let extensionId: String
    let projectId: String
    let name: String
    let description: String?
    let idea: String
    let status: String
    let draftVersion: Int
    let activeVersion: Int?
    let activeReleaseId: String?
    let installationState: String
    let enabled: Bool
    let updatedAt: Int64
}

struct SpacesListEnvelope: Decodable, Sendable {
    let apps: [SpaceSummary]
}

struct SpaceDetailEnvelope: Decodable, Sendable {
    let app: SpaceSummary
}

struct StoreAppItem: Codable, Hashable, Sendable, Identifiable {
    var id: String {
        name
    }

    let name: String
    let displayName: String
    let description: String
    let category: String?
    let iconUrl: String?
    let latestVersion: String
    let verified: Bool
    let riskTier: String
    let recommendedMobilePin: Bool
    let installedAppId: String?
    let installedVersion: String?
    let updateAvailable: Bool
}

struct StoreAppCatalogEnvelope: Decodable, Sendable {
    let items: [StoreAppItem]
}

struct StoreAppInstallEnvelope: Decodable, Sendable {
    let app: SpaceSummary
    let alreadyInstalled: Bool?
}

struct SpaceBundleFile: Codable, Hashable, Sendable {
    let path: String
    let mimeType: String
    let sha256: String
    let size: Int
    let encoding: String
    let content: String
}

struct SpaceBundleManifest: Codable, Hashable, Sendable {
    let appId: String
    let extensionId: String
    let releaseId: String
    let version: Int
    let sourceHash: String
    let entrypoint: String
    let permissions: [String]
    let etag: String
    let files: [SpaceBundleFile]
}

struct SpaceRecordDTO: Codable, Hashable, Sendable, Identifiable {
    var id: String {
        "\(collection):\(recordId)"
    }

    let extensionId: String
    let collection: String
    let recordId: String
    let dataJSON: String
    let version: Int
    let updatedAtMs: Int64
    let updatedBy: String
    let deletedAtMs: Int64?

    enum CodingKeys: String, CodingKey {
        case extensionId, collection, recordId, data, version, updatedAtMs, updatedBy, deletedAtMs
    }

    init(
        extensionId: String,
        collection: String,
        recordId: String,
        dataJSON: String,
        version: Int,
        updatedAtMs: Int64,
        updatedBy: String,
        deletedAtMs: Int64? = nil
    ) {
        self.extensionId = extensionId
        self.collection = collection
        self.recordId = recordId
        self.dataJSON = dataJSON
        self.version = version
        self.updatedAtMs = updatedAtMs
        self.updatedBy = updatedBy
        self.deletedAtMs = deletedAtMs
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        extensionId = try container.decode(String.self, forKey: .extensionId)
        collection = try container.decode(String.self, forKey: .collection)
        recordId = try container.decode(String.self, forKey: .recordId)
        version = try container.decode(Int.self, forKey: .version)
        updatedAtMs = try container.decode(Int64.self, forKey: .updatedAtMs)
        updatedBy = try container.decode(String.self, forKey: .updatedBy)
        deletedAtMs = try container.decodeIfPresent(Int64.self, forKey: .deletedAtMs)
        let rawAny = try container.decode(AnyCodableJSON.self, forKey: .data)
        let encoded = try JSONSerialization.data(withJSONObject: rawAny.foundationObject, options: [.sortedKeys])
        dataJSON = String(data: encoded, encoding: .utf8) ?? "{}"
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(extensionId, forKey: .extensionId)
        try container.encode(collection, forKey: .collection)
        try container.encode(recordId, forKey: .recordId)
        try container.encode(version, forKey: .version)
        try container.encode(updatedAtMs, forKey: .updatedAtMs)
        try container.encode(updatedBy, forKey: .updatedBy)
        try container.encodeIfPresent(deletedAtMs, forKey: .deletedAtMs)
        if let rawData = dataJSON.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: rawData)
        {
            try container.encode(AnyCodableJSON(foundationObject: obj), forKey: .data)
        } else {
            try container.encode(AnyCodableJSON(foundationObject: [String: Any]()), forKey: .data)
        }
    }

    func dictionaryRepresentation() -> [String: Any] {
        var dict: [String: Any] = [
            "extensionId": extensionId,
            "collection": collection,
            "recordId": recordId,
            "version": version,
            "updatedAtMs": updatedAtMs,
            "updatedBy": updatedBy
        ]
        if let deletedAtMs {
            dict["deletedAtMs"] = deletedAtMs
        }
        if let rawData = dataJSON.data(using: .utf8),
           let parsed = try? JSONSerialization.jsonObject(with: rawData)
        {
            dict["data"] = parsed
        } else {
            dict["data"] = [String: Any]()
        }
        return dict
    }
}

struct SpaceRecordsListDTO: Decodable, Sendable {
    let collection: String
    let records: [SpaceRecordDTO]
    let cursorMs: Int64
}

struct SpaceRecordMutationItem: Codable, Hashable, Sendable, Identifiable {
    var id: String {
        clientMutationId
    }

    let clientMutationId: String
    let operation: String // "upsert" | "delete"
    let collection: String
    let recordId: String
    let dataJSON: String?
    let expectedVersion: Int?
    let createdAtMs: Int64

    private enum CodingKeys: String, CodingKey {
        case clientMutationId, collection, recordId, dataJSON, expectedVersion, createdAtMs
        case operation = "op"
    }
}

struct SpaceRecordConflictItem: Codable, Hashable, Sendable, Identifiable {
    var id: String {
        clientMutationId
    }

    let clientMutationId: String
    let collection: String
    let recordId: String
    let serverRecord: SpaceRecordDTO
    let clientDataJSON: String?
    let clientOp: String
}

struct SpaceRecordsSyncResponseDTO: Decodable, Sendable {
    struct AppliedItem: Decodable, Sendable {
        let clientMutationId: String
        let record: SpaceRecordDTO
        let deduplicated: Bool
    }

    struct ConflictPayload: Decodable, Sendable {
        let clientMutationId: String
        let collection: String
        let recordId: String
        let reason: String
        let serverRecord: SpaceRecordDTO
        let clientData: AnyCodableJSON?
        let clientOp: String
    }

    let applied: [AppliedItem]
    let conflicts: [ConflictPayload]
    let cursorMs: Int64
}

struct SpaceMobileRefineResponse: Decodable, Sendable {
    let appId: String
    let conversationId: String
    let runId: String?
    let accepted: Bool
}

enum SpaceApprovalKind: String, Sendable {
    case permission
    case automationProposal
    case resourceRequest
}

struct SpacePendingApproval: Identifiable, Sendable {
    let id: UUID
    let kind: SpaceApprovalKind
    let title: String
    let summary: String
    let details: [String]
    let extensionId: String
}

struct SpaceUiGrantDTO: Decodable, Sendable {
    let granted: Bool
    let extensionId: String
    let manifestDigest: String?
    let grantRevision: String?
    let permissions: [String]
}

struct SpaceUiGrantEnvelope: Decodable, Sendable {
    let grant: SpaceUiGrantDTO
}

struct SpaceCapabilitiesListEnvelope: Decodable, Sendable {
    let capabilities: [AnyCodableJSON]
}

struct SpacePickedImage: Sendable {
    let name: String
    let mimeType: String
    let size: Int
    let contentBase64: String
}

struct SpaceToastNotification: Identifiable, Equatable, Sendable {
    let id: UUID
    let type: String
    let title: String
    let message: String?

    init(id: UUID = UUID(), type: String, title: String, message: String?) {
        self.id = id
        self.type = type
        self.title = title
        self.message = message
    }
}

/// Minimal Sendable bridge for arbitrary JSON payloads inside Space records.
struct AnyCodableJSON: Codable, @unchecked Sendable {
    let foundationObject: Any

    init(foundationObject: Any) {
        self.foundationObject = foundationObject
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            foundationObject = NSNull()
        } else if let boolVal = try? container.decode(Bool.self) {
            foundationObject = boolVal
        } else if let intVal = try? container.decode(Int.self) {
            foundationObject = intVal
        } else if let doubleVal = try? container.decode(Double.self) {
            foundationObject = doubleVal
        } else if let stringVal = try? container.decode(String.self) {
            foundationObject = stringVal
        } else if let arrayVal = try? container.decode([AnyCodableJSON].self) {
            foundationObject = arrayVal.map(\.foundationObject)
        } else if let dictVal = try? container.decode([String: AnyCodableJSON].self) {
            foundationObject = dictVal.mapValues(\.foundationObject)
        } else {
            foundationObject = NSNull()
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch foundationObject {
        case is NSNull:
            try container.encodeNil()
        case let value as Bool:
            try container.encode(value)
        case let value as Int:
            try container.encode(value)
        case let value as Int64:
            try container.encode(value)
        case let value as Double:
            try container.encode(value)
        case let value as String:
            try container.encode(value)
        case let value as [Any]:
            try container.encode(value.map { AnyCodableJSON(foundationObject: $0) })
        case let value as [String: Any]:
            try container.encode(value.mapValues { AnyCodableJSON(foundationObject: $0) })
        default:
            try container.encode(String(describing: foundationObject))
        }
    }
}
