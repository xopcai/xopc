import Foundation

extension NoteMarkdownCodec {
    static func escapeTableCell(_ value: String) -> String {
        let singleLine = value
            .replacingOccurrences(of: "\r\n", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespaces)
        let chars = Array(singleLine)
        var out = ""
        var backticks = 0
        var index = 0
        while index < chars.count {
            let character = chars[index]
            if character == "`" {
                var end = index
                while end < chars.count, chars[end] == "`" {
                    end += 1
                }
                let count = end - index
                if backticks == 0 {
                    backticks = count
                } else if backticks == count {
                    backticks = 0
                }
                out.append(String(repeating: "`", count: count))
                index = end
                continue
            }
            if character == "|", backticks == 0 {
                out.append("\\|")
            } else {
                out.append(character)
            }
            index += 1
        }
        return out
    }

    static func splitTableLine(_ line: String) -> [String] {
        var source = line.trimmingCharacters(in: .whitespaces)
        if source.hasPrefix("|") {
            source.removeFirst()
        }
        if source.hasSuffix("|"), !source.hasSuffix(#"\|"#) {
            source.removeLast()
        }
        var cells: [String] = []
        var cell = ""
        var backticks = 0
        let chars = Array(source)
        var index = 0
        while index < chars.count {
            let character = chars[index]
            if character == "\\", index + 1 < chars.count, chars[index + 1] == "|" {
                cell.append("|")
                index += 2
                continue
            }
            if character == "`" {
                var end = index
                while end < chars.count, chars[end] == "`" {
                    end += 1
                }
                let count = end - index
                if backticks == 0 {
                    backticks = count
                } else if backticks == count {
                    backticks = 0
                }
                cell.append(String(repeating: "`", count: count))
                index = end
                continue
            }
            if character == "|", backticks == 0 {
                cells.append(cell.trimmingCharacters(in: .whitespaces))
                cell = ""
            } else {
                cell.append(character)
            }
            index += 1
        }
        cells.append(cell.trimmingCharacters(in: .whitespaces))
        return cells
    }

    static func isTableSeparator(_ cells: [String], expectedCount: Int) -> Bool {
        guard !cells.isEmpty, cells.count == expectedCount else { return false }
        return cells.allSatisfy { $0.range(of: #"^:?-{3,}:?$"#, options: .regularExpression) != nil }
    }

    static func parseTableAlignments(_ cells: [String]) -> [NoteTableAlignment] {
        cells.map { cell in
            let left = cell.hasPrefix(":")
            let right = cell.hasSuffix(":")
            if left, right {
                return .center
            }
            if right {
                return .right
            }
            return .left
        }
    }

    static func matchCodeFenceOpen(_ line: String) -> (marker: String, language: String)? {
        let leadingSpaces = line.prefix { $0 == " " }.count
        guard leadingSpaces <= 3 else { return nil }
        let rest = line.dropFirst(leadingSpaces)
        guard let first = rest.first, first == "`" || first == "~" else { return nil }
        let marker = String(rest.prefix { $0 == first })
        guard marker.count >= 3 else { return nil }
        let tail = String(rest.dropFirst(marker.count)).trimmingCharacters(in: .whitespaces)
        let language = tail.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
        return (marker, language)
    }

    static func isMatchingCodeFenceClose(_ line: String, fence: String) -> Bool {
        let leadingSpaces = line.prefix { $0 == " " }.count
        guard leadingSpaces <= 3 else { return false }
        let rest = line.dropFirst(leadingSpaces)
        guard let fenceChar = fence.first, rest.first == fenceChar else { return false }
        let marker = rest.prefix { $0 == fenceChar }
        guard marker.count >= fence.count else { return false }
        return rest.dropFirst(marker.count).trimmingCharacters(in: .whitespaces).isEmpty
    }

    static func isHorizontalDivider(_ line: String) -> Bool {
        line.range(of: #"^\s{0,3}(---+|\*\*\*+|___+)\s*$"#, options: .regularExpression) != nil
    }

    static func matchHeading(_ line: String) -> (level: Int, text: String)? {
        let marks = line.prefix { $0 == "#" }.count
        guard (1 ... 6).contains(marks), line.dropFirst(marks).hasPrefix(" ") else { return nil }
        return (marks, String(line.dropFirst(marks + 1)))
    }

    static func matchTodo(_ line: String) -> ChecklistMatch? {
        let indent = line.prefix { $0 == " " }.count
        let rest = line.dropFirst(indent)
        guard let first = rest.first, "-+*".contains(first) else { return nil }
        let afterMarker = rest.dropFirst()
        let spacesAfter = afterMarker.prefix { $0 == " " }.count
        guard spacesAfter >= 1 else { return nil }
        let box = afterMarker.dropFirst(spacesAfter)
        guard box.count >= 3,
              box[box.startIndex] == "[",
              box[box.index(box.startIndex, offsetBy: 2)] == "]"
        else { return nil }
        let stateChar = box[box.index(after: box.startIndex)]
        guard stateChar == " " || stateChar == "x" || stateChar == "X" else { return nil }
        let afterBox = box.dropFirst(3)
        let text = afterBox.hasPrefix(" ") ? String(afterBox.dropFirst()) : String(afterBox)
        return ChecklistMatch(level: min(3, indent / 2), checked: stateChar == "x" || stateChar == "X", text: text)
    }

    static func matchBullet(_ line: String) -> (level: Int, text: String)? {
        let indent = line.prefix { $0 == " " }.count
        let rest = line.dropFirst(indent)
        guard let first = rest.first, "-+*".contains(first) else { return nil }
        let afterMarker = rest.dropFirst()
        let spacesAfter = afterMarker.prefix { $0 == " " }.count
        guard spacesAfter >= 1 else { return nil }
        return (min(3, indent / 2), String(afterMarker.dropFirst(spacesAfter)))
    }

    static func matchNumbered(_ line: String) -> OrderedListMatch? {
        let indent = line.prefix { $0 == " " }.count
        let rest = line.dropFirst(indent)
        let digits = rest.prefix { $0.isNumber }
        guard !digits.isEmpty, digits.count < 6, let order = Int(digits) else { return nil }
        let afterDigits = rest.dropFirst(digits.count)
        guard afterDigits.hasPrefix(". ") || afterDigits.hasPrefix(") ") else { return nil }
        return OrderedListMatch(level: min(3, indent / 2), order: max(1, order), text: String(afterDigits.dropFirst(2)))
    }

    static func matchCalloutHeader(_ line: String) -> (kind: NoteCalloutKind, trailing: String)? {
        guard let stripped = stripQuotePrefix(line) else { return nil }
        let trimmed = stripped.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("[!"), let close = trimmed.firstIndex(of: "]"),
              let start = trimmed.index(trimmed.startIndex, offsetBy: 2, limitedBy: close)
        else { return nil }
        let rawKind = String(trimmed[start ..< close]).uppercased()
        guard let kind = NoteCalloutKind(rawValue: rawKind) else { return nil }
        let trailing = String(trimmed[trimmed.index(after: close)...]).trimmingCharacters(in: .whitespaces)
        return (kind, trailing)
    }

    static func stripQuotePrefix(_ line: String) -> String? {
        let trimmedLeading = line.drop { $0 == " " || $0 == "\t" }
        guard trimmedLeading.hasPrefix(">") else { return nil }
        let afterAngle = trimmedLeading.dropFirst()
        return afterAngle.hasPrefix(" ") ? String(afterAngle.dropFirst()) : String(afterAngle)
    }

    static func matchStandaloneImage(_ trimmed: String) -> ImageMatch? {
        guard trimmed.hasPrefix("!["), trimmed.hasSuffix(")") else { return nil }
        // Find matching unescaped ](
        let chars = Array(trimmed)
        var splitIndex: Int?
        var index = 2
        while index + 1 < chars.count {
            if chars[index] == "\\" {
                index += 2
                continue
            }
            if chars[index] == "]", chars[index + 1] == "(" {
                splitIndex = index
                break
            }
            index += 1
        }
        guard let split = splitIndex else { return nil }
        let rawAlt = unescapeBracketText(String(chars[2 ..< split]))
        let href = String(chars[(split + 2) ..< (chars.count - 1)])
        guard !href.isEmpty, !href.contains(where: { $0.isWhitespace || $0 == ")" }) else { return nil }
        if rawAlt.hasSuffix("|thumb") {
            return ImageMatch(alt: String(rawAlt.dropLast(6)), href: href, compact: true)
        }
        return ImageMatch(alt: rawAlt, href: href, compact: false)
    }

    static func matchStandaloneAttachment(_ trimmed: String) -> (label: String, href: String)? {
        guard trimmed.hasPrefix("["), trimmed.hasSuffix(")") else { return nil }
        let chars = Array(trimmed)
        var splitIndex: Int?
        var index = 1
        while index + 1 < chars.count {
            if chars[index] == "\\" {
                index += 2
                continue
            }
            if chars[index] == "]", chars[index + 1] == "(" {
                splitIndex = index
                break
            }
            index += 1
        }
        guard let split = splitIndex else { return nil }
        let label = unescapeBracketText(String(chars[1 ..< split]))
        let href = String(chars[(split + 2) ..< (chars.count - 1)])
        guard href.hasPrefix(attachmentURIPrefix),
              !href.contains(where: { $0.isWhitespace || $0 == ")" })
        else { return nil }
        return (label, href)
    }

    static func matchTaskToggleLine(_ line: String) -> (prefix: String, suffix: String)? {
        guard let regex = try? NSRegularExpression(pattern: #"^(\s*(?:[-+*]|\d+[.)])\s+\[)([ xX])(\]\s*.*)$"#),
              let match = regex.firstMatch(in: line, range: NSRange(line.startIndex ..< line.endIndex, in: line)),
              let pRange = Range(match.range(at: 1), in: line),
              let sRange = Range(match.range(at: 3), in: line)
        else { return nil }
        return (String(line[pRange]), String(line[sRange]))
    }
}

struct ChecklistMatch {
    let level: Int
    let checked: Bool
    let text: String
}

struct OrderedListMatch {
    let level: Int
    let order: Int
    let text: String
}

struct ImageMatch {
    let alt: String
    let href: String
    let compact: Bool
}
