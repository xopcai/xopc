import Foundation
import SwiftUI

extension NoteMarkdownCodec {
    private static let inlinePattern: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"(`+)[^\n]*?\1(?!`)|==(?:\{(amber|mint|blue|purple|coral)\})?([^\n=]+?)==|\[(?:\\.|[^\]\\])*\]\((?:\\.|[^()\\]|\([^()]*\))*\)|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|_[^_\n]+_"#
    )

    private static let highlightStripPattern: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"==(?:\{(?:amber|mint|blue|purple|coral)\})?([^\n=]+?)=="#
    )

    // MARK: - Inline Runs

    static func parseInlineRuns(_ source: String) -> [NoteInlineRun] {
        guard !source.isEmpty else { return [] }
        guard let pattern = inlinePattern else {
            return [NoteInlineRun(text: source)]
        }
        let nsSource = source as NSString
        let matches = pattern.matches(in: source, range: NSRange(location: 0, length: nsSource.length))
        var runs: [NoteInlineRun] = []
        var cursor = 0

        for match in matches {
            if match.range.location > cursor {
                let plain = nsSource.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
                runs.append(NoteInlineRun(text: plain))
            }
            let token = nsSource.substring(with: match.range)
            if token.hasPrefix("`") {
                let ticks = String(token.prefix { $0 == "`" })
                let inner = token.hasSuffix(ticks) && token.count > ticks.count * 2
                    ? String(token.dropFirst(ticks.count).dropLast(ticks.count))
                    : token
                runs.append(NoteInlineRun(text: inner, code: true))
            } else if token.hasPrefix("==") {
                let toneRaw = match.range(at: 2).location != NSNotFound
                    ? nsSource.substring(with: match.range(at: 2))
                    : nil
                let inner = match.range(at: 3).location != NSNotFound
                    ? nsSource.substring(with: match.range(at: 3))
                    : ""
                runs.append(NoteInlineRun(text: inner, highlight: NoteHighlightTone.normalize(toneRaw)))
            } else if token.hasPrefix("[") {
                runs.append(parseInlineLink(token))
            } else if token.hasPrefix("**") || token.hasPrefix("__") {
                runs.append(NoteInlineRun(text: String(token.dropFirst(2).dropLast(2)), bold: true))
            } else if token.hasPrefix("~~") {
                runs.append(NoteInlineRun(text: String(token.dropFirst(2).dropLast(2)), strike: true))
            } else {
                runs.append(NoteInlineRun(text: String(token.dropFirst().dropLast()), italic: true))
            }
            cursor = NSMaxRange(match.range)
        }

        if cursor < nsSource.length {
            runs.append(NoteInlineRun(text: nsSource.substring(from: cursor)))
        }
        return runs
    }

    private static func parseInlineLink(_ token: String) -> NoteInlineRun {
        guard let split = token.range(of: "]("), token.hasSuffix(")") else { return NoteInlineRun(text: token) }
        let rawLabel = String(token[token.index(after: token.startIndex) ..< split.lowerBound])
        let rawHref = String(token[split.upperBound ..< token.index(before: token.endIndex)])
        let label = unescapeBracketText(rawLabel)
        let href = unescapeParenText(rawHref)
        return NoteInlineRun(text: label.isEmpty ? href : label, href: href)
    }

    static func serializeInlineRuns(_ runs: [NoteInlineRun]) -> String {
        var out = ""
        for run in runs where !run.text.isEmpty {
            var value = run.text
            if !run.href.isEmpty {
                value = "[\(escapeBracketText(value))](\(run.href))"
            } else if run.code {
                value = "`\(value)`"
            } else {
                if run.bold {
                    value = "**\(value)**"
                }
                if run.italic {
                    value = "*\(value)*"
                }
                if run.strike {
                    value = "~~\(value)~~"
                }
                if let tone = run.highlight {
                    value = tone == .amber ? "==\(value)==" : "=={\(tone.rawValue)}\(value)=="
                }
            }
            out += value
        }
        return out
    }

    static func stripInlineMarkdown(_ source: String) -> String {
        parseInlineRuns(source).map(\.text).joined()
    }

    // MARK: - Inline Formatting Helpers

    static func wrapInlineMarkdown(
        _ source: String,
        selection: (start: Int, end: Int),
        prefix: String,
        suffix: String,
        placeholder: String
    ) -> String {
        let chars = Array(source)
        let safeStart = max(0, min(selection.start, chars.count))
        let safeEnd = max(safeStart, min(selection.end, chars.count))
        let head = String(chars[0 ..< safeStart])
        let selected = String(chars[safeStart ..< safeEnd])
        let tail = String(chars[safeEnd ..< chars.count])

        if selected.hasPrefix(prefix), selected.hasSuffix(suffix),
           selected.count >= prefix.count + suffix.count
        {
            let unwrapped = String(selected.dropFirst(prefix.count).dropLast(suffix.count))
            return head + unwrapped + tail
        }
        let inner = selected.isEmpty ? placeholder : selected
        return head + prefix + inner + suffix + tail
    }

    static func applyHighlight(
        _ source: String,
        start: Int = 0,
        end: Int? = nil,
        tone: NoteHighlightTone?
    ) -> String {
        let chars = Array(source)
        let rawEnd = end ?? chars.count
        let safeStart = max(0, min(start, chars.count))
        let safeEnd = max(safeStart, min(rawEnd, chars.count))
        let hasSelection = safeEnd > safeStart
        let targetStart = hasSelection ? safeStart : 0
        let targetEnd = hasSelection ? safeEnd : chars.count

        let head = String(chars[0 ..< targetStart])
        let target = String(chars[targetStart ..< targetEnd])
        let tail = String(chars[targetEnd ..< chars.count])

        let stripped: String = if let pattern = highlightStripPattern {
            pattern.stringByReplacingMatches(
                in: target,
                range: NSRange(target.startIndex ..< target.endIndex, in: target),
                withTemplate: "$1"
            )
        } else {
            target
        }

        guard let tone else {
            return head + stripped + tail
        }
        let content = stripped.isEmpty ? "高亮内容" : stripped
        let wrapped = tone == .amber ? "==\(content)==" : "=={\(tone.rawValue)}\(content)=="
        return head + wrapped + tail
    }

    // MARK: - Rich AttributedString Rendering

    static func renderInlineAttributedString(
        _ source: String,
        dark: Bool,
        accentColor: Color,
        codeBackground: Color
    ) -> AttributedString {
        let runs = parseInlineRuns(source)
        var result = AttributedString()
        for run in runs where !run.text.isEmpty {
            var segment = AttributedString(run.text)
            if run.code {
                segment.font = .system(.callout, design: .monospaced)
                segment.backgroundColor = codeBackground
            } else {
                if run.bold, run.italic {
                    segment.inlinePresentationIntent = [.stronglyEmphasized, .emphasized]
                } else if run.bold {
                    segment.inlinePresentationIntent = .stronglyEmphasized
                } else if run.italic {
                    segment.inlinePresentationIntent = .emphasized
                }
                if run.strike {
                    segment.strikethroughStyle = .single
                }
                if let tone = run.highlight {
                    segment.backgroundColor = tone.backgroundColor(dark: dark)
                    segment.foregroundColor = tone.foregroundColor(dark: dark)
                }
                if !run.href.isEmpty {
                    let isClipLink = run.href.lowercased().hasPrefix("\(NotePresentation.recordingClipURLScheme)://")
                    segment.foregroundColor = accentColor
                    if isClipLink {
                        segment.backgroundColor = codeBackground
                        segment.font = .callout.weight(.medium)
                    } else {
                        segment.underlineStyle = .single
                    }
                    if let url = URL(string: run.href) {
                        segment.link = url
                    }
                }
            }
            result.append(segment)
        }
        return result
    }

    static func escapeBracketText(_ value: String) -> String {
        value
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "[", with: "\\[")
            .replacingOccurrences(of: "]", with: "\\]")
    }

    static func unescapeBracketText(_ value: String) -> String {
        var result = ""
        var escaped = false
        for character in value {
            if escaped {
                result.append(character)
                escaped = false
            } else if character == "\\" {
                escaped = true
            } else {
                result.append(character)
            }
        }
        if escaped {
            result.append("\\")
        }
        return result
    }

    private static func unescapeParenText(_ value: String) -> String {
        value.replacingOccurrences(of: "\\(", with: "(")
            .replacingOccurrences(of: "\\)", with: ")")
    }
}
