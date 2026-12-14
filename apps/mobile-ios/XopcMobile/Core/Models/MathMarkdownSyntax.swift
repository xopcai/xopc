import Foundation

enum MathMarkdownSyntax {
    static func candidateCount(_ source: String) -> Int {
        let pattern = #"\\[\(\[]|\$\$|\$(?=[^\s$])|(?:`{3,}|~{3,})math\b"#
        return (try? NSRegularExpression(pattern: pattern))?.numberOfMatches(in: source, range: NSRange(source.startIndex..., in: source)) ?? 0
    }

    static func candidateCount(_ block: MarkdownBlock) -> Int {
        switch block {
        case let .paragraph(text), let .heading(_, text), let .bullet(_, text), let .numbered(_, _, text), let .quote(text), let .math(text):
            candidateCount(text)
        case let .table(rows, _): rows.reduce(0) { sum, row in sum + row.cells.reduce(0) { $0 + candidateCount($1.text) } }
        default: 0
        }
    }

    private static let inlineDollarRegex = try? NSRegularExpression(
        pattern: #"(?<!\\)\$(?!\s)(?:\\\$|[^$\n])+?(?<!\s)(?<!\\)\$(?!\d)"#
    )

    static func mayContainMath(_ source: String) -> Bool {
        if source.contains("\\(") || source.contains("\\[") || source.contains("$$") {
            return true
        }
        guard source.contains("$"), let regex = inlineDollarRegex else { return false }
        let nsSource = source as NSString
        let matches = regex.matches(in: source, range: NSRange(location: 0, length: nsSource.length))
        for match in matches {
            let fullRange = match.range
            guard fullRange.length >= 3 else { continue }
            let innerRange = NSRange(location: fullRange.location + 1, length: fullRange.length - 2)
            let inner = nsSource.substring(with: innerRange)
            if isLikelyInlineMath(inner, preceding: fullRange.location > 0 ? nsSource.character(at: fullRange.location - 1) : nil) {
                return true
            }
        }
        return false
    }

    private static func isLikelyInlineMath(_ inner: String, preceding: unichar?) -> Bool {
        // Avoid spawning WKWebView for currency pairs like "$100 to $200" or shell variables like "$HOME and $PATH".
        if let preceding, (0x30 ... 0x39).contains(preceding) {
            return false
        }
        let trimmed = inner.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return false }
        let hasCJK = trimmed.unicodeScalars.contains { scalar in
            (0x4E00 ... 0x9FFF).contains(scalar.value)
                || (0x3400 ... 0x4DBF).contains(scalar.value)
                || (0x3000 ... 0x303F).contains(scalar.value)
                || (0xFF00 ... 0xFFEF).contains(scalar.value)
        }
        if hasCJK {
            return trimmed.contains("\\") || trimmed.contains("^") || trimmed.contains("_")
        }
        // Reject prose spans such as "$100 and $200" (starts with digits followed by spaces and words).
        if trimmed.range(of: #"^\d[\d,._]*\s+[A-Za-z]"#, options: .regularExpression) != nil {
            return false
        }
        // Reject uppercase identifier spans like "$HOME and $PATH".
        if trimmed.range(of: #"^[A-Z_][A-Z0-9_]*\s+"#, options: .regularExpression) != nil,
           !trimmed.contains("\\"), !trimmed.contains("="), !trimmed.contains("^"), !trimmed.contains("_")
        {
            return false
        }
        return true
    }

    static func fenceBlock(_ lines: [String], at start: Int) -> (source: String, next: Int)? {
        let first = lines[start].trimmingCharacters(in: .whitespaces)
        let marker = String(first.prefix(while: { $0 == "`" || $0 == "~" }))
        guard marker.count >= 3, Set(marker).count == 1,
              lines[start].prefix(while: { $0 == " " }).count < 4,
              first.dropFirst(marker.count).trimmingCharacters(in: .whitespaces) == "math" else { return nil }
        var source = lines[start]
        var next = start + 1
        while next < lines.count {
            let line = lines[next]
            source += "\n" + line; next += 1
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.count >= marker.count, trimmed.allSatisfy({ $0 == marker.first }),
               line.prefix(while: { $0 == " " }).count < 4
            {
                break
            }
        }
        return (source, next)
    }

    static func displayBlock(_ lines: [String], at start: Int) -> (source: String, next: Int)? {
        let pattern = #"^( {0,3}(?:> ?)*(?:(?:[-+*]|\d+[.)]) +)?)(\\\[|\$\$)"#
        guard let opening = lines[start].range(of: pattern, options: .regularExpression) else { return nil }
        let width = lines[start].distance(from: lines[start].startIndex, to: opening.upperBound) - 2
        let prefix = String(lines[start].prefix(width))
        let listed = prefix.range(of: #"(?:[-+*]|\d+[.)]) +$"#, options: .regularExpression) != nil
        let line = String(lines[start].dropFirst(width))
        let closer = line.hasPrefix("\\[") ? "\\]" : "$$"
        if closingOffset(line, closer: closer) != nil, !closed(line, closer: closer) {
            return nil
        }
        var source = lines[start]
        var logical = line
        var next = start + 1
        while !closed(logical, closer: closer), next < lines.count {
            let continuation = lines[next]
            if prefix.contains(">"), continuation.range(of: #"^ {0,3}>"#, options: .regularExpression) == nil {
                break
            }
            if !prefix.contains(">"), listed,
               !continuation.trimmingCharacters(in: .whitespaces).isEmpty,
               continuation.prefix(while: { $0 == " " }).count < width
            {
                break
            }
            source += "\n" + lines[next]
            logical += "\n" + continuation.replacingOccurrences(of: #"^ {0,3}(?:> ?)*"#, with: "", options: .regularExpression)
                .trimmingCharacters(in: .whitespaces)
            next += 1
        }
        return (source, next)
    }

    static func closed(_ source: String, closer: String) -> Bool {
        let chars = Array(source)
        guard let offset = closingOffset(source, closer: closer) else { return false }
        return String(chars.dropFirst(offset + 2)).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private static func closingOffset(_ source: String, closer: String) -> Int? {
        let chars = Array(source)
        var comment = false
        var slashes = 0
        for index in 2 ..< max(2, chars.count) {
            let char = chars[index]
            if char == "\n" {
                comment = false
            }
            if char == "%", slashes % 2 == 0 {
                comment = true
            }
            if !comment, slashes % 2 == 0, index + 1 < chars.count,
               chars[index] == closer.first, chars[index + 1] == closer.last
            {
                return index
            }
            slashes = char == "\\" ? slashes + 1 : 0
        }
        return nil
    }
}
