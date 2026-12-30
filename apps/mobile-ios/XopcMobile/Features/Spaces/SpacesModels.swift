import Foundation

enum ReplaceableMobileTab: String, Codable, Hashable, Sendable, CaseIterable {
    case conversations
    case notes
    case automations
    case library

    var mobileTab: MobileTab {
        switch self {
        case .conversations: .conversations
        case .notes: .notes
        case .automations: .automations
        case .library: .library
        }
    }

    var destination: HomeDestination {
        switch self {
        case .conversations: .conversations
        case .notes: .notes
        case .automations: .automations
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
    var mobileTabOrder: [String]
    var dynamicSlotIndex: Int?
    var schedules: [String: [SpaceVisibilitySchedule]]
    var updatedAtMs: Int64

    init(
        desktopPins: [String],
        mobilePins: [SpaceMobilePinEntry],
        replacedMobileTabs: [ReplaceableMobileTab],
        mobileTabOrder: [String] = [],
        dynamicSlotIndex: Int?,
        schedules: [String: [SpaceVisibilitySchedule]],
        updatedAtMs: Int64
    ) {
        self.desktopPins = desktopPins
        self.mobilePins = mobilePins
        self.replacedMobileTabs = replacedMobileTabs
        self.mobileTabOrder = mobileTabOrder
        self.dynamicSlotIndex = dynamicSlotIndex
        self.schedules = schedules
        self.updatedAtMs = updatedAtMs
    }

    enum CodingKeys: String, CodingKey {
        case desktopPins
        case mobilePins
        case replacedMobileTabs
        case mobileTabOrder
        case dynamicSlotIndex
        case schedules
        case updatedAtMs
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        desktopPins = try container.decodeIfPresent([String].self, forKey: .desktopPins) ?? []
        mobilePins = try container.decodeIfPresent([SpaceMobilePinEntry].self, forKey: .mobilePins) ?? []
        let rawReplacedTabs = try container.decodeIfPresent([String].self, forKey: .replacedMobileTabs) ?? []
        replacedMobileTabs = rawReplacedTabs.compactMap(ReplaceableMobileTab.init(rawValue:))
        mobileTabOrder = try container.decodeIfPresent([String].self, forKey: .mobileTabOrder) ?? []
        dynamicSlotIndex = try container.decodeIfPresent(Int.self, forKey: .dynamicSlotIndex)
        schedules = try container.decodeIfPresent([String: [SpaceVisibilitySchedule]].self, forKey: .schedules) ?? [:]
        updatedAtMs = try container.decodeIfPresent(Int64.self, forKey: .updatedAtMs) ?? 0
    }

    static let empty = SpacesLayout(
        desktopPins: [],
        mobilePins: [],
        replacedMobileTabs: [],
        mobileTabOrder: [],
        dynamicSlotIndex: nil,
        schedules: [:],
        updatedAtMs: 0
    )
}

struct SpacesLayoutPatch: Encodable, Sendable {
    var desktopPins: [String]?
    var mobilePins: [SpaceMobilePinEntry]?
    var replacedMobileTabs: [ReplaceableMobileTab]?
    var mobileTabOrder: [String]?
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
    var icon: String?
    var iconUrl: String?
    var accentPreset: String?
    var seedRecordCount: Int?
    var suggestedRefinements: [String]?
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
    let categories: [String]?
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
        let foundation = rawAny.foundationObject
        if JSONSerialization.isValidJSONObject(foundation),
           let encoded = try? JSONSerialization.data(withJSONObject: foundation, options: [.sortedKeys]),
           let json = String(data: encoded, encoding: .utf8)
        {
            dataJSON = json
        } else {
            dataJSON = "{}"
        }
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
    let jobId: String?
    let accepted: Bool
}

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
