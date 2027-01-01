import Foundation
import SwiftUI

extension AutomationRecord {
    var canEditFromMobile: Bool {
        management == nil && trigger.schedule?.kind == "cron" && action.kind == "agent"
    }

    var canToggleFromMobile: Bool {
        management?.editable?.contains("enabled") ?? (management == nil)
    }

    var canDeleteFromMobile: Bool {
        management?.deletable ?? (management == nil)
    }

    var canRunFromMobile: Bool {
        management?.runnable != false
    }

    var isSystemManaged: Bool {
        action.kind == "system" || (management != nil && management?.owner != "observation")
    }

    /// Mirrors backend `openAutomationConfiguration`: any managed or system task is read-only.
    var supportsConfigurationChat: Bool {
        management == nil && action.kind != "system"
    }

    var needsAttention: Bool {
        ["failed", "timeout", "timed_out"].contains(state?.lastRunStatus ?? "")
    }

    var isRunningNow: Bool {
        !(state?.runningRunId?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    }

    var isCompletedOneTimeTask: Bool {
        guard !enabled,
              trigger.kind == "schedule",
              trigger.schedule?.kind == "once",
              !isRunningNow,
              state?.lastRunStatus == "succeeded" else {
            return false
        }
        guard let rawAt = trigger.schedule?.onceAt,
              let scheduledDate = parseAutomationISO8601(rawAt) else {
            return true
        }
        let scheduledMs = Int64(scheduledDate.timeIntervalSince1970 * 1000)
        return (state?.lastRunAtMs ?? 0) >= scheduledMs
    }
}

extension Array where Element == AutomationRecord {
    var visibleUserAutomations: [AutomationRecord] {
        filter { !$0.isSystemManaged }
    }
}

enum AutomationPreviewSanitizer {
    static func preview(for automation: AutomationRecord) -> String {
        if let description = automation.description {
            let cleaned = sanitize(description)
            if !cleaned.isEmpty {
                return cleaned
            }
        }
        let fallback = automation.action.instruction ?? automation.action.goal ?? ""
        return sanitize(fallback)
    }

    static func sanitize(_ raw: String) -> String {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return "" }

        // Strip matched internal XML/context blocks such as <page_automation_context>...</page_automation_context>.
        text = stripRegex(
            #"<([a-zA-Z][a-zA-Z0-9_-]*(?:_context|-reminder|_metadata))\b[^>]*>[\s\S]*?</\1>"#,
            in: text
        )

        // Strip any unclosed or stray internal context tags so raw system context tags never leak.
        text = stripRegex(
            #"</?[a-zA-Z][a-zA-Z0-9_-]*(?:_context|-reminder|_metadata)\b[^>]*>"#,
            in: text
        )

        // Strip markdown code fence delimiters (opening ```lang and closing ```).
        text = stripRegex(#"(?m)^\s*```[a-zA-Z0-9_-]*\s*$"#, in: text)

        // Strip leading markdown heading markers (# ## ### ...).
        text = stripRegex(#"(?m)^\s*#{1,6}\s+"#, in: text)

        // Collapse whitespace and newlines into single spaces.
        text = text.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func stripRegex(_ pattern: String, in text: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
            return text
        }
        let range = NSRange(text.startIndex ..< text.endIndex, in: text)
        return regex.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: " ")
    }
}

private enum ParsedCronSchedule {
    case everyMinutes(Int)
    case everyHours(Int)
    case daily(hour: Int, minute: Int)
    case weekdays(hour: Int, minute: Int)
    case weekly(weekday: Int, hour: Int, minute: Int)
    case monthly(day: Int, hour: Int, minute: Int)
    case custom

    static func parse(_ expression: String) -> Self {
        let fields = expression.split(whereSeparator: \.isWhitespace)
        guard fields.count == 5, fields[3] == "*" else { return .custom }
        if fields.dropFirst().allSatisfy({ $0 == "*" }), fields[0].hasPrefix("*/"),
           let interval = Int(fields[0].dropFirst(2)), (1 ... 59).contains(interval), 60.isMultiple(of: interval)
        {
            return .everyMinutes(interval)
        }
        if fields[0] == "0", fields.suffix(3).allSatisfy({ $0 == "*" }), fields[1].hasPrefix("*/"),
           let interval = Int(fields[1].dropFirst(2)), (1 ... 23).contains(interval), 24.isMultiple(of: interval)
        {
            return .everyHours(interval)
        }
        guard fields[0].allSatisfy(\.isNumber), fields[1].allSatisfy(\.isNumber),
              let minute = Int(fields[0]), (0 ... 59).contains(minute),
              let hour = Int(fields[1]), (0 ... 23).contains(hour)
        else {
            return .custom
        }
        if fields[2] == "*", fields[4] == "*" {
            return .daily(hour: hour, minute: minute)
        }
        if fields[2] == "*", fields[4] == "1-5" {
            return .weekdays(hour: hour, minute: minute)
        }
        if fields[2] == "*", fields[4].count == 1, let weekday = Int(fields[4]), (0 ... 7).contains(weekday) {
            return .weekly(weekday: weekday % 7, hour: hour, minute: minute)
        }
        if fields[4] == "*", fields[2].allSatisfy(\.isNumber), let day = Int(fields[2]), (1 ... 31).contains(day) {
            return .monthly(day: day, hour: hour, minute: minute)
        }
        return .custom
    }
}

func automationFrequencyCategory(_ automation: AutomationRecord, locale: Locale) -> String {
    let schedule = automation.trigger.schedule
    if schedule?.onceAt != nil {
        return AppLocalization.string("仅一次", locale: locale)
    }
    if automation.trigger.kind == "manual" {
        return AppLocalization.string("自定义", locale: locale)
    }
    if let everyMs = schedule?.everyMs, everyMs > 0 {
        if everyMs == 86_400_000 {
            return AppLocalization.string("每天", locale: locale)
        }
        return AppLocalization.string("自定义", locale: locale)
    }
    let parsed = ParsedCronSchedule.parse(schedule?.cronExpression ?? "")
    switch parsed {
    case .daily:
        return AppLocalization.string("每天", locale: locale)
    case .weekdays:
        return AppLocalization.string("工作日", locale: locale)
    case .weekly:
        return AppLocalization.string("每星期", locale: locale)
    case .monthly:
        return AppLocalization.string("每月", locale: locale)
    case .everyMinutes, .everyHours, .custom:
        return AppLocalization.string("自定义", locale: locale)
    }
}

func automationFooterSchedule(_ automation: AutomationRecord, locale: Locale) -> String {
    let isZh = isChineseAutomationLocale(locale)
    let schedule = automation.trigger.schedule

    if let once = schedule?.onceAt, let date = parseAutomationISO8601(once) {
        let formatted = date.formatted(.dateTime.month().day().hour().minute().locale(locale))
        return "\(AppLocalization.string("仅一次", locale: locale)) · \(formatted)"
    }
    if let interval = schedule?.everyMs, interval > 0 {
        let cadence = intervalCadenceString(interval, isZh: isZh)
        return appendNextRunTime(to: cadence, automation: automation, locale: locale)
    }
    if automation.trigger.kind == "manual" {
        return AppLocalization.string("手动触发", locale: locale)
    }

    let parsed = ParsedCronSchedule.parse(schedule?.cronExpression ?? "")
    switch parsed {
    case let .everyMinutes(interval):
        let cadence = isZh ? "每 \(interval) 分钟" : "Every \(interval) min"
        return appendNextRunTime(to: cadence, automation: automation, locale: locale)
    case let .everyHours(interval):
        let cadence = isZh ? "每 \(interval) 小时" : "Every \(interval) hr"
        return appendNextRunTime(to: cadence, automation: automation, locale: locale)
    case let .daily(hour, minute):
        return "\(AppLocalization.string("每天", locale: locale)) · \(formatClock(hour: hour, minute: minute))"
    case let .weekdays(hour, minute):
        return "\(AppLocalization.string("工作日", locale: locale)) · \(formatClock(hour: hour, minute: minute))"
    case let .weekly(weekday, hour, minute):
        let day = shortWeekdayLabel(weekday: weekday, locale: locale, isZh: isZh)
        return "\(day) · \(formatClock(hour: hour, minute: minute))"
    case let .monthly(day, hour, minute):
        let label = isZh ? "每月 \(day) 日" : "Monthly day \(day)"
        return "\(label) · \(formatClock(hour: hour, minute: minute))"
    case .custom:
        let custom = AppLocalization.string("自定义计划", locale: locale)
        return appendNextRunTime(to: custom, automation: automation, locale: locale)
    }
}

func automationScheduleString(_ automation: AutomationRecord, locale: Locale, expression: String? = nil) -> String {
    let isZh = isChineseAutomationLocale(locale)
    let schedule = automation.trigger.schedule

    if let once = schedule?.onceAt, let date = parseAutomationISO8601(once) {
        let formatted = date.formatted(.dateTime.month().day().hour().minute().locale(locale))
        return isZh ? "仅执行一次 · \(formatted)" : "Once · \(formatted)"
    }
    if let interval = schedule?.everyMs, interval > 0 {
        return intervalCadenceString(interval, isZh: isZh)
    }
    if automation.trigger.kind == "manual" {
        return AppLocalization.string("手动触发", locale: locale)
    }

    let parsed = ParsedCronSchedule.parse(expression ?? schedule?.cronExpression ?? "")
    switch parsed {
    case let .everyMinutes(interval):
        return isZh ? "每 \(interval) 分钟" : "Every \(interval) min"
    case let .everyHours(interval):
        return isZh ? "每 \(interval) 小时" : "Every \(interval) hr"
    case let .daily(hour, minute):
        return "\(AppLocalization.string("每天", locale: locale)) \(formatClock(hour: hour, minute: minute))"
    case let .weekdays(hour, minute):
        return "\(AppLocalization.string("工作日", locale: locale)) \(formatClock(hour: hour, minute: minute))"
    case let .weekly(weekday, hour, minute):
        let day = shortWeekdayLabel(weekday: weekday, locale: locale, isZh: isZh)
        return "\(day) \(formatClock(hour: hour, minute: minute))"
    case let .monthly(day, hour, minute):
        return isZh
            ? "每月 \(day) 日 \(formatClock(hour: hour, minute: minute))"
            : "Monthly day \(day) \(formatClock(hour: hour, minute: minute))"
    case .custom:
        return AppLocalization.string("自定义计划", locale: locale)
    }
}

func automationScheduleText(_ automation: AutomationRecord, locale: Locale, expression: String? = nil) -> Text {
    Text(verbatim: automationScheduleString(automation, locale: locale, expression: expression))
}

func automationNotificationPolicyLabel(_ policy: String?, locale: Locale) -> String {
    switch policy?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "all":
        AppLocalization.string("每次运行", locale: locale)
    case "none":
        AppLocalization.string("不通知", locale: locale)
    default:
        AppLocalization.string("需要关注时", locale: locale)
    }
}

func automationStatusLabel(_ automation: AutomationRecord, locale: Locale) -> String {
    if automation.isRunningNow {
        return AppLocalization.string("执行中", locale: locale)
    }
    if automation.needsAttention {
        return AppLocalization.string("需关注", locale: locale)
    }
    if automation.enabled {
        return AppLocalization.string("已启用", locale: locale)
    }
    if automation.isCompletedOneTimeTask {
        return AppLocalization.string("已完成", locale: locale)
    }
    return AppLocalization.string("已暂停", locale: locale)
}

func automationRunStatusBadge(_ status: String, locale: Locale) -> String {
    switch status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "succeeded":
        AppLocalization.string("已完成", locale: locale)
    case "running":
        AppLocalization.string("运行中", locale: locale)
    case "queued":
        AppLocalization.string("排队中", locale: locale)
    case "cancelling":
        AppLocalization.string("正在取消", locale: locale)
    case "failed", "timeout", "timed_out":
        AppLocalization.string("执行中断", locale: locale)
    case "cancelled":
        AppLocalization.string("已取消", locale: locale)
    default:
        AppLocalization.string(status, locale: locale)
    }
}

private func isChineseAutomationLocale(_ locale: Locale) -> Bool {
    locale.language.languageCode?.identifier.lowercased() == "zh"
        || locale.identifier.lowercased().hasPrefix("zh")
}

private func formatClock(hour: Int, minute: Int) -> String {
    String(format: "%02d:%02d", hour, minute)
}

private func intervalCadenceString(_ intervalMs: Int64, isZh: Bool) -> String {
    if intervalMs.isMultiple(of: 3_600_000) {
        let hours = intervalMs / 3_600_000
        if hours == 1, isZh {
            return "每 60 分钟"
        }
        return isZh ? "每 \(hours) 小时" : (hours == 1 ? "Every hour" : "Every \(hours) hr")
    }
    if intervalMs.isMultiple(of: 60000) {
        let mins = intervalMs / 60000
        return isZh ? "每 \(mins) 分钟" : "Every \(mins) min"
    }
    let seconds = max(1, intervalMs / 1000)
    return isZh ? "每 \(seconds) 秒" : "Every \(seconds)s"
}

private func shortWeekdayLabel(weekday: Int, locale: Locale, isZh: Bool) -> String {
    let formatter = DateFormatter()
    formatter.locale = locale
    let symbols = formatter.shortWeekdaySymbols ?? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    let symbol = symbols[weekday % 7]
    if isZh {
        return symbol.hasPrefix("周") ? "每\(symbol)" : "每周\(symbol)"
    }
    return "Every \(symbol)"
}

private func appendNextRunTime(to cadence: String, automation: AutomationRecord, locale: Locale) -> String {
    guard automation.enabled, let nextRunAtMs = automation.state?.nextRunAtMs, nextRunAtMs > 0 else {
        return cadence
    }
    let date = nextRunAtMs.millisecondsDate
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.dateFormat = "HH:mm"
    return "\(cadence) · \(formatter.string(from: date))"
}

private func parseAutomationISO8601(_ raw: String) -> Date? {
    let withFraction = ISO8601DateFormatter()
    withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = withFraction.date(from: raw) {
        return date
    }
    return ISO8601DateFormatter().date(from: raw)
}
