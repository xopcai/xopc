import Foundation

enum MobileAppBuildStage: String, Codable, Hashable, Sendable {
    case analyzing
    case blueprintRequired = "blueprint_required"
    case structure
    case composeUI = "ui"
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
        case .analyzing, .structure, .composeUI, .selfCheck, .autoRepair, .publishing:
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

    var id: String {
        rawValue
    }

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
    var fileName: String?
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
    var id: String {
        jobId
    }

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
        let container = try decoder.container(keyedBy: CodingKeys.self)
        jobId = try container.decode(String.self, forKey: .jobId)
        appId = try container.decode(String.self, forKey: .appId)
        extensionId = try container.decode(String.self, forKey: .extensionId)
        conversationId = try container.decodeIfPresent(String.self, forKey: .conversationId)
        runId = try container.decodeIfPresent(String.self, forKey: .runId)
        mode = try container.decodeIfPresent(String.self, forKey: .mode) ?? "create"
        stage = try container.decode(MobileAppBuildStage.self, forKey: .stage)
        progress = try container.decodeIfPresent(Double.self, forKey: .progress) ?? 0
        label = try container.decodeIfPresent(String.self, forKey: .label) ?? ""
        previewMeta = try container.decode(MobileAppBuildPreviewMeta.self, forKey: .previewMeta)
        storeMatch = try container.decodeIfPresent(StoreAppItem.self, forKey: .storeMatch)
        blueprint = try container.decodeIfPresent(MobileAppBlueprint.self, forKey: .blueprint)
        pendingPermissions = try container.decodeIfPresent([String].self, forKey: .pendingPermissions) ?? []
        releaseId = try container.decodeIfPresent(String.self, forKey: .releaseId)
        previousReleaseId = try container.decodeIfPresent(String.self, forKey: .previousReleaseId)
        seedRecordCount = try container.decodeIfPresent(Int.self, forKey: .seedRecordCount)
        suggestedRefinements = try container.decodeIfPresent([String].self, forKey: .suggestedRefinements) ?? []
        repairAttempts = try container.decodeIfPresent(Int.self, forKey: .repairAttempts) ?? 0
        errorSummary = try container.decodeIfPresent(String.self, forKey: .errorSummary)
        createdAtMs = try container.decodeIfPresent(Int64.self, forKey: .createdAtMs) ?? 0
        updatedAtMs = try container.decodeIfPresent(Int64.self, forKey: .updatedAtMs) ?? 0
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

// Minimal Sendable bridge for arbitrary JSON payloads inside Space records.
