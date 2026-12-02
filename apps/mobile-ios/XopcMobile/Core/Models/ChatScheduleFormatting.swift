import Foundation

struct ChatScheduleSheetPresentation: Identifiable, Equatable, Sendable {
    enum Tab: String, Hashable, Sendable {
        case setup
        case log
    }

    let id = UUID()
    let initialTab: Tab
    let draftID: String?
    let mode: ChatScheduleMode?
    let prompt: String?
    let watchPrompt: String?
    let watcherAgentID: String?
    let watcherModel: String?
    let schedule: ChatScheduleRule?
    let stopCondition: String?
    let maxRuns: Int?
    let expiresInHours: Double?

    init(
        initialTab: Tab = .setup,
        draftID: String? = nil,
        mode: ChatScheduleMode? = nil,
        prompt: String? = nil,
        watchPrompt: String? = nil,
        watcherAgentID: String? = nil,
        watcherModel: String? = nil,
        schedule: ChatScheduleRule? = nil,
        stopCondition: String? = nil,
        maxRuns: Int? = nil,
        expiresInHours: Double? = nil
    ) {
        self.initialTab = initialTab
        self.draftID = draftID
        self.mode = mode
        self.prompt = prompt
        self.watchPrompt = watchPrompt
        self.watcherAgentID = watcherAgentID
        self.watcherModel = watcherModel
        self.schedule = schedule
        self.stopCondition = stopCondition
        self.maxRuns = maxRuns
        self.expiresInHours = expiresInHours
    }

    init(proposal: ChatScheduleProposalPresentation) {
        self.init(
            initialTab: .setup,
            draftID: proposal.scheduleId,
            mode: proposal.mode,
            prompt: proposal.prompt,
            watchPrompt: proposal.watchPrompt,
            watcherAgentID: proposal.watcherAgentId,
            watcherModel: proposal.watcherModel,
            schedule: proposal.schedule,
            stopCondition: proposal.stopCondition,
            maxRuns: proposal.maxRuns,
            expiresInHours: proposal.expiresInHours
        )
    }

    init(draft: ChatSchedule) {
        self.init(
            initialTab: .setup,
            draftID: draft.id,
            mode: draft.mode,
            prompt: draft.prompt,
            watchPrompt: draft.watchPrompt,
            watcherAgentID: draft.watcherAgentId,
            watcherModel: draft.watcherModel,
            schedule: draft.schedule,
            stopCondition: draft.stopCondition,
            maxRuns: draft.maxRuns,
            expiresInHours: nil
        )
    }
}

enum ChatScheduleFormatting {
    private static let skillTokenPattern = #"(?:^|\s)/skill:([A-Za-z0-9._-]+)(?=\s|$)"#

    static func cadence(_ rule: ChatScheduleRule, locale: Locale) -> String {
        switch rule {
        case let .cron(expr, _):
            return "Cron (\(expr))"
        case let .interval(everyMs, _):
            let minutes = max(1, Int((Double(everyMs) / 60000.0).rounded()))
            if minutes >= 60, minutes % 60 == 0 {
                let hours = minutes / 60
                return String(
                    format: AppLocalization.string("chat_schedule_every_hours", locale: locale),
                    locale: locale,
                    hours
                )
            }
            return String(
                format: AppLocalization.string("chat_schedule_every_minutes", locale: locale),
                locale: locale,
                minutes
            )
        }
    }

    static func skipReason(_ reason: ChatScheduleSkipReason?, locale: Locale) -> String {
        let key = switch reason {
        case .activeRun: "chat_schedule_skip_active_run"
        case .queuedInputs: "chat_schedule_skip_queued_inputs"
        case .awaitingClarification: "chat_schedule_skip_clarification"
        case .awaitingSecret: "chat_schedule_skip_secret"
        case .sessionBlocked: "chat_schedule_skip_blocked"
        case nil: "chat_schedule_skip_busy"
        }
        return AppLocalization.string(key, locale: locale)
    }

    static func shortTime(_ timestampMs: Int64?, now: Date = Date(), locale: Locale) -> String {
        guard let timestampMs, timestampMs > 0 else { return "—" }
        let date = Date(timeIntervalSince1970: TimeInterval(timestampMs) / 1000)
        let calendar = Calendar.current
        let formatter = DateFormatter()
        formatter.locale = locale
        if calendar.isDate(date, inSameDayAs: now) {
            formatter.dateFormat = "HH:mm"
        } else {
            formatter.dateFormat = "M/d HH:mm"
        }
        return formatter.string(from: date)
    }

    static func watcherStateSummary(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("{"),
              let data = trimmed.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else {
            return trimmed
        }
        var parts: [String] = []
        for key in object.keys.sorted() {
            guard let value = object[key], !(value is NSNull) else { continue }
            if let text = value as? String {
                if text.isEmpty {
                    continue
                }
                parts.append("\(key): \(text)")
            } else if let array = value as? [Any] {
                parts.append("\(key): \(array.count)")
            } else if value is [String: Any] {
                continue
            } else if let number = value as? NSNumber {
                if CFGetTypeID(number) == CFBooleanGetTypeID() {
                    parts.append("\(key): \(number.boolValue ? "true" : "false")")
                } else {
                    parts.append("\(key): \(number.stringValue)")
                }
            } else {
                parts.append("\(key): \(String(describing: value))")
            }
            if parts.count >= 6 {
                break
            }
        }
        return parts.isEmpty ? trimmed : parts.joined(separator: " · ")
    }

    static func extractSkills(from raw: String) -> (skills: [String], body: String) {
        guard let regex = try? NSRegularExpression(pattern: skillTokenPattern) else {
            return ([], raw.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        let fullRange = NSRange(raw.startIndex..., in: raw)
        let matches = regex.matches(in: raw, range: fullRange)
        var skills: [String] = []
        var seen = Set<String>()
        for match in matches {
            if let nameRange = Range(match.range(at: 1), in: raw) {
                let name = String(raw[nameRange])
                if seen.insert(name).inserted {
                    skills.append(name)
                }
            }
        }
        let stripped = regex.stringByReplacingMatches(in: raw, range: fullRange, withTemplate: " ")
            .replacingOccurrences(of: #"\s{2,}"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return (skills, stripped)
    }

    static func friendlyPromptText(_ raw: String, skillDisplayNames: [String: String] = [:]) -> String {
        let extracted = extractSkills(from: raw)
        guard !extracted.skills.isEmpty else { return extracted.body }
        let labels = extracted.skills.map { skillDisplayNames[$0] ?? $0 }
        let prefix = labels.joined(separator: " · ")
        return extracted.body.isEmpty ? prefix : "[\(prefix)] \(extracted.body)"
    }
}
