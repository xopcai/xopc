import Foundation

struct MobileChatStartersResponse: Codable, Equatable, Sendable {
    let greeting: MobileChatStarterGreeting
    let scope: MobileChatStarterScope
    let cards: [MobileChatStarterCard]
    let isColdStart: Bool
    let generatedAt: Int64
}

struct MobileChatStarterGreeting: Codable, Equatable, Sendable {
    let callName: String?
    let timezone: String?
}

struct MobileChatStarterScope: Codable, Equatable, Sendable {
    let kind: String
    let projectId: String?
    let projectName: String?
    let taskId: String?
    let taskTitle: String?

    init(
        kind: String,
        projectId: String? = nil,
        projectName: String? = nil,
        taskId: String? = nil,
        taskTitle: String? = nil
    ) {
        self.kind = kind
        self.projectId = projectId
        self.projectName = projectName
        self.taskId = taskId
        self.taskTitle = taskTitle
    }
}

struct MobileChatStarterCitation: Codable, Equatable, Hashable, Identifiable, Sendable {
    let anchorText: String
    let sourceType: String
    let sourceLabel: String
    let excerpt: String
    let observedAt: Int64?
    let href: String?

    var id: String {
        "\(sourceType)|\(sourceLabel)|\(anchorText)|\(href ?? "")"
    }
}

struct MobileChatStarterContextBinding: Codable, Equatable, Sendable {
    let projectId: String?
    let projectName: String?
    let evidenceCount: Int

    var hasVisibleBadge: Bool {
        let trimmedProject = projectName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return !trimmedProject.isEmpty || evidenceCount > 0
    }
}

struct MobileChatStarterBackgroundAction: Codable, Equatable, Sendable {
    let kind: String
    let targetId: String
    let expectedRevision: Int?
    let label: String
}

struct MobileChatStarterFeedbackTarget: Codable, Equatable, Sendable {
    let kind: String
    let targetId: String
    let expectedRevision: Int?
}

struct MobileChatStarterCard: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let source: String
    let iconKind: String
    let title: String
    let teaser: String
    let summary: String
    let citations: [MobileChatStarterCitation]
    let ctaLabel: String
    let prefillPrompt: String
    let navigateHref: String?
    let contextBinding: MobileChatStarterContextBinding?
    let backgroundAction: MobileChatStarterBackgroundAction?
    let feedbackTarget: MobileChatStarterFeedbackTarget?
    let expiresAt: Int64?

    init(
        id: String,
        source: String,
        iconKind: String,
        title: String,
        teaser: String,
        summary: String,
        citations: [MobileChatStarterCitation] = [],
        ctaLabel: String,
        prefillPrompt: String,
        navigateHref: String? = nil,
        contextBinding: MobileChatStarterContextBinding? = nil,
        backgroundAction: MobileChatStarterBackgroundAction? = nil,
        feedbackTarget: MobileChatStarterFeedbackTarget? = nil,
        expiresAt: Int64? = nil
    ) {
        self.id = id
        self.source = source
        self.iconKind = iconKind
        self.title = title
        self.teaser = teaser
        self.summary = summary
        self.citations = citations
        self.ctaLabel = ctaLabel
        self.prefillPrompt = prefillPrompt
        self.navigateHref = navigateHref
        self.contextBinding = contextBinding
        self.backgroundAction = backgroundAction
        self.feedbackTarget = feedbackTarget
        self.expiresAt = expiresAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        source = try container.decode(String.self, forKey: .source)
        iconKind = try container.decode(String.self, forKey: .iconKind)
        title = try container.decode(String.self, forKey: .title)
        teaser = try container.decode(String.self, forKey: .teaser)
        summary = try container.decode(String.self, forKey: .summary)
        citations = try container.decodeIfPresent([MobileChatStarterCitation].self, forKey: .citations) ?? []
        ctaLabel = try container.decode(String.self, forKey: .ctaLabel)
        prefillPrompt = try container.decode(String.self, forKey: .prefillPrompt)
        navigateHref = try container.decodeIfPresent(String.self, forKey: .navigateHref)
        contextBinding = try container.decodeIfPresent(MobileChatStarterContextBinding.self, forKey: .contextBinding)
        backgroundAction = try container.decodeIfPresent(MobileChatStarterBackgroundAction.self, forKey: .backgroundAction)
        feedbackTarget = try container.decodeIfPresent(MobileChatStarterFeedbackTarget.self, forKey: .feedbackTarget)
        expiresAt = try container.decodeIfPresent(Int64.self, forKey: .expiresAt)
    }

    var localDismissKey: String {
        if feedbackTarget?.kind == "readiness_idea", let targetID = feedbackTarget?.targetId, !targetID.isEmpty {
            return targetID
        }
        return id
    }
}

enum ChatStarterFeedbackAction: String, Sendable {
    case alreadyDone = "already_done"
    case snoozed
    case lessLikeThis = "less_like_this"
    case discussed
}

enum ChatStarterDeckMode: Equatable, Sendable {
    case collapsed
    case expanded
    case focused(cardID: String)

    var isOverlayActive: Bool {
        switch self {
        case .collapsed: false
        case .expanded, .focused: true
        }
    }

    var focusedCardID: String? {
        if case let .focused(cardID) = self {
            return cardID
        }
        return nil
    }
}

enum ChatStarterIconTone: Equatable, Sendable {
    case accent
    case warning
    case neutral
}

struct ChatStarterInlineMatch: Equatable, Sendable {
    let citationIndex: Int
    let range: Range<String.Index>
}

enum ChatStarterPresentation {
    static let maxVisibleCards = 5

    static func symbolName(for iconKind: String) -> String {
        switch iconKind {
        case "integration": "puzzlepiece.extension"
        case "code_change": "chevron.left.forwardslash.chevron.right"
        case "mail": "envelope"
        case "calendar": "calendar"
        case "risk": "exclamationmark.triangle"
        case "research": "magnifyingglass"
        case "digest": "sparkles.rectangle.stack"
        case "project": "folder"
        case "setup": "slider.horizontal.3"
        default: "sparkles"
        }
    }

    static func iconTone(for iconKind: String) -> ChatStarterIconTone {
        switch iconKind {
        case "risk": .warning
        case "integration", "code_change", "project", "digest": .accent
        default: .neutral
        }
    }

    private static let sourceTypeLabels: [String: (zh: String, en: String)] = [
        "project": ("项目上下文", "Project"),
        "task": ("任务", "Task"),
        "conversation": ("对话记录", "Conversation"),
        "calendar": ("日历", "Calendar"),
        "mail": ("邮件", "Mail"),
        "communication": ("沟通消息", "Communication"),
        "github": ("GitHub", "GitHub"),
        "local_git": ("本地代码仓库", "Local Git"),
        "local_folder": ("本地目录", "Local Folder"),
        "web_watch": ("网页监测", "Web Watch"),
        "file": ("文件", "File"),
        "user_model": ("个人画像", "User Profile")
    ]

    static func sourceTypeLabel(_ sourceType: String, isChinese: Bool) -> String {
        if let pair = sourceTypeLabels[sourceType] {
            return isChinese ? pair.zh : pair.en
        }
        return isChinese ? "依据来源" : "Evidence"
    }

    static func visibleCards(
        from cards: [MobileChatStarterCard],
        dismissedIDs: Set<String>,
        sessionRemovedIDs: Set<String> = [],
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> [MobileChatStarterCard] {
        let filtered = cards.filter { card in
            if let expiresAt = card.expiresAt, expiresAt <= nowMs {
                return false
            }
            if dismissedIDs.contains(card.id) || dismissedIDs.contains(card.localDismissKey) {
                return false
            }
            if sessionRemovedIDs.contains(card.id) || sessionRemovedIDs.contains(card.localDismissKey) {
                return false
            }
            return true
        }
        return Array(filtered.prefix(maxVisibleCards))
    }

    static func greetingTitle(
        callName: String?,
        timezone: String?,
        now: Date = Date(),
        locale: Locale
    ) -> String {
        let isChinese = locale.language.languageCode?.identifier == "zh"
        let hour = resolvedHour(now: now, timezoneIdentifier: timezone)
        let trimmedName = callName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if isChinese {
            let period = chineseGreetingPeriod(hour: hour)
            return trimmedName.isEmpty ? period : "\(trimmedName)，\(period)"
        }
        let period = englishGreetingPeriod(hour: hour)
        return trimmedName.isEmpty ? period : "\(period), \(trimmedName)"
    }

    static func greetingSubtitle(
        timezone: String?,
        projectName: String?,
        now: Date = Date(),
        locale: Locale
    ) -> String {
        let isChinese = locale.language.languageCode?.identifier == "zh"
        let trimmedProject = projectName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !trimmedProject.isEmpty {
            return isChinese
                ? "想推进「\(trimmedProject)」的哪一步？"
                : "What would you like to move forward in \(trimmedProject)?"
        }
        let hour = resolvedHour(now: now, timezoneIdentifier: timezone)
        if isChinese {
            return hour >= 18 || hour < 5 ? "今晚想推进什么？" : "今天想推进什么？"
        }
        return "What would you like to move forward?"
    }

    static func contextChipLabel(for binding: MobileChatStarterContextBinding, isChinese: Bool) -> String {
        var parts: [String] = []
        if let name = binding.projectName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            parts.append(name)
        }
        if binding.evidenceCount > 0 {
            parts.append(isChinese
                ? "\(binding.evidenceCount) 条依据"
                : "\(binding.evidenceCount) \(binding.evidenceCount == 1 ? "source" : "sources")")
        }
        return parts.joined(separator: " · ")
    }

    static func inlineCitationMatches(
        in summary: String,
        citations: [MobileChatStarterCitation]
    ) -> (matches: [ChatStarterInlineMatch], unmatchedIndices: [Int]) {
        var matches: [ChatStarterInlineMatch] = []
        var unmatched: [Int] = []
        for (index, citation) in citations.enumerated() {
            let anchor = citation.anchorText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !anchor.isEmpty else {
                unmatched.append(index)
                continue
            }
            var searchStart = summary.startIndex
            var foundRange: Range<String.Index>?
            while searchStart < summary.endIndex,
                  let candidate = summary.range(of: anchor, range: searchStart ..< summary.endIndex)
            {
                let overlaps = matches.contains { existing in
                    existing.range.overlaps(candidate)
                }
                if !overlaps {
                    foundRange = candidate
                    break
                }
                searchStart = candidate.upperBound
            }
            if let foundRange {
                matches.append(ChatStarterInlineMatch(citationIndex: index, range: foundRange))
            } else {
                unmatched.append(index)
            }
        }
        matches.sort { $0.range.lowerBound < $1.range.lowerBound }
        return (matches, unmatched)
    }

    private static func resolvedHour(now: Date, timezoneIdentifier: String?) -> Int {
        var calendar = Calendar(identifier: .gregorian)
        if let timezoneIdentifier, let timeZone = TimeZone(identifier: timezoneIdentifier) {
            calendar.timeZone = timeZone
        } else {
            calendar.timeZone = .current
        }
        return calendar.component(.hour, from: now)
    }

    private static func chineseGreetingPeriod(hour: Int) -> String {
        switch hour {
        case 5 ..< 11: "早上好"
        case 11 ..< 14: "中午好"
        case 14 ..< 18: "下午好"
        case 18 ..< 23: "晚上好"
        default: "夜深了"
        }
    }

    private static func englishGreetingPeriod(hour: Int) -> String {
        switch hour {
        case 5 ..< 12: "Good morning"
        case 12 ..< 18: "Good afternoon"
        default: "Good evening"
        }
    }
}
