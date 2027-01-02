import Foundation
import os

enum SidebarGroupBy: String, CaseIterable, Sendable {
    case projects
    case recent
}

enum SidebarSortBy: String, CaseIterable, Sendable {
    case manual
    case recent
}

enum SidebarSessionFilter: String, CaseIterable, Sendable {
    case all
    case chat
    case automation
    case channel
}

enum SidebarConversationIndicator: Equatable, Sendable {
    case none
    case running
    case completed

    static func resolve(isRunning: Bool, unreadCount: Int) -> Self {
        if isRunning {
            return .running
        }
        if unreadCount > 0 {
            return .completed
        }
        return .none
    }

    static func resolveGroup(hasRunning: Bool, hasUnread: Bool) -> Self {
        if hasRunning {
            return .running
        }
        if hasUnread {
            return .completed
        }
        return .none
    }
}

struct SidebarUserIdentity: Equatable, Sendable {
    let displayName: String
    let initials: String

    static func resolve(
        cloudName: String?,
        accountName: String?,
        cloudEmail: String?,
        accountEmail: String?,
        gatewayName: String?
    ) -> SidebarUserIdentity {
        let candidates = [cloudName, accountName, cloudEmail, accountEmail, gatewayName]
        let name = candidates
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first(where: { !$0.isEmpty }) ?? "XOPC"
        let firstChar = name.first.map { String($0).uppercased() } ?? "X"
        return SidebarUserIdentity(displayName: name, initials: firstChar)
    }
}

struct SessionActiveScheduleSummary: Codable, Equatable, Sendable {
    let id: String
    let mode: String
    let nextRunAtMs: Int?
}

extension ConversationSummary {
    struct AutomationSetup: Codable, Equatable, Sendable {
        let automationId: String?
    }

    struct CustomData: Codable, Equatable, Sendable {
        let agentSetup: Bool?
        let origin: String?
        let triggerSource: String?
        let automationId: String?
        let automationSetup: AutomationSetup?
        let createdSurface: String?

        init(
            agentSetup: Bool? = nil,
            origin: String? = nil,
            triggerSource: String? = nil,
            automationId: String? = nil,
            automationSetup: AutomationSetup? = nil,
            createdSurface: String? = nil
        ) {
            self.agentSetup = agentSetup
            self.origin = origin
            self.triggerSource = triggerSource
            self.automationId = automationId
            self.automationSetup = automationSetup
            self.createdSurface = createdSurface
        }
    }

    var isAutomationRun: Bool {
        let channel = (sourceChannel ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return channel == "automation"
            || channel == "cron"
            || customData?.origin == "automation"
            || customData?.triggerSource == "automation"
    }

    var isAutomationSetup: Bool {
        customData?.automationSetup != nil
    }

    var hasActiveSchedule: Bool {
        activeSchedule != nil
    }

    var sidebarChannelIconPath: String? {
        guard !isAutomationRun, !isAutomationSetup,
              sessionType != "cron", sessionType != "heartbeat", sessionType != "subagent",
              customData?.createdSurface != "browser_extension" else { return nil }
        let channel = (sourceChannel ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch channel {
        case "feishu", "lark", "telegram", "wechat", "weixin": return "/channel-icons/\(channel).svg"
        case "discord", "slack", "wecom": return "/connector-icons/\(channel).svg"
        case "dingtalk": return "/connector-icons/dingtalk-mark.svg"
        default: return nil
        }
    }

    func matchesSidebarFilter(_ filter: SidebarSessionFilter) -> Bool {
        switch filter {
        case .all:
            true
        case .chat:
            !isAutomationRun && !isAutomationSetup
        case .automation:
            isAutomationRun || isAutomationSetup || hasActiveSchedule
        case .channel:
            sidebarChannelIconPath != nil
        }
    }
}

struct SidebarProjectCollapseState: Equatable, Sendable {
    var collapsed: Set<String> = []
    var expanded: Set<String> = []
}

struct SidebarLayoutEntry: Decodable, Equatable, Sendable {
    let itemIds: [String]
    let revision: Int
}

struct SidebarChatListProjectEntry: Decodable, Sendable {
    let project: ProjectRecord
    let sessions: [ConversationSummary]
    let sessionTotal: Int?
    let sessionHasMore: Bool
}

struct SidebarProjectPage: Decodable, Sendable {
    let items: [SidebarChatListProjectEntry]
    let total: Int
    let limit: Int
    let offset: Int
    let hasMore: Bool
}

struct SidebarInboxPage: Decodable, Sendable {
    let items: [ConversationSummary]
    let total: Int
    let limit: Int
    let offset: Int
    let hasMore: Bool
}

struct SidebarChatListResponse: Decodable, Sendable {
    let ok: Bool
    let projects: SidebarProjectPage
    let inbox: SidebarInboxPage
    let pinned: [ConversationSummary]
    let layouts: [String: SidebarLayoutEntry]?
}

struct SidebarProjectGroup: Identifiable, Equatable, Sendable {
    let project: ProjectRecord
    var sessions: [ConversationSummary]
    var sessionTotal: Int
    var sessionHasMore: Bool

    var id: String {
        project.id
    }
}

enum SidebarRecentPeriod: String, CaseIterable, Sendable {
    case today
    case yesterday
    case older

    var title: String {
        switch self {
        case .today: "今天"
        case .yesterday: "昨天"
        case .older: "更早"
        }
    }
}

enum SidebarPreferencesStore {
    static let groupByKey = "xopc-ios-sidebar-group-by-v1"
    static let sortByKey = "xopc-ios-sidebar-sort-by-v1"
    static let filterKey = "xopc-ios-sidebar-filter-v1"
    static let collapsePrefix = "xopc-ios-sidebar-collapsed-projects-v1:"
    static let defaultExpandedProjectCount = 2
    static let defaultProjectPreviewLimit = 3
    static let activeProjectPreviewLimit = 5
    static let defaultPinnedPreviewLimit = 5

    private struct StoredCollapse: Codable {
        let collapsed: [String]
        let expanded: [String]
    }

    static func readGroupBy(defaults: UserDefaults = .standard) -> SidebarGroupBy {
        guard let raw = defaults.string(forKey: groupByKey),
              let value = SidebarGroupBy(rawValue: raw) else { return .recent }
        return value
    }

    static func writeGroupBy(_ value: SidebarGroupBy, defaults: UserDefaults = .standard) {
        defaults.set(value.rawValue, forKey: groupByKey)
    }

    static func readSortBy(defaults: UserDefaults = .standard) -> SidebarSortBy {
        guard let raw = defaults.string(forKey: sortByKey),
              let value = SidebarSortBy(rawValue: raw) else { return .manual }
        return value
    }

    static func writeSortBy(_ value: SidebarSortBy, defaults: UserDefaults = .standard) {
        defaults.set(value.rawValue, forKey: sortByKey)
    }

    static func readFilter(defaults: UserDefaults = .standard) -> SidebarSessionFilter {
        guard let raw = defaults.string(forKey: filterKey),
              let value = SidebarSessionFilter(rawValue: raw) else { return .all }
        return value
    }

    static func writeFilter(_ value: SidebarSessionFilter, defaults: UserDefaults = .standard) {
        defaults.set(value.rawValue, forKey: filterKey)
    }

    static func readCollapseState(scope: String, defaults: UserDefaults = .standard) -> SidebarProjectCollapseState {
        let key = collapsePrefix + (scope.isEmpty ? "default" : scope)
        guard let data = defaults.data(forKey: key),
              let stored = try? JSONDecoder().decode(StoredCollapse.self, from: data)
        else {
            return SidebarProjectCollapseState()
        }
        let collapsed = Set(stored.collapsed)
        let expanded = Set(stored.expanded).subtracting(collapsed)
        return SidebarProjectCollapseState(collapsed: collapsed, expanded: expanded)
    }

    static func writeCollapseState(
        _ state: SidebarProjectCollapseState, scope: String, defaults: UserDefaults = .standard
    ) {
        let key = collapsePrefix + (scope.isEmpty ? "default" : scope)
        let stored = StoredCollapse(collapsed: Array(state.collapsed), expanded: Array(state.expanded))
        if let data = try? JSONEncoder().encode(stored) {
            defaults.set(data, forKey: key)
        }
    }

    static func isProjectCollapsed(
        projectID: String, index: Int, activeProjectID: String?, state: SidebarProjectCollapseState
    ) -> Bool {
        if state.collapsed.contains(projectID) {
            return true
        }
        if state.expanded.contains(projectID) {
            return false
        }
        if let activeProjectID, activeProjectID == projectID {
            return false
        }
        return index >= defaultExpandedProjectCount
    }

    static func resolvePinnedVisibility<Item>(
        _ items: [Item],
        activeID: String?,
        isExpanded: Bool,
        defaultLimit: Int = defaultPinnedPreviewLimit,
        idOf: (Item) -> String
    ) -> SidebarPinnedVisibility<Item> {
        let activeIndex = activeID.flatMap { target in items.firstIndex(where: { idOf($0) == target }) }
        let previewLimit = activeIndex.map { max(defaultLimit, $0 + 1) } ?? defaultLimit
        let visibleItems = isExpanded ? items : Array(items.prefix(previewLimit))
        let remainingCount = max(0, items.count - visibleItems.count)
        let canToggle = items.count > previewLimit
        let showLess = isExpanded && canToggle
        return SidebarPinnedVisibility(
            visibleItems: visibleItems,
            remainingCount: remainingCount,
            canToggle: canToggle,
            showLess: showLess
        )
    }
}

struct SidebarPinnedVisibility<Item> {
    let visibleItems: [Item]
    let remainingCount: Int
    let canToggle: Bool
    let showLess: Bool
}

enum SidebarOrdering {
    private static let timestampCache = OSAllocatedUnfairLock(initialState: [String: TimeInterval]())

    static func parseTimestamp(_ iso: String) -> TimeInterval {
        if let cached = timestampCache.withLock({ $0[iso] }) {
            return cached
        }
        let parsed: TimeInterval = if let date = try? Date(iso, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
            date.timeIntervalSince1970
        } else if let date = try? Date(iso, strategy: Date.ISO8601FormatStyle()) {
            date.timeIntervalSince1970
        } else {
            0
        }
        timestampCache.withLock { cache in
            if cache.count >= 512 {
                cache.removeAll(keepingCapacity: true)
            }
            cache[iso] = parsed
        }
        return parsed
    }

    static func orderItems<T>(_ items: [T], order: [String]?, idOf: (T) -> String) -> [T] {
        guard let order, !order.isEmpty else { return items }
        var ranks: [String: Int] = [:]
        for (idx, itemID) in order.enumerated() where ranks[itemID] == nil {
            ranks[itemID] = idx
        }
        return items.enumerated().sorted { lhs, rhs in
            let leftRank = ranks[idOf(lhs.element)]
            let rightRank = ranks[idOf(rhs.element)]
            switch (leftRank, rightRank) {
            case let (left?, right?): return left < right
            case (.some, .none): return false
            case (.none, .some): return true
            case (.none, .none): return lhs.offset < rhs.offset
            }
        }.map(\.element)
    }

    static func filterUnpinned(
        _ sessions: [ConversationSummary], pinnedIDs: Set<String>
    ) -> [ConversationSummary] {
        sessions.filter { $0.status != "pinned" && !pinnedIDs.contains($0.key) }
    }

    static func orderProjectGroups(
        _ groups: [SidebarProjectGroup], sortBy: SidebarSortBy, layouts: [String: SidebarLayoutEntry]
    ) -> [SidebarProjectGroup] {
        let mapped = groups.map { group -> SidebarProjectGroup in
            var next = group
            if sortBy == .recent {
                next.sessions = group.sessions.sorted { parseTimestamp($0.updatedAt) > parseTimestamp($1.updatedAt) }
            } else {
                let layout = layouts["project:\(group.project.id)"]?.itemIds
                next.sessions = orderItems(group.sessions, order: layout, idOf: \.key)
            }
            return next
        }
        if sortBy == .recent {
            return mapped.sorted { lhs, rhs in
                let leftPinned = lhs.project.pinnedAt != nil
                let rightPinned = rhs.project.pinnedAt != nil
                if leftPinned != rightPinned {
                    return leftPinned
                }
                return latestActivity(for: lhs) > latestActivity(for: rhs)
            }
        }
        return orderItems(mapped, order: layouts["projects"]?.itemIds, idOf: \.id)
    }

    static func groupRecentByPeriod(
        _ conversations: [ConversationSummary], now: Date = Date(), calendar: Calendar = .current
    ) -> [(period: SidebarRecentPeriod, items: [ConversationSummary])] {
        let startOfToday = calendar.startOfDay(for: now).timeIntervalSince1970
        let startOfYesterday = calendar.date(byAdding: .day, value: -1, to: calendar.startOfDay(for: now))?
            .timeIntervalSince1970 ?? (startOfToday - 86400)
        var buckets: [SidebarRecentPeriod: [ConversationSummary]] = [.today: [], .yesterday: [], .older: []]
        for conversation in conversations {
            let timestamp = parseTimestamp(conversation.updatedAt)
            if timestamp >= startOfToday {
                buckets[.today, default: []].append(conversation)
            } else if timestamp >= startOfYesterday {
                buckets[.yesterday, default: []].append(conversation)
            } else {
                buckets[.older, default: []].append(conversation)
            }
        }
        return SidebarRecentPeriod.allCases.compactMap { period in
            let list = buckets[period] ?? []
            return list.isEmpty ? nil : (period, list)
        }
    }

    static func compactRelativeTime(
        isoString: String, now: Date = Date(), locale: Locale = AppLocalization.selectedLocale, calendar: Calendar = .current
    ) -> String {
        let timestamp = parseTimestamp(isoString)
        guard timestamp > 0 else { return "" }
        let isZh = locale.language.languageCode?.identifier.hasPrefix("zh") ?? true
        let diffSeconds = max(0, now.timeIntervalSince1970 - timestamp)
        let diffMinutes = Int(diffSeconds / 60)
        if diffMinutes < 1 {
            return isZh ? "刚刚" : "now"
        }
        if diffMinutes < 60 {
            return "\(diffMinutes)m"
        }
        let startOfToday = calendar.startOfDay(for: now).timeIntervalSince1970
        let startOfYesterday = calendar.date(byAdding: .day, value: -1, to: calendar.startOfDay(for: now))?
            .timeIntervalSince1970 ?? (startOfToday - 86400)
        if timestamp >= startOfToday {
            return "\(max(1, diffMinutes / 60))h"
        }
        if timestamp >= startOfYesterday {
            return isZh ? "昨天" : "1d"
        }
        let days = max(2, Int((startOfToday - timestamp) / 86400) + 1)
        if days < 7 {
            return isZh ? "\(days)天" : "\(days)d"
        }
        let date = Date(timeIntervalSince1970: timestamp)
        let comps = calendar.dateComponents([.year, .month, .day], from: date)
        let nowYear = calendar.component(.year, from: now)
        let month = comps.month ?? 1
        let day = comps.day ?? 1
        if comps.year == nowYear {
            return "\(month)/\(day)"
        }
        return "\(comps.year ?? nowYear)/\(month)"
    }

    private static func latestActivity(for group: SidebarProjectGroup) -> TimeInterval {
        let bestSession = group.sessions.map { parseTimestamp($0.updatedAt) }.max() ?? 0
        let projectTs = Double(group.project.updatedAt) / 1000.0
        return max(bestSession, projectTs)
    }
}
