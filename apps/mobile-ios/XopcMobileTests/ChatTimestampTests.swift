import Foundation
import Testing
@testable import XopcMobile

struct ChatTimestampTests {
    private func utcCalendar() -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        return calendar
    }

    private func epochMs(_ year: Int, _ month: Int, _ day: Int, _ hour: Int, _ minute: Int, _ second: Int = 0) -> Int64 {
        let components = DateComponents(year: year, month: month, day: day, hour: hour, minute: minute, second: second)
        let date = utcCalendar().date(from: components)!
        return Int64((date.timeIntervalSince1970 * 1000).rounded())
    }

    @Test func separatorThresholdMatches30MinuteAndDayBoundaryRules() {
        let calendar = utcCalendar()
        let morning = epochMs(2026, 9, 22, 9, 0, 0)
        #expect(ChatTimestamp.shouldShowSeparator(timestampMs: nil, previousTimestampMs: nil, calendar: calendar) == false)
        #expect(ChatTimestamp.shouldShowSeparator(timestampMs: 0, previousTimestampMs: nil, calendar: calendar) == false)
        #expect(ChatTimestamp.shouldShowSeparator(timestampMs: morning, previousTimestampMs: nil, calendar: calendar) == true)
        #expect(ChatTimestamp.shouldShowSeparator(timestampMs: morning + 29 * 60 * 1000 + 59 * 1000, previousTimestampMs: morning, calendar: calendar) == false)
        #expect(ChatTimestamp.shouldShowSeparator(timestampMs: morning + 30 * 60 * 1000, previousTimestampMs: morning, calendar: calendar) == true)

        // Midnight crossing after only 2 minutes still shows a separator.
        let lateNight = epochMs(2026, 9, 22, 23, 59, 0)
        let nextDay = epochMs(2026, 9, 23, 0, 1, 0)
        #expect(ChatTimestamp.shouldShowSeparator(timestampMs: nextDay, previousTimestampMs: lateNight, calendar: calendar) == true)

        // Out-of-order earlier timestamp on same day does not trigger a spurious separator.
        #expect(ChatTimestamp.shouldShowSeparator(timestampMs: morning - 5 * 60 * 1000, previousTimestampMs: morning, calendar: calendar) == false)
    }

    @Test func separatorLabelsSkipMissingTimestampsWithoutResettingAnchor() {
        let calendar = utcCalendar()
        let first = epochMs(2026, 9, 22, 9, 0, 0)
        let now = Date(timeIntervalSince1970: Double(first + 10 * 60 * 1000) / 1000)
        let timestamps: [Int64?] = [nil, first, nil, first + 10 * 60 * 1000, first + 45 * 60 * 1000]
        let labels = timestamps.indices.map { index in
            ChatTimestamp.separatorLabel(at: index, now: now, locale: Locale(identifier: "zh-Hans"), calendar: calendar) {
                timestamps[$0]
            }
        }
        #expect(labels[0] == nil)
        #expect(labels[1]?.contains("今天") == true)
        #expect(labels[2] == nil)
        #expect(labels[3] == nil)
        #expect(labels[4]?.contains("今天") == true)
    }

    @Test func longTimelineReadsOnlyNeighboringTimestamps() {
        var visited: [Int] = []
        let label = ChatTimestamp.separatorLabel(at: 9999, calendar: utcCalendar()) { index in
            visited.append(index)
            return 1_700_000_000_000 + Int64(index)
        }
        #expect(label == nil)
        #expect(visited == [9999, 9998])
    }

    @Test func formatsTodayYesterdaySameYearAndCrossYearAcrossLocales() {
        let calendar = utcCalendar()
        let now = Date(timeIntervalSince1970: Double(epochMs(2026, 11, 30, 14, 0, 0)) / 1000)
        let today = epochMs(2026, 11, 30, 9, 5, 0)
        let yesterday = epochMs(2026, 11, 29, 18, 20, 0)
        let sameYear = epochMs(2026, 8, 15, 8, 30, 0)
        let previousYear = epochMs(2025, 11, 28, 18, 20, 0)

        let zhLocale = Locale(identifier: "zh-Hans")
        let enLocale = Locale(identifier: "en_US")

        #expect(ChatTimestamp.formatSeparator(today, now: now, locale: zhLocale, calendar: calendar).hasPrefix("今天 "))
        #expect(ChatTimestamp.formatSeparator(yesterday, now: now, locale: zhLocale, calendar: calendar).hasPrefix("昨天 "))
        #expect(ChatTimestamp.formatSeparator(sameYear, now: now, locale: zhLocale, calendar: calendar).contains("2026") == false)
        #expect(ChatTimestamp.formatSeparator(previousYear, now: now, locale: zhLocale, calendar: calendar).contains("2025") == true)

        #expect(ChatTimestamp.formatSeparator(today, now: now, locale: enLocale, calendar: calendar).hasPrefix("Today "))
        #expect(ChatTimestamp.formatSeparator(yesterday, now: now, locale: enLocale, calendar: calendar).hasPrefix("Yesterday "))
        #expect(ChatTimestamp.formatSeparator(sameYear, now: now, locale: enLocale, calendar: calendar).contains("2026") == false)
        #expect(ChatTimestamp.formatSeparator(previousYear, now: now, locale: enLocale, calendar: calendar).contains("2025") == true)
    }

    @Test func wireMessageDecodesNumericIsoAndInvalidTimestampsGracefully() throws {
        let json = #"""
        [
            {"id":"m1","role":"user","content":"numeric","timestamp":1784064000000},
            {"id":"m2","role":"assistant","content":"iso","timestamp":"2026-07-14T21:20:01.000Z"},
            {"id":"m3","role":"user","content":"seconds","timestamp":1784064002},
            {"id":"m4","role":"assistant","content":"zero","timestamp":0},
            {"id":"m5","role":"user","content":"invalid","timestamp":"not-a-date"},
            {"id":"m6","role":"assistant","content":"missing"}
        ]
        """#
        let wire = try JSONDecoder().decode([WireMessage].self, from: Data(json.utf8))
        let rows = AssistantState.timeline(from: wire)

        #expect(rows.count == 6)
        #expect(rows[0].timestampMs == 1_784_064_000_000)
        #expect(rows[1].timestampMs == 1_784_064_001_000)
        #expect(rows[2].timestampMs == 1_784_064_002_000)
        #expect(rows[3].timestampMs == nil)
        #expect(rows[4].timestampMs == nil)
        #expect(rows[5].timestampMs == nil)
    }
}
