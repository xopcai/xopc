import Foundation

struct AssistantDraftHandoff: Identifiable, Equatable, Sendable {
    let id: UUID
    let text: String
    let caretOffset: Int?

    init(id: UUID = UUID(), text: String, caretOffset: Int? = nil) {
        self.id = id
        self.text = text
        self.caretOffset = caretOffset
    }
}

enum AssistantOverviewTab: String, CaseIterable, Hashable, Sendable {
    case tasks
    case following
    case library
}

struct ProactiveFollowUpMatter: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let goal: String?
    let notifyWhen: String?
    let status: String
    let nextCheckAt: Int64?
    let lastCheckedAt: Int64?
    let lastSummary: String?
    let lastError: String?
    let revision: Int
    let updatedAt: Int64?

    var isWaitingUser: Bool {
        status == "waiting_user"
    }

    var isPaused: Bool {
        status == "paused"
    }
}

struct ProactiveOneShotFollowUp: Decodable, Identifiable, Equatable, Sendable {
    let followUpId: String
    let status: String
    let displayState: String?
    let revision: Int
    let subject: String
    let summary: String?
    let taskId: String
    let taskTitle: String?
    let waitSummary: String?
    let checkAt: Int64
    let validUntil: Int64?

    var id: String {
        followUpId
    }

    var displayTitle: String {
        let trimmedTask = taskTitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !trimmedTask.isEmpty {
            return trimmedTask
        }
        return subject.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

struct ProactiveRecurringFollowUp: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let subject: String
    let summary: String?
    let status: String
    let authority: String?
    let taskId: String?
    let projectId: String?
    let nextCheckAt: Int64?
    let lastCheckedAt: Int64?
    let revision: Int

    var isPaused: Bool {
        status == "paused"
    }
}

struct ProactiveFollowingSnapshot: Decodable, Equatable, Sendable {
    let matters: [ProactiveFollowUpMatter]
    let oneShot: [ProactiveOneShotFollowUp]
    let recurring: [ProactiveRecurringFollowUp]
    let waitingMatterCount: Int
    let inboxPendingCount: Int
    let digestBufferedCount: Int
    let activeCount: Int

    static let empty = ProactiveFollowingSnapshot(
        matters: [],
        oneShot: [],
        recurring: [],
        waitingMatterCount: 0,
        inboxPendingCount: 0,
        digestBufferedCount: 0,
        activeCount: 0
    )

    init(
        matters: [ProactiveFollowUpMatter],
        oneShot: [ProactiveOneShotFollowUp],
        recurring: [ProactiveRecurringFollowUp],
        waitingMatterCount: Int,
        inboxPendingCount: Int,
        digestBufferedCount: Int,
        activeCount: Int
    ) {
        self.matters = matters
        self.oneShot = oneShot
        self.recurring = recurring
        self.waitingMatterCount = waitingMatterCount
        self.inboxPendingCount = inboxPendingCount
        self.digestBufferedCount = digestBufferedCount
        self.activeCount = activeCount
    }

    private enum CodingKeys: String, CodingKey {
        case matters, oneShot, recurring, waitingMatterCount, inboxPendingCount, digestBufferedCount, activeCount
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        matters = try container.decodeIfPresent([ProactiveFollowUpMatter].self, forKey: .matters) ?? []
        oneShot = try container.decodeIfPresent([ProactiveOneShotFollowUp].self, forKey: .oneShot) ?? []
        recurring = try container.decodeIfPresent([ProactiveRecurringFollowUp].self, forKey: .recurring) ?? []
        waitingMatterCount = try container.decodeIfPresent(Int.self, forKey: .waitingMatterCount) ?? 0
        inboxPendingCount = try container.decodeIfPresent(Int.self, forKey: .inboxPendingCount) ?? 0
        digestBufferedCount = try container.decodeIfPresent(Int.self, forKey: .digestBufferedCount) ?? 0
        activeCount = try container.decodeIfPresent(Int.self, forKey: .activeCount)
            ?? (matters.filter { $0.status == "active" || $0.status == "waiting_user" }.count
                + oneShot.count
                + recurring.filter { !$0.isPaused }.count)
    }

    var isEmpty: Bool {
        matters.isEmpty && oneShot.isEmpty && recurring.isEmpty
    }
}

struct ProactiveAutonomyPromotion: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let summary: String
    let safetyBoundary: String
    let consecutiveApprovals: Int
    let status: String
    let kind: String?
    let projectId: String?
}

struct ProactiveAutonomyPromotionsPayload: Decodable, Equatable, Sendable {
    let items: [ProactiveAutonomyPromotion]

    private enum CodingKeys: String, CodingKey {
        case items
    }

    init(items: [ProactiveAutonomyPromotion]) {
        self.items = items
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        items = try container.decodeIfPresent([ProactiveAutonomyPromotion].self, forKey: .items) ?? []
    }
}

enum ProactiveFocusRuleMode: String, Equatable, Sendable {
    case watch
    case mute
    case briefingTopic = "briefing_topic"

    init(rawMode: String) {
        self = ProactiveFocusRuleMode(rawValue: rawMode) ?? .watch
    }

    var labelKey: LocalizedStringResource {
        switch self {
        case .watch: "assistant_overview_focus_mode_watch"
        case .mute: "assistant_overview_focus_mode_mute"
        case .briefingTopic: "assistant_overview_focus_mode_briefing"
        }
    }

    var systemImage: String {
        switch self {
        case .watch: "eye"
        case .mute: "speaker.slash"
        case .briefingTopic: "doc.text"
        }
    }
}

struct ProactiveFocusRule: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let instruction: String
    let mode: String
    let enabled: Bool
    let revision: Int
    let scope: String?
    let projectId: String?

    var resolvedMode: ProactiveFocusRuleMode {
        ProactiveFocusRuleMode(rawMode: mode)
    }
}

struct ProactiveFocusRulesPayload: Decodable, Equatable, Sendable {
    let rules: [ProactiveFocusRule]

    private enum CodingKeys: String, CodingKey {
        case rules
    }

    init(rules: [ProactiveFocusRule]) {
        self.rules = rules
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        rules = try container.decodeIfPresent([ProactiveFocusRule].self, forKey: .rules) ?? []
    }
}

struct AssistantOverviewStarterChip: Identifiable, Equatable, Sendable {
    let id: String
    let label: String
    let draft: String
    let symbol: String
}

enum AssistantOverviewMetrics {
    static func taskAttentionCount(
        current: [AssistantOverviewWork],
        workLoaded: Bool,
        fallbackAttention: Int
    ) -> Int {
        workLoaded ? current.filter(\.requiresAttention).count : fallbackAttention
    }

    static func followingBadgeCount(
        following: ProactiveFollowingSnapshot?,
        promotions: [ProactiveAutonomyPromotion],
        schedules: [AutomationRecord]?
    ) -> Int {
        let activeFollowing = following?.activeCount ?? 0
        let pendingPromotions = promotions.filter { $0.status == "pending" }.count
        let enabledSchedules = (schedules ?? []).filter(\.enabled).count
        return activeFollowing + pendingPromotions + enabledSchedules
    }
}

enum AssistantOverviewDrafts {
    static func isChinese(_ locale: Locale) -> Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    static func newTask(locale: Locale) -> String {
        isChinese(locale) ? "帮我完成一件事：" : "Help me get this done: "
    }

    static func newFollowUp(locale: Locale) -> String {
        isChinese(locale)
            ? "帮我持续跟进一下「」，有进展或到时间再提醒我"
            : "Keep following up on \"\", and remind me when there is an update or when it is due"
    }

    static func newSchedule(locale: Locale) -> String {
        isChinese(locale)
            ? "帮我设一个定时任务：每"
            : "Set up a scheduled task for me: every "
    }

    static func addFocusRule(locale: Locale) -> String {
        isChinese(locale)
            ? "以后重点帮我盯着「」相关的动态"
            : "Keep a close watch on updates about \"\" for me"
    }

    static func caretOffset(for prompt: String) -> Int? {
        let pairs = ["「」", "\"\""]
        var earliest: String.Index?
        for pair in pairs {
            if let range = prompt.range(of: pair),
               earliest == nil || range.lowerBound < earliest!
            {
                earliest = range.lowerBound
            }
        }
        guard let start = earliest else { return nil }
        return prompt.index(after: start).utf16Offset(in: prompt)
    }

    static func adjustFollowUp(title: String, locale: Locale) -> String {
        let cleaned = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return isChinese(locale)
            ? "关于「\(cleaned)」的跟进，我想调整为："
            : "For the follow-up \"\(cleaned)\", please update it to: "
    }

    static func adjustSchedule(name: String, locale: Locale) -> String {
        let cleaned = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return isChinese(locale)
            ? "关于定时任务「\(cleaned)」，我想调整为："
            : "For the scheduled task \"\(cleaned)\", please update it to: "
    }

    static func taskStarterChips(locale: Locale) -> [AssistantOverviewStarterChip] {
        if isChinese(locale) {
            return [
                AssistantOverviewStarterChip(
                    id: "task-brief",
                    label: "帮我调研并整理一份对比清单",
                    draft: "帮我完成一件事：调研并整理一份对比清单，主题是",
                    symbol: "checklist"
                ),
                AssistantOverviewStarterChip(
                    id: "task-plan",
                    label: "把一件事拆成清晰行动方案",
                    draft: "帮我完成一件事：把接下来的目标拆成清晰的行动方案：",
                    symbol: "sparkles"
                )
            ]
        }
        return [
            AssistantOverviewStarterChip(
                id: "task-brief",
                label: "Research and organize a comparison brief",
                draft: "Help me get this done: research and organize a comparison brief on ",
                symbol: "checklist"
            ),
            AssistantOverviewStarterChip(
                id: "task-plan",
                label: "Turn a goal into an action plan",
                draft: "Help me get this done: turn this goal into a clear action plan: ",
                symbol: "sparkles"
            )
        ]
    }

    static func followingStarterChips(locale: Locale) -> [AssistantOverviewStarterChip] {
        if isChinese(locale) {
            return [
                AssistantOverviewStarterChip(
                    id: "follow-matter",
                    label: "持续跟进一项进展，有更新再提醒我",
                    draft: newFollowUp(locale: locale),
                    symbol: "bell"
                ),
                AssistantOverviewStarterChip(
                    id: "follow-schedule",
                    label: "每天早上 8 点提醒我查看待处理事项",
                    draft: "帮我设一个定时任务：每天早上 8 点提醒我查看待处理事项",
                    symbol: "clock"
                ),
                AssistantOverviewStarterChip(
                    id: "follow-focus",
                    label: "重点盯着某个主题的相关动态",
                    draft: addFocusRule(locale: locale),
                    symbol: "eye"
                )
            ]
        }
        return [
            AssistantOverviewStarterChip(
                id: "follow-matter",
                label: "Keep following an item and notify on updates",
                draft: newFollowUp(locale: locale),
                symbol: "bell"
            ),
            AssistantOverviewStarterChip(
                id: "follow-schedule",
                label: "Remind me every morning at 8 AM to review pending items",
                draft: "Set up a scheduled task for me: every morning at 8 AM remind me to review pending items",
                symbol: "clock"
            ),
            AssistantOverviewStarterChip(
                id: "follow-focus",
                label: "Keep a close watch on updates for a topic",
                draft: addFocusRule(locale: locale),
                symbol: "eye"
            )
        ]
    }
}
