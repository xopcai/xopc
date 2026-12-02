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
        replacedMobileTabs = try container.decodeIfPresent([ReplaceableMobileTab].self, forKey: .replacedMobileTabs) ?? []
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
    var icon: String? = nil
    var accentPreset: String? = nil
    var seedRecordCount: Int? = nil
    var suggestedRefinements: [String]? = nil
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
    let jobId: String?
    let accepted: Bool
}

enum MobileAppBuildStage: String, Codable, Hashable, Sendable {
    case analyzing
    case blueprintRequired = "blueprint_required"
    case structure
    case ui
    case selfCheck = "self_check"
    case autoRepair = "auto_repair"
    case permissionRequired = "permission_required"
    case publishing
    case ready
    case failed

    var isTerminal: Bool {
        self == .ready || self == .failed
    }

    var isInFlight: Bool {
        switch self {
        case .analyzing, .structure, .ui, .selfCheck, .autoRepair, .publishing:
            true
        case .blueprintRequired, .permissionRequired, .ready, .failed:
            false
        }
    }
}

enum MobileAppAccentPreset: String, Codable, CaseIterable, Hashable, Sendable, Identifiable {
    case `default`
    case emerald
    case clay
    case slate

    var id: String { rawValue }

    var label: String {
        switch self {
        case .default: "默认蓝"
        case .emerald: "翡翠绿"
        case .clay: "暖陶橙"
        case .slate: "沉静灰"
        }
    }
}

struct MobileAppImagePayload: Codable, Hashable, Sendable {
    let mimeType: String
    let base64: String
    var fileName: String? = nil
}

struct MobileAppBlueprintFeature: Codable, Hashable, Sendable, Identifiable {
    let id: String
    let label: String
    var enabled: Bool
    let permissionTag: String?
}

struct MobileAppBlueprint: Codable, Hashable, Sendable {
    var name: String
    var icon: String
    let summary: String
    var features: [MobileAppBlueprintFeature]
    let privacyNote: String
    let requiresExternalPermission: Bool
    let collections: [String]
}

struct MobileAppBuildPreviewMeta: Codable, Hashable, Sendable {
    let name: String
    let icon: String?
    let summary: String?
    let collections: [String]

    enum CodingKeys: String, CodingKey {
        case name, icon, summary, collections
    }

    init(name: String, icon: String? = nil, summary: String? = nil, collections: [String] = []) {
        self.name = name
        self.icon = icon
        self.summary = summary
        self.collections = collections
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        name = try container.decode(String.self, forKey: .name)
        icon = try container.decodeIfPresent(String.self, forKey: .icon)
        summary = try container.decodeIfPresent(String.self, forKey: .summary)
        collections = try container.decodeIfPresent([String].self, forKey: .collections) ?? []
    }
}

struct MobileAppBuildJob: Codable, Hashable, Sendable, Identifiable {
    var id: String { jobId }

    let jobId: String
    let appId: String
    let extensionId: String
    let conversationId: String?
    let runId: String?
    let mode: String
    let stage: MobileAppBuildStage
    let progress: Double
    let label: String
    let previewMeta: MobileAppBuildPreviewMeta
    let storeMatch: StoreAppItem?
    let blueprint: MobileAppBlueprint?
    let pendingPermissions: [String]
    let releaseId: String?
    let previousReleaseId: String?
    let seedRecordCount: Int?
    let suggestedRefinements: [String]
    let repairAttempts: Int
    let errorSummary: String?
    let createdAtMs: Int64
    let updatedAtMs: Int64

    enum CodingKeys: String, CodingKey {
        case jobId, appId, extensionId, conversationId, runId, mode, stage, progress, label
        case previewMeta, storeMatch, blueprint, pendingPermissions, releaseId, previousReleaseId
        case seedRecordCount, suggestedRefinements, repairAttempts, errorSummary, createdAtMs, updatedAtMs
    }

    init(
        jobId: String,
        appId: String,
        extensionId: String,
        conversationId: String? = nil,
        runId: String? = nil,
        mode: String,
        stage: MobileAppBuildStage,
        progress: Double,
        label: String,
        previewMeta: MobileAppBuildPreviewMeta,
        storeMatch: StoreAppItem? = nil,
        blueprint: MobileAppBlueprint? = nil,
        pendingPermissions: [String] = [],
        releaseId: String? = nil,
        previousReleaseId: String? = nil,
        seedRecordCount: Int? = nil,
        suggestedRefinements: [String] = [],
        repairAttempts: Int = 0,
        errorSummary: String? = nil,
        createdAtMs: Int64 = 0,
        updatedAtMs: Int64 = 0
    ) {
        self.jobId = jobId
        self.appId = appId
        self.extensionId = extensionId
        self.conversationId = conversationId
        self.runId = runId
        self.mode = mode
        self.stage = stage
        self.progress = progress
        self.label = label
        self.previewMeta = previewMeta
        self.storeMatch = storeMatch
        self.blueprint = blueprint
        self.pendingPermissions = pendingPermissions
        self.releaseId = releaseId
        self.previousReleaseId = previousReleaseId
        self.seedRecordCount = seedRecordCount
        self.suggestedRefinements = suggestedRefinements
        self.repairAttempts = repairAttempts
        self.errorSummary = errorSummary
        self.createdAtMs = createdAtMs
        self.updatedAtMs = updatedAtMs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        jobId = try c.decode(String.self, forKey: .jobId)
        appId = try c.decode(String.self, forKey: .appId)
        extensionId = try c.decode(String.self, forKey: .extensionId)
        conversationId = try c.decodeIfPresent(String.self, forKey: .conversationId)
        runId = try c.decodeIfPresent(String.self, forKey: .runId)
        mode = try c.decodeIfPresent(String.self, forKey: .mode) ?? "create"
        stage = try c.decode(MobileAppBuildStage.self, forKey: .stage)
        progress = try c.decodeIfPresent(Double.self, forKey: .progress) ?? 0
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? ""
        previewMeta = try c.decode(MobileAppBuildPreviewMeta.self, forKey: .previewMeta)
        storeMatch = try c.decodeIfPresent(StoreAppItem.self, forKey: .storeMatch)
        blueprint = try c.decodeIfPresent(MobileAppBlueprint.self, forKey: .blueprint)
        pendingPermissions = try c.decodeIfPresent([String].self, forKey: .pendingPermissions) ?? []
        releaseId = try c.decodeIfPresent(String.self, forKey: .releaseId)
        previousReleaseId = try c.decodeIfPresent(String.self, forKey: .previousReleaseId)
        seedRecordCount = try c.decodeIfPresent(Int.self, forKey: .seedRecordCount)
        suggestedRefinements = try c.decodeIfPresent([String].self, forKey: .suggestedRefinements) ?? []
        repairAttempts = try c.decodeIfPresent(Int.self, forKey: .repairAttempts) ?? 0
        errorSummary = try c.decodeIfPresent(String.self, forKey: .errorSummary)
        createdAtMs = try c.decodeIfPresent(Int64.self, forKey: .createdAtMs) ?? 0
        updatedAtMs = try c.decodeIfPresent(Int64.self, forKey: .updatedAtMs) ?? 0
    }
}

struct MobileAppCreateResponse: Decodable, Sendable {
    let status: String
    let storeMatch: StoreAppItem?
    let job: MobileAppBuildJob?
}

struct MobileAppJobsListEnvelope: Decodable, Sendable {
    let jobs: [MobileAppBuildJob]
}

struct MobileAppBuildJobEnvelope: Decodable, Sendable {
    let job: MobileAppBuildJob
}

struct MobileAppCancelJobResponse: Decodable, Sendable {
    let cancelled: Bool
    let deletedDraft: Bool
}

struct SpaceQuickSettingsPatch: Encodable, Sendable {
    var name: String?
    var description: String?
    var icon: String?
    var accentPreset: MobileAppAccentPreset?
}

struct SpaceClearSeedResponse: Decodable, Sendable {
    let appId: String
    let extensionId: String
    let clearedCount: Int
}

struct SpaceReleaseSummary: Codable, Hashable, Sendable, Identifiable {
    let id: String
    let version: Int
    let healthStatus: String
    let createdAt: Int64
    let isActive: Bool
}

struct SpaceDetailWithReleases: Decodable, Sendable {
    let id: String
    let extensionId: String
    let name: String
    let permissions: [String]?
    let releases: [SpaceReleaseSummary]?
}

struct SpaceDetailWithReleasesEnvelope: Decodable, Sendable {
    let app: SpaceDetailWithReleases
}

struct SpaceCreatorRecipeOptionGroup: Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let multiSelect: Bool
    let options: [String]
    let defaultSelected: [String]
}

struct SpaceCreatorRecipePreset: Identifiable, Hashable, Sendable {
    let id: String
    let icon: String
    let label: String
    let title: String
    let baseIdea: String
    let groups: [SpaceCreatorRecipeOptionGroup]

    static let defaults: [SpaceCreatorRecipePreset] = [
        SpaceCreatorRecipePreset(
            id: "hydration",
            icon: "💧",
            label: "饮水打卡",
            title: "饮水与运动打卡",
            baseIdea: "记录每日喝水量与运动时长，首页显示环形进度条和一键加水按钮",
            groups: [
                SpaceCreatorRecipeOptionGroup(id: "goal", title: "每日饮水目标", multiSelect: false, options: ["1500ml", "2000ml", "2500ml", "3000ml"], defaultSelected: ["2000ml"]),
                SpaceCreatorRecipeOptionGroup(id: "tracks", title: "同时记录", multiSelect: true, options: ["喝水杯数", "运动分钟", "咖啡扣除"], defaultSelected: ["喝水杯数", "运动分钟"]),
                SpaceCreatorRecipeOptionGroup(id: "style", title: "展示偏好", multiSelect: false, options: ["环形进度卡片", "极简数字打卡"], defaultSelected: ["环形进度卡片"])
            ]
        ),
        SpaceCreatorRecipePreset(
            id: "subscriptions",
            icon: "💳",
            label: "订阅账单",
            title: "订阅与账单管家",
            baseIdea: "记录月度/年度订阅服务、金额和续费日，自动汇总月均支出并高亮即将续费项",
            groups: [
                SpaceCreatorRecipeOptionGroup(id: "currency", title: "默认币种", multiSelect: false, options: ["¥ 人民币", "$ 美元", "多币种"], defaultSelected: ["¥ 人民币"]),
                SpaceCreatorRecipeOptionGroup(id: "views", title: "核心模块", multiSelect: true, options: ["月支出汇总", "续费倒计时", "分类占比"], defaultSelected: ["月支出汇总", "续费倒计时"])
            ]
        ),
        SpaceCreatorRecipePreset(
            id: "habits",
            icon: "🔥",
            label: "习惯热力图",
            title: "微习惯连续打卡",
            baseIdea: "一键打卡每日核心微习惯，展示连续天数和最近 7 天热力点",
            groups: [
                SpaceCreatorRecipeOptionGroup(id: "preset", title: "初始习惯", multiSelect: true, options: ["早睡", "阅读20分钟", "拉伸", "背单词"], defaultSelected: ["早睡", "阅读20分钟"]),
                SpaceCreatorRecipeOptionGroup(id: "view", title: "可视化", multiSelect: false, options: ["7天热力点", "月历热力图"], defaultSelected: ["7天热力点"])
            ]
        ),
        SpaceCreatorRecipePreset(
            id: "coffee",
            icon: "☕️",
            label: "咖啡因追踪",
            title: "咖啡因追踪器",
            baseIdea: "记录每天喝的美式/拿铁/茶饮，自动计算今日咖啡因毫克数与 400mg 安全余量",
            groups: [
                SpaceCreatorRecipeOptionGroup(id: "limit", title: "每日安全上限", multiSelect: false, options: ["200mg", "300mg", "400mg"], defaultSelected: ["400mg"]),
                SpaceCreatorRecipeOptionGroup(id: "drinks", title: "快捷饮品", multiSelect: true, options: ["美式", "拿铁", "手冲", "乌龙/绿茶"], defaultSelected: ["美式", "拿铁", "手冲"])
            ]
        ),
        SpaceCreatorRecipePreset(
            id: "travel",
            icon: "✈️",
            label: "旅行预算",
            title: "旅行行程与预算",
            baseIdea: "按天整理旅行行程清单，同时随手记餐饮、交通、门票花销并汇总总预算余量",
            groups: [
                SpaceCreatorRecipeOptionGroup(id: "modules", title: "包含板块", multiSelect: true, options: ["按天行程", "预算记账", "行李清单"], defaultSelected: ["按天行程", "预算记账"])
            ]
        )
    ]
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

struct SpaceUiGrantDTO: Codable, Sendable {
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
