import Foundation

/// Pure presentation, metadata, and voice-timestamp anchor helpers for Notes.
enum NotePresentation: Sendable {
    static let recordingClipURLScheme = "xopc-note-clip"
    static let headerSearchCharacterThreshold = 240

    private static let timestampRefPattern: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"\[(?:录音|Clip)\s*(\d+)\s*[·•]\s*(\d{1,3}:\d{2}(?::\d{2})?)\]"#,
        options: [.caseInsensitive]
    )

    // MARK: - Relative Human Timestamp (No Seconds)

    static func relativeTimestamp(
        from milliseconds: Int64,
        now: Date = .now,
        locale: Locale = AppLocalization.selectedLocale,
        calendar: Calendar = .current
    ) -> String {
        relativeTimestamp(from: milliseconds.millisecondsDate, now: now, locale: locale, calendar: calendar)
    }

    static func relativeTimestamp(
        from date: Date,
        now: Date = .now,
        locale: Locale = AppLocalization.selectedLocale,
        calendar: Calendar = .current
    ) -> String {
        let isZh = isChineseLocale(locale)
        let timeString = formatHourMinute(date, calendar: calendar)

        if calendar.isDate(date, inSameDayAs: now) {
            return isZh ? "今天 \(timeString)" : "Today \(timeString)"
        }
        let todayStart = calendar.startOfDay(for: now)
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: todayStart),
           calendar.isDate(date, inSameDayAs: yesterday)
        {
            return isZh ? "昨天 \(timeString)" : "Yesterday \(timeString)"
        }

        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        if isZh {
            let year = calendar.component(.year, from: date)
            let month = calendar.component(.month, from: date)
            let day = calendar.component(.day, from: date)
            return sameYear ? "\(month)月\(day)日 \(timeString)" : "\(year)年\(month)月\(day)日 \(timeString)"
        }

        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = sameYear ? "MMM d, HH:mm" : "MMM d, yyyy HH:mm"
        return formatter.string(from: date)
    }

    static func detailedMetadataText(
        createdAt milliseconds: Int64,
        markdown: String,
        now: Date = .now,
        locale: Locale = AppLocalization.selectedLocale,
        calendar: Calendar = .current
    ) -> String {
        let createdLabel = relativeTimestamp(from: milliseconds, now: now, locale: locale, calendar: calendar)
        let count = characterCount(markdown: markdown)
        if isChineseLocale(locale) {
            return "创建于 \(createdLabel) · \(count) 字"
        }
        return "Created \(createdLabel) · \(count) chars"
    }

    // MARK: - Content Metrics & Header Decluttering

    static func characterCount(markdown: String) -> Int {
        let trimmed = markdown.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return 0 }
        let blocks = NoteMarkdownCodec.parseNoteDocument(trimmed)
        var total = 0
        for block in blocks {
            switch block.kind {
            case .table:
                let headerText = block.headers.map(NoteMarkdownCodec.stripInlineMarkdown).joined()
                let cellText = block.rows.flatMap(\.self).map(NoteMarkdownCodec.stripInlineMarkdown).joined()
                total += countVisibleCharacters(headerText) + countVisibleCharacters(cellText)
            case .code:
                total += countVisibleCharacters(block.text)
            case .divider, .image, .attachment:
                break
            default:
                total += countVisibleCharacters(NoteMarkdownCodec.stripInlineMarkdown(block.text))
            }
        }
        return total
    }

    static func shouldShowHeaderSearch(markdown: String) -> Bool {
        let trimmed = markdown.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.count >= headerSearchCharacterThreshold {
            return true
        }
        let blocks = NoteMarkdownCodec.parseNoteDocument(trimmed)
        return blocks.contains { $0.kind == .heading }
    }

    // MARK: - Private Helpers

    static func isChineseLocale(_ locale: Locale) -> Bool {
        locale.identifier.lowercased().hasPrefix("zh")
            || locale.language.languageCode?.identifier.lowercased() == "zh"
    }

    private static func formatHourMinute(_ date: Date, calendar: Calendar) -> String {
        let hour = calendar.component(.hour, from: date)
        let minute = calendar.component(.minute, from: date)
        return String(format: "%02d:%02d", hour, minute)
    }

    private static func countVisibleCharacters(_ text: String) -> Int {
        text.reduce(0) { count, character in
            character.isWhitespace || character.isNewline ? count : count + 1
        }
    }
}

// MARK: - Voice Recording Timestamp Anchors

extension NotePresentation {
    struct RecordingTimestampRef: Equatable, Sendable {
        let clipIndex: Int
        let seconds: TimeInterval
        let token: String
    }

    static func formatRecordingTimestampRef(clipIndex: Int, elapsedMs: Int64, isChinese: Bool) -> String {
        let safeClip = max(1, clipIndex)
        let totalSeconds = max(0, Int(elapsedMs / 1000))
        let hours = totalSeconds / 3600
        let minutes = (totalSeconds % 3600) / 60
        let seconds = totalSeconds % 60
        let clock = hours > 0
            ? String(format: "%02d:%02d:%02d", hours, minutes, seconds)
            : String(format: "%02d:%02d", minutes, seconds)
        return isChinese ? "[录音\(safeClip) · \(clock)]" : "[Clip \(safeClip) · \(clock)]"
    }

    static func parseRecordingTimestampRef(_ text: String) -> (clipIndex: Int, seconds: TimeInterval)? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let regex = timestampRefPattern,
              let match = regex.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex ..< trimmed.endIndex, in: trimmed)),
              match.range.location == 0,
              match.range.length == (trimmed as NSString).length,
              let parsed = parseMatch(match, in: trimmed)
        else { return nil }
        return (parsed.clipIndex, parsed.seconds)
    }

    static func extractRecordingTimestampRefs(in text: String) -> [RecordingTimestampRef] {
        guard let regex = timestampRefPattern else { return [] }
        let protected = protectedTimestampRanges(in: text)
        let fullRange = NSRange(location: 0, length: (text as NSString).length)
        return regex.matches(in: text, range: fullRange).compactMap { match in
            guard !isRangeProtected(match.range, by: protected) else { return nil }
            return parseMatch(match, in: text)
        }
    }

    static func containsRecordingTimestampRef(_ text: String) -> Bool {
        !extractRecordingTimestampRefs(in: text).isEmpty
    }

    static func recordingClipURL(clipIndex: Int, seconds: TimeInterval) -> URL? {
        let safeClip = max(1, clipIndex)
        let safeSeconds = max(0, Int(seconds.rounded()))
        return URL(string: "\(recordingClipURLScheme)://\(safeClip)/\(safeSeconds)")
    }

    static func parseRecordingClipURL(_ url: URL) -> (clipIndex: Int, seconds: TimeInterval)? {
        guard url.scheme?.lowercased() == recordingClipURLScheme, let host = url.host(), let clipIndex = Int(host), clipIndex >= 1 else { return nil }
        let pathComponent = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let seconds = Double(pathComponent), seconds >= 0 else { return nil }
        return (clipIndex, seconds)
    }

    /// Rewrites plain `[录音N · MM:SS]` / `[Clip N · MM:SS]` tokens into markdown links
    /// pointing to `xopc-note-clip://N/seconds` while leaving fenced code blocks,
    /// inline code spans, and existing markdown links untouched.
    static func linkifyRecordingTimestampRefs(in text: String) -> String {
        guard let regex = timestampRefPattern else { return text }
        let nsText = text as NSString
        let matches = regex.matches(in: text, range: NSRange(location: 0, length: nsText.length))
        guard !matches.isEmpty else { return text }

        let protected = protectedTimestampRanges(in: text)
        var output = ""
        var cursor = 0
        for match in matches {
            guard !isRangeProtected(match.range, by: protected) else { continue }
            let matchEnd = NSMaxRange(match.range)
            guard let parsed = parseMatch(match, in: text),
                  let url = recordingClipURL(clipIndex: parsed.clipIndex, seconds: parsed.seconds)
            else { continue }

            if match.range.location > cursor {
                output += nsText.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
            }
            let escapedLabel = NoteMarkdownCodec.escapeBracketText(parsed.token)
            output += "[\(escapedLabel)](\(url.absoluteString))"
            cursor = matchEnd
        }
        if cursor == 0 {
            return text
        }
        if cursor < nsText.length {
            output += nsText.substring(from: cursor)
        }
        return output
    }
}

private extension NotePresentation {
    static func isRangeProtected(_ range: NSRange, by protected: [Range<Int>]) -> Bool {
        let lower = range.location
        let upper = NSMaxRange(range)
        return protected.contains { $0.lowerBound < upper && lower < $0.upperBound }
    }

    static func protectedTimestampRanges(in text: String) -> [Range<Int>] {
        var ranges: [Range<Int>] = []
        let units = Array(text.utf16)
        let fenced = fencedCodeRanges(in: text)
        ranges.append(contentsOf: fenced)

        var idx = 0
        while idx < units.count {
            if let fence = fenced.first(where: { $0.contains(idx) }) {
                idx = fence.upperBound
                continue
            }
            let unit = units[idx]
            if unit == 0x5C { // '\'
                idx += 2
                continue
            }
            if unit == 0x60, let spanEnd = matchInlineCodeSpanEnd(in: units, from: idx) {
                ranges.append(idx ..< spanEnd)
                idx = spanEnd
                continue
            }
            if unit == 0x5B, let linkEnd = matchMarkdownLinkEnd(in: units, from: idx) {
                ranges.append(idx ..< linkEnd)
                idx = linkEnd
                continue
            }
            idx += 1
        }
        return ranges
    }

    static func fencedCodeRanges(in text: String) -> [Range<Int>] {
        var ranges: [Range<Int>] = []
        let nsText = text as NSString
        var lineStart = 0
        var activeFence: (marker: String, startOffset: Int)?

        while lineStart <= nsText.length {
            let remaining = NSRange(location: lineStart, length: nsText.length - lineStart)
            let newlineRange = nsText.range(of: "\n", range: remaining)
            let lineEnd = newlineRange.location == NSNotFound ? nsText.length : newlineRange.location
            let nextStart = newlineRange.location == NSNotFound ? nsText.length + 1 : NSMaxRange(newlineRange)
            let line = nsText.substring(with: NSRange(location: lineStart, length: lineEnd - lineStart))

            if let fence = activeFence {
                if NoteMarkdownCodec.isMatchingCodeFenceClose(line, fence: fence.marker) {
                    ranges.append(fence.startOffset ..< min(nextStart, nsText.length))
                    activeFence = nil
                }
            } else if let opened = NoteMarkdownCodec.matchCodeFenceOpen(line) {
                activeFence = (marker: opened.marker, startOffset: lineStart)
            }

            if newlineRange.location == NSNotFound {
                break
            }
            lineStart = nextStart
        }

        if let unclosed = activeFence {
            ranges.append(unclosed.startOffset ..< nsText.length)
        }
        return ranges
    }

    static func matchInlineCodeSpanEnd(in units: [UInt16], from start: Int) -> Int? {
        var tickCount = 0
        while start + tickCount < units.count, units[start + tickCount] == 0x60 {
            tickCount += 1
        }
        var cursor = start + tickCount
        while cursor < units.count {
            if units[cursor] == 0x0A || units[cursor] == 0x0D {
                return nil
            }
            if units[cursor] == 0x60 {
                var run = 0
                while cursor + run < units.count, units[cursor + run] == 0x60 {
                    run += 1
                }
                if run == tickCount {
                    return cursor + run
                }
                cursor += run
                continue
            }
            cursor += 1
        }
        return nil
    }

    static func matchMarkdownLinkEnd(in units: [UInt16], from start: Int) -> Int? {
        guard let bracketEnd = matchBalancedDelimiterEnd(in: units, from: start, open: 0x5B, close: 0x5D),
              bracketEnd < units.count,
              units[bracketEnd] == 0x28
        else { return nil }
        return matchBalancedDelimiterEnd(in: units, from: bracketEnd, open: 0x28, close: 0x29)
    }

    static func matchBalancedDelimiterEnd(in units: [UInt16], from start: Int, open: UInt16, close: UInt16) -> Int? {
        var depth = 0
        var cursor = start
        while cursor < units.count {
            let unit = units[cursor]
            if unit == 0x0A || unit == 0x0D {
                return nil
            }
            if unit == 0x5C {
                cursor += 2
                continue
            }
            if unit == open {
                depth += 1
            } else if unit == close {
                depth -= 1
                if depth == 0 {
                    return cursor + 1
                }
            }
            cursor += 1
        }
        return nil
    }

    static func parseMatch(_ match: NSTextCheckingResult, in source: String) -> RecordingTimestampRef? {
        guard let tokenRange = Range(match.range, in: source),
              let clipRange = Range(match.range(at: 1), in: source),
              let clockRange = Range(match.range(at: 2), in: source),
              let clipIndex = Int(source[clipRange]),
              clipIndex >= 1,
              let seconds = parseClockSeconds(String(source[clockRange]))
        else { return nil }
        return RecordingTimestampRef(clipIndex: clipIndex, seconds: seconds, token: String(source[tokenRange]))
    }

    static func parseClockSeconds(_ clock: String) -> TimeInterval? {
        let parts = clock.split(separator: ":").compactMap { Int($0) }
        switch parts.count {
        case 2:
            guard parts[0] >= 0, (0 ..< 60).contains(parts[1]) else { return nil }
            return TimeInterval(parts[0] * 60 + parts[1])
        case 3:
            guard parts[0] >= 0, (0 ..< 60).contains(parts[1]), (0 ..< 60).contains(parts[2]) else { return nil }
            return TimeInterval(parts[0] * 3600 + parts[1] * 60 + parts[2])
        default:
            return nil
        }
    }
}
