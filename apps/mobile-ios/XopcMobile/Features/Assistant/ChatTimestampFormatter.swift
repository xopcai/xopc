import Foundation
import SwiftUI

struct FlexibleTimestamp: Decodable, Equatable, Sendable {
    let milliseconds: Int64?

    init(milliseconds: Int64?) {
        self.milliseconds = milliseconds.flatMap { ChatTimestamp.normalize(Double($0)) }
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            milliseconds = nil
        } else if let integer = try? container.decode(Int64.self) {
            milliseconds = ChatTimestamp.normalize(Double(integer))
        } else if let number = try? container.decode(Double.self) {
            milliseconds = ChatTimestamp.normalize(number)
        } else if let text = try? container.decode(String.self) {
            milliseconds = ChatTimestamp.parse(text)
        } else {
            milliseconds = nil
        }
    }
}

enum ChatTimestamp {
    static let separatorGapMs: Int64 = 30 * 60 * 1000
    private static let secondThreshold: Double = 1_000_000_000_000

    static func normalize(_ raw: Double) -> Int64? {
        guard raw.isFinite, raw > 0 else { return nil }
        let scaled = raw < secondThreshold ? raw * 1000 : raw
        guard scaled < Double(Int64.max) else { return nil }
        return Int64(scaled.rounded())
    }

    static func parse(_ raw: String) -> Int64? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if let numeric = Double(trimmed) {
            return normalize(numeric)
        }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFraction.date(from: trimmed) {
            return normalize(date.timeIntervalSince1970 * 1000)
        }
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]
        if let date = standard.date(from: trimmed) {
            return normalize(date.timeIntervalSince1970 * 1000)
        }
        return nil
    }

    static func shouldShowSeparator(
        timestampMs: Int64?,
        previousTimestampMs: Int64?,
        calendar: Calendar = .current
    ) -> Bool {
        guard let timestampMs, timestampMs > 0 else { return false }
        guard let previousTimestampMs, previousTimestampMs > 0 else { return true }
        let currentDate = Date(timeIntervalSince1970: Double(timestampMs) / 1000)
        let previousDate = Date(timeIntervalSince1970: Double(previousTimestampMs) / 1000)
        if !calendar.isDate(currentDate, inSameDayAs: previousDate) {
            return true
        }
        return timestampMs - previousTimestampMs >= separatorGapMs
    }

    static func separatorLabel(
        at index: Int,
        now: Date = Date(),
        locale: Locale = .current,
        calendar: Calendar = .current,
        timestamp: (Int) -> Int64?
    ) -> String? {
        guard let current = timestamp(index), current > 0 else { return nil }
        var previous: Int64?
        for previousIndex in stride(from: index - 1, through: 0, by: -1) {
            if let value = timestamp(previousIndex), value > 0 {
                previous = value
                break
            }
        }
        guard shouldShowSeparator(timestampMs: current, previousTimestampMs: previous, calendar: calendar) else {
            return nil
        }
        return formatSeparator(current, now: now, locale: locale, calendar: calendar)
    }

    static func formatSeparator(
        _ timestampMs: Int64,
        now: Date = Date(),
        locale: Locale = .current,
        calendar: Calendar = .current
    ) -> String {
        let date = Date(timeIntervalSince1970: Double(timestampMs) / 1000)
        let isZh = isChinese(locale)
        let day: String
        if calendar.isDate(date, inSameDayAs: now) {
            day = isZh ? "今天" : "Today"
        } else if let yesterday = calendar.date(byAdding: .day, value: -1, to: now),
                  calendar.isDate(date, inSameDayAs: yesterday)
        {
            day = isZh ? "昨天" : "Yesterday"
        } else {
            let dateFormatter = DateFormatter()
            dateFormatter.locale = locale
            dateFormatter.timeZone = calendar.timeZone
            let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
            dateFormatter.setLocalizedDateFormatFromTemplate(sameYear ? "MMMd" : "yMMMd")
            day = dateFormatter.string(from: date)
        }

        let timeFormatter = DateFormatter()
        timeFormatter.locale = locale
        timeFormatter.timeZone = calendar.timeZone
        timeFormatter.dateStyle = .none
        timeFormatter.timeStyle = .short
        let time = timeFormatter.string(from: date)
        return "\(day) \(time)"
    }

    private static func isChinese(_ locale: Locale) -> Bool {
        locale.language.languageCode?.identifier.lowercased() == "zh"
            || locale.identifier.lowercased().hasPrefix("zh")
    }
}

struct ChatTimeSeparatorView: View {
    @Environment(\.mobileTheme) private var mobileTheme
    let label: String
    let messageID: String
    var topPadding: CGFloat = 0

    var body: some View {
        Text(verbatim: label)
            .mobileTextStyle(.caption)
            .monospacedDigit()
            .foregroundStyle(mobileTheme.tertiary)
            .lineLimit(1)
            .padding(.horizontal, 8)
            .padding(.top, topPadding)
            .padding(.bottom, 12)
            .frame(maxWidth: .infinity, alignment: .center)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("chat-time-separator-\(messageID)")
    }
}
