import Foundation

extension ChatHeaderPresentation {
    static func shortModelName(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let trimmedInput = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedInput.isEmpty else { return nil }

        let postSlash = trimmedInput.split(separator: "/").last.map(String.init)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? trimmedInput
        guard !postSlash.isEmpty else { return nil }

        var candidate = stripVendorLabel(postSlash)

        // Strip OpenRouter-style trailing tag (e.g. ":free", ":beta", ":thinking").
        if let strippedTag = stripPattern(candidate, pattern: #":[A-Za-z0-9_-]+$"#), !strippedTag.isEmpty {
            candidate = strippedTag
        }

        // Strip parenthetical and bracketed qualifiers (e.g. "(20250514)", "(Preview)", "(Thinking)").
        candidate = candidate.replacingOccurrences(of: #"\s*\([^)]*\)"#, with: "", options: .regularExpression)
        candidate = candidate.replacingOccurrences(of: #"\s*\[[^\]]*\]"#, with: "", options: .regularExpression)
        candidate = collapseSpaces(candidate)

        // Repeatedly strip trailing date stamps and release qualifiers.
        let trailingPatterns = [
            #"[\s_-]+20\d{2}(?:[-_.]?\d{2}){1,2}$"#,
            #"[\s_-]+(?:0[1-9]|1[0-2])[-_](?:0[1-9]|[12]\d|3[01])$"#,
            #"[\s_-]+(?:preview|latest|exp|experimental|beta|alpha|stable)$"#
        ]
        var changed = true
        while changed {
            changed = false
            for pattern in trailingPatterns {
                if let next = stripPattern(candidate, pattern: pattern), next != candidate, !next.isEmpty {
                    candidate = next
                    changed = true
                }
            }
        }

        // Strip redundant vendor prefix before a distinctive model family name.
        candidate = replaceFirstGroup(
            candidate,
            pattern: #"^(?:anthropic|openai|google|meta|xai|alibaba|moonshotai|moonshot|zhipu|bytedance)[\s-]+([A-Za-z].+)$"#
        ) ?? candidate

        // Simplify Claude family names: "Claude 3.7 Sonnet" -> "Sonnet 3.7", "Claude Sonnet 4.6" -> "Sonnet 4.6".
        if let reordered = reorderClaudeVersionFamily(candidate) {
            candidate = reordered
        } else if let strippedClaude = replaceFirstGroup(candidate, pattern: #"^claude[\s-]+([A-Za-z].+)$"#) {
            candidate = strippedClaude
        }

        candidate = collapseSpaces(candidate)
        return candidate.isEmpty ? postSlash : candidate
    }

    private static func stripVendorLabel(_ text: String) -> String {
        guard let colonIndex = text.firstIndex(of: ":") else { return text }
        let prefix = text[..<colonIndex].trimmingCharacters(in: .whitespacesAndNewlines)
        let remainder = text[text.index(after: colonIndex)...]
        let trimmedRemainder = remainder.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !prefix.isEmpty,
              prefix.count <= 24,
              prefix.rangeOfCharacter(from: .decimalDigits) == nil,
              remainder.first == " ",
              !trimmedRemainder.isEmpty
        else { return text }
        return trimmedRemainder
    }

    private static func collapseSpaces(_ text: String) -> String {
        text.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func stripPattern(_ text: String, pattern: String) -> String? {
        let stripped = text.replacingOccurrences(
            of: pattern,
            with: "",
            options: [.regularExpression, .caseInsensitive]
        )
        return collapseSpaces(stripped)
    }

    private static func replaceFirstGroup(_ text: String, pattern: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let range = NSRange(text.startIndex..., in: text)
        guard let match = regex.firstMatch(in: text, options: [], range: range),
              match.numberOfRanges > 1,
              let groupRange = Range(match.range(at: 1), in: text)
        else {
            return nil
        }
        let result = String(text[groupRange]).trimmingCharacters(in: .whitespacesAndNewlines)
        return result.isEmpty ? nil : result
    }

    private static func reorderClaudeVersionFamily(_ text: String) -> String? {
        let pattern = #"^claude([\s-]+)(\d+(?:[.-]\d+)?)[\s-]+(opus|sonnet|haiku)(.*)$"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let range = NSRange(text.startIndex..., in: text)
        guard let match = regex.firstMatch(in: text, options: [], range: range),
              match.numberOfRanges > 4,
              let sepRange = Range(match.range(at: 1), in: text),
              let versionRange = Range(match.range(at: 2), in: text),
              let familyRange = Range(match.range(at: 3), in: text),
              let tailRange = Range(match.range(at: 4), in: text)
        else {
            return nil
        }
        let sep = text[sepRange].contains("-") && !text.contains(" ") ? "-" : " "
        let version = text[versionRange]
        let family = text[familyRange]
        let tail = text[tailRange]
        return "\(family)\(sep)\(version)\(tail)"
    }
}
